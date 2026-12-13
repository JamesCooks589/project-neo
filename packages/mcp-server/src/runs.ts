import type { RunRecord } from '@project-neo/app-service';
import {
  describeProblem,
  type Invocation,
  type JsonValue,
} from '@project-neo/workflow-core';

const maxSteps = 80;
const maxPreview = 600;
const maxStepText = 20_000;
const maxValueText = 4_000;

function field(value: JsonValue | undefined, name: string) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value[name]
    : undefined;
}

function cut(text: string, limit: number) {
  return text.length <= limit
    ? text
    : text.slice(0, limit) + '… (' + (text.length - limit) + ' more)';
}

/** One step of a run, short enough to list every step. */
function outline(step: Invocation) {
  const request = field(step.inputs, 'request');
  const response = field(step.output, 'response');
  // Redaction blanks the raw text of a body but keeps its parsed JSON.
  const parsed = field(response, 'json');
  const body =
    parsed === undefined
      ? field(field(response, 'body'), 'preview')
      : JSON.stringify(parsed);
  const evidence = field(step.output, 'evidence');
  return {
    stepId: step.nodeId,
    type: step.nodeType,
    ...(step.iteration === undefined ? {} : { iteration: step.iteration }),
    status: step.status,
    ...(step.selectedPort === undefined ? {} : { took: step.selectedPort }),
    ...(request === undefined
      ? {}
      : {
          sent:
            String(field(request, 'method')) +
            ' ' +
            String(field(request, 'url')),
        }),
    ...(response === undefined
      ? {}
      : { responseStatus: field(response, 'status') }),
    ...(typeof body === 'string'
      ? { responseBody: cut(body, maxPreview) }
      : {}),
    ...(evidence === undefined ? {} : { evidence }),
    ...(step.error === undefined ? {} : { error: step.error }),
  };
}

/** Reports are redacted before they are stored, so these carry no secrets. */
export function describeRun(record: RunRecord) {
  const { report, ...summary } = record;
  if (report === undefined) return summary;
  const steps = report.invocations.slice(-maxSteps);
  const omitted = report.invocations.length - steps.length;
  // Runs from before this was stored can still be explained.
  const problem = summary.problem ?? describeProblem(report);
  return {
    ...summary,
    ...(problem === undefined ? {} : { problem }),
    durationMs: Math.round(report.durationMs),
    ...(report.error === undefined ? {} : { error: report.error }),
    ...(omitted === 0 ? {} : { earlierStepsOmitted: omitted }),
    steps: steps.map(outline),
    skippedStepIds: report.skippedNodeIds,
  };
}

/** Leaves out the raw copy of a body; brief, also one that is there as JSON. */
function withoutRaw(value: JsonValue, brief = false): JsonValue {
  return JSON.parse(
    JSON.stringify(value, (key, item: unknown) => {
      if (item === null || typeof item !== 'object') return item;
      if (brief && key === 'response' && 'json' in item && 'body' in item)
        return { ...item, body: undefined };
      return key === 'body' && 'encoding' in item
        ? { ...item, data: undefined, encoding: undefined }
        : item;
    }),
  ) as JsonValue;
}

/**
 * Shortens only the values that are too long, each on its own, so that a
 * large body cannot hide the rest. What is cut is kept as the start of its
 * JSON, under truncated.
 */
function shorten(value: JsonValue, depth: number): JsonValue {
  const text = JSON.stringify(value);
  if (text.length <= maxValueText) return value;
  if (typeof value === 'string') return cut(value, maxValueText);
  if (depth === 0 || value === null || typeof value !== 'object')
    return { truncated: cut(text, maxValueText) };
  if (Array.isArray(value)) return { truncated: cut(text, maxValueText) };
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, shorten(item, depth - 1)]),
  );
}

/** One turn of a step: what happened first, then what it handled. */
function describeAttempt(step: Invocation) {
  const { inputs, output, error, startedAt, finishedAt, ...rest } = step;
  const status = field(field(output, 'response'), 'status');
  const part = (value: JsonValue) => {
    const clean = withoutRaw(value);
    return JSON.stringify(clean).length <= maxStepText / 2
      ? clean
      : // Down to each input, and to a request's or response's body.
        shorten(withoutRaw(value, true), 2);
  };
  return {
    ...rest,
    startedAt,
    ...(finishedAt === undefined
      ? {}
      : { durationMs: Date.parse(finishedAt) - Date.parse(startedAt) }),
    ...(status === undefined ? {} : { responseStatus: status }),
    ...(error === undefined ? {} : { error }),
    ...(inputs === undefined ? {} : { inputs: part(inputs) }),
    ...(output === undefined ? {} : { output: part(output) }),
  };
}

/** Everything recorded for one step, without the raw copy of each body. */
export function describeStep(record: RunRecord, stepId: string) {
  const attempts = (record.report?.invocations ?? []).filter(
    (step) => step.nodeId === stepId,
  );
  return {
    runId: record.runId,
    stepId,
    attempts: attempts.length,
    // The last attempts matter most: they are what a loop ended on.
    shown: attempts.slice(-5).map(describeAttempt),
  };
}
