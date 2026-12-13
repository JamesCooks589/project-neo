import { type ReactNode, useState } from 'react';

export function Dialog({
  title,
  children,
  submitLabel,
  danger = false,
  wide = false,
  other,
  canSubmit = true,
  onSubmit,
  onCancel,
}: {
  title: string;
  children: ReactNode;
  submitLabel: string;
  danger?: boolean;
  /** For dialogs with lists, such as an import preview. */
  wide?: boolean;
  /** Another way to go on, beside submitting and cancelling. */
  other?: { label: string; onSelect(): void };
  canSubmit?: boolean;
  onSubmit(): Promise<void>;
  onCancel(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <div
      className="dialog-backdrop"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onCancel();
      }}
    >
      <form
        className={wide ? 'dialog wide' : 'dialog'}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSubmit || busy) return;
          setBusy(true);
          onSubmit().catch((failure: unknown) => {
            setBusy(false);
            setError(
              failure instanceof Error ? failure.message : String(failure),
            );
          });
        }}
      >
        <h2>{title}</h2>
        {children}
        {error === undefined ? null : (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          {other === undefined ? null : (
            <button type="button" disabled={busy} onClick={other.onSelect}>
              {other.label}
            </button>
          )}
          <button
            type="submit"
            className={danger ? 'danger' : 'primary'}
            disabled={!canSubmit || busy}
          >
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

/** Asks what to do with unsaved changes before moving on. */
export function LeaveDialog({
  name,
  onSave,
  onLeave,
  onCancel,
}: {
  /** What has the changes. */
  name: string;
  /** Resolves to whether it was saved. Left out where saving is elsewhere. */
  onSave?: (() => Promise<boolean>) | undefined;
  /** Moves on, after saving or without it. */
  onLeave(): void;
  onCancel(): void;
}) {
  return (
    <Dialog
      title="Unsaved changes"
      submitLabel={onSave === undefined ? 'Discard changes' : 'Save'}
      danger={onSave === undefined}
      {...(onSave === undefined
        ? {}
        : { other: { label: 'Discard changes', onSelect: onLeave } })}
      onSubmit={async () => {
        // A refused save explains itself where the changes are.
        if (onSave === undefined || (await onSave())) onLeave();
        else onCancel();
      }}
      onCancel={onCancel}
    >
      <p>
        <strong>{name}</strong> has changes you haven’t saved.
      </p>
    </Dialog>
  );
}

export function NewWorkflowDialog({
  onCreate,
  onCancel,
}: {
  onCreate(name: string): Promise<void>;
  onCancel(): void;
}) {
  const [name, setName] = useState('');
  return (
    <Dialog
      title="New workflow"
      submitLabel="Create"
      canSubmit={name.trim() !== ''}
      onSubmit={() => onCreate(name.trim())}
      onCancel={onCancel}
    >
      <label className="field">
        <span>Name</span>
        <input
          aria-label="Name"
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <p className="muted">
        It starts with a single step that passes; build on it from there.
      </p>
    </Dialog>
  );
}

export function DeleteWorkflowDialog({
  name,
  onDelete,
  onCancel,
}: {
  name: string;
  onDelete(): Promise<void>;
  onCancel(): void;
}) {
  return (
    <Dialog
      title="Delete workflow"
      submitLabel="Delete"
      danger
      onSubmit={onDelete}
      onCancel={onCancel}
    >
      <p>
        Delete <strong>{name}</strong>? Its saved requests and run history are
        kept.
      </p>
    </Dialog>
  );
}
