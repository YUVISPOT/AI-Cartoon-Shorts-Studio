import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const rootDir = process.cwd();

async function buildDesktop() {
  console.log('[desktop-build] Starting AI Cartoon Shorts Studio Desktop compilation...');

  // Ensure directories exist
  await fsp.mkdir(path.join(rootDir, 'dist-electron'), { recursive: true });

  // 1. Compile Electron Main Process -> dist-electron/main.cjs
  console.log('[desktop-build] Compiling electron/main.ts...');
  await build({
    entryPoints: [path.join(rootDir, 'electron/main.ts')],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['electron'],
    outfile: path.join(rootDir, 'dist-electron/main.cjs'),
  });

  // 2. Compile Electron Preload -> dist-electron/preload.cjs
  console.log('[desktop-build] Compiling electron/preload.ts...');
  await build({
    entryPoints: [path.join(rootDir, 'electron/preload.ts')],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['electron'],
    outfile: path.join(rootDir, 'dist-electron/preload.cjs'),
  });

  // 3. Compile Backend Server -> dist-electron/server.cjs
  console.log('[desktop-build] Compiling server.ts -> dist-electron/server.cjs...');
  await build({
    entryPoints: [path.join(rootDir, 'server.ts')],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['electron', 'vite', 'playwright-core'],
    outfile: path.join(rootDir, 'dist-electron/server.cjs'),
  });

  // 4. Copy boot.html
  const bootSrc = path.join(rootDir, 'electron/boot.html');
  const bootDst = path.join(rootDir, 'dist-electron/boot.html');
  if (fs.existsSync(bootSrc)) {
    await fsp.copyFile(bootSrc, bootDst);
    console.log('[desktop-build] Copied electron/boot.html -> dist-electron/boot.html');
  }

  // 5. Build Vite SPA
  console.log('[desktop-build] Building Vite frontend bundle...');
  await new Promise((resolve, reject) => {
    const child = spawn('npx', ['vite', 'build'], {
      cwd: rootDir,
      stdio: 'inherit',
      shell: true,
    });
    child.once('exit', (code) => {
      if (code === 0) resolve(true);
      else reject(new Error(`Vite build exited with code ${code}`));
    });
  });

  console.log('[desktop-build] Desktop compilation successfully completed in dist-electron/ & dist/.');

  const shouldPackage = process.argv.includes('--package') || process.argv.includes('--win');
  if (shouldPackage) {
    console.log('[desktop-build] Packaging Windows desktop installers via electron-builder...');
    await new Promise((resolve, reject) => {
      const child = spawn('npx', ['electron-builder', '--win', '--nsis', '--portable'], {
        cwd: rootDir,
        stdio: 'inherit',
        shell: true,
      });
      child.once('exit', (code) => {
        if (code === 0) {
          console.log('[desktop-build] Packaging complete! Check release/ directory.');
          resolve(true);
        } else {
          reject(new Error(`electron-builder exited with code ${code}`));
        }
      });
    });
  }
}

buildDesktop().catch((err) => {
  console.error('[desktop-build] Fatal error:', err);
  process.exit(1);
});
