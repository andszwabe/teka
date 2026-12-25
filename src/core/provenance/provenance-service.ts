/**
 * Phase 2A ProvenanceService — orchestrates fingerprinting, cascade matching,
 * geometric verification, and SQLite persistence.
 *
 * Invariants:
 * - Idempotent: repeated `fingerprintAsset`, `findSource`, or `relink` calls never duplicate rows.
 * - Zero writes outside the SQLite database (no archive file mutations, no sidecars).
 * - Zero network calls; purely deterministic given the same inputs.
 */

import path from 'node:path';
import type Database from 'better-sqlite3';
import sharp, { type Sharp } from 'sharp';
import {
  getFingerprint,
  getLink,
  listFingerprints,
  listLinks,
  upsertFingerprint,
  upsertLink,
  type ProvenanceFingerprintRow,
  type ProvenanceLinkRow,
} from '../db/queries';
import type { PersistentExifToolOptions } from '../metadata/exiftool-adapter';
import { runWithRasterFallback } from '../imaging/decode';
import { RAW_EXTENSIONS } from '../scanner/classify';
import { extractRawAnchor, type ExtractAnchorOptions } from './anchor';
import { verifyGeometry, type RawImageInput } from './geometric';
import { pixelStableHash } from './identity';
import {
  matchAsset,
  type FingerprintSubject,
  type LinkStatus,
  type MatchMethod,
  type MatchResult,
  type Verification,
} from './matcher';
import { computePdq } from './pdq';

export interface ProvenanceServiceOptions {
  db: Database.Database;
  exiftoolOptions?: PersistentExifToolOptions;
  anchorOptions?: Omit<ExtractAnchorOptions, 'exiftoolOptions'>;
  verifyGeometryFn?: (anchor: RawImageInput, target: RawImageInput) => Promise<Verification>;
  now?: () => string;
}

export interface ProvenanceStats {
  totalFingerprints: number;
  totalLinks: number;
  byStatus: Record<LinkStatus, number>;
  byMethod: Record<MatchMethod, number>;
}

const GEOMETRY_MAX_LONG_EDGE = 1400;

function isProvenanceServiceOptions(
  input: Database.Database | ProvenanceServiceOptions,
): input is ProvenanceServiceOptions {
  return 'db' in input && !('prepare' in input);
}

function rowToSubject(row: ProvenanceFingerprintRow): FingerprintSubject {
  return {
    assetId: row.assetId,
    pdq: row.pdq,
    pdqQuality: row.pdqQuality,
    fileSha256: row.fileSha256,
    imageDataHash: row.imageDataHash,
    anchorSource: row.anchorSource,
  };
}

function linkRowToMatchResult(row: ProvenanceLinkRow): MatchResult {
  const result: MatchResult = {
    status: row.status,
    method: row.method,
    confidence: row.confidence,
    evidence: row.evidence,
  };
  if (row.sourceAssetId !== null) {
    result.sourceAssetId = row.sourceAssetId;
  }
  if (row.reason !== null) {
    result.reason = row.reason;
  }
  return result;
}

export class ProvenanceService {
  private readonly db: Database.Database;
  private readonly exiftoolOptions?: PersistentExifToolOptions;
  private readonly anchorOptions?: Omit<ExtractAnchorOptions, 'exiftoolOptions'>;
  private readonly verifyGeometryFn: (
    anchor: RawImageInput,
    target: RawImageInput,
  ) => Promise<Verification>;
  private readonly now: () => string;
  private readonly assetPathMemo = new Map<string, string>();

  constructor(dbOrOptions: Database.Database | ProvenanceServiceOptions) {
    if (isProvenanceServiceOptions(dbOrOptions)) {
      this.db = dbOrOptions.db;
      this.exiftoolOptions = dbOrOptions.exiftoolOptions;
      this.anchorOptions = dbOrOptions.anchorOptions;
      this.verifyGeometryFn = dbOrOptions.verifyGeometryFn ?? verifyGeometry;
      this.now = dbOrOptions.now ?? (() => new Date().toISOString());
    } else {
      this.db = dbOrOptions;
      this.verifyGeometryFn = verifyGeometry;
      this.now = () => new Date().toISOString();
    }
  }

  /**
   * Computes PDQ + identity hashes for `filePath` (using embedded anchor extraction for RAWs
   * or direct raster decode via `sharp`), persists into `provenance_fingerprint`, and returns the row.
   */
  async fingerprintAsset(
    assetId: string,
    filePath: string,
  ): Promise<ProvenanceFingerprintRow> {
    this.assetPathMemo.set(assetId, filePath);

    const ext = path.extname(filePath).toLowerCase();
    const isRaw = RAW_EXTENSIONS.has(ext);
    const identity = await pixelStableHash(filePath, this.exiftoolOptions);

    let pdq: Uint8Array = new Uint8Array(32);
    let pdqQuality = 0;
    let anchorSource: string;
    let anchorWidth: number | null = null;
    let anchorHeight: number | null = null;

    if (isRaw) {
      const anchor = await extractRawAnchor(filePath, {
        ...this.anchorOptions,
        exiftoolOptions: this.exiftoolOptions,
      });
      if (anchor.source !== 'unsupported') {
        try {
          const decoded = await sharp(anchor.buffer)
            .rotate()
            .removeAlpha()
            .toColorspace('srgb')
            .raw()
            .toBuffer({ resolveWithObject: true });
          const pdqRes = computePdq(decoded.data, decoded.info.width, decoded.info.height);
          anchorSource = anchor.source;
          anchorWidth = anchor.width;
          anchorHeight = anchor.height;
          pdq = pdqRes.bits;
          pdqQuality = pdqRes.quality;
        } catch {
          anchorSource = 'unsupported';
        }
      } else {
        anchorSource = anchor.source;
      }
    } else {
      anchorSource = 'preview';
      const decoded = await runWithRasterFallback(filePath, {}, (input) =>
        input
          .rotate()
          .removeAlpha()
          .toColorspace('srgb')
          .raw()
          .toBuffer({ resolveWithObject: true }),
      );
      anchorWidth = decoded.info.width;
      anchorHeight = decoded.info.height;
      const pdqRes = computePdq(decoded.data, decoded.info.width, decoded.info.height);
      pdq = pdqRes.bits;
      pdqQuality = pdqRes.quality;
    }

    const row: ProvenanceFingerprintRow = {
      assetId,
      pdq,
      pdqQuality,
      fileSha256: identity.fileSha256,
      imageDataHash: identity.imageDataHash,
      anchorSource,
      anchorWidth,
      anchorHeight,
      computedAt: this.now(),
    };

    upsertFingerprint(this.db, row);
    return row;
  }

  /**
   * Runs the provenance cascade for `assetId`, persisting and returning the `MatchResult`.
   * `candidateIds` restricts the sources it may link to (an import passes its RAW originals, so an
   * export never links to a sibling export); without it every stored fingerprint is a candidate.
   * A `'manual'` link is always kept; a `'linked'` one only while its source is still eligible.
   */
  async findSource(assetId: string, candidateIds?: ReadonlySet<string>): Promise<MatchResult> {
    const existing = getLink(this.db, assetId);
    if (
      existing &&
      (existing.status === 'manual' ||
        (existing.status === 'linked' &&
          (!candidateIds ||
            (existing.sourceAssetId !== null && candidateIds.has(existing.sourceAssetId)))))
    ) {
      return linkRowToMatchResult(existing);
    }
    return this.runAndPersistMatch(assetId, candidateIds);
  }

  /**
   * Re-runs the provenance cascade unconditionally (including for `'linked'` / `'manual'` assets)
   * and updates the persisted link row in place.
   */
  async relink(assetId: string): Promise<MatchResult> {
    return this.runAndPersistMatch(assetId);
  }

  /**
   * Returns aggregate fingerprint and link counts grouped by status and method.
   */
  async stats(): Promise<ProvenanceStats> {
    const fingerprints = listFingerprints(this.db);
    const links = listLinks(this.db);

    const byStatus: Record<LinkStatus, number> = {
      linked: 0,
      manual: 0,
      ambiguous: 0,
      unresolved: 0,
    };

    const byMethod: Record<MatchMethod, number> = {
      hash: 0,
      pdq: 0,
      geometric: 0,
      'capture-tuple': 0,
      manual: 0,
    };

    for (const link of links) {
      if (link.status in byStatus) {
        byStatus[link.status] += 1;
      }
      if (link.method in byMethod) {
        byMethod[link.method] += 1;
      }
    }

    return {
      totalFingerprints: fingerprints.length,
      totalLinks: links.length,
      byStatus,
      byMethod,
    };
  }

  private async runAndPersistMatch(
    assetId: string,
    candidateIds?: ReadonlySet<string>,
  ): Promise<MatchResult> {
    const targetRow = getFingerprint(this.db, assetId);
    if (!targetRow) {
      throw new Error(`No provenance fingerprint recorded for asset '${assetId}'.`);
    }

    const allRows = listFingerprints(this.db);
    const candidates = (
      candidateIds ? allRows.filter((row) => candidateIds.has(row.assetId)) : allRows
    ).map(rowToSubject);
    const decodedCache = new Map<string, RawImageInput | null>();

    const result = await matchAsset(rowToSubject(targetRow), candidates, {
      verifyGeometry: async (anchorAssetId, targetAssetId) => {
        const [anchorImg, targetImg] = await Promise.all([
          this.loadGrayscaleForGeometry(anchorAssetId, decodedCache),
          this.loadGrayscaleForGeometry(targetAssetId, decodedCache),
        ]);
        if (!anchorImg || !targetImg) {
          return { inliers: 0, ratio: 0, area: 0, method: 'unavailable' };
        }
        return this.verifyGeometryFn(anchorImg, targetImg);
      },
    });

    const linkRow: ProvenanceLinkRow = {
      assetId,
      sourceAssetId: result.sourceAssetId ?? null,
      status: result.status,
      method: result.method,
      confidence: result.confidence,
      evidence: result.evidence,
      reason: result.reason ?? null,
      updatedAt: this.now(),
    };
    upsertLink(this.db, linkRow);
    return result;
  }

  private resolveAssetPath(assetId: string): string | null {
    const memo = this.assetPathMemo.get(assetId);
    if (memo) return memo;

    try {
      const row = this.db
        .prepare('SELECT raw_fs_path FROM files WHERE file_id = ?')
        .get(assetId) as { raw_fs_path: string } | undefined;
      if (row?.raw_fs_path) {
        this.assetPathMemo.set(assetId, row.raw_fs_path);
        return row.raw_fs_path;
      }
    } catch {
      // Session-scoped provenance DBs use session_assets instead of vault files
    }

    try {
      const row = this.db
        .prepare('SELECT fs_path FROM session_assets WHERE asset_id = ?')
        .get(assetId) as { fs_path: string } | undefined;
      if (row?.fs_path) {
        this.assetPathMemo.set(assetId, row.fs_path);
        return row.fs_path;
      }
    } catch {
      // Table not present
    }

    return null;
  }

  private async loadGrayscaleForGeometry(
    assetId: string,
    cache: Map<string, RawImageInput | null>,
  ): Promise<RawImageInput | null> {
    if (cache.has(assetId)) {
      return cache.get(assetId) ?? null;
    }

    const filePath = this.resolveAssetPath(assetId);
    if (!filePath) {
      cache.set(assetId, null);
      return null;
    }

    try {
      const ext = path.extname(filePath).toLowerCase();
      let inputBuffer: Buffer | string = filePath;
      if (RAW_EXTENSIONS.has(ext)) {
        const anchor = await extractRawAnchor(filePath, {
          ...this.anchorOptions,
          exiftoolOptions: this.exiftoolOptions,
        });
        if (anchor.source === 'unsupported') {
          cache.set(assetId, null);
          return null;
        }
        inputBuffer = anchor.buffer;
      }

      const toGrayscale = (input: Sharp) =>
        input
          .rotate()
          .resize(GEOMETRY_MAX_LONG_EDGE, GEOMETRY_MAX_LONG_EDGE, {
            fit: 'inside',
            withoutEnlargement: true,
          })
          .removeAlpha()
          .grayscale()
          .raw()
          .toBuffer({ resolveWithObject: true });

      const { data, info } =
        typeof inputBuffer === 'string'
          ? await runWithRasterFallback(inputBuffer, {}, toGrayscale)
          : await toGrayscale(sharp(inputBuffer));

      const rawInput: RawImageInput = {
        data,
        width: info.width,
        height: info.height,
        channels: 1,
      };
      cache.set(assetId, rawInput);
      return rawInput;
    } catch {
      cache.set(assetId, null);
      return null;
    }
  }
}
