import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** Everything written to an ExifTool `-stay_open` stdin, in order. The real process still runs. */
const pipe = vi.hoisted(() => ({ spawned: 0, writes: [] as string[] }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const spawn = (...spawnArgs: unknown[]) => {
    const proc = (actual.spawn as (...a: unknown[]) => import('node:child_process').ChildProcess)(
      ...spawnArgs,
    );
    pipe.spawned += 1;
    const stdin = proc.stdin!;
    const write = stdin.write.bind(stdin) as (...a: unknown[]) => boolean;
    stdin.write = ((...writeArgs: unknown[]) => {
      pipe.writes.push(String(writeArgs[0]));
      return write(...writeArgs);
    }) as typeof stdin.write;
    return proc;
  };
  return { ...actual, default: { ...actual, spawn }, spawn };
});

import {
  ExifToolArgumentError,
  PersistentExifToolEngine,
} from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { scanArchiveDirectory } from '../../src/core/scanner/scanner';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

const INJECTED_NAME = 'photo\n-if\n$filename=~m{INJECTED}\n-XMP-dc:Creator=INJECTED\nx.jpg';

describe('A line break in an argument never reaches the ExifTool argfile', () => {
  let tmpRoot: string;
  let cleanA: string;
  let cleanB: string;
  let injected: string;
  let engine: PersistentExifToolEngine;

  beforeAll(async () => {
    tmpRoot = createTempDir('teka-argfile-');
    cleanA = path.join(tmpRoot, 'a.jpg');
    cleanB = path.join(tmpRoot, 'b.jpg');
    injected = path.join(tmpRoot, INJECTED_NAME);
    const jpeg = await makeJpegBuffer(80, 60);
    for (const file of [cleanA, cleanB, injected]) fs.writeFileSync(file, jpeg);
  });

  beforeEach(() => {
    pipe.spawned = 0;
    pipe.writes.length = 0;
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await engine.close();
  });

  afterAll(() => {
    cleanupTempDir(tmpRoot);
  });

  it('refuses the path in every read and write method without issuing a command', async () => {
    const staged = path.join(tmpRoot, 'staged.jpg');
    await expect(engine.readRawTags(injected)).rejects.toBeInstanceOf(ExifToolArgumentError);
    await expect(engine.validateFile(injected)).rejects.toBeInstanceOf(ExifToolArgumentError);
    await expect(engine.verifyWrittenFile(injected)).rejects.toBeInstanceOf(ExifToolArgumentError);
    await expect(engine.writeMetadataToStaging(injected, staged, [])).rejects.toBeInstanceOf(
      ExifToolArgumentError,
    );
    expect(pipe.spawned).toBe(0);
    expect(pipe.writes).toEqual([]);
    expect(fs.existsSync(staged)).toBe(false);
  });

  it.each([
    ['LF', '\n'],
    ['CR', '\r'],
    ['NUL', '\0'],
  ])('refuses %s in a tag argument', async (_label, char) => {
    const staged = path.join(tmpRoot, 'staged.jpg');
    await expect(
      engine.writeMetadataToStaging(cleanA, staged, [`-XMP-dc:Creator=x${char}-if`]),
    ).rejects.toBeInstanceOf(ExifToolArgumentError);
    expect(pipe.writes).toEqual([]);
  });

  it('a batch holding one such path still reads its clean files and never sends the payload', async () => {
    const tags = await engine.readRawTagsBatch([cleanA, injected, cleanB]);
    expect([...tags.keys()].sort()).toEqual([cleanA, cleanB]);
    expect(pipe.writes.join('')).not.toContain('INJECTED');
  });

  it('a clean batch is read in one command', async () => {
    const tags = await engine.readRawTagsBatch([cleanA, cleanB]);
    expect([...tags.keys()].sort()).toEqual([cleanA, cleanB]);
    expect(pipe.writes.filter((w) => w.includes(cleanA))).toHaveLength(1);
  });

  it('the scanner skips and reports files and folders with a line break in the name', async () => {
    const archive = path.join(tmpRoot, 'archive');
    const badFile = path.join(archive, INJECTED_NAME);
    const badDir = path.join(archive, 'folder\r-if');
    fs.mkdirSync(badDir, { recursive: true });
    const jpeg = await makeJpegBuffer(80, 60);
    for (const file of [path.join(archive, 'ok.jpg'), badFile, path.join(badDir, 'inside.jpg')]) {
      fs.writeFileSync(file, jpeg);
    }
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache'),
    });

    const skipped: string[] = [];
    const records = await scanArchiveDirectory(archive, platform, (p) => skipped.push(p));
    expect(records.map((r) => r.fileNameNfc)).toEqual(['ok.jpg']);
    expect(skipped.sort()).toEqual([badDir, badFile].sort());

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await scanArchiveDirectory(archive, platform);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls.flat().join('\n')).toContain(JSON.stringify(badFile));
  });
});
