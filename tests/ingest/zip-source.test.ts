import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { resolveDeliveryRoot } from '../../src/core/import-session/probe';
import { validateZipEntryPath } from '../../src/core/ingest/zip';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

/**
 * A photographer's delivery arrives as a .zip: one root folder holding the same photographs at two
 * resolutions in sibling subfolders. The zip is a read-only source: it is extracted into cache staging
 * and never modified.
 */
describe('ZIP ingest source', () => {
  let tmpRoot = '';
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-zip-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  async function buildDelivery(): Promise<{ parent: string; rootName: string }> {
    const rootName = '2026_09_22 Repassage Kobro';
    const parent = path.join(tmpRoot, 'zip-src');
    const small = path.join(parent, rootName, 'JPEG 4000px sRGB');
    const full = path.join(parent, rootName, 'JPEG FULL sRGB');
    fs.mkdirSync(small, { recursive: true });
    fs.mkdirSync(full, { recursive: true });

    const stems = ['2026_09_22 Repassaga ABC1584', '2026_09_16 Repassage ABC _XYZ7028'];
    for (const stem of stems) {
      fs.writeFileSync(path.join(small, `${stem}.jpg`), await makeJpegBuffer(400, 300, { r: 90, g: 110, b: 130 }));
      fs.writeFileSync(path.join(full, `${stem}.jpg`), await makeJpegBuffer(800, 600, { r: 90, g: 110, b: 130 }));
    }

    // macOS junk that must be ignored, never ingested
    fs.mkdirSync(path.join(parent, rootName, '__MACOSX'), { recursive: true });
    fs.writeFileSync(path.join(parent, rootName, '__MACOSX', '._ABC1584.jpg'), 'junk');
    fs.writeFileSync(path.join(parent, rootName, '.DS_Store'), 'junk');

    return { parent, rootName };
  }

  it('extracts a zip delivery into cache staging, detects the single root, and scans 4 files into 2 stacks', async () => {
    const { parent, rootName } = await buildDelivery();
    const zipPath = path.join(tmpRoot, 'delivery.zip');
    execFileSync('zip', ['-qr', zipPath, rootName], { cwd: parent });

    const before = fs.statSync(zipPath);
    const cacheDir = path.join(tmpRoot, 'cache-zip');
    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);

    try {
      const summary = await svc.prepareIncomingSource(zipPath, 'zip');

      expect(summary.sourceKind).toBe('zip');
      expect(summary.detectedRootName).toBe(rootName);
      expect(summary.stackCount).toBe(2);
      expect(summary.fileCount).toBe(4);
      expect(summary.subfolderCount).toBeGreaterThanOrEqual(2);
      expect(summary.stagingDir).toBeTruthy();
      expect(summary.stagingDir!.startsWith(cacheDir)).toBe(true);
      expect(summary.resolvedRootPath.endsWith(rootName)).toBe(true);

      // junk never becomes a card
      expect(summary.cards.every((c) => !c.baseName.includes('DS_Store'))).toBe(true);
      expect(summary.cards.every((c) => !c.baseName.includes('__MACOSX'))).toBe(true);

      // each card carries both resolutions; the master is found by role, not by file order
      for (const card of summary.cards) {
        expect(card.files).toHaveLength(2);
        const master = card.files.find((file) => file.imageRole === 'master');
        expect(master?.pixelWidth).toBe(800);
      }

      // re-selecting the same zip reuses the extraction instead of extracting again
      const second = await svc.prepareIncomingSource(zipPath, 'zip');
      expect(second.stagingDir).toBe(summary.stagingDir);
      expect(second.stackCount).toBe(2);
    } finally {
      await svc.close();
    }

    // the zip itself is untouched
    const after = fs.statSync(zipPath);
    expect(after.size).toBe(before.size);
    expect(after.mtimeMs).toBe(before.mtimeMs);
  }, 60_000);

  it('rejects zip entries that would escape the staging directory', () => {
    const staging = path.join(tmpRoot, 'staging');
    for (const entry of ['../../etc/passwd', '/etc/passwd', 'C:\\Windows\\system32']) {
      expect(() => validateZipEntryPath(entry, staging)).toThrow(/not safe to open/);
    }
    expect(() => validateZipEntryPath('delivery/sub/photo.jpg', staging)).not.toThrow();
  });

  it('says in plain words why a zip file cannot be opened', async () => {
    const dir = path.join(tmpRoot, 'broken');
    fs.mkdirSync(dir, { recursive: true });
    const text = 'marker '.repeat(20);
    fs.writeFileSync(path.join(dir, 'photo.txt'), text);
    const zipPath = path.join(dir, 'good.zip');
    // Stored, not compressed, so the content can be changed under its checksum.
    execFileSync('zip', ['-q0', zipPath, 'photo.txt'], { cwd: dir });
    const good = fs.readFileSync(zipPath);

    const changed = Buffer.from(good);
    changed[changed.indexOf('marker')] ^= 0xff;
    const emptyZip = Buffer.alloc(22);
    emptyZip.set([0x50, 0x4b, 0x05, 0x06]);
    const lockedPath = path.join(dir, 'locked.zip');
    execFileSync('zip', ['-q', '-P', 'secret', lockedPath, 'photo.txt'], { cwd: dir });

    const cases: Array<[string, Buffer, RegExp]> = [
      ['changed.zip', changed, /^The zip file is damaged or incomplete\./],
      ['cut.zip', good.subarray(0, 60), /^The zip file is damaged or incomplete\./],
      ['empty.zip', emptyZip, /^The zip file is empty\./],
      ['locked.zip', fs.readFileSync(lockedPath), /^The zip file is locked with a password\./],
    ];
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache-broken'),
    });
    for (const [name, bytes, expected] of cases) {
      const broken = path.join(dir, name);
      fs.writeFileSync(broken, bytes);
      // The sentence reaches the artist through the refusal unchanged.
      const err = await resolveDeliveryRoot(broken, 'zip', platform).catch((caught: unknown) => caught);
      expect(err, name).toBeInstanceOf(Error);
      expect((err as Error).message, name).toMatch(expected);
      expect((err as Error).message, name).not.toMatch(/CRC|archive|unzip|ZIP|exit/);
    }
  });

  it('treats a .zip path as a zip source even when the kind argument is omitted', async () => {
    const { parent, rootName } = await buildDelivery();
    const zipPath = path.join(tmpRoot, 'delivery-auto.zip');
    execFileSync('zip', ['-qr', zipPath, rootName], { cwd: parent });

    const cacheDir = path.join(tmpRoot, 'cache-zip-auto');
    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);
    try {
      const summary = await svc.prepareIncomingSource(zipPath);
      expect(summary.sourceKind).toBe('zip');
      expect(summary.stackCount).toBe(2);
    } finally {
      await svc.close();
    }
  }, 60_000);
});
