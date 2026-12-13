import { useEffect, useRef, useState } from 'react';
import type { ValidationIssue } from '@project-neo/workflow-core';
import { issueField } from '../shared/issues';
import { CodeEditor } from './CodeEditor';

function same(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * A CodeMirror field for a JSON value. The draft changes only when the text is
 * valid JSON; outside changes, such as undo, replace the text.
 */
export function JsonField({
  label,
  value,
  onChange,
  problem = false,
}: {
  label: string;
  value: unknown;
  onChange(value: unknown): void;
  /** Marks the field, for example when it has validation issues. */
  problem?: boolean;
}) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [invalid, setInvalid] = useState(false);
  const current = useRef({ text, value });
  current.current.text = text;
  useEffect(() => {
    // Only a different value from outside replaces what is being typed.
    if (same(current.current.value, value)) return;
    current.current.value = value;
    let matches = false;
    try {
      matches = same(JSON.parse(current.current.text), value);
    } catch {
      matches = false;
    }
    if (!matches) {
      setText(JSON.stringify(value, null, 2));
      setInvalid(false);
    }
  }, [value]);
  return (
    <div className="field">
      <span>{label}</span>
      <CodeEditor
        label={label}
        value={text}
        invalid={invalid || problem}
        onChange={(next) => {
          setText(next);
          try {
            const parsed: unknown = JSON.parse(next);
            setInvalid(false);
            current.current.value = parsed;
            onChange(parsed);
          } catch {
            setInvalid(true);
          }
        }}
      />
      {invalid ? (
        <small className="field-error">Not valid JSON yet.</small>
      ) : null}
    </div>
  );
}

/** A whole-number field that changes the draft only for valid numbers. */
export function NumberField({
  label,
  value,
  min,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  onChange(value: number): void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText((current) => (Number(current) === value ? current : String(value)));
  }, [value]);
  const valid = (input: string) =>
    /^\d+$/.test(input.trim()) && Number(input) >= min;
  return (
    <label className="field">
      <span>{label}</span>
      <input
        aria-label={label}
        inputMode="numeric"
        value={text}
        aria-invalid={!valid(text)}
        onChange={(event) => {
          setText(event.target.value);
          if (valid(event.target.value)) onChange(Number(event.target.value));
        }}
      />
      {valid(text) ? null : (
        <small className="field-error">
          Enter a whole number of at least {min}.
        </small>
      )}
    </label>
  );
}

export function TextField({
  label,
  value,
  placeholder,
  onChange,
  problem = false,
}: {
  label: string;
  value: string;
  placeholder?: string | undefined;
  onChange(value: string): void;
  problem?: boolean;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        aria-label={label}
        value={value}
        placeholder={placeholder}
        aria-invalid={problem}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

/** Explains a workflow or step to people. Empty means there is none. */
export function NoteField({
  value,
  placeholder,
  onChange,
}: {
  value: string | undefined;
  placeholder: string;
  onChange(value: string | undefined): void;
}) {
  return (
    <label className="field">
      <span>Note</span>
      <textarea
        aria-label="Note"
        rows={3}
        maxLength={500}
        value={value ?? ''}
        placeholder={placeholder}
        onChange={(event) =>
          onChange(event.target.value === '' ? undefined : event.target.value)
        }
      />
    </label>
  );
}

export function IssueList({ issues }: { issues: ValidationIssue[] }) {
  if (issues.length === 0) return null;
  return (
    <ul className="issue-list" data-testid="inspector-issues">
      {issues.map((issue, index) => (
        <li key={index}>
          {issue.message}
          {issueField(issue) === '' ? null : (
            <>
              {' '}
              <code>{issueField(issue)}</code>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
