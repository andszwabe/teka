import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HISTORY_CORRUPT_SAVE_MESSAGE } from '../../src/shared/history';
import * as plainWords from '../../src/shared/plain-words';
import { createFakeDom } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const COMPONENTS = '/src/renderer/components';

/** `SF_DATALESS`, `HISTORY_CORRUPT`: words of the code, never of the user. */
const CODE_STRING = /\b[A-Z]{2,}(?:_[A-Z]+)+\b/;

/** A bare JS expression in a JSX attribute (constants, indexing, `??`), not a sentence. */
const JS_EXPRESSION = /^\s*[A-Z][A-Z0-9_]*(\[[^\]]*\])?(\?\.\w+|\.\w+)*\s*(\?\?)?\s*$/;

type Props = Record<string, unknown>;
const noop = () => {};

/** D-169: every sentence TEKA shows is written for a non-technical artist. */
describe('plain words', () => {
  let server: ViteDevServer;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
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

  const load = async (name: string): Promise<React.FC<Props>> =>
    ((await server.ssrLoadModule(`${COMPONENTS}/${name}.tsx`)) as Record<string, React.FC<Props>>)[
      name
    ];

  const html = async (name: string, props: Props): Promise<string> =>
    renderToStaticMarkup(React.createElement(await load(name), props));

  const listProps: Props = {
    artworks: [],
    events: [],
    detail: null,
    disagreements: [],
    selectedShotKeys: [],
    onSelectArtwork: noop,
    onSelectEvent: noop,
    onOpenArtwork: noop,
    onOpenEvent: noop,
    onSelectStack: noop,
    onOpenLoupe: noop,
    gridColumns: 4,
    onAdjustGridColumns: noop,
    headingTitle: 'List',
    headingSubtitle: 'Vault',
  };

  it.each([
    ['ArtworksView', 'artworks'],
    ['EventsView', 'events'],
  ])('%s tells an empty vault from filters that match nothing', async (view, what) => {
    const empty = await html(view, { ...listProps, vaultEmpty: true, onImport: noop });
    expect(empty).toContain('Your vault is empty');
    expect(empty).toContain('data-testid="empty-vault-import"');
    expect(empty).not.toContain('filters');

    const filtered = await html(view, { ...listProps, filtered: true });
    expect(filtered).toContain(`No ${what} match the current filters.`);
    expect(filtered).not.toContain('Your vault is empty');

    expect(await html(view, listProps)).toContain(`There are no ${what} in this vault yet.`);
  });

  it('leads from an empty vault to Import', async () => {
    const onImport = vi.fn();
    const EmptyVault = await load('EmptyVault');
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(React.createElement(EmptyVault, { vaultEmpty: true, what: 'artworks', onImport }));
    });
    await act(async () =>
      dom.container.querySelector('[data-testid="empty-vault-import"]')!.click(),
    );
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  it('offers another vault and a new one in the vault list', async () => {
    const onAddVault = vi.fn();
    const onCreateVault = vi.fn();
    const LeftSidebar = await load('LeftSidebar');
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(LeftSidebar, {
          ...listProps,
          summary: null,
          viewMode: 'artworks',
          onViewModeChange: noop,
          folderTree: [],
          selectedFolderNfc: null,
          onSelectFolder: noop,
          selectedYear: null,
          onSelectYear: noop,
          selectedArtworkInvNo: null,
          selectedEventId: null,
          vaultState: { vaults: [], activeVaultId: null },
          userRole: 'artist',
          onSwitchVault: noop,
          onAddVault,
          onCreateVault,
        }),
      );
    });
    const click = async (testId: string) =>
      act(async () => dom.container.querySelector(`[data-testid="${testId}"]`)!.click());
    await click('vault-switcher-trigger');
    expect(dom.container.querySelector('[data-testid="vault-switcher-add"]')!.textContent).toBe(
      'Switch to another vault…',
    );
    await click('vault-switcher-create');
    expect(onCreateVault).toHaveBeenCalledTimes(1);
    expect(onAddVault).not.toHaveBeenCalled();
  });

  it('explains an interrupted save, with the technical name only behind Details', async () => {
    const markup = await html('CrashRecoveryModal', {
      transactions: [
        {
          txId: 'tx-1',
          txType: 'metadata_save',
          state: 'COMMITTING',
          opCount: 3,
          doneCount: 1,
          createdAt: 1,
          updatedAt: 1,
          errorMessage: null,
        },
      ],
      onRecover: async () => {},
    });
    const withoutDetails = markup.replace(/<details[\s\S]*?<\/details>/g, '');
    expect(withoutDetails).toContain('TEKA closed while saving');
    expect(withoutDetails).toContain('1 of 3 steps done');
    // Attributes (e.g. data-testid="crash-recovery-rollback") are not shown to the user.
    const visibleText = withoutDetails.replace(/<[^>]*>/g, ' ');
    expect(visibleText).not.toMatch(/metadata_save|transaction|roll ?back|COMMITTING/i);
    expect(markup).toContain('metadata_save');
  });

  it('says plainly that a photo is only in Google Drive', async () => {
    const markup = await html('LoupeOverlay', {
      stacks: [
        {
          shotKey: 'shot-1',
          displayTitle: 'Shot',
          baseName: 'shot',
          previewFile: { fileId: 'f1', isDataless: true },
        },
      ],
      activeShotKey: 'shot-1',
      onChangeStack: noop,
      onClose: noop,
    });
    expect(markup).toContain('This photo is only in Google Drive.');
    expect(markup).toContain('available offline');
  });

  it('shows no internal code in the shared messages or the text of these components', () => {
    const { countWords, ...messages } = plainWords;
    expect(countWords([1, 'artwork'], [3, 'view'])).toBe('1 artwork · 3 views');
    const shared = Object.values(messages).map((value) =>
      typeof value === 'function' ? value('photo.jpg') : value,
    );
    for (const sentence of [...shared, HISTORY_CORRUPT_SAVE_MESSAGE]) {
      expect(sentence).not.toMatch(CODE_STRING);
    }

    for (const name of [
      'ArtworksView',
      'CrashRecoveryModal',
      'DetailsPanel',
      'EmptyVault',
      'EventsView',
      'LeftSidebar',
      'LoupeOverlay',
      'NewVaultDialog',
      'Onboarding',
      'SettingsDrawer',
    ]) {
      const source = fs.readFileSync(path.join(REPO_ROOT, COMPONENTS, `${name}.tsx`), 'utf8');
      // Text between tags, on lines of their own or beside a tag; code in braces is not text.
      const text = source
        .split('\n')
        .filter((line) => !/^\s*[A-Z_]+,?$/.test(line)) // An imported constant.
        .filter((line) => !JS_EXPRESSION.test(line)) // JS inside a JSX attribute, e.g. TOOLTIPS[key] ??
        .filter((line) => /^\s*[A-Z][^={}();]*$/.test(line) || />[^<>{}=;()]+</.test(line));
      expect(text.filter((line) => CODE_STRING.test(line)), name).toEqual([]);
      // A refusal's code is for the program to compare, not to render.
      expect(source, name).not.toMatch(/>\s*\{\s*(?:\w+\.)*(?:displayCode|refusal\??\.code|blockedReason)\s*\}/i);
    }
  });
});
