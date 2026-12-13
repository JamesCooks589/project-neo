import type { RunRecord } from '@project-neo/app-service';
import type { Invocation, JsonValue } from '@project-neo/workflow-core';

const maxSteps = 80;
const maxPreview = 600;
const maxStepText = 20_000;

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
  return {
    ...summary,
    durationMs: Math.round(report.durationMs),
    ...(report.error === undefined ? {} : { error: report.error }),
    ...(omitted === 0 ? {} : { earlierStepsOmitted: omitted }),
    steps: steps.map(outline),
    skippedStepIds: report.skippedNodeIds,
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
    shown: attempts.slice(-5).map((step) => {
      const text = JSON.stringify(step, (key, value: unknown) =>
        key === 'body' &&
        value !== null &&
        typeof value === 'object' &&
        'encoding' in value
          ? { ...value, data: undefined, encoding: undefined }
          : value,
      );
      return text.length <= maxStepText
        ? (JSON.parse(text) as JsonValue)
        : { truncated: cut(text, maxStepText) };
    }),
  };
}
