import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import type { ExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { artistInfoPath, readArtistInfo, writeArtistInfo } from '../../src/core/profile/artist-info';
import { readVaultProfile, vaultProfilePath, writeVaultProfile } from '../../src/core/profile/vault-profile';
import { emptyArtistInfo, toPublicArtistInfo, type ArtistInfo } from '../../src/shared/artist-info';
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
});
