import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { hashImageData } from '../../src/core/identity';
import type { ExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { artistInfoPath, readArtistInfo, writeArtistInfo } from '../../src/core/profile/artist-info';
import {
  ARTIST_PORTRAIT_MAX_EDGE,
  resolveArtistPortraitPath,
} from '../../src/core/profile/artist-portrait';
import { readVaultProfile, vaultProfilePath, writeVaultProfile } from '../../src/core/profile/vault-profile';
import {
  ARTIST_PORTRAIT_RELATIVE_PATH,
  emptyArtistInfo,
  toPublicArtistInfo,
  type ArtistInfo,
} from '../../src/shared/artist-info';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const gallery = (id: string, name: string) => ({ id, name, website: '', instagram: '', email: '' });

function filled(): ArtistInfo {
  return {
    ...emptyArtistInfo(),
    name: 'Marcel Broodthaers',
    shortBio: { en: 'Poet and artist.', pl: 'Poeta i artysta.' },
    galleries: [gallery('g1', 'Example Gallery'), gallery('g2', 'Second Example')],
    primaryGalleryId: 'g2',
    links: [
      { id: 'l1', kind: 'website', label: '', value: 'https://example.com' },
      { id: 'l2', kind: 'instagram', label: '', value: '@example' },
    ],
    private: { birthDate: '1924-01-28', phone: '000 111 222' },
  };
}

describe('artist.json', () => {
  let root: string;
  let vault: string;
  let service: ArchiveService;

  beforeEach(async () => {
    root = createTempDir('teka-artist-info-');
    vault = path.join(root, 'vault');
    fs.mkdirSync(path.join(vault, '2025'), { recursive: true });
    fs.writeFileSync(path.join(vault, '2025', 'notes.txt'), 'synthetic\n');
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(root, 'cache'),
      configBaseDirOverride: path.join(root, 'config'),
    });
    service = new ArchiveService(platform, { close: async () => {} } as unknown as ExifToolEngine);
    await service.addVault({ path: vault });
    service.saveUserProfile({ displayName: 'Marcel Broodthaers', role: 'artist' });
  });

  afterEach(async () => {
    await service.close();
    cleanupTempDir(root);
  });

  const stored = () => JSON.parse(fs.readFileSync(artistInfoPath(vault), 'utf8'));
  const profileArtist = () => JSON.parse(fs.readFileSync(vaultProfilePath(vault), 'utf8')).artistProfile;

  it('reads an old vault from profile.json without writing anything', () => {
    service.saveArtistProfile({
      ...service.getArtistProfile(),
      representedGalleries: ['Example Gallery'],
    });
    expect(fs.existsSync(artistInfoPath(vault))).toBe(false);
    const doc = service.getArtistInfo();
    expect(doc.revision).toBe('');
    expect(doc.info.name).toBe('Marcel Broodthaers');
    expect(doc.info.galleries.map((g) => g.name)).toEqual(['Example Gallery']);
    expect(service.getArtistInfo().info.galleries[0].id).toBe(doc.info.galleries[0].id);
    expect(fs.existsSync(artistInfoPath(vault))).toBe(false);
  });

  it('treats a missing file as an empty profile', () => {
    expect(readArtistInfo(vault)).toBeNull();
  });

  it('round trips ids and order, and mirrors name and galleries for older versions', () => {
    const saved = service.saveArtistInfo(filled(), '');
    expect(saved.info).toEqual(filled());
    expect(stored().schemaVersion).toBe(1);
    expect(profileArtist().artistName).toBe('Marcel Broodthaers');
    // The chosen gallery stands first wherever only names are kept.
    expect(profileArtist().representedGalleries).toEqual(['Second Example', 'Example Gallery']);
    expect(service.getArtistProfile().representedGalleries).toEqual(['Second Example', 'Example Gallery']);
  });

  it('keeps fields a newer version wrote, at every level', () => {
    service.saveArtistInfo(filled(), '');
    const raw = stored();
    raw.schemaVersion = 7;
    raw.exhibitions = ['later'];
    raw.galleries[0].city = 'Brussels';
    raw.links[0].verified = true;
    raw.private.note = 'kept';
    raw.shortBio.fr = 'Poète.';
    fs.writeFileSync(artistInfoPath(vault), JSON.stringify(raw));

    const doc = service.getArtistInfo();
    service.saveArtistInfo({ ...doc.info, city: 'Brussels' }, doc.revision);

    const after = stored();
    expect(after.schemaVersion).toBe(7);
    expect(after.exhibitions).toEqual(['later']);
    expect(after.galleries[0]).toMatchObject({ id: 'g1', city: 'Brussels' });
    expect(after.links[0].verified).toBe(true);
    expect(after.private.note).toBe('kept');
    expect(after.shortBio.fr).toBe('Poète.');
  });

  it('is left alone when an older version saves profile.json', () => {
    service.saveArtistInfo(filled(), '');
    const before = fs.readFileSync(artistInfoPath(vault), 'utf8');
    const profile = readVaultProfile(vault, service.getArtistProfile())!;
    writeVaultProfile(vault, { ...profile, displayName: 'Older TEKA' }, profile.artistProfile);
    expect(fs.readFileSync(artistInfoPath(vault), 'utf8')).toBe(before);
  });

  it('follows name and gallery changes made through the artist defaults, keeping gallery details', () => {
    const info = filled();
    info.galleries[0].website = 'https://gallery.example.com';
    service.saveArtistInfo(info, '');
    service.saveArtistProfile({
      ...service.getArtistProfile(),
      artistName: 'M. Broodthaers',
      representedGalleries: ['example gallery'],
    });
    expect(stored().name).toBe('M. Broodthaers');
    expect(stored().galleries).toEqual([{ ...info.galleries[0] }]);
  });

  it('keeps name and galleries when a defaults save leaves them out', () => {
    service.saveArtistInfo(filled(), '');
    const defaults: Record<string, unknown> = { ...service.getArtistProfile(), defaultCity: 'Brussels' };
    delete defaults.artistName;
    delete defaults.representedGalleries;
    service.saveArtistProfile(defaults as never);
    expect(service.getArtistProfile().artistName).toBe('Marcel Broodthaers');
    expect(stored().galleries).toHaveLength(2);
    expect(profileArtist().artistName).toBe('Marcel Broodthaers');
  });

  it('refuses to save over a file that changed, or one it cannot read', () => {
    const first = service.saveArtistInfo(filled(), '');
    writeArtistInfo(vault, { ...first.info, city: 'Elsewhere' });
    expect(() => service.saveArtistInfo(first.info, first.revision)).toThrow(/changed outside/);
    expect(stored().city).toBe('Elsewhere');

    fs.writeFileSync(artistInfoPath(vault), '{"name": "half');
    expect(() => service.getArtistInfo()).toThrow(/could not read/);
    expect(() => service.saveArtistInfo(first.info)).toThrow(/could not read/);
    expect(fs.readFileSync(artistInfoPath(vault), 'utf8')).toBe('{"name": "half');
  });

  it('refuses an unnamed gallery and an empty link', () => {
    expect(() => service.saveArtistInfo({ ...filled(), galleries: [gallery('x', ' ')] }, '')).toThrow(/name/);
    expect(() =>
      service.saveArtistInfo({ ...filled(), links: [{ id: 'x', kind: 'email', label: '', value: '' }] }, ''),
    ).toThrow(/link/);
    expect(fs.existsSync(artistInfoPath(vault))).toBe(false);
  });

  it('keeps private fields and unknown link kinds out of the public projection', () => {
    const info = filled();
    info.links.push({ id: 'l3', kind: 'home-address', label: '', value: 'Private Street 1' });
    const published = JSON.stringify(toPublicArtistInfo(info));
    expect(published).not.toContain('1924-01-28');
    expect(published).not.toContain('000 111 222');
    expect(published).not.toContain('Private Street');
    expect(published).toContain('Example Gallery');
  });

  it('loads an old artist.json without a portrait field cleanly', () => {
    service.saveArtistInfo(filled(), '');
    const raw = stored();
    delete raw.portrait;
    fs.writeFileSync(artistInfoPath(vault), JSON.stringify(raw));

    const doc = service.getArtistInfo();
    expect(doc.info.portrait).toBeNull();
    expect(doc.portraitAvailable).toBe(false);
    expect(service.getFunctionalImageFile('artist', 'portrait.jpg')).toEqual({ status: 'missing' });
  });

  it('processes, stores, replaces, handles missing/invalid files, and removes a portrait without touching private fields', async () => {
    const saved = service.saveArtistInfo(filled(), '');
    const portraitPath = path.join(vault, ARTIST_PORTRAIT_RELATIVE_PATH);

    // 1. Save a >1200px PNG with EXIF metadata and alpha channel.
    const firstSource = path.join(root, 'portrait-1.png');
    fs.writeFileSync(
      firstSource,
      await sharp({
        create: { width: 1600, height: 1200, channels: 4, background: { r: 210, g: 50, b: 40, alpha: 0.8 } },
      })
        .withMetadata({ exif: { IFD0: { Artist: 'Marcel Broodthaers', Copyright: 'Example Gallery' } } })
        .png()
        .toBuffer(),
    );
    const setRes = await service.setArtistPortraitFromDisk(firstSource, saved.revision);
    expect(setRes.ok).toBe(true);
    if (!setRes.ok) return;

    expect(setRes.doc.info.portrait?.relativePath).toBe(ARTIST_PORTRAIT_RELATIVE_PATH);
    expect(setRes.doc.info.portrait?.relativePath).not.toContain('\\');
    expect(setRes.doc.portraitAvailable).toBe(true);
    expect(setRes.doc.info.private).toEqual({ birthDate: '1924-01-28', phone: '000 111 222' });
    expect(fs.existsSync(portraitPath)).toBe(true);

    const expectedHash = await hashImageData(portraitPath, 'raster');
    expect(setRes.doc.info.portrait?.imageDataHash).toBe(expectedHash);

    const meta = await sharp(portraitPath).metadata();
    expect(meta.format).toBe('jpeg');
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(ARTIST_PORTRAIT_MAX_EDGE);
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.iptc).toBeUndefined();
    expect(meta.icc).toBeUndefined();

    expect(service.getFunctionalImageFile('artist', 'portrait.jpg')).toEqual({
      status: 'ready',
      path: portraitPath,
      mimeType: 'image/jpeg',
    });
    expect(service.getFunctionalImageFile('artist', '../artist.json')).toEqual({
      status: 'forbidden',
    });

    // 2. Replace with a second image: hash and revision change, private fields stay intact.
    const secondSource = path.join(root, 'portrait-2.jpg');
    fs.writeFileSync(
      secondSource,
      await sharp({
        create: { width: 600, height: 800, channels: 3, background: { r: 20, g: 140, b: 210 } },
      })
        .jpeg({ quality: 95 })
        .toBuffer(),
    );
    const replaceRes = await service.setArtistPortraitFromDisk(secondSource, setRes.doc.revision);
    expect(replaceRes.ok).toBe(true);
    if (!replaceRes.ok) return;
    expect(replaceRes.doc.revision).not.toBe(setRes.doc.revision);
    expect(replaceRes.doc.info.portrait?.imageDataHash).not.toBe(expectedHash);
    expect(replaceRes.doc.info.private).toEqual({ birthDate: '1924-01-28', phone: '000 111 222' });
    const replacedMeta = await sharp(portraitPath).metadata();
    // Never enlarges smaller images.
    expect(replacedMeta.width).toBe(600);
    expect(replacedMeta.height).toBe(800);

    // 3. Missing and unreadable files fail plainly and leave existing portrait and artist.json byte-identical.
    const bytesBefore = fs.readFileSync(portraitPath);
    const jsonBefore = fs.readFileSync(artistInfoPath(vault), 'utf8');

    const missingRes = await service.setArtistPortraitFromDisk(
      path.join(root, 'does-not-exist.jpg'),
      replaceRes.doc.revision,
    );
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) {
      expect(missingRes.reason).toBe('SOURCE_NOT_FOUND');
      expect(missingRes.message).toMatch(/could not find/i);
    }

    const badFile = path.join(root, 'notes.txt');
    fs.writeFileSync(badFile, 'not an image');
    const badRes = await service.setArtistPortraitFromDisk(badFile, replaceRes.doc.revision);
    expect(badRes.ok).toBe(false);
    if (!badRes.ok) {
      expect(badRes.reason).toBe('UNREADABLE_IMAGE');
      expect(badRes.message).toMatch(/could not read/i);
    }

    expect(fs.readFileSync(portraitPath).equals(bytesBefore)).toBe(true);
    expect(fs.readFileSync(artistInfoPath(vault), 'utf8')).toBe(jsonBefore);

    // 4. Stale revision refuses without touching disk.
    const staleRes = await service.setArtistPortraitFromDisk(firstSource, 'stale-rev');
    expect(staleRes.ok).toBe(false);
    if (!staleRes.ok) expect(staleRes.reason).toBe('CHANGED_ELSEWHERE');
    expect(fs.readFileSync(portraitPath).equals(bytesBefore)).toBe(true);

    // 5. Missing portrait file deleted outside TEKA surfaces portraitAvailable: false without mutating artist.json.
    fs.rmSync(portraitPath);
    const whileMissing = service.getArtistInfo();
    expect(whileMissing.info.portrait?.relativePath).toBe(ARTIST_PORTRAIT_RELATIVE_PATH);
    expect(whileMissing.portraitAvailable).toBe(false);
    expect(service.getFunctionalImageFile('artist', 'portrait.jpg')).toEqual({ status: 'missing' });
    expect(fs.readFileSync(artistInfoPath(vault), 'utf8')).toBe(jsonBefore);

    // Restore file so remove cleans it up.
    fs.writeFileSync(portraitPath, bytesBefore);

    // 6. Remove clears portrait and deletes .teka/artist-portrait.jpg while preserving private fields.
    const removeRes = service.removeArtistPortrait(replaceRes.doc.revision);
    expect(removeRes.ok).toBe(true);
    if (!removeRes.ok) return;
    expect(removeRes.doc.info.portrait).toBeNull();
    expect(removeRes.doc.portraitAvailable).toBe(false);
    expect(removeRes.doc.info.private).toEqual({ birthDate: '1924-01-28', phone: '000 111 222' });
    expect(fs.existsSync(portraitPath)).toBe(false);
  });

  it('rejects unsafe portrait paths', () => {
    expect(resolveArtistPortraitPath(vault, '../escape.jpg')).toBeNull();
    expect(resolveArtistPortraitPath(vault, '/etc/passwd')).toBeNull();
    expect(resolveArtistPortraitPath(vault, '.teka\\artist-portrait.jpg')).toBeNull();
    expect(resolveArtistPortraitPath(vault, 'C:/portrait.jpg')).toBeNull();
    expect(resolveArtistPortraitPath(vault, '.teka/artist-portrait.jpg')).toBe(
      path.join(vault, '.teka', 'artist-portrait.jpg'),
    );
  });
});
