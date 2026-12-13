import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RequestDefinition } from '@project-neo/workflow-core';
import { stepChoices } from '../shared/describe';
import type { NodeType } from '../shared/edit';
import { matchesSearch } from '../shared/search';

/**
 * Chooses a step to add, shown where the user asked for it. Saved requests
 * are listed by name, so calling an endpoint is one choice, not two.
 */
export function AddStep({
  at,
  types,
  requests,
  onAdd,
  onNewRequest,
  onClose,
}: {
  /** Where to open, within the board. */
  at: { x: number; y: number };
  types: NodeType[];
  requests: RequestDefinition[];
  onAdd(type: NodeType, request?: RequestDefinition): void;
  onNewRequest(): void;
  onClose(): void;
}) {
  const [search, setSearch] = useState('');
  const host = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!host.current?.contains(event.target as globalThis.Node))
        close.current();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, []);
  // Kept inside the board when opened near its right or bottom edge.
  const [place, setPlace] = useState(at);
  useLayoutEffect(() => {
    const box = host.current;
    const board = box?.offsetParent;
    if (box == null || board == null) return;
    setPlace({
      x: Math.max(12, Math.min(at.x, board.clientWidth - 12 - box.offsetWidth)),
      y: Math.max(
        12,
        Math.min(at.y, board.clientHeight - 12 - box.offsetHeight),
      ),
    });
  }, [at.x, at.y]);

  const steps = types.filter(
    (type) =>
      type !== 'request' &&
      matchesSearch(search, stepChoices[type].label, stepChoices[type].hint),
  );
  const calls = types.includes('request')
    ? requests.filter((item) =>
        matchesSearch(search, item.name, item.method, item.url.path),
      )
    : [];
  const entries = () => [
    ...(host.current?.querySelectorAll<HTMLButtonElement>('li button') ?? []),
  ];

  return (
    <div
      className="add-step"
      role="dialog"
      aria-label="Add a step"
      ref={host}
      style={{ left: place.x, top: place.y }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const list = entries();
          const index = list.indexOf(
            document.activeElement as HTMLButtonElement,
          );
          const next = index + (event.key === 'ArrowDown' ? 1 : -1);
          list[Math.max(0, Math.min(next, list.length - 1))]?.focus();
        }
      }}
    >
      <input
        type="search"
        autoFocus
        aria-label="Search steps"
        placeholder="Add a step…"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          entries()[0]?.click();
        }}
      />
      <div className="add-step-lists">
        {types.includes('request') ? (
          <>
            <h2>Call an endpoint</h2>
            <ul>
              {calls.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    data-testid={'add-' + item.id}
                    onClick={() => onAdd('request', item)}
                  >
                    <strong>{item.name}</strong>
                    <small>
                      {item.method} {item.url.path}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
            {calls.length > 0 ? null : (
              <p className="muted">
                {requests.length === 0
                  ? 'No saved requests yet.'
                  : 'No saved requests match.'}
              </p>
            )}
            <button type="button" className="link" onClick={onNewRequest}>
              New request…
            </button>
          </>
        ) : null}
        {steps.length === 0 ? null : <h2>Decide what happens</h2>}
        <ul>
          {steps.map((type) => (
            <li key={type}>
              <button
                type="button"
                data-testid={'add-' + type}
                onClick={() => onAdd(type)}
              >
                <strong>{stepChoices[type].label}</strong>
                <small>{stepChoices[type].hint}</small>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
