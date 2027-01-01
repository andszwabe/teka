/**
 * Records about the people and places around the work, one file each in `<vault>/.teka/entities/`.
 * The envelope is the same for every kind, so a record can later be handed to another vault: its id is
 * random, its revision and ancestors say which copy is newer, and `public` is apart from `private`.
 * Venue ids are never written into photos.
 */

export const ENTITY_SCHEMA_VERSION = 1;

export interface EntityEnvelope {
  schemaVersion: number;
  id: string;
  kind: string;
  /** New whenever the public part changes, and on deletion. */
  revision: string;
  /** Earlier revisions, oldest first. */
  ancestors: string[];
  originVaultId: string;
  createdAt: string;
  updatedAt: string;
}

/** A gallery is a kind of venue: changing the type keeps the id. */
export const VENUE_TYPES = [
  'gallery',
  'museum',
  'art_center',
  'foundation',
  'project_space',
  'art_fair',
  'public_space',
  'studio',
  'other',
] as const;
export type VenueType = (typeof VENUE_TYPES)[number];

export const VENUE_TYPE_LABELS: Readonly<Record<VenueType, string>> = {
  gallery: 'Gallery',
  museum: 'Museum',
  art_center: 'Art centre',
  foundation: 'Foundation',
  project_space: 'Project space',
  art_fair: 'Art fair',
  public_space: 'Public space',
  studio: 'Studio',
  other: 'Other',
};

export interface VenueAddress {
  street: string;
  postalCode: string;
  city: string;
  country: string;
}

export interface VenueLink {
  label: string;
  url: string;
}

export interface VenueContact {
  name: string;
  role: string;
  email: string;
  phone: string;
}

export interface VenuePublic {
  /** A type this version does not know is kept as it is. */
  type: VenueType | (string & {});
  name: string;
  otherNames: string[];
  address: VenueAddress;
  email: string;
  phone: string;
  hours: string;
  links: VenueLink[];
  description: string;
}

/** Never published or shared unless somebody explicitly selects it. */
export interface VenuePrivate {
  contacts: VenueContact[];
  notes: string;
  /** Permanent `ev_` ids of the events held here. */
  eventIds: string[];
}

/**
 * A gallery representing an artist. Held only in the gallery's record, and it gives no access to anything of
 * the artist's. An ended one stays, with its end date.
 */
export interface Representation {
  /** `rep_<uuid>`; empty for an entry that has not been saved yet. */
  id: string;
  personId: string;
  /** A year, month or day; empty when not known. */
  from: string;
  /** Empty while it goes on. */
  to: string;
  /** False unless somebody marks it public. */
  public: boolean;
}

export interface VenueDetails {
  public: VenuePublic;
  private: VenuePrivate;
  /** Left as they are when not given. */
  representations?: Representation[];
}

export interface VenueRecord extends EntityEnvelope, VenueDetails {
  kind: 'venue';
}

export interface StoredVenue {
  record: VenueRecord;
  /** Changes whenever the file changes. Send it back when saving or deleting. */
  token: string;
  /** Saved by a newer TEKA. */
  readOnly: boolean;
}

export interface VenueRecordList {
  venues: StoredVenue[];
  /** Plain sentences about files that were not read. */
  problems: string[];
}

export type VenueReply<T> = { ok: true; value: T } | { ok: false; message: string };

const comparableName = (name: string): string =>
  name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();

/** Records called what an event calls its venue. Only ever offered to the person, never linked by itself. */
export function venuesNamed(venues: readonly StoredVenue[], name: string): StoredVenue[] {
  const wanted = comparableName(name);
  if (!wanted) return [];
  return venues.filter(({ record }) =>
    [record.public.name, ...record.public.otherNames].some((n) => comparableName(n) === wanted),
  );
}

export function emptyVenueDetails(): VenueDetails {
  return {
    public: {
      type: 'gallery',
      name: '',
      otherNames: [],
      address: { street: '', postalCode: '', city: '', country: '' },
      email: '',
      phone: '',
      hours: '',
      links: [],
      description: '',
    },
    private: { contacts: [], notes: '', eventIds: [] },
  };
}

export interface PersonPublic {
  name: string;
  professions: string[];
  links: VenueLink[];
  bio: string;
}

export interface PersonPrivate {
  contacts: VenueContact[];
  notes: string;
}

export interface PersonDetails {
  public: PersonPublic;
  private: PersonPrivate;
}

export interface PersonRecord extends EntityEnvelope, PersonDetails {
  kind: 'person';
}

export interface StoredPerson {
  record: PersonRecord;
  token: string;
  readOnly: boolean;
}

export interface PersonRecordList {
  people: StoredPerson[];
  problems: string[];
}

export function emptyPersonDetails(): PersonDetails {
  return {
    public: { name: '', professions: [], links: [], bio: '' },
    private: { contacts: [], notes: '' },
  };
}
