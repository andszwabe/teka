import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TekaApi } from '../../src/shared/ipc';

declare const window: { teka: TekaApi };

const electronMock = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  return {
    ipcMain: {
      handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
        handlers.set(channel, fn);
      },
    },
    ipcRenderer: {
      invoke: async (channel: string, ...args: unknown[]) => {
        const handler = handlers.get(channel);
        if (!handler) throw new Error(`No IPC handler registered for channel: ${channel}`);
        return await handler({}, ...args);
      },
      on: () => {},
      removeListener: () => {},
    },
    contextBridge: {
      exposeInMainWorld: (key: string, api: unknown) => {
        const globalWithWindow = globalThis as unknown as { window?: Record<string, unknown> };
        globalWithWindow.window ??= {};
        globalWithWindow.window[key] = api;
      },
    },
    dialog: {},
    shell: {},
  };
});

vi.mock('electron', () => electronMock);

import { ArchiveService } from '../../src/core/archive-service';
import { isPermanentEventId, mintEventId } from '../../src/core/db/entity-identity';
import { summarizeEventFields } from '../../src/core/events/event-fields';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { normalizeIsoDate } from '../../src/core/metadata/reader';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { registerIpcHandlers } from '../../src/electron/ipc-handlers';
import '../../src/electron/preload';
import {
  eventCorrectionFromFields,
  eventFieldsProblem,
  mostCommonDate,
  withOpeningDate,
  type EventCorrection,
  type EventFields,
} from '../../src/shared/event-fields';
import type { DualLayerMetadata, RecordDisagreement } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

/** The file holds an ISO date; ExifTool prints XMP dates with colons (`2026:03:01`). */
const openingDateOf = (tags: Record<string, unknown>): string | null =>
  normalizeIsoDate(String(tags['XMP-teka:EventOpen']));

const FIELDS: EventFields = {
  title: 'Quiet Room',
  kind: 'gallery',
  year: '2026',
  yearFromFolder: false,
  openingDate: '2026-03-01',
  closingDate: '',
  venue: 'Example Gallery',
  city: 'Brussels',
  country: 'Belgium',
  curators: [],
  textAuthors: [],
};

function dates(...counts: Array<[string, number]>): RecordDisagreement {
  return {
    entityType: 'event',
    entityId: 'ev-1',
    field: 'openingDate',
    values: counts.map(([value, count]) => ({
      value,
      files: Array.from({ length: count }, (_, i) => `${value}_${i}.jpg`),
    })),
  };
}

describe('event fields (pure)', () => {
  it('offers the date most photos have, and none on a tie or for another field', () => {
    expect(mostCommonDate(dates(['2026-04-01', 1], ['2026-03-01', 2]))).toEqual({
      field: 'openingDate',
      value: '2026-03-01',
      fileCount: 2,
      totalCount: 3,
    });
    expect(mostCommonDate(dates(['2026-04-01', 2], ['2026-03-01', 2]))).toBeNull();
    expect(mostCommonDate({ ...dates(['A', 2], ['B', 1]), field: 'curator' })).toBeNull();
    expect(mostCommonDate({ ...dates(['A', 2], ['B', 1]), entityType: 'artwork' })).toBeNull();
  });

  it('moves the year with the opening date and keeps it when the date is cleared', () => {
    expect(withOpeningDate(FIELDS, '2019-05-02').year).toBe('2019');
    expect(withOpeningDate(FIELDS, '')).toMatchObject({ openingDate: '', year: '2026' });
  });

  it('does not write a year that is only the name of a folder, unless it is changed', () => {
    const guessed = { ...FIELDS, yearFromFolder: true };
    expect(eventCorrectionFromFields(guessed, guessed)).not.toHaveProperty('year');
    expect(eventCorrectionFromFields(guessed, { ...guessed, year: '2019' }).year).toBe('2019');
    expect(eventCorrectionFromFields(FIELDS, FIELDS).year).toBe('2026');
  });

  it('accepts an empty date and refuses an empty name', () => {
    expect(eventFieldsProblem({ ...FIELDS, openingDate: '', year: '' })).toBeNull();
    expect(eventFieldsProblem({ ...FIELDS, title: ' ' })).toMatch(/name/);
  });

  it('shows the value most photos have and fills in from the index only what no photo says', () => {
    const photo = (openingDate: string | null) =>
      ({ eventTitle: 'Quiet Room', openingDate, curator: null }) as unknown as DualLayerMetadata;
    const fields = summarizeEventFields({ title: 'quiet-room', year: '2026', venue: null }, [
      photo('2026-04-01'),
      photo('2026-03-01'),
      photo('2026-03-01'),
      photo(null),
    ]);
    expect(fields).toMatchObject({
      title: 'Quiet Room',
      openingDate: '2026-03-01',
      year: '2026',
      yearFromFolder: true,
      venue: '',
    });
  });
});

describe('Edit event through IPC, on a real vault', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-event-edit-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  async function openVault(
    name: string,
    photos: Array<{ file: string; tags: string[] }>,
  ): Promise<{ svc: ArchiveService; files: string[] }> {
    const root = path.join(tmpRoot, name, 'vault');
    const files: string[] = [];
    for (const [index, photo] of photos.entries()) {
      const target = path.join(root, photo.file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const source = path.join(tmpRoot, name, `source-${index}.jpg`);
      fs.writeFileSync(source, await makeJpegBuffer(120, 90, { r: 40 + index * 50, g: 90, b: 160 }));
      await engine.writeMetadataToStaging(source, target, ['-codedcharacterset=utf8', ...photo.tags]);
      files.push(target);
    }
    const svc = new ArchiveService(
      createDefaultPlatformAdapter({
        cacheBaseDirOverride: path.join(tmpRoot, name, 'cache'),
        configBaseDirOverride: path.join(tmpRoot, name, 'config'),
      }),
      engine,
    );
    await svc.openArchive(root);
    registerIpcHandlers(svc, () => null);
    return { svc, files };
  }

  const eventTags = (id: string, opening: string, ...more: string[]): string[] => [
    '-XMP-iptcExt:Event=Quiet Room',
    `-XMP-teka:EventID=${id}`,
    '-XMP-teka:EventYear=2026',
    `-XMP-teka:EventOpen=${opening}`,
    ...more,
  ];

  it('updates every photo at once, artworks included; an Other stays Other; no file is renamed', async () => {
    const id = mintEventId();
    const { svc, files } = await openVault('all', [
      {
        file: '2026/26_quiet-room/26_quiet-room_install_01.jpg',
        tags: eventTags(id, '2026-03-01', '-XMP-teka:AssetType=view'),
      },
      {
        file: '2026/26_example-work/26_example-work_web_01.jpg',
        tags: eventTags(id, '2026-03-01', '-XMP-teka:AssetType=artwork'),
      },
      {
        file: '2026/26_quiet-room/other/26_quiet-room_other_01.jpg',
        tags: eventTags(id, '2026-04-01'),
      },
    ]);
    try {
      const before = await window.teka.getEventFields(id);
      if (!before) throw new Error('Expected the event');
      expect(before.openingDate).toBe('2026-03-01');

      const after: EventFields = {
        ...withOpeningDate(before, '2019-05-02'),
        title: 'Loud Room',
        venue: 'Example Gallery',
        curators: ['Marcel Broodthaers'],
        textAuthors: ['Marcel Broodthaers'],
      };
      const reply = await window.teka.correctEvent(id, eventCorrectionFromFields(before, after));
      expect(reply).toEqual({ ok: true, eventId: id, updatedFiles: 3 });

      for (const file of files) {
        expect(fs.existsSync(file)).toBe(true);
        const tags = await engine.readRawTags(file);
        expect(tags['XMP-iptcExt:Event']).toBe('Loud Room');
        expect(String(tags['XMP-teka:EventYear'])).toBe('2019');
        expect(openingDateOf(tags)).toBe('2019-05-02');
      }
      expect((await engine.readRawTags(files[2]))['XMP-teka:AssetType']).toBe('other');
      expect(await window.teka.getEventFields(id)).toMatchObject({
        title: 'Loud Room',
        venue: 'Example Gallery',
        curators: ['Marcel Broodthaers'],
        textAuthors: ['Marcel Broodthaers'],
      });
    } finally {
      await svc.close();
    }
  }, 60_000);

  it('settles a date disagreement with the most common date', async () => {
    const id = mintEventId();
    const photo = (n: number, opening: string) => ({
      file: `2026/26_quiet-room/26_quiet-room_install_0${n}.jpg`,
      tags: eventTags(id, opening, '-XMP-teka:AssetType=view'),
    });
    const { svc, files } = await openVault('disagree', [
      photo(1, '2026-03-01'),
      photo(2, '2026-04-01'),
      photo(3, '2026-03-01'),
    ]);
    try {
      const filter = { entityType: 'event' as const, entityId: id };
      const [item] = await window.teka.listDisagreements(filter);
      const date = mostCommonDate(item);
      expect(date?.value).toBe('2026-03-01');
      const reply = await window.teka.correctEvent(id, { [date!.field]: date!.value });
      expect(reply.ok).toBe(true);
      expect(await window.teka.listDisagreements(filter)).toEqual([]);
      for (const file of files) {
        expect(openingDateOf(await engine.readRawTags(file))).toBe('2026-03-01');
      }
    } finally {
      await svc.close();
    }
  }, 60_000);

  it('confirms a guessed event when it is saved unchanged', async () => {
    const { svc } = await openVault('guessed', [
      {
        file: '2026/26_example-gallery_quiet-room/other/26_quiet-room_other_01.jpg',
        tags: ['-XMP-iptcExt:Event=Quiet Room', '-XMP-teka:EventYear=2026'],
      },
    ]);
    try {
      const [event] = await window.teka.listEvents();
      const fields = await window.teka.getEventFields(event.eventId);
      if (!fields) throw new Error('Expected the event');
      const reply = await window.teka.correctEvent(
        event.eventId,
        eventCorrectionFromFields(fields, fields),
      );
      if (!reply.ok) throw new Error(reply.message);
      expect(isPermanentEventId(reply.eventId)).toBe(true);
      const confirmed = (await window.teka.listEvents()).find((e) => e.eventId === reply.eventId);
      expect(confirmed?.unconfirmed ?? false).toBe(false);

      // The window follows the event through undo and redo: one id is live at a time.
      expect((await window.teka.undoMetadataSave()).ok).toBe(true);
      expect(await window.teka.listEventDetail(reply.eventId)).toBeNull();
      expect(await window.teka.listEventDetail(event.eventId)).not.toBeNull();
      expect((await window.teka.redoMetadataSave()).ok).toBe(true);
      expect(await window.teka.listEventDetail(reply.eventId)).not.toBeNull();
      expect(await window.teka.listEventDetail(event.eventId)).toBeNull();
    } finally {
      await svc.close();
    }
  }, 60_000);

  it('answers a refusal in plain words and rejects malformed corrections', async () => {
    const id = mintEventId();
    const { svc } = await openVault('refuse', [
      {
        file: '2026/26_quiet-room/26_quiet-room_install_01.jpg',
        tags: eventTags(id, '2026-03-01', '-XMP-teka:AssetType=view'),
      },
    ]);
    try {
      expect(await window.teka.correctEvent(id, { title: '' })).toEqual({
        ok: false,
        message: 'Give the event a name.',
        files: [],
      });
      await expect(
        window.teka.correctEvent(id, 'bad' as unknown as EventCorrection),
      ).rejects.toThrow(/correction must be an object/);
      await expect(
        window.teka.correctEvent(id, { venue: 4 } as unknown as EventCorrection),
      ).rejects.toThrow(/correction\.venue/);
    } finally {
      await svc.close();
    }
  }, 60_000);
});
