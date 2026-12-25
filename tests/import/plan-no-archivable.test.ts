import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { confirmImport } from '../../src/core/import-session/copy';
import { planImport } from '../../src/core/import-session/plan';
import {
  createSession,
  decideShot,
  getSession,
  setSource,
} from '../../src/core/import-session/service';
import type { ImportContext } from '../../src/shared/import-context';
import { cleanupTempDir, createTempDir, makePlateJpegBuffer } from '../fixtures/helpers';

/**
 * P-30: the ladder gives every card with a raster a master, so this state is not reachable through
 * the session verbs. The derivation is altered here to prove the plan refuses it instead of
 * writing nothing.
 */
vi.mock('../../src/core/import-session/cards', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/core/import-session/cards')>();
  return {
    ...original,
    deriveSessionCards: async (importsRoot: string, id: string) =>
      (await original.deriveSessionCards(importsRoot, id)).map((card) => ({
        ...card,
        files: card.files.map((file) => ({ ...file, imageRole: 'other' as const })),
      })),
  };
});

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: '',
  eventName: 'Example Show',
  credit: '',
  year: '2026',
  venue: 'Example Gallery',
  city: 'Brussels',
  country: 'Belgium',
  curator: '',
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Marcel Broodthaers',
};

const root = createTempDir('teka-no-archivable-');
afterAll(() => cleanupTempDir(root));

describe('P-30: a decided card with no archivable image', () => {
  it('is refused by name as artwork or view, and allowed once rejected', async () => {
    const delivery = path.join(root, 'delivery');
    const vault = path.join(root, 'vault');
    fs.mkdirSync(delivery);
    fs.mkdirSync(vault);
    fs.writeFileSync(path.join(delivery, 'alpha.jpg'), await makePlateJpegBuffer(450, 350, 11));

    const { id } = createSession({
      vault,
      branch: 'event',
      context: CONTEXT,
      dateIso: '2026-05-04T10:00:00.000Z',
    });
    const importsRoot = path.join(vault, 'imports');
    setSource(importsRoot, id, delivery, 'folder');
    await confirmImport(importsRoot, id);
    const [card] = await deriveSessionCards(importsRoot, id);

    for (const classification of ['artwork', 'view'] as const) {
      decideShot(importsRoot, id, card.cardId, classification);
      await expect(planImport(importsRoot, id)).rejects.toMatchObject({
        code: 'NO_ARCHIVABLE_FILE',
        message: expect.stringContaining(card.baseName),
      });
      expect(getSession(importsRoot, id).stage).not.toBe('review');
    }

    decideShot(importsRoot, id, card.cardId, 'reject');
    const { summary } = await planImport(importsRoot, id);
    expect(summary.rejected).toBe(1);
    expect(summary.willWrite).toBe(0);
  }, 120000);
});
