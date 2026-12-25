import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import {
  buildSessionProvenance,
  loadImportSessionProvenance,
} from '../../src/core/import-session/provenance';
import {
  PROVENANCE_REGISTRY_ORG_ID,
  TEKA_NS,
  uuidv5,
  verifyMetadataSeal,
} from '../../src/core/metadata/dual-layer';
import {
  PersistentExifToolEngine,
  resolveExifToolPaths,
} from '../../src/core/metadata/exiftool-adapter';
import { extractRawKeywordSets } from '../../src/core/metadata/reader';
import { buildKeywordPatchArgs } from '../../src/core/metadata/write-plan';

import { LinuxPosixAdapter } from '../../src/core/platform/linux';
import { imageDataHash } from '../../src/core/provenance/identity';
import { generatedJpegBuffer, writeGeneratedJpeg } from '../fixtures/generated-images';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

/** The preview of the synthetic CR3: ExifTool finds none in it, and the import offers no override. */
const embedded = vi.hoisted(() => ({ preview: null as Buffer | null }));

vi.mock('../../src/core/provenance/anchor', async (importActual) => {
  const actual = await importActual<typeof import('../../src/core/provenance/anchor')>();
  return {
    ...actual,
    extractRawAnchor: (rawPath: string) =>
      actual.extractRawAnchor(rawPath, {
        extractTag: async (_rawPath, tag) => (tag === '-PreviewImage' ? embedded.preview : null),
      }),
  };
});

const SESSION_ID = 'provenance-session';
const SESSION_LABEL = 'import_example-gallery_provenance_2026-07-10';

const execFileAsync = promisify(execFile);

function makeIsoBox(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  header.write(type, 4, 4, 'ascii');
  return Buffer.concat([header, payload]);
}

function makeSyntheticCr3WithJpeg(jpeg: Buffer, width: number, height: number): Buffer {
  const ftyp = makeIsoBox('ftyp', Buffer.from('crx \x00\x00\x00\x01crx isom', 'latin1'));
  const prvwHeader = Buffer.alloc(16);
  prvwHeader.writeUInt32BE(0, 0);
  prvwHeader.writeUInt16BE(0, 4);
  prvwHeader.writeUInt16BE(width, 6);
  prvwHeader.writeUInt16BE(height, 8);
  prvwHeader.writeUInt16BE(0, 10);
  prvwHeader.writeUInt32BE(jpeg.length, 12);
  const prvw = makeIsoBox('PRVW', Buffer.concat([prvwHeader, jpeg]));
  const canonPrvwUuid = Buffer.from('eaf42b5e1c984b88b9fbb7dc406e4d16', 'hex');
  const uuidPrvw = makeIsoBox('uuid', Buffer.concat([canonPrvwUuid, prvw]));
  const mdat = makeIsoBox('mdat', Buffer.alloc(16));
  return Buffer.concat([ftyp, uuidPrvw, mdat]);
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toLowerCase();
}

describe('Archive provenance round-trip & MetadataSeal', () => {
  let tmpRoot: string;
  let configDir: string;
  let cacheDir: string;
  let vaultDir: string;
  let sessionDir: string;
  let editedDir: string;
  let platform: LinuxPosixAdapter;
  let exiftool: PersistentExifToolEngine;
  let archiveService: ArchiveService;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-arch-prov-');
    configDir = path.join(tmpRoot, 'config');
    cacheDir = path.join(tmpRoot, 'cache');
    vaultDir = path.join(tmpRoot, 'Vault');
    sessionDir = path.join(vaultDir, 'imports', SESSION_LABEL);
    editedDir = path.join(sessionDir, 'edited');
    fs.mkdirSync(path.join(sessionDir, 'raw'), { recursive: true });
    fs.mkdirSync(editedDir, { recursive: true });

    platform = new LinuxPosixAdapter({
      configBaseDirOverride: configDir,
      cacheBaseDirOverride: cacheDir,
    });
    exiftool = new PersistentExifToolEngine({ maxWorkers: 2 });
    archiveService = new ArchiveService(platform, exiftool);
  });

  afterAll(async () => {
    await archiveService.close();
    await exiftool.close();
    cleanupTempDir(tmpRoot);
  });

  it('writes complete provenance + verifiable MetadataSeal on linked exports, preserves pixel ImageDataHash, and omits DerivedFrom/RegistryID on unresolved exports', async () => {
    await archiveService.openArchive(vaultDir);

    // A CR3 whose embedded preview is >= 640px, from a picture with PDQ quality >= 50
    const picture = await generatedJpegBuffer(1);
    const anchorJpg = await sharp(picture).resize(800).jpeg({ quality: 92 }).toBuffer();
    const anchorMeta = await sharp(anchorJpg).metadata();
    const cr3Buf = makeSyntheticCr3WithJpeg(
      anchorJpg,
      anchorMeta.width ?? 800,
      anchorMeta.height ?? 600,
    );
    const rawPath = path.join(sessionDir, 'raw', 'RAW_SOURCE.CR3');
    fs.writeFileSync(rawPath, cr3Buf);
    const rawSha256 = sha256File(rawPath);

    // Linked export (a resized copy of the same picture, PDQ d <= 20 against the CR3 anchor)
    const linkedExportSrc = path.join(editedDir, 'work_linked.jpg');
    await sharp(picture).resize(500).jpeg({ quality: 88 }).toFile(linkedExportSrc);

    // Unresolved export (a completely different picture)
    const unresolvedExportSrc = path.join(editedDir, 'work_unresolved.jpg');
    await writeGeneratedJpeg(unresolvedExportSrc, 2);

    embedded.preview = anchorJpg;
    await buildSessionProvenance(platform, SESSION_ID, sessionDir);

    const linkedExport = path.join(editedDir, 'work_linked.jpg');
    const unresolvedExport = path.join(editedDir, 'work_unresolved.jpg');
    const matches = loadImportSessionProvenance(platform, SESSION_ID, SESSION_LABEL)!.byFsPath;
    expect(matches.get(linkedExport)?.link).toMatchObject({
      status: 'linked',
      method: 'pdq',
    });
    expect(matches.get(unresolvedExport)?.link?.status).toBe('unresolved');
    const linkedPixelHashBefore = await imageDataHash(linkedExport);
    const unresolvedPixelHashBefore = await imageDataHash(unresolvedExport);

    // Archive both exports via existing ArchiveService.planIngest + executeIngest
    const cards = await archiveService.scanIncomingFolder(editedDir);
    expect(cards).toHaveLength(2);

    const linkedCard = cards.find((c) => c.baseName === 'work_linked')!;
    const unresolvedCard = cards.find((c) => c.baseName === 'work_unresolved')!;

    const planHandle = await archiveService.planIngest({
      branch: 'studio',
      inputFolder: editedDir,
      targetArchiveRoot: vaultDir,
      sessionId: SESSION_ID,
      importSessionLabel: SESSION_LABEL,
      items: [
        {
          cardId: linkedCard.cardId,
          classification: 'artwork',
          shotVariant: 'crop',
          artwork: {
            invNo: 'TK-26-PROV1',
            title: 'Linked Painting',
            creator: 'Katarzyna Kobro',
            year: '2026',
            medium: 'Oil on canvas',
            heightCm: 80,
            widthCm: 100,
            depthCm: null,
            dimensionsRaw: '80 × 100 cm',
            copyright: null,
          },
        },
        {
          cardId: unresolvedCard.cardId,
          classification: 'artwork',
          shotVariant: 'wall',
          artwork: {
            invNo: 'TK-26-PROV2',
            title: 'Unresolved Painting',
            creator: 'Katarzyna Kobro',
            year: '2026',
            medium: 'Oil on canvas',
            heightCm: 60,
            widthCm: 60,
            depthCm: null,
            dimensionsRaw: '60 × 60 cm',
            copyright: null,
          },
        },
      ],
    });
    const plan = archiveService.getPendingIngestPlan(planHandle.planId);
    if (!plan) throw new Error('pending ingest plan evicted');

    const execRes = await archiveService.executeIngest(planHandle.planId);
    expect(execRes.filesWritten).toBe(2);

    const linkedOp = plan.operations.find((op) => op.sourcePath === linkedExport)!;
    const unresolvedOp = plan.operations.find((op) => op.sourcePath === unresolvedExport)!;
    expect(fs.existsSync(linkedOp.targetPath)).toBe(true);
    expect(fs.existsSync(unresolvedOp.targetPath)).toBe(true);

    // 1. Verify linked export tags, seal, history, and pixel immutability
    const expectedUuidV5 = uuidv5(TEKA_NS, rawSha256);
    const linkedTags = await exiftool.readRawTags(linkedOp.targetPath);

    expect(linkedTags['XMP-xmpMM:DocumentID']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(linkedTags['XMP-xmpMM:OriginalDocumentID']).toBe(expectedUuidV5);
    const derivedDocFromStruct = (
      linkedTags['XMP-xmpMM:DerivedFrom'] as Record<string, unknown> | undefined
    )?.DocumentID;
    expect(derivedDocFromStruct ?? linkedTags['XMP-xmpMM:DerivedFromDocumentID']).toBe(
      expectedUuidV5,
    );
    expect(linkedTags['XMP-dc:Source']).toBe(`sha256:${rawSha256} (RAW_SOURCE.CR3)`);
    expect(linkedTags['XMP-teka:ImportSession']).toBe(SESSION_LABEL);
    expect(String(linkedTags['XMP-teka:SchemaVersion'])).toBe('1');
    expect(linkedTags['XMP-teka:LinkStatus']).toBe('linked');
    expect(linkedTags['XMP-teka:MatchMethod']).toBe('pdq');
    expect(linkedTags['XMP-teka:MatchConfidence']).toBe('high');
    expect(typeof linkedTags['XMP-teka:MatchEvidence']).toBe('string');
    expect(linkedTags['XMP-teka:AssetPDQ']).toMatch(/^[0-9a-f]{64}:q\d{2,3}$/);
    expect(linkedTags['XMP-teka:MasterImageDataSHA256']).toBe(linkedPixelHashBefore);

    const history = linkedTags['XMP-xmpMM:History'];
    const historyArr = Array.isArray(history) ? history : history ? [history] : [];
    expect(historyArr).toHaveLength(1);
    expect((historyArr[0] as Record<string, unknown>).Action).toBe('derived');

    const reg = linkedTags['XMP-iptcExt:RegistryID'];
    const regArr = Array.isArray(reg) ? reg : reg ? [reg] : [];
    expect(regArr).toHaveLength(1);
    expect(regArr[0]).toMatchObject({
      RegOrgId: PROVENANCE_REGISTRY_ORG_ID,
      RegItemId: rawSha256,
      RegEntryRole: 'source',
    });

    // Also verify flat ExifTool readback (without -struct) surfaces flat Registry* and DerivedFromDocumentID
    const { perlPath, exiftoolPath, configPath } = resolveExifToolPaths();
    const flatRes = await execFileAsync(
      perlPath,
      [exiftoolPath, '-config', configPath, '-j', '-G1', linkedOp.targetPath],
      { encoding: 'utf8' },
    );
    const flatTags = (JSON.parse(flatRes.stdout) as Array<Record<string, unknown>>)[0];
    expect(flatTags['XMP-xmpMM:DerivedFromDocumentID']).toBe(expectedUuidV5);
    expect(flatTags['XMP-iptcExt:RegistryOrganisationID']).toBe(PROVENANCE_REGISTRY_ORG_ID);
    expect(flatTags['XMP-iptcExt:RegistryItemID']).toBe(rawSha256);
    expect(flatTags['XMP-iptcExt:RegistryEntryRole']).toBe('source');
    expect(verifyMetadataSeal(flatTags).valid).toBe(true);

    const sealCheck = verifyMetadataSeal(linkedTags);
    expect(sealCheck.valid).toBe(true);
    expect(await imageDataHash(linkedOp.targetPath)).toBe(linkedPixelHashBefore);

    // 2. Descriptive keyword edits must NOT break MetadataSeal (engine path: stage, verify, replace)
    const keywordRaw = await exiftool.readRawTags(linkedOp.targetPath);
    const existingSets = extractRawKeywordSets(keywordRaw);
    const patchArgs = buildKeywordPatchArgs({ add: ['exhibition-highlight'] }, existingSets);
    expect(patchArgs.length).toBeGreaterThan(0);
    const stagingDir = path.join(tmpRoot, 'kw-staging');
    fs.mkdirSync(stagingDir, { recursive: true });
    const staged = path.join(stagingDir, `patched${path.extname(linkedOp.targetPath)}`);
    await exiftool.writeMetadataToStaging(linkedOp.targetPath, staged, patchArgs);
    await platform.coordinatedReplace(staged, linkedOp.targetPath);
    const afterKeywordTags = await exiftool.readRawTags(linkedOp.targetPath);
    expect(verifyMetadataSeal(afterKeywordTags).valid).toBe(true);

    // Tampering with LinkStatus breaks the seal
    const tamperedTags = { ...afterKeywordTags, 'XMP-teka:LinkStatus': 'manual' };
    expect(verifyMetadataSeal(tamperedTags).valid).toBe(false);

    // 3. Unresolved export archives cleanly with NO DerivedFromDocumentID and NO RegistryID
    const unresolvedTags = await exiftool.readRawTags(unresolvedOp.targetPath);
    expect(unresolvedTags['XMP-teka:LinkStatus']).toBe('unresolved');
    expect(unresolvedTags['XMP-teka:ImportSession']).toBe(SESSION_LABEL);
    expect(unresolvedTags['XMP-xmpMM:DerivedFrom']).toBeUndefined();
    expect(unresolvedTags['XMP-xmpMM:DerivedFromDocumentID']).toBeUndefined();
    expect(unresolvedTags['XMP-xmpMM:OriginalDocumentID']).toBeUndefined();
    expect(unresolvedTags['XMP-iptcExt:RegistryID']).toBeUndefined();
    expect(unresolvedTags['XMP-dc:Source']).toBeUndefined();
    expect(verifyMetadataSeal(unresolvedTags).valid).toBe(true);
    expect(await imageDataHash(unresolvedOp.targetPath)).toBe(unresolvedPixelHashBefore);
  });
});
