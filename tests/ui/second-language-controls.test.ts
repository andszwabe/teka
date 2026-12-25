import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDefaultBatchDefaults,
  createInitialCardDraft,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import type {
  ArtistProfile,
  AppSettings,
  FileRecord,
  ImageStack,
  IngestCard,
  UserProfile,
  VaultState,
} from '../../src/shared/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface SettingsDrawerModule {
  SettingsDrawer: React.FC<Record<string, unknown>>;
}

interface FirstRunIdentityGateModule {
  FirstRunIdentityGate: React.FC<Record<string, unknown>>;
}

interface DescribeStageModule {
  DescribeStage: React.FC<Record<string, unknown>>;
}

interface DetailsPanelModule {
  DetailsPanel: React.FC<Record<string, unknown>>;
}

const userProfile: UserProfile = { displayName: 'Ada Nowak', role: 'artist' };
const profile: ArtistProfile = {
  artistName: 'Ada Nowak',
  defaultMedium: '',
  defaultMedia: [],
  defaultTypes: [],
  defaultCreditTemplate: '© {artist}',
  defaultCopyright: '',
  defaultCity: '',
  defaultCountry: '',
};
const settings: AppSettings = {
  artworkFilenameTemplate: '',
  exhibitionFilenameTemplate: '',
  folderStructurePreset: 'default_yy',
  showStackIndicators: true,
  jpegLongEdge: 2400,
  enableTpdfDither: true,
  gridColumns: 4,
  exportPacks: [],
  requiredFields: ['title'],
};
const vaultState: VaultState = {
  vaults: [{ id: 'vault-1', path: '/vaults/quiet', label: 'Quiet Vault', artistName: null }],
  activeVaultId: 'vault-1',
};

function makeCard(cardId: string): IngestCard {
  return {
    cardId,
    baseName: cardId,
    seq: null,
    seriesTemplate: cardId,
    files: [],
    previewFsPath: null,
    hasJpeg: false,
    hasDerivative: false,
    hasMaster: false,
    hasRaw: false,
    flags: [],
  };
}

function makeIngestProps(secondLanguage: string | null): Record<string, unknown> {
  const cards = [makeCard('card-1')];
  const draft: CardDraft = {
    ...createInitialCardDraft(createDefaultBatchDefaults()),
    classification: 'artwork',
    shotVariant: 'wall',
  };
  return {
    cards,
    activeCardIdx: 0,
    activeCard: cards[0],
    activeDraft: draft,
    batchDefaults: createDefaultBatchDefaults(),
    allCandidates: [],
    archiveSuggestions: {
      people: [],
      venues: [],
      cities: [],
      countries: [],
      curators: [],
      photographers: [],
      credits: [],
      eventNames: [],
      mediums: [],
    },
    sessionWorks: [],
    setSessionWorks: () => {},
    creditTemplate: '',
    userDisplayName: '',
    mainLanguage: 'en',
    secondLanguage,
    curatorOptions: [],
    inputClass: '',
    mediumOptions: [],
    artworkTypeOptions: [],
    viewKindOptions: [],
    loadUnifiedOptions: async () => [],
    isReq: () => false,
    patchActiveDraft: () => {},
    flushNow: () => {},
    recordSessionValue: () => {},
    handleAcceptTitleCandidate: () => {},
    handleCreateOrLinkTitle: () => {},
    onNextShot: () => {},
    nextShotDisabled: false,
  };
}

function makeStack(): ImageStack {
  const file: FileRecord = {
    fileId: 'file-1',
    rawFsPath: '/vault/2025/2025_001/2025_001_crop.jpg',
    canonicalNfcPath: '/vault/2025/2025_001/2025_001_crop.jpg',
    relativeNfcPath: '2025/2025_001/2025_001_crop.jpg',
    parentDirNfc: '/vault/2025/2025_001',
    logicalParentDirNfc: '/vault/2025/2025_001',
    fileNameNfc: '2025_001_crop.jpg',
    extension: '.jpg',
    shotKey: '/vault/2025/2025_001/2025_001_crop',
    assetRole: 'work_stack',
    imageRole: 'web',
    stDev: 1,
    stIno: 1,
    stSize: 1024,
    stMtimeMs: 1_700_000_000_000,
    isDataless: false,
    imageDataHash: null,
    pdq: null,
    headTailHash: null,
    xmpDocId: null,
    xmpInstanceId: null,
    stackOrder: 1,
    metadataJson: null,
    indexedAt: 1_700_000_000_000,
  };
  return {
    shotKey: '/vault/2025/2025_001/2025_001_crop',
    baseName: '2025_001_crop',
    displayTitle: 'Untitled Study',
    logicalParentDirNfc: '/vault/2025/2025_001',
    relativeFolderNfc: '2025/2025_001',
    year: '2025',
    assetRole: 'work_stack',
    files: [file],
    previewFile: file,
    hasJpeg: true,
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: 1024,
    latestMtimeMs: 1_700_000_000_000,
    parsed: {
      year: '2025',
      title: 'Untitled Study',
      dimensionsRaw: null,
      shotVariant: 'crop',
      venue: null,
    },
    metadata: null,
  };
}

describe('Second-language controls (D-143)', () => {
  let server: ViteDevServer;
  let settingsMod: SettingsDrawerModule;
  let firstRunMod: FirstRunIdentityGateModule;
  let ingestDescribeMod: DescribeStageModule;
  let detailsMod: DetailsPanelModule;
  const globalWithWindow = globalThis as unknown as { window?: unknown };

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    settingsMod = (await server.ssrLoadModule(
      '/src/renderer/components/SettingsDrawer.tsx',
    )) as unknown as SettingsDrawerModule;
    firstRunMod = (await server.ssrLoadModule(
      '/src/renderer/components/FirstRunIdentityGate.tsx',
    )) as unknown as FirstRunIdentityGateModule;
    ingestDescribeMod = (await server.ssrLoadModule(
      '/src/renderer/components/ingest/DescribeStage.tsx',
    )) as unknown as DescribeStageModule;
    detailsMod = (await server.ssrLoadModule(
      '/src/renderer/components/DetailsPanel.tsx',
    )) as unknown as DetailsPanelModule;
  });

  afterAll(async () => {
    await server?.close();
  });

  it('renders both language pickers in first run and Settings, with English selected', () => {
    globalWithWindow.window = { teka: {} };

    const firstRun = renderToStaticMarkup(
      React.createElement(firstRunMod.FirstRunIdentityGate, {
        vaultLabel: 'Quiet Vault',
        initialProfile: userProfile,
        onComplete: () => {},
      }),
    );
    expect(firstRun).toContain('data-testid="first-run-main-language"');
    expect(firstRun).toContain('data-testid="first-run-second-language"');
    expect(firstRun).toMatch(
      /<option[^>]*value="en"[^>]*selected(?:=""|\b)[^>]*>English<\/option>/i,
    );

    const settingsHtml = renderToStaticMarkup(
      React.createElement(settingsMod.SettingsDrawer, {
        onClose: () => {},
        onSettingsSaved: () => {},
        onUserProfileSaved: () => {},
        vaultState,
        onAddVault: () => {},
        onSwitchVault: () => {},
        onUpdateVault: async () => {},
        onRemoveVault: async () => {},
        initialData: {
          userProfile,
          profile,
          settings,
          prefsPath: '/home/test/.config/teka/preferences.json',
          mainLanguage: 'en',
          secondLanguage: null,
        },
      }),
    );
    expect(settingsHtml).toContain('data-testid="settings-main-language"');
    expect(settingsHtml).toContain('data-testid="settings-second-language"');
    expect(settingsHtml).toContain('>Polski</option>');
  });

  it('shows neither the Describe nor the Details second-title field in a single-language vault', () => {
    globalWithWindow.window = { teka: {} };

    const ingestHtml = renderToStaticMarkup(
      React.createElement(ingestDescribeMod.DescribeStage, makeIngestProps(null)),
    );
    expect(ingestHtml).not.toContain('data-testid="ingest-title-secondary-input"');
    expect(ingestHtml).not.toContain('Title in Polish');

    const detailsHtml = renderToStaticMarkup(
      React.createElement(detailsMod.DetailsPanel, {
        summary: null,
        selectedStacks: [makeStack()],
        allArtworks: [],
        secondLanguage: null,
        onSaveStackMetadata: async () => {},
        onBatchSaveMetadata: async () => {},
      }),
    );
    expect(detailsHtml).not.toContain('data-testid="details-secondary-title-input"');
    expect(detailsHtml).not.toContain('Title in Polish');
  });

  it('shows both fields with the plain language name when Polish is the second language', () => {
    globalWithWindow.window = { teka: {} };

    const ingestHtml = renderToStaticMarkup(
      React.createElement(ingestDescribeMod.DescribeStage, makeIngestProps('pl')),
    );
    expect(ingestHtml).toContain('Title (English)');
    expect(ingestHtml).toContain('Title in Polish');
    expect(ingestHtml).toContain('data-testid="ingest-title-secondary-input"');

    const detailsHtml = renderToStaticMarkup(
      React.createElement(detailsMod.DetailsPanel, {
        summary: null,
        selectedStacks: [makeStack()],
        allArtworks: [],
        secondLanguage: 'pl',
        onSaveStackMetadata: async () => {},
        onBatchSaveMetadata: async () => {},
      }),
    );
    expect(detailsHtml).toContain('Title in Polish');
    expect(detailsHtml).toContain('data-testid="details-secondary-title-input"');
  });
});
