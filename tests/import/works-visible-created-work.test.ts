import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { confirmImport } from '../../src/core/import-session/copy';
import { getPlannedImport, planImport } from '../../src/core/import-session/plan';
import {
  createSession,
  decideShot,
  describeShot,
  getSession,
  setSource,
} from '../../src/core/import-session/service';
import { cardDraftToDescribePatch } from '../../src/shared/card-draft-session';
import type { ImportContext } from '../../src/shared/import-context';
import {
  createDefaultBatchDefaults,
  createInitialCardDraft,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import type { ArtworkObjectEntry, IngestCard } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makePlateJpegBuffer } from '../fixtures/helpers';

/**
 * P-31: a work typed straight into a view's "Works Visible" lived only in React state. The session
 * kept its id, nothing could resolve it, and the view was archived without the work.
 */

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

const CREATED: ArtworkObjectEntry = {
  invNo: 'TK-26-CREATED-1',
  title: 'Red Mussels',
  creator: null,
  year: null,
  medium: null,
  media: [],
  artworkType: null,
  artworkTypes: [],
  heightCm: null,
  widthCm: null,
  depthCm: null,
  dimensionsRaw: null,
  copyright: null,
};

const tempRoots: string[] = [];

afterAll(() => {
  for (const dir of tempRoots.splice(0)) cleanupTempDir(dir);
});

/** A session holding one shot, decided as a view and described exactly as the wizard persists it. */
async function viewSession(
  patch: Partial<CardDraft>,
): Promise<{ importsRoot: string; id: string; card: IngestCard }> {
  const root = createTempDir('teka-created-work-');
  tempRoots.push(root);
  const delivery = path.join(root, 'delivery');
  const vault = path.join(root, 'vault');
  fs.mkdirSync(delivery);
  fs.mkdirSync(vault);
  fs.writeFileSync(path.join(delivery, 'room.jpg'), await makePlateJpegBuffer(450, 350, 21));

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
  decideShot(importsRoot, id, card.cardId, 'view');
  const draft: CardDraft = {
    ...createInitialCardDraft(createDefaultBatchDefaults(), card),
    classification: 'view',
    ...patch,
  };
  describeShot(importsRoot, id, card.cardId, cardDraftToDescribePatch(draft));
  return { importsRoot, id, card };
}

describe('P-31: a work created from Works Visible', () => {
  it('reaches the plan from session.json alone, on every plan', async () => {
    const { importsRoot, id } = await viewSession({
      visibleArtworkInvNos: [CREATED.invNo],
      createdWorks: [CREATED],
    });

    const visibleWorks = async () => {
      const { planId } = await planImport(importsRoot, id);
      const views = (getPlannedImport(planId)?.operations ?? []).filter(
        (op) => op.metadata?.assetType === 'view',
      );
      expect(views.length).toBeGreaterThan(0);
      return views.map((op) => op.metadata?.artworks?.map((w) => [w.invNo, w.title]));
    };

    const first = await visibleWorks();
    for (const works of first) expect(works).toEqual([[CREATED.invNo, CREATED.title]]);
    expect(await visibleWorks()).toEqual(first);
  }, 120000);

  it('an id nothing can resolve refuses the plan instead of dropping the work', async () => {
    const { importsRoot, id, card } = await viewSession({
      visibleArtworkInvNos: [CREATED.invNo, 'TK-26-UNKNOWN'],
      createdWorks: [CREATED],
    });

    const refusal = await planImport(importsRoot, id).then(
      () => null,
      (error: unknown) => error as { code?: string; message?: string },
    );
    expect(refusal?.code).toBe('VISIBLE_WORK_UNRESOLVED');
    expect(refusal?.message).toContain('TK-26-UNKNOWN');
    expect(refusal?.message).toContain(card.baseName);
    expect(refusal?.message).not.toContain(CREATED.invNo);
    expect(getSession(importsRoot, id).stage).not.toBe('review');
  }, 120000);
});
