import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell } from 'electron';
import { DesktopServiceManager, type DesktopStartupState } from './processManager';

let mainWindow: BrowserWindow | null = null;
let serviceManager: DesktopServiceManager | null = null;
let isQuitting = false;

function getStudioDataDir(): string {
  return path.join(app.getPath('userData'), 'studio-data');
}

function getOrCreateSettingsSecret(dataDir: string): string {
  fs.mkdirSync(dataDir, { recursive: true });
  const seedFile = path.join(dataDir, '.settings-seed.bin');
  const fallbackFile = path.join(dataDir, '.settings-seed.hex');

  try {
    if (safeStorage.isEncryptionAvailable() && fs.existsSync(seedFile)) {
      return safeStorage.decryptString(fs.readFileSync(seedFile));
    }
  } catch {
    // re-generate below if unreadable
  }

  try {
    if (fs.existsSync(fallbackFile)) {
      const val = fs.readFileSync(fallbackFile, 'utf8').trim();
      if (val.length >= 32) return val;
    }
  } catch {
    // ignore
  }

  const secret = crypto.randomBytes(32).toString('hex');
  try {
    if (safeStorage.isEncryptionAvailable()) {
      fs.writeFileSync(seedFile, safeStorage.encryptString(secret));
      return secret;
    }
  } catch {
    // fall back to mode 0600 file if OS keystore unavailable
  }
  fs.writeFileSync(fallbackFile, secret, { mode: 0o600 });
  return secret;
}

function resolveRuntimePaths() {
  const resourcesDir = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..');
  const appRoot = app.isPackaged ? path.join(process.resourcesPath, 'app.asar') : path.resolve(__dirname, '..');
  const unpackedRoot = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked') : appRoot;
  const staticDir = fs.existsSync(path.join(appRoot, 'dist', 'index.html'))
    ? path.join(appRoot, 'dist')
    : path.resolve(resourcesDir, 'dist');

  const backendCandidates = [
    path.join(unpackedRoot, 'dist-electron', 'server.cjs'),
    path.join(resourcesDir, 'dist-electron', 'server.cjs'),
    path.join(appRoot, 'dist-electron', 'server.cjs'),
  ];
  const backendCandidate = backendCandidates.find((p) => fs.existsSync(p)) || backendCandidates[0];

  const bridgeCandidate = fs.existsSync(path.join(resourcesDir, 'local_blender_bridge.py'))
    ? path.join(resourcesDir, 'local_blender_bridge.py')
    : path.join(appRoot, 'local_blender_bridge.py');

  const iconCandidate = fs.existsSync(path.join(resourcesDir, 'build', 'icon.png'))
    ? path.join(resourcesDir, 'build', 'icon.png')
    : path.join(appRoot, 'build', 'icon.png');

  const bootHtml = path.join(__dirname, 'boot.html');
  return { resourcesDir, staticDir, backendCandidate, bridgeCandidate, iconCandidate, bootHtml };
}

function broadcastState(state: DesktopStartupState): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:startup-state', state);
  }
}

function isAllowedLoopbackNav(targetUrl: string): boolean {
  try {
    const u = new URL(targetUrl);
    return (
      u.protocol === 'file:' ||
      (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost'))
    );
  } catch {
    return false;
  }
}

function buildAppMenu(): Menu {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Open Data Folder',
          click: () => {
            void shell.openPath(getStudioDataDir());
          },
        },
        { type: 'separator' },
        { role: 'quit', label: 'Exit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'Services',
      submenu: [
        {
          label: 'Restart Backend & Blender Bridge',
          click: () => {
            void serviceManager?.restartAll().then((st) => {
              if (st.backend.url && mainWindow && !mainWindow.isDestroyed()) {
                void mainWindow.loadURL(st.backend.url);
              }
            });
          },
        },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'About AI Cartoon Shorts Studio',
          click: () => {
            if (!mainWindow) return;
            const st = serviceManager?.getState();
            void dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'AI Cartoon Shorts Studio',
              message: `AI Cartoon Shorts Studio v${app.getVersion()}`,
              detail: [
                st?.statusLabel || 'Desktop Edition',
                `Data Folder: ${getStudioDataDir()}`,
                st?.backend.port ? `Backend Port: 127.0.0.1:${st.backend.port}` : '',
                st?.bridge.port ? `Blender Bridge Port: 127.0.0.1:${st.bridge.port}` : '',
              ]
                .filter(Boolean)
                .join('\n'),
            });
          },
        },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

async function createAndBootWindow(): Promise<void> {
  const paths = resolveRuntimePaths();
  const dataDir = getStudioDataDir();
  const settingsSecret = getOrCreateSettingsSecret(dataDir);

  serviceManager = new DesktopServiceManager({
    dataDir,
    resourcesDir: paths.resourcesDir,
    staticDir: paths.staticDir,
    backendEntry: paths.backendCandidate,
    nodeExecutable: process.execPath,
    useElectronRunAsNode: true,
    bridgeScriptPath: paths.bridgeCandidate,
    preferredBackendPorts: [0],
    preferredBridgePorts: [17420, 0],
    settingsSecret,
    onStateChange: broadcastState,
  });

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 920,
    minWidth: 1024,
    minHeight: 700,
    title: 'AI Cartoon Shorts Studio',
    backgroundColor: '#0B0D12',
    icon: fs.existsSync(paths.iconCandidate) ? paths.iconCandidate : undefined,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  Menu.setApplicationMenu(buildAppMenu());

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedLoopbackNav(url)) {
      return { action: 'allow' };
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedLoopbackNav(url)) {
      event.preventDefault();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadFile(paths.bootHtml);

  try {
    const st = await serviceManager.startAll();
    if (st.backend.url && mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(st.backend.url);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    broadcastState({
      ...(serviceManager.getState()),
      phase: 'error',
      statusLabel: `Desktop startup failed: ${msg}`,
    });
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('desktop:get-version', () => app.getVersion());

  ipcMain.handle('desktop:get-startup-state', () => {
    return serviceManager?.getState() ?? null;
  });

  ipcMain.handle('desktop:restart-services', async () => {
    if (!serviceManager) throw new Error('Desktop service manager not initialized.');
    const st = await serviceManager.restartAll();
    if (st.backend.url && mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(st.backend.url);
    }
    return st;
  });

  ipcMain.handle('desktop:open-data-folder', async () => {
    const err = await shell.openPath(getStudioDataDir());
    return err === '';
  });

  ipcMain.handle('desktop:open-backend-window', async () => {
    const st = serviceManager?.getState();
    if (st?.backend.url && mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(st.backend.url);
      return true;
    }
    return false;
  });

  ipcMain.handle('desktop:browse-executable', async (_event, kind: 'blender' | 'python' | 'ffmpeg') => {
    const titles: Record<'blender' | 'python' | 'ffmpeg', string> = {
      blender: 'Select Blender Executable (blender.exe)',
      python: 'Select Python 3 Executable (python.exe)',
      ffmpeg: 'Select FFmpeg Executable (ffmpeg.exe)',
    };
    const filters: Electron.FileFilter[] =
      process.platform === 'win32'
        ? [{ name: 'Executables', extensions: ['exe', 'bat', 'cmd'] }, { name: 'All Files', extensions: ['*'] }]
        : [{ name: 'All Files', extensions: ['*'] }];

    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, {
          title: titles[kind] || 'Select Executable',
          properties: ['openFile'],
          filters,
        })
      : await dialog.showOpenDialog({
          title: titles[kind] || 'Select Executable',
          properties: ['openFile'],
          filters,
        });

    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    registerIpcHandlers();
    await createAndBootWindow();
  });

  app.on('before-quit', async (event) => {
    if (isQuitting) return;
    isQuitting = true;
    if (serviceManager) {
      event.preventDefault();
      try {
        await serviceManager.stopAll();
      } finally {
        app.quit();
      }
    }
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
