import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createVenue,
  deleteVenue,
  entitiesDir,
  readVenues,
  saveVenue,
} from '../../src/core/entities/venue-store';
import { emptyVenueDetails, type VenueDetails } from '../../src/shared/entities';

const VAULT_ID = '00000000-0000-4000-8000-000000000001';

function details(name = 'Example Gallery'): VenueDetails {
  const next = emptyVenueDetails();
  next.public.name = name;
  next.private.notes = 'Synthetic note';
  return next;
}

describe('venue records (F-024)', () => {
  let vault: string;
  const fileOf = (id: string) => path.join(entitiesDir(vault), `${id}.json`);
  const json = (id: string) => JSON.parse(fs.readFileSync(fileOf(id), 'utf8'));

  beforeEach(() => {
    vault = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-venues-'));
  });

  afterEach(() => {
    fs.rmSync(vault, { recursive: true, force: true });
  });

  it('writes nothing until something is saved', () => {
    expect(readVenues(vault)).toEqual({ venues: [], problems: [] });
    expect(fs.readdirSync(vault)).toEqual([]);
  });

  it('keeps two venues with one name apart, and the id when the type changes', () => {
    const first = createVenue(vault, VAULT_ID, details());
    const second = createVenue(vault, VAULT_ID, details());
    expect(first.record.id).toMatch(/^ven_/);
    expect(second.record.id).not.toBe(first.record.id);
    expect(readVenues(vault).venues).toHaveLength(2);

    const changed = details();
    changed.public.type = 'museum';
    const saved = saveVenue(vault, first.record.id, changed, first.token);
    expect(saved.record.id).toBe(first.record.id);
    expect(saved.record.public.type).toBe('museum');
    expect(saved.record.revision).not.toBe(first.record.revision);
    expect(saved.record.ancestors).toEqual([first.record.revision]);
    expect(saved.record.originVaultId).toBe(VAULT_ID);
  });

  it('keeps keys it does not know', () => {
    const { record } = createVenue(vault, VAULT_ID, details());
    const raw = json(record.id);
    raw.later = 1;
    raw.public.later = 2;
    raw.public.address.later = 3;
    raw.private.later = 4;
    fs.writeFileSync(fileOf(record.id), JSON.stringify(raw));

    const [current] = readVenues(vault).venues;
    saveVenue(vault, record.id, details('Renamed'), current.token);
    expect(json(record.id)).toMatchObject({
      later: 1,
      public: { later: 2, name: 'Renamed', address: { later: 3 } },
      private: { later: 4 },
    });
  });

  it('refuses a stale save or delete', () => {
    const first = createVenue(vault, VAULT_ID, details());
    saveVenue(vault, first.record.id, details('Newer name'), first.token);
    const before = fs.readFileSync(fileOf(first.record.id), 'utf8');
    expect(() => saveVenue(vault, first.record.id, details('Old'), first.token)).toThrow(
      /changed somewhere else/,
    );
    expect(() => deleteVenue(vault, first.record.id, first.token)).toThrow(
      /changed somewhere else/,
    );
    expect(fs.readFileSync(fileOf(first.record.id), 'utf8')).toBe(before);
  });

  it('reports a sync copy and a damaged file, and leaves both', () => {
    const { record, token } = createVenue(vault, VAULT_ID, details());
    const copy = path.join(entitiesDir(vault), `${record.id} (1).json`);
    fs.copyFileSync(fileOf(record.id), copy);
    fs.writeFileSync(fileOf(record.id), '{ broken');

    const list = readVenues(vault);
    expect(list.venues).toEqual([]);
    expect(list.problems).toHaveLength(2);
    expect(() => saveVenue(vault, record.id, details(), token)).toThrow(/damaged/);
    expect(fs.readFileSync(fileOf(record.id), 'utf8')).toBe('{ broken');
    expect(fs.existsSync(copy)).toBe(true);
  });

  it('never overwrites a file from a newer version', () => {
    const { record } = createVenue(vault, VAULT_ID, details());
    fs.writeFileSync(fileOf(record.id), JSON.stringify({ ...json(record.id), schemaVersion: 2 }));
    const before = fs.readFileSync(fileOf(record.id), 'utf8');

    const [newer] = readVenues(vault).venues;
    expect(newer.readOnly).toBe(true);
    expect(() => saveVenue(vault, record.id, details(), newer.token)).toThrow(/newer TEKA/);
    expect(() => deleteVenue(vault, record.id, newer.token)).toThrow(/newer TEKA/);
    expect(fs.readFileSync(fileOf(record.id), 'utf8')).toBe(before);
  });

  it('leaves a tombstone with the version and no contents', () => {
    const first = createVenue(vault, VAULT_ID, details());
    deleteVenue(vault, first.record.id, first.token);

    const tombstone = json(first.record.id);
    expect(tombstone.deletedAt).toEqual(expect.any(String));
    expect(tombstone.ancestors).toEqual([first.record.revision]);
    expect(tombstone).not.toHaveProperty('public');
    expect(tombstone).not.toHaveProperty('private');
    expect(readVenues(vault)).toEqual({ venues: [], problems: [] });
  });

  it('asks for a name and links only permanent event ids', () => {
    expect(() => createVenue(vault, VAULT_ID, details('  '))).toThrow(/name/);
    const bad = details();
    bad.private.eventIds = ['a show|2025|somewhere'];
    expect(() => createVenue(vault, VAULT_ID, bad)).toThrow(/cannot be linked/);
    expect(() => saveVenue(vault, '../vault', details(), '')).toThrow(/could not be found/);
    expect(fs.readdirSync(vault)).toEqual([]);
  });
});
