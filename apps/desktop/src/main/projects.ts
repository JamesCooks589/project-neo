import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { ServiceError } from '@project-neo/app-service';
import type { Project } from '../shared/api';

/**
 * The list of projects, and where each keeps its files. Each project has a
 * folder of its own, so projects can use the same IDs without touching each
 * other.
 */
export interface ProjectRegistry {
  /** True until the first project is added to a new data folder. */
  readonly isNew: boolean;
  list(): Project[];
  /** Throws NOT_FOUND. */
  get(id: string): Project;
  add(name: string): Project;
  rename(id: string, name: string): Project;
  /** Forgets the project. Its files stay until removeFiles. */
  remove(id: string): void;
  directory(id: string): string;
  removeFiles(id: string): void;
}

/** Before there were projects, the data folder itself held everything. */
const originalId = 'original';
const idPattern = /^[a-z0-9][a-z0-9-]{0,79}$/;
const projectFiles = [
  'workspace.db',
  'workspace.db-wal',
  'workspace.db-shm',
  'secrets.json',
];
export const maxNameLength = 80;

function checkName(name: unknown): string {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (trimmed === '' || trimmed.length > maxNameLength)
    throw new ServiceError(
      'INVALID_DEFINITION',
      'A project name must be between 1 and ' + maxNameLength + ' characters.',
    );
  return trimmed;
}

function parse(text: string): Project[] {
  const data = JSON.parse(text) as { version?: unknown; projects?: unknown };
  if (data?.version !== 1 || !Array.isArray(data.projects))
    throw new Error('Unknown project list format.');
  const seen = new Set<string>();
  return (data.projects as { id?: unknown; name?: unknown }[]).flatMap(
    (item) => {
      // IDs become folder names, so anything unexpected is left out.
      if (
        typeof item?.id !== 'string' ||
        typeof item.name !== 'string' ||
        !idPattern.test(item.id) ||
        seen.has(item.id)
      )
        return [];
      seen.add(item.id);
      return [{ id: item.id, name: item.name }];
    },
  );
}

export function openProjectRegistry(
  root: string,
  onProblem?: (message: string) => void,
): ProjectRegistry {
  const path = join(root, 'projects.json');
  const folder = join(root, 'projects');
  mkdirSync(root, { recursive: true });

  const directory = (id: string) =>
    id === originalId ? root : join(folder, id);

  /** Every project whose files are there, for when there is no usable list. */
  function findProjects(): Project[] {
    const found = existsSync(join(root, 'workspace.db'))
      ? [{ id: originalId, name: 'My project' }]
      : [];
    if (existsSync(folder))
      for (const entry of readdirSync(folder))
        if (
          idPattern.test(entry) &&
          existsSync(join(folder, entry, 'workspace.db'))
        )
          found.push({ id: entry, name: entry });
    return found;
  }

  let projects: Project[] = [];
  let isNew = false;

  function save(next: Project[]) {
    const temporary = path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(
        temporary,
        JSON.stringify({ version: 1, projects: next }, null, 2) + '\n',
        { flag: 'wx' },
      );
      renameSync(temporary, path);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
    projects = next;
    isNew = false;
  }

  if (existsSync(path)) {
    try {
      projects = parse(readFileSync(path, 'utf8'));
    } catch (error) {
      const aside = path + '.unreadable-' + Date.now();
      renameSync(path, aside);
      onProblem?.(
        'The project list could not be read and was moved to ' +
          aside +
          ': ' +
          (error instanceof Error ? error.message : String(error)),
      );
      save(findProjects());
    }
  } else {
    const found = findProjects();
    if (found.length > 0) save(found);
    else isNew = true;
  }

  function get(id: string): Project {
    const project = projects.find((item) => item.id === id);
    if (project === undefined)
      throw new ServiceError('NOT_FOUND', 'No project has ID ' + id + '.', [], {
        id,
      });
    return project;
  }

  return {
    get isNew() {
      return isNew;
    },
    list: () => projects.map((item) => ({ ...item })),
    get: (id) => ({ ...get(id) }),
    add(name) {
      const checked = checkName(name);
      const slug =
        checked
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 40) || 'project';
      // Random, so a deleted project's ID is never given to another one.
      const id = slug + '-' + randomBytes(4).toString('hex');
      mkdirSync(directory(id), { recursive: true });
      save([...projects, { id, name: checked }]);
      return { id, name: checked };
    },
    rename(id, name) {
      get(id);
      const checked = checkName(name);
      save(
        projects.map((item) =>
          item.id === id ? { ...item, name: checked } : item,
        ),
      );
      return { id, name: checked };
    },
    remove(id) {
      get(id);
      save(projects.filter((item) => item.id !== id));
    },
    directory,
    removeFiles(id) {
      const options = { force: true, maxRetries: 5, retryDelay: 100 };
      if (id === originalId)
        for (const file of projectFiles) rmSync(join(root, file), options);
      else rmSync(directory(id), { ...options, recursive: true });
    },
  };
}
