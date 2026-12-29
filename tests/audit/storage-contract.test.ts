import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { OpsDb, OPS_SCHEMA_VERSION } from '../../src/core/db/ops-db';
import { MetadataJournal } from '../../src/core/metadata/journal';
import { readVaultId, readOrCreateVaultId, vaultStatePath } from '../../src/core/vault/vault-id';
import { resolveArchiveCachePaths } from '../../src/core/db/paths';
import { createDefaultPlatformAdapter } from '../../src/core/platform';

/**
 * The mechanical half of docs/71_STORAGE-CONTRACT.md (D-113).
 * 1. The audit: writes under the app config dir must stay on the allowlist (preferences, app log, the
 *    per-vault index and recovery record in app data). Anything else there fails — no new durable state may hide in app data.
 * 2. The identity contract: the vault id lives in the vault, minted once, stable across re-reads; the
 *    index in app data is keyed by it, NOT by a hash of the vault path — a moved vault keeps its index.
 * 3. The metadata journal and undo history live in local `ops.sqlite` (D-148 exception to D-113),
 *    never under `<vault>/.teka/journal/`.
 * 4. The rebuild contract: index.sqlite is disposable by construction — this asserts the path is outside
 *    the synced vault and keyed by the vault id; full rescan-identity is covered by the coherence tests.
 */
describe('Storage contract (D-113 / docs/71)', () => {
  it('allowlists every getConfigBaseDir() consumer in src/', () => {
    const srcRoot = path.resolve(__dirname, '../../src');
    const allowed: Array<[string, RegExp]> = [
      // Preferences file — app-wide taste (pointer test, RESEARCH-5 §6(5)).
      ['core/archive-service.ts', /resolvePreferencesPath/],
      ['core/metadata/writer.ts', /resolveMetadataJournalPath/],
      ['core/db/paths.ts', /resolveMetadataJournalPath/],
      ['core/metadata/journal.ts', /resolveMetadataJournalPath/],
      // App log + preferences path resolution in paths.ts.
      ['core/db/paths.ts', /resolveAppLogPath|resolvePreferencesPath/],
      // The headless CLI import reads the same preferences file (P-15) through readPersistedAppSettings.
      // Only that bare default is allowed; tests/import/agent-surface.test.ts covers the behaviour.
      [
        'core/import-session/commands.ts',
        /^\s*createDefaultPlatformAdapter\(\)\.getConfigBaseDir\(\);$/,
      ],
    ];
    const offenders: string[] = [];
    const platformDir = path.join(srcRoot, 'core', 'platform');
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          // The platform adapters ARE the config-dir definition (and hold getDataBaseDir); auditing them
          // would audit the rule's own implementation. Everything else is in scope.
          if (full !== platformDir) walk(full);
          continue;
        }
        if (entry.name.endsWith('.ts')) {
          const rel = path.relative(srcRoot, full).split(path.sep).join('/');
          const text = fs.readFileSync(full, 'utf8');
          const lines = text.split('\n');
          lines.forEach((line, i) => {
            if (!line.includes('getConfigBaseDir()')) return;
            if (line.trim().startsWith('*') || line.trim().startsWith('//')) return;
            const ok = allowed.some(
              ([file, re]) => rel === file && re.test(line),
            );
            if (!ok) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
          });
        }
      }
    };
    walk(srcRoot);
    expect(offenders).toEqual([]);
  });

  it('mints the vault id once into the vault and keys the index by it, not by the path', () => {
    const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'teka-storage-'));
    try {
      const adapter = createDefaultPlatformAdapter({
        cacheBaseDirOverride: path.join(tmp, 'cache'),
        configBaseDirOverride: path.join(tmp, 'data'),
      });
      const vaultRoot = path.join(tmp, 'vault');
      // Only `.teka` is ever created: a vault folder that is not there was moved away (S6-25).
      expect(() => readOrCreateVaultId(vaultRoot)).toThrow(/vault folder is not there/);
      expect(fs.existsSync(vaultRoot)).toBe(false);
      fs.mkdirSync(vaultRoot);

      const first = readOrCreateVaultId(vaultRoot);
      expect(first).toMatch(/^[0-9a-f-]{36}$/);
      expect(readVaultId(vaultRoot)).toBe(first);
      expect(fs.existsSync(vaultStatePath(vaultRoot))).toBe(true);
      // Re-minting returns the same id — identity, not a per-session coin.
      expect(readOrCreateVaultId(vaultRoot)).toBe(first);

      const paths = resolveArchiveCachePaths(adapter.getCacheBaseDir(), vaultRoot, {
        dataBaseDir: adapter.getDataBaseDir(),
        vaultId: first,
      });
      expect(paths.dbPath).toBe(path.join(adapter.getDataBaseDir(), 'archives', first, 'index.sqlite'));
      expect(paths.thumbsDir.startsWith(adapter.getCacheBaseDir())).toBe(true);
      // The path hash is never the key when an identity exists.
      expect(paths.archiveHash).toBe(first);
      expect(paths.archiveHash).not.toBe(path.basename(vaultRoot));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('a moved vault keeps its index and ops.sqlite dir; neither lives inside the vault', () => {
    const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'teka-storage-'));
    try {
      const vaultRoot = path.join(tmp, 'vault');
      fs.mkdirSync(vaultRoot);
      const vaultId = readOrCreateVaultId(vaultRoot);
      const movedRoot = path.join(tmp, 'renamed-vault');
      fs.renameSync(vaultRoot, movedRoot);
      // The identity travelled with the vault — the re-keying follows it, so the index & ops dirs do not change.
      const before = resolveArchiveCachePaths('/c', movedRoot, { dataBaseDir: '/d', vaultId });
      const after = resolveArchiveCachePaths(
        '/c',
        movedRoot,
        { dataBaseDir: '/d', vaultId: readVaultId(movedRoot) },
      );
      expect(after.dbPath).toBe(before.dbPath);
      expect(after.opsDbPath).toBe(before.opsDbPath);
      // And neither db path is inside the vault itself.
      expect(before.dbPath.startsWith(movedRoot)).toBe(false);
      expect(before.opsDbPath.startsWith(movedRoot)).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('keeps the v2 journal, session records and checkpoints in local ops.sqlite; nothing in .teka/journal', async () => {
    const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'teka-storage-'));
    try {
      const adapter = createDefaultPlatformAdapter({
        cacheBaseDirOverride: path.join(tmp, 'cache'),
        configBaseDirOverride: path.join(tmp, 'data'),
      });
      const vaultRoot = path.join(tmp, 'vault');
      fs.mkdirSync(vaultRoot);
      const vaultId = readOrCreateVaultId(vaultRoot);
      const paths = resolveArchiveCachePaths(adapter.getCacheBaseDir(), vaultRoot, {
        dataBaseDir: adapter.getDataBaseDir(),
        vaultId,
      });
      expect(paths.opsDbPath).toBe(
        path.join(adapter.getDataBaseDir(), 'archives', vaultId, 'ops.sqlite'),
      );
      expect(paths.opsDbPath.startsWith(vaultRoot)).toBe(false);

      const ops = new OpsDb(paths.opsDbPath);
      try {
        expect(ops.db.pragma('user_version', { simple: true })).toBe(OPS_SCHEMA_VERSION);
        const tables = (
          ops.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
            name: string;
          }>
        ).map((row) => row.name);
        expect(tables).toEqual(
          expect.arrayContaining([
            'batch_tx',
            'tx_ops',
            'journal_entries',
            'journal_checkpoints',
            'ops_meta',
          ]),
        );

        const journal = new MetadataJournal(ops);
        await journal.appendSessionRecord({
          schemaVersion: 2,
          recordType: 'session',
          activationId: 'activation-old',
          historySessionId: 'hist-old',
          previousSessionId: null,
          timestamp: '2026-12-03T10:00:00.000Z',
        });
        await journal.appendSessionRecord({
          schemaVersion: 2,
          recordType: 'session',
          activationId: 'activation-new',
          historySessionId: 'hist-new',
          previousSessionId: 'hist-old',
          timestamp: '2026-12-03T10:01:00.000Z',
        });

        // D-148: the durable session record and v2 journal live in local ops.sqlite, never in the vault.
        expect(fs.existsSync(path.join(vaultRoot, '.teka', 'journal'))).toBe(false);
        const read = await journal.readHistoryRecords();
        expect(read.v2Records.filter((record) => record.recordType === 'session')).toHaveLength(2);

        // Session compaction writes a row in journal_checkpoints inside ops.sqlite, not a file.
        const compaction = await journal.compactSupersededSession('hist-old', {
          activeSessionId: 'hist-new',
        });
        expect(compaction.checkpointPath).toBeNull();
        expect(compaction.checkpointSeq).toBe(1);
        expect(journal.readCheckpoints()).toHaveLength(1);
        expect(fs.existsSync(path.join(vaultRoot, '.teka', 'journal'))).toBe(false);

        // `tx_ops.journal_json` stays transient recovery scratch in the same local ops.sqlite.
        const columns = (
          ops.db.prepare('PRAGMA table_info(tx_ops)').all() as Array<{ name: string }>
        ).map((column) => column.name);
        expect(columns).toContain('journal_json');
      } finally {
        ops.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
