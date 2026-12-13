import type { RunRecord, RunSummary } from '@project-neo/app-service';
import type { Invocation } from '@project-neo/workflow-core';
import { describePayload } from '../shared/describe';
import type { RunView } from '../shared/run-state';

/** Runs the user started are the usual case, so only an agent's are marked. */
function byAgent(run: RunSummary) {
  return run.startedBy === 'agent' ? ' · by an agent' : '';
}

export type PanelTab = 'events' | 'trace' | 'history';

function time(iso: string) {
  return new Date(iso).toLocaleTimeString();
}
function duration(start: string, end: string | undefined) {
  if (end === undefined) return '';
  const ms = Date.parse(end) - Date.parse(start);
  return ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s';
}

function Events({ view }: { view: RunView | undefined }) {
  if (view === undefined)
    return <p className="empty">Run the workflow to see its events here.</p>;
  const start = view.events[0] ? Date.parse(view.events[0].timestamp) : 0;
  return (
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
  );
}

function Trace({
  record,
  view,
  selectedNodeId,
}: {
  record: RunRecord | undefined;
  view: RunView | undefined;
  selectedNodeId: string | undefined;
}) {
  if (view === undefined)
    return <p className="empty">Run the workflow to see its trace here.</p>;
  if (record?.report === undefined)
    return (
      <p className="empty">
        {view.status === 'running'
          ? 'The full trace is available when the run finishes.'
          : 'This run has no stored report.'}
      </p>
    );
  const invocations = record.report.invocations.filter(
    (item) => selectedNodeId === undefined || item.nodeId === selectedNodeId,
  );
  return (
    <div className="trace" data-testid="trace">
      <p className="hint">
        {invocations.length} invocation{invocations.length === 1 ? '' : 's'}
        {selectedNodeId === undefined
          ? ' · select a node to filter'
          : ' of ' + selectedNodeId}
      </p>
      {invocations.map((item: Invocation) => (
        <details
          key={item.invocationId}
          className={'invocation is-' + item.status}
        >
          <summary>
            <span className="node">{item.nodeId}</span>
            {item.iteration === undefined ? null : (
              <span className="iteration">#{item.iteration}</span>
            )}
            <span className={'badge status-' + item.status}>{item.status}</span>
            {item.selectedPort === undefined ? null : (
              <span className="port">→ {item.selectedPort}</span>
            )}
            <span className="duration">
              {duration(item.startedAt, item.finishedAt)}
            </span>
          </summary>
          <pre>
            {JSON.stringify(
              {
                inputs: item.inputs,
                output: item.output,
                error: item.error,
              },
              null,
              2,
            )}
          </pre>
        </details>
      ))}
    </div>
  );
}

function History({
  runs,
  selectedRunId,
  onSelectRun,
}: {
  runs: RunSummary[];
  selectedRunId: string | undefined;
  onSelectRun(runId: string): void;
}) {
  if (runs.length === 0) return <p className="empty">No runs yet.</p>;
  return (
    <ul className="history" data-testid="history">
      {runs.map((run) => (
        <li key={run.runId}>
          <button
            type="button"
            className={run.runId === selectedRunId ? 'is-current' : ''}
            onClick={() => onSelectRun(run.runId)}
          >
            <span className={'badge status-' + run.status}>{run.status}</span>
            <span>{time(run.startedAt)}</span>
            <span className="muted">
              rev {run.workflowRevision}
              {run.finishedAt === undefined
                ? ''
                : ' · ' + duration(run.startedAt, run.finishedAt)}
              {byAgent(run)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function Panel(props: {
  tab: PanelTab;
  onTab(tab: PanelTab): void;
  view: RunView | undefined;
  record: RunRecord | undefined;
  runs: RunSummary[];
  selectedNodeId: string | undefined;
  /** The selected step's note, in full. */
  note: string | undefined;
  onSelectRun(runId: string): void;
}) {
  const { tab, view, record } = props;
  const problem = record?.report?.error ?? record?.error;
  return (
    <aside className="panel">
      {view === undefined ? null : (
        <div className="run-summary">
          <span
            className={'badge status-' + view.status}
            data-testid="run-status"
          >
            {view.status}
          </span>
          {record === undefined ? null : (
            <span className="muted">
              {time(record.startedAt)}
              {record.finishedAt === undefined
                ? ''
                : ' · ' + duration(record.startedAt, record.finishedAt)}
              {byAgent(record)}
            </span>
          )}
          {problem === undefined ? null : (
            <p className="problem">
              <strong>{problem.code}</strong> {problem.message}
            </p>
          )}
        </div>
      )}
      {props.note === undefined ? null : (
        <p className="step-about" data-testid="step-note">
          {props.note}
        </p>
      )}
      <div className="tabs" role="tablist">
        {(['events', 'trace', 'history'] as const).map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={tab === name}
            onClick={() => props.onTab(name)}
          >
            {name[0]!.toUpperCase() + name.slice(1)}
            {name === 'history' ? ' (' + props.runs.length + ')' : ''}
          </button>
        ))}
      </div>
      <div className="tab-body">
        {tab === 'events' ? <Events view={view} /> : null}
        {tab === 'trace' ? (
          <Trace
            record={record}
            view={view}
            selectedNodeId={props.selectedNodeId}
          />
        ) : null}
        {tab === 'history' ? (
          <History
            runs={props.runs}
            selectedRunId={view?.runId}
            onSelectRun={props.onSelectRun}
          />
        ) : null}
      </div>
    </aside>
  );
}
