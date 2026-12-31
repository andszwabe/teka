/**
 * What the next website kit will hold, what will be blank in it, and how it differs from the kit
 * already in the vault. Pure: reads nothing and writes nothing.
 */
import type {
  WebsiteKitChanges,
  WebsiteKitMissingItem,
  WebsiteKitSummary,
} from '../../shared/ipc';
import type { Snapshot } from '../portfolio/types';
import {
  planWebsiteKit,
  renderWebsiteKit,
  WEBSITE_CATALOGUE_FILE,
  WEBSITE_KIT_FORMAT,
  WEBSITE_KIT_VERSION,
} from './kit';

type Entry = Record<string, unknown> & { id: string };

interface Catalogue {
  format?: unknown;
  version?: unknown;
  artist: { name?: unknown };
  works: (Entry & { images: Entry[] })[];
  events: Entry[];
}

const WORK_FIELDS: readonly (readonly [string, string])[] = [
  ['title', 'title'],
  ['titleSecondary', 'second title'],
  ['creators', 'artist'],
  ['year', 'year'],
  ['medium', 'medium'],
  ['dimensions', 'dimensions'],
  ['description', 'description'],
  ['eventIds', 'exhibitions and events'],
];

const EVENT_FIELDS = [
  'title',
  'year',
  'openingDate',
  'closingDate',
  'venue',
  'city',
  'country',
  'description',
];

const PHOTO_FIELDS = ['title', 'caption', 'description'];

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const nameOf = (entry: Entry): string =>
  typeof entry.title === 'string' && entry.title.trim() ? entry.title : 'Untitled';

const isEntry = (value: unknown): value is Entry =>
  typeof value === 'object' && value !== null && typeof (value as Entry).id === 'string';

/** `null` when the text is not a kit catalogue of the current version. */
function parseCatalogue(text: string): Catalogue | null {
  try {
    const parsed = JSON.parse(text) as Catalogue;
    if (parsed.format !== WEBSITE_KIT_FORMAT || parsed.version !== WEBSITE_KIT_VERSION) return null;
    const complete =
      typeof parsed.artist === 'object' &&
      parsed.artist !== null &&
      Array.isArray(parsed.events) &&
      parsed.events.every(isEntry) &&
      Array.isArray(parsed.works) &&
      parsed.works.every((w) => isEntry(w) && Array.isArray(w.images) && w.images.every(isEntry));
    return complete ? parsed : null;
  } catch {
    return null;
  }
}

function describeWorkChange(before: Catalogue['works'][number], after: Catalogue['works'][number]) {
  const parts = WORK_FIELDS.filter(([key]) => !same(before[key], after[key])).map(([, l]) => l);

  const oldIds = before.images.map((i) => i.id);
  const newIds = after.images.map((i) => i.id);
  const added = newIds.filter((id) => !oldIds.includes(id)).length;
  const removed = oldIds.filter((id) => !newIds.includes(id)).length;
  if (added > 0) parts.push(`${added} ${added === 1 ? 'photo' : 'photos'} added`);
  if (removed > 0) parts.push(`${removed} ${removed === 1 ? 'photo' : 'photos'} removed`);
  if (
    !same(
      oldIds.filter((id) => newIds.includes(id)),
      newIds.filter((id) => oldIds.includes(id)),
    )
  ) {
    parts.push('photo order');
  }
  const oldById = new Map(before.images.map((i) => [i.id, i]));
  const textChanged = after.images.some((image) => {
    const old = oldById.get(image.id);
    return old !== undefined && PHOTO_FIELDS.some((key) => !same(old[key], image[key]));
  });
  if (textChanged) parts.push('photo texts');
  return parts;
}

function compare(before: Catalogue, after: Catalogue): WebsiteKitChanges {
  const oldWorks = new Map(before.works.map((w) => [w.id, w]));
  const newWorks = new Map(after.works.map((w) => [w.id, w]));
  const changed: WebsiteKitChanges['changed'] = [];
  for (const work of after.works) {
    const old = oldWorks.get(work.id);
    if (!old) continue;
    const parts = describeWorkChange(old, work);
    if (parts.length > 0) changed.push({ name: nameOf(work), parts });
  }

  const oldEvents = new Map(before.events.map((e) => [e.id, e]));
  const newEventIds = new Set(after.events.map((e) => e.id));
  const events = [
    ...after.events.flatMap((event) => {
      const old = oldEvents.get(event.id);
      if (!old) return [`${nameOf(event)} (added)`];
      return EVENT_FIELDS.some((key) => !same(old[key], event[key]))
        ? [`${nameOf(event)} (changed)`]
        : [];
    }),
    ...before.events.filter((e) => !newEventIds.has(e.id)).map((e) => `${nameOf(e)} (removed)`),
  ];

  return {
    added: after.works.filter((w) => !oldWorks.has(w.id)).map(nameOf),
    removed: before.works.filter((w) => !newWorks.has(w.id)).map(nameOf),
    changed,
    events,
    artistName: !same(before.artist.name, after.artist.name),
    workOrder: !same(
      before.works.map((w) => w.id).filter((id) => newWorks.has(id)),
      after.works.map((w) => w.id).filter((id) => oldWorks.has(id)),
    ),
  };
}

const blank = (value: string | null | undefined): boolean => !value?.trim();

const missingItems = (
  items: readonly (readonly [string, readonly (readonly [string, boolean])[]])[],
): WebsiteKitMissingItem[] =>
  items.flatMap(([name, checks]) => {
    const fields = checks.filter(([, isMissing]) => isMissing).map(([label]) => label);
    return fields.length > 0 ? [{ name: name.trim() || 'Untitled', fields }] : [];
  });

/** `previousCatalogue` is the text of the last kit's `catalogue.json`, or `null` without a kit. */
export function summarizeWebsiteKit(
  snapshot: Snapshot,
  previousCatalogue: string | null,
): WebsiteKitSummary {
  const plan = planWebsiteKit(snapshot);
  // Built by the kit's own renderer so both sides are compared in the same form. Sizes are not
  // compared, so none are needed.
  const sizes = new Map(plan.images.map((i) => [i.shotId, { width: 0, height: 0 }]));
  const next = JSON.parse(
    renderWebsiteKit(snapshot, plan, sizes).get(WEBSITE_CATALOGUE_FILE)!,
  ) as Catalogue;
  const previous = previousCatalogue === null ? null : parseCatalogue(previousCatalogue);

  const photos = [
    ...new Map(snapshot.works.flatMap((w) => w.shots).map((s) => [s.id, s])).values(),
  ];

  return {
    workCount: snapshot.works.length,
    imageCount: plan.images.length,
    works: snapshot.works.map((w) => ({
      name: w.title.trim() || 'Untitled',
      imageCount: w.shots.length,
    })),
    missing: {
      artistName: blank(snapshot.artist.name),
      works: missingItems(
        snapshot.works.map((w) => [
          w.title,
          [
            ['title', blank(w.title)],
            ['artist', w.creators.every(blank)],
            ['year', blank(w.year)],
            ['medium', blank(w.medium)],
            ['dimensions', blank(w.dimensions)],
            ['description', blank(w.description)],
          ],
        ]),
      ),
      events: missingItems(
        snapshot.projects.map((p) => [
          p.title,
          [
            ['title', blank(p.title)],
            ['date', blank(p.year) && blank(p.openingDate) && blank(p.closingDate)],
            ['venue', blank(p.venue)],
            ['city', blank(p.city)],
            ['country', blank(p.country)],
            ['description', blank(p.description)],
          ],
        ]),
      ),
      photoCaptions: photos.filter((s) => blank(s.caption)).length,
      photoDescriptions: photos.filter((s) => blank(s.description)).length,
    },
    comparison:
      previousCatalogue === null
        ? { status: 'none' }
        : previous === null
          ? { status: 'unreadable' }
          : { status: 'compared', changes: compare(previous, next) },
  };
}
