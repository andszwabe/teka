import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyArtistInfo } from '../../src/shared/artist-info';
import type { PortfolioMaster, PortfolioVersion } from '../../src/shared/ipc';
import { createFakeDom, type FakeDomElement } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

type Shell = React.FC<Record<string, unknown>>;

function version(id: string, name: string): PortfolioVersion {
  return {
    schema: 1,
    id,
    name,
    selection: { mode: 'follow', ids: [] },
    hiddenShots: [],
    settings: {},
    slides: {},
    shots: {},
  };
}

function work(id: string, title: string) {
  return {
    id,
    projectIds: [],
    title,
    creators: ['Marcel Broodthaers'],
    year: '1968',
    medium: null,
    dimensions: null,
    caption: null,
    description: null,
    shots: [{ id: `sh_${id}`, isCover: true, imageKey: `img_${id}`, order: null }],
  };
}

/** A small stand-in for the vault: the Portfolio mark per work, and the saved Master. */
function createVault(workIds: string[] = ['a', 'b', 'c'], options: { legacyMaster?: boolean } = {}) {
  const marked = new Set(workIds);
  let master: PortfolioMaster = {
    schema: 1,
    order: [...workIds],
    excludedShots: [],
    ...(options.legacyMaster ? {} : { excludedWorks: [] }),
    intro: { heading: '', body: '', contact: '' },
    settings: {},
  };
  let revision = 1;
  let lastRemoved: string[] = [];
  const stack = (id: string) => ({
    shotKey: `shot-${id}`,
    metadata: {
      destinations: marked.has(id) ? ['portfolio', 'website'] : ['website'],
      artworks: [{ invNo: id }],
    },
  });
  const record = () => ({
    data: structuredClone(master),
    readOnly: false,
    schema: 1,
    filePath: 'master.json',
    revision: `r${revision}`,
    created: false,
  });

  const teka = {
    portfolioLoad: vi.fn(async () => ({
      ok: true,
      data: {
        master: record(),
        versions: [version('full-portfolio', 'Full portfolio'), version('short', 'Short')].map(
          (data) => ({ data, readOnly: false, schema: 1, filePath: data.id, revision: 'v', created: false }),
        ),
        corruptVersions: [],
        layouts: [],
        snapshot: {
          schema: 1,
          artist: { name: '', bio: null, contact: null },
          projects: [],
          works: workIds.filter((id) => marked.has(id)).map((id) => work(id, `Work ${id}`)),
        },
      },
    })),
    portfolioSaveMaster: vi.fn(
      async (next: PortfolioMaster, options: { expectedRevision?: string }) => {
        if (options.expectedRevision !== `r${revision}`) {
          return { ok: false, code: 'CONFLICT', message: '/secret/path changed' };
        }
        master = structuredClone(next);
        revision += 1;
        return { ok: true, data: record() };
      },
    ),
    portfolioPreview: vi.fn(async () => ({ ok: false, code: 'IO_ERROR', message: 'unused' })),
    portfolioCreateVersion: vi.fn(),
    listStacks: vi.fn(async () => workIds.map(stack)),
    getMetadataHistoryStatus: vi.fn(async () => ({ undoCommand: { txId: 'tx-1' } })),
  };

  const saveMetadata = vi.fn(
    async (input: { items: Array<{ shotKey: string; metadata: { destinations: string[] } }> }) => {
      lastRemoved = input.items.map((i) => i.shotKey.replace('shot-', ''));
      lastRemoved.forEach((id) => marked.delete(id));
      return { ok: true, data: { txId: 'tx-1', updatedFiles: input.items.length } };
    },
  );
  const undoMetadataSave = vi.fn(async () => {
    lastRemoved.forEach((id) => marked.add(id));
    return { ok: true, data: { txId: 'tx-1' } };
  });

  return {
    teka,
    saveMetadata,
    undoMetadataSave,
    marked,
    master: () => master,
    changeOutside: () => {
      revision += 1;
    },
  };
}

describe('U1 Portfolio shell and Master', () => {
  let server: ViteDevServer;
  let PortfolioShell: Shell;
  let modes: {
    modeRegistry: { get: (id: string) => { component?: unknown; requiresLinkedVault?: boolean } | undefined };
    resolveModeShortcutAction: (input: Record<string, unknown>) => string | null;
  };
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  const setMode = vi.fn();

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    modes = (await server.ssrLoadModule('/src/renderer/modes.ts')) as unknown as typeof modes;
    PortfolioShell = (
      (await server.ssrLoadModule('/src/renderer/portfolio/shell/PortfolioShell.tsx')) as {
        PortfolioShell: Shell;
      }
    ).PortfolioShell;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
    setMode.mockReset();
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
    vi.unstubAllGlobals();
  });

  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 15))));
  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const workOrder = () =>
    Array.from(dom.container.querySelectorAll('li'))
      .map((el: FakeDomElement) => el.getAttribute('data-work-id'))
      .filter(Boolean);

  async function click(testId: string) {
    const el = find(testId);
    expect(el, `Expected element [data-testid="${testId}"]`).not.toBeNull();
    await act(async () => el!.click());
    await settle();
  }

  async function key(init: { key: string; ctrlKey?: boolean; shiftKey?: boolean }) {
    const ev = new dom.FakeEvent('keydown', { bubbles: true, cancelable: true, ...init });
    await act(async () => {
      dom.win.dispatchEvent(ev);
    });
    await settle();
  }

  async function mount(vault: ReturnType<typeof createVault>, vaultLinked = true) {
    await act(async () => root?.unmount());
    (dom.win as unknown as { teka: object }).teka = vault.teka;
    const Harness: React.FC = () => {
      const [modeState, setModeState] = React.useState<Record<string, unknown>>({});
      return React.createElement(PortfolioShell, {
        summary: null,
        activeVaultRawPath: null,
        vaultLinked,
        setMode,
        openArtworkInBrowse: () => undefined,
        modeState,
        setModeState,
        saveMetadata: vault.saveMetadata,
        undoMetadataSave: vault.undoMetadataSave,
      });
    };
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(React.createElement(Harness));
    });
    await settle();
  }

  it('is registered with Ctrl+P and needs a linked vault', async () => {
    expect(modes.modeRegistry.get('portfolio')?.component).toBeTypeOf('function');
    expect(modes.modeRegistry.get('portfolio')?.requiresLinkedVault).toBe(true);
    expect(
      modes.resolveModeShortcutAction({
        key: 'p',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        needsFirstRunIdentity: false,
        modalOpen: false,
      }),
    ).toBe('portfolio');

    const vault = createVault();
    await mount(vault, false);
    expect(find('portfolio-unlinked')).not.toBeNull();
    expect(vault.teka.portfolioLoad).not.toHaveBeenCalled();
  });

  it('shows the empty state and goes to Browse', async () => {
    await mount(createVault([]));
    expect(find('portfolio-empty')!.textContent).toContain('No works in your portfolio yet.');
    expect(find('portfolio-empty')!.textContent).not.toContain('Mark works for Portfolio');
    await click('portfolio-go-to-browse');
    expect(setMode).toHaveBeenCalledWith('browse');
  });

  it('lists works and keeps a new order after loading again', async () => {
    const vault = createVault();
    await mount(vault);
    expect(workOrder()).toEqual(['a', 'b', 'c']);
    await click('portfolio-down-a');
    expect(vault.teka.portfolioSaveMaster).toHaveBeenLastCalledWith(
      expect.objectContaining({ order: ['b', 'a', 'c'] }),
      { expectedRevision: 'r1' },
    );
    await mount(vault);
    expect(workOrder()).toEqual(['b', 'a', 'c']);
  });

  it('leaves a work out through Master without touching photo files, and includes it back in place', async () => {
    const vault = createVault();
    await mount(vault);
    await click('portfolio-work-toggle-b');
    expect(vault.saveMetadata).not.toHaveBeenCalled();
    expect(vault.teka.listStacks).not.toHaveBeenCalled();
    expect(vault.master().excludedWorks).toEqual(['b']);
    expect(vault.master().order).toEqual(['a', 'b', 'c']);
    expect(find('portfolio-work-b')?.getAttribute('data-excluded')).toBe('true');
    expect(find('portfolio-work-status-b')?.textContent).toBe('Left out');
    expect(find('portfolio-work-toggle-b')?.textContent).toBe('Include');

    // Reloading keeps the work left out.
    await mount(vault);
    expect(find('portfolio-work-b')?.getAttribute('data-excluded')).toBe('true');
    expect(workOrder()).toEqual(['a', 'b', 'c']);

    // Including it back restores it in its original place without touching photo files.
    await click('portfolio-work-toggle-b');
    expect(vault.saveMetadata).not.toHaveBeenCalled();
    expect(vault.master().excludedWorks).toEqual([]);
    expect(find('portfolio-work-b')?.getAttribute('data-excluded')).toBe('false');
    expect(find('portfolio-work-toggle-b')?.textContent).toBe('Leave out');
  });

  it('saves defaults and photo choices with the revision, and reports a conflict plainly', async () => {
    const vault = createVault();
    await mount(vault);
    await click('portfolio-background-111111');
    expect(vault.master().settings.background).toBe('#111111');
    await click('portfolio-reset-background');
    expect('background' in vault.master().settings).toBe(false);

    await click('portfolio-photos-a');
    (find('portfolio-photo-sh_a') as unknown as { checked: boolean }).checked = false;
    await click('portfolio-photo-sh_a');
    expect(vault.master().excludedShots).toEqual(['sh_a']);

    vault.changeOutside();
    await click('portfolio-background-D9D9D9');
    expect(vault.master().settings.background).toBeUndefined();
    const notice = find('portfolio-notice')!.textContent!;
    expect(notice).toContain('changed outside TEKA');
    expect(notice).not.toContain('/secret');
  });

  it('saves intro text on leaving the field and keeps it when the save is refused', async () => {
    const vault = createVault();
    await mount(vault);
    const type = async (value: string) => {
      const el = find('portfolio-intro-heading')!;
      await act(async () => {
        (dom.doc as { activeElement: unknown }).activeElement = el;
        el.dispatchEvent(new dom.FakeEvent('focusin', { bubbles: true }));
        const setter = Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')?.set;
        setter?.call(el, value);
        el.dispatchEvent(new dom.FakeEvent('input', { bubbles: true }));
        el.dispatchEvent(new dom.FakeEvent('keyup', { bubbles: true }));
      });
      await act(async () => {
        el.dispatchEvent(new dom.FakeEvent('focusout', { bubbles: true }));
      });
      await settle();
    };

    await type('Marcel Broodthaers');
    expect(vault.master().intro.heading).toBe('Marcel Broodthaers');

    vault.changeOutside();
    await type('Example Gallery');
    expect(vault.master().intro.heading).toBe('Marcel Broodthaers');
    expect((find('portfolio-intro-heading') as unknown as { value: string }).value).toBe(
      'Example Gallery',
    );
  });

  it('shows suggested links, switches to a choice and back, and keeps older contact text', async () => {
    const vault = createVault();
    Object.assign(vault.teka, {
      getArtistInfo: vi.fn(async () => ({
        info: {
          ...emptyArtistInfo(),
          links: [
            { id: 'site', kind: 'website', label: '', value: 'https://broodthaers.example' },
            { id: 'mail', kind: 'email', label: '', value: 'studio@example.invalid' },
          ],
        },
      })),
    });
    const box = (id: string) =>
      find(`portfolio-intro-link-${id}`) as unknown as { checked: boolean };
    await mount(vault);
    expect(find('portfolio-intro-links-mode')!.textContent).toBe('Suggested from Me.');
    expect(box('site').checked).toBe(true);

    box('site').checked = false;
    await click('portfolio-intro-link-site');
    expect(vault.master().intro.links).toEqual({ mode: 'custom', ids: ['mail'] });
    expect(find('portfolio-intro-links-mode')!.textContent).toBe('Your choice.');

    await click('portfolio-intro-links-suggested');
    expect(vault.master().intro.links).toEqual({ mode: 'auto' });

    vault.master().intro.contact = 'Example Gallery';
    await mount(vault);
    expect(find('portfolio-intro-link-site')).toBeNull();
    expect(vault.master().intro.contact).toBe('Example Gallery');
    await click('portfolio-intro-links-replace');
    expect(vault.master().intro.contact).toBe('');
    expect(find('portfolio-intro-link-site')).not.toBeNull();
  });

  it('keeps a newer portfolio read-only',async () => {
    const vault = createVault();
    const load = vault.teka.portfolioLoad.getMockImplementation()!;
    vault.teka.portfolioLoad.mockImplementation(async () => {
      const reply = await load();
      reply.data.master.readOnly = true;
      return reply;
    });
    await mount(vault);
    expect(find('portfolio-read-only')!.textContent).toContain('newer version of TEKA');
    await click('portfolio-background-111111');
    expect(vault.teka.portfolioSaveMaster).not.toHaveBeenCalled();
  });

  it('cycles Master and versions with Ctrl+Tab and Ctrl+Shift+Tab', async () => {
    await mount(createVault());
    const active = () =>
      ['master', 'full-portfolio', 'short'].find(
        (id) => find(`portfolio-tab-${id}`)!.getAttribute('aria-selected') === 'true',
      );
    expect(active()).toBe('master');
    await key({ key: 'Tab', ctrlKey: true });
    expect(active()).toBe('full-portfolio');
    await key({ key: 'Tab', ctrlKey: true });
    await key({ key: 'Tab', ctrlKey: true });
    expect(active()).toBe('master');
    await key({ key: 'Tab', ctrlKey: true, shiftKey: true });
    expect(active()).toBe('short');
    await key({ key: '1', ctrlKey: true });
    expect(active()).toBe('master');
  });
});
