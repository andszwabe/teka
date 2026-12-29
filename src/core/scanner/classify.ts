import type { AssetRole, MediaFamily, ImageRole } from '../../shared/types';
import {
  isDriveConflictStem,
  isOtherFolder,
  looksLikeArtworkName,
  looksLikeExhibitionViewName,
  looksLikeOtherName,
} from '../naming/patterns';

export const RAW_EXTENSIONS = new Set([
  '.cr2',
  '.cr3',
  '.nef',
  '.nrw',
  '.arw',
  '.srf',
  '.sr2',
  '.orf',
  '.raf',
  '.rw2',
  '.pef',
  '.dng',
  '.srw',
  '.rwl',
  '.iiq',
  '.3fr',
  '.fff',
  '.erf',
  '.mrw',
  '.kdc',
  '.dcr',
  '.x3f',
  '.gpr',
  '.mos',
  '.mef',
]);

export const RASTER_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.tif',
  '.tiff',
  '.heic',
  '.heif',
  '.avif',
  '.webp',
  '.psd',
  '.psb',
  '.jxl',
  '.bmp',
  '.gif',
]);

const JPEG_CONTAINER_EXTENSIONS = new Set(['.jpg', '.jpeg']);

const SIDECAR_EXTENSIONS = new Set(['.xmp', '.acr', '.cos']);

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.docx', '.pdf', '.rtf']);

const IGNORED_FILENAMES = new Set([
  '.ds_store',
  'thumbs.db',
  'desktop.ini',
  'icon\r',
  '__macosx',
  // At the top of every ext4 drive and readable only by root: it would refuse the scan of such a vault.
  'lost+found',
]);

export function shouldIgnoreFsEntry(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  if (IGNORED_FILENAMES.has(lower)) return true;
  if (lower.startsWith('.teka-tmp-')) return true;
  if (fileName.startsWith('._')) return true;
  return false;
}

/** Folders a sync client works in: Google Drive's transfers and Dropbox's cache. */
const SYNC_WORK_FOLDERS = new Set(['.tmp.driveupload', '.tmp.drivedownload', '.dropbox.cache']);

export function isSyncWorkFolder(folderName: string): boolean {
  return SYNC_WORK_FOLDERS.has(folderName.toLowerCase());
}

/**
 * Half-written and lock files of sync clients, browsers and office programs. The index leaves them out;
 * an import does not ask this, because there every file of a delivery has to be accounted for.
 */
export function isTemporaryFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return (
    lower.startsWith('~$') ||
    (lower.startsWith('.~lock.') && lower.endsWith('#')) ||
    /\.(?:tmp|crdownload|part|partial)$/.test(lower)
  );
}

export function isJpegExtension(ext: string): boolean {
  return JPEG_CONTAINER_EXTENSIONS.has(ext.toLowerCase());
}

export function isProprietaryRawExtension(ext: string): boolean {
  const lower = ext.toLowerCase();
  return RAW_EXTENSIONS.has(lower) && lower !== '.dng';
}

export type MetadataWriteStrategy = 'embedded' | 'refused';

const EMBEDDED_METADATA_EXTENSIONS = new Set([
  '.tif',
  '.tiff',
  '.jpg',
  '.jpeg',
  '.png',
  '.dng',
  '.webp',
  '.avif',
]);

export const READ_ONLY_MASTER_EXTENSIONS = new Set(['.heic', '.heif']);

export function isReadOnlyMasterExtension(ext: string): boolean {
  return READ_ONLY_MASTER_EXTENSIONS.has(ext.toLowerCase());
}

/**
 * Declared list of unwritable delivery image formats normalised to a writable JPEG
 * at the door during the session copy step. Never includes camera RAWs (which go to `raw/`
 * untouched) or unknown/non-image extensions (such as `.pdf`).
 */
export const DOOR_CONVERTIBLE_EXTENSIONS = new Set(['.heic', '.heif']);

export const DOOR_CONVERSION_TARGET_EXTENSION = '.jpeg';

export function isDoorConvertibleExtension(ext: string): boolean {
  return DOOR_CONVERTIBLE_EXTENSIONS.has(ext.toLowerCase());
}

/**
 * Single decision table for how metadata may be stored for a given file extension:
 * - `'embedded'`: direct Dual-Layer IPTC/XMP writes via ExifTool are safe (`.tif`, `.tiff`, `.jpg`, `.jpeg`, `.png`, `.dng`, `.webp`, `.avif`).
 * - `'refused'`: proprietary camera RAWs (strictly read-only), read-only masters (`.heic`, `.heif`, whose metadata lives in their `_web.jpg` web file), and unknown/non-image extensions.
 */
export function metadataWriteStrategy(ext: string): MetadataWriteStrategy {
  const lower = ext.toLowerCase();
  return EMBEDDED_METADATA_EXTENSIONS.has(lower) ? 'embedded' : 'refused';
}

/**
 * Container write-safety allowlist:
 * Direct embedded XMP writes are permitted ONLY on `.tif`/`.tiff`, `.jpg`/`.jpeg`, `.png`, `.dng`, `.webp`, and `.avif`.
 * `.heic`/`.heif` are read-only masters whose metadata lives in their `_web.jpg` web file. Never used for stack role assignment or missing-web-file detection.
 */
export function isWritableMetadataExtension(ext: string): boolean {
  return metadataWriteStrategy(ext) === 'embedded';
}

/**
 * Classifies a file into its format-agnostic media family (`raw`, `raster`, `sidecar`, `text`, `other`).
 * Role assignment (Master vs Web) is decided later inside each stack by measured dimensions
 * and byte size — never by a fixed extension-to-role table.
 */
export function classifyMediaFamily(ext: string, isSidecarFlag: boolean): MediaFamily {
  const lower = ext.toLowerCase();
  if (isSidecarFlag || SIDECAR_EXTENSIONS.has(lower)) return 'sidecar';
  if (RAW_EXTENSIONS.has(lower)) return 'raw';
  if (RASTER_EXTENSIONS.has(lower)) return 'raster';
  if (TEXT_EXTENSIONS.has(lower)) return 'text';
  return 'other';
}

/**
 * Pre-stack initial tier derived purely from media family.
 * Every raster defaults to `'master'` until stack-level measurement ranks rasters by pixel area
 * (with byte-size tie-break) and assigns all non-largest rasters as `'web'`.
 */
export function classifyImageRole(ext: string, isSidecarFlag: boolean): ImageRole {
  const family = classifyMediaFamily(ext, isSidecarFlag);
  switch (family) {
    case 'sidecar':
      return 'sidecar';
    case 'raw':
      return 'raw';
    case 'raster':
      return 'master';
    default:
      return 'other';
  }
}

export function classifyAssetRole(params: {
  baseStemNfc: string;
  extension: string;
  mediaFamily: MediaFamily;
  logicalFolderNameNfc: string;
  relativeFolderNfc: string;
}): AssetRole {
  const { baseStemNfc, extension, mediaFamily, logicalFolderNameNfc, relativeFolderNfc } = params;

  if (isDriveConflictStem(baseStemNfc)) {
    return 'sync_conflict';
  }

  if (
    (mediaFamily === 'text' || mediaFamily === 'other') &&
    (TEXT_EXTENSIONS.has(extension.toLowerCase()) ||
      relativeFolderNfc.split('/').includes('texts'))
  ) {
    return 'accompanying_text';
  }

  if (mediaFamily === 'text' || mediaFamily === 'other') {
    return 'unclassified_media';
  }

  if (isOtherFolder(relativeFolderNfc)) {
    return 'other';
  }

  if (looksLikeArtworkName(baseStemNfc, logicalFolderNameNfc)) {
    return 'work_stack';
  }

  // Before the view check: a loose file in an event folder is otherwise guessed to be a view.
  if (looksLikeOtherName(baseStemNfc)) {
    return 'other';
  }

  if (looksLikeExhibitionViewName(baseStemNfc, logicalFolderNameNfc)) {
    return 'exhibition_view';
  }

  return 'unclassified_media';
}
