import type { Workflow } from '@project-neo/workflow-core';

/** An editing session on one workflow: the saved version and undo/redo. */
export interface EditHistory {
  /** The saved workflow the draft started from; its revision is saved against. */
  base: Workflow;
  present: Workflow;
  past: Workflow[];
  future: Workflow[];
  /** Consecutive changes with the same key, such as typing, undo together. */
  lastKey: string | undefined;
}

const limit = 100;

/** JSON with sorted keys, so equal workflows compare equal. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : item,
  );
}

export function sameWorkflow(a: Workflow, b: Workflow) {
  return canonical({ ...a, revision: 0 }) === canonical({ ...b, revision: 0 });
}

export function startEditing(base: Workflow): EditHistory {
  return { base, present: base, past: [], future: [], lastKey: undefined };
}

/** Records a change. A change that alters nothing is ignored. */
export function record(
  history: EditHistory,
  next: Workflow,
  key?: string,
): EditHistory {
  if (sameWorkflow(next, history.present)) return history;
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

export function undo(history: EditHistory): EditHistory {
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

export function redo(history: EditHistory): EditHistory {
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
export function settle(history: EditHistory): EditHistory {
  return history.lastKey === undefined
    ? history
    : { ...history, lastKey: undefined };
}

export function isDirty(history: EditHistory) {
  return !sameWorkflow(history.present, history.base);
}

/**
 * The workflow to show after the library reloads. A workflow deleted
 * elsewhere stays selected while it has unsaved edits, so they are not lost.
 */
export function workflowAfterReload(
  current: string | undefined,
  ids: string[],
  editor: EditHistory | undefined,
): string | undefined {
  if (current !== undefined && ids.includes(current)) return current;
  if (current !== undefined && editor?.base.id === current && isDirty(editor))
    return current;
  return ids[0];
}
