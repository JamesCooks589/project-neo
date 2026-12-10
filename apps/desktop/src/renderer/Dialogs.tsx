import { type ReactNode, useState } from 'react';

export function Dialog({
  title,
  children,
  submitLabel,
  danger = false,
  wide = false,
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
