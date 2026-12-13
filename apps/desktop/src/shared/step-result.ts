import type {
  Invocation,
  JsonValue,
  Predicate,
} from '@project-neo/workflow-core';
import { describePredicate, formatDuration, type NameStep } from './describe';

/** One comparison a condition or assertion made, and what it found. */
export interface CheckResult {
  text: string;
  passed: boolean;
  /** The value that was there; undefined when there was none. */
  actual: JsonValue | undefined;
}

function object(value: JsonValue | undefined) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value
    : undefined;
}

/**
 * The comparisons a condition or assertion made, in order, from its recorded
 * inputs and evidence. The step itself may have been changed since the run.
 */
export function checkResults(
  inputs: JsonValue | undefined,
  evidence: JsonValue | undefined,
  nameOf?: NameStep,
): CheckResult[] {
  const predicate = object(inputs)?.['predicate'];
  if (predicate === undefined) return [];
  try {
    return compare(predicate as unknown as Predicate, evidence, nameOf);
  } catch {
    // Hidden secrets can leave a record that no longer describes a check.
    return [];
  }
}

/** Leaves out those skipped because an earlier one decided the answer. */
function compare(
  predicate: Predicate,
  evidence: JsonValue | undefined,
  nameOf: NameStep | undefined,
): CheckResult[] {
  const found = object(evidence);
  if (found === undefined) return [];
  if (predicate.op === 'and' || predicate.op === 'or') {
    const children = Array.isArray(found['children']) ? found['children'] : [];
    return children.flatMap((child, index) => {
      const arg = predicate.args[index];
      return arg === undefined ? [] : compare(arg, child, nameOf);
    });
  }
  const inner = predicate.op === 'not' ? object(found['child']) : found;
  return [
    {
      text: describePredicate(predicate, nameOf),
      passed: found['result'] === true,
      actual: inner?.['actual'],
    },
  ];
}

export interface HttpMessage {
  headers: { name: string; value: string }[];
  body?: unknown;
  json?: unknown;
}
export interface HttpRequest extends HttpMessage {
  method: string;
  url: string;
}
export interface HttpResponse extends HttpMessage {
  status: number;
}

/** The request a step sent and the response it got, if it got that far. */
export function exchange(invocation: Invocation): {
  request: HttpRequest | undefined;
  response: HttpResponse | undefined;
} {
  return {
    request: object(invocation.inputs)?.['request'] as HttpRequest | undefined,
    response: object(invocation.output)?.['response'] as
      HttpResponse | undefined,
  };
}

/** Time between two moments; empty while the second has not come. */
export function elapsed(start: string, end: string | undefined): string {
  return end === undefined
    ? ''
    : formatDuration(Date.parse(end) - Date.parse(start));
}
