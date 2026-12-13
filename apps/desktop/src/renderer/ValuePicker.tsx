import { useState } from 'react';
import type {
  InputDeclaration,
  JsonValue,
  Predicate,
  ValueSpec,
  WorkflowNode,
} from '@project-neo/workflow-core';
import { nodeTitle } from '../shared/describe';
import {
  type CheckList,
  checkList,
  type Field,
  fieldLabel,
  fieldPath,
  fieldsOf,
  fromCheckList,
  isResponse,
  literalText,
  readLiteral,
  type SimpleCheck,
} from '../shared/fields';
import { isValueSpec } from '../shared/request-edit';
import { JsonField } from './Fields';

/** What a value can come from, at one place in a workflow. */
export interface ValueSources {
  /** Steps that always run before, nearest first. */
  steps: WorkflowNode[];
  /** What steps gave in the last run, to choose fields from. */
  outputs: Map<string, JsonValue>;
  inputs: string[];
  environment: string[];
  /** Inside a repeat, which round it is can be used. */
  inRepeat: boolean;
  /** For a repeat's own check: what its last round gave back, if known. */
  roundResult?: { output: JsonValue | undefined };
}

const sourceOf = (value: ValueSpec) =>
  value.kind === 'stepOutput' ? 'step:' + value.nodeId : value.kind;

function shortSample(value: JsonValue | undefined) {
  if (value === undefined) return '';
  if (Array.isArray(value)) return ' (list of ' + value.length + ')';
  if (value !== null && typeof value === 'object') return '';
  const text = JSON.stringify(value);
  return ' = ' + (text.length > 34 ? text.slice(0, 33) + '…' : text);
}

/** Chooses a field of a step's output, by name where a run has shown them. */
function FieldPicker({
  label,
  path,
  output,
  ofResponse,
  onChange,
}: {
  label: string;
  path: string;
  output: JsonValue | undefined;
  ofResponse: boolean;
  onChange(path: string): void;
}) {
  const known = fieldsOf(output);
  const fields: Field[] =
    known.length > 0
      ? known
      : ofResponse
        ? ['/response/status', '/response/json'].map((item) => ({
            path: item,
            label: fieldLabel(item)!,
          }))
        : [{ path: '', label: 'everything' }];
  const listed = fields.some((field) => field.path === path);
  const [typing, setTyping] = useState(false);
  return (
    <>
      <select
        aria-label={label + ' field'}
        value={typing ? 'other' : 'at:' + path}
        onChange={(event) => {
          const { value } = event.target;
          setTyping(value === 'other');
          if (value !== 'other') onChange(value.slice(3));
        }}
      >
        {listed || typing ? null : (
          <option value={'at:' + path}>
            {fieldLabel(path) ?? 'everything'}
          </option>
        )}
        {fields.map((field) => (
          <option key={field.path} value={'at:' + field.path}>
            {field.label}
            {shortSample(field.sample)}
          </option>
        ))}
        <option value="other">Another field…</option>
      </select>
      {typing ? (
        <input
          aria-label={label + ' field name'}
          autoFocus
          placeholder="Such as items[0].id"
          defaultValue={path === '' ? '' : (fieldLabel(path) ?? '')}
          onChange={(event) =>
            onChange(fieldPath(event.target.value, ofResponse))
          }
        />
      ) : null}
      {known.length > 0 || typing ? null : (
        <small className="muted">
          Run the workflow once to choose from its real fields.
        </small>
      )}
    </>
  );
}

function NamePicker({
  label,
  name,
  names,
  nothing,
  onChange,
}: {
  label: string;
  name: string;
  names: string[];
  nothing: string;
  onChange(name: string): void;
}) {
  return (
    <select
      aria-label={label + ' name'}
      value={name}
      onChange={(event) => onChange(event.target.value)}
    >
      {names.includes(name) ? null : (
        <option value={name}>
          {name === ''
            ? names.length === 0
              ? nothing
              : 'Choose one…'
            : name + ' (missing)'}
        </option>
      )}
      {names.map((item) => (
        <option key={item} value={item}>
          {item}
        </option>
      ))}
    </select>
  );
}

/** A fixed value, remembered as typed so that 1.0 or "1 is not rewritten. */
function Literal({
  label,
  value,
  expected,
  onChange,
}: {
  label: string;
  value: JsonValue;
  expected: InputDeclaration['type'] | undefined;
  onChange(value: JsonValue): void;
}) {
  const [text, setText] = useState(() => literalText(value, expected));
  const same =
    JSON.stringify(readLiteral(text, expected)) === JSON.stringify(value);
  return (
    <input
      aria-label={label}
      placeholder="Value"
      value={same ? text : literalText(value, expected)}
      onChange={(event) => {
        setText(event.target.value);
        onChange(readLiteral(event.target.value, expected));
      }}
    />
  );
}

/**
 * Chooses where a value comes from: typed in, an earlier step, one of the
 * workflow's inputs or the environment. Anything else is written as JSON.
 */
export function ValuePicker({
  label,
  value,
  sources,
  expected,
  onChange,
}: {
  label: string;
  value: ValueSpec;
  sources: ValueSources;
  /** The type wanted, where one is declared. */
  expected?: InputDeclaration['type'] | undefined;
  onChange(value: ValueSpec): void;
}) {
  const plain =
    isValueSpec(value) &&
    value.kind !== 'object' &&
    value.kind !== 'array' &&
    value.kind !== 'requestInput' &&
    value.kind !== 'secret';
  const [json, setJson] = useState(!plain);
  const source = json || !plain ? 'json' : sourceOf(value);
  const step =
    plain && value.kind === 'stepOutput'
      ? sources.steps.find((item) => item.id === value.nodeId)
      : undefined;

  const choose = (next: string) => {
    setJson(next === 'json');
    if (next === 'json') return;
    if (next.startsWith('step:')) {
      const id = next.slice(5);
      const target = sources.steps.find((item) => item.id === id);
      onChange({
        kind: 'stepOutput',
        nodeId: id,
        path: target?.type === 'request' ? '/response/json' : '',
      });
    } else if (next === 'literal') onChange({ kind: 'literal', value: '' });
    else if (next === 'loopContext')
      onChange({ kind: 'loopContext', path: '/iteration' });
    else if (next === 'bodyResult') onChange({ kind: 'bodyResult', path: '' });
    else if (next === 'workflowInput')
      onChange({ kind: 'workflowInput', name: sources.inputs[0] ?? '' });
    else if (next === 'environment')
      onChange({ kind: 'environment', name: sources.environment[0] ?? '' });
  };

  return (
    <div className="value-picker">
      <select
        aria-label={label + ' comes from'}
        value={source}
        onChange={(event) => choose(event.target.value)}
      >
        <option value="literal">Fixed value</option>
        {sources.roundResult === undefined ? null : (
          <option value="bodyResult">What the round returned</option>
        )}
        {sources.steps.length === 0 && value.kind !== 'stepOutput' ? null : (
          <optgroup label="From a step">
            {sources.steps.map((item) => (
              <option key={item.id} value={'step:' + item.id}>
                {nodeTitle(item)}
              </option>
            ))}
            {plain && value.kind === 'stepOutput' && step === undefined ? (
              <option value={source}>{value.nodeId} (not available)</option>
            ) : null}
          </optgroup>
        )}
        <optgroup label="From elsewhere">
          <option value="workflowInput">Workflow input</option>
          <option value="environment">Environment value</option>
          {sources.inRepeat || source === 'loopContext' ? (
            <option value="loopContext">Round number</option>
          ) : null}
        </optgroup>
        <option value="json">Written as JSON</option>
      </select>
      {source === 'json' || !plain ? (
        <JsonField
          label={label + ' as JSON'}
          value={value}
          onChange={(next) => onChange(next as ValueSpec)}
        />
      ) : value.kind === 'literal' ? (
        <Literal
          label={label}
          value={value.value}
          expected={expected}
          onChange={(next) => onChange({ kind: 'literal', value: next })}
        />
      ) : value.kind === 'stepOutput' ? (
        <FieldPicker
          key={value.nodeId}
          label={label}
          path={value.path}
          output={sources.outputs.get(value.nodeId)}
          ofResponse={step === undefined || step.type === 'request'}
          onChange={(path) => onChange({ ...value, path })}
        />
      ) : value.kind === 'bodyResult' ? (
        <FieldPicker
          label={label}
          path={value.path}
          output={sources.roundResult?.output}
          ofResponse={
            isResponse(sources.roundResult?.output) ||
            value.path.startsWith('/response')
          }
          onChange={(path) => onChange({ ...value, path })}
        />
      ) : value.kind === 'workflowInput' ? (
        <NamePicker
          label={label}
          name={value.name}
          names={sources.inputs}
          nothing="This workflow has no inputs"
          onChange={(name) => onChange({ ...value, name })}
        />
      ) : value.kind === 'environment' ? (
        <NamePicker
          label={label}
          name={value.name}
          names={sources.environment}
          nothing="This environment has no values"
          onChange={(name) => onChange({ ...value, name })}
        />
      ) : null}
    </div>
  );
}

const operators: Record<SimpleCheck['op'], string> = {
  eq: 'is',
  neq: 'is not',
  gt: 'is more than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  contains: 'includes',
  exists: 'is there',
};

/** The checks of a condition, an assertion or a repeat, one per row. */
export function CheckEditor({
  label,
  value,
  sources,
  onChange,
}: {
  label: string;
  value: Predicate;
  sources: ValueSources;
  onChange(value: Predicate): void;
}) {
  let list: CheckList | undefined;
  try {
    list = checkList(value);
  } catch {
    list = undefined;
  }
  const [json, setJson] = useState(list === undefined);
  const set = (checks: SimpleCheck[], join = list!.join) =>
    onChange(fromCheckList({ join, checks }));
  return (
    <fieldset className="table-field checks-field">
      <legend>{label}</legend>
      {json || list === undefined ? (
        <JsonField
          label={label}
          value={value}
          onChange={(next) => onChange(next as Predicate)}
        />
      ) : (
        <>
          {list.checks.length < 2 ? null : (
            <select
              aria-label="How checks combine"
              value={list.join}
              onChange={(event) =>
                set(list.checks, event.target.value as 'and' | 'or')
              }
            >
              <option value="and">All of these are true</option>
              <option value="or">Any of these is true</option>
            </select>
          )}
          {list.checks.map((check, index) => {
            const name = list.checks.length < 2 ? '' : ' ' + (index + 1);
            const change = (next: SimpleCheck) =>
              set(list.checks.map((item, at) => (at === index ? next : item)));
            const left = check.op === 'exists' ? check.value : check.left;
            return (
              <div key={index} className="check-row">
                <ValuePicker
                  label={'Value' + name}
                  value={left}
                  sources={sources}
                  onChange={(next) =>
                    change(
                      check.op === 'exists'
                        ? { ...check, value: next }
                        : { ...check, left: next },
                    )
                  }
                />
                <div className="check-operator">
                  <select
                    aria-label={'Comparison' + name}
                    value={check.op}
                    onChange={(event) => {
                      const op = event.target.value as SimpleCheck['op'];
                      change(
                        op === 'exists'
                          ? { op, value: left }
                          : {
                              op,
                              left,
                              right:
                                check.op === 'exists'
                                  ? { kind: 'literal', value: '' }
                                  : check.right,
                            },
                      );
                    }}
                  >
                    {Object.entries(operators).map(([op, text]) => (
                      <option key={op} value={op}>
                        {text}
                      </option>
                    ))}
                  </select>
                  {list.checks.length < 2 ? null : (
                    <button
                      type="button"
                      className="icon"
                      aria-label={'Remove check' + name}
                      onClick={() =>
                        set(list.checks.filter((_item, at) => at !== index))
                      }
                    >
                      ×
                    </button>
                  )}
                </div>
                {check.op === 'exists' ? null : (
                  <ValuePicker
                    label={'Compared with' + name}
                    value={check.right}
                    sources={sources}
                    onChange={(next) => change({ ...check, right: next })}
                  />
                )}
              </div>
            );
          })}
          <button
            type="button"
            className="link"
            onClick={() => set([...list.checks, list.checks.at(-1)!])}
          >
            Add another check
          </button>
        </>
      )}
      {list === undefined ? (
        <small className="muted">
          This check is nested, so it is shown as JSON.
        </small>
      ) : (
        <button type="button" className="link" onClick={() => setJson(!json)}>
          {json ? 'Back to choosing' : 'Edit as JSON'}
        </button>
      )}
    </fieldset>
  );
}
