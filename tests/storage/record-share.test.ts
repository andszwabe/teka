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
import { applyImport, exportVenue, previewImport } from '../../src/core/entities/record-share';
import {
  createVenue,
  entitiesDir,
  readVenues,
  saveVenue,
} from '../../src/core/entities/venue-store';
import { emptyPersonDetails, emptyVenueDetails } from '../../src/shared/entities';
import type { RecordImportChoices } from '../../src/shared/record-share';

const HERE = '00000000-0000-4000-8000-000000000001';

describe('shared venue and people records (F-028)', () => {
  let root: string;
  let mine: string;
  let theirs: string;
  let file: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-share-'));
    mine = path.join(root, 'a');
    theirs = path.join(root, 'b');
    fs.mkdirSync(mine);
    fs.mkdirSync(theirs);
    file = path.join(root, 'shared.json');
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const venueIn = (vault: string) => readVenues(vault).venues[0];
  const personIn = (vault: string) => readPeople(vault).people[0];

  function seed() {
    const planted = {
      notes: 'PLANTED note',
      contacts: [{ name: 'PLANTED', role: 'PLANTED', email: 'PLANTED', phone: 'PLANTED' }],
    };
    const person = emptyPersonDetails();
    person.public.name = 'Marcel Broodthaers';
    person.private = planted;
    const hidden = emptyPersonDetails();
    hidden.public.name = 'PLANTED unlisted artist';
    const shown = createPerson(mine, HERE, person).record;
    const unshown = createPerson(mine, HERE, hidden).record;

    const venue = emptyVenueDetails();
    venue.public.name = 'Example Gallery';
    venue.private = { ...planted, eventIds: ['ev_00000000-0000-4000-8000-0000000000aa'] };
    venue.representations = [
      { id: '', personId: shown.id, from: '1968', to: '', public: true },
      { id: '', personId: unshown.id, from: '1970', to: '', public: false },
    ];
    // A key a newer build might add; it must not travel.
    Object.assign(venue.public, { extra: 'PLANTED unknown key' });
    createVenue(mine, HERE, venue);
  }

  const share = (from: string) => exportVenue(from, venueIn(from).record.id, file);

  const take = (vault: string, choices: RecordImportChoices = {}) =>
    applyImport(vault, file, previewImport(vault, file).stamp, choices);

  const snapshot = (vault: string): string[] => {
    const dir = entitiesDir(vault);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .sort()
      .map((name) => name + fs.readFileSync(path.join(dir, name), 'utf8'));
  };

  const rename = (vault: string, name: string) => {
    const { record, token } = venueIn(vault);
    saveVenue(
      vault,
      record.id,
      { public: { ...record.public, name }, private: record.private },
      token,
    );
  };

  const annotate = (vault: string) => {
    const { record, token } = venueIn(vault);
    saveVenue(
      vault,
      record.id,
      { public: record.public, private: { ...record.private, notes: 'My own note' } },
      token,
    );
  };

  it('leaves private details and unlisted people out of the file', () => {
    seed();
    share(mine);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).not.toContain('PLANTED');
    expect(text).not.toContain('ev_0');
    expect(JSON.parse(text).records).toHaveLength(2);
  });

  it('keeps ids and versions on the way there and back, and a repeat changes nothing', () => {
    seed();
    share(mine);
    expect(previewImport(theirs, file).items.map((i) => i.status)).toEqual(['new', 'new']);
    expect(snapshot(theirs)).toEqual([]);
    expect(take(theirs)).toEqual({ added: 2, updated: 0 });

    const sent = JSON.parse(fs.readFileSync(file, 'utf8')).records;
    for (const field of ['id', 'revision', 'ancestors', 'originVaultId'] as const) {
      expect(venueIn(theirs).record[field]).toEqual(sent[0][field]);
      expect(personIn(theirs).record[field]).toEqual(sent[1][field]);
    }

    const after = snapshot(theirs);
    expect(previewImport(theirs, file).items.map((i) => i.status)).toEqual(['same', 'same']);
    expect(take(theirs)).toEqual({ added: 0, updated: 0 });
    expect(snapshot(theirs)).toEqual(after);

    const original = snapshot(mine);
    share(theirs);
    expect(take(mine)).toEqual({ added: 0, updated: 0 });
    expect(snapshot(mine)).toEqual(original);
  });

  it('previews a later version, applies it and keeps local private details', () => {
    seed();
    share(mine);
    take(theirs);
    annotate(theirs);
    rename(mine, 'Example Gallery North');
    share(mine);

    const [venue] = previewImport(theirs, file).items;
    expect(venue.status).toBe('update');
    expect(venue.changes).toEqual([
      { label: 'Name', mine: 'Example Gallery', theirs: 'Example Gallery North' },
    ]);
    expect(take(theirs)).toEqual({ added: 0, updated: 1 });
    expect(venueIn(theirs).record.public.name).toBe('Example Gallery North');
    expect(venueIn(theirs).record.private.notes).toBe('My own note');
    expect(take(theirs)).toEqual({ added: 0, updated: 0 });
  });

  it('keeps private representations through an update', () => {
    seed();
    share(mine);
    take(theirs);
    const { record, token } = venueIn(theirs);
    const own = emptyPersonDetails();
    own.public.name = 'Example Person';
    const added = createPerson(theirs, HERE, own).record;
    saveVenue(
      theirs,
      record.id,
      {
        public: record.public,
        private: record.private,
        representations: [
          ...record.representations!,
          { id: '', personId: added.id, from: '', to: '', public: false },
        ],
      },
      token,
    );
    rename(mine, 'Example Gallery North');
    share(mine);
    take(theirs);
    expect(venueIn(theirs).record.representations!.map((r) => r.personId)).toContain(added.id);
  });

  it('asks on a conflict: Keep mine writes nothing, Use theirs settles it', () => {
    seed();
    share(mine);
    take(theirs);
    annotate(theirs);
    rename(theirs, 'Their Local Name');
    rename(mine, 'Incoming Name');
    share(mine);

    expect(previewImport(theirs, file).items[0].status).toBe('conflict');
    const before = snapshot(theirs);
    const id = venueIn(theirs).record.id;
    expect(take(theirs)).toEqual({ added: 0, updated: 0 });
    expect(take(theirs, { [id]: 'mine' })).toEqual({ added: 0, updated: 0 });
    expect(snapshot(theirs)).toEqual(before);

    expect(take(theirs, { [id]: 'theirs' })).toEqual({ added: 0, updated: 1 });
    expect(venueIn(theirs).record.public.name).toBe('Incoming Name');
    expect(venueIn(theirs).record.private.notes).toBe('My own note');
    expect(previewImport(theirs, file).items[0].status).toBe('same');
  });

  it('leaves a newer local version alone', () => {
    seed();
    share(mine);
    take(theirs);
    rename(theirs, 'Newer Here');
    expect(previewImport(theirs, file).items[0].status).toBe('older');
    expect(take(theirs)).toEqual({ added: 0, updated: 0 });
  });

  it('does not bring back a deleted person unless asked', () => {
    seed();
    share(mine);
    take(theirs);
    const { record, token } = venueIn(theirs);
    saveVenue(
      theirs,
      record.id,
      { public: record.public, private: record.private, representations: [] },
      token,
    );
    const person = personIn(theirs);
    deletePerson(theirs, person.record.id, person.token);
    // Changed on both sides, so that the venue can be chosen too.
    rename(mine, 'Incoming Name');
    share(mine);
    const before = snapshot(theirs);

    expect(take(theirs)).toEqual({ added: 0, updated: 0 });
    expect(() => take(theirs, { [record.id]: 'theirs' })).toThrow(/whom you deleted here/);
    expect(snapshot(theirs)).toEqual(before);
    take(theirs, { [record.id]: 'theirs', [person.record.id]: 'theirs' });
    expect(personIn(theirs).record.public.name).toBe('Marcel Broodthaers');
  });

  it('refuses when a record changed after the preview', () => {
    seed();
    share(mine);
    take(theirs);
    rename(mine, 'Incoming Name');
    share(mine);
    const { stamp } = previewImport(theirs, file);
    const person = personIn(theirs);
    savePerson(
      theirs,
      person.record.id,
      { public: person.record.public, private: { contacts: [], notes: 'later' } },
      person.token,
    );
    const before = snapshot(theirs);
    expect(() => applyImport(theirs, file, stamp, {})).toThrow(/changed after/);
    expect(snapshot(theirs)).toEqual(before);
  });

  it('changes nothing for a file that is broken, incomplete, newer or too large', () => {
    seed();
    share(mine);
    const good = JSON.parse(fs.readFileSync(file, 'utf8'));
    const [venue, person] = good.records;
    const bad: string[] = [
      'not json',
      '{}',
      JSON.stringify({ ...good, schemaVersion: 2 }),
      JSON.stringify({ ...good, records: [venue] }),
      JSON.stringify({ ...good, records: [person] }),
      JSON.stringify({ ...good, records: [venue, { ...person, id: '../../escape' }] }),
      JSON.stringify({ ...good, records: [venue, { ...person, public: { name: 1 } }] }),
      JSON.stringify({ ...good, records: [venue, person, person] }),
      JSON.stringify(good) + ' '.repeat(2 * 1024 * 1024),
    ];
    for (const text of bad) {
      fs.writeFileSync(file, text);
      expect(() => previewImport(theirs, file)).toThrow(/nothing was changed/);
      expect(() => applyImport(theirs, file, '', {})).toThrow(/nothing was changed/);
    }
    expect(snapshot(theirs)).toEqual([]);
  });
});
