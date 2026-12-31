import { describe, expect, it } from 'vitest';
import {
  buildSlideId,
  deriveShotId,
  extractShotIdentityTokens,
  isValidLayoutId,
  isValidShotId,
  isValidSlideId,
  isValidVersionId,
  isValidWorkId,
  normalizePdqHex,
  recordShotRef,
  resolveShotId,
  resolveShotIds,
  slugifyVersionId,
} from '../../src/core/portfolio/ids';
import { dihedral, hexToPdq, pdqToHex } from '../../src/core/provenance/pdq';
import type { ShotIdentityFile, ShotIdentityRef } from '../../src/core/portfolio/types';

describe('portfolio IDs and rename-safe ShotId resolution', () => {
  describe('deriveShotId', () => {
    it('stays identical across simulated folder renames, file renames, XMP doc ID minting, and shuffling', () => {
      const before: ShotIdentityFile[] = [
        {
          imageRole: 'web',
          imageDataHash: 'jpeg-scan:aaaa1111',
          xmpDocId: null,
        },
        {
          imageRole: 'master',
          imageDataHash: 'raw-pixels:bbbb2222',
          xmpDocId: null,
        },
      ];

      // After renaming artwork folder/files and writing XMP metadata (which mints xmpDocId)
      const afterShuffled: ShotIdentityFile[] = [
        {
          imageRole: 'web',
          imageDataHash: 'jpeg-scan:aaaa1111',
          xmpDocId: 'xmp.did:web-new',
        },
        {
          imageRole: 'master',
          imageDataHash: 'raw-pixels:bbbb2222',
          xmpDocId: 'xmp.did:master-new',
        },
      ];

      const idBefore = deriveShotId(before);
      const idAfter = deriveShotId([...afterShuffled].reverse());

      expect(idBefore).toMatch(/^sh_[0-9a-f]{16}$/);
      expect(idAfter).toBe(idBefore);
    });

    it('ranks master > web > raw > other > sidecar and ignores sidecar tokens when media exists', () => {
      const sidecar: ShotIdentityFile = { imageRole: 'sidecar', xmpDocId: 'xmp.did:sidecar' };
      const raw: ShotIdentityFile = { imageRole: 'raw', headTailHash: 'headtail-1' };
      const web: ShotIdentityFile = { imageRole: 'web', imageDataHash: 'jpeg-scan:web-1' };
      const master: ShotIdentityFile = { imageRole: 'master', imageDataHash: 'raw-pixels:master-1' };

      expect(deriveShotId([sidecar, raw, web, master])).toBe(deriveShotId([master]));
      expect(deriveShotId([sidecar, raw, web])).toBe(deriveShotId([web]));
      expect(deriveShotId([sidecar, raw])).toBe(deriveShotId([raw]));
      expect(deriveShotId([sidecar])).toMatch(/^sh_[0-9a-f]{16}$/);
    });

    it('tie-breaks lexicographically by token when multiple files share a role', () => {
      const a: ShotIdentityFile = { imageRole: 'web', imageDataHash: 'jpeg-scan:111' };
      const b: ShotIdentityFile = { imageRole: 'web', imageDataHash: 'jpeg-scan:222' };
      expect(deriveShotId([a, b])).toBe(deriveShotId([b, a]));
      expect(deriveShotId([a, b])).toBe(deriveShotId([a]));
    });

    it('returns null when no file carries any durable identity token (never falls back to path)', () => {
      expect(deriveShotId([])).toBeNull();
      expect(
        deriveShotId([
          { imageRole: 'web', imageDataHash: null, headTailHash: null, xmpDocId: '   ' },
        ]),
      ).toBeNull();
    });
  });

  describe('resolveShotId and recordShotRef', () => {
    it('preserves ShotId across in-place pixel retouching via xmpDocId', () => {
      const originalFiles: ShotIdentityFile[] = [
        {
          imageRole: 'master',
          imageDataHash: 'raw-pixels:before-retouch',
          xmpDocId: 'xmp.did:stable-123',
        },
      ];
      const shotId = deriveShotId(originalFiles)!;
      const refs: Record<string, ShotIdentityRef> = {};
      recordShotRef(refs, shotId, originalFiles);

      expect(refs[shotId]).toEqual({
        documentIds: ['xmp.did:stable-123'],
        contentHashes: ['img:raw-pixels:before-retouch'],
      });

      const retouchedFiles: ShotIdentityFile[] = [
        {
          imageRole: 'master',
          imageDataHash: 'raw-pixels:after-retouch',
          xmpDocId: 'xmp.did:stable-123',
        },
      ];
      expect(resolveShotId(retouchedFiles, refs)).toBe(shotId);
    });

    it('preserves ShotId when a master TIFF is added beside an existing web JPEG sharing originalDocumentId', () => {
      const webOnly: ShotIdentityFile[] = [
        {
          imageRole: 'web',
          imageDataHash: 'jpeg-scan:web-orig',
          originalDocumentId: 'xmp.did:raw-lineage-1',
        },
      ];
      const shotId = deriveShotId(webOnly)!;
      const refs: Record<string, ShotIdentityRef> = {};
      recordShotRef(refs, shotId, webOnly);

      const withMaster: ShotIdentityFile[] = [
        {
          imageRole: 'master',
          imageDataHash: 'raw-pixels:master-new',
          originalDocumentId: 'xmp.did:raw-lineage-1',
        },
        ...webOnly,
      ];
      expect(resolveShotId(withMaster, refs)).toBe(shotId);

      // Even if the web JPEG is later replaced, originalDocumentId still anchors the master.
      const masterOnly: ShotIdentityFile[] = [
        {
          imageRole: 'master',
          imageDataHash: 'raw-pixels:master-new',
          originalDocumentId: 'xmp.did:raw-lineage-1',
        },
      ];
      expect(resolveShotId(masterOnly, refs)).toBe(shotId);
    });

    it('merges tokens deterministically without duplicates and stores no paths', () => {
      const refs: Record<string, ShotIdentityRef> = {};
      recordShotRef(refs, 'sh_0123456789abcdef', [
        { imageRole: 'web', imageDataHash: 'jpeg-scan:b', xmpDocId: 'doc:2' },
        { imageRole: 'master', imageDataHash: 'raw-pixels:a', xmpDocId: 'doc:1' },
      ]);
      recordShotRef(refs, 'sh_0123456789abcdef', [
        { imageRole: 'master', imageDataHash: 'raw-pixels:a', headTailHash: 'raw-sample:z' },
      ]);

      expect(refs.sh_0123456789abcdef).toEqual({
        documentIds: ['doc:1', 'doc:2'],
        contentHashes: ['img:jpeg-scan:b', 'img:raw-pixels:a', 'sample:raw-sample:z'],
      });
      expect(extractShotIdentityTokens([{ imageRole: 'raw', headTailHash: 'h1' }])).toEqual({
        documentIds: [],
        contentHashes: ['sample:h1'],
        originalDocumentIds: [],
        pdqHashes: [],
      });
    });

    it('preserves ShotId via pdqHashes when document/lineage IDs are absent and pixels are edited', () => {
      const basePdq = '0123456789abcdef'.repeat(4);
      const flipBits = (hex: string, count: number): string => {
        const bytes = new Uint8Array(hexToPdq(hex));
        for (let i = 0; i < count; i += 1) {
          bytes[i] ^= 0x01;
        }
        return pdqToHex(bytes);
      };

      const original: ShotIdentityFile[] = [
        {
          imageRole: 'web',
          imageDataHash: 'jpeg-scan:orig-no-id',
          xmpDocId: null,
          originalDocumentId: null,
          pdq: `${basePdq}:q85`,
        },
      ];
      const shotId = deriveShotId(original)!;
      const refs: Record<string, ShotIdentityRef> = {};
      recordShotRef(refs, shotId, original);
      expect(refs[shotId]).toEqual({
        contentHashes: ['img:jpeg-scan:orig-no-id'],
        pdqHashes: [basePdq],
      });

      // Same PDQ, changed imageDataHash, no document/lineage ID.
      const recompressed: ShotIdentityFile[] = [
        {
          imageRole: 'web',
          imageDataHash: 'jpeg-scan:edited-1',
          xmpDocId: null,
          originalDocumentId: null,
          pdq: basePdq,
        },
      ];
      expect(resolveShotId(recompressed, refs)).toBe(shotId);

      // Small Hamming distance (12 bits <= 31) and dihedral rotation still match.
      const rotated = pdqToHex(dihedral(hexToPdq(flipBits(basePdq, 12)))[1]);
      const editedRotated: ShotIdentityFile[] = [
        {
          imageRole: 'web',
          imageDataHash: 'jpeg-scan:edited-2',
          xmpDocId: null,
          originalDocumentId: null,
          pdq: rotated,
        },
      ];
      expect(resolveShotId(editedRotated, refs)).toBe(shotId);

      // Degenerate all-zero, all-one, and low-quality PDQs are ignored.
      expect(normalizePdqHex('0'.repeat(64))).toBeNull();
      expect(normalizePdqHex('f'.repeat(64))).toBeNull();
      expect(normalizePdqHex(`${basePdq}:q10`)).toBeNull();
      expect(normalizePdqHex(`${basePdq}:q30`)).toBe(basePdq);

      // Ambiguity guard: two candidates equally close to one unclaimed ref do not hijack either.
      const nearA: ShotIdentityFile[] = [
        { imageRole: 'web', imageDataHash: 'jpeg-scan:near-a', pdq: flipBits(basePdq, 4) },
      ];
      const nearB: ShotIdentityFile[] = [
        { imageRole: 'web', imageDataHash: 'jpeg-scan:near-b', pdq: flipBits(basePdq, 6) },
      ];
      const ambiguous = resolveShotIds(
        [
          { key: 'a', files: nearA },
          { key: 'b', files: nearB },
        ],
        { sh_pdqref000000000: { pdqHashes: [basePdq] } },
      );
      expect(ambiguous.get('a')).toBe(deriveShotId(nearA));
      expect(ambiguous.get('b')).toBe(deriveShotId(nearB));
      expect(ambiguous.get('a')).not.toBe(ambiguous.get('b'));
    });

    it('falls back to deriveShotId when no ref matches', () => {
      const refs: Record<string, ShotIdentityRef> = {
        sh_existing00000000: { documentIds: ['doc:other'] },
      };
      const file: ShotIdentityFile = { imageRole: 'web', imageDataHash: 'jpeg-scan:fresh' };
      expect(resolveShotId([file], refs)).toBe(deriveShotId([file]));
    });

    it('B4: resolveShotIds keeps both sibling exports sharing originalDocumentId when only A is recorded', () => {
      const exportA: ShotIdentityFile[] = [
        {
          imageRole: 'web',
          imageDataHash: 'jpeg-scan:export-a',
          xmpDocId: 'xmp.did:export-a',
          originalDocumentId: 'xmp.did:shared-raw',
        },
      ];
      const exportB: ShotIdentityFile[] = [
        {
          imageRole: 'web',
          imageDataHash: 'jpeg-scan:export-b',
          xmpDocId: 'xmp.did:export-b',
          originalDocumentId: 'xmp.did:shared-raw',
        },
      ];
      const idA = deriveShotId(exportA)!;
      const refs: Record<string, ShotIdentityRef> = {};
      recordShotRef(refs, idA, exportA);

      const resolved = resolveShotIds(
        [
          { key: 'b', files: exportB },
          { key: 'a', files: exportA },
        ],
        refs,
      );
      expect(resolved.get('a')).toBe(idA);
      expect(resolved.get('b')).toBe(deriveShotId(exportB));
      expect(resolved.get('a')).not.toBe(resolved.get('b'));

      // Ambiguous lineage (neither matches docId/contentHash; both share originalDocumentId) -> neither hijacked.
      const retouchedA: ShotIdentityFile[] = [
        { imageRole: 'web', imageDataHash: 'jpeg-scan:new-a', originalDocumentId: 'xmp.did:shared-raw' },
      ];
      const retouchedB: ShotIdentityFile[] = [
        { imageRole: 'web', imageDataHash: 'jpeg-scan:new-b', originalDocumentId: 'xmp.did:shared-raw' },
      ];
      const refsLineageOnly: Record<string, ShotIdentityRef> = {
        sh_unclaimed000000: { originalDocumentIds: ['xmp.did:shared-raw'] },
      };
      const ambiguous = resolveShotIds(
        [
          { key: 'a', files: retouchedA },
          { key: 'b', files: retouchedB },
        ],
        refsLineageOnly,
      );
      expect(ambiguous.get('a')).toBe(deriveShotId(retouchedA));
      expect(ambiguous.get('b')).toBe(deriveShotId(retouchedB));
      expect(ambiguous.get('a')).not.toBe(ambiguous.get('b'));
    });
  });

  describe('buildSlideId', () => {
    it('is deterministic, distinct across fields, and avoids boundary collisions', () => {
      const base = buildSlideId('work', 'INV-001', 'sh_aaa');
      expect(base).toMatch(/^sl_[0-9a-f]{16}$/);
      expect(buildSlideId('work', 'INV-001', 'sh_aaa')).toBe(base);
      expect(buildSlideId('work', 'INV-001', 'sh_aaa', 0)).toBe(base);
      expect(buildSlideId('work', 'INV-001', 'sh_aaa', 1)).not.toBe(base);
      expect(buildSlideId('project-opener', 'INV-001', 'sh_aaa')).not.toBe(base);
      expect(buildSlideId('work', 'INV-001', 'sh_bbb')).not.toBe(base);
      expect(buildSlideId('work', 'a', 'bc')).not.toBe(buildSlideId('work', 'ab', 'c'));
    });
  });

  describe('slugifyVersionId', () => {
    it('folds Polish diacritics and punctuation into filename-safe lowercase slugs', () => {
      expect(slugifyVersionId('Żółć 2026')).toBe('zolc-2026');
      expect(slugifyVersionId('Wystawa — Łódź')).toBe('wystawa-lodz');
      expect(slugifyVersionId('   ...   ')).toBe('portfolio');
    });

    it('appends numeric suffixes to avoid collisions', () => {
      const existing = new Set(['example-gallery', 'example-gallery-2']);
      expect(slugifyVersionId('Example Gallery', existing)).toBe('example-gallery-3');
    });

    it('truncates long names to 64 characters while preserving collision suffix', () => {
      const long = 'a'.repeat(80);
      const slug = slugifyVersionId(long);
      expect(slug.length).toBeLessThanOrEqual(64);
      expect(isValidVersionId(slug)).toBe(true);

      const collided = slugifyVersionId(long, new Set([slug]));
      expect(collided.length).toBeLessThanOrEqual(64);
      expect(collided.endsWith('-2')).toBe(true);
      expect(isValidVersionId(collided)).toBe(true);
    });
  });

  describe('ID validators', () => {
    it('validates WorkId and ShotId', () => {
      expect(isValidWorkId('INV-2026-001')).toBe(true);
      expect(isValidWorkId('')).toBe(false);
      expect(isValidWorkId(' INV-1')).toBe(false);
      expect(isValidWorkId('INV\n1')).toBe(false);
      expect(isValidWorkId('a'.repeat(257))).toBe(false);

      expect(isValidShotId('sh_0123456789abcdef')).toBe(true);
      expect(isValidShotId('')).toBe(false);
      expect(isValidShotId('bad\u0000id')).toBe(false);
    });

    it('validates SlideId', () => {
      expect(isValidSlideId('sl_0123456789abcdef')).toBe(true);
      expect(isValidSlideId('')).toBe(false);
      expect(isValidSlideId('has space')).toBe(false);
      expect(isValidSlideId('a/b')).toBe(false);
      expect(isValidSlideId('a\\b')).toBe(false);
      expect(isValidSlideId('bad\tid')).toBe(false);
    });

    it('validates VersionId and LayoutId slugs', () => {
      expect(isValidVersionId('full-portfolio')).toBe(true);
      expect(isValidVersionId('example_gallery-2026')).toBe(true);
      expect(isValidVersionId('../escape')).toBe(false);
      expect(isValidVersionId('Upper')).toBe(false);
      expect(isValidVersionId('-leading-dash')).toBe(false);
      expect(isValidVersionId('a b')).toBe(false);
      expect(isValidVersionId('')).toBe(false);

      expect(isValidLayoutId('opener')).toBe(true);
      expect(isValidLayoutId('custom-pair_2')).toBe(true);
      expect(isValidLayoutId('Bad/Layout')).toBe(false);
    });
  });
});
