import { prepareRequest } from './prepare';
import { Redactor } from './redact';
import {
  abortable,
  checkAbort,
  deadline,
  errorIssue,
  executionError,
  type RuntimeIssue,
} from './runtime';
import type { JsonValue, RequestDefinition } from './schema';
import type { HttpTransport } from './transport';
import { resolveInputs } from './values';

export interface SendOptions {
  http: HttpTransport;
  environment?: Record<string, JsonValue>;
  /** Values for the request's declared inputs; defaults fill the rest. */
  inputs?: Record<string, JsonValue>;
  resolveSecret?: (
    name: string,
    signal: AbortSignal,
  ) => Promise<string | undefined>;
  signal?: AbortSignal;
}

/** The outcome of sending one saved request. Diagnostics are redacted. */
export interface SendResult {
  status: 'completed' | 'errored' | 'cancelled';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  /** The prepared request: method, URL, headers and body as sent. */
  request?: JsonValue;
  response?: JsonValue;
  error?: RuntimeIssue;
}

const json = (value: unknown) => structuredClone(value) as JsonValue;

/**
 * Sends a single saved request outside any workflow, as a step would: inputs
 * are resolved against the declarations, the request's timeout applies and
 * secrets are redacted from what is returned. The definition must already be
 * valid; see validateRequestDefinition.
 */
export async function sendRequest(
  definition: RequestDefinition,
  options: SendOptions,
): Promise<SendResult> {
  const started = performance.now();
  const startedAt = new Date().toISOString();
  const signal = options.signal ?? new AbortController().signal;
  const redactor = new Redactor();
  const environment = options.environment ?? {};
  redactor.discover(environment);
  const secrets = new Map<string, string | undefined>();
  let request: JsonValue | undefined;
  let response: JsonValue | undefined;
  let error: RuntimeIssue | undefined;
  let status: SendResult['status'] = 'completed';

  try {
    // Nothing is prepared or sent once cancelled.
    checkAbort(signal);
    const requestInputs = resolveInputs(
      definition.inputs,
      options.inputs ?? {},
      ['inputs'],
    );
    redactor.discover(requestInputs);
    const prepared = await prepareRequest(
      definition,
      {
        workflowInputs: {},
        environment,
        requestInputs,
        scope: { outputs: new Map() },
        signal,
        secret: async (name, secretSignal) => {
          if (!secrets.has(name)) {
            const value =
              options.resolveSecret === undefined
                ? undefined
                : await abortable(
                    options.resolveSecret(name, secretSignal),
                    secretSignal,
                  );
            if (value !== undefined) redactor.remember(value);
            secrets.set(name, value);
          }
          return secrets.get(name);
        },
      },
      redactor.remember,
    );
    request = json(prepared);
    redactor.discover(request);
    if (definition.body?.kind === 'json' && prepared.body !== undefined)
      redactor.discover(JSON.parse(prepared.body) as JsonValue);

    const timeout = deadline(
      prepared.timeoutMs,
      executionError('REQUEST_TIMEOUT', 'The request deadline was exceeded.'),
    );
    const requestSignal = AbortSignal.any([signal, timeout.signal]);
    try {
      const received = await abortable(
        options.http.execute(prepared, requestSignal),
        requestSignal,
      );
      response = json({
        status: received.status,
        headers: received.headers,
        body: received.body,
        ...(received.json === undefined ? {} : { json: received.json }),
        durationMs: received.durationMs,
      });
      redactor.discover(response);
    } catch (failure) {
      if (requestSignal.aborted) throw requestSignal.reason;
      throw failure;
    } finally {
      timeout.dispose();
    }
  } catch (failure) {
    if (signal.aborted && failure === signal.reason) {
      status = 'cancelled';
      error = { code: 'CANCELLED', message: 'The request was cancelled.' };
    } else {
      status = 'errored';
      error = errorIssue(failure);
    }
  }

  return {
    status,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started),
    ...(request === undefined ? {} : { request: redactor.copy(request) }),
    ...(response === undefined ? {} : { response: redactor.copy(response) }),
    ...(error === undefined
      ? {}
      : { error: redactor.copy(json(error)) as unknown as RuntimeIssue }),
  };
}
