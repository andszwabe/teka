/**
 * Deterministic file and pixel identity hashes for provenance matching.
 *
 * `pixelStableHash` keeps `fileSha256` (whole-file byte hash) and `imageDataHash`
 * (ExifTool `-ImageDataHash -API ImageHashType=SHA256`, covering pixel payload only)
 * strictly separate so metadata-only rewrites never masquerade as a different image.
 */

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { promisify } from 'node:util';
import {
  resolveExifToolPaths,
  type PersistentExifToolOptions,
} from '../metadata/exiftool-adapter';

const execFileAsync = promisify(execFile);

export type IdentityHashOptions = PersistentExifToolOptions;

export interface PixelStableHash {
  fileSha256: string;
  imageDataHash: string | null;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

/**
 * Computes a streaming lowercase SHA-256 hex digest over the raw bytes of `filePath`.
 */
export function fileSha256(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk: Buffer | string) => {
      hash.update(chunk);
    });
    stream.on('error', (err) => {
      reject(err);
    });
    stream.on('end', () => {
      resolve(hash.digest('hex').toLowerCase());
    });
  });
}

/**
 * Computes ExifTool's `-ImageDataHash -API ImageHashType=SHA256` (pixel payload hash),
 * returning `null` for formats where ExifTool has no pixel hash (or on unsupported inputs).
 * Strictly read-only; never invokes a shell or mutates the file.
 */
export async function imageDataHash(
  filePath: string,
  options: IdentityHashOptions = {},
): Promise<string | null> {
  await fs.promises.access(filePath, fs.constants.R_OK);
  const { perlPath, exiftoolPath } = resolveExifToolPaths(options);

  try {
    const { stdout } = await execFileAsync(
      perlPath,
      [
        exiftoolPath,
        '-j',
        '-ImageDataHash',
        '-API',
        'ImageHashType=SHA256',
        '-charset',
        'utf8',
        '-charset',
        'filename=utf8',
        filePath,
      ],
      { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
    );

    const trimmed = stdout.trim();
    if (!trimmed) return null;

    const parsed = JSON.parse(trimmed) as Array<Record<string, unknown>>;
    const rawHash = parsed[0]?.ImageDataHash;
    if (typeof rawHash === 'string' && SHA256_HEX_RE.test(rawHash.trim())) {
      return rawHash.trim().toLowerCase();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Returns the separated `{ fileSha256, imageDataHash }` identity pair for `filePath`.
 */
export async function pixelStableHash(
  filePath: string,
  options: IdentityHashOptions = {},
): Promise<PixelStableHash> {
  const [sha, pixelHash] = await Promise.all([
    fileSha256(filePath),
    imageDataHash(filePath, options),
  ]);
  return {
    fileSha256: sha,
    imageDataHash: pixelHash,
  };
}

/**
 * Checks whether two identity pairs match by exact whole-file SHA-256 or non-null pixel hash.
 */
export function hasExactIdentityMatch(
  a: { fileSha256?: string | null; imageDataHash?: string | null },
  b: { fileSha256?: string | null; imageDataHash?: string | null },
): { matched: boolean; matchedBy?: 'fileSha256' | 'imageDataHash' } {
  const fileA = typeof a.fileSha256 === 'string' ? a.fileSha256.trim().toLowerCase() : '';
  const fileB = typeof b.fileSha256 === 'string' ? b.fileSha256.trim().toLowerCase() : '';
  if (fileA && fileB && fileA === fileB) {
    return { matched: true, matchedBy: 'fileSha256' };
  }

  const dataA = typeof a.imageDataHash === 'string' ? a.imageDataHash.trim().toLowerCase() : '';
  const dataB = typeof b.imageDataHash === 'string' ? b.imageDataHash.trim().toLowerCase() : '';
  if (dataA && dataB && dataA === dataB) {
    return { matched: true, matchedBy: 'imageDataHash' };
  }

  return { matched: false };
}
