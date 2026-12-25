import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import {
  ImportRefusalError,
  type SessionRecord,
} from '../../src/core/import-session/types';
import type { ImportContext } from '../../src/shared/import-context';
import type { ArtworkSummary, IngestCard } from '../../src/shared/types';
import { createShotSeriesDelivery } from './synthetic-deliveries';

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
let deliveryRoot = '';

beforeAll(async () => {
  deliveryRoot = await createShotSeriesDelivery();
  tmpDirs.push(deliveryRoot);
}, 120000);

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
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-plan-vault-'));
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

function decideEveryCard(
  session: SeriesSession,
  cards: readonly IngestCard[],
): void {
  for (const card of cards) {
    decideShot(session.importsRoot, session.record.id, card.cardId, 'artwork');
  }
}

describe('planImport on a shot series', () => {
  it('refuses with CARD_UNDECIDED and names the shot before any plan exists', async () => {
    const session = await seriesSession();
    const cards = await deriveSessionCards(session.importsRoot, session.record.id);
    expect(cards).toHaveLength(28);

    let caught: unknown;
    try {
      await planImport(session.importsRoot, session.record.id);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ImportRefusalError);
    const refusal = caught as ImportRefusalError;
    expect(refusal.code).toBe('CARD_UNDECIDED');
    expect(refusal.message).toContain(cards[0].baseName);
    expect(getSession(session.importsRoot, session.record.id).stage).not.toBe('review');
  }, 600000);

  it('builds 56 operations with 3 kept lines and a valid, collision-free plan', async () => {
    const session = await seriesSession();
    const cards = await deriveSessionCards(session.importsRoot, session.record.id);
    decideEveryCard(session, cards);

    const { planId, summary } = await planImport(session.importsRoot, session.record.id);

    expect(summary.willWrite).toBe(56);
    expect(summary.artworks).toBe(28);
    expect(summary.views).toBe(0);
    expect(summary.rejected).toBe(0);
    expect(summary.kept).toHaveLength(3);
    expect(summary.outlierLines).toHaveLength(0);

    const line009 = summary.kept.find((line) => line.file.includes('_009.jpg'));
    expect(line009).toBeDefined();
    expect(line009?.shot).toContain('009');
    expect(line009?.reason).toBe('a re-edit is archived instead');

    const line013 = summary.kept.find(
      (line) => line.file.includes('_013.jpg') && !line.file.includes('shadow ss'),
    );
    expect(line013).toBeDefined();
    expect(line013?.shot).toContain('013');
    expect(line013?.reason).toBe('a re-edit is archived instead');

    const uncertain013 = summary.kept.find((line) => line.file.includes('shadow ss'));
    expect(uncertain013).toBeDefined();
    expect(uncertain013?.shot).toContain('013');
    expect(uncertain013?.reason).toMatch(/cannot confirm/i);

    for (const line of summary.kept) {
      expect(line.shot.length).toBeGreaterThan(0);
      expect(line.file.length).toBeGreaterThan(0);
      expect(line.reason.length).toBeGreaterThan(0);
    }

    const plan = getPlannedImport(planId);
    if (!plan) throw new Error('The plan handle did not resolve to a stored plan');

    expect(plan.operations).toHaveLength(56);
    expect(plan.operations.filter((op) => op.imageRole === 'master')).toHaveLength(28);
    expect(plan.operations.filter((op) => op.imageRole === 'web')).toHaveLength(28);
    expect(plan.validation.valid).toBe(true);

    const targets = plan.operations.map((op) => op.targetPath.toLowerCase());
    expect(new Set(targets).size).toBe(targets.length);
  }, 900000);

  it('re-plans deterministically: two calls resolve the same operation targets', async () => {
    const session = await seriesSession();
    const cards = await deriveSessionCards(session.importsRoot, session.record.id);
    decideEveryCard(session, cards);

    const first = await planImport(session.importsRoot, session.record.id);
    const firstPlan = getPlannedImport(first.planId);
    const second = await planImport(session.importsRoot, session.record.id);
    const secondPlan = getPlannedImport(second.planId);
    if (!firstPlan || !secondPlan) throw new Error('A plan handle did not resolve');

    expect(firstPlan.operations.map((op) => op.targetPath).sort()).toEqual(
      secondPlan.operations.map((op) => op.targetPath).sort(),
    );
    expect(firstPlan.operations.map((op) => op.relativeTargetNfc).sort()).toEqual(
      secondPlan.operations.map((op) => op.relativeTargetNfc).sort(),
    );
  }, 900000);

  it('links a describe-recorded visible artwork and exposes validation failures', async () => {
    const session = await seriesSession();
    const cards = await deriveSessionCards(session.importsRoot, session.record.id);
    for (const card of cards) {
      decideShot(session.importsRoot, session.record.id, card.cardId, 'artwork');
    }

    // A view points at an artwork that already exists in the archive; without the archive's works
    // the recorded `visibleArtworkInvNos` is filtered out (ingest-draft.ts ~:772).
    const viewCard = cards[0];
    decideShot(session.importsRoot, session.record.id, viewCard.cardId, 'view');
    describeShot(session.importsRoot, session.record.id, viewCard.cardId, {
      viewKind: 'Installation view',
      visibleArtworkInvNos: ['TK-26-EXIST'],
    });

    // A Windows-reserved title is invalid as a folder segment, exactly the naming engine's set.
    const invalidCard = cards[1];
    describeShot(session.importsRoot, session.record.id, invalidCard.cardId, {
      workTitle: 'CON',
    });

    const existing: ArtworkSummary = {
      artworkInvNo: 'TK-26-EXIST',
      title: 'Existing Work',
      creator: 'Meret Oppenheim Katarzyna Kobro',
      year: '2025',
      dimensionsRaw: null,
      heightCm: null,
      widthCm: null,
      depthCm: null,
      medium: null,
      copyright: null,
      stackCount: 1,
      folderPathNfc: null,
    };

    const { planId, summary } = await planImport(session.importsRoot, session.record.id, {
      existingArtworks: [existing],
    });

    expect(summary.validationValid).toBe(true);
    expect(summary.failedCards).toHaveLength(1);
    expect(summary.failedCards?.[0].cardId).toBe(invalidCard.cardId);
    expect(summary.failedCards?.[0].reason).toMatch(/con/i);

    const plan = getPlannedImport(planId);
    if (!plan) throw new Error('The plan handle did not resolve to a stored plan');
    expect(plan.operations.some((op) => op.cardId === invalidCard.cardId)).toBe(false);
    const viewOp = plan.operations.find((op) => op.metadata?.assetType === 'view');
    expect(viewOp).toBeDefined();
    expect(viewOp?.metadata?.artworks?.[0]?.invNo).toBe('TK-26-EXIST');
    expect(viewOp?.metadata?.artworks?.[0]?.title).toBe('Existing Work');
  }, 900000);
});
