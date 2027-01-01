import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createPerson,
  deletePerson,
  readPeople,
  savePerson,
} from '../../src/core/entities/person-store';
import {
  createVenue,
  entitiesDir,
  readVenues,
  saveVenue,
} from '../../src/core/entities/venue-store';
import {
  emptyPersonDetails,
  emptyVenueDetails,
  type PersonDetails,
  type Representation,
  type VenueDetails,
} from '../../src/shared/entities';

const VAULT_ID = '00000000-0000-4000-8000-000000000001';

function person(name = 'Alex Novak'): PersonDetails {
  const next = emptyPersonDetails();
  next.public.name = name;
  return next;
}

function gallery(representations?: Representation[]): VenueDetails {
  const next = emptyVenueDetails();
  next.public.name = 'Example Gallery';
  return { ...next, representations };
}

const entry = (personId: string, patch: Partial<Representation> = {}): Representation => ({
  id: '',
  personId,
  from: '1968',
  to: '',
  public: false,
  ...patch,
});

describe('people and represented artists (F-025)', () => {
  let vault: string;
  const fileOf = (id: string) => path.join(entitiesDir(vault), `${id}.json`);
  const json = (id: string) => JSON.parse(fs.readFileSync(fileOf(id), 'utf8'));
  const add = (name?: string) => createPerson(vault, VAULT_ID, person(name));

  beforeEach(() => {
    vault = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-people-'));
  });

  afterEach(() => {
    fs.rmSync(vault, { recursive: true, force: true });
  });

  it('keeps two people with one name apart, and the relation through a rename', () => {
    const first = add();
    const second = add();
    expect(first.record.id).toMatch(/^per_/);
    expect(second.record.id).not.toBe(first.record.id);
    expect(readPeople(vault).people).toHaveLength(2);

    const venue = createVenue(vault, VAULT_ID, gallery([entry(first.record.id)]));
    savePerson(vault, first.record.id, person('Alex Novak-Example'), first.token);

    const [stored] = readVenues(vault).venues;
    expect(stored.record.representations).toEqual(venue.record.representations);
    expect(stored.record.representations![0].personId).toBe(first.record.id);
    expect(json(second.record.id).public.name).toBe('Alex Novak');
  });

  it('makes new entries private, and keeps an ended one as history', () => {
    const { record } = add();
    const bare = { personId: record.id } as Representation;
    const created = createVenue(vault, VAULT_ID, gallery([bare]));
    const [made] = created.record.representations!;
    expect(made.id).toMatch(/^rep_/);
    expect(made.public).toBe(false);

    const ended = saveVenue(
      vault,
      created.record.id,
      gallery([{ ...made, from: '1968', to: '1972' }]),
      created.token,
    );
    // Saving without the list leaves it alone.
    saveVenue(vault, created.record.id, gallery(), ended.token);
    expect(json(created.record.id).representations).toEqual([
      { ...made, from: '1968', to: '1972' },
    ]);
  });

  it('changes the revision only for public changes', () => {
    const first = add();
    const notes = person();
    notes.private.notes = 'Synthetic note';
    const quiet = savePerson(vault, first.record.id, notes, first.token);
    expect(quiet.record.revision).toBe(first.record.revision);
    expect(quiet.record.ancestors).toEqual([]);
    expect(quiet.token).not.toBe(first.token);
    const loud = savePerson(vault, first.record.id, person('Renamed'), quiet.token);
    expect(loud.record.ancestors).toEqual([first.record.revision]);

    const venue = createVenue(vault, VAULT_ID, gallery());
    const hidden = saveVenue(
      vault,
      venue.record.id,
      gallery([entry(first.record.id)]),
      venue.token,
    );
    expect(hidden.record.revision).toBe(venue.record.revision);
    const [made] = hidden.record.representations!;
    const shown = saveVenue(
      vault,
      venue.record.id,
      gallery([{ ...made, public: true }]),
      hidden.token,
    );
    expect(shown.record.revision).not.toBe(venue.record.revision);
    const removed = saveVenue(vault, venue.record.id, gallery([]), shown.token);
    expect(removed.record.revision).not.toBe(shown.record.revision);
  });

  it('keeps keys it does not know', () => {
    const { record } = add();
    const venue = createVenue(vault, VAULT_ID, gallery([entry(record.id)]));
    const raw = json(record.id);
    raw.later = 1;
    raw.public.later = 2;
    fs.writeFileSync(fileOf(record.id), JSON.stringify(raw));
    const rawVenue = json(venue.record.id);
    rawVenue.representations[0].later = 3;
    fs.writeFileSync(fileOf(venue.record.id), JSON.stringify(rawVenue));

    const [current] = readPeople(vault).people;
    savePerson(vault, record.id, person('Renamed'), current.token);
    expect(json(record.id)).toMatchObject({ later: 1, public: { later: 2, name: 'Renamed' } });

    const [currentVenue] = readVenues(vault).venues;
    const [made] = venue.record.representations!;
    saveVenue(vault, venue.record.id, gallery([made]), currentVenue.token);
    expect(json(venue.record.id).representations[0].later).toBe(3);
  });

  it('refuses unknown people, bad dates and non-galleries', () => {
    const { record } = add();
    const save = (details: VenueDetails) => () => createVenue(vault, VAULT_ID, details);
    expect(save(gallery([entry('Alex Novak')]))).toThrow(/could not be found/);
    expect(save(gallery([entry(record.id, { from: '1968-02-30' })]))).toThrow(/dates/);
    expect(save(gallery([entry(record.id, { to: '1960' })]))).toThrow(/before it starts/);
    const museum = gallery([entry(record.id)]);
    museum.public.type = 'museum';
    expect(save(museum)).toThrow(/Only a gallery/);
    expect(readVenues(vault).venues).toEqual([]);
  });

  it('deletes with a tombstone, but not while a gallery lists the person', () => {
    const first = add();
    const venue = createVenue(vault, VAULT_ID, gallery([entry(first.record.id)]));
    expect(() => deletePerson(vault, first.record.id, first.token)).toThrow(/Example Gallery/);

    saveVenue(vault, venue.record.id, gallery([]), venue.token);
    deletePerson(vault, first.record.id, first.token);
    const tombstone = json(first.record.id);
    expect(tombstone.deletedAt).toEqual(expect.any(String));
    expect(tombstone).not.toHaveProperty('public');
    expect(tombstone).not.toHaveProperty('private');
    expect(readPeople(vault)).toEqual({ people: [], problems: [] });
  });

  it('reports a sync copy once, under its own kind', () => {
    const { record } = add();
    fs.copyFileSync(fileOf(record.id), path.join(entitiesDir(vault), `${record.id} (1).json`));
    expect(readPeople(vault).problems).toHaveLength(1);
    expect(readVenues(vault).problems).toEqual([]);
  });
});
