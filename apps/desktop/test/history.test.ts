import { describe, expect, test } from '@jest/globals';
import {
  isDirty,
  record,
  redo,
  sameWorkflow,
  settle,
  startEditing,
  undo,
} from '../src/shared/history';
import { newWorkflow } from '../src/shared/edit';

const base = newWorkflow('History', []);
const named = (name: string) => ({ ...base, name });

describe('edit history', () => {
  test('undoes and redoes changes in order', () => {
    let history = startEditing(base);
    expect(isDirty(history)).toBe(false);
    history = record(history, named('A'));
    history = record(history, named('B'));
    expect(history.present.name).toBe('B');
    expect(isDirty(history)).toBe(true);

    history = undo(history);
    expect(history.present.name).toBe('A');
    history = undo(history);
    expect(history.present.name).toBe('History');
    expect(isDirty(history)).toBe(false);
    expect(undo(history)).toBe(history);

    history = redo(redo(history));
    expect(history.present.name).toBe('B');
    expect(redo(history)).toBe(history);
  });

  test('a new change clears redo, and a change that alters nothing is ignored', () => {
    let history = record(startEditing(base), named('A'));
    history = record(undo(history), named('C'));
    expect(history.future).toEqual([]);
    expect(record(history, named('C'))).toBe(history);
  });

  test('changes with the same key undo together until settled', () => {
    let history = startEditing(base);
    for (const name of ['T', 'Ty', 'Typ'])
      history = record(history, named(name), 'name');
    expect(history.past).toHaveLength(1);
    expect(undo(history).present.name).toBe('History');

    history = settle(history);
    expect(settle(history)).toBe(history);
    history = record(history, named('Typed'), 'name');
    expect(history.past).toHaveLength(2);
    expect(undo(history).present.name).toBe('Typ');
  });

  test('keeps a bounded number of undo steps', () => {
    let history = startEditing(base);
    for (let index = 0; index < 150; index++)
      history = record(history, named('n' + index));
    expect(history.past).toHaveLength(100);
  });

  test('compares workflows by content, ignoring key order and revision', () => {
    const reordered = Object.fromEntries(
      Object.entries(base).reverse(),
    ) as typeof base;
    expect(sameWorkflow(reordered, { ...base, revision: 7 })).toBe(true);
    expect(sameWorkflow(base, named('Other'))).toBe(false);
  });
});
