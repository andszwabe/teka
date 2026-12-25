import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveVaultHistoryStatePath } from '../../src/core/db/paths';
import { NavigationStore } from '../../src/core/history/navigation-store';
import type { NavigationLocation } from '../../src/shared/history';

function makeLocation(artworkInvNo: string | null = null): NavigationLocation {
  return {
    stage: 'browse',
    viewMode: 'artworks',
    selection: {
      folderPathNfc: null,
      artworkInvNo,
      eventId: null,
      venueKey: null,
      personKey: null,
      shotKeys: [],
      loupeShotKey: null,
    },
    filters: {
      search: '',
      year: null,
      assetRole: 'all',
      missingJpegOnly: false,
      cloudOnly: false,
      artwork: {},
      event: {},
      venue: {},
      person: {},
    },
  };
}

function validMirror(historySessionId: string): string {
  return `${JSON.stringify(
    {
      historySessionId,
      previousSessionId: null,
      timestamp: '2026-12-01T09:00:00.000Z',
    },
    null,
    2,
  )}\n`;
}

describe('NavigationStore — purely in-memory navigation (D-148)', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeVault(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-navigation-store-'));
    tmpDirs.push(root);
    const vault = path.join(root, 'vault');
    fs.mkdirSync(vault, { recursive: true });
    return vault;
  }

  function historyDir(vault: string): string {
    return path.dirname(resolveVaultHistoryStatePath(vault));
  }

  it('300 navigation commits cause zero filesystem writes and create no .teka/journal/', () => {
    const vault = makeVault();
    const store = new NavigationStore(vault);
    const mirrorPath = resolveVaultHistoryStatePath(vault);

    const writeFileSync = vi.spyOn(fs, 'writeFileSync');
    const openSync = vi.spyOn(fs, 'openSync');
    const renameSync = vi.spyOn(fs, 'renameSync');
    const mkdirSync = vi.spyOn(fs, 'mkdirSync');
    const fsyncSync = vi.spyOn(fs, 'fsyncSync');

    for (let index = 0; index < 300; index += 1) {
      store.commit(makeLocation(`AOS-${index}`));
    }

    expect(writeFileSync).not.toHaveBeenCalled();
    expect(openSync).not.toHaveBeenCalled();
    expect(renameSync).not.toHaveBeenCalled();
    expect(mkdirSync).not.toHaveBeenCalled();
    expect(fsyncSync).not.toHaveBeenCalled();
    expect(fs.existsSync(mirrorPath)).toBe(false);
    expect(fs.existsSync(historyDir(vault))).toBe(false);
    expect(store.status().present).toEqual(makeLocation('AOS-299'));
    expect(store.status().canBack).toBe(true);
  });

  it('ignores a pre-existing history-state.json mirror and never adopts its id', () => {
    const vault = makeVault();
    const mirrorPath = resolveVaultHistoryStatePath(vault);
    fs.mkdirSync(historyDir(vault), { recursive: true });
    fs.writeFileSync(mirrorPath, validMirror('hist-mirror'), 'utf8');

    const first = new NavigationStore(vault);
    first.commit(makeLocation('AOS-1'));
    first.commit(makeLocation('AOS-2'));
    expect(first.status().canBack).toBe(true);

    const second = new NavigationStore(vault, { historySessionId: 'hist-caller' });
    const status = second.status();
    expect(status.present).toBeNull();
    expect(status.canBack).toBe(false);
    expect(status.canForward).toBe(false);
    expect(second.getHistorySessionId()).toBe('hist-caller');
    expect(second.getCorruption()).toBeNull();

    const third = new NavigationStore(vault);
    expect(third.getHistorySessionId()).toBeNull();
    expect(third.status().present).toBeNull();
  });

  it('explicit reset clears stacks, activates a new id, and writes nothing to disk', () => {
    const vault = makeVault();
    const mirrorPath = resolveVaultHistoryStatePath(vault);
    const ids = ['hist-1', 'hist-2'];
    let nextId = 0;
    const store = new NavigationStore(vault, {
      mintHistorySessionId: () => ids[nextId++],
    });

    store.commit(makeLocation('AOS-1'));
    store.commit(makeLocation('AOS-2'));
    store.back();

    const renameSync = vi.spyOn(fs, 'renameSync');
    const firstReset = store.reset(makeLocation('AOS-3'));
    expect(firstReset).toEqual({ historySessionId: 'hist-1', mirrorWritten: false });
    expect(renameSync).not.toHaveBeenCalled();
    expect(fs.existsSync(mirrorPath)).toBe(false);
    expect(fs.existsSync(historyDir(vault))).toBe(false);

    const status = store.status();
    expect(status.present).toEqual(makeLocation('AOS-3'));
    expect(status.canBack).toBe(false);
    expect(status.canForward).toBe(false);
    expect(status.pendingCoalesced).toBe(false);

    store.commit(makeLocation('AOS-4'));
    const secondReset = store.reset(makeLocation('AOS-5'));
    expect(secondReset).toEqual({ historySessionId: 'hist-2', mirrorWritten: false });
    expect(fs.existsSync(historyDir(vault))).toBe(false);
    expect(store.recordSessionBoundary('hist-2', 'hist-1')).toBe(false);
    expect(fs.existsSync(historyDir(vault))).toBe(false);
  });

  it('ignores malformed or invalid legacy boundary mirror files without touching them', () => {
    const vault = makeVault();
    const mirrorPath = resolveVaultHistoryStatePath(vault);
    fs.mkdirSync(historyDir(vault), { recursive: true });
    const garbage = Buffer.from('{"historySessionId": ', 'utf8');
    fs.writeFileSync(mirrorPath, garbage);

    const store = new NavigationStore(vault);
    expect(store.getCorruption()).toBeNull();
    expect(fs.readFileSync(mirrorPath).equals(garbage)).toBe(true);
    expect(store.commit(makeLocation('AOS-1'))).toBe(true);
    expect(store.status().present).toEqual(makeLocation('AOS-1'));
  });

  it.each([
    'history-state 2.json',
    'history-state (1).json',
    'metadata-journal (1).jsonl',
    'metadata-journal 2.jsonl',
    'journal (1).jsonl',
    'journal 3.jsonl',
  ])('ignores legacy collision-named sibling %s without reporting corruption', (sibling) => {
    const vault = makeVault();
    fs.mkdirSync(historyDir(vault), { recursive: true });
    const siblingPath = path.join(historyDir(vault), sibling);
    const bytes = Buffer.from('{"from":"drive"}\n', 'utf8');
    fs.writeFileSync(siblingPath, bytes);

    const store = new NavigationStore(vault);
    expect(store.getCorruption()).toBeNull();
    expect(fs.readFileSync(siblingPath).equals(bytes)).toBe(true);
    expect(fs.existsSync(resolveVaultHistoryStatePath(vault))).toBe(false);

    expect(store.commit(makeLocation('AOS-1'))).toBe(true);
    expect(store.status().present).toEqual(makeLocation('AOS-1'));
  });
});
