import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { buildViteServerOptions, resolveServerHost, resolveServerPort } from './serverConfig';

test('resolveServerPort prefers explicit --port CLI argument over process.env.PORT', () => {
  assert.equal(resolveServerPort(['--port', '3000', '--host', '0.0.0.0'], { PORT: '8080' }), 3000);
  assert.equal(resolveServerPort(['--port=4100'], { PORT: '8080' }), 4100);
  assert.equal(resolveServerPort(['-p', '3050'], { PORT: '8080' }), 3050);
});

test('resolveServerPort falls back to env.PORT when CLI flag is omitted', () => {
  assert.equal(resolveServerPort([], { PORT: '8080' }), 8080);
});

test('resolveServerPort defaults to 3000 when neither CLI flag nor valid env.PORT is provided', () => {
  assert.equal(resolveServerPort([], {}), 3000);
  assert.equal(resolveServerPort(['--port', 'not-a-number'], { PORT: 'invalid' }), 3000);
  assert.equal(resolveServerPort(['--port', '99999'], {}), 3000);
});

test('resolveServerHost prefers --host CLI flag over env.HOST and defaults to 0.0.0.0', () => {
  assert.equal(resolveServerHost(['--host', '127.0.0.1'], { HOST: '0.0.0.0' }), '127.0.0.1');
  assert.equal(resolveServerHost(['--host=::'], {}), '::');
  assert.equal(resolveServerHost([], { HOST: '127.0.0.1' }), '127.0.0.1');
  assert.equal(resolveServerHost([], {}), '0.0.0.0');
});

test('buildViteServerOptions disables HMR, WS, and file watching when DISABLE_HMR=true', () => {
  const server = http.createServer();
  const opts = buildViteServerOptions(3000, server, { DISABLE_HMR: 'true' });
  assert.equal(opts.middlewareMode, true);
  assert.equal(opts.hmr, false);
  assert.equal(opts.ws, false);
  assert.equal(opts.watch, null);
});

test('buildViteServerOptions attaches Vite 8 ws to the existing httpServer when HMR is enabled', () => {
  const server = http.createServer();
  const opts = buildViteServerOptions(3000, server, {});
  assert.deepEqual(opts.ws, { server });
  assert.equal('hmr' in opts, false);
});
