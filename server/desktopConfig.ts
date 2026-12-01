import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { sanitizeApiKey } from './gemini';

const execFileAsync = promisify(execFile);

export interface StoredDesktopSettings {
  geminiApiKey?: string;
  elevenlabsApiKey?: string;
  blenderPath?: string;
  pythonPath?: string;
  ffmpegPath?: string;
  updatedAt?: string;
}

export interface SafeDesktopSettingsView {
  desktopMode: boolean;
  dataDir: string;
  resourcesDir: string;
  hasGeminiKey: boolean;
  geminiKeySource: 'settings' | 'env' | 'none';
  geminiKeyMask: string | null;
  hasElevenlabsKey: boolean;
  elevenlabsKeySource: 'settings' | 'env' | 'none';
  elevenlabsKeyMask: string | null;
  blenderPath: string;
  pythonPath: string;
  ffmpegPath: string;
  updatedAt: string | null;
}

export interface DependencyCheckItem {
  id: 'blender' | 'python' | 'ffmpeg' | 'ffprobe' | 'bridgeScript';
  label: string;
  found: boolean;
  required: boolean;
  path: string | null;
  version: string | null;
  details?: string;
  helpHint: string;
}

export interface DependencyCheckReport {
  checkedAt: string;
  platform: string;
  allRequiredReady: boolean;
  items: DependencyCheckItem[];
}

export function isDesktopMode(): boolean {
  return process.env.STUDIO_DESKTOP_MODE === '1' || process.env.STUDIO_DESKTOP_MODE === 'true';
}

export function getDataRoot(): string {
  const custom = process.env.STUDIO_DATA_DIR?.trim();
  return custom ? path.resolve(custom) : path.resolve(process.cwd(), 'data');
}

export function getProjectsRoot(): string {
  return path.join(getDataRoot(), 'projects');
}

export function getAssetsRoot(): string {
  return path.join(getDataRoot(), 'assets');
}

export function getBlenderStatePath(): string {
  return path.join(getDataRoot(), '.blender-bridge.json');
}

export function getResourcesRoot(): string {
  const custom = process.env.STUDIO_RESOURCES_DIR?.trim();
  return custom ? path.resolve(custom) : process.cwd();
}

export function resolveResourcePath(...segments: string[]): string {
  const resCandidate = path.join(getResourcesRoot(), ...segments);
  if (fsSync.existsSync(resCandidate)) return resCandidate;
  return path.resolve(process.cwd(), ...segments);
}

export function getSettingsFilePath(): string {
  return path.join(getDataRoot(), 'studio-settings.json');
}

export function maskSecretValue(secret: string | undefined): string | null {
  const clean = secret?.trim() || '';
  if (!clean || clean === 'MY_GEMINI_API_KEY' || clean === 'MY_ELEVENLABS_API_KEY') return null;
  if (clean.length <= 4) return '••••';
  return `••••${clean.slice(-4)}`;
}

export function redactSensitiveText(input: string): string {
  if (!input) return '';
  return input
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, 'AIza[REDACTED]')
    .replace(/AQ\.[0-9A-Za-z_-]{10,}/g, 'AQ.[REDACTED]')
    .replace(/\b(sk_[0-9A-Za-z_-]{16,}|lbb_[0-9A-Za-z_-]{10,}|blb_[0-9A-Za-z_-]{10,})\b/g, '[REDACTED_TOKEN]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]');
}

function normalizeOptionalPath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/[\0\r\n]/g, '').trim();
  if (!cleaned) return undefined;
  if (cleaned.length > 500) {
    throw new Error('Executable path is too long (max 500 characters).');
  }
  return cleaned;
}

function normalizeOptionalSecret(raw: unknown, label: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = sanitizeApiKey(raw);
  if (!cleaned) return undefined;
  if (cleaned.length < 10 || cleaned.length > 300) {
    throw new Error(`${label} looks invalid (must be between 10 and 300 characters).`);
  }
  return cleaned;
}

interface EncryptedEnvelope {
  encrypted: true;
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  data: string;
}

function getEnvelopeKey(): Buffer | null {
  const raw = process.env.STUDIO_SETTINGS_SECRET?.trim();
  if (!raw || raw.length < 16) return null;
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

function encryptEnvelope(plainJson: string, key: Buffer): EncryptedEnvelope {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plainJson, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    encrypted: true,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: enc.toString('base64'),
  };
}

function decryptEnvelope(env: EncryptedEnvelope, key: Buffer): string {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(env.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(env.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(env.data, 'base64')), decipher.final()]).toString('utf8');
}

let cachedSettings: StoredDesktopSettings | null = null;
let baselineEnvCaptured = false;
let baselineGeminiEnv: string | undefined;
let baselineElevenlabsEnv: string | undefined;

function captureBaselineEnvOnce(): void {
  if (baselineEnvCaptured) return;
  baselineEnvCaptured = true;
  const g = sanitizeApiKey(process.env.GEMINI_API_KEY);
  baselineGeminiEnv = g && g !== 'MY_GEMINI_API_KEY' ? g : undefined;
  const el = sanitizeApiKey(process.env.ELEVENLABS_API_KEY);
  baselineElevenlabsEnv = el && el !== 'MY_ELEVENLABS_API_KEY' ? el : undefined;
}

export function applyDesktopSettingsToEnv(settings: StoredDesktopSettings): void {
  captureBaselineEnvOnce();

  const sanitizedGemini = sanitizeApiKey(settings.geminiApiKey);
  if (sanitizedGemini) {
    process.env.GEMINI_API_KEY = sanitizedGemini;
  } else if (baselineGeminiEnv) {
    process.env.GEMINI_API_KEY = baselineGeminiEnv;
  } else {
    delete process.env.GEMINI_API_KEY;
  }

  if (settings.elevenlabsApiKey?.trim()) {
    process.env.ELEVENLABS_API_KEY = settings.elevenlabsApiKey.trim();
  } else if (baselineElevenlabsEnv) {
    process.env.ELEVENLABS_API_KEY = baselineElevenlabsEnv;
  } else {
    delete process.env.ELEVENLABS_API_KEY;
  }

  if (settings.blenderPath?.trim()) {
    process.env.STUDIO_BLENDER_BIN = settings.blenderPath.trim();
  } else {
    delete process.env.STUDIO_BLENDER_BIN;
  }

  if (settings.pythonPath?.trim()) {
    process.env.STUDIO_PYTHON_BIN = settings.pythonPath.trim();
  } else {
    delete process.env.STUDIO_PYTHON_BIN;
  }

  if (settings.ffmpegPath?.trim()) {
    process.env.STUDIO_FFMPEG_PATH = settings.ffmpegPath.trim();
  } else {
    delete process.env.STUDIO_FFMPEG_PATH;
  }
}

export async function loadStoredDesktopSettings(forceReload = false): Promise<StoredDesktopSettings> {
  captureBaselineEnvOnce();
  if (cachedSettings && !forceReload) return { ...cachedSettings };

  const filePath = getSettingsFilePath();
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as StoredDesktopSettings | EncryptedEnvelope;
    let decoded: StoredDesktopSettings;
    if ((parsed as EncryptedEnvelope)?.encrypted) {
      const key = getEnvelopeKey();
      if (!key) {
        decoded = {};
      } else {
        decoded = JSON.parse(decryptEnvelope(parsed as EncryptedEnvelope, key)) as StoredDesktopSettings;
      }
    } else {
      decoded = parsed as StoredDesktopSettings;
    }
    cachedSettings = decoded && typeof decoded === 'object' ? decoded : {};
  } catch {
    cachedSettings = {};
  }
  applyDesktopSettingsToEnv(cachedSettings);
  return { ...cachedSettings };
}

export async function saveStoredDesktopSettings(next: StoredDesktopSettings): Promise<StoredDesktopSettings> {
  const filePath = getSettingsFilePath();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const payload: StoredDesktopSettings = {
    ...(next.geminiApiKey ? { geminiApiKey: next.geminiApiKey } : {}),
    ...(next.elevenlabsApiKey ? { elevenlabsApiKey: next.elevenlabsApiKey } : {}),
    ...(next.blenderPath ? { blenderPath: next.blenderPath } : {}),
    ...(next.pythonPath ? { pythonPath: next.pythonPath } : {}),
    ...(next.ffmpegPath ? { ffmpegPath: next.ffmpegPath } : {}),
    updatedAt: new Date().toISOString(),
  };

  const key = getEnvelopeKey();
  const text = key
    ? JSON.stringify(encryptEnvelope(JSON.stringify(payload), key), null, 2)
    : JSON.stringify(payload, null, 2);

  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  await fs.writeFile(tmp, text, 'utf8');
  await fs.chmod(tmp, 0o600).catch(() => undefined);
  await fs.rename(tmp, filePath);
  await fs.chmod(filePath, 0o600).catch(() => undefined);

  cachedSettings = payload;
  applyDesktopSettingsToEnv(payload);
  return { ...payload };
}

export async function initDesktopConfig(): Promise<SafeDesktopSettingsView> {
  await loadStoredDesktopSettings(true);
  return getSafeDesktopSettings();
}

export async function getSafeDesktopSettings(): Promise<SafeDesktopSettingsView> {
  const stored = await loadStoredDesktopSettings();
  const activeGemini = sanitizeApiKey(process.env.GEMINI_API_KEY);
  const activeElevenlabs = sanitizeApiKey(process.env.ELEVENLABS_API_KEY);

  const geminiMask = maskSecretValue(activeGemini);
  const elevenlabsMask = maskSecretValue(activeElevenlabs);

  return {
    desktopMode: isDesktopMode(),
    dataDir: getDataRoot(),
    resourcesDir: getResourcesRoot(),
    hasGeminiKey: Boolean(geminiMask),
    geminiKeySource: stored.geminiApiKey ? 'settings' : geminiMask ? 'env' : 'none',
    geminiKeyMask: geminiMask,
    hasElevenlabsKey: Boolean(elevenlabsMask),
    elevenlabsKeySource: stored.elevenlabsApiKey ? 'settings' : elevenlabsMask ? 'env' : 'none',
    elevenlabsKeyMask: elevenlabsMask,
    blenderPath: stored.blenderPath || '',
    pythonPath: stored.pythonPath || '',
    ffmpegPath: stored.ffmpegPath || '',
    updatedAt: stored.updatedAt || null,
  };
}

export async function updateDesktopSettings(patch: {
  geminiApiKey?: string;
  clearGeminiApiKey?: boolean;
  elevenlabsApiKey?: string;
  clearElevenlabsApiKey?: boolean;
  blenderPath?: string;
  pythonPath?: string;
  ffmpegPath?: string;
}): Promise<SafeDesktopSettingsView> {
  const current = await loadStoredDesktopSettings();
  const next: StoredDesktopSettings = { ...current };

  if (patch.clearGeminiApiKey) {
    delete next.geminiApiKey;
  } else if (patch.geminiApiKey !== undefined && patch.geminiApiKey.trim() !== '') {
    next.geminiApiKey = normalizeOptionalSecret(patch.geminiApiKey, 'Gemini API key');
  }

  if (patch.clearElevenlabsApiKey) {
    delete next.elevenlabsApiKey;
  } else if (patch.elevenlabsApiKey !== undefined && patch.elevenlabsApiKey.trim() !== '') {
    next.elevenlabsApiKey = normalizeOptionalSecret(patch.elevenlabsApiKey, 'ElevenLabs API key');
  }

  if (patch.blenderPath !== undefined) {
    next.blenderPath = normalizeOptionalPath(patch.blenderPath);
  }
  if (patch.pythonPath !== undefined) {
    next.pythonPath = normalizeOptionalPath(patch.pythonPath);
  }
  if (patch.ffmpegPath !== undefined) {
    next.ffmpegPath = normalizeOptionalPath(patch.ffmpegPath);
  }

  await saveStoredDesktopSettings(next);
  return getSafeDesktopSettings();
}

export function resetDesktopConfigCacheForTests(): void {
  cachedSettings = null;
  baselineEnvCaptured = false;
  baselineGeminiEnv = undefined;
  baselineElevenlabsEnv = undefined;
}

async function probeExecutableVersion(
  bin: string,
  args: string[],
  timeout = 5000
): Promise<{ ok: boolean; firstLine: string | null }> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, { timeout });
    const combined = `${stdout || ''}\n${stderr || ''}`.trim();
    const firstLine = combined.split(/\r?\n/).map((s) => s.trim()).find(Boolean) || null;
    return { ok: true, firstLine };
  } catch {
    return { ok: false, firstLine: null };
  }
}

async function findExecutableOnPath(names: string[]): Promise<string | null> {
  const envPath = process.env.PATH || '';
  const dirs = envPath.split(path.delimiter).filter(Boolean);
  for (const name of names) {
    if (path.isAbsolute(name) && fsSync.existsSync(name)) {
      return name;
    }
    for (const dir of dirs) {
      const candidate = path.join(dir, name);
      if (fsSync.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export async function getFfmpegExecutable(): Promise<string> {
  const custom = process.env.STUDIO_FFMPEG_PATH?.trim();
  if (custom && fsSync.existsSync(custom)) return custom;

  const isWin = process.platform === 'win32';
  const bundled = resolveResourcePath('bin', isWin ? 'ffmpeg.exe' : 'ffmpeg');
  if (fsSync.existsSync(bundled)) return bundled;

  const found = await findExecutableOnPath(isWin ? ['ffmpeg.exe', 'ffmpeg'] : ['ffmpeg']);
  if (found) return found;

  if (isWin) {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const winCandidates = [
      path.join(localApp, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'),
      'C:\\ffmpeg\\bin\\ffmpeg.exe',
      'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe',
      'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
    ];
    for (const cand of winCandidates) {
      if (fsSync.existsSync(cand)) return cand;
    }
  }

  return 'ffmpeg';
}

export async function getFfprobeExecutable(): Promise<string> {
  const ffmpegExe = await getFfmpegExecutable();
  if (path.isAbsolute(ffmpegExe)) {
    const sibling = path.join(
      path.dirname(ffmpegExe),
      process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'
    );
    if (fsSync.existsSync(sibling)) return sibling;
  }
  const isWin = process.platform === 'win32';
  const found = await findExecutableOnPath(isWin ? ['ffprobe.exe', 'ffprobe'] : ['ffprobe']);
  return found || 'ffprobe';
}

export async function verifyFinalMp4File(filePath: string): Promise<{ sizeBytes: number; codec?: string; width?: number; height?: number }> {
  const stat = await fs.stat(filePath).catch(() => null);
  if (!stat || stat.size < 512) {
    throw new Error(`Rendered MP4 output is missing or too small (${stat?.size ?? 0} bytes).`);
  }
  const fh = await fs.open(filePath, 'r');
  try {
    const header = Buffer.alloc(16);
    await fh.read(header, 0, 16, 0);
    if (header.subarray(4, 8).toString('ascii') !== 'ftyp') {
      throw new Error('Rendered MP4 output has an invalid container header (missing ftyp atom).');
    }
  } finally {
    await fh.close();
  }

  try {
    const ffprobe = await getFfprobeExecutable();
    const { stdout } = await execFileAsync(
      ffprobe,
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=codec_name,width,height',
        '-of',
        'json',
        filePath,
      ],
      { timeout: 10000 }
    );
    const parsed = JSON.parse(stdout || '{}') as {
      streams?: Array<{ codec_name?: string; width?: number; height?: number }>;
    };
    const stream = parsed.streams?.[0];
    if (!stream || !stream.width || !stream.height) {
      throw new Error('FFprobe verification failed: rendered MP4 contains no valid video stream.');
    }
    return {
      sizeBytes: stat.size,
      codec: stream.codec_name,
      width: stream.width,
      height: stream.height,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('FFprobe verification failed') || msg.includes('Rendered MP4 output')) {
      throw err;
    }
    // If ffprobe binary itself is unavailable, header + non-zero size check above already succeeded.
    return { sizeBytes: stat.size };
  }
}

export async function detectBlenderCandidate(): Promise<{ path: string | null; version: string | null }> {
  const candidates: string[] = [];
  if (process.env.STUDIO_BLENDER_BIN?.trim()) {
    candidates.push(process.env.STUDIO_BLENDER_BIN.trim());
  }
  if (process.platform === 'win32') {
    for (const drive of ['C', 'D', 'E']) {
      candidates.push(`${drive}:\\Program Files (x86)\\Steam\\steamapps\\common\\Blender\\blender.exe`);
      candidates.push(`${drive}:\\SteamLibrary\\steamapps\\common\\Blender\\blender.exe`);
    }
    for (const ver of ['5.3', '5.2', '5.1', '5.0', '4.4', '4.3', '4.2', '4.1', '4.0', '3.6']) {
      candidates.push(`C:\\Program Files\\Blender Foundation\\Blender ${ver}\\blender.exe`);
    }
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    for (const ver of ['5.3', '5.2', '5.1', '5.0', '4.4', '4.3', '4.2']) {
      candidates.push(path.join(localApp, 'Programs', 'Blender Foundation', `Blender ${ver}`, 'blender.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Blender.app/Contents/MacOS/Blender');
  } else {
    candidates.push('/usr/bin/blender', '/usr/local/bin/blender', '/snap/bin/blender');
  }

  const onPath = await findExecutableOnPath(process.platform === 'win32' ? ['blender.exe', 'blender'] : ['blender']);
  if (onPath) candidates.push(onPath);

  for (const cand of Array.from(new Set(candidates))) {
    if (!fsSync.existsSync(cand)) continue;
    const probe = await probeExecutableVersion(cand, ['--version'], 10000);
    if (probe.ok) {
      return { path: cand, version: probe.firstLine || 'Blender' };
    }
  }
  return { path: null, version: null };
}

async function findBlenderBundledPython(): Promise<string[]> {
  const results: string[] = [];
  const blender = await detectBlenderCandidate();
  if (!blender.path) return results;
  const blenderDir = path.dirname(blender.path);
  const pyName = process.platform === 'win32' ? 'python.exe' : 'python3';
  try {
    const entries = await fs.readdir(blenderDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const cand = path.join(blenderDir, ent.name, 'python', 'bin', pyName);
      if (fsSync.existsSync(cand)) results.push(cand);
    }
  } catch {
    // ignore
  }
  const directMac = path.resolve(blenderDir, '..', 'Resources');
  try {
    const entries = await fs.readdir(directMac, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const cand = path.join(directMac, ent.name, 'python', 'bin', pyName);
      if (fsSync.existsSync(cand)) results.push(cand);
    }
  } catch {
    // ignore
  }
  return results;
}

export async function detectPythonCandidate(): Promise<{
  command: string | null;
  argsPrefix: string[];
  version: string | null;
}> {
  const explicit = process.env.STUDIO_PYTHON_BIN?.trim();
  const attempts: Array<{ cmd: string; prefix: string[] }> = [];
  if (explicit) {
    attempts.push({ cmd: explicit, prefix: [] });
  }
  if (process.platform === 'win32') {
    attempts.push({ cmd: 'py', prefix: ['-3'] });
    attempts.push({ cmd: 'python', prefix: [] });
    attempts.push({ cmd: 'python3', prefix: [] });
  } else {
    attempts.push({ cmd: 'python3', prefix: [] });
    attempts.push({ cmd: 'python', prefix: [] });
  }
  for (const blenderPy of await findBlenderBundledPython()) {
    attempts.push({ cmd: blenderPy, prefix: [] });
  }

  for (const a of attempts) {
    const probe = await probeExecutableVersion(a.cmd, [...a.prefix, '--version'], 4000);
    if (probe.ok && probe.firstLine?.toLowerCase().includes('python 3')) {
      let resolvedPath = a.cmd;
      if (!path.isAbsolute(a.cmd)) {
        const found = await findExecutableOnPath(
          process.platform === 'win32' ? [`${a.cmd}.exe`, a.cmd] : [a.cmd]
        );
        if (found) resolvedPath = found;
      }
      return { command: resolvedPath, argsPrefix: a.prefix, version: probe.firstLine };
    }
  }
  return { command: null, argsPrefix: [], version: null };
}

export async function detectSystemDependencies(): Promise<DependencyCheckReport> {
  await loadStoredDesktopSettings();

  const [blender, python, ffmpegBin, ffprobeBin] = await Promise.all([
    detectBlenderCandidate(),
    detectPythonCandidate(),
    getFfmpegExecutable(),
    getFfprobeExecutable(),
  ]);

  const ffmpegProbe = await probeExecutableVersion(ffmpegBin, ['-version'], 4000);
  const ffprobeProbe = await probeExecutableVersion(ffprobeBin, ['-version'], 4000);
  const bridgeScriptPath = resolveResourcePath('local_blender_bridge.py');
  const bridgeExists = fsSync.existsSync(bridgeScriptPath);

  const items: DependencyCheckItem[] = [
    {
      id: 'blender',
      label: 'Blender Desktop (3D Render Engine)',
      found: Boolean(blender.path),
      required: false,
      path: blender.path,
      version: blender.version,
      details: blender.path
        ? 'External Blender detected automatically for EEVEE / Cycles rendering.'
        : 'Optional: Secondary WebGL Preview remains active if Blender is not installed.',
      helpHint:
        'Install Blender 5.x (e.g. Steam Blender or blender.org) or browse to blender.exe in Settings.',
    },
    {
      id: 'python',
      label: 'Python 3 Runtime (Bridge Runner)',
      found: Boolean(python.command),
      required: false,
      path: python.command ? `${python.command}${python.argsPrefix.length ? ` ${python.argsPrefix.join(' ')}` : ''}` : null,
      version: python.version,
      details: python.command
        ? 'Used automatically (or via Blender bundled Python) to run the Local Blender Bridge on loopback.'
        : 'Needed only for Local Blender Bridge; Secondary WebGL Preview works without Python.',
      helpHint: 'Install Python 3.10+ from python.org with the "py" launcher enabled or set python.exe in Settings.',
    },
    {
      id: 'ffmpeg',
      label: 'FFmpeg (MP4 & Audio Mastering)',
      found: ffmpegProbe.ok,
      required: true,
      path: ffmpegProbe.ok ? ffmpegBin : null,
      version: ffmpegProbe.firstLine,
      details: ffmpegProbe.ok
        ? 'Required for H.264 MP4 muxing, audio decoding, and contact sheets.'
        : 'FFmpeg executable could not be run on this system.',
      helpHint: 'Install FFmpeg (e.g. winget install Gyan.FFmpeg) or select ffmpeg.exe in Settings.',
    },
    {
      id: 'ffprobe',
      label: 'FFprobe (MP4 Output Verification)',
      found: ffprobeProbe.ok,
      required: false,
      path: ffprobeProbe.ok ? ffprobeBin : null,
      version: ffprobeProbe.firstLine,
      details: ffprobeProbe.ok
        ? 'Verifies rendered MP4 stream headers before export completes.'
        : 'Optional: falls back to MP4 header and file size verification.',
      helpHint: 'Included with standard FFmpeg builds (ffprobe.exe alongside ffmpeg.exe).',
    },
    {
      id: 'bridgeScript',
      label: 'Bundled Local Blender Bridge Script',
      found: bridgeExists,
      required: false,
      path: bridgeExists ? bridgeScriptPath : null,
      version: bridgeExists ? 'Bundled' : null,
      details: bridgeExists
        ? 'Managed internally by the Studio desktop shell.'
        : 'local_blender_bridge.py was not found in app resources.',
      helpHint: 'Reinstall the desktop package if resource files are missing.',
    },
  ];

  return {
    checkedAt: new Date().toISOString(),
    platform: `${os.platform()} ${os.release()} (${os.arch()})`,
    allRequiredReady: items.filter((i) => i.required).every((i) => i.found),
    items,
  };
}

export interface DesktopArtifactInfo {
  kind: 'portable' | 'installer' | 'zip';
  filename: string;
  sizeBytes: number;
  updatedAt: string;
  downloadUrl: string;
}

export interface DesktopPackageStatus {
  electronCompiled: boolean;
  installer: DesktopArtifactInfo | null;
  portable: DesktopArtifactInfo | null;
  zip: DesktopArtifactInfo | null;
  buildScriptAvailable: boolean;
}

export async function getDesktopPackageStatus(): Promise<DesktopPackageStatus> {
  const releaseDir = path.resolve(process.cwd(), 'release');
  const distElectronMain = path.resolve(process.cwd(), 'dist-electron', 'main.cjs');
  const buildScript = path.resolve(process.cwd(), 'build_windows_desktop.ps1');

  let installer: DesktopArtifactInfo | null = null;
  let portable: DesktopArtifactInfo | null = null;
  let zip: DesktopArtifactInfo | null = null;

  try {
    const entries = await fs.readdir(releaseDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const lower = ent.name.toLowerCase();
      if (ent.name.startsWith('__') || lower.includes('uninstaller')) continue;
      const fullPath = path.join(releaseDir, ent.name);
      const stat = await fs.stat(fullPath).catch(() => null);
      if (!stat || stat.size < 1024 * 1024) continue;
      if (lower.endsWith('.zip')) {
        zip = {
          kind: 'zip',
          filename: ent.name,
          sizeBytes: stat.size,
          updatedAt: stat.mtime.toISOString(),
          downloadUrl: '/api/desktop/download/zip',
        };
      } else if (lower.endsWith('.exe')) {
        if (lower.includes('portable')) {
          portable = {
            kind: 'portable',
            filename: ent.name,
            sizeBytes: stat.size,
            updatedAt: stat.mtime.toISOString(),
            downloadUrl: '/api/desktop/download/portable',
          };
        } else if (lower.includes('setup') || !installer) {
          installer = {
            kind: 'installer',
            filename: ent.name,
            sizeBytes: stat.size,
            updatedAt: stat.mtime.toISOString(),
            downloadUrl: '/api/desktop/download/installer',
          };
        }
      }
    }
  } catch {
    // release directory not created yet
  }

  return {
    electronCompiled: fsSync.existsSync(distElectronMain),
    installer,
    portable,
    zip,
    buildScriptAvailable: fsSync.existsSync(buildScript),
  };
}

export async function resolveDesktopArtifactPath(
  kind: 'portable' | 'installer' | 'zip'
): Promise<{ filePath: string; filename: string } | null> {
  const status = await getDesktopPackageStatus();
  const item = kind === 'portable' ? status.portable : kind === 'zip' ? status.zip : status.installer;
  if (!item) return null;
  const releaseDir = path.resolve(process.cwd(), 'release');
  const candidate = path.resolve(releaseDir, path.basename(item.filename));
  if (!candidate.startsWith(releaseDir + path.sep)) return null;
  if (!fsSync.existsSync(candidate)) return null;
  return { filePath: candidate, filename: item.filename };
}

