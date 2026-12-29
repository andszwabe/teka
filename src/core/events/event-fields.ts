import type { EventFields } from '../../shared/event-fields';
import { personNames } from '../../shared/person-names';
import type { DualLayerMetadata } from '../../shared/types';
import type { EventRow } from '../db/database';

/** The value most photos have; on a tie the one met first. Blank ones do not count. */
function mostCommon<T>(values: readonly T[], keyOf: (value: T) => string): T | null {
  const counts = new Map<string, { value: T; count: number }>();
  for (const value of values) {
    const key = keyOf(value);
    if (!key) continue;
    const seen = counts.get(key);
    if (seen) seen.count += 1;
    else counts.set(key, { value, count: 1 });
  }
  let best: { value: T; count: number } | null = null;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) best = entry;
  }
  return best?.value ?? null;
}

/**
 * What an event's photos say about it, for editing. The index row only fills in what no photo says: the
 * name, year and place guessed from the folder.
 */
export function summarizeEventFields(
  event: Pick<EventRow, 'title' | 'year' | 'venue'>,
  photos: readonly DualLayerMetadata[],
): EventFields {
  const text = (read: (meta: DualLayerMetadata) => string | null | undefined): string =>
    mostCommon(
      photos.map((meta) => read(meta)?.trim() ?? ''),
      (value) => value,
    ) ?? '';
  const people = (read: (meta: DualLayerMetadata) => DualLayerMetadata['curator']): string[] =>
    mostCommon(
      photos.map((meta) => personNames(read(meta))),
      (names) => names.join('\0'),
    ) ?? [];

  const year = text((meta) => meta.eventYear);
  return {
    title: text((meta) => meta.eventTitle) || event.title,
    kind: text((meta) => meta.eventKind) as EventFields['kind'],
    year: year || (event.year ?? ''),
    yearFromFolder: !year,
    openingDate: text((meta) => meta.openingDate),
    closingDate: text((meta) => meta.closingDate),
    venue: text((meta) => meta.venue) || (event.venue ?? ''),
    city: text((meta) => meta.city),
    country: text((meta) => meta.country),
    curators: people((meta) => meta.curator),
    textAuthors: people((meta) => meta.exhibitionTextAuthor ?? null),
  };
}
