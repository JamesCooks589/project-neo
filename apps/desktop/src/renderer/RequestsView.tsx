import { useEffect, useMemo, useRef, useState } from 'react';
import type { Environment } from '@project-neo/app-service';
import type {
  JsonValue,
  RequestDefinition,
  SendResult,
  ValidationIssue,
  Workflow,
} from '@project-neo/workflow-core';
import { createLatest } from '../shared/follow';
import {
  type EditHistory,
  isDirty,
  record,
  redo,
  sameDefinition,
  selectionAfterReload,
  startEditing,
  undo,
} from '../shared/history';
import {
  bodyText,
  newRequest,
  sampleInputs,
  usedBy,
} from '../shared/request-edit';
import { ApiCallError, api } from './api';
import { CodeEditor } from './CodeEditor';
import { Dialog } from './Dialogs';
import { IssueList } from './Fields';
import { RequestForm } from './RequestForm';

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function NewRequestDialog({
  onCreate,
  onCancel,
}: {
  onCreate(name: string): Promise<void>;
  onCancel(): void;
}) {
  const [name, setName] = useState('');
  return (
    <Dialog
      title="New request"
      submitLabel="Create"
      canSubmit={name.trim() !== ''}
      onSubmit={() => onCreate(name.trim())}
      onCancel={onCancel}
    >
      <label className="field">
        <span>Name</span>
        <input
          aria-label="Name"
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <p className="muted">
        It starts as a GET to the environment’s baseUrl; change it from there.
      </p>
    </Dialog>
  );
}

type Sent =
  | { kind: 'result'; result: SendResult }
  | { kind: 'refused'; message: string; issues: ValidationIssue[] };

function SendPanel({
  draft,
  environmentName,
  environmentId,
}: {
  draft: RequestDefinition;
  environmentName: string | undefined;
  environmentId: string | undefined;
}) {
  const inputNames = Object.keys(draft.inputs).join('\n');
  const [inputs, setInputs] = useState(() =>
    JSON.stringify(sampleInputs(draft), null, 2),
  );
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<Sent>();
  // Offer fresh sample values when the declared inputs change.
  const declared = useRef(inputNames);
  useEffect(() => {
    if (declared.current === inputNames) return;
    declared.current = inputNames;
    setInputs(JSON.stringify(sampleInputs(draft), null, 2));
  }, [inputNames, draft]);

  let parsed: Record<string, JsonValue> | undefined;
  try {
    const value = JSON.parse(inputs) as unknown;
    if (value !== null && typeof value === 'object' && !Array.isArray(value))
      parsed = value as Record<string, JsonValue>;
  } catch {
    parsed = undefined;
  }
  const hasInputs = inputNames !== '';

  async function send() {
    setSending(true);
    try {
      const result = await api.sendRequest({
        request: draft,
        ...(environmentId === undefined ? {} : { environmentId }),
        ...(hasInputs && parsed !== undefined ? { inputs: parsed } : {}),
      });
      setSent({ kind: 'result', result });
    } catch (failure) {
      setSent({
        kind: 'refused',
        message: message(failure),
        issues: failure instanceof ApiCallError ? failure.issues : [],
      });
    } finally {
      setSending(false);
    }
  }

  const result = sent?.kind === 'result' ? sent.result : undefined;
  const response = result?.response as
    | {
        status: number;
        headers: { name: string; value: string }[];
        body: unknown;
        json?: unknown;
      }
    | undefined;
  const request = result?.request as
    | {
        method: string;
        url: string;
        headers: { name: string; value: string }[];
      }
    | undefined;

  return (
    <aside className="panel send-panel" data-testid="send-panel">
      <div className="send-head">
        <div>
          <strong>Try it</strong>
          <p className="muted">
            Sends this draft once
            {environmentName === undefined
              ? ' without an environment'
              : ' with ' + environmentName}
            . Nothing is saved.
          </p>
        </div>
        <button
          type="button"
          className="primary"
          disabled={sending || (hasInputs && parsed === undefined)}
          onClick={() => void send()}
        >
          {sending ? 'Sending…' : 'Send'}
        </button>
      </div>
      {hasInputs ? (
        <div className="field send-inputs">
          <span>Inputs</span>
          <CodeEditor
            label="Inputs to send"
            value={inputs}
            onChange={setInputs}
          />
          {parsed === undefined ? (
            <small className="field-error">Enter a JSON object.</small>
          ) : null}
        </div>
      ) : null}
      <div className="tab-body" data-testid="send-result">
        {sent === undefined ? (
          <p className="empty">Send the request to see its response here.</p>
        ) : sent.kind === 'refused' ? (
          <div className="send-section">
            <p className="problem">{sent.message}</p>
            <IssueList issues={sent.issues} />
          </div>
        ) : (
          <>
            <div className="run-summary">
              <span
                className={
                  'badge status-' +
                  (result!.status === 'completed'
                    ? response !== undefined && response.status < 400
                      ? 'passed'
                      : 'failed'
                    : result!.status)
                }
                data-testid="response-status"
              >
                {response === undefined ? result!.status : response.status}
              </span>
              <span className="muted">{result!.durationMs} ms</span>
              {request === undefined ? null : (
                <code className="sent-url">
                  {request.method} {request.url}
                </code>
              )}
              {result!.error === undefined ? null : (
                <p className="problem">
                  <strong>{result!.error.code}</strong> {result!.error.message}
                </p>
              )}
            </div>
            {response === undefined ? null : (
              <>
                <details className="send-section">
                  <summary>
                    Response headers ({response.headers.length})
                  </summary>
                  <ul className="headers">
                    {response.headers.map((header, index) => (
                      <li key={index}>
                        <code>{header.name}</code>: {header.value}
                      </li>
                    ))}
                  </ul>
                </details>
                <div className="send-section">
                  <CodeEditor
                    label="Response body"
                    readOnly
                    language={response.json === undefined ? 'text' : 'json'}
                    value={bodyText(response.body, response.json)}
                    testId="response-body"
                  />
                </div>
              </>
            )}
            {request === undefined ? null : (
              <details className="send-section">
                <summary>Request sent</summary>
                <ul className="headers">
                  {request.headers.map((header, index) => (
                    <li key={index}>
                      <code>{header.name}</code>: {header.value}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

/**
 * The saved request library: a list, the editor for the selected request and
 * a panel to try it. Edits are a draft until saved, as on the board.
 */
export function RequestsView({
  hidden,
  requests,
  workflows,
  environments,
  environmentId,
  selectedId,
  onSelect,
  onCreated,
  onDirtyChange,
}: {
  hidden: boolean;
  requests: RequestDefinition[];
  workflows: Workflow[];
  environments: Environment[];
  environmentId: string | undefined;
  selectedId: string | undefined;
  onSelect(id: string | undefined): void;
  /** Adds a new request to the list before the library reloads. */
  onCreated(request: RequestDefinition): void;
  onDirtyChange(dirty: boolean): void;
}) {
  const [editor, setEditor] = useState<EditHistory<RequestDefinition>>();
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [dialog, setDialog] = useState<'new' | 'delete'>();
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string>();
  const checks = useRef(createLatest()).current;

  const saved = requests.find((item) => item.id === selectedId);
  const draft = editor?.present;
  const dirty = editor !== undefined && isDirty(editor);
  const environment = environments.find((item) => item.id === environmentId);
  const users = useMemo(
    () => (selectedId === undefined ? [] : usedBy(workflows, selectedId)),
    [workflows, selectedId],
  );

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  // Keep a valid selection; a request deleted elsewhere with unsaved edits
  // stays selected so they are not lost.
  useEffect(() => {
    const next = selectionAfterReload(
      selectedId,
      requests.map((item) => item.id),
      editor,
    );
    if (next !== selectedId) onSelect(next);
  }, [requests, selectedId, editor, onSelect]);

  // Start editing the selected request; a clean draft follows saves made
  // elsewhere.
  useEffect(() => {
    setEditor((current) => {
      if (saved === undefined)
        return current?.base.id === selectedId ? current : undefined;
      if (current === undefined || current.base.id !== saved.id) {
        setConflict(false);
        setError(undefined);
        return startEditing(saved);
      }
      if (current.base.revision !== saved.revision && !isDirty(current))
        return startEditing(saved);
      return current;
    });
  }, [saved, selectedId]);

  // Check the draft shortly after each change.
  useEffect(() => {
    if (draft === undefined) return;
    const isCurrent = checks.begin();
    const timer = setTimeout(() => {
      api
        .checkRequest(draft)
        .then((result) => {
          if (isCurrent()) setIssues(result);
        })
        .catch((failure: unknown) => setError(message(failure)));
    }, 150);
    return () => clearTimeout(timer);
  }, [draft, checks]);

  const apply = (next: RequestDefinition, key?: string) =>
    setEditor((current) =>
      current === undefined ? current : record(current, next, key),
    );

  async function save() {
    if (editor === undefined || !dirty || saving) return;
    setSaving(true);
    setError(undefined);
    const sent = editor.present;
    try {
      // A request deleted elsewhere while being edited is saved anew.
      const stored =
        saved === undefined
          ? await api.createRequest(sent)
          : await api.saveRequest(sent, editor.base.revision);
      setConflict(false);
      setEditor((current) =>
        current === undefined
          ? current
          : {
              ...current,
              base: stored,
              present: sameDefinition(current.present, sent)
                ? stored
                : current.present,
            },
      );
    } catch (failure) {
      if (
        failure instanceof ApiCallError &&
        failure.code === 'REVISION_CONFLICT'
      )
        setConflict(true);
      else setError(message(failure));
    } finally {
      setSaving(false);
    }
  }

  function discard() {
    setConflict(false);
    if (saved !== undefined) setEditor(startEditing(saved));
    else {
      setEditor(undefined);
      onSelect(requests[0]?.id);
    }
  }

  // Ctrl+S saves the request while this view is shown.
  const host = useRef<HTMLDivElement>(null);
  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  keys.current = (event) => {
    if (dialog !== undefined || editor === undefined) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void save();
    }
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (host.current?.offsetParent !== null) keys.current(event);
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const stale =
    dirty &&
    !saving &&
    saved !== undefined &&
    editor !== undefined &&
    saved.revision !== editor.base.revision;

  return (
    <div className="requests" ref={host} hidden={hidden}>
      <nav className="request-list" aria-label="Saved requests">
        <div className="list-head">
          <strong>Requests</strong>
          <button
            type="button"
            disabled={dirty}
            title={dirty ? 'Save or discard your changes first.' : undefined}
            onClick={() => setDialog('new')}
          >
            New
          </button>
        </div>
        <ul>
          {requests.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className={item.id === selectedId ? 'is-current' : ''}
                disabled={dirty && item.id !== selectedId}
                onClick={() => onSelect(item.id)}
                data-testid={'request-' + item.id}
              >
                <span className="method">{item.method}</span>
                <span className="request-name">{item.name}</span>
                <span className="muted request-path">{item.url.path}</span>
              </button>
            </li>
          ))}
        </ul>
        {requests.length === 0 ? (
          <p className="empty">No saved requests yet.</p>
        ) : null}
      </nav>

      <section className="request-editor" aria-label="Request editor">
        {draft === undefined || editor === undefined ? (
          <p className="empty">Select a request, or create one with New.</p>
        ) : (
          <>
            <div className="editor-head">
              <code>{draft.id}</code>
              <span className="muted" data-testid="request-status">
                {saved === undefined
                  ? 'Deleted elsewhere'
                  : 'rev ' + editor.base.revision}
                {dirty ? ' · unsaved changes' : ''}
                {issues.length === 0
                  ? ''
                  : ' · ' +
                    issues.length +
                    ' issue' +
                    (issues.length === 1 ? '' : 's')}
              </span>
              <div className="group">
                <button
                  type="button"
                  disabled={editor.past.length === 0}
                  onClick={() => setEditor(undo(editor))}
                >
                  Undo
                </button>
                <button
                  type="button"
                  disabled={editor.future.length === 0}
                  onClick={() => setEditor(redo(editor))}
                >
                  Redo
                </button>
                {dirty ? (
                  <>
                    <button type="button" onClick={discard}>
                      Discard
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={saving}
                      onClick={() => void save()}
                      title="Save (Ctrl+S)"
                    >
                      Save
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="danger-outline"
                    disabled={saved === undefined}
                    onClick={() => setDialog('delete')}
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>
            {error === undefined ? null : (
              <div className="banner error" role="alert">
                {error}
                <button type="button" onClick={() => setError(undefined)}>
                  Dismiss
                </button>
              </div>
            )}
            {conflict || stale ? (
              <div className="banner error" role="alert">
                This request was saved elsewhere since you started editing.
                Saving would overwrite it, so it is blocked.
                <button type="button" onClick={discard}>
                  Discard my changes and load it
                </button>
              </div>
            ) : null}
            {saved === undefined ? (
              <div className="banner error" role="alert">
                This request was deleted elsewhere. Save to create it again with
                your changes, or discard them.
                <button type="button" onClick={discard}>
                  Discard my changes
                </button>
              </div>
            ) : null}
            <p className="muted used-by">
              {users.length === 0
                ? 'Not used by any workflow yet.'
                : 'Used by ' +
                  users.map((workflow) => workflow.name).join(', ') +
                  '. Saved changes apply to their next runs.'}
            </p>
            <RequestForm
              key={draft.id}
              request={draft}
              apply={apply}
              issues={issues}
              environmentNames={Object.keys(environment?.values ?? {})}
            />
          </>
        )}
      </section>

      {draft === undefined ? (
        <aside className="panel" />
      ) : (
        <SendPanel
          key={draft.id}
          draft={draft}
          environmentId={environmentId}
          environmentName={environment?.name}
        />
      )}

      {dialog === 'new' ? (
        <NewRequestDialog
          onCancel={() => setDialog(undefined)}
          onCreate={async (name) => {
            const created = await api.createRequest(
              newRequest(
                name,
                requests.map((item) => item.id),
              ),
            );
            setDialog(undefined);
            onCreated(created);
            onSelect(created.id);
          }}
        />
      ) : null}
      {dialog === 'delete' && editor !== undefined ? (
        <Dialog
          title="Delete request"
          submitLabel="Delete"
          danger
          canSubmit={users.length === 0}
          onCancel={() => setDialog(undefined)}
          onSubmit={async () => {
            await api.deleteRequest(editor.base.id, editor.base.revision);
            setDialog(undefined);
            setEditor(undefined);
            onSelect(undefined);
          }}
        >
          <p>
            Delete <strong>{editor.base.name}</strong>?
            {users.length === 0
              ? ''
              : ' It can’t be deleted while ' +
                users.map((workflow) => workflow.name).join(', ') +
                (users.length === 1 ? ' uses' : ' use') +
                ' it.'}
          </p>
        </Dialog>
      ) : null}
    </div>
  );
}
