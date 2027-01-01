import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runImportCommand } from '../../src/core/import-session/commands';
import { confirmImport } from '../../src/core/import-session/copy';
import {
  createSession,
  decideShot,
  getSessionWithContext,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import type { ImportContext } from '../../src/shared/import-context';
import type { ImportShotSuggestion } from '../../src/shared/import-session';
import type { IngestCard } from '../../src/shared/types';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';
import { exhibitionView, fullFrameArtwork, singleArtwork } from '../fixtures/synthetic-scenes';

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: '',
  eventName: 'Quiet Room',
  credit: '',
  year: '2026',
  venue: 'Example Gallery',
  city: '',
  country: '',
  curator: [],
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Marcel Broodthaers',
};

describe('suggestions for an import session, without the window', () => {
  let root: string;

  beforeAll(() => {
    root = createTempDir('teka-suggest-');
  });
  afterAll(() => cleanupTempDir(root));

  /** An import of three unrelated file names, at the classify stage. */
  async function openSession(name: string, branch: 'event' | 'studio') {
    const vault = path.join(root, name, 'vault');
    const delivery = path.join(root, name, 'delivery');
    fs.mkdirSync(vault, { recursive: true });
    fs.mkdirSync(delivery, { recursive: true });
    fs.writeFileSync(path.join(delivery, 'harbour-evening.jpg'), await singleArtwork());
    fs.writeFileSync(path.join(delivery, 'lobby.jpg'), await exhibitionView());
    fs.writeFileSync(path.join(delivery, 'zigzag.jpg'), await fullFrameArtwork());
    const importsRoot = path.join(vault, 'imports');
    const { id } = createSession({
      vault,
      branch,
      context: branch === 'event' ? CONTEXT : { ...CONTEXT, eventName: '', venue: '' },
    });
    setStage(importsRoot, id, 'context');
    setStage(importsRoot, id, 'source');
    setSource(importsRoot, id, delivery, 'folder');
    setStage(importsRoot, id, 'summary');
    await confirmImport(importsRoot, id);
    setStage(importsRoot, id, 'copy');
    setStage(importsRoot, id, 'classify');
    const cards = await command<IngestCard[]>('cards', { importsRoot, id });
    const idOf = (file: string): string =>
      cards.find((card) => card.files.some((entry) => entry.fileNameNfc === file))!.cardId;
    return { importsRoot, id, idOf };
  }

  async function command<T>(verb: string, args: Record<string, unknown>): Promise<T> {
    const reply = await runImportCommand(verb, args);
    if (!reply.ok) throw new Error(`${reply.code}: ${reply.message}`);
    return reply.data as T;
  }

  /** Every file of the session with its bytes. */
  function snapshot(importsRoot: string, id: string): Record<string, string> {
    const { sessionDir } = getSessionWithContext(importsRoot, id);
    const files: Record<string, string> = {};
    for (const entry of fs.readdirSync(sessionDir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const fsPath = path.join(entry.parentPath, entry.name);
      files[path.relative(sessionDir, fsPath)] = fs.readFileSync(fsPath).toString('base64');
    }
    return files;
  }

  it('labels the clear shots, stays unsure about the rest, and writes nothing', async () => {
    const { importsRoot, id, idOf } = await openSession('event', 'event');
    const before = snapshot(importsRoot, id);

    const suggestions = await command<ImportShotSuggestion[]>('suggestClassifications', {
      importsRoot,
      id,
    });
    const labels = Object.fromEntries(
      suggestions.map((entry) => [entry.cardId, entry.classification]),
    );
    expect(labels).toEqual({
      [idOf('harbour-evening.jpg')]: 'artwork',
      [idOf('lobby.jpg')]: 'view',
      [idOf('zigzag.jpg')]: 'unclassified',
    });
    expect(suggestions.every((entry) => entry.reason.length > 0)).toBe(true);
    expect(snapshot(importsRoot, id)).toEqual(before);
  });

  it('leaves out shots already classified, and can be asked about some shots only', async () => {
    const { importsRoot, id, idOf } = await openSession('decided', 'event');
    const view = idOf('lobby.jpg');
    const artwork = idOf('harbour-evening.jpg');
    decideShot(importsRoot, id, view, 'reject');

    const ask = async (cardIds?: string[]): Promise<string[]> =>
      (
        await command<ImportShotSuggestion[]>('suggestClassifications', {
          importsRoot,
          id,
          cardIds,
        })
      ).map((entry) => entry.cardId);

    expect(await ask()).not.toContain(view);
    expect(await ask([view, artwork])).toEqual([artwork]);
    expect(getSessionWithContext(importsRoot, id).record.shots[view].classification).toBe('reject');

    setStage(importsRoot, id, 'abandoned');
    expect(await ask()).toEqual([]);
  });

  it('suggests nothing in a studio import, which has no views', async () => {
    const { importsRoot, id } = await openSession('studio', 'studio');
    expect(await command('suggestClassifications', { importsRoot, id })).toEqual([]);
  });
});
