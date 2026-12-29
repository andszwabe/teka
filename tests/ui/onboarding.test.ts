import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateVaultInput, CreateVaultResult } from '../../src/shared/ipc';
import type { VaultState } from '../../src/shared/types';
import { createFakeDom } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface OnboardingProps {
  onOpenExisting: () => Promise<void> | void;
  onOpenPath: (vaultPath: string) => Promise<void> | void;
  onPickParentFolder: () => Promise<string | null>;
  onCreate: (input: CreateVaultInput) => Promise<CreateVaultResult>;
  busy?: boolean;
  openError?: string | null;
}

interface AppModule {
  App: React.FC<{
    initialState?: { startup?: 'checking' | 'onboarding' | 'locate' | 'app'; vaultState?: VaultState };
  }>;
  resolveStartupPhase: (lastArchivePath: string | null, vaultState: VaultState) => string;
}

const NO_VAULTS: VaultState = { vaults: [], activeVaultId: null };

describe('onboarding', () => {
  let server: ViteDevServer;
  let Onboarding: React.FC<OnboardingProps>;
  let appMod: AppModule;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;

  const created = { ok: true } as unknown as CreateVaultResult;
  const makeProps = (patch: Partial<OnboardingProps> = {}) => ({
    onOpenExisting: vi.fn(),
    onOpenPath: vi.fn(),
    onPickParentFolder: vi.fn(async (): Promise<string | null> => '/home/me/Archive'),
    onCreate: vi.fn(async (_input: CreateVaultInput): Promise<CreateVaultResult> => created),
    ...patch,
  });

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    Onboarding = (
      (await server.ssrLoadModule('/src/renderer/components/Onboarding.tsx')) as {
        Onboarding: React.FC<OnboardingProps>;
      }
    ).Onboarding;
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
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
  const step = () => find('onboarding')?.getAttribute('data-step');

  async function open(props: OnboardingProps): Promise<void> {
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(React.createElement(Onboarding, props));
    });
  }

  async function click(testId: string): Promise<void> {
    const el = find(testId);
    expect(el, testId).not.toBeNull();
    await act(async () => el!.click());
  }

  async function type(testId: string, value: string): Promise<void> {
    const el = find(testId);
    expect(el, testId).not.toBeNull();
    await act(async () => {
      el!.focus();
      Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')?.set?.call(el, value);
      el!.dispatchEvent(new dom.FakeEvent('input', { bubbles: true }));
      el!.dispatchEvent(new dom.FakeEvent('keyup', { bubbles: true }));
    });
  }

  async function answerUpToFolder(): Promise<void> {
    await click('onboarding-new-user');
    await type('onboarding-first-name', 'Marcel');
    await type('onboarding-surname', 'Broodthaers');
    await click('onboarding-next');
    await type('onboarding-birth-date', '1924-01-28');
    await click('onboarding-next');
    await click('onboarding-role-curator');
  }

  it('is for somebody without any vault, and shows none of the app', () => {
    const listed: VaultState = {
      vaults: [{ id: 'v1', path: '/offline/vault', label: 'Vault', artistName: null }],
      activeVaultId: 'v1',
    };
    expect(appMod.resolveStartupPhase(null, NO_VAULTS)).toBe('onboarding');
    expect(appMod.resolveStartupPhase('/vault', NO_VAULTS)).toBe('app');
    // A listed vault that is not at its folder is asked about, never greeted as new (D-164).
    const missing = { ...listed, vaults: [{ ...listed.vaults[0], missing: true as const }] };
    expect(appMod.resolveStartupPhase(null, missing)).toBe('locate');

    (dom.win as unknown as { teka: object }).teka = {};
    const html = renderToStaticMarkup(
      React.createElement(appMod.App, {
        initialState: { startup: 'onboarding', vaultState: NO_VAULTS },
      }),
    );
    expect(html).toContain('data-testid="onboarding"');
    expect(html).not.toContain('data-testid="topbar-shell"');
    expect(html).not.toContain('data-testid="view-tab-artworks"');
    // There is no missing vault to go back to.
    expect(html).not.toContain('data-testid="onboarding-back"');
  });

  it('leads back to the open vault when a new one is asked for from the app', () => {
    (dom.win as unknown as { teka: object }).teka = {};
    const vaultState: VaultState = {
      vaults: [{ id: 'v1', path: '/disk/studio', label: 'studio', artistName: null }],
      activeVaultId: 'v1',
    };
    const initialState = {
      startup: 'onboarding' as const,
      vaultState,
      summary: { archiveRootNfc: '/disk/studio', totalStacks: 0 },
    };
    const html = renderToStaticMarkup(React.createElement(appMod.App, { initialState }));
    expect(html).toContain('data-step="name"');
    expect(html).toContain('Back to your vault');
  });

  it('opens an existing vault from the greeting', async () => {
    const props = makeProps();
    await open(props);
    expect(step()).toBe('greeting');
    await click('onboarding-open-existing');
    expect(props.onOpenExisting).toHaveBeenCalledTimes(1);
    expect(props.onCreate).not.toHaveBeenCalled();
  });

  it('needs a first name and a surname, but no second name', async () => {
    await open(makeProps());
    await click('onboarding-new-user');

    await type('onboarding-surname', 'Broodthaers');
    await click('onboarding-next');
    expect(step()).toBe('name');
    expect(find('onboarding-error')!.textContent).toContain('first name');

    await type('onboarding-first-name', 'Marcel');
    await type('onboarding-surname', '   ');
    await click('onboarding-next');
    expect(step()).toBe('name');
    expect(find('onboarding-error')!.textContent).toContain('surname');

    await type('onboarding-surname', 'Broodthaers');
    await click('onboarding-next');
    expect(step()).toBe('birth-date');
  });

  it('needs a real date of birth', async () => {
    await open(makeProps());
    await click('onboarding-new-user');
    await type('onboarding-first-name', 'Marcel');
    await type('onboarding-surname', 'Broodthaers');
    await click('onboarding-next');

    await click('onboarding-next');
    expect(step()).toBe('birth-date');
    await type('onboarding-birth-date', '2999-01-01');
    await click('onboarding-next');
    expect(step()).toBe('birth-date');
    await type('onboarding-birth-date', '1924-01-28');
    await click('onboarding-next');
    expect(step()).toBe('role');
  });

  it('asks only for the pseudonym when the switch is on, and names the folder after it', async () => {
    const onCreate = vi.fn(async (_input: CreateVaultInput): Promise<CreateVaultResult> => created);
    await open(makeProps({ onCreate }));
    await click('onboarding-new-user');
    await click('onboarding-pseudonym-switch');
    expect(find('onboarding-first-name')).toBeNull();
    expect(find('onboarding-second-name')).toBeNull();
    expect(find('onboarding-surname')!.getAttribute('aria-label')).toBe('Pseudonym');

    await click('onboarding-next');
    expect(find('onboarding-error')!.textContent).toContain('pseudonym');

    await type('onboarding-surname', 'Nike');
    await click('onboarding-next');
    await type('onboarding-birth-date', '1987-05-12');
    await click('onboarding-next');
    await click('onboarding-role-artist');
    expect(find('onboarding-folder-preview')!.textContent).toBe('Nike_870512_teka');
    expect(find('folder-icon')).not.toBeNull();

    await click('onboarding-pick-folder');
    await click('onboarding-next');
    expect(onCreate.mock.calls[0][0].name).toEqual({
      firstName: '',
      secondName: '',
      surname: '',
      pseudonym: 'Nike',
    });
  });

  it('takes a name as it is spelled and shows the folder TEKA derives from it', async () => {
    const onCreate = vi.fn(async (_input: CreateVaultInput): Promise<CreateVaultResult> => created);
    await open(makeProps({ onCreate }));
    await click('onboarding-new-user');
    await type('onboarding-first-name', 'Łukasz');
    expect(find('onboarding-folder-preview')).toBeNull();
    await type('onboarding-surname', 'Kowalski');
    expect(find('onboarding-error')).toBeNull();
    // The date is not known yet.
    expect(find('onboarding-folder-preview')!.textContent).toBe('Lukasz-Kowalski_…_teka');
    await click('onboarding-next');
    await type('onboarding-birth-date', '1992-01-01');
    await click('onboarding-next');
    await click('onboarding-role-artist');
    expect(find('onboarding-folder-preview')!.textContent).toBe('Lukasz-Kowalski_920101_teka');
    await click('onboarding-pick-folder');
    await click('onboarding-next');
    expect(onCreate.mock.calls[0][0].name).toMatchObject({
      firstName: 'Łukasz',
      surname: 'Kowalski',
    });
  });

  it.each([
    ['Luk/asz', 'The character / cannot be used'],
    ['山田', 'no Latin spelling for 山'],
  ])('says while typing why %s cannot be used, and stays', async (value, reason) => {
    await open(makeProps());
    await click('onboarding-new-user');
    await type('onboarding-first-name', value);
    await type('onboarding-surname', 'Zak');
    expect(find('onboarding-error')!.textContent).toContain(reason);
    expect(find('onboarding-folder-preview')).toBeNull();
    await click('onboarding-next');
    expect(step()).toBe('name');

    await type('onboarding-first-name', 'Lukasz');
    expect(find('onboarding-error')).toBeNull();
    await click('onboarding-next');
    expect(step()).toBe('birth-date');
  });

  it('says on the birth-date question what the date is for', async () => {
    await open(makeProps());
    await click('onboarding-new-user');
    await type('onboarding-first-name', 'Marcel');
    await type('onboarding-surname', 'Broodthaers');
    await click('onboarding-next');
    expect(find('onboarding-birth-date-notice')!.textContent).toBe(
      'The date becomes part of your vault folder’s name, so anyone you share the folder with can see it. If you skip this, the folder name has no date. You cannot change this later.',
    );
  });

  it('lets the date of birth be skipped, and then leaves it out of the folder name', async () => {
    const onCreate = vi.fn(async (_input: CreateVaultInput): Promise<CreateVaultResult> => created);
    await open(makeProps({ onCreate }));
    await click('onboarding-new-user');
    await type('onboarding-first-name', 'Marcel');
    await type('onboarding-surname', 'Broodthaers');
    await click('onboarding-next');
    // A date typed first and then skipped is forgotten too.
    await type('onboarding-birth-date', '1924-01-28');
    await click('onboarding-skip-birth-date');
    expect(step()).toBe('role');
    await click('onboarding-role-artist');
    expect(find('onboarding-folder-preview')!.textContent).toBe('Marcel-Broodthaers_teka');
    await click('onboarding-pick-folder');
    await click('onboarding-next');
    expect(onCreate.mock.calls[0][0].birthDate).toBeUndefined();
  });

  it('offers Artist, Curator and Gallerist', async () => {
    await open(makeProps());
    await click('onboarding-new-user');
    await type('onboarding-first-name', 'Marcel');
    await type('onboarding-surname', 'Broodthaers');
    await click('onboarding-next');
    await type('onboarding-birth-date', '1924-01-28');
    await click('onboarding-next');
    const labels = dom.container.querySelectorAll('button').map((button) => button.textContent);
    expect(labels).toEqual(['Artist', 'Curator', 'Gallerist']);
    expect(find('onboarding-role-notice')!.textContent).toBe('Your choice cannot be changed later.');
  });

  it('creates the vault in the chosen folder, only after one is chosen', async () => {
    const props = makeProps();
    await open(props);
    await answerUpToFolder();
    expect(step()).toBe('folder');
    expect(find('onboarding-next')).toBeNull();

    await click('onboarding-pick-folder');
    expect(find('onboarding-vault-path')!.textContent).toBe(
      '/home/me/Archive/Marcel-Broodthaers_240128_teka',
    );
    expect(find('onboarding-folder-preview')!.textContent).toBe('Marcel-Broodthaers_240128_teka');
    await click('onboarding-next');
    expect(props.onCreate).toHaveBeenCalledExactlyOnceWith({
      parentFolder: '/home/me/Archive',
      name: { firstName: 'Marcel', secondName: '', surname: 'Broodthaers', pseudonym: '' },
      birthDate: '1924-01-28',
      role: 'curator',
    });
  });

  it('explains a refusal and offers to open the folder that is already there', async () => {
    const existingPath = '/home/me/Archive/Marcel-Broodthaers_teka';
    const props = makeProps({
      onCreate: async () => ({
        ok: false,
        code: 'VAULT_FOLDER_EXISTS',
        error: 'A folder with this name already exists.',
        existingPath,
      }),
    });
    await open(props);
    await answerUpToFolder();
    await click('onboarding-pick-folder');
    await click('onboarding-next');
    expect(find('onboarding-error')!.textContent).toContain('already exists');
    await click('onboarding-open-existing-folder');
    expect(props.onOpenPath).toHaveBeenCalledWith(existingPath);
  });

  it('goes back one question with Escape and keeps the answers', async () => {
    await open(makeProps());
    await answerUpToFolder();
    const escape = () =>
      act(async () => {
        dom.win.dispatchEvent(new dom.FakeEvent('keydown', { key: 'Escape', cancelable: true }));
      });
    await escape();
    await escape();
    await escape();
    expect(step()).toBe('name');
    expect(find('onboarding-surname')!.value).toBe('Broodthaers');
  });

  it('keeps an unfinished date of birth between the questions, flags it and never uses it', async () => {
    const onCreate = vi.fn(async (_input: CreateVaultInput): Promise<CreateVaultResult> => created);
    const escape = () =>
      act(async () => {
        dom.win.dispatchEvent(new dom.FakeEvent('keydown', { key: 'Escape', cancelable: true }));
      });
    const expectKept = () => {
      expect(step()).toBe('birth-date');
      expect(find('onboarding-birth-date')!.value).toBe('19');
      expect(find('onboarding-birth-date-error')!.textContent).toBe("This date isn't complete yet.");
    };
    await open(makeProps({ onCreate }));
    await click('onboarding-new-user');
    await type('onboarding-first-name', 'Marcel');
    await type('onboarding-surname', 'Broodthaers');
    await click('onboarding-next');
    // The unfinished text replaces a whole date typed first, which must not come back.
    await type('onboarding-birth-date', '1924-01-28');
    await type('onboarding-birth-date', '19');

    await click('onboarding-next');
    expect(step()).toBe('birth-date');
    expect(find('onboarding-error')!.textContent).toContain('skip this question');

    await escape();
    expect(step()).toBe('name');
    expect(find('onboarding-folder-preview')!.textContent).toBe('Marcel-Broodthaers_…_teka');
    await click('onboarding-next');
    expectKept();

    await click('onboarding-skip-birth-date');
    await escape();
    expectKept();

    await click('onboarding-skip-birth-date');
    await click('onboarding-role-artist');
    expect(find('onboarding-folder-preview')!.textContent).toBe('Marcel-Broodthaers_teka');
    await click('onboarding-pick-folder');
    await click('onboarding-next');
    expect(onCreate.mock.calls[0][0].birthDate).toBeUndefined();
  });

  it('types the question in, and shows it at once when motion is reduced or a key is pressed', async () => {
    const win = dom.win as unknown as { matchMedia?: (query: string) => { matches: boolean } };
    const shown = () =>
      dom.container.querySelector('form')!.querySelectorAll('div')[0].getAttribute('data-shown');

    win.matchMedia = () => ({ matches: false });
    await open(makeProps());
    // The whole question is in the page from the start, for the layout and for screen readers.
    const heading = dom.container.querySelector('h1')!;
    expect(heading.textContent).toBe(heading.getAttribute('aria-label'));
    expect(shown()).toBe('false');
    await act(async () => {
      dom.win.dispatchEvent(new dom.FakeEvent('keydown', { key: 'a', cancelable: true }));
    });
    expect(shown()).toBe('true');

    await act(async () => root?.unmount());
    win.matchMedia = () => ({ matches: true });
    await open(makeProps());
    expect(shown()).toBe('true');
  });
});
