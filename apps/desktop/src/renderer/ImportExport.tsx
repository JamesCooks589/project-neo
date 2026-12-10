import { useState } from 'react';
import type { ImportResult } from '@project-neo/app-service';
import {
  bundleReferences,
  type ValidationIssue,
  type Workflow,
  type WorkflowBundle,
} from '@project-neo/workflow-core';
import type { ImportCheck } from '../shared/api';
import {
  type NeededName,
  neededNames,
  type ReferenceUse,
  typedCredentials,
} from '../shared/import-export';
import { usedBy } from '../shared/request-edit';
import { Dialog } from './Dialogs';
import { IssueList } from './Fields';

function plural(count: number, word: string) {
  return count + ' ' + word + (count === 1 ? '' : 's');
}

function Uses({ uses }: { uses: ReferenceUse[] }) {
  return (
    <ul className="uses">
      {uses.map((use, index) => (
        <li key={index}>
          {use.owner}
          {use.field === '' ? '' : ' → ' + use.field}
        </li>
      ))}
    </ul>
  );
}

function setIn(
  status: { name: string; environments: string[] }[],
  name: string,
) {
  return status.find((item) => item.name === name)?.environments ?? [];
}

/** The secrets a workflow needs, where each is used and where it is set. */
function NeededSecrets({
  secrets,
  status,
  intro,
}: {
  secrets: NeededName[];
  status: { name: string; environments: string[] }[] | undefined;
  intro: string;
}) {
  return (
    <div className="notice warning" data-testid="needed-secrets">
      <strong>
        {secrets.length === 1
          ? 'This workflow needs 1 secret'
          : 'This workflow needs ' + secrets.length + ' secrets'}
      </strong>
      <p>{intro}</p>
      <ul className="needed">
        {secrets.map((secret) => {
          const environments =
            status === undefined ? undefined : setIn(status, secret.name);
          return (
            <li key={secret.name} data-testid={'needed-secret-' + secret.name}>
              <code>{secret.name}</code>
              {environments === undefined ? null : environments.length === 0 ? (
                <span className="tag missing-tag">Not set anywhere yet</span>
              ) : (
                <span className="tag">
                  Already set in {environments.join(', ')}
                </span>
              )}
              <Uses uses={secret.uses} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Confirms an export: what goes into the file, and a warning for
 * credentials typed in as text, which would be written into it.
 */
export function ExportDialog({
  bundle,
  onExport,
  onCancel,
}: {
  bundle: WorkflowBundle;
  onExport(): Promise<void>;
  onCancel(): void;
}) {
  // The bundle carries references only, never secret values.
  const needed = neededNames(bundleReferences(bundle), bundle);
  const typed = typedCredentials(bundle);
  return (
    <Dialog
      title="Export workflow"
      submitLabel="Choose file…"
      wide
      onSubmit={onExport}
      onCancel={onCancel}
    >
      <p>
        Saves <strong>{bundle.workflow.name}</strong> and the{' '}
        {plural(bundle.requests.length, 'saved request')} it uses to a file that
        can be imported into Project Neo elsewhere. Run history and environments
        are not included.
      </p>
      {typed.length === 0 ? null : (
        <div className="notice error" data-testid="typed-credentials">
          <strong>These look like credentials typed in as text</strong>
          <p>
            They would be written into the file as they are. Change them to use
            a Secret first unless they are safe to share.
          </p>
          <Uses uses={typed} />
        </div>
      )}
      {needed.secrets.length === 0 ? (
        <p className="muted">This workflow uses no secrets.</p>
      ) : (
        <NeededSecrets
          secrets={needed.secrets}
          status={undefined}
          intro="Secret values are never exported, only their names. Whoever imports the file will need to add their own values."
        />
      )}
    </Dialog>
  );
}

const changeLabels: Record<ImportResult['changes'][number]['change'], string> =
  {
    created: 'New',
    updated: 'Overwrites yours',
    unchanged: 'Already here',
  };

/**
 * Shows what importing a checked file would do before anything is written,
 * including the secrets it needs: files carry their names, never values.
 */
export function ImportDialog({
  check,
  workflows,
  onImport,
  onCancel,
}: {
  check: ImportCheck;
  /** The saved workflows, to say which an overwritten request also changes. */
  workflows: Workflow[];
  onImport(replace: boolean): Promise<void>;
  onCancel(): void;
}) {
  const [replace, setReplace] = useState(false);
  const needed = neededNames(check.references, check.bundle);
  const updates = check.changes.filter((item) => item.change === 'updated');
  const nothingNew = check.changes.every((item) => item.change === 'unchanged');
  const missingValues = needed.environment.filter(
    (value) => setIn(check.valuesIn, value.name).length === 0,
  );
  return (
    <Dialog
      title="Import workflow"
      submitLabel={nothingNew ? 'Open it' : 'Import'}
      wide
      canSubmit={updates.length === 0 || replace}
      onSubmit={() => onImport(replace)}
      onCancel={onCancel}
    >
      <p>
        <strong>{check.bundle.workflow.name}</strong> from{' '}
        <code>{check.fileName}</code>
      </p>
      <ul className="changes" data-testid="import-changes">
        {check.changes.map((item) => (
          <li key={item.kind + item.id}>
            <span className={'tag change-' + item.change}>
              {changeLabels[item.change]}
            </span>
            {item.kind === 'workflow' ? 'Workflow' : 'Request'} {item.name}
            {item.kind === 'request' && item.change === 'updated'
              ? alsoChanges(workflows, item.id, check.bundle.workflow.id)
              : null}
          </li>
        ))}
      </ul>
      {nothingNew ? (
        <p className="muted">Everything in this file is already here.</p>
      ) : null}
      {updates.length === 0 ? null : (
        <label className="check replace">
          <input
            type="checkbox"
            checked={replace}
            onChange={(event) => setReplace(event.target.checked)}
          />
          Overwrite {plural(updates.length, 'existing definition')} with the
          file’s version. Earlier revisions are not kept.
        </label>
      )}
      {needed.secrets.length === 0 ? null : (
        <NeededSecrets
          secrets={needed.secrets}
          status={check.secretsIn}
          intro="Files never include secret values. Ask whoever sent you this file where to find them, then add them under Environments → Secrets. Until then, the steps that use them fail."
        />
      )}
      {needed.environment.length === 0 ? null : (
        <div className="notice" data-testid="needed-values">
          <strong>Environment values it uses</strong>
          <ul className="needed">
            {needed.environment.map((value) => {
              const environments = setIn(check.valuesIn, value.name);
              return (
                <li key={value.name}>
                  <code>{value.name}</code>
                  {environments.length === 0 ? (
                    <span className="tag missing-tag">
                      Not set anywhere yet
                    </span>
                  ) : (
                    <span className="tag">
                      Set in {environments.join(', ')}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {missingValues.length === 0 ? null : (
            <p>Add the missing ones to an environment before running it.</p>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** Other workflows that an overwritten request changes too. */
function alsoChanges(workflows: Workflow[], requestId: string, own: string) {
  const others = usedBy(workflows, requestId).filter(
    (workflow) => workflow.id !== own,
  );
  return others.length === 0 ? null : (
    <span className="muted also">
      also changes {others.map((workflow) => workflow.name).join(', ')}
    </span>
  );
}

/** Shown when a chosen file cannot be imported at all. */
export function ImportProblemDialog({
  message,
  issues,
  onClose,
}: {
  message: string;
  issues: ValidationIssue[];
  onClose(): void;
}) {
  return (
    <Dialog
      title="Can’t import this file"
      submitLabel="Close"
      wide
      onSubmit={async () => onClose()}
      onCancel={onClose}
    >
      <p className="problem">{message}</p>
      <IssueList issues={issues} />
    </Dialog>
  );
}
