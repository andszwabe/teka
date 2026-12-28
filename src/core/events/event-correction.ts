/**
 * S5B-08 / S4 — pure event-correction planner.
 *
 * An event-level correction is applied to every linked writable file's event fields, together with
 * the event's permanent id. A permanent id never changes; an event that has none receives one here.
 * Nothing here touches disk, SQLite or ExifTool: the archive service gathers raw tags and hands
 * them in.
 */

import { personListOrNull, personNames, replaceFirstPerson } from '../../shared/person-names';
import type { DualLayerMetadata, EventKind, FileRecord } from '../../shared/types';
import { deriveFileEventKey, isPermanentEventId, mintEventId } from '../db/entity-identity';
import { isConflictCopy } from '../identity/conflict-copy';
import type { RawTagRecord } from '../metadata/exiftool-adapter';
import {
  LOCK_FIELD_TAGS,
  parseLockedFields,
  type LockKey,
} from '../metadata/field-locks';
import { parseDualLayerMetadata } from '../metadata/dual-layer';
import { isWritableMetadataExtension } from '../scanner/classify';

export interface EventCorrection {
  title?: string;
  year?: string | null;
  venue?: string | null;
  city?: string | null;
  country?: string | null;
  /**
   * A list is the event's whole new list of curators, on every photo. A single name replaces each
   * photo's first curator and keeps the others. Blank, `null` or an empty list clears them all.
   */
  curator?: string | readonly string[] | null;
  kind?: string | null;
  openingDate?: string | null;
  closingDate?: string | null;
}

export interface EventCorrectionBlocker {
  fileId: string;
  relativeNfcPath: string;
  /** `read-only`: none of the event's files can hold metadata, so there is nowhere to save it. */
  reason: 'dataless' | 'missing' | 'locked' | 'read-only';
  lockedKeys?: string[];
}

export interface EventCorrectionTarget {
  fileId: string;
  file: FileRecord;
  metadata: DualLayerMetadata;
  newEventId: string;
}

export interface EventCorrectionPlan {
  targets: EventCorrectionTarget[];
  blockers: EventCorrectionBlocker[];
  newEventId: string;
  /** Title/year/venue key of the corrected event, for the collision check; null without a target. */
  newEventKey: string | null;
}

export interface EventCorrectionPlanOptions {
  /** Vault second language; needed to preserve `dc:Title-<lang>` through the correction. */
  secondLanguage?: string | null;
  /** The event being corrected. A permanent id is kept; anything else is replaced by a new one. */
  currentEventId?: string;
  /**
   * Set for an unconfirmed event: what was guessed from the folder and file names. Saving confirms it,
   * so photos that name no event receive these values wherever the correction gives none.
   */
  guessed?: { title: string; year: string | null; venue: string | null };
}

export interface EventCorrectionResult {
  txId: string;
  updatedFiles: number;
  oldEventId: string;
  newEventId: string;
  noop: boolean;
}

export interface EventCorrectionPreview {
  oldEventId: string;
  /** Null when the event has no permanent id yet: saving generates it. */
  newEventId: string | null;
  fileCount: number;
  changedFileCount: number;
  blockers: EventCorrectionBlocker[];
  noop: boolean;
}

export class EventCorrectionTitleError extends Error {
  constructor() {
    super('EVENT_TITLE_REQUIRED');
    this.name = 'EventCorrectionTitleError';
  }
}

export class EventCorrectionBlockedError extends Error {
  readonly code = 'EVENT_CORRECTION_BLOCKED';
  readonly blockers: EventCorrectionBlocker[];
  readonly nextSteps: string;

  constructor(
    blockers: EventCorrectionBlocker[],
    nextSteps = blockers.length > 0 && blockers.every((blocker) => blocker.reason === 'read-only')
      ? 'Generate a web file for one of the shots of this event, then retry the correction.'
      : 'Download the cloud-only or missing files, or unlock the locked fields, then retry the correction.',
  ) {
    super(
      `Event correction blocked by ${blockers.length} file${blockers.length === 1 ? '' : 's'}.`,
    );
    this.name = 'EventCorrectionBlockedError';
    this.blockers = blockers;
    this.nextSteps = nextSteps;
  }
}

export class EventCorrectionCollisionError extends Error {
  readonly code = 'EVENT_ID_COLLISION' as const;
  readonly eventId: string;

  constructor(eventId: string) {
    super(`EVENT_ID_COLLISION: event "${eventId}" already has files.`);
    this.name = 'EventCorrectionCollisionError';
    this.eventId = eventId;
  }
}

const LOCKABLE_KEY_SET: ReadonlySet<string> = new Set(Object.keys(LOCK_FIELD_TAGS));

function clearToNull(value: string | null): string | null {
  if (value === null) return null;
  return value.trim() === '' ? null : value;
}

function canonicalFieldValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.trim() === '' ? null : text;
}

function correctCurators(
  onDisk: DualLayerMetadata['curator'],
  curator: Exclude<EventCorrection['curator'], undefined>,
): string[] | null {
  if (typeof curator !== 'string') return personListOrNull(curator);
  return curator.trim() === '' ? null : replaceFirstPerson(onDisk, curator);
}

function applyCorrection(
  onDisk: DualLayerMetadata,
  correction: EventCorrection,
  eventId: string,
): DualLayerMetadata {
  const next: DualLayerMetadata = { ...onDisk, eventId };

  if (correction.title !== undefined) {
    next.eventTitle = clearToNull(correction.title);
  }
  if (correction.year !== undefined) {
    next.eventYear = clearToNull(correction.year);
  }
  if (correction.venue !== undefined) {
    next.venue = clearToNull(correction.venue);
  }
  if (correction.city !== undefined) {
    next.city = clearToNull(correction.city);
  }
  if (correction.country !== undefined) {
    next.country = clearToNull(correction.country);
  }
  if (correction.curator !== undefined) {
    next.curator = correctCurators(onDisk.curator, correction.curator);
  }
  if (correction.kind !== undefined) {
    next.eventKind = clearToNull(correction.kind) as EventKind | null;
  }
  if (correction.openingDate !== undefined) {
    next.openingDate = clearToNull(correction.openingDate);
  }
  if (correction.closingDate !== undefined) {
    next.closingDate = clearToNull(correction.closingDate);
  }

  return next;
}

function withGuessedEvent(
  onDisk: DualLayerMetadata,
  guessed: EventCorrectionPlanOptions['guessed'],
): DualLayerMetadata {
  if (!guessed || onDisk.eventTitle?.trim()) return onDisk;
  return {
    ...onDisk,
    // Only installation views are guessed into events; an untagged photo reads as an artwork.
    assetType:
      onDisk.assetType === 'artwork' && onDisk.artworks.length === 0 ? 'view' : onDisk.assetType,
    eventTitle: guessed.title,
    eventYear: onDisk.eventYear?.trim() ? onDisk.eventYear : guessed.year,
    venue: onDisk.venue?.trim() ? onDisk.venue : guessed.venue,
  };
}

function changedLockKeys(
  onDisk: DualLayerMetadata,
  correction: EventCorrection,
): LockKey[] {
  const changed: LockKey[] = [];
  const check = (lockKey: LockKey, onDiskValue: unknown, value: string | null | undefined): void => {
    if (value === undefined || !LOCKABLE_KEY_SET.has(lockKey)) return;
    if (canonicalFieldValue(onDiskValue) !== clearToNull(value)) changed.push(lockKey);
  };

  check('eventTitle', onDisk.eventTitle, correction.title);
  check('eventYear', onDisk.eventYear, correction.year);
  check('venue', onDisk.venue, correction.venue);
  check('city', onDisk.city, correction.city);
  check('country', onDisk.country, correction.country);
  if (
    correction.curator !== undefined &&
    JSON.stringify(personNames(correctCurators(onDisk.curator, correction.curator))) !==
      JSON.stringify(personNames(onDisk.curator))
  ) {
    changed.push('curator');
  }
  check('openingDate', onDisk.openingDate, correction.openingDate);
  check('closingDate', onDisk.closingDate, correction.closingDate);

  return changed;
}

export function planEventCorrection(
  linkedFiles: FileRecord[],
  rawTagsByFileId: Map<string, RawTagRecord>,
  correction: EventCorrection,
  options: EventCorrectionPlanOptions = {},
): EventCorrectionPlan {
  // Camera RAW and HEIC are never written: they follow their shot's writable file.
  const writable = linkedFiles.filter((file) => isWritableMetadataExtension(file.extension));
  // The first photo speaks for the event below, so conflict copies come last.
  const files = [
    ...writable.filter((file) => !isConflictCopy(file)),
    ...writable.filter((file) => isConflictCopy(file)),
  ];
  if (files.length === 0 && linkedFiles.length > 0) {
    return {
      targets: [],
      blockers: linkedFiles.map(({ fileId, relativeNfcPath }) => ({
        fileId,
        relativeNfcPath,
        reason: 'read-only' as const,
      })),
      newEventId: options.currentEventId ?? '',
      newEventKey: null,
    };
  }

  const parsedById = new Map<string, DualLayerMetadata>();
  for (const file of files) {
    if (file.isDataless) continue;
    const raw = rawTagsByFileId.get(file.fileId);
    if (!raw) continue;
    const parsed = parseDualLayerMetadata(raw, { secondLanguage: options.secondLanguage });
    // Metadata without a type tag reads as an artwork; keep a path-classified Other as Other.
    parsedById.set(
      file.fileId,
      file.assetRole === 'other' && parsed.assetType !== 'other'
        ? { ...parsed, assetType: 'other' }
        : parsed,
    );
  }

  const blockers: EventCorrectionBlocker[] = [];
  const pending: Array<{
    file: FileRecord;
    onDisk: DualLayerMetadata;
  }> = [];

  let baseMeta: DualLayerMetadata | undefined;
  for (const file of files) {
    if (file.isDataless) {
      blockers.push({
        fileId: file.fileId,
        relativeNfcPath: file.relativeNfcPath,
        reason: 'dataless',
      });
      continue;
    }

    const raw = rawTagsByFileId.get(file.fileId);
    const onDisk = parsedById.get(file.fileId);
    if (!raw || !onDisk) {
      blockers.push({
        fileId: file.fileId,
        relativeNfcPath: file.relativeNfcPath,
        reason: 'missing',
      });
      continue;
    }

    const described = withGuessedEvent(onDisk, options.guessed);
    if (!baseMeta) baseMeta = described;

    const locked = new Set(parseLockedFields(raw));
    const changingLockedKeys = changedLockKeys(onDisk, correction).filter((key) =>
      locked.has(key),
    );
    if (changingLockedKeys.length > 0) {
      blockers.push({
        fileId: file.fileId,
        relativeNfcPath: file.relativeNfcPath,
        reason: 'locked',
        lockedKeys: changingLockedKeys,
      });
      continue;
    }

    pending.push({ file, onDisk: described });
  }

  const resolvedTitle =
    correction.title !== undefined ? correction.title : (baseMeta?.eventTitle ?? null);
  const explicitlyBlankTitle = correction.title !== undefined && correction.title.trim() === '';
  const readableFileWithoutTitle =
    parsedById.size > 0 && (!resolvedTitle || resolvedTitle.trim() === '');
  if (explicitlyBlankTitle || readableFileWithoutTitle) {
    throw new EventCorrectionTitleError();
  }

  const newEventId = isPermanentEventId(options.currentEventId)
    ? options.currentEventId
    : resolvedTitle && resolvedTitle.trim() !== ''
      ? mintEventId()
      : '';

  const targets: EventCorrectionTarget[] = pending.map(({ file, onDisk }) => ({
    fileId: file.fileId,
    file,
    metadata: applyCorrection(onDisk, correction, newEventId),
    newEventId,
  }));
  const newEventKey = targets[0]
    ? deriveFileEventKey(targets[0].metadata, targets[0].file.relativeNfcPath)
    : null;

  return { targets, blockers, newEventId, newEventKey };
}
