import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { ServiceEvent } from '@project-neo/app-service';
import type { PreloadBridge } from '../shared/api';

// A sandboxed preload can only load electron, so channel names from
// shared/api.ts are repeated here and must stay in step with it.
const invokeChannel = 'neo:invoke';
const eventChannel = 'neo:event';

const bridge: PreloadBridge = {
  invoke: (method, args) => ipcRenderer.invoke(invokeChannel, method, args),
  onEvent(listener) {
    const forward = (_event: IpcRendererEvent, payload: ServiceEvent) =>
      listener(payload);
    ipcRenderer.on(eventChannel, forward);
    return () => {
      ipcRenderer.removeListener(eventChannel, forward);
    };
  },
};

contextBridge.exposeInMainWorld('neo', bridge);
