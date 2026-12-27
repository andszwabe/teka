import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  executeIngestPlan,
  planIngest,
  scanIncomingFolder,
} from '../../src/core/ingest/ingest-engine';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { confirmImport } from '../../src/core/import-session/copy';
import { getPlannedImport, planImport } from '../../src/core/import-session/plan';
import {
  createSession,
  decideShot,
  describeShot,
  getSessionWithContext,
  setSource,
} from '../../src/core/import-session/service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { parseDualLayerMetadata } from '../../src/core/metadata/reader';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  cardDraftFromSession,
  cardDraftToDescribePatch,
} from '../../src/shared/card-draft-session';
import {
  IMPORT_CONTEXT_FILE,
  applyImportContextToDefaults,
  type ImportContext,
} from '../../src/shared/import-context';
import { applyEventSelection, type EventDraft } from '../../src/shared/import-wizard-rules';
import {
  buildIngestItemDecisions,
  createDefaultBatchDefaults,
  createInitialCardDraft,
} from '../../src/shared/ingest-draft';
import { typeFirstPerson } from '../../src/shared/person-names';
import type { IngestCard, IngestItemDecision, IngestRequest } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';
import { createShotSeriesDelivery } from './synthetic-deliveries';

// One name holds a comma: names are never split.
const CURATORS = ['Harald Szeemann', 'Hopps, Walter'];
const TEXT_AUTHORS = ['Marcel Broodthaers', 'Meret Oppenheim'];

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: '',
  eventName: 'Example Show',
  credit: '',
  year: '2026',
  venue: 'Example Gallery',
  city: '',
  country: '',
  curator: CURATORS,
  exhibitionTextAuthor: TEXT_AUTHORS,
  untitledWord: 'untitled',
  withArtists: [],
};

describe('an import writes every curator and text author', () => {
  let engine: PersistentExifToolEngine;
  let root: string;
  let runs = 0;

  beforeAll(() => {
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
    root = createTempDir('teka-import-people-');
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(root);
  });

  /** Imports one view whose delivered file already names a curator and a text author. */
  async function importView(
    people: { curator: string[]; exhibitionTextAuthor?: string[] },
    decision: Partial<IngestItemDecision> = {},
  ) {
    const runDir = path.join(root, `run-${(runs += 1)}`);
    const deliveryDir = path.join(runDir, 'delivery');
    const archiveDir = path.join(runDir, 'archive');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    const blank = path.join(runDir, 'blank.jpg');
    fs.writeFileSync(blank, await makeJpegBuffer(1200, 900));
    const delivered = path.join(deliveryDir, 'shot.jpg');
    await engine.writeMetadataToStaging(blank, delivered, [], {
      'XMP-iptcExt:Contributor': [
        { Name: 'Delivered Curator', Role: ['curator'] },
        { Name: 'Delivered Author', Role: ['text-author'] },
      ],
    });
    const before = parseDualLayerMetadata(await engine.readRawTags(delivered));
    expect(before.curator).toEqual(['Delivered Curator']);
    expect(before.exhibitionTextAuthor).toEqual(['Delivered Author']);

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(runDir, 'cache'),
    });
    const cards = await scanIncomingFolder(deliveryDir, platform);
    expect(cards).toHaveLength(1);
    const request: IngestRequest = {
      branch: 'exhibition',
      inputFolder: deliveryDir,
      targetArchiveRoot: archiveDir,
      exhibition: {
        showKind: 'solo',
        year: '2026',
        showTitle: 'Example Show',
        venue: 'Example Gallery',
        city: '',
        country: '',
        photographer: '',
        credit: '',
        exhibitionText: 'A short text.',
        textFormat: 'md',
        ...people,
      },
      items: [
        { cardId: cards[0].cardId, classification: 'view', viewKind: 'install', ...decision },
      ],
    };
    const plan = await planIngest(request, cards);
    const embedded = plan.operations.find((op) => op.action === 'embed_and_copy');
    if (!embedded) throw new Error('The import planned no embedded copy.');
    const text = plan.operations.find((op) => op.action === 'write_text')?.textContent ?? '';
    await executeIngestPlan(plan, {
      platform,
      exiftool: engine,
      stagingRootDir: path.join(runDir, 'cache', 'staging'),
    });
    const meta = parseDualLayerMetadata(await engine.readRawTags(embedded.targetPath));
    return { meta, text };
  }

  it('two of each reach the file and replace the people it was delivered with', async () => {
    const { meta, text } = await importView({
      curator: CURATORS,
      exhibitionTextAuthor: TEXT_AUTHORS,
    });
    expect(meta.curator).toEqual(CURATORS);
    expect(meta.exhibitionTextAuthor).toEqual(TEXT_AUTHORS);
    expect(text).toContain(`- Author: ${TEXT_AUTHORS.join('; ')}`);
  });

  it('naming nobody also replaces them, like a blank event title or venue', async () => {
    const { meta } = await importView({ curator: [] });
    expect(meta.curator).toBeNull();
    expect(meta.exhibitionTextAuthor ?? null).toBeNull();
  });

  it('a shot`s own list wins over the event`s, and an empty one means nobody', async () => {
    const own = await importView({ curator: CURATORS }, { curator: ['Alexander Dorner', 'Arnold Rüdlinger'] });
    expect(own.meta.curator).toEqual(['Alexander Dorner', 'Arnold Rüdlinger']);
    const none = await importView({ curator: CURATORS }, { curator: [] });
    expect(none.meta.curator).toBeNull();
  });
});

describe('people lists in a saved import', () => {
  const tmpDirs: string[] = [];

  afterAll(() => {
    for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  function tempVault(): string {
    const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-people-vault-'));
    tmpDirs.push(vault);
    return vault;
  }

  it('a resumed session plans both lists, and a shot saved in the old form keeps its curator', async () => {
    const delivery = await createShotSeriesDelivery();
    tmpDirs.push(delivery);
    const vault = tempVault();
    const importsRoot = path.join(vault, 'imports');
    const { id } = createSession({ vault, branch: 'event', context: CONTEXT });
    setSource(importsRoot, id, delivery, 'folder');
    await confirmImport(importsRoot, id);

    const { context } = getSessionWithContext(importsRoot, id);
    expect(context?.curator).toEqual(CURATORS);
    expect(context?.exhibitionTextAuthor).toEqual(TEXT_AUTHORS);

    const cards = await deriveSessionCards(importsRoot, id);
    for (const card of cards) decideShot(importsRoot, id, card.cardId, 'view');
    describeShot(importsRoot, id, cards[1].cardId, {
      curator: 'Alexander Dorner',
      dirtyFieldsJson: JSON.stringify({ curator: true }),
    });

    const plan = getPlannedImport((await planImport(importsRoot, id)).planId);
    if (!plan) throw new Error('The plan handle did not resolve to a stored plan');
    const metaOf = (card: IngestCard) =>
      plan.operations.find((op) => op.cardId === card.cardId && op.metadata)?.metadata;
    expect(metaOf(cards[0])?.curator).toEqual(CURATORS);
    expect(metaOf(cards[0])?.exhibitionTextAuthor).toEqual(TEXT_AUTHORS);
    expect(metaOf(cards[1])?.curator).toEqual(['Alexander Dorner']);
  }, 900000);

  it('loads an import.json that still holds single names', () => {
    const vault = tempVault();
    const importsRoot = path.join(vault, 'imports');
    const { id } = createSession({ vault, branch: 'event', context: CONTEXT });
    const file = path.join(getSessionWithContext(importsRoot, id).sessionDir, IMPORT_CONTEXT_FILE);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const old = { ...saved, curator: 'Hopps, Walter', exhibitionTextAuthor: 'Meret Oppenheim' };
    fs.writeFileSync(file, JSON.stringify(old));

    const { context } = getSessionWithContext(importsRoot, id);
    expect(context?.curator).toEqual(['Hopps, Walter']);
    expect(context?.exhibitionTextAuthor).toEqual(['Meret Oppenheim']);

    const defaults = applyImportContextToDefaults(
      createDefaultBatchDefaults(),
      old as unknown as ImportContext,
    );
    expect(defaults.curator).toEqual(['Hopps, Walter']);
    expect(defaults.exhibitionTextAuthor).toEqual(['Meret Oppenheim']);
  });

  it('a shot draft round-trips two curators and accepts the old single name', () => {
    const defaults = applyImportContextToDefaults(createDefaultBatchDefaults(), CONTEXT);
    const draft = createInitialCardDraft(defaults);
    expect(draft.curator).toEqual(CURATORS);
    const reload = (describe: Record<string, string | string[]>) =>
      cardDraftFromSession(defaults, { classification: 'view', describe }).curator;
    const saved = JSON.parse(JSON.stringify(cardDraftToDescribePatch(draft))) as Record<
      string,
      string | string[]
    >;
    expect(reload(saved)).toEqual(CURATORS);
    expect(reload({ curator: 'Hopps, Walter' })).toEqual(['Hopps, Walter']);
    expect(reload({ curator: '' })).toEqual([]);
    expect(reload({ curator: [] })).toEqual([]);
    expect(reload({})).toEqual(CURATORS);
  });

  it('an edited shot hands its whole list to the plan', () => {
    const defaults = applyImportContextToDefaults(createDefaultBatchDefaults(), CONTEXT);
    const card = { cardId: 'c1', baseName: 'shot', files: [] } as unknown as IngestCard;
    const draft = createInitialCardDraft(defaults, card);
    draft.classification = 'view';
    draft.curator = typeFirstPerson(draft.curator, 'Alexander Dorner ');
    draft.dirtyFields = { curator: true };
    const [decision] = buildIngestItemDecisions([card], { c1: draft }, [], defaults);
    expect(decision.curator).toEqual(['Alexander Dorner', CURATORS[1]]);
  });
});

describe('the single-name editor over a list', () => {
  it('keeps the text as typed and the people after it; emptied means nobody', () => {
    expect(typeFirstPerson(CURATORS, 'Alexander ')).toEqual(['Alexander ', CURATORS[1]]);
    expect(typeFirstPerson([], 'A')).toEqual(['A']);
    expect(typeFirstPerson(CURATORS, '')).toEqual([]);
  });

  it('choosing an event fills all its curators and leaves a typed one alone', () => {
    const draft: EventDraft = {
      kind: 'gallery',
      eventName: '',
      eventNameDirty: false,
      openingDate: '2026-05-04',
      closingDate: '',
      venue: '',
      hostGalleries: [],
      curator: [],
      exhibitionTextAuthor: TEXT_AUTHORS,
      photographer: '',
      city: '',
      country: '',
      credit: '',
    };
    const event = {
      eventId: 'e1',
      title: 'Example Show',
      kind: null,
      year: '2026',
      venue: null,
      city: null,
      country: null,
      curators: CURATORS,
    };
    const filled = applyEventSelection({ draft, event, manualFields: {}, autofilledFields: {} });
    expect(filled.draft.curator).toEqual(CURATORS);
    expect(filled.draft.exhibitionTextAuthor).toEqual(TEXT_AUTHORS);
    expect(filled.autofilledFields.curator).toBe(true);

    const cleared = applyEventSelection({
      draft: filled.draft,
      event: { ...event, curators: [] },
      manualFields: {},
      autofilledFields: filled.autofilledFields,
    });
    expect(cleared.draft.curator).toEqual([]);

    const typed = applyEventSelection({
      draft: { ...draft, curator: ['Alexander Dorner'] },
      event,
      manualFields: { curator: true },
      autofilledFields: {},
    });
    expect(typed.draft.curator).toEqual(['Alexander Dorner']);
  });
});
