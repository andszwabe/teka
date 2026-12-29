import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cardDraftClassification,
  cardDraftToDescribePatch,
} from '../../src/shared/card-draft-session';
import type {
  ImportReply,
  ImportSessionView,
  ImportShotView,
} from '../../src/shared/import-session';
import {
  createDefaultBatchDefaults,
  createInitialCardDraft,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import type {
  ArchiveFieldSuggestions,
  ArtistProfile,
  ArtworkObjectEntry,
  ArtworkSummary,
  IngestCard,
  IngestDefaults,
  UserProfile,
} from '../../src/shared/types';
import { createFakeDom } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const VAULT_ROOT = '/vault';
const SESSION_ID = 'ses_rename_dialog';
const SESSION_FOLDER = '2026-12-28-rename-dialog';
const SESSION_DIR = `${VAULT_ROOT}/imports/${SESSION_FOLDER}`;

const WORK: ArtworkObjectEntry = {
  invNo: 'TK-26-A',
  title: 'Blue Horse',
  creator: 'Marcel Broodthaers',
  year: '1968',
  medium: null,
  heightCm: null,
  widthCm: null,
  depthCm: null,
  dimensionsRaw: null,
  copyright: null,
};

interface IngestWizardProps {
  defaultArchiveRoot: string | null;
  archiveArtworks: ArtworkSummary[];
  onClose: () => void;
  onCompleted: (targetArchiveRoot: string) => Promise<void>;
  pendingResumeId?: string | null;
  onPendingResumeConsumed?: () => void;
}

interface IngestWizardModule {
  IngestWizard: React.FC<IngestWizardProps>;
}

interface FakeKeyEventInit {
  bubbles?: boolean;
  cancelable?: boolean;
  key?: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

type FakeKeyEventCtor = new (type: string, init?: FakeKeyEventInit) => object;

function makeCard(cardId: string, baseName: string): IngestCard {
  const fsPath = `${SESSION_DIR}/edited/${baseName}.jpg`;
  return {
    cardId,
    baseName,
    seq: 1,
    seriesTemplate: baseName,
    files: [
      {
        rawFsPath: fsPath,
        fileNameNfc: `${baseName}.jpg`,
        extension: '.jpg',
        imageRole: 'master',
        mediaFamily: 'raster',
        pixelWidth: 2400,
        pixelHeight: 1600,
        stSize: 1_000_000,
        isDataless: false,
        verdict: 'verified',
        qualityHint: 'high',
        reducedCopy: false,
        variantLabel: null,
        flags: [],
      },
    ],
    previewFsPath: fsPath,
    hasJpeg: true,
    hasDerivative: false,
    hasMaster: true,
    hasRaw: false,
    flags: [],
  };
}

function makeShot(card: IngestCard, patch: Partial<CardDraft>): ImportShotView {
  const defaults = createDefaultBatchDefaults();
  const draft: CardDraft = {
    ...createInitialCardDraft(defaults, card),
    ...patch,
  };
  return {
    classification: cardDraftClassification(draft.classification),
    masterPickFsPath: null,
    excludedFsPaths: [],
    describe: cardDraftToDescribePatch(draft),
    updatedAt: '2026-12-28T12:00:00.000Z',
  };
}

function makeArtistProfile(): ArtistProfile {
  return {
    artistName: 'Marcel Broodthaers',
    defaultMedium: '',
    defaultCopyright: '',
    defaultCity: '',
    defaultCountry: '',
  };
}

function makeUserProfile(): UserProfile {
  return {
    displayName: 'Marcel Broodthaers',
    role: 'artist',
  };
}

function makeIngestDefaults(): IngestDefaults {
  return {
    defaultMedia: [],
    defaultTypes: [],
    creditTemplate: '',
    requiredFields: [],
    viewKinds: ['install'],
    untitledWord: 'untitled',
  };
}

function makeArchiveSuggestions(): ArchiveFieldSuggestions {
  return {
    people: [],
    venues: [],
    cities: [],
    countries: [],
    curators: [],
    photographers: [],
    credits: [],
    eventNames: [],
    mediums: [],
  };
}

function makeSessionFixture() {
  const card1 = makeCard('card-1', 'shot_01');
  const card2 = makeCard('card-2', 'shot_02');
  const card3 = makeCard('card-3', 'shot_03');
  const cards = [card1, card2, card3];
  const view: ImportSessionView = {
    record: {
      schemaVersion: 2,
      id: SESSION_ID,
      branch: 'event',
      folderName: SESSION_FOLDER,
      stage: 'describe',
      createdAt: '2026-12-28T12:00:00.000Z',
      updatedAt: '2026-12-28T12:00:00.000Z',
      rawsDecision: null,
      sourcePath: '/incoming',
      sourceKind: 'folder',
      shots: {
        [card1.cardId]: makeShot(card1, {
          classification: 'artwork',
          artworkInvNo: WORK.invNo,
          workTitle: WORK.title,
        }),
        [card2.cardId]: makeShot(card2, {
          classification: 'artwork',
          artworkInvNo: WORK.invNo,
          workTitle: WORK.title,
        }),
        [card3.cardId]: makeShot(card3, {
          classification: 'view',
          visibleArtworkInvNos: [WORK.invNo],
          createdWorks: [WORK],
        }),
      },
      splits: [],
      joins: [],
    },
    context: null,
    sessionDir: SESSION_DIR,
  };
  return { cards, view };
}

const DELIVERED = 'Delivered Photographer';
const EDITED = 'Edited Photographer';

/** Three open shots, one already archived and one rejected, all by the same photographer. */
function makePhotographerFixture(): ReturnType<typeof makeSessionFixture> {
  const cards = [1, 2, 3, 4, 5].map((n) => makeCard(`card-${n}`, `shot_0${n}`));
  const classifications = ['artwork', 'artwork', 'view', 'artwork', 'exclude'] as const;
  const shots: Record<string, ImportShotView> = {};
  cards.forEach((card, i) => {
    shots[card.cardId] = makeShot(card, {
      classification: classifications[i],
      photographer: DELIVERED,
      dirtyFields: { photographer: true },
    });
  });
  shots['card-4'] = { ...shots['card-4'], committedAt: '2026-12-28T12:00:30.000Z' };
  const { view } = makeSessionFixture();
  return { cards, view: { ...view, record: { ...view.record, shots } } };
}

describe('mistyped-title rename confirmation dialog (S6-17)', () => {
  let server: ViteDevServer;
  let wizardMod: IngestWizardModule;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    wizardMod = (await server.ssrLoadModule(
      '/src/renderer/components/IngestWizard.tsx',
    )) as unknown as IngestWizardModule;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
  });

  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const KeyEvent = () => dom.FakeEvent as unknown as FakeKeyEventCtor;

  async function waitForTestId(testId: string, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const el = find(testId);
      if (el) return el;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    throw new Error(`Timed out waiting for data-testid="${testId}"`);
  }

  async function mountDescribeWithSharedWork(
    { cards, view } = makeSessionFixture(),
    readyTestId = 'ingest-title-input',
    extraTeka: Record<string, unknown> = {},
  ) {
    const persisted = new Map<string, Record<string, string | string[]>>();
    const describeImportShot = vi.fn(
      async (
        _root: string,
        _sessionId: string,
        cardId: string,
        patch: Record<string, string | string[]>,
      ): Promise<ImportReply<ImportShotView>> => {
        persisted.set(cardId, patch);
        return {
          schemaVersion: 2,
          ok: true,
          data: {
            classification: view.record.shots[cardId]?.classification ?? null,
            masterPickFsPath: null,
            excludedFsPaths: [],
            describe: patch,
            updatedAt: '2026-12-28T12:01:00.000Z',
          },
        };
      },
    );
    const getImportPlan = vi.fn(
      async (): Promise<ImportReply<never>> => ({
        schemaVersion: 2,
        ok: false,
        code: 'STOP',
        message: 'stop',
        nextSteps: [],
      }),
    );

    (dom.win as { teka?: Record<string, unknown> }).teka = {
      listResumableImports: vi.fn(async () => ({ schemaVersion: 2, ok: true, data: [] })),
      getImportSessionView: vi.fn(
        async (): Promise<ImportReply<ImportSessionView>> => ({
          schemaVersion: 2,
          ok: true,
          data: view,
        }),
      ),
      getImportCards: vi.fn(
        async (): Promise<ImportReply<IngestCard[]>> => ({
          schemaVersion: 2,
          ok: true,
          data: cards,
        }),
      ),
      describeImportShot,
      getImportPlan,
      getArtistProfile: vi.fn(async () => makeArtistProfile()),
      getUserProfile: vi.fn(async () => makeUserProfile()),
      getIngestDefaults: vi.fn(async () => makeIngestDefaults()),
      getVaultLanguages: vi.fn(async () => ({ mainLanguage: 'en', secondLanguage: null })),
      getArchiveFieldSuggestions: vi.fn(async () => makeArchiveSuggestions()),
      suggestField: vi.fn(async () => []),
      recordSessionSuggestion: vi.fn(async () => {}),
      nextStudioImportName: vi.fn(async () => 'studio_import_1'),
      ...extraTeka,
    };

    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(wizardMod.IngestWizard, {
          defaultArchiveRoot: VAULT_ROOT,
          archiveArtworks: [],
          onClose: vi.fn(),
          onCompleted: vi.fn(async () => {}),
          pendingResumeId: SESSION_ID,
          onPendingResumeConsumed: vi.fn(),
        }),
      );
    });

    await waitForTestId(readyTestId);
    if (readyTestId === 'ingest-title-input') {
      expect(
        dom.container.querySelector('[data-card-id="card-1"]')?.getAttribute('aria-selected'),
      ).toBe('true');
    }
    return { persisted, describeImportShot, getImportPlan };
  }

  async function triggerNearMissModal(newTitle = 'Blue Hores'): Promise<void> {
    const input = find('ingest-title-input');
    expect(input).not.toBeNull();
    const nativeValueSetter = Object.getOwnPropertyDescriptor(
      dom.FakeElement.prototype,
      'value',
    )?.set;
    await act(async () => {
      // React's onChange polyfill in this environment reads the value on keyup, not just input.
      input!.dispatchEvent(new dom.FakeEvent('focusin', { bubbles: true }));
      nativeValueSetter?.call(input, newTitle);
      input!.dispatchEvent(new dom.FakeEvent('input', { bubbles: true }));
      input!.dispatchEvent(new dom.FakeEvent('keyup', { bubbles: true }));
    });
    await act(async () => {
      input!.dispatchEvent(
        new (KeyEvent())('keydown', { bubbles: true, cancelable: true, key: 'Enter' }),
      );
    });
    await waitForTestId('title-rename-ask');
  }

  async function selectCardRow(cardId: string): Promise<void> {
    const row = dom.container.querySelector(`[data-card-id="${cardId}"]`);
    expect(row, cardId).not.toBeNull();
    await act(async () => {
      row!.click();
    });
  }

  async function dispatchWindowKey(init: FakeKeyEventInit): Promise<void> {
    await act(async () => {
      dom.win.dispatchEvent(
        new (KeyEvent())('keydown', { bubbles: true, cancelable: true, ...init }),
      );
    });
  }

  it('shows the confirmation modal with both buttons and labels and blocks navigation and Ctrl+Enter while open', async () => {
    const { getImportPlan } = await mountDescribeWithSharedWork();
    await triggerNearMissModal('Blue Hores');

    const dialog = find('title-rename-ask');
    expect(dialog).not.toBeNull();
    expect(dialog!.getAttribute('role')).toBe('dialog');
    expect(dialog!.getAttribute('aria-modal')).toBe('true');
    expect(dialog!.textContent).toContain('Blue Horse');
    expect(dialog!.textContent).toContain('Blue Hores');

    const makeNewBtn = find('title-rename-make-new');
    const renameAllBtn = find('title-rename-all');
    expect(makeNewBtn?.textContent).toBe('Make a new work');
    expect(renameAllBtn?.textContent).toBe('Rename for all');

    for (const keyInit of [
      { key: 'ArrowDown' },
      { key: 'ArrowRight' },
      { key: 'j' },
      { key: 'ArrowUp' },
      { key: 'ArrowLeft' },
      { key: 'k' },
      { key: 'Tab', ctrlKey: true },
      { key: 'Tab', ctrlKey: true, shiftKey: true },
    ]) {
      await dispatchWindowKey(keyInit);
      expect(
        dom.container.querySelector('[data-card-id="card-1"]')?.getAttribute('aria-selected'),
      ).toBe('true');
    }

    await dispatchWindowKey({ key: 'Enter', ctrlKey: true });
    await dispatchWindowKey({ key: 'Enter', metaKey: true });
    expect(getImportPlan).toHaveBeenCalledTimes(0);
    expect(find('title-rename-ask')).not.toBeNull();
  });

  it('Rename for all renames the work across all shots and views and closes the modal', async () => {
    const { persisted, getImportPlan } = await mountDescribeWithSharedWork();
    await triggerNearMissModal('Blue Hores');

    await act(async () => {
      find('title-rename-all')!.click();
    });
    expect(find('title-rename-ask')).toBeNull();
    expect(find('ingest-title-pill')?.textContent).toContain('Blue Hores');

    await selectCardRow('card-2');
    expect(find('ingest-title-input')?.value).toBe('Blue Hores');

    await selectCardRow('card-3');
    const viewChips = dom.container.querySelectorAll('[data-testid="ingest-works-visible-chip"]');
    expect(viewChips.map((chip) => chip.textContent).join(' ')).toContain('Blue Hores');

    expect(persisted.get('card-1')).toMatchObject({
      artworkInvNo: WORK.invNo,
      workTitle: 'Blue Hores',
    });
    expect(persisted.get('card-2')).toMatchObject({
      artworkInvNo: WORK.invNo,
      workTitle: 'Blue Hores',
    });
    const viewCreatedWorks = JSON.parse(
      String(persisted.get('card-3')?.createdWorksJson ?? '[]'),
    ) as ArtworkObjectEntry[];
    expect(viewCreatedWorks[0]).toMatchObject({ invNo: WORK.invNo, title: 'Blue Hores' });

    await dispatchWindowKey({ key: 'ArrowUp' });
    expect(
      dom.container.querySelector('[data-card-id="card-2"]')?.getAttribute('aria-selected'),
    ).toBe('true');
    await dispatchWindowKey({ key: 'Enter', ctrlKey: true });
    expect(getImportPlan).toHaveBeenCalledTimes(1);
  });

  it('Make a new work creates a second work, keeps the first on other shots, and closes the modal', async () => {
    const { persisted } = await mountDescribeWithSharedWork();
    await triggerNearMissModal('Blue Hores');

    await act(async () => {
      find('title-rename-make-new')!.click();
    });
    expect(find('title-rename-ask')).toBeNull();
    expect(find('ingest-title-pill')?.textContent).toContain('Blue Hores');

    await selectCardRow('card-2');
    expect(find('ingest-title-input')?.value).toBe('Blue Horse');

    await selectCardRow('card-3');
    const viewChips = dom.container.querySelectorAll('[data-testid="ingest-works-visible-chip"]');
    expect(viewChips.map((chip) => chip.textContent).join(' ')).toContain('Blue Horse');
    expect(viewChips.map((chip) => chip.textContent).join(' ')).not.toContain('Blue Hores');

    const card1Patch = persisted.get('card-1');
    expect(card1Patch?.workTitle).toBe('Blue Hores');
    expect(card1Patch?.artworkInvNo).toBeTruthy();
    expect(card1Patch?.artworkInvNo).not.toBe(WORK.invNo);
    expect(persisted.has('card-2')).toBe(false);
    expect(persisted.has('card-3')).toBe(false);
  });

  it('Enter lands on Rename for all, and Esc goes back to the title without deciding (S6-32)', async () => {
    const { persisted } = await mountDescribeWithSharedWork();
    await triggerNearMissModal('Blue Hores');
    const doc = dom.doc as { activeElement: { getAttribute(name: string): string | null } };
    expect(doc.activeElement.getAttribute('data-testid')).toBe('title-rename-all');

    await dispatchWindowKey({ key: 'Escape' });
    expect(find('title-rename-ask')).toBeNull();
    expect(doc.activeElement.getAttribute('data-testid')).toBe('ingest-title-input');
    expect(find('ingest-title-input')?.value).toBe('Blue Hores');

    // Nothing was decided, so Enter asks the same question again.
    await act(async () => {
      find('ingest-title-input')!.dispatchEvent(
        new (KeyEvent())('keydown', { bubbles: true, cancelable: true, key: 'Enter' }),
      );
    });
    await waitForTestId('title-rename-ask');
    expect(persisted.has('card-2')).toBe(false);
  });

  it('A classifies all remaining shots, and Ctrl+Z or Undo takes it back (S6-32)', async () => {
    const fixture = makePhotographerFixture();
    fixture.view.record.stage = 'classify';
    for (const cardId of ['card-1', 'card-3']) {
      fixture.view.record.shots[cardId].classification = null;
    }
    // A shot in the vault sends the import straight to its first open shot; here all are open.
    delete fixture.view.record.shots['card-4'].committedAt;
    const decideImportShot = vi.fn(async (..._args: unknown[]) => ({
      schemaVersion: 2,
      ok: true,
      data: {},
    }));
    const states = () =>
      dom.container
        .querySelectorAll('[data-testid="classify-card"]')
        .map((card) => card.getAttribute('data-state'));
    const decisions = () => {
      const calls = decideImportShot.mock.calls.map((call) => [call[2], call[3]]);
      decideImportShot.mockClear();
      return calls;
    };
    await mountDescribeWithSharedWork(fixture, 'classify-progress', { decideImportShot });
    const before = states();
    expect(find('classify-all-remaining')?.textContent).toContain(
      'All remaining are Artwork (2)',
    );

    await dispatchWindowKey({ key: 'a' });
    expect(decisions()).toEqual([
      ['card-1', 'artwork'],
      ['card-3', 'artwork'],
    ]);
    expect(states()).not.toContain('undecided');
    expect(find('classify-all-remaining')).toBeNull();
    expect(find('classify-bulk-notice')?.textContent).toContain('2 shots are now Artwork.');

    await dispatchWindowKey({ key: 'z', ctrlKey: true });
    expect(decisions()).toEqual([
      ['card-1', null],
      ['card-3', null],
    ]);
    expect(states()).toEqual(before);
    expect(find('classify-bulk-notice')).toBeNull();

    await dispatchWindowKey({ key: 'Z', ctrlKey: true, shiftKey: true });
    expect(decisions()).toHaveLength(2);
    await act(async () => {
      find('classify-bulk-undo')!.click();
    });
    expect(decisions()).toHaveLength(2);
    expect(states()).toEqual(before);
  });

  describe('changing a field for all other shots (S6-20)', () => {
    const shownPhotographer = () => find('ingest-photographer-input')?.value;

    async function editPhotographer(): Promise<void> {
      const input = find('ingest-photographer-input');
      expect(input?.value).toBe(DELIVERED);
      const setValue = Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')?.set;
      await act(async () => {
        input!.dispatchEvent(new dom.FakeEvent('focusin', { bubbles: true }));
        setValue?.call(input, EDITED);
        input!.dispatchEvent(new dom.FakeEvent('input', { bubbles: true }));
        input!.dispatchEvent(new dom.FakeEvent('keyup', { bubbles: true }));
      });
      await waitForTestId('session-wide-photographer');
    }

    async function waitUntilSaved(
      persisted: ReadonlyMap<string, unknown>,
      cardIds: readonly string[],
    ): Promise<void> {
      const deadline = Date.now() + 5000;
      while (!cardIds.every((cardId) => persisted.has(cardId))) {
        if (Date.now() > deadline) throw new Error(`Not saved: ${cardIds.join(', ')}`);
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
        });
      }
    }

    it('changes one shot first, then every open shot, never an archived or rejected one', async () => {
      const { persisted } = await mountDescribeWithSharedWork(makePhotographerFixture());
      await editPhotographer();
      expect(shownPhotographer()).toBe(EDITED);
      for (const cardId of ['card-2', 'card-3']) {
        await selectCardRow(cardId);
        expect(shownPhotographer(), cardId).toBe(DELIVERED);
        expect(find('session-wide-photographer')).toBeNull();
      }

      await selectCardRow('card-1');
      expect(find('session-wide-all')?.textContent).toBe('All other shots (2)');
      await act(async () => {
        find('session-wide-all')!.click();
      });
      expect(find('session-wide-applied-photographer')?.textContent).toBe(
        'Applied to 2 other shots.',
      );
      expect(find('session-wide-photographer')).toBeNull();

      for (const [cardId, expected] of [
        ['card-2', EDITED],
        ['card-3', EDITED],
        ['card-4', DELIVERED],
      ]) {
        await selectCardRow(cardId);
        expect(shownPhotographer(), cardId).toBe(expected);
      }

      await waitUntilSaved(persisted, ['card-1', 'card-2', 'card-3']);
      for (const cardId of ['card-1', 'card-2', 'card-3']) {
        expect(persisted.get(cardId)?.photographer, cardId).toBe(EDITED);
      }
      expect(persisted.has('card-4')).toBe(false);
      expect(persisted.has('card-5')).toBe(false);
    });

    it('Ctrl+Shift+A applies the change and Ctrl+Z takes it back, also while typing (S6-32)', async () => {
      await mountDescribeWithSharedWork(makePhotographerFixture());
      await editPhotographer();
      const input = find('ingest-photographer-input')!;
      const pressInField = (init: FakeKeyEventInit) =>
        act(async () => {
          input.dispatchEvent(
            new (KeyEvent())('keydown', { bubbles: true, cancelable: true, ctrlKey: true, ...init }),
          );
        });
      const applied = () => find('session-wide-applied-photographer');

      // The typing came last, so Ctrl+Z belongs to the field.
      await pressInField({ key: 'z' });
      expect(shownPhotographer()).toBe(EDITED);

      await pressInField({ key: 'A', shiftKey: true });
      expect(applied()?.textContent).toBe('Applied to 2 other shots.');

      await pressInField({ key: 'z' });
      expect(applied()).toBeNull();
      expect(find('session-wide-all')?.textContent).toBe('All other shots (2)');
      expect(shownPhotographer()).toBe(EDITED);

      await pressInField({ key: 'Z', shiftKey: true });
      expect(applied()).not.toBeNull();
      await act(async () => {
        find('session-wide-undo-photographer')!.click();
      });
      for (const cardId of ['card-2', 'card-3']) {
        await selectCardRow(cardId);
        expect(shownPhotographer(), cardId).toBe(DELIVERED);
      }
    });

    it('"This shot" only puts the question away', async () => {
      const { persisted } = await mountDescribeWithSharedWork(makePhotographerFixture());
      await editPhotographer();
      await act(async () => {
        find('session-wide-this')!.click();
      });
      expect(find('session-wide-photographer')).toBeNull();
      expect(find('session-wide-applied-photographer')).toBeNull();
      expect(shownPhotographer()).toBe(EDITED);

      await waitUntilSaved(persisted, ['card-1']);
      expect(persisted.get('card-1')?.photographer).toBe(EDITED);
      expect([...persisted.keys()]).toEqual(['card-1']);
      await selectCardRow('card-2');
      expect(shownPhotographer()).toBe(DELIVERED);
    });
  });
});
