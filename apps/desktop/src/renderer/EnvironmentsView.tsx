import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Environment } from '@project-neo/app-service';
import type {
  JsonValue,
  RequestDefinition,
  ValidationIssue,
  Workflow,
} from '@project-neo/workflow-core';
import type { SecretProtection } from '../shared/api';
import {
  missingNames,
  newEnvironment,
  newValueName,
  parseJsonValue,
  references,
  removeValue,
  renameValue,
  setValue,
  valueText,
} from '../shared/environment-edit';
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
import { issuesAt } from '../shared/request-edit';
import { ApiCallError, useApi } from './api';
import { Dialog, LeaveDialog } from './Dialogs';
import { IssueList, TextField } from './Fields';

/** The demo environment the app points at its built-in API on each launch. */
const demoEnvironmentId = 'demo-fixture';

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function usersText(users: string[] | undefined) {
  return users === undefined || users.length === 0
    ? 'Not referenced'
    : 'Used by ' + users.join(', ');
}

/**
 * One environment value: its name, whether it is text or JSON, and the value.
 * JSON being typed changes the draft only once it parses.
 */
function ValueRow({
  index,
  name,
  value,
  issues,
  users,
  onRename,
  onValue,
  onRemove,
}: {
  index: number;
  name: string;
  value: JsonValue;
  issues: ValidationIssue[];
  users: string[] | undefined;
  onRename(name: string): void;
  onValue(value: JsonValue, key: string): void;
  onRemove(): void;
}) {
  const [json, setJson] = useState(() => valueText(value).json);
  const [text, setText] = useState(() => valueText(value).text);
  const current = useRef({ json, text });
  current.current = { json, text };
  // Undo and other outside changes replace what is shown.
  useEffect(() => {
    const shown = current.current;
    const matches = shown.json
      ? JSON.stringify(parseJsonValue(shown.text)) === JSON.stringify(value)
      : shown.text === value;
    if (matches) return;
    const next = valueText(value);
    setJson(next.json);
    setText(next.text);
  }, [value]);
  const invalid = json && parseJsonValue(text) === undefined;
  const label = 'Value ' + (index + 1);
  return (
    <div className="env-row" data-testid={'value-' + name}>
      <input
        aria-label={label + ' name'}
        value={name}
        aria-invalid={issues.length > 0}
        onChange={(event) => onRename(event.target.value)}
      />
      <select
        aria-label={label + ' type'}
        value={json ? 'json' : 'text'}
        onChange={(event) => {
          if (event.target.value === 'json') {
            setJson(true);
            setText(JSON.stringify(value));
          } else {
            const next =
              typeof value === 'string' ? value : JSON.stringify(value);
            setJson(false);
            setText(next);
            onValue(next, 'type');
          }
        }}
      >
        <option value="text">Text</option>
        <option value="json">JSON</option>
      </select>
      <input
        aria-label={label}
        value={text}
        spellCheck={false}
        aria-invalid={invalid}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          if (!json) onValue(next, 'value');
          else {
            const parsed = parseJsonValue(next);
            if (parsed !== undefined) onValue(parsed, 'value');
          }
        }}
      />
      <button
        type="button"
        className="icon"
        aria-label={'Remove value ' + name}
        onClick={onRemove}
      >
        ×
      </button>
      <small className="muted env-users">
        {invalid ? (
          <span className="field-error">Not valid JSON yet.</span>
        ) : (
          usersText(users)
        )}
      </small>
    </div>
  );
}

/**
 * Secrets for the saved environment. They are stored as soon as they are
 * entered, encrypted with the OS keychain, and never shown again.
 */
function SecretsPanel({
  environment,
  protection,
  referenced,
}: {
  environment: Environment | undefined;
  protection: SecretProtection | undefined;
  referenced: Map<string, string[]>;
}) {
  const api = useApi();
  const environmentId = environment?.id;
  const [names, setNames] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const valueInput = useRef<HTMLInputElement>(null);
  const loads = useRef(createLatest()).current;

  const load = useCallback(async () => {
    if (environmentId === undefined) return setNames([]);
    const isCurrent = loads.begin();
    const next = await api.listSecrets(environmentId);
    if (isCurrent()) setNames(next);
  }, [environmentId, loads]);

  useEffect(() => {
    setName('');
    setValue('');
    setError(undefined);
    load().catch((failure: unknown) => setError(message(failure)));
  }, [load]);

  const usable = environmentId !== undefined && protection?.available === true;
  const missing = missingNames(referenced, names);

  function prefill(next: string) {
    setName(next);
    setValue('');
    valueInput.current?.focus();
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      await load();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="panel secrets-panel" data-testid="secrets-panel">
      <div className="send-head">
        <div>
          <strong>Secrets</strong>
          <p className="muted">
            Tokens and passwords for this environment. They are encrypted with
            your system keychain, stored outside the workspace and never shown
            again. Changes here apply at once.
          </p>
        </div>
      </div>
      <div className="tab-body">
        {protection?.available === false ? (
          <div className="banner error" role="alert">
            This system offers no way to encrypt secrets, so they cannot be
            stored.
          </div>
        ) : null}
        {protection?.warning === undefined ? null : (
          <div className="banner warning" role="status">
            {protection.warning}
          </div>
        )}
        {environment === undefined ? (
          <p className="empty">Save the environment to add secrets.</p>
        ) : (
          <>
            {error === undefined ? null : (
              <p className="problem" role="alert">
                {error}
              </p>
            )}
            <ul className="secret-list">
              {names.map((secret) => (
                <li key={secret} data-testid={'secret-' + secret}>
                  <div>
                    <code>{secret}</code>
                    <small className="muted">
                      {usersText(referenced.get(secret))}
                    </small>
                  </div>
                  <span className="secret-mask" aria-label="Value hidden">
                    ••••••
                  </span>
                  <button
                    type="button"
                    disabled={busy || !usable}
                    onClick={() => prefill(secret)}
                  >
                    Replace
                  </button>
                  <button
                    type="button"
                    className="danger-outline"
                    disabled={busy}
                    aria-label={'Remove secret ' + secret}
                    onClick={() =>
                      void run(() => api.deleteSecret(environment.id, secret))
                    }
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
            {names.length === 0 ? (
              <p className="muted">No secrets stored for this environment.</p>
            ) : null}
            {missing.length === 0 ? null : (
              <div className="missing">
                <p className="muted">Referenced but not set:</p>
                {missing.map((secret) => (
                  <button
                    key={secret}
                    type="button"
                    className="chip"
                    title={usersText(referenced.get(secret))}
                    disabled={!usable}
                    onClick={() => prefill(secret)}
                  >
                    + {secret}
                  </button>
                ))}
              </div>
            )}
            <form
              className="secret-form"
              onSubmit={(event) => {
                event.preventDefault();
                const stored = name.trim();
                void run(async () => {
                  await api.setSecret(environment.id, stored, value);
                  setName('');
                  setValue('');
                });
              }}
            >
              <label className="field">
                <span>Name</span>
                <input
                  aria-label="Secret name"
                  value={name}
                  disabled={!usable}
                  spellCheck={false}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label className="field">
                <span>Value</span>
                <input
                  ref={valueInput}
                  aria-label="Secret value"
                  type="password"
                  autoComplete="off"
                  value={value}
                  disabled={!usable}
                  onChange={(event) => setValue(event.target.value)}
                />
              </label>
              <button
                type="submit"
                className="primary"
                disabled={!usable || busy || name.trim() === '' || value === ''}
              >
                {names.includes(name.trim()) ? 'Replace secret' : 'Add secret'}
              </button>
            </form>
          </>
        )}
      </div>
    </aside>
  );
}

function NewEnvironmentDialog({
  onCreate,
  onCancel,
}: {
  onCreate(name: string): Promise<void>;
  onCancel(): void;
}) {
  const [name, setName] = useState('');
  return (
    <Dialog
      title="New environment"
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
        For example Staging or Production. Requests read its values, such as
        baseUrl, when they run against it.
      </p>
    </Dialog>
  );
}

/**
 * Environments: named sets of values, such as baseUrl, that requests read when
 * they run, plus each environment's secrets. Values are a draft until saved.
 */
export function EnvironmentsView({
  hidden,
  environments,
  requests,
  workflows,
  selectedId,
  onSelect,
  onCreated,
  onDirtyChange,
}: {
  hidden: boolean;
  environments: Environment[];
  requests: RequestDefinition[];
  workflows: Workflow[];
  selectedId: string | undefined;
  onSelect(id: string | undefined): void;
  /** Adds a new environment to the list before the library reloads. */
  onCreated(environment: Environment): void;
  onDirtyChange(dirty: boolean): void;
}) {
  const api = useApi();
  const [editor, setEditor] = useState<EditHistory<Environment>>();
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [dialog, setDialog] = useState<'new' | 'delete'>();
  const [leaving, setLeaving] = useState<() => void>();
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string>();
  const [protection, setProtection] = useState<SecretProtection>();
  const checks = useRef(createLatest()).current;

  const saved = environments.find((item) => item.id === selectedId);
  const draft = editor?.present;
  const dirty = editor !== undefined && isDirty(editor);
  const referenced = useMemo(
    () => references(requests, workflows),
    [requests, workflows],
  );

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  useEffect(() => {
    api
      .secretProtection()
      .then(setProtection)
      .catch((failure: unknown) => setError(message(failure)));
  }, [api]);

  // Keep a valid selection; one deleted elsewhere with unsaved edits stays.
  useEffect(() => {
    const next = selectionAfterReload(
      selectedId,
      environments.map((item) => item.id),
      editor,
    );
    if (next !== selectedId) onSelect(next);
  }, [environments, selectedId, editor, onSelect]);

  // Start editing the selected environment; a clean draft follows saves.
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
        .checkEnvironment(draft)
        .then((result) => {
          if (isCurrent()) setIssues(result);
        })
        .catch((failure: unknown) => setError(message(failure)));
    }, 150);
    return () => clearTimeout(timer);
  }, [api, draft, checks]);

  const apply = (next: Environment, key?: string) =>
    setEditor((current) =>
      current === undefined ? current : record(current, next, key),
    );

  /** Whether the draft is now saved. */
  async function save(): Promise<boolean> {
    if (editor === undefined || !dirty || saving) return false;
    setSaving(true);
    setError(undefined);
    const sent = editor.present;
    try {
      const stored =
        saved === undefined
          ? await api.createEnvironment(sent)
          : await api.saveEnvironment(sent, editor.base.revision);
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
      return true;
    } catch (failure) {
      if (
        failure instanceof ApiCallError &&
        failure.code === 'REVISION_CONFLICT'
      )
        setConflict(true);
      else setError(message(failure));
      return false;
    } finally {
      setSaving(false);
    }
  }

  /** Goes on to something else, asking first about unsaved changes. */
  function leave(action: () => void) {
    if (dirty) setLeaving(() => action);
    else action();
  }

  function discard() {
    setConflict(false);
    if (saved !== undefined) setEditor(startEditing(saved));
    else {
      setEditor(undefined);
      onSelect(environments[0]?.id);
    }
  }

  // Ctrl+S saves while this view is shown.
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
  const entries = draft === undefined ? [] : Object.entries(draft.values);
  const missingValues =
    draft === undefined
      ? []
      : missingNames(referenced.environment, Object.keys(draft.values));

  return (
    <div className="requests environments" ref={host} hidden={hidden}>
      <nav className="request-list" aria-label="Environments">
        <div className="list-head">
          <strong>Environments</strong>
          <button type="button" onClick={() => leave(() => setDialog('new'))}>
            New
          </button>
        </div>
        <ul>
          {environments.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className={item.id === selectedId ? 'is-current' : ''}
                onClick={() => {
                  if (item.id !== selectedId) leave(() => onSelect(item.id));
                }}
                data-testid={'environment-' + item.id}
              >
                <span className="request-name">{item.name}</span>
                <span className="muted request-path">
                  {typeof item.values['baseUrl'] === 'string'
                    ? item.values['baseUrl']
                    : Object.keys(item.values).length + ' values'}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {environments.length === 0 ? (
          <p className="empty">No environments yet.</p>
        ) : null}
      </nav>

      <section className="request-editor" aria-label="Environment editor">
        {draft === undefined || editor === undefined ? (
          <p className="empty">
            Select an environment, or create one with New.
          </p>
        ) : (
          <>
            <div className="editor-head">
              <code>{draft.id}</code>
              <span className="muted" data-testid="environment-status">
                {saved === undefined
                  ? 'Deleted somewhere else'
                  : dirty
                    ? 'Unsaved changes'
                    : 'Saved'}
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
                This environment was saved elsewhere since you started editing.
                Saving would overwrite it, so it is blocked.
                <button type="button" onClick={discard}>
                  Discard my changes and load it
                </button>
              </div>
            ) : null}
            {saved === undefined ? (
              <div className="banner error" role="alert">
                This environment was deleted elsewhere. Save to create it again
                with your changes, or discard them.
                <button type="button" onClick={discard}>
                  Discard my changes
                </button>
              </div>
            ) : null}
            <div
              // Rows keep typed text, so each environment gets fresh ones.
              key={draft.id}
              className="request-form"
              data-testid="environment-form"
            >
              <TextField
                label="Environment name"
                value={draft.name}
                problem={issuesAt(issues, ['name']).length > 0}
                onChange={(name) => apply({ ...draft, name }, 'name')}
              />
              <fieldset className="table-field" data-testid="values">
                <legend>Values</legend>
                <p className="muted">
                  Non-secret settings, such as baseUrl, that requests read as
                  Environment values. Put tokens and passwords in Secrets.
                </p>
                {draft.id === demoEnvironmentId ? (
                  <p className="muted">
                    The app points baseUrl at its built-in demo API each time it
                    starts.
                  </p>
                ) : null}
                {entries.map(([name, value], index) => (
                  <ValueRow
                    key={index}
                    index={index}
                    name={name}
                    value={value}
                    issues={issuesAt(issues, ['values', name])}
                    users={referenced.environment.get(name)}
                    onRename={(next) =>
                      apply(
                        renameValue(draft, name, next),
                        'values:' + index + ':name',
                      )
                    }
                    onValue={(next, key) =>
                      apply(
                        setValue(draft, name, next),
                        'values:' + index + ':' + key,
                      )
                    }
                    onRemove={() => apply(removeValue(draft, name))}
                  />
                ))}
                <div className="missing">
                  <button
                    type="button"
                    onClick={() =>
                      apply(setValue(draft, newValueName(draft), ''))
                    }
                  >
                    Add value
                  </button>
                  {missingValues.length === 0 ? null : (
                    <>
                      <span className="muted">Referenced but not set:</span>
                      {missingValues.map((name) => (
                        <button
                          key={name}
                          type="button"
                          className="chip"
                          title={usersText(referenced.environment.get(name))}
                          onClick={() => apply(setValue(draft, name, ''))}
                        >
                          + {name}
                        </button>
                      ))}
                    </>
                  )}
                </div>
                <IssueList issues={issuesAt(issues, ['values'])} />
              </fieldset>
              <IssueList
                issues={issues.filter(
                  (issue) =>
                    issue.path[0] !== 'values' && issue.path[0] !== 'name',
                )}
              />
            </div>
          </>
        )}
      </section>

      <SecretsPanel
        key={saved?.id ?? 'none'}
        environment={saved}
        protection={protection}
        referenced={referenced.secret}
      />

      {leaving === undefined ? null : (
        <LeaveDialog
          name={draft?.name ?? 'This'}
          onSave={save}
          onCancel={() => setLeaving(undefined)}
          onLeave={() => {
            setLeaving(undefined);
            leaving();
          }}
        />
      )}
      {dialog === 'new' ? (
        <NewEnvironmentDialog
          onCancel={() => setDialog(undefined)}
          onCreate={async (name) => {
            const created = await api.createEnvironment(
              newEnvironment(
                name,
                environments.map((item) => item.id),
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
          title="Delete environment"
          submitLabel="Delete"
          danger
          canSubmit
          onCancel={() => setDialog(undefined)}
          onSubmit={async () => {
            await api.deleteEnvironment(editor.base.id, editor.base.revision);
            setDialog(undefined);
            setEditor(undefined);
            onSelect(undefined);
          }}
        >
          <p>
            Delete <strong>{editor.base.name}</strong> and its secrets? Past
            runs keep their history.
            {editor.base.id === demoEnvironmentId
              ? ' The app creates the demo environment again when it next starts.'
              : ''}
          </p>
        </Dialog>
      ) : null}
    </div>
  );
}
