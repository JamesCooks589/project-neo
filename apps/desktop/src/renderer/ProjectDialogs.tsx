import { useState } from 'react';
import type { NewProject, Project } from '../shared/api';
import { Dialog } from './Dialogs';

export function NewProjectDialog({
  onCreate,
  onCancel,
}: {
  onCreate(project: NewProject): Promise<void>;
  onCancel(): void;
}) {
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('http://localhost:3000');
  const usable = /^https?:\/\/[^\s/]/i.test(baseUrl.trim());
  return (
    <Dialog
      title="New project"
      submitLabel="Create"
      canSubmit={name.trim() !== '' && usable}
      onSubmit={() => onCreate({ name: name.trim(), baseUrl: baseUrl.trim() })}
      onCancel={onCancel}
    >
      <label className="field">
        <span>Name</span>
        <input
          aria-label="Name"
          autoFocus
          maxLength={80}
          placeholder="Shop API"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="field">
        <span>Where does your API run?</span>
        <input
          aria-label="Where does your API run?"
          value={baseUrl}
          aria-invalid={!usable}
          onChange={(event) => setBaseUrl(event.target.value)}
        />
        {usable ? null : (
          <small className="field-error">
            Enter an address starting with http:// or https://
          </small>
        )}
      </label>
      <p className="muted">
        A project is usually one API. It starts with an environment called Local
        at this address; you can add others, such as Staging, later.
      </p>
    </Dialog>
  );
}

export function RenameProjectDialog({
  project,
  onRename,
  onCancel,
}: {
  project: Project;
  onRename(name: string): Promise<void>;
  onCancel(): void;
}) {
  const [name, setName] = useState(project.name);
  return (
    <Dialog
      title="Rename project"
      submitLabel="Rename"
      canSubmit={name.trim() !== ''}
      onSubmit={() => onRename(name.trim())}
      onCancel={onCancel}
    >
      <label className="field">
        <span>Name</span>
        <input
          aria-label="Name"
          autoFocus
          maxLength={80}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
    </Dialog>
  );
}

export function DeleteProjectDialog({
  project,
  onDelete,
  onCancel,
}: {
  project: Project;
  onDelete(): Promise<void>;
  onCancel(): void;
}) {
  const [typed, setTyped] = useState('');
  return (
    <Dialog
      title="Delete project"
      submitLabel="Delete project"
      danger
      canSubmit={typed.trim() === project.name.trim()}
      onSubmit={onDelete}
      onCancel={onCancel}
    >
      <p>
        This deletes <strong>{project.name}</strong> with all its workflows,
        requests, environments, secrets and run history. It can’t be undone.
      </p>
      <label className="field">
        <span>Type {project.name} to confirm</span>
        <input
          aria-label="Project name"
          autoFocus
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </label>
    </Dialog>
  );
}
