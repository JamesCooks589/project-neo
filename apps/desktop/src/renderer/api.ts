import { createContext, useContext } from 'react';
import type { ServiceEvent } from '@project-neo/app-service';
import type { ValidationIssue } from '@project-neo/workflow-core';
import {
  type ApiMethod,
  apiMethods,
  type AppEvent,
  type DesktopApi,
  type PreloadBridge,
  type ProjectApi,
  type ProjectMethod,
  projectMethods,
} from '../shared/api';

declare global {
  interface Window {
    neo: PreloadBridge;
  }
}

/** A failed service call, with its code and any validation issues. */
export class ApiCallError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly issues: ValidationIssue[],
  ) {
    super(message);
    this.name = 'ApiCallError';
  }
}

async function call(
  method: ApiMethod | ProjectMethod,
  args: unknown[],
  projectId?: string,
) {
  const result = await window.neo.invoke(method, args, projectId);
  if (result.ok) return result.value;
  throw new ApiCallError(
    result.error.code,
    result.error.message,
    result.error.issues,
  );
}

/** Calls that do not belong to one project. */
export const appApi = Object.fromEntries(
  apiMethods.map((name) => [name, (...args: unknown[]) => call(name, args)]),
) as unknown as DesktopApi;

/** Calls to one project. A late answer can never land in another project. */
export function projectApi(projectId: string): ProjectApi {
  return Object.fromEntries(
    projectMethods.map((name) => [
      name,
      (...args: unknown[]) => call(name, args, projectId),
    ]),
  ) as unknown as ProjectApi;
}

const ApiContext = createContext<ProjectApi | undefined>(undefined);
export const ApiProvider = ApiContext.Provider;

/** The open project's calls. */
export function useApi(): ProjectApi {
  const api = useContext(ApiContext);
  if (api === undefined) throw new Error('No project is open.');
  return api;
}

export function onAppEvent(listener: (event: AppEvent) => void) {
  return window.neo.onEvent(listener);
}

/** Only the events of one project's service. */
export function onServiceEvent(
  projectId: string,
  listener: (event: ServiceEvent) => void,
) {
  return onAppEvent((event) => {
    if (event.type === 'service' && event.projectId === projectId)
      listener(event.event);
  });
}
