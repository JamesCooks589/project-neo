import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, safeStorage, session } from 'electron';
import { type AgentAccess, openAgentAccess } from './agents';
import { registerIpc } from './ipc';
import type { Cipher } from './secrets';
import { openWorkspace, type Workspace } from './workspace';

// Tests and side-by-side profiles use their own data folder.
const userData = process.env['NEO_USER_DATA'];
if (userData !== undefined && userData !== '')
  app.setPath('userData', userData);

const page = resolve(__dirname, '../../renderer/index.html');
const pageUrl = pathToFileURL(page).href;
let window: BrowserWindow | undefined;
let workspace: Workspace | undefined;
let agents: AgentAccess | undefined;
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
  // The page refuses to unload while it has unsaved edits; ask the user.
  contents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(window!, {
      type: 'warning',
      title: 'Unsaved changes',
      message: 'You have unsaved changes.',
      detail: 'Closing now discards them.',
      buttons: ['Discard changes', 'Keep editing'],
      defaultId: 1,
      cancelId: 1,
    });
    if (choice === 0) event.preventDefault(); // Close anyway.
  });
  window.once('ready-to-show', () => window?.show());
  window.on('closed', () => (window = undefined));
  void window.loadFile(page);
}

/**
 * Secrets are encrypted with the OS keychain: DPAPI on Windows, Keychain on
 * macOS, and the desktop's secret service on Linux. Without a secret service,
 * Linux falls back to a fixed key, which only hides values from casual view.
 */
function keychain(): { cipher?: Cipher; cipherWarning?: string } {
  // Linux without a secret service needs opting in to the fixed key.
  if (process.platform === 'linux' && !safeStorage.isEncryptionAvailable())
    safeStorage.setUsePlainTextEncryption(true);
  if (!safeStorage.isEncryptionAvailable()) return {};
  const cipher: Cipher = {
    encrypt: (text) => safeStorage.encryptString(text),
    decrypt: (data) => safeStorage.decryptString(data),
  };
  if (
    process.platform === 'linux' &&
    ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())
  )
    return {
      cipher,
      cipherWarning:
        'No system keyring was found, so secrets are only obscured, not securely encrypted.',
    };
  return { cipher };
}

async function start() {
  // No camera, microphone, notifications or similar are ever needed.
  session.defaultSession.setPermissionRequestHandler((_c, _p, grant) =>
    grant(false),
  );
  workspace = await openWorkspace(app.getPath('userData'), {
    ...keychain(),
    onProblem: (problem) => console.error(problem),
  });
  const { service, secrets } = workspace;
  agents = await openAgentAccess(join(app.getPath('userData'), 'agents.json'), {
    service,
    version: app.getVersion(),
    secretNames: (environmentId) => secrets.names(environmentId),
    onProblem: (problem) => console.error(problem),
  });
  stopIpc = registerIpc(
    service,
    secrets,
    agents,
    (event) => event.senderFrame?.url === pageUrl,
    () => window?.webContents,
  );
  createWindow();
}

let quitting = false;
app.on('before-quit', (event) => {
  if (quitting || workspace === undefined) return;
  event.preventDefault();
  // Close the window first: it may keep unsaved edits by refusing, and
  // closing the last window quits again.
  if (window !== undefined) {
    window.close();
    return;
  }
  // Let active runs be cancelled and stored before the process exits.
  quitting = true;
  stopIpc?.();
  const closing = workspace;
  void Promise.resolve(agents?.close())
    .catch((error: unknown) => console.error(error))
    .then(() => closing.close())
    .finally(() => app.quit());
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
