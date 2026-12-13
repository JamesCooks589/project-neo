import { useState } from 'react';
import type { InputDeclaration, JsonValue } from '@project-neo/workflow-core';
import { type InputTexts, inputText, readInputs } from '../shared/run-inputs';
import { Dialog } from './Dialogs';

/** Asks for the values a workflow needs before it runs. */
export function RunDialog({
  name,
  inputs,
  last,
  submitLabel,
  onRun,
  onCancel,
}: {
  name: string;
  inputs: Record<string, InputDeclaration>;
  /** What was filled in last time, kept until the app closes. */
  last: InputTexts | undefined;
  submitLabel: string;
  onRun(values: Record<string, JsonValue>, texts: InputTexts): Promise<void>;
  onCancel(): void;
}) {
  const [texts, setTexts] = useState<InputTexts>(() =>
    Object.fromEntries(
      Object.entries(inputs).map(([key, declaration]) => [
        key,
        last?.[key] ?? inputText(declaration.default),
      ]),
    ),
  );
  const [touched, setTouched] = useState(new Set<string>());
  const { values, problems } = readInputs(inputs, texts);
  const set = (key: string, text: string) => {
    setTexts({ ...texts, [key]: text });
    setTouched(new Set(touched).add(key));
  };
  return (
    <Dialog
      title={'Run ' + name}
      submitLabel={submitLabel}
      canSubmit={Object.keys(problems).length === 0}
      onSubmit={() => onRun(values, texts)}
      onCancel={onCancel}
    >
      <p className="muted">This workflow starts from values you give it.</p>
      {Object.entries(inputs).map(([key, declaration], index) => {
        // Nothing is marked wrong before it has been filled in.
        const problem = touched.has(key) ? problems[key] : undefined;
        const shared = {
          'aria-label': key,
          'aria-invalid': problem !== undefined,
          autoFocus: index === 0,
          value: texts[key] ?? '',
          onChange: (event: { target: { value: string } }) =>
            set(key, event.target.value),
        };
        return (
          <label className="field" key={key}>
            <span>
              {key}
              {declaration.required && declaration.default === undefined
                ? ''
                : ' (optional)'}
            </span>
            {declaration.type === 'boolean' ? (
              <select {...shared}>
                <option value="">Not set</option>
                <option value="true">true</option>
                <option value="false">false</option>
              </select>
            ) : declaration.type === 'array' ||
              declaration.type === 'object' ? (
              <textarea
                {...shared}
                rows={4}
                className="code"
                placeholder={
                  declaration.type === 'array' ? '["a", "b"]' : '{"id": 1}'
                }
              />
            ) : (
              <input
                {...shared}
                inputMode={declaration.type === 'number' ? 'decimal' : 'text'}
              />
            )}
            {problem === undefined ? null : (
              <small className="field-error">{problem}</small>
            )}
          </label>
        );
      })}
    </Dialog>
  );
}
