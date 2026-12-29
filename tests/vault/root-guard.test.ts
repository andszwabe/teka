import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decideRoot,
  ensureDirInVault,
  guardVaultFolder,
  VaultLinkError,
  VaultRootGuard,
  type RootBaseline,
  type RootFacts,
  type RootGuardIo,
} from '../../src/core/vault/root-guard';
import { readOrCreateVaultId, restoreVaultId, vaultStatePath } from '../../src/core/vault/vault-id';
import { vaultLinkMessage } from '../../src/shared/vault-link';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const BASELINE: RootBaseline = { vaultId: ID, dev: 1, ino: 10, stateSize: 100, stateMtimeMs: 5 };

const folder = (patch: Partial<Extract<RootFacts, { kind: 'folder' }>> = {}): RootFacts => ({
  kind: 'folder',
  dev: 1,
  ino: 10,
  state: { size: 100, mtimeMs: 5 },
  ...patch,
});
const rewritten = { size: 101, mtimeMs: 6 };

describe('decideRoot', () => {
  it.each<[string, RootFacts, object]>([
    ['nothing changed', folder(), { state: 'ok', change: 'none' }],
    ['vault.json rewritten, same id', folder({ state: rewritten, vaultId: ID }), { state: 'ok', change: 'state-file' }],
    ['new inode, same id, no other folder', folder({ ino: 11, vaultId: ID, twins: [] }), { state: 'ok', change: 'folder' }],
    ['new inode, same id, another folder beside it', folder({ ino: 11, vaultId: ID, twins: ['/a'] }), { state: 'two-folders' }],
    ['.teka gone, same inode', folder({ state: null }), { state: 'identity-missing' }],
    ['no id in vault.json, same inode', folder({ state: rewritten, vaultId: null }), { state: 'identity-missing' }],
    ['.teka gone, new inode', folder({ ino: 11, state: null }), { state: 'unlinked' }],
    ['another id', folder({ state: rewritten, vaultId: OTHER_ID }), { state: 'unlinked' }],
    ['another id, new inode', folder({ ino: 11, vaultId: OTHER_ID }), { state: 'unlinked' }],
    ['the id was not read', folder({ state: rewritten }), { state: 'paused' }],
    ['the folder is gone', { kind: 'gone' }, { state: 'unlinked' }],
    ['no answer', { kind: 'no-answer' }, { state: 'paused' }],
  ])('%s', (_case, facts, expected) => {
    expect(decideRoot(BASELINE, facts)).toEqual(expected);
  });
});

describe('VaultRootGuard', () => {
  let parent: string;
  let vault: string;
  let id: string;

  beforeEach(() => {
    parent = createTempDir('teka-guard-');
    vault = path.join(parent, 'studio');
    fs.mkdirSync(vault);
    id = readOrCreateVaultId(vault);
  });

  afterEach(() => cleanupTempDir(parent));

  const open = (io: Partial<RootGuardIo> = {}, onChange = vi.fn()) => ({
    onChange,
    guard: new VaultRootGuard(vault, id, { io, onChange, timeoutMs: 60, retryDelayMs: 1 }),
  });
  const failing = (code: string) => async (): Promise<never> =>
    Promise.reject(Object.assign(new Error(code), { code }));
  const list = (dir: string): string[] => fs.readdirSync(dir).sort();

  it('says nothing while nothing changed', async () => {
    const { guard, onChange } = open();
    expect(await guard.check()).toEqual({ state: 'ok', found: [] });
    await guard.assertWritable();
    guard.assertWritableSync();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('finds the renamed folder beside the old path, and never creates the old one again', async () => {
    const { guard, onChange } = open();
    const moved = path.join(parent, 'atelier');
    fs.renameSync(vault, moved);
    expect(await guard.check()).toEqual({ state: 'unlinked', found: [moved] });
    expect(onChange).toHaveBeenCalledWith({ state: 'unlinked', found: [moved] }, false);
    await expect(guard.assertWritable()).rejects.toThrow('The vault folder was moved or renamed.');
    expect(() => guard.assertWritableSync()).toThrow(VaultLinkError);
    expect(list(parent)).toEqual(['atelier']);
  });

  it('goes on by itself when the same folder returns', async () => {
    const { guard } = open();
    fs.renameSync(vault, `${vault}-away`);
    expect((await guard.check()).state).toBe('unlinked');
    fs.renameSync(`${vault}-away`, vault);
    expect((await guard.check()).state).toBe('ok');
    await guard.assertWritable();
  });

  it('refuses another vault at the old path', async () => {
    const { guard } = open();
    fs.renameSync(vault, path.join(parent, 'atelier'));
    fs.mkdirSync(vault);
    readOrCreateVaultId(vault);
    expect((await guard.check()).state).toBe('unlinked');
  });

  it('asks when a copy took the old place, and accepts it when it is the only one', async () => {
    const { guard, onChange } = open();
    const moved = path.join(parent, 'atelier');
    fs.renameSync(vault, moved);
    fs.cpSync(moved, vault, { recursive: true });
    expect(await guard.check()).toEqual({ state: 'two-folders', found: [moved] });

    fs.renameSync(moved, path.join(parent, 'x'));
    fs.rmSync(path.join(parent, 'x'), { recursive: true });
    expect((await guard.check()).state).toBe('ok');
    expect(onChange).toHaveBeenLastCalledWith({ state: 'ok', found: [] }, true);
  });

  it('pauses without its .teka folder and takes the restored identity back', async () => {
    const { guard } = open();
    fs.rmSync(path.dirname(vaultStatePath(vault)), { recursive: true });
    expect((await guard.check()).state).toBe('identity-missing');
    restoreVaultId(vault, guard.vaultId);
    guard.acceptFolder();
    expect((await guard.check()).state).toBe('ok');
    expect(readOrCreateVaultId(vault)).toBe(id);
  });

  it('never overwrites the id of another vault when restoring', () => {
    fs.writeFileSync(vaultStatePath(vault), JSON.stringify({ vaultId: OTHER_ID }));
    expect(() => restoreVaultId(vault, id)).toThrow(/Another vault/);
    expect(readOrCreateVaultId(vault)).toBe(OTHER_ID);
  });

  it.each(['EACCES', 'EIO', 'ETIMEDOUT'])('takes %s for a pause, not for an answer', async (code) => {
    const { guard } = open({ stat: failing(code) });
    expect((await guard.check()).state).toBe('paused');
    await expect(guard.assertWritable()).rejects.toMatchObject({ state: 'paused' });
  });

  it('pauses when vault.json changed and cannot be read, and touches nothing', async () => {
    const { guard } = open({ readFile: failing('EIO') });
    fs.appendFileSync(vaultStatePath(vault), '\n');
    expect((await guard.check()).state).toBe('paused');
    expect(list(path.join(vault, '.teka'))).toEqual(['vault.json']);
  });

  it('pauses instead of downloading a vault.json that is only in the cloud', async () => {
    const readFile = vi.fn(async () => JSON.stringify({ vaultId: id }));
    const statEntry = vi.fn(async () => ({ isDataless: true }) as never);
    const guard = new VaultRootGuard(vault, id, { io: { readFile }, platform: { statEntry } });
    fs.appendFileSync(vaultStatePath(vault), '\n');
    expect((await guard.check()).state).toBe('paused');
    expect(readFile).not.toHaveBeenCalled();
  });

  it('counts a timeout as a pause, and a late answer as an answer', async () => {
    let answer = (): void => undefined;
    const stalled = new Promise<void>((resolve) => (answer = resolve));
    const { guard, onChange } = open({
      stat: async (target) => {
        await stalled;
        return fs.promises.stat(target);
      },
    });
    expect((await guard.check()).state).toBe('paused');
    answer();
    await vi.waitFor(() => expect(guard.link.state).toBe('ok'));
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('waits out a short silence before a write', async () => {
    let failures = 1;
    const { guard } = open({
      stat: async (target) => (failures-- > 0 ? failing('EIO')() : fs.promises.stat(target)),
    });
    await guard.assertWritable();
    expect(guard.link.state).toBe('ok');
  });

  it('guards a folder without an open vault only when it is a vault', () => {
    expect(guardVaultFolder(vault)?.vaultId).toBe(id);
    expect(guardVaultFolder(parent)).toBeNull();
  });

  it('creates folders inside the vault, never the vault', () => {
    const dir = path.join(vault, 'imports', 'one');
    ensureDirInVault(vault, dir);
    expect(fs.statSync(dir).isDirectory()).toBe(true);
    expect(() => ensureDirInVault(vault, path.join(parent, 'elsewhere'))).toThrow(/outside the vault/);
    fs.rmSync(vault, { recursive: true });
    expect(() => ensureDirInVault(vault, dir)).toThrow(VaultLinkError);
    expect(list(parent)).toEqual([]);
  });
});

it('tells the user what happened in words, without codes', () => {
  for (const state of ['paused', 'identity-missing', 'two-folders', 'unlinked'] as const) {
    const message = vaultLinkMessage({ state, scanProblem: null })!;
    expect(message).toContain('Nothing was changed.');
    expect(message).not.toMatch(/E[A-Z]{3,}|D-\d|[A-Z]+_[A-Z]+/);
  }
  expect(vaultLinkMessage({ state: 'ok', scanProblem: null })).toBeNull();
});
