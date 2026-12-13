import type { InputDeclaration, JsonValue } from '@project-neo/workflow-core';

/** What was typed for each input, by name. */
export type InputTexts = Record<string, string>;

/** A value as it is typed: text as it is, everything else as JSON. */
export function inputText(value: JsonValue | undefined): string {
  if (value === undefined) return '';
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function read(
  declaration: InputDeclaration,
  text: string,
): { value: JsonValue } | { problem: string } {
  const { type } = declaration;
  if (type === 'string') return { value: text };
  let value: JsonValue | undefined;
  try {
    value = JSON.parse(text) as JsonValue;
  } catch {
    value = undefined;
  }
  switch (type) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
        ? { value }
        : { problem: 'Enter a number.' };
    case 'boolean':
      return typeof value === 'boolean'
        ? { value }
        : { problem: 'Choose true or false.' };
    case 'array':
      return Array.isArray(value)
        ? { value }
        : { problem: 'Enter a JSON list, such as ["a", "b"].' };
    case 'object':
      return value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value)
        ? { value }
        : { problem: 'Enter a JSON object, such as {"id": 1}.' };
  }
}

/**
 * The values to start a run with. An input left empty is not sent, so its
 * default applies; problems says what is wrong with the others.
 */
export function readInputs(
  declarations: Record<string, InputDeclaration>,
  texts: InputTexts,
): { values: Record<string, JsonValue>; problems: Record<string, string> } {
  const values: Record<string, JsonValue> = {};
  const problems: Record<string, string> = {};
  for (const [name, declaration] of Object.entries(declarations)) {
    const text = texts[name] ?? '';
    if (text.trim() === '') {
      if (declaration.required && declaration.default === undefined)
        problems[name] = 'Needed to run.';
      continue;
    }
    const result = read(declaration, text);
    if ('problem' in result) problems[name] = result.problem;
    else values[name] = result.value;
  }
  return { values, problems };
}
