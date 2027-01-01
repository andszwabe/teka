import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateVaultInput, CreateVaultResult } from '../../src/shared/ipc';
import { createFakeDom } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const RENDERER = path.join(REPO_ROOT, 'src', 'renderer');
const BLUE = '#2456c8';

const source = (file: string): string => fs.readFileSync(path.join(RENDERER, file), 'utf8');

const filesUsing = (pattern: RegExp): string[] =>
  (fs.readdirSync(RENDERER, { recursive: true }) as string[])
    .filter((file) => /\.(tsx?|css)$/.test(file) && pattern.test(source(file)))
    .map((file) => file.split(path.sep).join('/'))
    .sort();

describe('only the approved places take the accent colour', () => {
  it('colours main buttons and the progress bar through --accent-*, and no selection marker', () => {
    // Every use is a filled main button or the progress bar. A new one has to be added here on purpose.
    expect(filesUsing(/var\(--accent-(bg|fg)\)/)).toEqual([
      'components/CopyToVaultModal.tsx',
      'components/CrashRecoveryModal.tsx',
      'components/DetailsPanel.tsx',
      'components/EmptyState.tsx',
      'components/EmptyVault.tsx',
      'components/ExportModal.tsx',
      'components/FirstRunIdentityGate.tsx',
      'components/IngestWizard.tsx',
      'components/NewVaultDialog.tsx',
      'components/ProgressBar.tsx',
      'components/SaveButton.tsx',
      'components/SettingsDrawer.tsx',
      'components/UpdateControls.tsx',
      'components/VaultCopyDialog.tsx',
      'components/import/ImportFlow.tsx',
      'components/import/ResumeBanner.tsx',
      'components/import/StepContext.tsx',
      'components/import/StepRaws.tsx',
      'components/import/StepSource.tsx',
      'components/import/StepSummary.tsx',
      'components/import/StepType.tsx',
      'components/ingest/DescribeStage.tsx',
    ]);
    expect(source('components/DateField.tsx')).toContain('var(--selected-bg)');
    expect(source('components/SettingsDrawer.tsx')).toContain(
      "borderColor: selected ? 'var(--selected-bg)'",
    );
  });

  it('colours the TEKA name and large titles only, through --brand-text', () => {
    expect(filesUsing(/var\(--brand-text\)/)).toEqual([
      'styles/globals.css',
      'styles/onboarding.css',
      'styles/topbar.css',
    ]);
    expect(source('styles/globals.css')).toContain(
      '.font-editorial:is(.text-\\[20px\\], .text-\\[22px\\], .text-\\[24px\\], .text-\\[26px\\], .text-\\[34px\\])',
    );
  });

  it('leaves status colours alone', () => {
    expect(source('components/SaveButton.tsx')).toContain('var(--btn-success-bg)');
    expect(source('styles/tokens.css')).toContain('--alert-error: #8c2323;');
  });
});

describe('choosing the accent colour', () => {
  let server: ViteDevServer;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let Onboarding: React.FC<Record<string, unknown>>;
  let SettingsDrawer: React.FC<Record<string, unknown>>;
  let gate: {
    buildFirstRunSubmitPayload: (values: Record<string, unknown>) => {
      ok: boolean;
      input?: { accent?: string | null };
    };
  };

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    const load = async (file: string) =>
      (await server.ssrLoadModule(`/src/renderer/components/${file}`)) as Record<string, never>;
    Onboarding = (await load('Onboarding.tsx')).Onboarding;
    SettingsDrawer = (await load('SettingsDrawer.tsx')).SettingsDrawer;
    gate = (await load('FirstRunIdentityGate.tsx')) as unknown as typeof gate;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
    (dom.win as unknown as { teka: object }).teka = {};
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
  });

  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);

  async function open(element: React.ReactElement): Promise<void> {
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(element);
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

  async function createVaultWith(choices: string[]): Promise<CreateVaultInput> {
    const onCreate = vi.fn(
      async (_input: CreateVaultInput) => ({ ok: true }) as unknown as CreateVaultResult,
    );
    await open(
      React.createElement(Onboarding, {
        onOpenExisting: vi.fn(),
        onOpenPath: vi.fn(),
        onPickParentFolder: async () => '/home/me/Archive',
        onCreate,
      }),
    );
    await click('onboarding-new-user');
    await type('onboarding-first-name', 'Marcel');
    await type('onboarding-surname', 'Broodthaers');
    await click('onboarding-next');
    await click('onboarding-skip-birth-date');
    await click('onboarding-role-curator');
    for (const choice of choices) await click(choice);
    await click('onboarding-pick-folder');
    await click('onboarding-next');
    return onCreate.mock.calls[0][0];
  }

  it('offers it during setup and passes it to the new vault', async () => {
    expect((await createVaultWith(['accent-blue'])).accent).toBe(BLUE);
  });

  it('keeps black and white in setup unless a colour is chosen, or after going back to it', async () => {
    expect(await createVaultWith(['accent-blue', 'accent-default'])).not.toHaveProperty('accent');
  });

  it('sends the first-run identity form’s colour only when it was touched', () => {
    const values = {
      role: 'curator',
      mainLanguage: 'en',
      secondLanguage: '',
      artistName: '',
      defaultTypeText: '',
      mediumParts: [],
      defaultCity: '',
      defaultCountry: '',
      defaultCopyright: '',
      defaultCreditLine: '',
      representedGalleries: [],
    };
    expect(gate.buildFirstRunSubmitPayload(values).input).not.toHaveProperty('accent');
    expect(gate.buildFirstRunSubmitPayload({ ...values, accent: BLUE }).input?.accent).toBe(BLUE);
    expect(gate.buildFirstRunSubmitPayload({ ...values, accent: null }).input?.accent).toBeNull();
  });

  const settings = (onAccentChange: (accent: string | null) => Promise<void>, accent: string | null) =>
    React.createElement(SettingsDrawer, {
      onClose: vi.fn(),
      onSettingsSaved: vi.fn(),
      vaultState: { vaults: [], activeVaultId: null },
      onAddVault: vi.fn(),
      onSwitchVault: vi.fn(),
      onUpdateVault: vi.fn(),
      onRemoveVault: vi.fn(),
      initialData: {
        userProfile: { displayName: 'TEKA', role: 'curator' },
        profile: { artistName: '' },
        settings: { showStackIndicators: false, exportPacks: [] },
      },
      accent,
      onAccentChange,
    });

  it('changes and resets it from Settings at once', async () => {
    const onAccentChange = vi.fn(async (_accent: string | null) => {});
    await open(settings(onAccentChange, BLUE));
    await click('accent-red');
    await click('accent-default');
    expect(onAccentChange.mock.calls).toEqual([['#c0392b'], [null]]);
  });

  it('says in plain words when the colour could not be saved', async () => {
    await open(settings(async () => Promise.reject(new Error('EROFS')), null));
    await click('accent-red');
    expect(dom.container.textContent).toContain('TEKA could not save the colour');
    expect(dom.container.textContent).not.toContain('EROFS');
  });
});
