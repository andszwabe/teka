import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';

import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  fileSha256,
  hasExactIdentityMatch,
  imageDataHash,
  pixelStableHash,
} from '../../src/core/provenance/identity';
import { writeGeneratedJpeg } from '../fixtures/generated-images';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

describe('Provenance identity hashes', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-prov-identity-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('keeps imageDataHash identical across a metadata-only rewrite while fileSha256 changes', async () => {
    const copyPath = path.join(tmpRoot, 'picture.jpg');
    await writeGeneratedJpeg(copyPath, 1);

    const before = await pixelStableHash(copyPath);
    expect(before.fileSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(before.imageDataHash).toMatch(/^[0-9a-f]{64}$/);

    const platform = createDefaultPlatformAdapter({
      configBaseDirOverride: path.join(tmpRoot, 'config'),
      cacheBaseDirOverride: path.join(tmpRoot, 'cache'),
    });

    // R-18: the engine path — stage the write, then coordinated-replace into the vault.
    const stagingDir = path.join(tmpRoot, 'staging');
    fs.mkdirSync(stagingDir, { recursive: true });
    const staged = path.join(stagingDir, 'identity-edit.jpg');
    await engine.writeMetadataToStaging(
      copyPath,
      staged,
      [
        '-codedcharacterset=utf8',
        '-charset', 'utf8',
        '-charset', 'filename=utf8',
        '-charset', 'exif=utf8',
        '-XMP-dc:Title=Provenance Identity Test',
        '-XMP-dc:Description=Metadata-only edit must preserve pixel hash',
        '-o', staged,
      ],
    );
    await platform.coordinatedReplace(staged, copyPath);

    const after = await pixelStableHash(copyPath);
    expect(after.fileSha256).not.toBe(before.fileSha256);
    expect(after.imageDataHash).toBe(before.imageDataHash);

    const match = hasExactIdentityMatch(before, after);
    expect(match).toEqual({ matched: true, matchedBy: 'imageDataHash' });
  });

  it('computes streaming fileSha256 and returns null imageDataHash for non-image files', async () => {
    const jsonPath = path.join(tmpRoot, 'not-an-image.json');
    fs.writeFileSync(jsonPath, JSON.stringify([{ file: 'example', value: 1 }], null, 1));
    const sha = await fileSha256(jsonPath);
    expect(sha).toMatch(/^[0-9a-f]{64}$/);

    const pixelHash = await imageDataHash(jsonPath);
    expect(pixelHash).toBeNull();

    // Two different non-image files with null imageDataHash never falsely match on null === null
    expect(
      hasExactIdentityMatch(
        { fileSha256: 'a'.repeat(64), imageDataHash: null },
        { fileSha256: 'b'.repeat(64), imageDataHash: null },
      ),
    ).toEqual({ matched: false });
  });
});
