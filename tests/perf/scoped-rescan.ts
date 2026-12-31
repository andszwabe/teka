import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { ArchiveService } from '../../src/core/archive-service';
import type { CacheDb } from '../../src/core/db/database';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { FileRecord } from '../../src/shared/types';
import { makeJpegBuffer } from '../fixtures/helpers';
import { createSyntheticArchive } from './scan-baseline';

interface Internals {
  db: CacheDb;
  watcher: { stop: () => void };
  internalMutationDepth: number;
  checkPass: { take: () => unknown };
  notifyExternalChange: (root: string, changedPaths: readonly string[]) => void;
  scanIntoIndex: (unreadable: string[]) => Promise<unknown>;
}

export interface ScopedRescanCase {
  name: string;
  fullMs: number[];
  scopedMs: number[];
  /** Both indexes were equal before and after every run. */
  sameResult: boolean;
  /** How often the path-scoped side read the whole vault instead. */
  fellBack: number;
}

export interface ScopedRescanReport {
  fileCount: number;
  cases: ScopedRescanCase[];
}

export function median(samples: readonly number[]): number {
  return [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];
}

/**
 * Times one watcher report handled by a path-scoped rescan and by a full one, ExifTool included. Two services
 * read the same vault, each from its own copy of one index, so both start from the same state.
 */
export async function measureScopedRescan(
  fileCount: number,
  runs: number,
): Promise<ScopedRescanReport> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-perf-d2-'));
  const engine = new PersistentExifToolEngine();
  const services: ArchiveService[] = [];
  try {
    const vault = path.join(tmpRoot, 'vault');
    await createSyntheticArchive(vault, fileCount);

    const open = async (name: string): Promise<ArchiveService> => {
      const service = new ArchiveService(
        createDefaultPlatformAdapter({
          cacheBaseDirOverride: path.join(tmpRoot, name),
          configBaseDirOverride: path.join(tmpRoot, `${name}-config`),
        }),
        engine,
      );
      services.push(service);
      await service.openArchive(vault);
      // Reports are given by hand; the first scan after watching began has to be a full one.
      inside(service).watcher.stop();
      await service.rescanArchive();
      return service;
    };
    const inside = (service: ArchiveService): Internals => service as unknown as Internals;

    // Filling the first index is not measured, so it does not wait for ExifTool: the photos hold no metadata.
    const readRawTags = engine.readRawTagsBatch.bind(engine);
    engine.readRawTagsBatch = async (files) => new Map(files.map((f) => [path.resolve(f), {}]));
    await (await open('scoped')).close();
    engine.readRawTagsBatch = readRawTags;
    fs.cpSync(path.join(tmpRoot, 'scoped'), path.join(tmpRoot, 'full'), { recursive: true });
    const scoped = await open('scoped');
    const full = await open('full');

    const index = (service: ArchiveService): string => {
      const { db } = inside(service);
      const files = db
        .getAllFiles()
        .map((file): Partial<FileRecord> => ({ ...file, indexedAt: undefined }))
        .sort((a, b) => (a.canonicalNfcPath! < b.canonicalNfcPath! ? -1 : 1));
      return JSON.stringify([files, db.getAllArtworkRows(), db.getAllEventRows()]);
    };

    let fellBack = 0;
    const internals = inside(scoped);
    const scanIntoIndex = internals.scanIntoIndex.bind(scoped);
    internals.scanIntoIndex = (unreadable) => {
      fellBack += 1;
      return scanIntoIndex(unreadable);
    };

    const unchanged = internals.db.getAllFiles()[0].canonicalNfcPath;
    // Each prepares one run and returns the path to report.
    const cases = [
      {
        name: 'one added JPEG',
        change: async (run: number): Promise<string> => {
          const added = path.join(vault, '2026', `added-${run}.jpg`);
          fs.writeFileSync(added, await makeJpegBuffer(800, 600, { r: run * 50, g: 60, b: 90 }));
          return added;
        },
      },
      { name: 'nothing changed', change: async (): Promise<string> => unchanged },
    ];

    const results: ScopedRescanCase[] = [];
    for (const { name, change } of cases) {
      const result: ScopedRescanCase = {
        name,
        fullMs: [],
        scopedMs: [],
        sameResult: true,
        fellBack: 0,
      };
      for (let run = 0; run < runs; run += 1) {
        result.sameResult &&= index(scoped) === index(full);
        const reported = await change(run);
        internals.internalMutationDepth += 1; // Keeps the report from starting a rescan of its own.
        internals.notifyExternalChange(vault, [reported]);
        internals.internalMutationDepth -= 1;
        internals.checkPass.take();

        fellBack = 0;
        const scopedStart = performance.now();
        await scoped.rescanArchive({ changedPathsOnly: true });
        result.scopedMs.push(performance.now() - scopedStart);
        result.fellBack += fellBack;

        const fullStart = performance.now();
        await full.rescanArchive();
        result.fullMs.push(performance.now() - fullStart);
        result.sameResult &&= index(scoped) === index(full);
      }
      results.push(result);
    }
    return { fileCount, cases: results };
  } finally {
    for (const service of services) await service.close();
    await engine.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

export function formatScopedRescanMarkdown(reports: readonly ScopedRescanReport[]): string {
  return [
    '| Files | Watcher report | Full (ms) | Path-scoped (ms) |',
    '| ---: | :--- | ---: | ---: |',
    ...reports.flatMap(({ fileCount, cases }) =>
      cases.map(
        (c) =>
          `| ${fileCount} | ${c.name} | ${median(c.fullMs).toFixed(0)} | ${median(c.scopedMs).toFixed(0)} |`,
      ),
    ),
  ].join('\n');
}
