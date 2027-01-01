import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArchiveService, WRITING_METHODS } from '../../src/core/archive-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { PlatformAdapter } from '../../src/core/platform/types';
import { READ_ONLY_MESSAGE } from '../../src/shared/linked-archive';

/** Every folder and file with its bytes and modification time: any write at all changes it. */
function manifest(root: string): string[] {
  const lines: string[] = [];
  const walk = (dir: string): void => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const stat = fs.statSync(full);
      const rel = path.relative(root, full);
      if (stat.isDirectory()) {
        lines.push(`${rel}/ ${stat.mtimeMs}`);
        walk(full);
      } else {
        const hash = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
        lines.push(`${rel} ${stat.mtimeMs} ${hash}`);
      }
    }
  };
  walk(root);
  return lines;
}

describe('linked artist archives (F-018)', () => {
  let tmp: string;
  let artist: string;
  let curator: string;
  let service: ArchiveService;
  const services: ArchiveService[] = [];

  function newService(machine: string): ArchiveService {
    const base = createDefaultPlatformAdapter();
    const platform: PlatformAdapter = Object.assign(Object.create(base), {
      getCacheBaseDir: () => path.join(tmp, machine, 'cache'),
      getDataBaseDir: () => path.join(tmp, machine, 'data'),
      getConfigBaseDir: () => path.join(tmp, machine, 'config'),
    });
    const created = new ArchiveService(platform);
    services.push(created);
    return created;
  }

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-linked-'));
    artist = path.join(tmp, 'artist');
    curator = path.join(tmp, 'curator');
    const work = path.join(artist, '2025', 'study');
    fs.mkdirSync(work, { recursive: true });
    fs.mkdirSync(curator);
    await sharp({ create: { width: 64, height: 48, channels: 3, background: '#808080' } })
      .jpeg()
      .toFile(path.join(work, 'study_40x30cm_web.jpg'));

    // The artist's own machine, so the folder is a TEKA vault the curator has never opened.
    const theirs = newService('artist-machine');
    await theirs.openArchive(artist);
    await theirs.close();

    service = newService('curator-machine');
    await service.addVault({ path: curator });
  });

  afterEach(async () => {
    for (const s of services.splice(0)) await s.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function linkAndOpen(): Promise<string> {
    const state = await service.linkArtistVault({ path: artist, name: 'Example Archive' });
    const { archiveId } = state.archives![0];
    await service.openLinkedArchive(archiveId);
    return archiveId;
  }

  it('links, browses and switches back without changing a byte of the artist vault', async () => {
    const before = manifest(artist);
    const archiveId = await linkAndOpen();

    expect(service.isReadOnly()).toBe(true);
    expect(service.getVaultState().viewingArchiveId).toBe(archiveId);
    expect(service.getSummary()!.totalStacks).toBe(1);
    const [stack] = service.listStacks();
    service.listArtworks();
    service.listEvents();
    service.listPeople();
    service.listVenues();
    service.getArtistProfile();
    service.getArtistInfo();
    service.getArchiveFieldSuggestions();
    await service.getThumbnail(stack.files[0].fileId, 'grid');
    await service.rescanArchive();
    expect(service.getVaultIdentityStatus().needsFirstRunIdentity).toBe(false);

    const ownId = service.getVaultState().activeVaultId!;
    await service.switchVault(ownId);
    expect(service.isReadOnly()).toBe(false);
    expect(service.getVaultState().viewingArchiveId).toBeUndefined();
    expect(manifest(artist)).toEqual(before);
  });

  it('refuses every write while the archive is shown', async () => {
    const before = manifest(artist);
    await linkAndOpen();
    const [stack] = service.listStacks();

    for (const name of WRITING_METHODS) {
      const method = service[name] as (...args: unknown[]) => unknown;
      await expect(async () => method.call(service), name).rejects.toThrow(READ_ONLY_MESSAGE);
    }
    await expect(service.assertVaultWritable()).rejects.toThrow(READ_ONLY_MESSAGE);
    await expect(async () => service.setShotCover(stack.shotKey, null)).rejects.toThrow(
      READ_ONLY_MESSAGE,
    );
    await expect(service.linkArtistVault({ path: curator })).rejects.toThrow(READ_ONLY_MESSAGE);
    await expect(
      service.exportCsv(null, path.join(artist, '_exports', 'list.csv')),
    ).rejects.toThrow();
    expect(manifest(artist)).toEqual(before);
  });

  it('will not open or add a linked folder as a vault of one’s own', async () => {
    await service.linkArtistVault({ path: artist });
    const before = manifest(artist);

    await expect(service.openArchive(artist)).rejects.toThrow(/artist archive/);
    await expect(service.addVault({ path: artist })).rejects.toThrow(/artist archive/);
    expect(service.isReadOnly()).toBe(false);
    expect(service.getSummary()).not.toBeNull();
    expect(manifest(artist)).toEqual(before);
  });

  it('keeps the link when the index is deleted, and removes only the record on unlink', async () => {
    await service.linkArtistVault({ path: artist, name: 'Example Archive' });
    const before = manifest(artist);
    await service.close();
    fs.rmSync(path.join(tmp, 'curator-machine', 'data'), { recursive: true, force: true });

    const again = newService('curator-machine');
    await again.openArchive(curator);
    const [entry] = again.listLinkedArchives();
    expect(entry.name).toBe('Example Archive');
    await again.unlinkArchive(entry.archiveId);
    expect(again.listLinkedArchives()).toEqual([]);
    expect(manifest(artist)).toEqual(before);
  });

  it('copies works out of the archive into the own vault', async () => {
    await linkAndOpen();
    const before = manifest(artist);
    const [stack] = service.listStacks();

    const plan = await service.planCopyToVault({ shotKeys: [stack.shotKey] }, curator);
    const result = await service.executeCopyToVault(plan);

    expect(result.copiedFiles).toBe(1);
    expect(manifest(artist)).toEqual(before);
  });
});
