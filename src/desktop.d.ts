import type { DesktopStudioBridgeApi } from '../electron/preload';

declare global {
  interface Window {
    desktopStudio?: DesktopStudioBridgeApi;
  }
}

export {};
