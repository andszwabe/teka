/**
 * S5B-08 / S8 — pure event-folder naming and refusal types.
 *
 * The event folder is the directory that holds an event's view files. Renaming it is opt-in and
 * separate from event correction; nothing here touches disk, SQLite or ExifTool.
 */

import { sanitizeSlugAscii } from '../naming/engine';

export type EventFolderRenameRefusalCode =
  | 'EVENT_NOT_FOUND'
  | 'NO_DEFAULT_FOLDER'
  | 'SOURCE_MISSING'
  | 'SHARED_FOLDER_REFUSED'
  | 'TARGET_COLLISION';

export interface EventFolderRenamePreview {
  eventId: string;
  currentFolderPath: string;
  currentName: string;
  proposedName: string;
  targetFolderPath: string;
  noop: boolean;
  canRename: boolean;
  reason?: EventFolderRenameRefusalCode;
}

export interface EventFolderRenameResult {
  txId: string;
  eventId: string;
  oldFolderPath: string;
  newFolderPath: string;
  noop: boolean;
}

const REFUSAL_MESSAGES: Record<EventFolderRenameRefusalCode, string> = {
  EVENT_NOT_FOUND: 'No event with that id exists in this archive.',
  NO_DEFAULT_FOLDER: 'This event has no folder of its own to rename.',
  SOURCE_MISSING: 'The event folder is not on disk.',
  SHARED_FOLDER_REFUSED: 'Another event also uses this folder, so it was not renamed.',
  TARGET_COLLISION: 'A folder with that name already exists beside the event folder.',
};

export class EventFolderRenameError extends Error {
  readonly code: EventFolderRenameRefusalCode;

  constructor(code: EventFolderRenameRefusalCode, message?: string) {
    super(message ?? REFUSAL_MESSAGES[code]);
    this.name = 'EventFolderRenameError';
    this.code = code;
  }
}

function eventFolderSlug(input: string): string {
  const slug = input
    .split(/([_-]+)/)
    .map((part) => (/^[_-]+$/.test(part) ? part : sanitizeSlugAscii(part).replace(/-/g, '_')))
    .join('');
  return slug.replace(/^[_-]+|[_-]+$/g, '');
}

export function buildEventFolderName(input: {
  year?: string | number | null;
  title: string;
  venue?: string | null;
}): string {
  const year = input.year === null || input.year === undefined ? '' : String(input.year).trim();
  const title = eventFolderSlug(input.title || 'untitled');
  const venue = input.venue ? eventFolderSlug(input.venue) : '';
  return [year, title, venue].filter(Boolean).join('_');
}
