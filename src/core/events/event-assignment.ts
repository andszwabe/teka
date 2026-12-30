/**
 * Decides which event each shot of a metadata save belongs to, and generates permanent event ids.
 *
 * A shot save carries only the event's fields, so this module works out what they mean:
 * - event fields untouched: the shot stays where it is; nothing is generated.
 * - title, year or venue now name another known event: the shot joins that event.
 * - they changed on every photo of the event at once: the event was corrected and keeps its id.
 * - they changed on some of its photos only: those photos document another, new event.
 *
 * Pure apart from the id generator: the archive service reads the photos and hands them in.
 */

import type { DualLayerMetadata, FileRecord } from '../../shared/types';
import {
  deriveFileEventKey,
  eventFieldsFingerprint,
  isPermanentEventId,
  mintEventId,
} from '../db/entity-identity';
import { trustedFiles } from '../identity/conflict-copy';

export interface EventLookup {
  getEventIdForFiles(fileIds: readonly string[]): string | null;
  getFilesByEventId(eventId: string): FileRecord[];
  findEventsByKey(key: string): ReadonlyArray<{ event_id: string }>;
}

export interface SavedShot {
  shotKey: string;
  /** Every indexed file of the shot, writable or not. */
  files: readonly FileRecord[];
  relativeNfcPath: string;
  /** What the shot's photo says now. */
  onDisk: DualLayerMetadata;
  /** What it will say after the save, field locks already applied. */
  next: DualLayerMetadata;
  /**
   * The shot is a conflict copy whose original is still there. The index links it to the original's
   * event, which is not necessarily the one the copy names, so that link says nothing about it.
   */
  followsOriginal?: boolean;
}

export interface EventAssignment {
  /** The `EventID` for each saved shot; null when it names no event or an event without an id. */
  eventIdByShotKey: Map<string, string | null>;
  /** Photos outside the save whose event has just received its id, by file id. */
  carryOver: Map<string, { file: FileRecord; eventId: string }>;
}

export function assignEventIds(shots: readonly SavedShot[], events: EventLookup): EventAssignment {
  const eventIdByShotKey = new Map<string, string | null>();
  const carryOver: EventAssignment['carryOver'] = new Map();
  /** Shots of one save that name the same event share one id. */
  const idByKey = new Map<string, string>();
  const savedFileIds = new Set(shots.flatMap((shot) => shot.files.map((file) => file.fileId)));

  const idFor = (key: string): string => {
    const id = idByKey.get(key) ?? mintEventId();
    idByKey.set(key, id);
    return id;
  };
  /** Gives an event known only by its key a permanent id, on all of its photos. */
  const upgrade = (currentEventId: string | null, key: string): string => {
    const id = idFor(key);
    for (const file of currentEventId ? events.getFilesByEventId(currentEventId) : []) {
      if (!savedFileIds.has(file.fileId)) carryOver.set(file.fileId, { file, eventId: id });
    }
    return id;
  };

  const described = shots.map((shot) => {
    const indexedId = shot.followsOriginal
      ? null
      : events.getEventIdForFiles(shot.files.map((file) => file.fileId));
    return {
      ...shot,
      indexedId,
      permanentId:
        shot.onDisk.eventId ?? (isPermanentEventId(indexedId) ? indexedId : null),
      previousKey: deriveFileEventKey(shot.onDisk, shot.relativeNfcPath),
      nextKey: deriveFileEventKey(shot.next, shot.relativeNfcPath),
    };
  });

  const renamed: typeof described = [];
  for (const shot of described) {
    if (shot.nextKey === null) {
      eventIdByShotKey.set(shot.shotKey, null);
    } else if (
      shot.next.eventId &&
      isPermanentEventId(shot.next.eventId) &&
      shot.next.eventId !== shot.onDisk.eventId &&
      events.getFilesByEventId(shot.next.eventId).length > 0
    ) {
      eventIdByShotKey.set(shot.shotKey, shot.next.eventId);
    } else if (eventFieldsFingerprint(shot.onDisk) === eventFieldsFingerprint(shot.next)) {
      eventIdByShotKey.set(shot.shotKey, shot.permanentId);
    } else if (shot.previousKey === shot.nextKey && (shot.permanentId || !shot.followsOriginal)) {
      const id = shot.permanentId ?? upgrade(shot.indexedId, shot.nextKey);
      eventIdByShotKey.set(shot.shotKey, id);
    } else {
      renamed.push(shot);
    }
  }

  /**
   * True when this save gives every photo of the shot's event the same new title, year and venue. A
   * conflict copy left out of the save has no say: it stays with its event.
   */
  const correctsWholeEvent = (shot: (typeof described)[number]): boolean =>
    shot.indexedId !== null &&
    described.every((other) => other.indexedId !== shot.indexedId || other.nextKey === shot.nextKey) &&
    trustedFiles(events.getFilesByEventId(shot.indexedId)).every((file) =>
      savedFileIds.has(file.fileId),
    );

  // Corrected events first, so a photo that joins one in the same save finds its id.
  const joining: typeof described = [];
  for (const shot of renamed) {
    const key = shot.nextKey!;
    const [known] = events.findEventsByKey(key);
    if (known) {
      eventIdByShotKey.set(
        shot.shotKey,
        isPermanentEventId(known.event_id) ? known.event_id : upgrade(known.event_id, key),
      );
    } else if (shot.permanentId && !idByKey.has(key) && correctsWholeEvent(shot)) {
      idByKey.set(key, shot.permanentId);
      eventIdByShotKey.set(shot.shotKey, shot.permanentId);
    } else {
      joining.push(shot);
    }
  }
  for (const shot of joining) eventIdByShotKey.set(shot.shotKey, idFor(shot.nextKey!));

  return { eventIdByShotKey, carryOver };
}
