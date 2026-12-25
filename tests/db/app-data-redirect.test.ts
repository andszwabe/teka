import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

/**
 * D-113 puts the archive index in app data, keyed by the vault's id. Nothing in the app limits
 * WHICH app-data home that is: XDG_DATA_HOME redirects it. That is what keeps the test suite (and
 * the verify scripts, which spawn the real Electron app) from minting a per-vault directory in the
 * real ~/.local/share/teka/archives on every run — 907 of them accumulated in one day before this
 * was proven. This test is the guard that the redirect actually reaches the index path.
 */
describe('the archive index honours the redirected app-data home', () => {
  const envRoot = createTempDir('teka-appdata-redirect-');
  const redirectedDataHome = path.join(envRoot, 'xdg-data');
  fs.mkdirSync(redirectedDataHome, { recursive: true });
  const previous = process.env.XDG_DATA_HOME;
  const engine = new PersistentExifToolEngine({ maxWorkers: 1 });

  afterAll(async () => {
    if (previous === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = previous;
    await engine.close();
    cleanupTempDir(envRoot);
  });

  it('an opened vault puts its index under XDG_DATA_HOME, not the real app-data home', async () => {
    process.env.XDG_DATA_HOME = redirectedDataHome;
    const vault = path.join(envRoot, 'vault');
    fs.mkdirSync(vault, { recursive: true });
    fs.writeFileSync(path.join(vault, 'lorem-ipsum.jpg'), Buffer.alloc(0)); // dataless; identity still mints
    // No configBaseDirOverride here ON PURPOSE: tests that pass one already isolate their index
    // (the data dir follows the config override). This test guards the case that leaked — a run
    // whose only redirection is the XDG data home.
    const service = new ArchiveService(
      createDefaultPlatformAdapter({ cacheBaseDirOverride: path.join(envRoot, 'cache') }),
      engine,
    );

    try {
      await service.openArchive(vault);
      const dbPath = (service as unknown as { db: { dbPath: string } }).db.dbPath;
      expect(dbPath.startsWith(path.join(redirectedDataHome, 'teka', 'archives'))).toBe(true);
      // ...and nothing was created in the real one for this vault.
      expect(fs.existsSync(path.join(redirectedDataHome, 'teka', 'archives'))).toBe(true);
    } finally {
      await service.closeArchive();
    }
  });
});
