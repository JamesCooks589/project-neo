import { useEffect, useMemo, useState } from 'react';
import type { Project } from '../shared/api';
import { ApiProvider, appApi, onAppEvent, projectApi } from './api';
import type { MenuItem } from './Menu';
import {
  DeleteProjectDialog,
  NewProjectDialog,
  RenameProjectDialog,
} from './ProjectDialogs';
import { ProjectScreen } from './ProjectScreen';
import { recall, remember } from './remember';

/** Chooses the project on screen; everything inside it is ProjectScreen's. */
export function App() {
  const [projects, setProjects] = useState<Project[]>();
  const [projectId, setProjectId] = useState(() => recall('project'));
  const [dialog, setDialog] = useState<'new' | 'rename' | 'delete'>();
  const [error, setError] = useState<string>();
  const fail = (failure: unknown) =>
    setError(failure instanceof Error ? failure.message : String(failure));

  useEffect(() => {
    appApi.listProjects().then(setProjects).catch(fail);
    return onAppEvent((event) => {
      if (event.type === 'projects.changed') setProjects(event.projects);
    });
  }, []);

  const project =
    projects?.find((item) => item.id === projectId) ?? projects?.[0];
  const api = useMemo(
    () => (project === undefined ? undefined : projectApi(project.id)),
    [project?.id],
  );

  /** Opens a project, at a workflow if one is given. */
  function show(id: string, workflowId?: string) {
    remember('project', id);
    if (workflowId !== undefined) remember(`workflow:${id}`, workflowId);
    setProjectId(id);
  }
  // The list is reloaded rather than awaited as an event, so the new project
  // is there when it is selected.
  async function showNew(created: Project) {
    setProjects(await appApi.listProjects());
    show(created.id);
  }

  const dialogs = (
    <>
      {dialog === 'new' ? (
        <NewProjectDialog
          onCancel={() => setDialog(undefined)}
          onCreate={async (wanted) => {
            await showNew(await appApi.createProject(wanted));
            setDialog(undefined);
          }}
        />
      ) : null}
      {dialog === 'rename' && project !== undefined ? (
        <RenameProjectDialog
          project={project}
          onCancel={() => setDialog(undefined)}
          onRename={async (name) => {
            await appApi.renameProject(project.id, name);
            setDialog(undefined);
          }}
        />
      ) : null}
      {dialog === 'delete' && project !== undefined ? (
        <DeleteProjectDialog
          project={project}
          onCancel={() => setDialog(undefined)}
          onDelete={async () => {
            await appApi.deleteProject(project.id);
            remember('project', undefined);
            remember(`workflow:${project.id}`, undefined);
            remember(`environment:${project.id}`, undefined);
            setDialog(undefined);
          }}
        />
      ) : null}
    </>
  );

  if (projects === undefined)
    return error === undefined ? null : (
      <p className="welcome" role="alert">
        {error}
      </p>
    );
  if (project === undefined || api === undefined)
    return (
      <main className="welcome">
        <h1>Project Neo</h1>
        <p>
          See how an API’s endpoints fit together, as workflows you can look at
          and run. Each project is usually one API.
        </p>
        {error === undefined ? null : (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button
            type="button"
            className="primary"
            onClick={() => setDialog('new')}
          >
            Create a project
          </button>
          <button
            type="button"
            onClick={() => {
              setError(undefined);
              appApi.createDemoProject().then(showNew).catch(fail);
            }}
          >
            Open the demo
          </button>
        </div>
        {dialogs}
      </main>
    );

  /** leave runs an action once any unsaved changes are dealt with. */
  const projectMenu = (leave: (action: () => void) => void): MenuItem[] => [
    ...projects.map((item) => ({
      label: item.name,
      checked: item.id === project.id,
      onSelect: () => {
        if (item.id !== project.id) leave(() => show(item.id));
      },
    })),
    {
      label: 'New project…',
      separate: true,
      onSelect: () => leave(() => setDialog('new')),
    },
    { label: 'Rename this project…', onSelect: () => setDialog('rename') },
    {
      label: 'Delete this project…',
      danger: true,
      onSelect: () => setDialog('delete'),
    },
  ];
  return (
    <ApiProvider value={api}>
      {/* A new project starts afresh: nothing carries over from the last. */}
      <ProjectScreen
        key={project.id}
        project={project}
        projects={projects}
        projectMenu={projectMenu}
        onShow={show}
      />
      {dialogs}
    </ApiProvider>
  );
}
