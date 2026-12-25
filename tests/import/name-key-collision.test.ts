import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { planIngest } from '../../src/core/ingest/ingest-engine';
import type {
  ArtworkObjectEntry,
  ArtworkSummary,
  IngestCard,
  IngestItemDecision,
  IngestRequest,
} from '../../src/shared/types';

/**
 * S5B-06: a folder name collision stops the card that would merge two works. A reservation belongs
 * to an `invNo`: the same work may stack (`_01`, `_02`), a different work is refused with
 * `NAME_KEY_COLLISION` and a sentence naming both titles. Nothing is written, nothing is renamed,
 * and the other cards are planned exactly as before.
 */

function card(id: string, capturedAtIso = '2026-05-04'): IngestCard {
  return {
    cardId: id,
    baseName: `DSC_${id}`,
    previewFsPath: `/delivery/DSC_${id}.jpg`,
    hasJpeg: true,
    hasDerivative: false,
    hasMaster: false,
    hasRaw: false,
    seq: null,
    seriesTemplate: `DSC_${id}`,
    flags: [],
    files: [
      {
        rawFsPath: `/delivery/DSC_${id}.jpg`,
        fileNameNfc: `DSC_${id}.jpg`,
        extension: '.jpg',
        imageRole: 'web',
        mediaFamily: 'raster',
        pixelWidth: 4000,
        pixelHeight: 3000,
        stSize: 1234,
        isDataless: false,
        verdict: 'verified',
        qualityHint: null,
        reducedCopy: false,
        variantLabel: null,
        flags: [],
        capturedAtIso,
      },
    ],
  };
}

function artwork(
  invNo: string,
  title: string,
  heightCm: number,
  widthCm: number,
): ArtworkObjectEntry {
  return {
    invNo,
    title,
    creator: 'Katarzyna Kobro',
    year: '2026',
    medium: 'oil on canvas',
    heightCm,
    widthCm,
    depthCm: null,
    dimensionsRaw: `${heightCm} × ${widthCm} cm`,
    copyright: null,
  };
}

function item(cardId: string, entry: ArtworkObjectEntry): IngestItemDecision {
  return {
    cardId,
    classification: 'artwork',
    shotVariant: 'wall',
    artwork: entry,
  };
}

function request(items: IngestItemDecision[]): IngestRequest {
  return {
    branch: 'studio',
    inputFolder: '/delivery',
    targetArchiveRoot: '/archive',
    studio: {
      year: '2026',
      photographer: 'Marta Nowak',
      credit: '',
      artistName: 'Katarzyna Kobro',
      defaultMedium: 'oil on canvas',
      defaultCopyright: '',
    },
    items,
    settings: { jpegLongEdge: 2400 },
  };
}

const planOptions = { now: () => '2026-07-10T09:00:00.000Z' };

/** The plan's operations with the one volatile field (`opId`) removed, for a byte-identical diff. */
function normalisedOperations(plan: Awaited<ReturnType<typeof planIngest>>) {
  return plan.operations.map((op) => ({
    cardId: op.cardId,
    cardBaseName: op.cardBaseName,
    action: op.action,
    sourcePath: op.sourcePath,
    targetPath: op.targetPath,
    relativeTargetNfc: op.relativeTargetNfc,
    imageRole: op.imageRole,
    metadata: op.metadata ?? null,
    textContent: op.textContent ?? null,
  }));
}

describe('S5B-06 name-key collision gate', () => {
  it('refuses the second work instead of seq-suffixing it into the first work’s folder', async () => {
    const plan = await planIngest(
      request([
        item('card-a', artwork('TK-26-AAAAA', '-No title bajka', 40, 30)),
        item('card-b', artwork('TK-26-BBBBB', 'No title bajka', 40, 30)),
      ]),
      [card('card-a'), card('card-b')],
      [],
      planOptions,
    );

    // The first card is planned normally; the second is a card-scoped failure, not a plan-wide one.
    expect(plan.plannedCardIds).toEqual(['card-a']);
    expect(plan.failedCards).toHaveLength(1);
    const failure = plan.failedCards![0];
    expect(failure.cardId).toBe('card-b');
    expect(failure.code).toBe('NAME_KEY_COLLISION');

    // A sentence naming both titles — never a bare code.
    expect(failure.reason).toContain('No title bajka');
    expect(failure.reason).toContain('-No title bajka');
    expect(failure.reason).toContain('in this import');
    expect(failure.reason).toContain('rename one of them');

    // No file of the second card appears in the plan, and the shared folder is not `_01`-suffixed.
    const targets = plan.operations.map((op) => op.targetPath);
    expect(targets).toHaveLength(1);
    expect(targets[0]).toContain('/archive/2026/no-title-bajka_40x30cm/');
    expect(targets.join('\n')).not.toContain('DSC_card-b');
    expect(targets.join('\n')).not.toMatch(/no-title-bajka_40x30cm_01/);
  });

  it('keeps the seq path intact: one work with three stacks gets no suffix, _01 and _02', async () => {
    const sameWork = artwork('TK-26-SAME1', 'Laka noc', 40, 30);
    const plan = await planIngest(
      request([
        item('card-a', sameWork),
        item('card-b', sameWork),
        item('card-c', sameWork),
      ]),
      [card('card-a'), card('card-b'), card('card-c')],
      [],
      planOptions,
    );

    expect(plan.failedCards ?? []).toHaveLength(0);
    expect(plan.plannedCardIds).toEqual(['card-a', 'card-b', 'card-c']);
    const names = plan.operations.map((op) => path.basename(op.targetPath));
    expect(names).toEqual([
      'laka-noc_40x30cm_web_wall.jpg',
      'laka-noc_40x30cm_web_wall_01.jpg',
      'laka-noc_40x30cm_web_wall_02.jpg',
    ]);
    // One folder, one artwork — the folder itself never gets a sequence suffix.
    const folders = new Set(plan.operations.map((op) => path.dirname(op.targetPath)));
    expect([...folders]).toEqual(['/archive/2026/laka-noc_40x30cm']);
  });

  it('catches a collision with a committed work by title key + year, naming its stored title', async () => {
    const existing: ArtworkSummary = {
      artworkInvNo: 'TK-26-EXIST',
      title: '-No title bajka',
      creator: 'Katarzyna Kobro',
      year: '2026',
      dimensionsRaw: '40 × 30 cm',
      heightCm: 40,
      widthCm: 30,
      depthCm: null,
      medium: 'oil on canvas',
      media: [],
      copyright: null,
      stackCount: 1,
      folderPathNfc: '/archive/2026/no-title-bajka_40x30cm',
    };

    const plan = await planIngest(
      request([item('card-b', artwork('TK-26-NEW01', 'No title bajka', 40, 30))]),
      [card('card-b')],
      [existing],
      planOptions,
    );

    expect(plan.operations).toHaveLength(0);
    expect(plan.failedCards).toHaveLength(1);
    expect(plan.failedCards![0].code).toBe('NAME_KEY_COLLISION');
    expect(plan.failedCards![0].reason).toContain('-No title bajka');
    expect(plan.failedCards![0].reason).toContain('No title bajka');
    expect(plan.failedCards![0].reason).toContain('2026');
  });

  it('plans a clean two-card session byte-identically to the run before the gate', async () => {
    const plan = await planIngest(
      request([
        item('card-a', artwork('TK-26-AAAAA', 'Laka noc', 40, 30)),
        item('card-b', artwork('TK-26-BBBBB', 'Ciche ogrody', 50, 70)),
      ]),
      [card('card-a'), card('card-b')],
      [],
      planOptions,
    );

    expect(plan.failedCards ?? []).toHaveLength(0);
    const golden = JSON.parse(
      fs.readFileSync(
        path.join(
          process.cwd(),
          'tests/fixtures/name-key-collision/clean-plan-before.json',
        ),
        'utf8',
      ),
    ) as unknown;
    expect(normalisedOperations(plan)).toEqual(golden);
  });
});
