import { type ReactNode, useEffect, useRef, useState } from 'react';

export interface MenuItem {
  label: string;
  /** Set for a choice between items; marks the current one. */
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  title?: string | undefined;
  /** Draws a line above, to set actions apart from choices. */
  separate?: boolean;
  onSelect(): void;
}

/** A button that opens a list of choices or actions. */
export function Menu({
  label,
  children,
  items,
  className = '',
  align = 'left',
}: {
  /** What the button is for, such as Project. */
  label: string;
  /** What the button shows, such as the current project's name. */
  children: ReactNode;
  items: MenuItem[];
  className?: string;
  align?: 'left' | 'right';
}) {
  // A menu of choices also says which one is current.
  const name = items.some((item) => item.checked === true)
    ? label + ': ' + String(children)
    : label;
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const entries = () => [
    ...(host.current?.querySelectorAll<HTMLButtonElement>(
      '.menu-list button:not(:disabled)',
    ) ?? []),
  ];

  useEffect(() => {
    if (!open) return;
    const list = entries();
    (
      list.find((item) => item.getAttribute('aria-checked') === 'true') ??
      list[0]
    )?.focus();
    const outside = (event: PointerEvent) => {
      if (!host.current?.contains(event.target as globalThis.Node))
        setOpen(false);
    };
    // The board stops pointer events from bubbling, so listen on the way down.
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open]);

  const move = (step: number) => {
    const list = entries();
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    list[(index + step + list.length) % list.length]?.focus();
  };

  return (
    <div
      className={'menu ' + className}
      ref={host}
      onKeyDown={(event) => {
        if (!open) return;
        if (event.key === 'Escape') {
          event.stopPropagation();
          setOpen(false);
          button.current?.focus();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          move(event.key === 'ArrowDown' ? 1 : -1);
        } else if (event.key === 'Tab') setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        className="menu-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={name}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' || open) return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        {children}
      </button>
      {open ? (
        <div className={'menu-list ' + align} role="menu" aria-label={label}>
          {items.map((item, index) => (
            <button
              key={index}
              type="button"
              role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
              aria-checked={item.checked}
              tabIndex={-1}
              disabled={item.disabled}
              title={item.title}
              className={
                (item.separate ? 'separate ' : '') +
                (item.danger ? 'danger-text' : '')
              }
              onClick={() => {
                setOpen(false);
                button.current?.focus();
                item.onSelect();
              }}
            >
              <span className="menu-check" aria-hidden="true">
                {item.checked ? '✓' : ''}
              </span>
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
