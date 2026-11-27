var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// electron/main.ts
var import_node_crypto2 = __toESM(require("node:crypto"), 1);
var import_node_fs2 = __toESM(require("node:fs"), 1);
var import_node_path2 = __toESM(require("node:path"), 1);
var import_electron = require("electron");

// electron/processManager.ts
var import_node_child_process2 = require("node:child_process");
var import_node_crypto = __toESM(require("node:crypto"), 1);
var import_node_fs = __toESM(require("node:fs"), 1);
var import_node_net = __toESM(require("node:net"), 1);
var import_node_path = __toESM(require("node:path"), 1);
var import_node_util2 = require("node:util");

// server/desktopConfig.ts
var import_node_child_process = require("node:child_process");
var import_node_util = require("node:util");
var execFileAsync = (0, import_node_util.promisify)(import_node_child_process.execFile);
function redactSensitiveText(input) {
  if (!input) return "";
  return input.replace(/AIza[0-9A-Za-z_-]{20,}/g, "AIza[REDACTED]").replace(/\b(sk_[0-9A-Za-z_-]{16,}|lbb_[0-9A-Za-z_-]{10,}|blb_[0-9A-Za-z_-]{10,})\b/g, "[REDACTED_TOKEN]").replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1[REDACTED]");
}

// electron/processManager.ts
var execFileAsync2 = (0, import_node_util2.promisify)(import_node_child_process2.execFile);
function canBindPort(port, host) {
  return new Promise((resolve) => {
    const srv = import_node_net.default.createServer();
    srv.unref();
    srv.once("error", () => resolve(null));
    srv.listen(port, host, () => {
      const addr = srv.address();
      const bound = typeof addr === "object" && addr ? addr.port : null;
      srv.close(() => resolve(bound));
    });
  });
}
async function findAvailablePort(preferredPorts = [], host = "127.0.0.1") {
  for (const cand of preferredPorts) {
    if (Number.isInteger(cand) && cand >= 1024 && cand <= 65535) {
      const bound = await canBindPort(cand, host);
      if (bound !== null) return bound;
    }
  }
  const ephemeral = await canBindPort(0, host);
  if (ephemeral === null) {
    throw new Error(`Unable to allocate a free TCP port on ${host}`);
  }
  return ephemeral;
}
function isPidRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function terminateTrackedPid(pid, child, timeoutMs = 3500) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  const waitExit = new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  if (process.platform === "win32") {
    await execFileAsync2("taskkill", ["/PID", String(pid), "/T"], { timeout: 2500 }).catch(() => void 0);
    await waitExit;
    if (isPidRunning(pid)) {
      await execFileAsync2("taskkill", ["/PID", String(pid), "/T", "/F"], { timeout: 2500 }).catch(() => void 0);
    }
    return;
  }
  try {
    if (child && !child.killed) {
      child.kill("SIGTERM");
    } else {
      process.kill(pid, "SIGTERM");
    }
  } catch {
    return;
  }
  await waitExit;
  if (isPidRunning(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
    }
  }
}
async function fetchJsonWithTimeout(url, init, timeoutMs = 2e3) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...init, signal: ctrl.signal });
    const text = await resp.text();
    const data = text ? JSON.parse(text) : {};
    if (!resp.ok) {
      throw new Error(data?.error || `HTTP ${resp.status}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}
async function waitForHttpReady(url, check, isAborted, timeoutMs = 2e4) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    if (isAborted()) {
      throw new Error("Startup aborted because service stopped.");
    }
    try {
      const data = await fetchJsonWithTimeout(url, void 0, 1500);
      if (check(data)) return data;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw lastErr instanceof Error ? lastErr : new Error(`Timed out waiting for ${url}`);
}
var DesktopServiceManager = class {
  constructor(opts) {
    this.trackedPids = /* @__PURE__ */ new Set();
    this.backendChild = null;
    this.bridgeChild = null;
    this.stopping = false;
    this.opts = opts;
    this.state = {
      phase: "booting",
      statusLabel: "Initializing desktop workspace...",
      backend: { running: false, port: null, url: null, pid: null, error: null },
      bridge: { running: false, port: null, url: null, pid: null, paired: false, error: null, hardware: null },
      dependencies: null,
      logs: [],
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  getState() {
    return {
      ...this.state,
      backend: { ...this.state.backend },
      bridge: { ...this.state.bridge },
      logs: [...this.state.logs]
    };
  }
  getTrackedPids() {
    return Array.from(this.trackedPids);
  }
  appendLog(source, rawLine) {
    const clean = redactSensitiveText(rawLine.trim());
    if (!clean) return;
    const stamped = `[${(/* @__PURE__ */ new Date()).toLocaleTimeString()}] [${source}] ${clean}`;
    this.state.logs.push(stamped);
    if (this.state.logs.length > 140) {
      this.state.logs.splice(0, this.state.logs.length - 140);
    }
  }
  setState(patch) {
    this.state = {
      ...this.state,
      ...patch,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    this.opts.onStateChange?.(this.getState());
  }
  spawnBackend(port) {
    return new Promise((resolve, reject) => {
      if (!import_node_fs.default.existsSync(this.opts.backendEntry)) {
        reject(new Error(`Studio backend entry not found: ${this.opts.backendEntry}`));
        return;
      }
      const nodeBin = this.opts.nodeExecutable || process.execPath;
      const env = {
        ...process.env,
        ...this.opts.extraEnv || {},
        NODE_ENV: "production",
        PORT: String(port),
        HOST: "127.0.0.1",
        STUDIO_DESKTOP_MODE: "1",
        STUDIO_DATA_DIR: this.opts.dataDir,
        STUDIO_RESOURCES_DIR: this.opts.resourcesDir,
        STUDIO_STATIC_DIR: this.opts.staticDir
      };
      if (this.opts.useElectronRunAsNode) {
        env.ELECTRON_RUN_AS_NODE = "1";
      } else {
        delete env.ELECTRON_RUN_AS_NODE;
      }
      const unpackedNodeModules = import_node_path.default.join(this.opts.resourcesDir, "app.asar.unpacked", "node_modules");
      const localNodeModules = import_node_path.default.resolve(import_node_path.default.dirname(this.opts.backendEntry), "..", "node_modules");
      const nodePathEntries = [
        ...import_node_fs.default.existsSync(unpackedNodeModules) ? [unpackedNodeModules] : [],
        ...import_node_fs.default.existsSync(localNodeModules) ? [localNodeModules] : [],
        ...env.NODE_PATH ? [env.NODE_PATH] : []
      ];
      if (nodePathEntries.length > 0) {
        env.NODE_PATH = nodePathEntries.join(import_node_path.default.delimiter);
      }
      if (this.opts.settingsSecret) {
        env.STUDIO_SETTINGS_SECRET = this.opts.settingsSecret;
      }
      const child = (0, import_node_child_process2.spawn)(nodeBin, [this.opts.backendEntry], {
        cwd: this.opts.dataDir,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
      this.backendChild = child;
      if (child.pid) {
        this.trackedPids.add(child.pid);
      }
      this.state.backend = {
        running: true,
        port,
        url: `http://127.0.0.1:${port}`,
        pid: child.pid ?? null,
        error: null
      };
      let settled = false;
      child.stdout?.on("data", (chunk) => {
        for (const ln of chunk.toString("utf8").split(/\r?\n/)) {
          this.appendLog("backend", ln);
        }
      });
      child.stderr?.on("data", (chunk) => {
        for (const ln of chunk.toString("utf8").split(/\r?\n/)) {
          this.appendLog("backend", ln);
        }
      });
      child.once("error", (err) => {
        this.appendLog("backend", `Process error: ${err.message}`);
        this.state.backend.running = false;
        this.state.backend.error = err.message;
        if (child.pid) this.trackedPids.delete(child.pid);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      child.once("exit", (code, sig) => {
        if (child.pid) this.trackedPids.delete(child.pid);
        this.state.backend.running = false;
        this.state.backend.pid = null;
        if (!this.stopping && code !== 0) {
          const msg = `Studio backend exited unexpectedly (code=${code ?? "null"}, signal=${sig ?? "none"})`;
          this.appendLog("backend", msg);
          this.state.backend.error = msg;
          this.setState({
            phase: "error",
            statusLabel: msg
          });
        }
      });
      settled = true;
      resolve();
    });
  }
  parsePythonSpec(spec) {
    const clean = spec.trim();
    if (!clean) return null;
    if (clean.endsWith(" -3")) {
      return { cmd: clean.slice(0, -3).trim(), prefix: ["-3"] };
    }
    return { cmd: clean, prefix: [] };
  }
  async spawnBridge(bridgePort, pythonSpec, ephemeralPairCode, blenderBin) {
    const parsedPy = this.parsePythonSpec(pythonSpec);
    if (!parsedPy || !import_node_fs.default.existsSync(this.opts.bridgeScriptPath)) {
      throw new Error("Python 3 runtime or local_blender_bridge.py is unavailable.");
    }
    const bridgeWorkDir = import_node_path.default.join(this.opts.dataDir, "bridge");
    import_node_fs.default.mkdirSync(bridgeWorkDir, { recursive: true });
    const args = [
      ...parsedPy.prefix,
      this.opts.bridgeScriptPath,
      "--port",
      String(bridgePort),
      "--work-dir",
      bridgeWorkDir
    ];
    if (blenderBin) {
      args.push("--blender", blenderBin);
    }
    const env = {
      ...process.env,
      STUDIO_BRIDGE_PORT: String(bridgePort),
      STUDIO_BRIDGE_PAIR_CODE: ephemeralPairCode,
      STUDIO_BRIDGE_STATE_DIR: bridgeWorkDir,
      STUDIO_PARENT_PID: String(process.pid)
    };
    if (blenderBin) {
      env.STUDIO_BLENDER_BIN = blenderBin;
    }
    await new Promise((resolve, reject) => {
      const child = (0, import_node_child_process2.spawn)(parsedPy.cmd, args, {
        cwd: this.opts.dataDir,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
      this.bridgeChild = child;
      if (child.pid) {
        this.trackedPids.add(child.pid);
      }
      this.state.bridge = {
        ...this.state.bridge,
        running: true,
        port: bridgePort,
        url: `http://127.0.0.1:${bridgePort}`,
        pid: child.pid ?? null,
        paired: false,
        error: null
      };
      let settled = false;
      child.stdout?.on("data", (chunk) => {
        for (const ln of chunk.toString("utf8").split(/\r?\n/)) {
          const safe = ln.includes("Pairing Code") ? "Pairing Code  : [MANAGED INTERNALLY]" : ln;
          this.appendLog("bridge", safe);
        }
      });
      child.stderr?.on("data", (chunk) => {
        for (const ln of chunk.toString("utf8").split(/\r?\n/)) {
          this.appendLog("bridge", ln);
        }
      });
      child.once("error", (err) => {
        if (child.pid) this.trackedPids.delete(child.pid);
        this.state.bridge.running = false;
        this.state.bridge.error = err.message;
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      child.once("exit", (code) => {
        if (child.pid) this.trackedPids.delete(child.pid);
        this.state.bridge.running = false;
        this.state.bridge.pid = null;
        if (!this.stopping && code !== 0) {
          this.state.bridge.error = `Local Blender Bridge exited (code=${code ?? "null"})`;
          this.appendLog("bridge", this.state.bridge.error);
        }
      });
      settled = true;
      resolve();
    });
  }
  async startAll() {
    this.stopping = false;
    import_node_fs.default.mkdirSync(this.opts.dataDir, { recursive: true });
    this.setState({
      phase: "starting_backend",
      statusLabel: "Starting Studio production server..."
    });
    const backendPort = await findAvailablePort(this.opts.preferredBackendPorts || [0], "127.0.0.1");
    await this.spawnBackend(backendPort);
    const backendUrl = `http://127.0.0.1:${backendPort}`;
    await waitForHttpReady(
      `${backendUrl}/api/health`,
      (d) => Boolean(d?.ok && d?.ready !== false),
      () => this.stopping || !this.state.backend.running,
      25e3
    );
    this.setState({
      phase: "detecting_dependencies",
      statusLabel: "Detecting Blender 5.x, Python, and FFmpeg..."
    });
    const deps = await fetchJsonWithTimeout(`${backendUrl}/api/desktop/dependencies`, void 0, 15e3);
    this.setState({ dependencies: deps });
    const blenderItem = deps.items.find((i) => i.id === "blender");
    const pythonItem = deps.items.find((i) => i.id === "python");
    const ffmpegItem = deps.items.find((i) => i.id === "ffmpeg");
    const scriptItem = deps.items.find((i) => i.id === "bridgeScript");
    if (!pythonItem?.found || !pythonItem.path || !scriptItem?.found) {
      const missingMsg = !pythonItem?.found ? "Python 3 was not found \u2014 Local Blender Bridge inactive (Cloud WebGL & Settings still available)." : "Bundled bridge script missing \u2014 Cloud WebGL fallback remains active.";
      this.appendLog("desktop", missingMsg);
      this.setState({
        phase: "degraded",
        statusLabel: !ffmpegItem?.found ? "FFmpeg not found. Open Settings to configure FFmpeg and Python." : missingMsg
      });
      return this.getState();
    }
    this.setState({
      phase: "starting_bridge",
      statusLabel: blenderItem?.found ? `Launching Local Blender Bridge (${blenderItem.version || "Blender"})...` : "Launching Local Blender Bridge service..."
    });
    const bridgePort = await findAvailablePort(this.opts.preferredBridgePorts || [17420, 0], "127.0.0.1");
    const bridgeUrl = `http://127.0.0.1:${bridgePort}`;
    const ephemeralCode = import_node_crypto.default.randomBytes(4).toString("hex").slice(0, 6).toUpperCase();
    await this.spawnBridge(bridgePort, pythonItem.path, ephemeralCode, blenderItem?.path || null);
    const bridgeHealth = await waitForHttpReady(
      `${bridgeUrl}/health`,
      (d) => Boolean(d?.ok),
      () => this.stopping || !this.state.bridge.running,
      25e3
    );
    this.setState({
      phase: "pairing_bridge",
      statusLabel: "Pairing Studio with Local Blender Bridge securely...",
      bridge: {
        ...this.state.bridge,
        hardware: bridgeHealth.hardware || null
      }
    });
    await fetchJsonWithTimeout(
      `${backendUrl}/api/blender/local-bridge/settings`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bridgeUrl,
          ...blenderItem?.found ? { autoRenderEnabled: true } : {}
        })
      },
      4e3
    );
    const testRes = await fetchJsonWithTimeout(
      `${backendUrl}/api/blender/local-bridge/test`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bridgeUrl })
      },
      5e3
    );
    let paired = Boolean(testRes.reachable && testRes.tokenValid);
    let hardware = testRes.hardware || bridgeHealth.hardware || null;
    if (!paired) {
      const pairRes = await fetchJsonWithTimeout(
        `${backendUrl}/api/blender/local-bridge/pair`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: ephemeralCode, bridgeUrl })
        },
        5e3
      );
      paired = Boolean(pairRes.paired);
      hardware = pairRes.hardware || hardware;
    }
    const readyPhase = !ffmpegItem?.found || !blenderItem?.found ? "degraded" : "ready";
    const readyLabel = readyPhase === "ready" ? `Ready \xB7 ${hardware?.blenderVersion || "Blender connected"} \xB7 FFmpeg verified` : !ffmpegItem?.found ? "FFmpeg not detected. Configure FFmpeg in Settings before exporting MP4." : "Desktop ready (Blender not detected \u2014 Cloud WebGL fallback available, or set blender.exe in Settings).";
    this.setState({
      phase: readyPhase,
      statusLabel: readyLabel,
      bridge: {
        ...this.state.bridge,
        paired,
        hardware
      }
    });
    return this.getState();
  }
  async stopAll() {
    this.stopping = true;
    this.setState({
      phase: "stopping",
      statusLabel: "Shutting down Studio background services..."
    });
    const bridgePid = this.bridgeChild?.pid;
    const bridgeChild = this.bridgeChild;
    this.bridgeChild = null;
    if (bridgePid) {
      await terminateTrackedPid(bridgePid, bridgeChild, 3500);
      this.trackedPids.delete(bridgePid);
    }
    const backendPid = this.backendChild?.pid;
    const backendChild = this.backendChild;
    this.backendChild = null;
    if (backendPid) {
      await terminateTrackedPid(backendPid, backendChild, 3500);
      this.trackedPids.delete(backendPid);
    }
    this.state.backend = { running: false, port: null, url: null, pid: null, error: null };
    this.state.bridge = {
      running: false,
      port: null,
      url: null,
      pid: null,
      paired: false,
      error: null,
      hardware: null
    };
    this.setState({
      phase: "stopped",
      statusLabel: "All managed Studio services stopped."
    });
  }
  async restartAll() {
    await this.stopAll();
    return this.startAll();
  }
};

// electron/main.ts
var mainWindow = null;
var serviceManager = null;
var isQuitting = false;
function getStudioDataDir() {
  return import_node_path2.default.join(import_electron.app.getPath("userData"), "studio-data");
}
function getOrCreateSettingsSecret(dataDir) {
  import_node_fs2.default.mkdirSync(dataDir, { recursive: true });
  const seedFile = import_node_path2.default.join(dataDir, ".settings-seed.bin");
  const fallbackFile = import_node_path2.default.join(dataDir, ".settings-seed.hex");
  try {
    if (import_electron.safeStorage.isEncryptionAvailable() && import_node_fs2.default.existsSync(seedFile)) {
      return import_electron.safeStorage.decryptString(import_node_fs2.default.readFileSync(seedFile));
    }
  } catch {
  }
  try {
    if (import_node_fs2.default.existsSync(fallbackFile)) {
      const val = import_node_fs2.default.readFileSync(fallbackFile, "utf8").trim();
      if (val.length >= 32) return val;
    }
  } catch {
  }
  const secret = import_node_crypto2.default.randomBytes(32).toString("hex");
  try {
    if (import_electron.safeStorage.isEncryptionAvailable()) {
      import_node_fs2.default.writeFileSync(seedFile, import_electron.safeStorage.encryptString(secret));
      return secret;
    }
  } catch {
  }
  import_node_fs2.default.writeFileSync(fallbackFile, secret, { mode: 384 });
  return secret;
}
function resolveRuntimePaths() {
  const resourcesDir = import_electron.app.isPackaged ? process.resourcesPath : import_node_path2.default.resolve(__dirname, "..");
  const appRoot = import_electron.app.isPackaged ? import_node_path2.default.join(process.resourcesPath, "app.asar") : import_node_path2.default.resolve(__dirname, "..");
  const unpackedRoot = import_electron.app.isPackaged ? import_node_path2.default.join(process.resourcesPath, "app.asar.unpacked") : appRoot;
  const staticDir = import_node_fs2.default.existsSync(import_node_path2.default.join(appRoot, "dist", "index.html")) ? import_node_path2.default.join(appRoot, "dist") : import_node_path2.default.resolve(resourcesDir, "dist");
  const backendCandidates = [
    import_node_path2.default.join(unpackedRoot, "dist-electron", "server.cjs"),
    import_node_path2.default.join(resourcesDir, "dist-electron", "server.cjs"),
    import_node_path2.default.join(appRoot, "dist-electron", "server.cjs")
  ];
  const backendCandidate = backendCandidates.find((p) => import_node_fs2.default.existsSync(p)) || backendCandidates[0];
  const bridgeCandidate = import_node_fs2.default.existsSync(import_node_path2.default.join(resourcesDir, "local_blender_bridge.py")) ? import_node_path2.default.join(resourcesDir, "local_blender_bridge.py") : import_node_path2.default.join(appRoot, "local_blender_bridge.py");
  const iconCandidate = import_node_fs2.default.existsSync(import_node_path2.default.join(resourcesDir, "build", "icon.png")) ? import_node_path2.default.join(resourcesDir, "build", "icon.png") : import_node_path2.default.join(appRoot, "build", "icon.png");
  const bootHtml = import_node_path2.default.join(__dirname, "boot.html");
  return { resourcesDir, staticDir, backendCandidate, bridgeCandidate, iconCandidate, bootHtml };
}
function broadcastState(state) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("desktop:startup-state", state);
  }
}
function isAllowedLoopbackNav(targetUrl) {
  try {
    const u = new URL(targetUrl);
    return u.protocol === "file:" || u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
  } catch {
    return false;
  }
}
function buildAppMenu() {
  const template = [
    {
      label: "File",
      submenu: [
        {
          label: "Open Data Folder",
          click: () => {
            void import_electron.shell.openPath(getStudioDataDir());
          }
        },
        { type: "separator" },
        { role: "quit", label: "Exit" }
      ]
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" }
      ]
    },
    {
      label: "Services",
      submenu: [
        {
          label: "Restart Backend & Blender Bridge",
          click: () => {
            void serviceManager?.restartAll().then((st) => {
              if (st.backend.url && mainWindow && !mainWindow.isDestroyed()) {
                void mainWindow.loadURL(st.backend.url);
              }
            });
          }
        }
      ]
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" }
      ]
    },
    {
      label: "Help",
      submenu: [
        {
          label: "About AI Cartoon Shorts Studio",
          click: () => {
            if (!mainWindow) return;
            const st = serviceManager?.getState();
            void import_electron.dialog.showMessageBox(mainWindow, {
              type: "info",
              title: "AI Cartoon Shorts Studio",
              message: `AI Cartoon Shorts Studio v${import_electron.app.getVersion()}`,
              detail: [
                st?.statusLabel || "Desktop Edition",
                `Data Folder: ${getStudioDataDir()}`,
                st?.backend.port ? `Backend Port: 127.0.0.1:${st.backend.port}` : "",
                st?.bridge.port ? `Blender Bridge Port: 127.0.0.1:${st.bridge.port}` : ""
              ].filter(Boolean).join("\n")
            });
          }
        }
      ]
    }
  ];
  return import_electron.Menu.buildFromTemplate(template);
}
async function createAndBootWindow() {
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
    onStateChange: broadcastState
  });
  mainWindow = new import_electron.BrowserWindow({
    width: 1400,
    height: 920,
    minWidth: 1024,
    minHeight: 700,
    title: "AI Cartoon Shorts Studio",
    backgroundColor: "#0B0D12",
    icon: import_node_fs2.default.existsSync(paths.iconCandidate) ? paths.iconCandidate : void 0,
    show: false,
    webPreferences: {
      preload: import_node_path2.default.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  import_electron.Menu.setApplicationMenu(buildAppMenu());
  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedLoopbackNav(url)) {
      return { action: "allow" };
    }
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedLoopbackNav(url)) {
      event.preventDefault();
    }
  });
  mainWindow.on("closed", () => {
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
      ...serviceManager.getState(),
      phase: "error",
      statusLabel: `Desktop startup failed: ${msg}`
    });
  }
}
function registerIpcHandlers() {
  import_electron.ipcMain.handle("desktop:get-version", () => import_electron.app.getVersion());
  import_electron.ipcMain.handle("desktop:get-startup-state", () => {
    return serviceManager?.getState() ?? null;
  });
  import_electron.ipcMain.handle("desktop:restart-services", async () => {
    if (!serviceManager) throw new Error("Desktop service manager not initialized.");
    const st = await serviceManager.restartAll();
    if (st.backend.url && mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(st.backend.url);
    }
    return st;
  });
  import_electron.ipcMain.handle("desktop:open-data-folder", async () => {
    const err = await import_electron.shell.openPath(getStudioDataDir());
    return err === "";
  });
  import_electron.ipcMain.handle("desktop:open-backend-window", async () => {
    const st = serviceManager?.getState();
    if (st?.backend.url && mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(st.backend.url);
      return true;
    }
    return false;
  });
  import_electron.ipcMain.handle("desktop:browse-executable", async (_event, kind) => {
    const titles = {
      blender: "Select Blender Executable (blender.exe)",
      python: "Select Python 3 Executable (python.exe)",
      ffmpeg: "Select FFmpeg Executable (ffmpeg.exe)"
    };
    const filters = process.platform === "win32" ? [{ name: "Executables", extensions: ["exe", "bat", "cmd"] }, { name: "All Files", extensions: ["*"] }] : [{ name: "All Files", extensions: ["*"] }];
    const res = mainWindow ? await import_electron.dialog.showOpenDialog(mainWindow, {
      title: titles[kind] || "Select Executable",
      properties: ["openFile"],
      filters
    }) : await import_electron.dialog.showOpenDialog({
      title: titles[kind] || "Select Executable",
      properties: ["openFile"],
      filters
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });
}
var gotSingleInstanceLock = import_electron.app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  import_electron.app.quit();
} else {
  import_electron.app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  import_electron.app.whenReady().then(async () => {
    registerIpcHandlers();
    await createAndBootWindow();
  });
  import_electron.app.on("before-quit", async (event) => {
    if (isQuitting) return;
    isQuitting = true;
    if (serviceManager) {
      event.preventDefault();
      try {
        await serviceManager.stopAll();
      } finally {
        import_electron.app.quit();
      }
    }
  });
  import_electron.app.on("window-all-closed", () => {
    import_electron.app.quit();
  });
}
