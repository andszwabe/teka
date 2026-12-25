import type { FileRecord } from './types';

/**
 * D-147: a cover is an image a card can show. A sidecar (`.xmp`) belongs to the shot but is not
 * a candidate for presenting it, so neither the engine nor the pop-out promotes one.
 */
export function canServeAsShotCover(file: Pick<FileRecord, 'imageRole'>): boolean {
  return file.imageRole !== 'sidecar';
}
