import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopStartupState } from './processManager';

export interface DesktopStudioBridgeApi {
  isDesktop: boolean;
  platform: string;
  getAppVersion: () => Promise<string>;
  getStartupState: () => Promise<DesktopStartupState>;
  onStartupState: (listener: (state: DesktopStartupState) => void) => () => void;
  restartServices: () => Promise<DesktopStartupState>;
  browseExecutable: (kind: 'blender' | 'python' | 'ffmpeg') => Promise<string | null>;
  openDataFolder: () => Promise<boolean>;
  openBackendWindow: () => Promise<boolean>;
}

const api: DesktopStudioBridgeApi = {
  isDesktop: true,
  platform: process.platform,
  getAppVersion: () => ipcRenderer.invoke('desktop:get-version'),
  getStartupState: () => ipcRenderer.invoke('desktop:get-startup-state'),
  onStartupState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: DesktopStartupState) => {
      listener(payload);
    };
    ipcRenderer.on('desktop:startup-state', handler);
    return () => ipcRenderer.removeListener('desktop:startup-state', handler);
  },
  restartServices: () => ipcRenderer.invoke('desktop:restart-services'),
  browseExecutable: (kind) => ipcRenderer.invoke('desktop:browse-executable', kind),
  openDataFolder: () => ipcRenderer.invoke('desktop:open-data-folder'),
  openBackendWindow: () => ipcRenderer.invoke('desktop:open-backend-window'),
};

contextBridge.exposeInMainWorld('desktopStudio', api);
