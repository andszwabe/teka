import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { OpsDb } from '../../src/core/db/ops-db';
import { resolveArchiveCachePaths } from '../../src/core/db/paths';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter, type PlatformAdapter } from '../../src/core/platform';
import { readOrCreateVaultId, readVaultId, vaultStatePath } from '../../src/core/vault/vault-id';
import type { VaultLinkStatus } from '../../src/shared/vault-link';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

/** The open vault's folder goes away, comes back, or is replaced while TEKA runs. */
describe('an open vault whose folder changes', () => {
  let engine: PersistentExifToolEngine;
  let root: string;
  let vault: string;
  let moved: string;
  let id: string;
  let platform: PlatformAdapter;
  let svc: ArchiveService;
  let statuses: VaultLinkStatus[];

  beforeAll(() => {
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
  });

  beforeEach(async () => {
    root = createTempDir('teka-vault-link-');
    // Beside the app data there would be one more folder to look through.
    vault = path.join(root, 'disk', 'studio');
    moved = path.join(root, 'disk', 'atelier');
    fs.mkdirSync(path.join(vault, '2026'), { recursive: true });
    fs.writeFileSync(path.join(vault, '2026', 'a.jpg'), await makeJpegBuffer(64, 48));
    fs.writeFileSync(path.join(vault, '2026', 'b.jpg'), await makeJpegBuffer(80, 60));
    platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(root, 'app', 'cache'),
      configBaseDirOverride: path.join(root, 'app', 'config'),
    });
    svc = new ArchiveService(platform, engine);
    id = (await svc.addVault({ path: vault })).vault.id;
    statuses = [];
    svc.setVaultLinkListener((status) => statuses.push(status));
    expect(svc.listStacks()).toHaveLength(2);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await svc.closeArchive();
    cleanupTempDir(root);
  });

  const onDisk = (): string[] => fs.readdirSync(path.dirname(vault)).sort();

  it('keeps the last view, suggests the renamed folder and does not switch to it', async () => {
    fs.renameSync(vault, moved);
    expect(await svc.checkVaultLink()).toMatchObject({ state: 'unlinked', path: vault, found: [moved] });
    expect(statuses.at(-1)).toMatchObject({ state: 'unlinked', found: [moved] });
    expect(svc.listStacks()).toHaveLength(2);
    expect(svc.getVaultState().activeVaultId).toBe(id);
    expect(svc.getOpenVaultRoot()).toBe(vault.normalize('NFC'));
  });

  it('writes nothing while the folder is gone', async () => {
    const [stack] = svc.listStacks();
    fs.renameSync(vault, moved);
    await svc.checkVaultLink();

    expect(
      await svc.saveMetadataCommand({
        items: [{ shotKey: stack.shotKey, metadata: stack.metadata ?? ({} as never) }],
      }),
    ).toMatchObject({
      ok: false,
      code: 'VAULT_NOT_AVAILABLE',
      message: 'The vault folder was moved or renamed. Nothing was changed.',
    });
    expect(await svc.undoMetadataSave()).toMatchObject({ ok: false, code: 'VAULT_NOT_AVAILABLE' });
    expect(await svc.redoMetadataSave()).toMatchObject({ ok: false, code: 'VAULT_NOT_AVAILABLE' });
    await expect(svc.rescanArchive()).rejects.toThrow('The vault folder was moved or renamed.');
    await expect(svc.assertVaultWritable()).rejects.toMatchObject({ state: 'unlinked' });
    expect(() => svc.setShotCover(stack.shotKey, null)).toThrow(/moved or renamed/);
    await expect(svc.setStackOrder(stack.shotKey, 1)).rejects.toThrow(/moved or renamed/);
    expect(() => svc.saveIngestDefaults({ creditTemplate: 'Example Gallery' })).toThrow(/moved or renamed/);

    expect(svc.listStacks()).toHaveLength(2);
    expect(onDisk()).toEqual(['atelier']);
    await svc.closeArchive();
    expect(onDisk()).toEqual(['atelier']);
  });

  it('a rescan before anybody noticed does not empty the index either', async () => {
    fs.renameSync(vault, moved);
    await expect(svc.rescanArchive()).rejects.toThrow();
    expect(svc.listStacks()).toHaveLength(2);
    expect(svc.getVaultLinkStatus().state).toBe('unlinked');
    expect(onDisk()).toEqual(['atelier']);
  });

  function failReaddir(folder: string, code: string) {
    const readdir = fs.promises.readdir;
    return vi.spyOn(fs.promises, 'readdir').mockImplementation((async (
      target: string,
      options: never,
    ) => {
      if (target === folder) throw Object.assign(new Error(code), { code });
      return readdir(target, options);
    }) as unknown as typeof fs.promises.readdir);
  }

  const shown = (): string[] =>
    svc
      .listStacks()
      .flatMap((stack) => stack.files.map((file) => file.relativeNfcPath))
      .sort();

  it('a subfolder that fails for another reason than permission refuses the whole scan', async () => {
    fs.writeFileSync(path.join(vault, 'new.jpg'), await makeJpegBuffer(50, 40));
    const spy = failReaddir(path.join(vault, '2026'), 'EIO');
    await expect(svc.rescanArchive()).rejects.toThrow(/could not be read/);
    expect(shown()).toEqual(['2026/a.jpg', '2026/b.jpg']);
    expect(svc.getVaultLinkStatus()).toMatchObject({
      state: 'ok',
      scanProblem: expect.stringContaining('2026'),
    });

    spy.mockRestore();
    expect((await svc.checkVaultLink()).scanProblem).toBeNull();
    expect(shown()).toEqual(['2026/a.jpg', '2026/b.jpg', 'new.jpg']);
  });

  it('a root that may not be read refuses the whole scan', async () => {
    failReaddir(vault, 'EACCES');
    await expect(svc.rescanArchive()).rejects.toThrow(/could not be read/);
    expect(shown()).toEqual(['2026/a.jpg', '2026/b.jpg']);
  });

  it('a subfolder that may not be read keeps its rows while the rest is updated', async () => {
    fs.mkdirSync(path.join(vault, '2025'));
    fs.writeFileSync(path.join(vault, '2025', 'moved.jpg'), await makeJpegBuffer(90, 30));
    fs.writeFileSync(path.join(vault, '2025', 'gone.jpg'), await makeJpegBuffer(30, 90));
    await svc.rescanArchive();
    const before = svc.listStacks().flatMap((stack) => stack.files);
    const idOf = (files: typeof before, name: string) =>
      files.find((file) => file.relativeNfcPath === name)?.fileId;

    fs.writeFileSync(path.join(vault, 'new.jpg'), await makeJpegBuffer(50, 40));
    fs.renameSync(path.join(vault, '2025', 'moved.jpg'), path.join(vault, '2025', 'renamed.jpg'));
    fs.rmSync(path.join(vault, '2025', 'gone.jpg'));
    const spy = failReaddir(path.join(vault, '2026'), 'EACCES');
    await svc.rescanArchive();

    // `gone.jpg` stays: it might have been moved into the folder nobody can look into.
    expect(shown()).toEqual([
      '2025/gone.jpg',
      '2025/renamed.jpg',
      '2026/a.jpg',
      '2026/b.jpg',
      'new.jpg',
    ]);
    const after = svc.listStacks().flatMap((stack) => stack.files);
    expect(idOf(after, '2025/renamed.jpg')).toBe(idOf(before, '2025/moved.jpg'));
    const row = (files: typeof before) => files.find((f) => f.relativeNfcPath === '2026/a.jpg');
    expect(row(after)).toEqual(row(before));
    expect(svc.getVaultLinkStatus()).toMatchObject({
      state: 'ok',
      scanProblem: expect.stringContaining(path.join(vault, '2026')),
    });

    spy.mockRestore();
    const refreshed = vi.fn();
    svc.setExternalChangeListener(refreshed);
    expect((await svc.checkVaultLink()).scanProblem).toBeNull();
    expect(refreshed).toHaveBeenCalled();
    expect(shown()).toEqual(['2025/renamed.jpg', '2026/a.jpg', '2026/b.jpg', 'new.jpg']);
  });

  it('a folder renamed while it may not be read loses no rows', async () => {
    fs.renameSync(path.join(vault, '2026'), path.join(vault, '2027'));
    const spy = failReaddir(path.join(vault, '2027'), 'EACCES');
    await svc.rescanArchive();
    expect(shown()).toEqual(['2026/a.jpg', '2026/b.jpg']);
    spy.mockRestore();
    await svc.checkVaultLink();
    expect(shown()).toEqual(['2027/a.jpg', '2027/b.jpg']);
  });

  it('a master in a folder that may not be read stays the master of its shot', async () => {
    const work = path.join(vault, '2026', 'fog_40x30cm');
    const masters = path.join(work, 'fog_40x30cm_master');
    fs.mkdirSync(masters, { recursive: true });
    fs.writeFileSync(path.join(masters, 'fog_40x30cm_master.jpg'), await makeJpegBuffer(400, 300));
    fs.writeFileSync(path.join(work, 'fog_40x30cm_web.jpg'), await makeJpegBuffer(200, 150));
    await svc.rescanArchive();
    const roles = () =>
      Object.fromEntries(
        svc.listStacks().flatMap((s) => s.files.map((f) => [f.fileNameNfc, f.imageRole])),
      );
    const before = roles();
    expect(before).toMatchObject({
      'fog_40x30cm_master.jpg': 'master',
      'fog_40x30cm_web.jpg': 'web',
    });
    failReaddir(masters, 'EACCES');
    await svc.rescanArchive();
    expect(roles()).toEqual(before);
  });

  it('continues by itself when the same folder returns, with what changed meanwhile', async () => {
    fs.renameSync(vault, moved);
    await svc.checkVaultLink();
    fs.rmSync(path.join(moved, '2026', 'b.jpg'));
    fs.renameSync(moved, vault);
    expect((await svc.checkVaultLink()).state).toBe('ok');
    await vi.waitFor(() => expect(svc.listStacks()).toHaveLength(1), { timeout: 5000 });
    expect(statuses.at(-1)).toMatchObject({ state: 'ok' });
    await svc.assertVaultWritable();
  });

  it('restores the identity from memory when .teka was deleted', async () => {
    svc.saveIngestDefaults({ creditTemplate: 'Example Gallery' });
    fs.rmSync(path.dirname(vaultStatePath(vault)), { recursive: true });
    expect((await svc.checkVaultLink()).state).toBe('identity-missing');
    await expect(svc.assertVaultWritable()).rejects.toMatchObject({ state: 'identity-missing' });
    expect(fs.existsSync(path.join(vault, '.teka'))).toBe(false);

    expect((await svc.restoreVaultIdentity()).state).toBe('ok');
    expect(readVaultId(vault)).toBe(id);
    expect(svc.getIngestDefaults().creditTemplate).toBe('Example Gallery');
    await svc.closeArchive();
    const state = JSON.parse(fs.readFileSync(vaultStatePath(vault), 'utf8')) as object;
    expect(state).toMatchObject({ vaultId: id, defaults: { creditTemplate: 'Example Gallery' } });
  });

  it('does not restore the identity over another vault', async () => {
    fs.renameSync(vault, moved);
    fs.mkdirSync(vault);
    const stranger = readOrCreateVaultId(vault);
    expect((await svc.checkVaultLink()).state).toBe('unlinked');
    await expect(svc.restoreVaultIdentity()).rejects.toMatchObject({ state: 'unlinked' });
    await svc.closeArchive();
    expect(readVaultId(vault)).toBe(stranger);
    expect(fs.readdirSync(path.join(vault, '.teka'))).toEqual(['vault.json']);
  });

  it('asks which folder to use when a copy took the old place', async () => {
    fs.renameSync(vault, moved);
    fs.cpSync(moved, vault, { recursive: true });
    expect(await svc.checkVaultLink()).toMatchObject({ state: 'two-folders', found: [moved] });
    await expect(svc.assertVaultWritable()).rejects.toMatchObject({ state: 'two-folders' });
    expect((await svc.keepVaultFolder()).state).toBe('ok');
    await svc.assertVaultWritable();
  });

  it('relocates with an interrupted write, which is then resumed or rolled back', async () => {
    const paths = resolveArchiveCachePaths(platform.getCacheBaseDir(), vault, {
      dataBaseDir: platform.getDataBaseDir(),
      vaultId: id,
    });
    fs.writeFileSync(path.join(vault, 'a.txt'), 'note');
    const ops = new OpsDb(paths.opsDbPath);
    ops.db
      .prepare(
        `INSERT INTO batch_tx (tx_id, tx_type, state, payload_json, created_at, updated_at)
         VALUES ('tx-1', 'rename', 'COMMITTING', '{"opCount":1}', 1, 1)`,
      )
      .run();
    ops.db
      .prepare(
        `INSERT INTO tx_ops (op_id, tx_id, op_order, op_type, source_path, target_path, status)
         VALUES ('op-1', 'tx-1', 0, 'rename', 'a.txt', 'b.txt', 'PENDING')`,
      )
      .run();
    ops.close();

    // With the folder there, the interrupted write is finished first.
    await expect(svc.openArchive(vault)).rejects.toThrow(/last save in this vault was interrupted/);

    fs.renameSync(vault, moved);
    await svc.checkVaultLink();
    await expect(svc.recoverTransaction('tx-1', 'resume')).rejects.toThrow(/Find the folder again|moved or renamed/);

    const located = await svc.addVault({ path: moved, requireVault: true, copy: 'use-this' });
    expect(located.vault.id).toBe(id);
    expect(svc.getVaultLinkStatus().state).toBe('ok');
    expect(svc.listPendingRecoveryTransactions()).toHaveLength(1);
    await svc.recoverTransaction('tx-1', 'resume');
    expect(fs.readFileSync(path.join(moved, 'b.txt'), 'utf8')).toBe('note');
    expect(svc.listPendingRecoveryTransactions()).toEqual([]);
    expect(onDisk()).toEqual(['atelier']);
  });
});
