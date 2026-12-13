import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AppEvent, PreloadBridge } from '../shared/api';

// A sandboxed preload can only load electron, so channel names from
// shared/api.ts are repeated here and must stay in step with it.
const invokeChannel = 'neo:invoke';
const eventChannel = 'neo:event';

const bridge: PreloadBridge = {
  invoke: (method, args, projectId) =>
    ipcRenderer.invoke(invokeChannel, method, args, projectId),
  onEvent(listener) {
    const forward = (_event: IpcRendererEvent, payload: AppEvent) =>
      listener(payload);
    ipcRenderer.on(eventChannel, forward);
    return () => {
      ipcRenderer.removeListener(eventChannel, forward);
    };
  },
};

contextBridge.exposeInMainWorld('neo', bridge);
