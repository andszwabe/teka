import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArchiveService, WRITING_METHODS } from '../../src/core/archive-service';
import { exhibitionsDir } from '../../src/core/exhibitions/store';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { PlatformAdapter } from '../../src/core/platform/types';
import { emptyExhibitionDetails, type ExhibitionDetails } from '../../src/shared/exhibitions';

const details = (patch: Partial<ExhibitionDetails> = {}): ExhibitionDetails => ({
  ...emptyExhibitionDetails(),
  title: 'Example Exhibition',
  venue: 'Example Gallery',
  ...patch,
});

const sha = (file: string): string =>
  crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

describe('curator exhibitions (F-020)', () => {
  let tmp: string;
  let vault: string;
  let photo: string;
  let service: ArchiveService;

  function newService(): ArchiveService {
    const base = createDefaultPlatformAdapter();
    const platform: PlatformAdapter = Object.assign(Object.create(base), {
      getCacheBaseDir: () => path.join(tmp, 'cache'),
      getDataBaseDir: () => path.join(tmp, 'data'),
      getConfigBaseDir: () => path.join(tmp, 'config'),
    });
    return new ArchiveService(platform);
  }

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-exhibitions-'));
    vault = path.join(tmp, 'curator');
    const work = path.join(vault, '2025', 'study_40x30cm');
    fs.mkdirSync(work, { recursive: true });
    photo = path.join(work, 'study_40x30cm_web.jpg');
    await sharp({ create: { width: 64, height: 48, channels: 3, background: '#808080' } })
      .jpeg()
      .toFile(photo);
    service = newService();
    await service.openArchive(vault);
  });

  afterEach(async () => {
    await service.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const recordPath = (eventId: string): string =>
    path.join(exhibitionsDir(vault), `${eventId}.json`);
  const only = () => service.listExhibitions().exhibitions[0];

  it('keeps an exhibition without photos when the index is deleted and rebuilt', async () => {
    const saved = await service.createExhibition(details());
    expect(saved.record.eventId).toMatch(/^ev_[0-9a-f-]{36}$/);
    await service.close();
    fs.rmSync(path.join(tmp, 'data'), { recursive: true, force: true });
    fs.rmSync(path.join(tmp, 'cache'), { recursive: true, force: true });

    service = newService();
    await service.openArchive(vault);

    expect(only().record).toEqual(saved.record);
    expect(only().installationPhotos).toEqual([]);
    expect(fs.readdirSync(exhibitionsDir(vault))).toEqual([`${saved.record.eventId}.json`]);
  });

  it('never merges two exhibitions, or an exhibition and an event, by title', async () => {
    const first = await service.createExhibition(details());
    const second = await service.createExhibition(details());

    expect(second.record.eventId).not.toBe(first.record.eventId);
    expect(service.listExhibitions().exhibitions).toHaveLength(2);
    expect(service.listEvents()).toEqual([]);
  });

  it('edits, refuses a change made elsewhere, keeps unknown fields, and deletes', async () => {
    const created = await service.createExhibition(details());
    const { eventId } = created.record;
    const onDisk = JSON.parse(fs.readFileSync(recordPath(eventId), 'utf8'));
    fs.writeFileSync(recordPath(eventId), JSON.stringify({ ...onDisk, laterField: { a: 1 } }));

    await expect(
      service.saveExhibition(eventId, details({ title: 'Mine' }), created.revision),
    ).rejects.toThrow('changed somewhere else');
    await expect(service.deleteExhibition(eventId, created.revision)).rejects.toThrow(
      'changed somewhere else',
    );
    expect(only().record.title).toBe('Example Exhibition');

    await service.saveExhibition(eventId, details({ title: 'Renamed' }), only().revision);
    expect(JSON.parse(fs.readFileSync(recordPath(eventId), 'utf8'))).toMatchObject({
      title: 'Renamed',
      laterField: { a: 1 },
    });

    await service.deleteExhibition(eventId, only().revision);
    expect(service.listExhibitions().exhibitions).toEqual([]);
  });

  it('refuses unusable details and leaves damaged or copied files alone', async () => {
    await expect(service.createExhibition(details({ title: '  ' }))).rejects.toThrow('title');
    await expect(
      service.createExhibition(details({ startDate: '2025-05-02', endDate: '2025-05-01' })),
    ).rejects.toThrow('before');
    await expect(service.createExhibition(details({ startDate: '2025-02-30' }))).rejects.toThrow(
      'dates',
    );
    await expect(service.createExhibition(details(), '../../outside')).rejects.toThrow();

    const { record } = await service.createExhibition(details());
    fs.writeFileSync(recordPath(record.eventId), '{ broken');
    fs.writeFileSync(path.join(exhibitionsDir(vault), `${record.eventId} (1).json`), '{}');

    const list = service.listExhibitions();
    expect(list.exhibitions).toEqual([]);
    expect(list.problems).toHaveLength(2);
    expect(fs.readFileSync(recordPath(record.eventId), 'utf8')).toBe('{ broken');
  });

  it('does not change a record written by a newer TEKA', async () => {
    const created = await service.createExhibition(details());
    const file = recordPath(created.record.eventId);
    fs.writeFileSync(file, JSON.stringify({ ...created.record, schemaVersion: 2 }));

    expect(only().readOnly).toBe(true);
    await expect(
      service.saveExhibition(created.record.eventId, details(), only().revision),
    ).rejects.toThrow('newer TEKA');
  });

  it('attaches shots, artists and PDF pages without touching photos, and shows what is missing', async () => {
    const pdf = path.join(vault, 'catalogue.pdf');
    fs.writeFileSync(pdf, '%PDF-1.4 synthetic');
    const outside = path.join(tmp, 'outside.pdf');
    fs.writeFileSync(outside, '%PDF-1.4 synthetic');
    expect(() => service.describeExhibitionPdfPage(outside, 1)).toThrow('not in this vault');
    const before = sha(photo);
    const [shot] = service.listExhibitionChoices().shots;

    await service.createExhibition(
      details({
        artists: [{ name: 'Marcel Broodthaers' }],
        attachments: [
          { kind: 'shot', label: shot.label, photos: shot.photos },
          service.describeExhibitionPdfPage(pdf, 3),
        ],
      }),
    );
    expect(only().attachmentStates.map((s) => s.found)).toEqual([true, true]);
    expect(sha(photo)).toBe(before);

    await service.close();
    fs.rmSync(photo);
    fs.rmSync(pdf);
    service = newService();
    await service.openArchive(vault);

    expect(only().record.attachments).toHaveLength(2);
    expect(only().attachmentStates.map((s) => s.found)).toEqual([false, false]);
  });

  it('shows installation photos by event id, never from a same-titled event', async () => {
    const other = path.join(vault, '2025', 'other_40x30cm', 'other_40x30cm_web.jpg');
    fs.mkdirSync(path.dirname(other), { recursive: true });
    await sharp({ create: { width: 48, height: 64, channels: 3, background: '#404040' } })
      .jpeg()
      .toFile(other);
    await service.close();
    service = newService();
    await service.openArchive(vault);

    // Same title, two events: only the venue tells them apart.
    for (const [file, venue] of [
      [photo, 'Example Gallery'],
      [other, 'Example Museum'],
    ]) {
      const stack = service
        .listStacks({})
        .find((s) => s.files.some((f) => f.fileNameNfc === path.basename(file)))!;
      const saved = await service.saveMetadataCommand({
        items: [
          {
            shotKey: stack.shotKey,
            metadata: {
              assetType: 'view',
              shotVariant: null,
              artworks: [],
              eventTitle: 'Example Exhibition',
              venue,
              city: null,
              country: null,
              curator: null,
              photographer: null,
              credit: null,
              copyright: null,
              destinations: [],
              autoGeneratedJpeg: false,
              captionExtra: null,
              documentId: null,
              instanceId: null,
            },
          },
        ],
      });
      expect(saved.ok).toBe(true);
    }
    const events = service.listEvents();
    expect(events.map((e) => e.title)).toEqual(['Example Exhibition', 'Example Exhibition']);
    const mine = events.find((e) => e.venue === 'Example Gallery')!.eventId;
    const before = [sha(photo), sha(other)];

    const unrelated = await service.createExhibition(details());
    expect(only().installationPhotos).toEqual([]);
    await service.deleteExhibition(unrelated.record.eventId, only().revision);

    await service.createExhibition(details(), mine);

    expect(only().installationPhotos.map((p) => p.label)).toEqual([path.basename(photo)]);
    expect([sha(photo), sha(other)]).toEqual(before);
    expect(service.listEvents()).toHaveLength(2);
  });

  it('is on the list of writes a read-only archive refuses', () => {
    expect(WRITING_METHODS).toEqual(
      expect.arrayContaining(['createExhibition', 'saveExhibition', 'deleteExhibition']),
    );
  });
});
