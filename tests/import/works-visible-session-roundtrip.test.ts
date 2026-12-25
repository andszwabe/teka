import fs from 'node:fs';
import os from 'node:os';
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
import type { SessionRecord } from '../../src/core/import-session/types';
import type { ImportContext } from '../../src/shared/import-context';
import type { ArtworkObjectEntry, IngestCard, IngestPlan } from '../../src/shared/types';
import { createShotSeriesDelivery } from './synthetic-deliveries';

/**
 * #14, end to end: an artwork described in one shot and named by a view in the next must reach the
 * archive. The wizard used to hold those works in React state only, so `planImport` saw none of them
 * and the view was written with "Works Visible (0)".
 */

const DATE = '2026-05-04T10:00:00.000Z';

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: 'Anna Nowak',
  eventName: 'Open Field',
  credit: '',
  year: '2026',
  venue: 'indica gallery',
  city: 'Warsaw',
  country: 'Poland',
  curator: '',
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Meret Oppenheim Katarzyna Kobro',
};

const tmpDirs: string[] = [];

afterAll(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

interface SeriesSession {
  vault: string;
  importsRoot: string;
  record: SessionRecord;
}

async function seriesSession(): Promise<SeriesSession> {
  const deliveryRoot = await createShotSeriesDelivery();
  tmpDirs.push(deliveryRoot);
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-works-visible-vault-'));
  tmpDirs.push(vault);
  const record = createSession({
    vault,
    branch: 'event',
    context: CONTEXT,
    dateIso: DATE,
  });
  const importsRoot = path.join(vault, 'imports');
  setSource(importsRoot, record.id, deliveryRoot, 'folder');
  await confirmImport(importsRoot, record.id);
  return { vault, importsRoot, record: getSession(importsRoot, record.id) };
}

function decideEveryCard(session: SeriesSession, cards: readonly IngestCard[]): void {
  for (const card of cards) {
    decideShot(session.importsRoot, session.record.id, card.cardId, 'artwork');
  }
}

function viewArtworks(plan: IngestPlan): ArtworkObjectEntry[][] {
  return plan.operations
    .filter((op) => op.metadata?.assetType === 'view')
    .map((op) => op.metadata?.artworks ?? []);
}

describe('a view archives the works the same session described (#14)', () => {
  it('carries a session-created artwork into the view`s ArtworkOrObject', async () => {
    const session = await seriesSession();
    const cards = await deriveSessionCards(session.importsRoot, session.record.id);
    decideEveryCard(session, cards);

    const artworkCard = cards[1];
    const viewCard = cards[0];
    decideShot(session.importsRoot, session.record.id, viewCard.cardId, 'view');
    describeShot(session.importsRoot, session.record.id, artworkCard.cardId, {
      artworkInvNo: 'TK-26-BLUEFIELD',
      workTitle: 'Blue Field',
      year: '2025',
      heightStr: '120',
      widthStr: '90',
      medium: 'oil on canvas',
    });
    describeShot(session.importsRoot, session.record.id, viewCard.cardId, {
      viewKind: 'Installation view',
      visibleArtworkInvNos: ['TK-26-BLUEFIELD'],
    });

    const { planId } = await planImport(session.importsRoot, session.record.id);
    const plan = getPlannedImport(planId);
    if (!plan) throw new Error('The plan handle did not resolve to a stored plan');

    // The view produces a master and a web derivative, each carrying the same ArtworkOrObject.
    const views = viewArtworks(plan);
    expect(views.length).toBeGreaterThan(0);
    for (const visible of views) {
      const blue = visible.find((w) => w.invNo === 'TK-26-BLUEFIELD');
      expect(blue).toBeDefined();
      expect(blue).toMatchObject({ title: 'Blue Field', year: '2025', heightCm: 120, widthCm: 90 });
    }
  }, 900000);
});
