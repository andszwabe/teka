import fs from 'node:fs';
import type { IngestOperation, IngestPlan } from '../../shared/types';
import { DiskSpaceNeeds, METADATA_GROWTH_BYTES } from '../transactions/disk-space';

/** A group closes before it would pass either limit. */
export interface CommitGroupLimits {
  maxFiles: number;
  maxBytes: number;
}

export const DEFAULT_COMMIT_GROUP_LIMITS: CommitGroupLimits = {
  maxFiles: 50,
  maxBytes: 2 * 1024 ** 3,
};

/** One transaction of an import: whole shots, and every shot of a work together. */
export interface CommitGroup {
  cardIds: string[];
  operations: IngestOperation[];
  /** What preparing this group writes into staging. */
  bytes: number;
}

function sourceBytes(filePath: string | null | undefined): number {
  if (!filePath) return 0;
  // A missing source fails its own shot during staging, with its own reason.
  return fs.statSync(filePath, { throwIfNoEntry: false })?.size ?? 0;
}

function preparedBytes(
  operation: IngestOperation,
  sourceByTarget: ReadonlyMap<string, string>,
  jpegLongEdge: number | undefined,
): number {
  switch (operation.action) {
    case 'embed_and_copy':
      return sourceBytes(operation.sourcePath) + METADATA_GROWTH_BYTES;
    case 'copy_readonly':
      return sourceBytes(operation.sourcePath);
    case 'write_text':
      return Buffer.byteLength(operation.textContent ?? '', 'utf8');
    case 'generate_jpeg': {
      // Made from the master in the same shot. One byte per pixel is a generous JPEG.
      const master = sourceBytes(sourceByTarget.get(operation.sourcePath ?? ''));
      const edge = jpegLongEdge || 0;
      return (edge > 0 ? Math.min(master, edge * edge) : master) + METADATA_GROWTH_BYTES;
    }
  }
}

/**
 * Splits a reviewed plan into the groups that are committed one after another. The shots of one
 * work are never split over two groups, even past the limits: if the import stops between groups,
 * the rest is planned again, and a work with some photos already placed could otherwise be given a
 * second inventory number. Texts belong to no shot and travel with the first group.
 */
export function groupPlanOperations(
  plan: IngestPlan,
  limits: CommitGroupLimits = DEFAULT_COMMIT_GROUP_LIMITS,
): CommitGroup[] {
  const sourceByTarget = new Map<string, string>();
  const operationsByCard = new Map<string, IngestOperation[]>();
  const texts: IngestOperation[] = [];
  for (const operation of plan.operations) {
    if (operation.sourcePath) sourceByTarget.set(operation.targetPath, operation.sourcePath);
    if (!operation.cardId) {
      texts.push(operation);
      continue;
    }
    const existing = operationsByCard.get(operation.cardId);
    if (existing) existing.push(operation);
    else operationsByCard.set(operation.cardId, [operation]);
  }
  const bytesOf = (operations: readonly IngestOperation[]): number =>
    operations.reduce(
      (sum, operation) => sum + preparedBytes(operation, sourceByTarget, plan.jpegLongEdge),
      0,
    );

  const units = new Map<string, CommitGroup>();
  for (const [cardId, operations] of operationsByCard) {
    const metadata = operations.find((operation) => operation.metadata)?.metadata;
    const invNo = metadata?.assetType === 'artwork' ? metadata.artworks?.[0]?.invNo : undefined;
    const key = invNo ? `work:${invNo}` : `shot:${cardId}`;
    const unit = units.get(key) ?? { cardIds: [], operations: [], bytes: 0 };
    unit.cardIds.push(cardId);
    unit.operations.push(...operations);
    unit.bytes += bytesOf(operations);
    units.set(key, unit);
  }

  const groups: CommitGroup[] = [];
  let current: CommitGroup | null = null;
  for (const unit of units.values()) {
    if (
      !current ||
      current.operations.length + unit.operations.length > limits.maxFiles ||
      current.bytes + unit.bytes > limits.maxBytes
    ) {
      current = { cardIds: [], operations: [], bytes: 0 };
      groups.push(current);
    }
    current.cardIds.push(...unit.cardIds);
    current.operations.push(...unit.operations);
    current.bytes += unit.bytes;
  }

  if (texts.length > 0) {
    if (groups.length === 0) groups.push({ cardIds: [], operations: [], bytes: 0 });
    groups[0].operations.push(...texts);
    groups[0].bytes += bytesOf(texts);
  }
  return groups;
}

/**
 * Checked before anything of the next group is prepared. `groups` are the ones still to come. On one
 * volume the need is one copy of them, because each prepared file becomes the archive file. When
 * the cache is on another volume it needs the largest group, and the archive volume needs them all.
 */
export async function assertSpaceForGroups(
  groups: readonly CommitGroup[],
  stagingRootDir: string,
  archiveRoot: string,
): Promise<void> {
  const total = groups.reduce((sum, group) => sum + group.bytes, 0);
  const largest = groups.reduce((max, group) => Math.max(max, group.bytes), 0);
  const space = new DiskSpaceNeeds();
  space.addWrite(archiveRoot, total, 'archive');
  // On a shared volume a staged group is already part of `total`, so this adds nothing there.
  space.addReplace(archiveRoot, stagingRootDir, largest, 'cache');
  await space.assertAvailable('Not enough room for this import');
}
