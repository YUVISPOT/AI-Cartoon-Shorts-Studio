import type http from 'node:http';
import type { ServerOptions } from 'vite';

const DEFAULT_PORT = 3000;
const DEFAULT_HOST = '0.0.0.0';

function parseValidPort(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return null;
  return parsed;
}

/**
 * Resolve listen port with CLI flags taking precedence over process.env.PORT.
 * This prevents container-level proxy PORT overrides (e.g. PORT=8080 for nginx)
 * from colliding when launched with `--port 3000`.
 */
export function resolveServerPort(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env
): number {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--port=')) {
      const p = parseValidPort(arg.slice('--port='.length));
      if (p !== null) return p;
    } else if (arg.startsWith('-p=')) {
      const p = parseValidPort(arg.slice('-p='.length));
      if (p !== null) return p;
    } else if ((arg === '--port' || arg === '-p') && i + 1 < argv.length) {
      const p = parseValidPort(argv[i + 1]);
      if (p !== null) return p;
    }
  }

  return parseValidPort(env.PORT) ?? DEFAULT_PORT;
}

/**
 * Resolve listen host from CLI flags (--host) or HOST env var, defaulting to 0.0.0.0.
 */
export function resolveServerHost(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env
): string {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--host=')) {
      const val = arg.slice('--host='.length).trim();
      if (val) return val;
    } else if (arg === '--host' && i + 1 < argv.length) {
      const val = argv[i + 1].trim();
      if (val) return val;
    }
  }
  return env.HOST?.trim() || DEFAULT_HOST;
}

export function buildViteServerOptions(
  port: number,
  httpServer: http.Server,
  env: NodeJS.ProcessEnv = process.env
): ServerOptions {
  const hmrDisabled = env.DISABLE_HMR === 'true';
  if (hmrDisabled) {
    return {
      middlewareMode: true,
      port,
      allowedHosts: true,
      hmr: false,
      ws: false,
      watch: null,
    };
  }
  return {
    middlewareMode: true,
    port,
    allowedHosts: true,
    ws: { server: httpServer },
    watch: {},
  };
}
