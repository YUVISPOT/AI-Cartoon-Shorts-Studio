var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// electron/preload.ts
var preload_exports = {};
module.exports = __toCommonJS(preload_exports);
var import_electron = require("electron");
var api = {
  isDesktop: true,
  platform: process.platform,
  getAppVersion: () => import_electron.ipcRenderer.invoke("desktop:get-version"),
  getStartupState: () => import_electron.ipcRenderer.invoke("desktop:get-startup-state"),
  onStartupState: (listener) => {
    const handler = (_event, payload) => {
      listener(payload);
    };
    import_electron.ipcRenderer.on("desktop:startup-state", handler);
    return () => import_electron.ipcRenderer.removeListener("desktop:startup-state", handler);
  },
  restartServices: () => import_electron.ipcRenderer.invoke("desktop:restart-services"),
  browseExecutable: (kind) => import_electron.ipcRenderer.invoke("desktop:browse-executable", kind),
  openDataFolder: () => import_electron.ipcRenderer.invoke("desktop:open-data-folder"),
  openBackendWindow: () => import_electron.ipcRenderer.invoke("desktop:open-backend-window")
};
import_electron.contextBridge.exposeInMainWorld("desktopStudio", api);
