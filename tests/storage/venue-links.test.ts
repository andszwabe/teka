import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createVenue,
  linkEventVenue,
  readVenues,
  saveVenue,
} from '../../src/core/entities/venue-store';
import { emptyVenueDetails, venuesNamed, type VenueDetails } from '../../src/shared/entities';

const VAULT_ID = '00000000-0000-4000-8000-000000000001';
const EVENT = 'ev_00000000-0000-4000-8000-0000000000aa';

function details(name = 'Example Gallery'): VenueDetails {
  const next = emptyVenueDetails();
  next.public.name = name;
  return next;
}

describe('linking events to venues (F-026)', () => {
  let vault: string;
  const held = () =>
    readVenues(vault)
      .venues.filter((v) => v.record.private.eventIds.includes(EVENT))
      .map((v) => v.record.id);
  const make = (name?: string) => createVenue(vault, VAULT_ID, details(name));

  beforeEach(() => {
    vault = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-venue-links-'));
  });

  afterEach(() => {
    fs.rmSync(vault, { recursive: true, force: true });
  });

  it('keeps one venue per event, and unlinking keeps the records and their history', () => {
    const first = make('First');
    const second = make('Second');
    linkEventVenue(vault, EVENT, first.record.id);
    linkEventVenue(vault, EVENT, second.record.id);
    expect(held()).toEqual([second.record.id]);

    linkEventVenue(vault, EVENT, null);
    expect(held()).toEqual([]);
    const after = readVenues(vault).venues.map((v) => v.record);
    expect(after.map((r) => [r.public, r.revision])).toEqual(
      [first, second].map((v) => [v.record.public, v.record.revision]),
    );
  });

  it('refuses a second venue through an ordinary save', () => {
    const first = make('First');
    const second = make('Second');
    linkEventVenue(vault, EVENT, first.record.id);
    const next = details('Second');
    next.private.eventIds = [EVENT];
    expect(() => saveVenue(vault, second.record.id, next, second.token)).toThrow(/First/);
    expect(() => createVenue(vault, VAULT_ID, next)).toThrow(/already linked/);
    expect(held()).toEqual([first.record.id]);
  });

  it('asks for a saved event and a venue that exists', () => {
    const { record } = make();
    expect(() => linkEventVenue(vault, 'title|1968|venue', record.id)).toThrow(/Save the event/);
    expect(() =>
      linkEventVenue(vault, EVENT, 'ven_00000000-0000-4000-8000-0000000000bb'),
    ).toThrow(/could not be found/);
    expect(held()).toEqual([]);
  });

  it('only suggests by name', () => {
    make();
    make();
    const { venues } = readVenues(vault);
    expect(venuesNamed(venues, '  example   GALLERY ')).toHaveLength(2);
    expect(venuesNamed(venues, '')).toEqual([]);
    expect(held()).toEqual([]);
  });
});
