import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sqliteDir = path.join(rootDir, 'node_modules', 'better-sqlite3');
const releaseBinding = path.join(sqliteDir, 'build', 'Release', 'better_sqlite3.node');
const nativeCacheDir = path.join(rootDir, 'node_modules', '.teka-native');

if (!fs.existsSync(sqliteDir)) {
  console.log('[prepare-sqlite] better-sqlite3 not installed yet, skipping.');
  process.exit(0);
}

fs.mkdirSync(nativeCacheDir, { recursive: true });
const nodeAbi = process.versions.modules;
const nodeBindingDest = path.join(nativeCacheDir, `better_sqlite3-node-abi${nodeAbi}.node`);

// 1. Ensure a Node-ABI build exists and save it so plain `npm test` works under Node.
if (!fs.existsSync(nodeBindingDest)) {
  if (!fs.existsSync(releaseBinding)) {
    console.log('[prepare-sqlite] Building better-sqlite3 for Node ABI', nodeAbi);
    execFileSync('npm', ['rebuild', 'better-sqlite3'], { cwd: rootDir, stdio: 'inherit' });
  }
  if (fs.existsSync(releaseBinding)) {
    fs.copyFileSync(releaseBinding, nodeBindingDest);
    console.log('[prepare-sqlite] Saved Node ABI binding ->', path.relative(rootDir, nodeBindingDest));
  }
}

// 2. Rebuild better-sqlite3 for Electron so Electron main process loads cleanly.
const electronRebuildBin = path.join(
  rootDir,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'electron-rebuild.cmd' : 'electron-rebuild',
);

if (fs.existsSync(electronRebuildBin)) {
  console.log('[prepare-sqlite] Rebuilding better-sqlite3 for Electron ABI...');
  execFileSync(electronRebuildBin, ['-f', '-w', 'better-sqlite3'], {
    cwd: rootDir,
    stdio: 'inherit',
  });
  if (fs.existsSync(releaseBinding)) {
    const electronDest = path.join(nativeCacheDir, 'better_sqlite3-electron.node');
    fs.copyFileSync(releaseBinding, electronDest);
    console.log('[prepare-sqlite] Saved Electron ABI binding ->', path.relative(rootDir, electronDest));
  }
} else {
  console.log('[prepare-sqlite] electron-rebuild not found, skipping Electron rebuild.');
}
