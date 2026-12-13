import { useState } from 'react';
import type {
  RequestDefinition,
  ValidationIssue,
  ValueSpec,
} from '@project-neo/workflow-core';
import {
  convertValue,
  inputTypes,
  issuesAt,
  methods,
  newInputName,
  renameInput,
  type SimpleValue,
  isValueSpec,
  simpleValue,
  withPath,
} from '../shared/request-edit';
import { IssueList, JsonField, NumberField, TextField } from './Fields';

/** Applies a new request draft. Changes with the same key undo together. */
export type ApplyRequest = (next: RequestDefinition, key?: string) => void;

export interface Suggestions {
  environment: string[];
  inputs: string[];
}

const sourceLabels: Record<SimpleValue['kind'], string> = {
  text: 'Text',
  environment: 'Environment',
  secret: 'Secret',
  requestInput: 'Input',
  template: 'Template',
};

/**
 * A value given as fixed text, a named environment value, secret or request
 * input (names are suggested from the form's datalists), or, for anything
 * else, a JSON template.
 */
function ValueField({
  label,
  value,
  onChange,
  issues,
  compact = false,
}: {
  label: string;
  value: ValueSpec;
  onChange(value: ValueSpec, key: string): void;
  issues: ValidationIssue[];
  compact?: boolean;
}) {
  const simple = simpleValue(value);
  // Template is a choice as well as a fallback, so remember it explicitly.
  const [template, setTemplate] = useState(simple.kind === 'template');
  const kind = template ? 'template' : simple.kind;
  const list =
    kind === 'environment'
      ? 'environment-names'
      : kind === 'requestInput'
        ? 'input-names'
        : undefined;
  return (
    <div className={'field value-field' + (compact ? ' compact' : '')}>
      {compact ? null : <span>{label}</span>}
      <div className="value-row">
        <select
          aria-label={label + ' source'}
          value={kind}
          onChange={(event) => {
            const next = event.target.value as SimpleValue['kind'];
            setTemplate(next === 'template');
            if (next !== 'template')
              onChange(convertValue(value, next), label + ':source');
          }}
        >
          {(Object.keys(sourceLabels) as SimpleValue['kind'][]).map((item) => (
            <option key={item} value={item}>
              {sourceLabels[item]}
            </option>
          ))}
        </select>
        {kind === 'template' ? null : (
          <input
            aria-label={label}
            list={list}
            aria-invalid={issues.length > 0}
            placeholder={
              simple.kind === 'text' ? 'Value' : sourceLabels[kind] + ' name'
            }
            value={
              simple.kind === 'text'
                ? simple.text
                : simple.kind === 'template'
                  ? ''
                  : simple.name
            }
            onChange={(event) =>
              onChange(
                simple.kind === 'text' || simple.kind === 'template'
                  ? { kind: 'literal', value: event.target.value }
                  : { kind: simple.kind, name: event.target.value },
                label,
              )
            }
          />
        )}
      </div>
      {kind === 'template' ? (
        <JsonField
          label={label + ' template'}
          value={value}
          problem={issues.length > 0}
          onChange={(next) => onChange(next as ValueSpec, label + ':template')}
        />
      ) : null}
      {compact ? null : <IssueList issues={issues} />}
    </div>
  );
}

function Parameters({
  field,
  title,
  request,
  apply,
  issues,
}: {
  field: 'headers' | 'query';
  title: string;
  request: RequestDefinition;
  apply: ApplyRequest;
  issues: ValidationIssue[];
}) {
  const rows = request[field];
  const set = (next: typeof rows, key?: string) =>
    apply({ ...request, [field]: next }, key);
  return (
    <fieldset className="table-field" data-testid={field}>
      <legend>{title}</legend>
      {rows.length === 0 ? <p className="muted">None.</p> : null}
      {rows.map((row, index) => (
        <div key={index} className="param-row">
          <input
            type="checkbox"
            aria-label={title + ' ' + (index + 1) + ' enabled'}
            checked={row.enabled}
            onChange={(event) =>
              set(
                rows.map((item, at) =>
                  at === index
                    ? { ...item, enabled: event.target.checked }
                    : item,
                ),
              )
            }
          />
          <input
            aria-label={title + ' ' + (index + 1) + ' name'}
            placeholder="Name"
            value={row.name}
            aria-invalid={issuesAt(issues, [field, index, 'name']).length > 0}
            onChange={(event) =>
              set(
                rows.map((item, at) =>
                  at === index ? { ...item, name: event.target.value } : item,
                ),
                field + ':' + index + ':name',
              )
            }
          />
          <ValueField
            compact
            label={title + ' ' + (index + 1) + ' value'}
            value={row.value}
            issues={issuesAt(issues, [field, index, 'value'])}
            onChange={(value, key) =>
              set(
                rows.map((item, at) =>
                  at === index ? { ...item, value } : item,
                ),
                field + ':' + key,
              )
            }
          />
          <button
            type="button"
            className="icon"
            aria-label={'Remove ' + title.toLowerCase() + ' ' + (index + 1)}
            onClick={() => set(rows.filter((_item, at) => at !== index))}
          >
            ×
          </button>
        </div>
      ))}
      <IssueList issues={issues} />
      <button
        type="button"
        className="link"
        onClick={() =>
          set([
            ...rows,
            { name: '', value: { kind: 'literal', value: '' }, enabled: true },
          ])
        }
      >
        Add {field === 'headers' ? 'header' : 'query parameter'}
      </button>
    </fieldset>
  );
}

function Inputs({
  request,
  apply,
  issues,
}: {
  request: RequestDefinition;
  apply: ApplyRequest;
  issues: ValidationIssue[];
}) {
  const entries = Object.entries(request.inputs);
  const setDeclaration = (
    name: string,
    change: Partial<RequestDefinition['inputs'][string]>,
  ) =>
    apply({
      ...request,
      inputs: {
        ...request.inputs,
        [name]: { ...request.inputs[name]!, ...change },
      },
    });
  return (
    <fieldset className="table-field" data-testid="inputs">
      <legend>Inputs</legend>
      <p className="muted">
        Values each workflow step gives this request. Use them below as Input,
        or as {'{name}'} in the path.
      </p>
      {entries.map(([name, declaration], index) => (
        <div key={index} className="input-row">
          <input
            aria-label={'Input ' + (index + 1) + ' name'}
            value={name}
            aria-invalid={issuesAt(issues, ['inputs', name]).length > 0}
            onChange={(event) =>
              apply(
                renameInput(request, name, event.target.value),
                'inputs:' + index + ':name',
              )
            }
          />
          <select
            aria-label={'Input ' + (index + 1) + ' type'}
            value={declaration.type}
            onChange={(event) => {
              const { default: _default, ...rest } = declaration;
              apply({
                ...request,
                inputs: {
                  ...request.inputs,
                  [name]: {
                    ...rest,
                    type: event.target.value as typeof declaration.type,
                  },
                },
              });
            }}
          >
            {inputTypes.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
          <label className="check">
            <input
              type="checkbox"
              checked={declaration.required}
              onChange={(event) =>
                setDeclaration(name, { required: event.target.checked })
              }
            />
            required
          </label>
          <button
            type="button"
            className="icon"
            aria-label={'Remove input ' + name}
            onClick={() =>
              apply({
                ...request,
                inputs: Object.fromEntries(
                  entries.filter(([other]) => other !== name),
                ),
              })
            }
          >
            ×
          </button>
        </div>
      ))}
      <IssueList issues={issuesAt(issues, ['inputs'])} />
      <button
        type="button"
        className="link"
        onClick={() =>
          apply({
            ...request,
            inputs: {
              ...request.inputs,
              [newInputName(request)]: { type: 'string', required: true },
            },
          })
        }
      >
        Add input
      </button>
    </fieldset>
  );
}

function Body({
  request,
  apply,
  issues,
}: {
  request: RequestDefinition;
  apply: ApplyRequest;
  issues: ValidationIssue[];
}) {
  const body = request.body ?? { kind: 'none' as const };
  // A template being typed may not be a value spec yet; treat it as one.
  const literal =
    body.kind === 'json' &&
    isValueSpec(body.value) &&
    body.value.kind === 'literal'
      ? body.value
      : undefined;
  const [template, setTemplate] = useState(
    body.kind === 'json' && literal === undefined,
  );
  const { body: _body, ...withoutBody } = request;
  return (
    <fieldset className="table-field" data-testid="body">
      <legend>Body</legend>
      <div className="value-row">
        <select
          aria-label="Body type"
          value={body.kind}
          onChange={(event) => {
            const kind = event.target.value;
            setTemplate(false);
            apply(
              kind === 'json'
                ? {
                    ...request,
                    body: {
                      kind: 'json',
                      value: { kind: 'literal', value: {} },
                    },
                  }
                : kind === 'text'
                  ? {
                      ...request,
                      body: {
                        kind: 'text',
                        value: { kind: 'literal', value: '' },
                      },
                    }
                  : withoutBody,
            );
          }}
        >
          <option value="none">No body</option>
          <option value="json">JSON</option>
          <option value="text">Text</option>
        </select>
        {body.kind === 'json' ? (
          <label className="check">
            <input
              type="checkbox"
              checked={template}
              onChange={(event) => {
                setTemplate(event.target.checked);
                if (!event.target.checked && literal === undefined)
                  apply({
                    ...request,
                    body: {
                      kind: 'json',
                      value: { kind: 'literal', value: {} },
                    },
                  });
              }}
            />
            Build from inputs (template)
          </label>
        ) : null}
      </div>
      {body.kind === 'json' && !template && literal !== undefined ? (
        <JsonField
          label="JSON body"
          value={literal.value}
          problem={issues.length > 0}
          onChange={(value) =>
            apply(
              {
                ...request,
                body: {
                  kind: 'json',
                  value: {
                    kind: 'literal',
                    value: value as typeof literal.value,
                  },
                },
              },
              'body:json',
            )
          }
        />
      ) : null}
      {body.kind === 'json' && template ? (
        <JsonField
          label="JSON body template"
          value={body.value}
          problem={issues.length > 0}
          onChange={(value) =>
            apply(
              { ...request, body: { kind: 'json', value: value as ValueSpec } },
              'body:template',
            )
          }
        />
      ) : null}
      {body.kind === 'text' ? (
        <ValueField
          label="Text body"
          value={body.value}
          issues={issues}
          onChange={(value, key) =>
            apply({ ...request, body: { kind: 'text', value } }, 'body:' + key)
          }
        />
      ) : null}
      {body.kind === 'text' ? null : <IssueList issues={issues} />}
    </fieldset>
  );
}

const secret = (name: string): ValueSpec => ({ kind: 'secret', name });

function Auth({
  request,
  apply,
  issues,
}: {
  request: RequestDefinition;
  apply: ApplyRequest;
  issues: ValidationIssue[];
}) {
  const auth = request.auth ?? { kind: 'none' as const };
  const { auth: _auth, ...withoutAuth } = request;
  const value = (
    label: string,
    spec: ValueSpec,
    field: string,
    change: (spec: ValueSpec) => RequestDefinition['auth'],
  ) => (
    <ValueField
      label={label}
      value={spec}
      issues={issuesAt(issues, ['auth', field])}
      onChange={(next, key) =>
        apply({ ...request, auth: change(next)! }, 'auth:' + key)
      }
    />
  );
  return (
    <fieldset className="table-field" data-testid="auth">
      <legend>Authentication</legend>
      <select
        aria-label="Authentication type"
        value={auth.kind}
        onChange={(event) => {
          const kind = event.target.value;
          apply(
            kind === 'basic'
              ? {
                  ...request,
                  auth: {
                    kind,
                    username: { kind: 'literal', value: '' },
                    password: secret('password'),
                  },
                }
              : kind === 'bearer'
                ? { ...request, auth: { kind, token: secret('token') } }
                : kind === 'apiKey'
                  ? {
                      ...request,
                      auth: {
                        kind,
                        name: 'X-API-Key',
                        in: 'header',
                        value: secret('apiKey'),
                      },
                    }
                  : withoutAuth,
          );
        }}
      >
        <option value="none">None</option>
        <option value="bearer">Bearer token</option>
        <option value="basic">Basic (user and password)</option>
        <option value="apiKey">API key</option>
      </select>
      {auth.kind === 'bearer'
        ? value('Token', auth.token, 'token', (token) => ({ ...auth, token }))
        : null}
      {auth.kind === 'basic' ? (
        <>
          {value('Username', auth.username, 'username', (username) => ({
            ...auth,
            username,
          }))}
          {value('Password', auth.password, 'password', (password) => ({
            ...auth,
            password,
          }))}
        </>
      ) : null}
      {auth.kind === 'apiKey' ? (
        <>
          <div className="value-row">
            <TextField
              label="Key name"
              value={auth.name}
              onChange={(name) =>
                apply({ ...request, auth: { ...auth, name } }, 'auth:name')
              }
            />
            <label className="field">
              <span>Sent in</span>
              <select
                aria-label="Sent in"
                value={auth.in}
                onChange={(event) =>
                  apply({
                    ...request,
                    auth: {
                      ...auth,
                      in: event.target.value as typeof auth.in,
                    },
                  })
                }
              >
                <option value="header">Header</option>
                <option value="query">Query</option>
              </select>
            </label>
          </div>
          {value('Key value', auth.value, 'value', (next) => ({
            ...auth,
            value: next,
          }))}
        </>
      ) : null}
      <p className="muted">
        Use Secret for credentials: secrets are resolved when the request is
        sent and are never stored with it.
      </p>
    </fieldset>
  );
}

/** The editable form for one saved request. */
export function RequestForm({
  request,
  apply,
  issues,
  environmentNames,
}: {
  request: RequestDefinition;
  apply: ApplyRequest;
  issues: ValidationIssue[];
  environmentNames: string[];
}) {
  const suggestions: Suggestions = {
    environment: environmentNames,
    inputs: Object.keys(request.inputs),
  };
  const general = issues.filter(
    (issue) =>
      issue.path.length === 0 ||
      ['id', 'revision', 'name', 'method', 'timeoutMs'].includes(
        String(issue.path[0]),
      ),
  );
  return (
    <div className="request-form" data-testid="request-form">
      <datalist id="environment-names">
        {suggestions.environment.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <datalist id="input-names">
        {suggestions.inputs.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <IssueList issues={general} />
      <TextField
        label="Request name"
        value={request.name}
        problem={issuesAt(issues, ['name']).length > 0}
        onChange={(name) => apply({ ...request, name }, 'name')}
      />
      <div className="url-row">
        <label className="field">
          <span>Method</span>
          <select
            aria-label="Method"
            value={request.method}
            onChange={(event) =>
              apply({
                ...request,
                method: event.target.value as RequestDefinition['method'],
              })
            }
          >
            {methods.map((method) => (
              <option key={method} value={method}>
                {method}
              </option>
            ))}
          </select>
        </label>
        <ValueField
          label="Base URL"
          value={request.url.base}
          issues={issuesAt(issues, ['url', 'base'])}
          onChange={(base, key) =>
            apply({ ...request, url: { ...request.url, base } }, 'url:' + key)
          }
        />
        <TextField
          label="Path"
          value={request.url.path}
          placeholder="/items/{id}"
          problem={issuesAt(issues, ['url', 'path']).length > 0}
          onChange={(path) => apply(withPath(request, path), 'url:path')}
        />
      </div>
      <IssueList issues={issuesAt(issues, ['url', 'path'])} />
      <Inputs request={request} apply={apply} issues={issues} />
      <Parameters
        field="query"
        title="Query"
        request={request}
        apply={apply}
        issues={issuesAt(issues, ['query'])}
      />
      <Parameters
        field="headers"
        title="Headers"
        request={request}
        apply={apply}
        issues={issuesAt(issues, ['headers'])}
      />
      <Body
        key={request.id + ':' + (request.body?.kind ?? 'none')}
        request={request}
        apply={apply}
        issues={issuesAt(issues, ['body'])}
      />
      <Auth
        request={request}
        apply={apply}
        issues={issuesAt(issues, ['auth'])}
      />
      <NumberField
        label="Timeout (ms)"
        value={request.timeoutMs}
        min={1}
        onChange={(timeoutMs) => apply({ ...request, timeoutMs }, 'timeout')}
      />
    </div>
  );
}
