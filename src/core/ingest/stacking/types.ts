import type {
  ContentVerdict,
  EmbeddedFileFields,
  MediaFamily,
  OutlierFlag,
} from '../../../shared/types';
import type { CaptureEvidence } from './capture-evidence';

export type { ContentVerdict, OutlierCode, OutlierFlag } from '../../../shared/types';

/**
 * A delivery file's name proposes a shot card; the content verdict says whether a file may be
 * archived, and the pairing ladder decides its role. Card membership stays name-only.
 */

export interface StackFileDevice {
  make: string | null;
  model: string | null;
}

/** The archive role the card's ladder resolved, or null when the file is not a raster. */
export type StackRole = 'master' | 'web' | 'other' | null;

export interface StackFile {
  fsPath: string;
  /** POSIX-style, relative to the delivery root. */
  relativePath: string;
  directorySegments: string[];
  /** NFC. */
  name: string;
  /** NFC; the name without its extension. */
  stem: string;
  /** Lowercase, leading dot. */
  extension: string;
  family: MediaFamily;
  size: number;
  /** A hash of the file's bytes, when the caller has one; equal hashes mean identical files. */
  contentHash?: string;
  mtimeMs: number;
  width: number | null;
  height: number | null;
  /** The orientation tag shows the stored frame turned by 90° or 270°; `width`/`height` stay as stored. */
  quarterTurned?: boolean;
  dataless: boolean;
  device: StackFileDevice | null;
  /** How the file says it was taken and edited; absent when its tags were not read. */
  capture?: CaptureEvidence;
  /** What the file already carries for the import form; absent when it carries nothing. */
  embedded?: EmbeddedFileFields;
  /** Raw tokens, original case. */
  tokens: string[];
  /** Lowercased; tier tokens, reduced-copy markers and known-meaning words removed. */
  analysisTokens: string[];
  qualityHint: 'high' | 'low' | 'sized' | null;
  reducedCopy: boolean;
  variantLabel: string | null;
  verdict: ContentVerdict;
  role: StackRole;
  flags: OutlierFlag[];
  /** The size hint and the measurement disagree: the hint said high and the file did not win master. */
  hintConflict?: boolean;
  /** The measured hash carried for the report; null when the file could not be measured. */
  pdq?: { hex: string; quality: number } | null;
}

export interface CardGroup {
  cardId: string;
  seriesTemplate: string;
  seq: number | null;
  baseName: string;
  files: StackFile[];
}

export interface StackContext {
  venue?: string;
  hostGalleries?: string[];
  artistName?: string;
  eventTitle?: string;
}
