import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { buildPeopleSummaries } from '../../src/core/db/queries';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { PlatformAdapter } from '../../src/core/platform/types';
import { filterCuratorCatalogueForOrigins } from '../../src/core/transfer/origins';
import { emptyPersonDetails, emptyVenueDetails } from '../../src/shared/entities';

/** Every file and folder with its bytes and modification time: any write at all changes it. */
function manifest(root: string): string[] {
  return fs
    .readdirSync(root, { recursive: true, encoding: 'utf8' })
    .sort()
    .map((rel) => {
      const full = path.join(root, rel);
      const stat = fs.statSync(full);
      const hash = stat.isDirectory()
        ? ''
        : crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      return `${rel} ${stat.mtimeMs} ${hash}`;
    });
}

describe('gallerist vault (F-027)', () => {
  let tmp: string;
  let artist: string;
  let ownArtist: string;
  let gallery: string;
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
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-gallerist-'));
    artist = path.join(tmp, 'artist');
    ownArtist = path.join(tmp, 'own-artist');
    gallery = path.join(tmp, 'gallery');
    const work = path.join(artist, '2025', 'study');
    fs.mkdirSync(work, { recursive: true });
    fs.mkdirSync(ownArtist);
    fs.mkdirSync(gallery);
    await sharp({ create: { width: 64, height: 48, channels: 3, background: '#808080' } })
      .jpeg()
      .toFile(path.join(work, 'study_40x30cm_web.jpg'));
    const theirs = newService('artist-machine');
    await theirs.openArchive(artist);
    await theirs.close();

    service = newService('gallery-machine');
    await service.addVault({ path: ownArtist });
    await service.addVault({ path: gallery });
    service.saveUserProfile({ displayName: 'Example Gallery', role: 'gallerist' });
  });

  afterEach(async () => {
    for (const s of services.splice(0)) await s.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function setUp() {
    const venue = emptyVenueDetails();
    venue.public.type = 'gallery';
    venue.public.name = 'Example Gallery';
    const person = emptyPersonDetails();
    person.public.name = 'Marcel Broodthaers';
    const { record: galleryRecord } = await service.createVenueRecord(venue);
    const { record: personRecord } = await service.createPersonRecord(person);
    await service.linkArtistVault({ path: artist, name: 'Example Archive' });
    return { galleryId: galleryRecord.id, personId: personRecord.id };
  }

  it('keeps the gallery link as ids only, beside and not inside the profile', async () => {
    const { galleryId, personId } = await setUp();
    const profilePath = path.join(gallery, '.teka', 'profile.json');
    const profile = fs.readFileSync(profilePath, 'utf8');
    const start = service.getGalleristInfo();
    expect(start.vaultChoices.map((c) => c.kind).sort()).toEqual(['linked', 'own']);

    const artistVaults = start.vaultChoices.map((c) => ({
      personId,
      vaultId: c.vaultId,
      path: '/nowhere',
    }));
    const saved = await service.saveGalleristInfo(
      { galleryId, position: 'Director', artistVaults },
      start.revision,
    );

    expect(saved.info.artistVaults).toHaveLength(2);
    const text = fs.readFileSync(path.join(gallery, '.teka', 'gallerist.json'), 'utf8');
    expect(text).not.toContain(tmp);
    expect(text).not.toContain('/nowhere');
    expect(fs.readFileSync(profilePath, 'utf8')).toBe(profile);
    await expect(
      service.saveGalleristInfo(saved.info, start.revision),
    ).rejects.toThrow(/changed somewhere else/);
  });

  it('refuses unknown vaults, and says an own vault needs no archive link', async () => {
    const { personId } = await setUp();
    const { info, revision } = service.getGalleristInfo();
    await expect(
      service.saveGalleristInfo(
        { ...info, artistVaults: [{ personId, vaultId: crypto.randomUUID() }] },
        revision,
      ),
    ).rejects.toThrow(/not in your list/);
    await expect(service.linkArtistVault({ path: ownArtist })).rejects.toThrow(/open Gallery/);
    expect(service.listLinkedArchives()).toHaveLength(1);
  });

  it('opens own vaults to change and linked ones to look at, and copies out cleanly', async () => {
    await setUp();
    const before = manifest(artist);
    const ids = service.getVaultState().vaults;
    const galleryVaultId = service.getVaultState().activeVaultId!;
    await service.switchVault(ids.find((v) => v.path === ownArtist)!.id);
    expect(service.isReadOnly()).toBe(false);
    await service.switchVault(galleryVaultId);

    const [{ archiveId }] = service.listLinkedArchives();
    await service.openLinkedArchive(archiveId);
    expect(service.isReadOnly()).toBe(true);
    const [stack] = service.listStacks();
    const plan = await service.planCopyToVault({ shotKeys: [stack.shotKey] }, gallery);
    expect((await service.executeCopyToVault(plan)).copiedFiles).toBe(1);
    await service.switchVault(galleryVaultId);
    expect(manifest(artist)).toEqual(before);

    await service.rescanArchive();
    expect(service.listStacks()).toHaveLength(1);
    const kept = filterCuratorCatalogueForOrigins(gallery, 'gallerist', {
      artworks: service.listArtworks(),
      stacks: service.listStacks(),
      events: service.listEvents(),
    });
    expect(kept.stacks).toEqual([]);
    expect(kept.artworks).toEqual([]);
    const me = service.listPeople().find((p) => p.isSelf)!;
    expect(me.roles).not.toContain('artist');
    expect(me.artworkCount).toBe(0);
  });

  it('ignores a self flag that came with a copied work', () => {
    const people = buildPeopleSummaries({
      artworkSummaries: [],
      eventSummaries: [],
      eventParticipants: [
        { event_id: 'ev_1', person_name: 'Marcel Broodthaers', is_self: 1 } as never,
      ],
      selfName: 'Example Gallery',
      keeperVault: true,
    });
    expect(people.find((p) => p.name === 'Marcel Broodthaers')!.isSelf).toBe(false);
  });
});
