import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { isPermanentEventId } from '../../src/core/db/entity-identity';
import { scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { buildIngestItemDecisions, createInitialCardDraft } from '../../src/shared/ingest-draft';
import type { ArtworkObjectEntry, DualLayerMetadata, ImageStack } from '../../src/shared/types';
import {
  cleanupTempDir,
  createTempDir,
  make16BitTiffBuffer,
  makeJpegBuffer,
  makeSyntheticCr3Buffer,
} from '../fixtures/helpers';

/**
 * docs/71_STORAGE-CONTRACT.md: "delete `index.sqlite`, rescan, reach identical conclusions."
 *
 * Every table the vault's files can rebuild, compared strictly. A table's listed columns are the only
 * exclusions, and each one records WHEN a scan ran, not what it concluded.
 */
const DERIVED_TABLES: Record<string, { ignoredColumns?: string[]; ignoredKeys?: string[] }> = {
  files: { ignoredColumns: ['indexed_at'] },
  artworks: {},
  artwork_references: {},
  file_artworks: {},
  events: {},
  event_participants: {},
  artwork_events: {},
  file_events: {},
  draft_suggestions: {},
  meta: { ignoredKeys: ['last_scan_at'] },
};

/**
 * Tables a scan never refills: the lazily computed provenance rows. Their loss is printed, never
 * asserted, so that no passing test blesses it.
 */
const NOT_REBUILT_BY_SCAN = ['provenance_fingerprint', 'provenance_link'];

type Row = Record<string, unknown>;
interface TableDump {
  sql: string;
  rows: Map<string, Row>;
}
type IndexDump = Map<string, TableDump>;

function dumpIndex(dbPath: string): IndexDump {
  const raw = new Database(dbPath, { readonly: true });
  try {
    const tables = raw
      .prepare(
        `SELECT name, sql FROM sqlite_master
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      )
      .all() as Array<{ name: string; sql: string }>;
    const dump: IndexDump = new Map();
    for (const { name, sql } of tables) {
      const pk = (
        raw.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string; pk: number }>
      ).filter((column) => column.pk > 0);
      expect(pk.length, `${name} needs a primary key to be compared row by row`).toBeGreaterThan(0);
      const rows = new Map<string, Row>();
      for (const row of raw.prepare(`SELECT * FROM ${name}`).all() as Row[]) {
        rows.set(JSON.stringify(pk.map((column) => row[column.name])), row);
      }
      dump.set(name, { sql, rows });
    }
    return dump;
  } finally {
    raw.close();
  }
}

const clip = (value: unknown): string => {
  const text = JSON.stringify(value) ?? 'undefined';
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
};

/** Empty when every derived table is identical; otherwise names each table and its first differing rows. */
function describeDerivedDifferences(before: IndexDump, after: IndexDump): string {
  const report: string[] = [];
  for (const [table, { ignoredColumns = [], ignoredKeys = [] }] of Object.entries(DERIVED_TABLES)) {
    const a = before.get(table)!;
    const b = after.get(table)!;
    const lines: string[] = [];
    if (a.sql !== b.sql) lines.push('  schema differs');
    const ignored = new Set(ignoredKeys.map((key) => JSON.stringify([key])));
    for (const key of [...new Set([...a.rows.keys(), ...b.rows.keys()])].sort()) {
      if (ignored.has(key)) continue;
      const rowA = a.rows.get(key);
      const rowB = b.rows.get(key);
      if (!rowA) lines.push(`  only after rebuild  ${key} ${clip(rowB)}`);
      else if (!rowB) lines.push(`  only before rebuild ${key} ${clip(rowA)}`);
      else {
        const changed = Object.keys(rowA).filter(
          (column) => !ignoredColumns.includes(column) && rowA[column] !== rowB[column],
        );
        if (changed.length > 0) {
          lines.push(
            `  changed ${key} ${changed
              .map((column) => `${column}: ${clip(rowA[column])} -> ${clip(rowB[column])}`)
              .join('; ')}`,
          );
        }
      }
    }
    if (lines.length > 0) {
      report.push(
        `${table}: ${a.rows.size} rows before, ${b.rows.size} after, ${lines.length} differences`,
        ...lines.slice(0, 4),
      );
    }
  }
  return report.join('\n');
}

function work(invNo: string, title: string, heightCm: number, widthCm: number): ArtworkObjectEntry {
  return {
    invNo,
    title,
    creator: 'Marcel Broodthaers',
    year: '2026',
    medium: 'oil on canvas',
    heightCm,
    widthCm,
    depthCm: null,
    dimensionsRaw: `${heightCm} × ${widthCm} cm`,
    copyright: '© Marcel Broodthaers',
  };
}

function metadata(overrides: Partial<DualLayerMetadata>): DualLayerMetadata {
  return {
    assetType: 'artwork',
    shotVariant: null,
    artworks: [],
    eventTitle: null,
    venue: null,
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
    ...overrides,
  };
}

function stackOf(svc: ArchiveService, fileName: string): ImageStack {
  const stack = svc
    .listStacks({})
    .find((candidate) => candidate.files.some((file) => file.fileNameNfc === fileName));
  if (!stack) throw new Error(`No indexed shot holds ${fileName}`);
  return stack;
}

/** What the artist sees: every shot in display order, with its position and its cover. */
function shownShots(svc: ArchiveService): unknown {
  return svc.listStacks({}).map((stack) => ({
    shotKey: stack.shotKey,
    order: stack.stackOrder,
    cover: stack.previewFile?.relativeNfcPath ?? null,
  }));
}

describe('The index rebuilds identically from the vault (docs/71 rebuild contract)', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-rebuild-equality-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  function setup(name: string) {
    const vaultDir = path.join(tmpRoot, name, 'vault');
    fs.mkdirSync(vaultDir, { recursive: true });
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, name, 'cache'),
      configBaseDirOverride: path.join(tmpRoot, name, 'config'),
    });
    const write = (relativePath: string, bytes: Buffer): string => {
      const target = path.join(vaultDir, relativePath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, bytes);
      return target;
    };
    return { vaultDir, platform, write, svc: new ArchiveService(platform, engine) };
  }

  /**
   * Closes the vault, deletes the index and opens the vault again the ordinary way. Both dumps are read
   * with the vault closed, so no background check pass can change a table halfway through a dump.
   */
  async function deleteIndexAndReopen(
    { svc, platform, vaultDir }: ReturnType<typeof setup>,
  ): Promise<{ before: IndexDump; after: IndexDump }> {
    const shownBefore = shownShots(svc);
    const { dbPath } = svc.getDatabaseDiagnostics();
    await svc.closeArchive();
    const before = dumpIndex(dbPath);
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${dbPath}${suffix}`, { force: true });
    expect(fs.existsSync(dbPath)).toBe(false);

    const reopened = new ArchiveService(platform, engine);
    await reopened.openArchive(vaultDir);
    expect(reopened.getDatabaseDiagnostics().dbPath).toBe(dbPath);
    expect(shownShots(reopened)).toEqual(shownBefore);
    await reopened.closeArchive();
    const after = dumpIndex(dbPath);

    // A new table must be classified here before it can ship.
    const classified = [...Object.keys(DERIVED_TABLES), ...NOT_REBUILT_BY_SCAN].sort();
    expect([...before.keys()].sort()).toEqual(classified);
    expect([...after.keys()].sort()).toEqual(classified);
    return { before, after };
  }

  function expectIdentical({ before, after }: { before: IndexDump; after: IndexDump }): void {
    const differences = describeDerivedDifferences(before, after);
    expect(differences, `Rebuilt index differs:\n${differences}`).toBe('');
  }

  it('after an import, retitle, reorder, cover choice, event correction and event reference', async () => {
    const ctx = setup('varied');
    const { svc, vaultDir, platform, write } = ctx;
    const viewFolder = '2026/26_example-gallery_quiet-room';
    const viewName = (n: number) => `26_example-gallery_quiet-room_install_0${n}.jpg`;

    write(
      '2026/fog_40x30cm/fog_40x30cm_master_crop.tif',
      await make16BitTiffBuffer(400, 300, { r: 90, g: 90, b: 110 }),
    );
    write(
      '2026/fog_40x30cm/fog_40x30cm_web_crop.jpg',
      await makeJpegBuffer(240, 180, { r: 90, g: 90, b: 110 }),
    );
    write(
      '2026/fog_40x30cm/fog_40x30cm_web_detail.jpg',
      await makeJpegBuffer(240, 180, { r: 120, g: 90, b: 110 }),
    );
    const harbour = await makeJpegBuffer(240, 180, { r: 20, g: 60, b: 160 });
    write('2026/harbour_50x60cm/harbour_50x60cm_web_crop.jpg', harbour);
    write('2026/harbour_50x60cm/harbour_50x60cm_web_crop (1).jpg', harbour);
    write(
      '2026/harbour_50x60cm/harbour_50x60cm_web_wall.jpg',
      await makeJpegBuffer(240, 180, { r: 20, g: 120, b: 160 }),
    );
    // No inventory number: this work stays untagged and is known only by its content and name.
    write(
      '2026/dune_20x20cm/dune_20x20cm_web_crop.jpg',
      await makeJpegBuffer(200, 200, { r: 200, g: 170, b: 90 }),
    );
    write('2026/dune_20x20cm/dune_20x20cm_raw_crop.cr3', await makeSyntheticCr3Buffer());
    // View 1 gets an event title below; view 2 keeps none, so its event comes from its path.
    write(
      `${viewFolder}/${viewName(1)}`,
      await makeJpegBuffer(320, 200, { r: 210, g: 210, b: 210 }),
    );
    write(
      `${viewFolder}/${viewName(2)}`,
      await makeJpegBuffer(320, 200, { r: 170, g: 210, b: 210 }),
    );

    try {
      await svc.openArchive(vaultDir);

      // The import comes first: it ends in a full rescan, which would hide what later edits leave behind.
      const drop = path.join(tmpRoot, 'varied', 'drop');
      fs.mkdirSync(drop, { recursive: true });
      for (const [i, color] of [
        { r: 200, g: 40, b: 30 },
        { r: 40, g: 200, b: 30 },
      ].entries()) {
        fs.writeFileSync(path.join(drop, `shot_${i}.jpg`), await makeJpegBuffer(240, 180, color));
      }
      const defaults = {
        captureType: 'exhibition' as const,
        photographer: 'Marcel Broodthaers',
        eventName: 'Winter Show',
        credit: 'Photo: Marcel Broodthaers',
        year: '2025',
      };
      const cards = await scanIncomingFolder(drop, platform);
      const drafts = Object.fromEntries(
        cards.map((card) => [
          card.cardId,
          {
            ...createInitialCardDraft(defaults),
            classification: 'artwork' as const,
            workTitle: `Imported work ${card.baseName.replace('shot_', '')}`,
          },
        ]),
      );
      const handle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: drop,
        targetArchiveRoot: vaultDir,
        exhibition: {
          eventKind: 'gallery',
          showKind: 'group',
          year: '2025',
          showTitle: 'Winter Show',
          venue: 'Example Gallery',
          city: 'Brussels',
          country: 'Belgium',
          curator: ['Marcel Broodthaers'],
          photographer: 'Marcel Broodthaers',
          credit: 'Photo: Marcel Broodthaers',
          openingDate: '2025-11-01',
          closingDate: '2025-12-20',
        },
        items: buildIngestItemDecisions(cards, drafts, [], defaults),
      });
      await svc.executeIngest(handle.planId);

      const fog = work('TK-26-0001', 'Fog', 40, 30);
      const harbourWork = work('TK-26-0002', 'Harbour', 50, 60);
      const save = (fileName: string, meta: DualLayerMetadata) =>
        svc.saveStackMetadata(stackOf(svc, fileName).shotKey, meta);
      await save('fog_40x30cm_web_crop.jpg', metadata({ shotVariant: 'crop', artworks: [fog] }));
      await save('fog_40x30cm_web_detail.jpg', metadata({ shotVariant: 'detail', artworks: [fog] }));
      await save(
        'harbour_50x60cm_web_crop.jpg',
        metadata({ shotVariant: 'crop', artworks: [harbourWork] }),
      );
      await save(
        'harbour_50x60cm_web_wall.jpg',
        metadata({ shotVariant: 'wall', artworks: [harbourWork] }),
      );
      await save(
        viewName(1),
        metadata({
          assetType: 'view',
          shotVariant: 'install',
          artworks: [fog, harbourWork],
          eventTitle: 'Quiet Room',
          eventYear: '2026',
          eventKind: 'gallery',
          venue: 'Example Gallery',
          city: 'Brussels',
          eventParticipants: [{ name: 'Marcel Broodthaers', isSelf: true }],
        }),
      );

      // Retitle across the work's shots and the view that shows it.
      const retitled = await svc.propagateArtworkEdit('TK-26-0001', { ...fog, title: 'Morning Fog' });
      expect(retitled.updatedFiles).toBeGreaterThanOrEqual(4);

      const event = svc.listEvents().find((candidate) => candidate.title === 'Quiet Room');
      expect(event).toBeDefined();
      const corrected = await svc.correctEvent(event!.eventId, { title: 'The Quiet Room' });
      expect(corrected.noop).toBe(false);
      expect(isPermanentEventId(event!.eventId)).toBe(true);
      expect(corrected.newEventId).toBe(event!.eventId);
      // An event reference added to one shot of a work.
      await save(
        'harbour_50x60cm_web_wall.jpg',
        metadata({
          shotVariant: 'wall',
          artworks: [harbourWork],
          eventTitle: 'The Quiet Room',
          eventYear: '2026',
          venue: 'Example Gallery',
        }),
      );

      await svc.setStackOrder(stackOf(svc, 'harbour_50x60cm_web_wall.jpg').shotKey, 1);
      await svc.setStackOrder(stackOf(svc, 'harbour_50x60cm_web_crop.jpg').shotKey, 2);

      const master = svc
        .listStacks({})
        .flatMap((stack) => stack.files.map((file) => ({ stack, file })))
        .find(({ file }) => file.extension === '.tif');
      expect(master).toBeDefined();
      // Not the automatic pick, so an equal cover after the rebuild proves the choice survived.
      expect(master!.stack.previewFile?.extension).toBe('.jpg');
      const covered = svc.setShotCover(master!.stack.shotKey, master!.file.fileId);
      expect(covered?.previewFile?.extension).toBe('.tif');

      const { before, after } = await deleteIndexAndReopen(ctx);

      // The vault really holds what this test claims to compare.
      const rows = (table: string): Row[] => [...before.get(table)!.rows.values()];
      expect(rows('files').some((row) => row.asset_role === 'sync_conflict')).toBe(true);
      expect(rows('files').filter((row) => row.stack_order !== null)).toHaveLength(2);
      expect(rows('artworks').map((row) => row.title)).toEqual(
        expect.arrayContaining(['Morning Fog', 'Harbour', 'Dune', 'Imported work 0']),
      );
      expect(rows('artworks').some((row) => String(row.artwork_inv_no).startsWith('DERIVED:'))).toBe(
        true,
      );
      // Winter Show (import), The Quiet Room (metadata) and the untitled view's path-derived event.
      expect(rows('events').map((row) => row.title)).toEqual(
        expect.arrayContaining(['Winter Show', 'The Quiet Room', 'Example gallery']),
      );
      const eventIdOf = (title: string) =>
        rows('events').find((row) => row.title === title)?.event_id as string;
      expect(eventIdOf('The Quiet Room')).toBe(event!.eventId);
      expect(isPermanentEventId(eventIdOf('Winter Show'))).toBe(true);

      console.info(
        `[rebuild-equality] rows in tables a scan does not refill (before -> after): ${NOT_REBUILT_BY_SCAN.map(
          (table) => `${table} ${before.get(table)!.rows.size} -> ${after.get(table)!.rows.size}`,
        ).join(', ')}`,
      );
      expectIdentical({ before, after });
    } finally {
      await svc.closeArchive();
    }
  });

  it('when an event has two curators and two text authors, not all named by every photo', async () => {
    const ctx = setup('two-curators');
    const { svc, vaultDir, write } = ctx;
    const curators = ['Harald Szeemann', 'Hopps, Walter'];
    const textAuthors = ['Lucy Lippard', 'Pierre Restany'];
    const view = '26_example-gallery_quiet-room_install_01.jpg';
    write(
      `2026/26_example-gallery_quiet-room/${view}`,
      await makeJpegBuffer(320, 200, { r: 210, g: 210, b: 210 }),
    );
    const crop = 'fog_40x30cm_web_crop.jpg';
    write(`2026/fog_40x30cm/${crop}`, await makeJpegBuffer(240, 180, { r: 90, g: 90, b: 110 }));
    const event = { eventTitle: 'Quiet Room', eventYear: '2026', venue: 'Example Gallery' };
    const fog = work('TK-26-0001', 'Fog', 40, 30);
    try {
      await svc.openArchive(vaultDir);
      const save = (fileName: string, meta: DualLayerMetadata) =>
        svc.saveStackMetadata(stackOf(svc, fileName).shotKey, meta);
      await save(
        view,
        metadata({
          ...event,
          assetType: 'view',
          shotVariant: 'install',
          curator: curators,
          exhibitionTextAuthor: textAuthors,
        }),
      );
      await save(
        crop,
        metadata({
          ...event,
          shotVariant: 'crop',
          artworks: [fog],
          curator: [curators[0]],
          exhibitionTextAuthor: [textAuthors[0]],
        }),
      );
      const expectEverybody = (): void => {
        expect(svc.listEvents()).toMatchObject([{ title: 'Quiet Room', curators, textAuthors }]);
      };
      expectEverybody();

      // Only the work changes, so the partial rebuild never looks at the view that names the others.
      await save(crop, {
        ...stackOf(svc, crop).metadata!,
        artworks: [{ ...fog, medium: 'acrylic on canvas' }],
      });
      expect(svc.getLastRebuildStats()?.filesScanned).toBe(1);
      expectEverybody();

      const { before, after } = await deleteIndexAndReopen(ctx);
      expect([...before.get('events')!.rows.values()]).toMatchObject([
        { curators_json: JSON.stringify(curators), text_authors_json: JSON.stringify(textAuthors) },
      ]);
      expectIdentical({ before, after });
    } finally {
      await svc.closeArchive();
    }
  });

  it('when the vault holds Other files, tagged, untagged and changed from another type', async () => {
    const ctx = setup('other');
    const { svc, vaultDir, write } = ctx;
    const eventFolder = '2026/26_example-gallery_quiet-room';
    const jpeg = (r: number) => makeJpegBuffer(240, 180, { r, g: 140, b: 70 });
    write(`${eventFolder}/other/26_quiet-room_other_01_web.jpg`, await jpeg(10));
    write('2026/other/26_other_01_web.jpg', await jpeg(60));
    write('2026/other/crate.jpg', await jpeg(110));
    write('2026/loose.jpg', await jpeg(160));
    write('2026/fog_40x30cm/fog_40x30cm_web_crop.jpg', await jpeg(210));
    try {
      await svc.openArchive(vaultDir);
      const save = (fileName: string, meta: DualLayerMetadata) =>
        svc.saveStackMetadata(stackOf(svc, fileName).shotKey, meta);
      await save(
        '26_quiet-room_other_01_web.jpg',
        metadata({
          assetType: 'other',
          eventTitle: 'Quiet Room',
          eventYear: '2026',
          venue: 'Example Gallery',
        }),
      );
      await save('26_other_01_web.jpg', metadata({ assetType: 'other', shotNote: 'The crate' }));
      // Neither its folder nor its name says Other: only the saved type does.
      await save('loose.jpg', metadata({ assetType: 'other' }));

      const { before, after } = await deleteIndexAndReopen(ctx);
      const rows = (table: string): Row[] => [...before.get(table)!.rows.values()];
      expect(rows('files').filter((row) => row.asset_role === 'other')).toHaveLength(4);
      expect(rows('artworks').map((row) => row.title)).toEqual(['Fog']);
      expect(rows('events').map((row) => row.title)).toEqual(['Quiet Room']);
      expect(rows('file_events')).toHaveLength(1);
      expectIdentical({ before, after });
    } finally {
      await svc.closeArchive();
    }
  });

  it('when a sync-conflict copy arrived after the original was indexed', async () => {
    const ctx = setup('late-conflict-copy');
    const { svc, vaultDir, write } = ctx;
    const bytes = await makeJpegBuffer(240, 180, { r: 60, g: 140, b: 70 });
    write('2026/orchard_40x30cm/orchard_40x30cm_web_crop.jpg', bytes);
    try {
      await svc.openArchive(vaultDir);
      write('2026/orchard_40x30cm/orchard_40x30cm_web_crop (1).jpg', bytes);
      await svc.rescanArchive();
      expectIdentical(await deleteIndexAndReopen(ctx));
    } finally {
      await svc.closeArchive();
    }
  });

  it('when a sync-conflict copy was indexed before the original arrived', async () => {
    const ctx = setup('early-conflict-copy');
    const { svc, vaultDir, write } = ctx;
    const bytes = await makeJpegBuffer(240, 180, { r: 60, g: 140, b: 70 });
    write('2026/orchard_40x30cm/orchard_40x30cm_web_crop (1).jpg', bytes);
    try {
      await svc.openArchive(vaultDir);
      write('2026/orchard_40x30cm/orchard_40x30cm_web_crop.jpg', bytes);
      await svc.rescanArchive();
      expectIdentical(await deleteIndexAndReopen(ctx));
    } finally {
      await svc.closeArchive();
    }
  });

  it('when one of two works sharing a title and year has just received its inventory number', async () => {
    const ctx = setup('shared-title');
    const { svc, vaultDir, write } = ctx;
    write(
      '2026/mist_40x30cm/mist_40x30cm_web_crop.jpg',
      await makeJpegBuffer(240, 180, { r: 130, g: 140, b: 150 }),
    );
    write(
      '2026/mist_50x60cm/mist_50x60cm_web_crop.jpg',
      await makeJpegBuffer(240, 200, { r: 150, g: 140, b: 130 }),
    );
    try {
      await svc.openArchive(vaultDir);
      await svc.saveStackMetadata(
        stackOf(svc, 'mist_40x30cm_web_crop.jpg').shotKey,
        metadata({ shotVariant: 'crop', artworks: [work('TK-26-0003', 'Mist', 40, 30)] }),
      );
      expectIdentical(await deleteIndexAndReopen(ctx));
    } finally {
      await svc.closeArchive();
    }
  });
});
