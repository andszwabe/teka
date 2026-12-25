import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const testEnvRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-vitest-env-'));
process.env.XDG_CONFIG_HOME = path.join(testEnvRoot, 'config');
process.env.XDG_CACHE_HOME = path.join(testEnvRoot, 'cache');
// The archive index (D-113) lives in app data keyed by the vault's id; without this every test run
// minted a per-vault directory in ~/.local/share/teka/archives (907 of them per day, 207 MB).
process.env.XDG_DATA_HOME = path.join(testEnvRoot, 'data');

process.on('exit', () => {
  try {
    fs.rmSync(testEnvRoot, { recursive: true, force: true });
  } catch {
    // best effort
  }
});
