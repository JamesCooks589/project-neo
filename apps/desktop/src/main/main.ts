import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, session } from 'electron';
import { registerIpc } from './ipc';
import { openWorkspace, type Workspace } from './workspace';

// Tests and side-by-side profiles use their own data folder.
const userData = process.env['NEO_USER_DATA'];
if (userData !== undefined && userData !== '')
  app.setPath('userData', userData);

const page = resolve(__dirname, '../../renderer/index.html');
const pageUrl = pathToFileURL(page).href;
let window: BrowserWindow | undefined;
let workspace: Workspace | undefined;
let stopIpc: (() => void) | undefined;

function createWindow() {
  window = new BrowserWindow({
    width: 1400,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    title: 'Project Neo',
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  const contents = window.webContents;
  // The page never navigates or opens windows; links are not followed.
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.once('ready-to-show', () => window?.show());
  window.on('closed', () => (window = undefined));
  void window.loadFile(page);
}

async function start() {
  // No camera, microphone, notifications or similar are ever needed.
  session.defaultSession.setPermissionRequestHandler((_c, _p, grant) =>
    grant(false),
  );
  workspace = await openWorkspace(app.getPath('userData'));
  stopIpc = registerIpc(
    workspace.service,
    (event) => event.senderFrame?.url === pageUrl,
    () => window?.webContents,
  );
  createWindow();
}

let quitting = false;
app.on('before-quit', (event) => {
  if (quitting || workspace === undefined) return;
  // Let active runs be cancelled and stored before the process exits.
  event.preventDefault();
  quitting = true;
  stopIpc?.();
  void workspace.close().finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());
app.on('activate', () => {
  if (window === undefined && workspace !== undefined) createWindow();
});

app
  .whenReady()
  .then(start)
  .catch((error: unknown) => {
    dialog.showErrorBox(
      'Project Neo could not start',
      error instanceof Error ? error.message : String(error),
    );
    app.exit(1);
  });
