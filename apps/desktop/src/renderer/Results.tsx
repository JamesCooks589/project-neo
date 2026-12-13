import { useState } from 'react';
import type { RunRecord } from '@project-neo/app-service';
import type {
  Invocation,
  JsonValue,
  WorkflowNode,
} from '@project-neo/workflow-core';
import {
  describePayload,
  type NameStep,
  statusLabels,
} from '../shared/describe';
import { bodyText } from '../shared/request-edit';
import { type RunView, type StepRun, stepRuns } from '../shared/run-state';
import {
  checkResults,
  elapsed,
  exchange,
  type HttpRequest,
  type HttpResponse,
} from '../shared/step-result';
import { CodeEditor } from './CodeEditor';

export function StatusBadge({
  status,
  testId,
}: {
  status: string;
  testId?: string;
}) {
  return (
    <span className={'badge status-' + status} data-testid={testId}>
      {statusLabels[status] ?? status}
    </span>
  );
}

function Headers({
  title,
  headers,
}: {
  title: string;
  headers: HttpRequest['headers'];
}) {
  if (headers.length === 0) return null;
  return (
    <details className="send-section">
      <summary>
        {title} ({headers.length})
      </summary>
      <ul className="headers">
        {headers.map((header, index) => (
          <li key={index}>
            <code>{header.name}</code>: {header.value}
          </li>
        ))}
      </ul>
    </details>
  );
}

function pretty(text: string) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** What was sent and what came back. */
export function Exchange({
  request,
  response,
  took,
}: {
  request: HttpRequest | undefined;
  response: HttpResponse | undefined;
  took?: string;
}) {
  return (
    <>
      <div className="exchange">
        {response === undefined ? null : (
          <span
            className={
              'badge status-' + (response.status < 400 ? 'passed' : 'failed')
            }
            data-testid="response-status"
          >
            {response.status}
          </span>
        )}
        {took === undefined ? null : <span className="muted">{took}</span>}
        {request === undefined ? null : (
          <code className="sent-url">
            {request.method} {request.url}
          </code>
        )}
      </div>
      {response === undefined ? null : (
        <div className="send-section">
          <CodeEditor
            label="Response body"
            readOnly
            language={response.json === undefined ? 'text' : 'json'}
            value={bodyText(response.body, response.json)}
            testId="response-body"
          />
        </div>
      )}
      {typeof request?.body === 'string' && request.body !== '' ? (
        <details className="send-section">
          <summary>Body sent</summary>
          <CodeEditor
            label="Body sent"
            readOnly
            language="json"
            value={pretty(request.body)}
          />
        </details>
      ) : null}
      <Headers title="Response headers" headers={response?.headers ?? []} />
      <Headers title="Headers sent" headers={request?.headers ?? []} />
    </>
  );
}

function Value({ label, value }: { label: string; value: JsonValue }) {
  return (
    <div className="send-section">
      <CodeEditor
        label={label}
        readOnly
        language="json"
        value={JSON.stringify(value, null, 2)}
      />
    </div>
  );
}

function found(value: JsonValue | undefined) {
  if (value === undefined) return 'Nothing was there';
  const text = JSON.stringify(value);
  return 'It was ' + (text.length > 120 ? text.slice(0, 119) + '…' : text);
}

/** What one turn of a step came to, in terms of what the step is for. */
function Outcome({
  node,
  item,
  nameOf,
}: {
  node: WorkflowNode;
  item: Invocation;
  nameOf: NameStep;
}) {
  const output =
    item.output !== null &&
    typeof item.output === 'object' &&
    !Array.isArray(item.output)
      ? item.output
      : {};
  switch (node.type) {
    case 'request':
      return <Exchange {...exchange(item)} />;
    case 'condition':
    case 'assert': {
      const checks = checkResults(item.inputs, output['evidence'], nameOf);
      return (
        <>
          <ul className="checks" data-testid="checks">
            {checks.map((check, index) => (
              <li key={index} className={check.passed ? 'passed' : 'failed'}>
                <span aria-hidden="true">{check.passed ? '✓' : '✗'}</span>
                <span>
                  {check.text}
                  <small>{found(check.actual)}</small>
                </span>
              </li>
            ))}
          </ul>
          {node.type === 'condition' && item.selectedPort !== undefined ? (
            <p className="send-section">
              So the run took the <strong>{item.selectedPort}</strong> path.
            </p>
          ) : null}
        </>
      );
    }
    case 'repeat': {
      const { iterations, result } = output;
      return iterations === undefined ? null : (
        <>
          <p className="send-section">
            {item.selectedPort === 'completed'
              ? 'Finished after '
              : 'Gave up after '}
            {String(iterations)} {iterations === 1 ? 'round' : 'rounds'}.
          </p>
          <Value label="Last result" value={result ?? null} />
        </>
      );
    }
    case 'end':
      return (
        <p className="send-section">
          The run ended here
          {typeof output['outcome'] === 'string'
            ? ' as ' + output['outcome']
            : ''}
          {typeof output['reason'] === 'string' ? ': ' + output['reason'] : ''}.
        </p>
      );
    case 'return':
      return <Value label="Returned" value={item.output ?? null} />;
  }
}

/** What one step did in the run on screen. */
export function StepResult({
  node,
  view,
  record,
  invocationId,
  nameOf,
}: {
  node: WorkflowNode;
  view: RunView | undefined;
  record: RunRecord | undefined;
  /** Which of its turns to show first; otherwise the last one. */
  invocationId: string | undefined;
  nameOf: NameStep;
}) {
  const items =
    record?.report?.invocations.filter((item) => item.nodeId === node.id) ?? [];
  const asked = items.findIndex((item) => item.invocationId === invocationId);
  const [picked, setPicked] = useState<number>();
  const index = picked ?? (asked < 0 ? items.length - 1 : asked);
  const item = items[index];

  if (view === undefined)
    return (
      <p className="empty">Run the workflow to see what this step does.</p>
    );
  if (item === undefined)
    return (
      <p className="empty">
        {view.status === 'running'
          ? 'Its result shows here when the run finishes.'
          : record !== undefined && record.report === undefined
            ? 'This run stopped before its results were kept.'
            : 'The run did not reach this step.'}
      </p>
    );
  return (
    <div data-testid="step-result">
      <div className="run-summary">
        <StatusBadge status={item.status} />
        <span className="muted">
          {elapsed(item.startedAt, item.finishedAt)}
        </span>
        {items.length === 1 ? null : (
          <span className="turns">
            <button
              type="button"
              className="icon"
              aria-label="Previous time"
              disabled={index === 0}
              onClick={() => setPicked(index - 1)}
            >
              ‹
            </button>
            {index + 1} of {items.length}
            <button
              type="button"
              className="icon"
              aria-label="Next time"
              disabled={index === items.length - 1}
              onClick={() => setPicked(index + 1)}
            >
              ›
            </button>
          </span>
        )}
        {item.error === undefined ? null : (
          <p className="problem">
            {item.error.code === 'ASSERTION_FAILED'
              ? 'This was not true, so the run failed.'
              : item.error.message}
          </p>
        )}
      </div>
      <Outcome key={index} node={node} item={item} nameOf={nameOf} />
      <details className="send-section">
        <summary>Everything recorded</summary>
        <pre>
          {JSON.stringify(
            { inputs: item.inputs, output: item.output, error: item.error },
            null,
            2,
          )}
        </pre>
      </details>
    </div>
  );
}

/** What happened in a run, step by step. */
export function RunSteps({
  view,
  nameOf,
  onPick,
}: {
  view: RunView | undefined;
  nameOf: NameStep;
  onPick(run: StepRun): void;
}) {
  if (view === undefined)
    return (
      <p className="empty">
        Run the workflow to see what happens, step by step.
      </p>
    );
  const start = view.events[0] ? Date.parse(view.events[0].timestamp) : 0;
  const steps = stepRuns(view);
  return (
    <>
      {steps.length === 0 && view.status !== 'running' ? (
        <p className="empty">No steps ran.</p>
      ) : null}
      <ol className="run-steps" data-testid="run-steps">
        {steps.map((run) => (
          <li key={run.invocationId}>
            <button
              type="button"
              className={run.iteration === undefined ? '' : 'in-repeat'}
              onClick={() => onPick(run)}
            >
              <span
                className={'dot status-' + run.status}
                title={statusLabels[run.status]}
              />
              <span className="run-step-name">
                {nameOf(run.nodeId)}
                {run.iteration === undefined ? null : (
                  <small>round {run.iteration}</small>
                )}
              </span>
              <span className="muted">
                {run.status === 'completed'
                  ? ''
                  : statusLabels[run.status] + ' '}
                {elapsed(run.startedAt, run.finishedAt)}
              </span>
            </button>
          </li>
        ))}
      </ol>
      <details className="send-section">
        <summary>Every event ({view.events.length})</summary>
        <ol className="events" data-testid="events">
          {view.events.map((event) => (
            <li key={event.sequence}>
              <span className="seq">{event.sequence}</span>
              <span className="offset">
                +{Date.parse(event.timestamp) - start} ms
              </span>
              <span className="type">{event.type}</span>
              {event.nodeId === undefined ? null : (
                <span className="node">
                  {event.nodeId}
                  {event.iteration === undefined ? '' : ' #' + event.iteration}
                </span>
              )}
              <span className="payload">{describePayload(event.payload)}</span>
            </li>
          ))}
        </ol>
      </details>
    </>
  );
}
