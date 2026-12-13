import type { ValidationIssue } from '@project-neo/workflow-core';
import type {
  ApiMethod,
  AppEvent,
  DesktopApi,
  PreloadBridge,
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

function method<K extends ApiMethod>(name: K) {
  return (async (...args: unknown[]) => {
    const result = await window.neo.invoke(name, args);
    if (result.ok) return result.value;
    throw new ApiCallError(
      result.error.code,
      result.error.message,
      result.error.issues,
    );
  }) as DesktopApi[K];
}

export const api: DesktopApi = {
  listWorkflows: method('listWorkflows'),
  listRequests: method('listRequests'),
  checkRequest: method('checkRequest'),
  createRequest: method('createRequest'),
  saveRequest: method('saveRequest'),
  deleteRequest: method('deleteRequest'),
  sendRequest: method('sendRequest'),
  validateWorkflow: method('validateWorkflow'),
  checkWorkflow: method('checkWorkflow'),
  createWorkflow: method('createWorkflow'),
  saveWorkflow: method('saveWorkflow'),
  deleteWorkflow: method('deleteWorkflow'),
  exportBundle: method('exportBundle'),
  saveExport: method('saveExport'),
  chooseImport: method('chooseImport'),
  confirmImport: method('confirmImport'),
  listEnvironments: method('listEnvironments'),
  checkEnvironment: method('checkEnvironment'),
  createEnvironment: method('createEnvironment'),
  saveEnvironment: method('saveEnvironment'),
  deleteEnvironment: method('deleteEnvironment'),
  secretProtection: method('secretProtection'),
  listSecrets: method('listSecrets'),
  setSecret: method('setSecret'),
  deleteSecret: method('deleteSecret'),
  startRun: method('startRun'),
  cancelRun: method('cancelRun'),
  listRuns: method('listRuns'),
  getRun: method('getRun'),
  getAgentStatus: method('getAgentStatus'),
  setAgentAccess: method('setAgentAccess'),
  setAgentRuns: method('setAgentRuns'),
  resetAgentKey: method('resetAgentKey'),
  copyAgentSetup: method('copyAgentSetup'),
};

export function onAppEvent(listener: (event: AppEvent) => void) {
  return window.neo.onEvent(listener);
}
