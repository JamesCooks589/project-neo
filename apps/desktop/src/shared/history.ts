import type { Workflow } from '@project-neo/workflow-core';

/** A saved definition: a workflow or a request. */
export interface Definition {
  id: string;
  revision: number;
}

/** An editing session on one definition: the saved version and undo/redo. */
export interface EditHistory<T extends Definition = Workflow> {
  /** The saved version the draft started from; its revision is saved against. */
  base: T;
  present: T;
  past: T[];
  future: T[];
  /** Consecutive changes with the same key, such as typing, undo together. */
  lastKey: string | undefined;
}

const limit = 100;

/** JSON with sorted keys, so equal definitions compare equal. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : item,
  );
}

/** Equal content, ignoring key order and revision. */
export function sameDefinition<T extends Definition>(a: T, b: T) {
  return canonical({ ...a, revision: 0 }) === canonical({ ...b, revision: 0 });
}
export const sameWorkflow: (a: Workflow, b: Workflow) => boolean =
  sameDefinition;

export function startEditing<T extends Definition>(base: T): EditHistory<T> {
  return { base, present: base, past: [], future: [], lastKey: undefined };
}

/** Records a change. A change that alters nothing is ignored. */
export function record<T extends Definition>(
  history: EditHistory<T>,
  next: T,
  key?: string,
): EditHistory<T> {
  if (sameDefinition(next, history.present)) return history;
  if (key !== undefined && key === history.lastKey && history.past.length > 0)
    return { ...history, present: next, future: [], lastKey: key };
  return {
    ...history,
    present: next,
    past: [...history.past, history.present].slice(-limit),
    future: [],
    lastKey: key,
  };
}

export function undo<T extends Definition>(
  history: EditHistory<T>,
): EditHistory<T> {
  const previous = history.past.at(-1);
  if (previous === undefined) return history;
  return {
    ...history,
    present: previous,
    past: history.past.slice(0, -1),
    future: [history.present, ...history.future],
    lastKey: undefined,
  };
}

export function redo<T extends Definition>(
  history: EditHistory<T>,
): EditHistory<T> {
  const [next, ...future] = history.future;
  if (next === undefined) return history;
  return {
    ...history,
    present: next,
    past: [...history.past, history.present],
    future,
    lastKey: undefined,
  };
}

/** Ends coalescing, so the next change starts its own undo step. */
export function settle<T extends Definition>(
  history: EditHistory<T>,
): EditHistory<T> {
  return history.lastKey === undefined
    ? history
    : { ...history, lastKey: undefined };
}

export function isDirty<T extends Definition>(history: EditHistory<T>) {
  return !sameDefinition(history.present, history.base);
}

/**
 * What to show after the library reloads. A workflow or request deleted
 * elsewhere stays selected while it has unsaved edits, so they are not lost.
 */
export function selectionAfterReload(
  current: string | undefined,
  ids: string[],
  editor: EditHistory<Definition> | undefined,
): string | undefined {
  if (current !== undefined && ids.includes(current)) return current;
  if (current !== undefined && editor?.base.id === current && isDirty(editor))
    return current;
  return ids[0];
}
