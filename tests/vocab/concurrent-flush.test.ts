import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  RECENT_FIELD_CAP,
  VaultVocabularyService,
  resolveVaultStatePath,
  type VaultStateFile,
} from '../../src/core/vocab/vault-vocabulary';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

describe('S-3: a vocabulary flush never reverts newer defaults or recents on disk', () => {
  let vaultDir: string;
  let services: VaultVocabularyService[];

  const readState = (): VaultStateFile =>
    JSON.parse(fs.readFileSync(resolveVaultStatePath(vaultDir), 'utf8')) as VaultStateFile;

  // The debounce is long enough that only explicit flushes write.
  const open = (): VaultVocabularyService => {
    const service = new VaultVocabularyService({ debounceMs: 60_000 });
    service.openVault(vaultDir);
    services.push(service);
    return service;
  };

  beforeEach(() => {
    vaultDir = createTempDir('teka-concurrent-flush-');
    services = [];
    const seed = open();
    seed.setDefaults({
      defaultMedia: ['oil on canvas'],
      defaultTypes: ['painting'],
      creditTemplate: 'old credit',
    });
    seed.recordCommittedValues([{ field: 'venue', value: 'Old Venue' }]);
    seed.flushSync();
  });

  afterEach(() => {
    for (const service of services) service.closeVault();
    cleanupTempDir(vaultDir);
  });

  it('keeps the defaults and recents instance B wrote while applying the default instance A changed', () => {
    const a = open();
    const b = open();

    b.setDefaults({ creditTemplate: 'new credit', requiredFields: ['title'] });
    b.recordCommittedValues([
      { field: 'venue', value: 'Example Gallery' },
      { field: 'city', value: 'Brussels' },
    ]);
    b.flushSync();

    a.setDefaults({ defaultMedia: ['ink on paper'] });
    expect(a.flushSync()).toBe(true);

    const disk = readState();
    expect(disk.defaults).toEqual({
      defaultMedia: ['ink on paper'],
      defaultTypes: ['painting'],
      creditTemplate: 'new credit',
      requiredFields: ['title'],
      viewKinds: [],
    });
    expect(disk.recent).toEqual({ venue: ['Example Gallery', 'Old Venue'], city: ['Brussels'] });

    // A now shows the merged state, and a later flush does not re-apply its old change.
    expect(a.getDefaults()).toEqual(disk.defaults);
    expect(a.getRecent()).toEqual(disk.recent);
    b.setDefaults({ defaultMedia: ['bronze'] });
    b.flushSync();
    a.recordCommittedValues([{ field: 'city', value: 'Antwerp' }]);
    a.flushSync();
    expect(readState().defaults.defaultMedia).toEqual(['bronze']);
  });

  it('ignores unchanged keys in a group save, and still applies a cleared default', () => {
    const a = open();
    const b = open();
    b.setDefaults({ creditTemplate: 'new credit' });
    b.flushSync();

    // Saving the artist profile sends every key, including the ones that did not change.
    a.setDefaults({
      defaultMedia: ['oil on canvas'],
      defaultTypes: [],
      creditTemplate: 'old credit',
    });
    a.flushSync();

    expect(readState().defaults).toMatchObject({
      defaultMedia: ['oil on canvas'],
      defaultTypes: [],
      creditTemplate: 'new credit',
    });
  });

  it('puts recents added here in front of the disk list, without duplicates and within the cap', () => {
    const a = open();
    const b = open();
    const fromB = Array.from({ length: RECENT_FIELD_CAP }, (_, i) => `B ${i}`);
    b.recordCommittedValues(fromB.map((value) => ({ field: 'venue', value })));
    b.flushSync();

    a.recordCommittedValues([
      { field: 'venue', value: 'A 1' },
      { field: 'venue', value: 'B 5' },
    ]);
    a.flushSync();

    const venues = readState().recent.venue;
    expect(venues.slice(0, 3)).toEqual(['B 5', 'A 1', `B ${RECENT_FIELD_CAP - 1}`]);
    expect(venues.filter((v) => v === 'B 5')).toHaveLength(1);
    expect(venues).toHaveLength(RECENT_FIELD_CAP);
  });

  it('keeps max-merging vocabulary counts', () => {
    const a = open();
    const b = open();
    b.recordCommittedValues([
      { field: 'venue', value: 'Old Venue' },
      { field: 'venue', value: 'Old Venue' },
    ]);
    b.flushSync();
    a.recordCommittedValues([{ field: 'venue', value: 'Old Venue' }]);
    a.flushSync();

    // Seeded at 1: B reached 3, A reached 2.
    expect(readState().vocabulary.venue.find((e) => e.value === 'Old Venue')?.count).toBe(3);
  });

  it.each(['missing', 'corrupt'])('falls back to the state in memory when the file is %s', (kind) => {
    const a = open();
    const statePath = resolveVaultStatePath(vaultDir);
    if (kind === 'missing') fs.rmSync(statePath);
    else fs.writeFileSync(statePath, '{ not json', 'utf8');

    a.setDefaults({ requiredFields: ['title'] });
    a.flushSync();

    const disk = readState();
    expect(disk.defaults).toMatchObject({
      defaultMedia: ['oil on canvas'],
      creditTemplate: 'old credit',
      requiredFields: ['title'],
    });
    expect(disk.recent.venue).toEqual(['Old Venue']);
    expect(fs.readdirSync(path.dirname(statePath)).some((n) => n.includes('.corrupt-'))).toBe(
      kind === 'corrupt',
    );
  });
});
