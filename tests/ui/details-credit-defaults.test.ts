import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import type { ExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { EventParticipant } from '../../src/shared/event-participants';
import type { MediumPart } from '../../src/shared/medium-parts';
import type {
  ArchiveSummary,
  ArtistProfile,
  ArtworkSummary,
  BatchMetadataPatch,
  DualLayerMetadata,
  EventKind,
  FileRecord,
  ImageStack,
  IngestDefaults,
  RoutingDestination,
  ShowKind,
} from '../../src/shared/types';
import { buildDetailsMetadata } from '../../src/shared/work-draft';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface DetailsCreditDefaults {
  defaultCreditLine: string;
}

interface DetailsSingleDraftPrefill {
  defaultCreditLine?: string;
  defaultCopyright?: string;
  artistName?: string;
  userDisplayName?: string;
}

interface DetailsSingleDraftSnapshotLike {
  assetType: 'artwork' | 'view';
  title: string;
  titleSecondary: string;
  creators: string[];
  year: string;
  heightStr: string;
  widthStr: string;
  depthStr: string;
  mediumParts: MediumPart[];
  artworkTypesList: string[];
  shotVariant: string;
  eventTitle: string;
  openingDate: string;
  closingDate: string;
  eventKind: EventKind | null;
  showKind: ShowKind | null;
  eventParticipants: EventParticipant[];
  participantsEdited: boolean;
  venue: string;
  city: string;
  country: string;
  countryCode: string | null;
  curator: string[];
  exhibitionTextAuthor: string[];
  photographer: string;
  credit: string;
  copyright: string;
  destinations: RoutingDestination[];
  captionExtra: string;
  visibleWorks: DualLayerMetadata['artworks'];
}

interface DetailsPanelModule {
  DetailsPanel: React.FC<{
    testId?: string;
    summary: ArchiveSummary | null;
    selectedStacks: ImageStack[];
    allArtworks: ArtworkSummary[];
    requiredFields?: readonly string[];
    secondLanguage?: string | null;
    onSaveStackMetadata: (shotKey: string, metadata: DualLayerMetadata) => Promise<void>;
    onBatchSaveMetadata: (shotKeys: string[], patch: BatchMetadataPatch) => Promise<void>;
  }>;
  resolveDetailsCreditDefaults: (sources: {
    ingestDefaults?: Pick<IngestDefaults, 'defaultCreditLine' | 'creditTemplate'> | null;
    artistProfile?: Pick<ArtistProfile, 'defaultCreditLine' | 'defaultCreditTemplate'> | null;
  }) => DetailsCreditDefaults;
  resolveCreditLineForDetails: (input: {
    defaultCreditLine: string;
    artistName?: string | null;
    photographer?: string | null;
    venue?: string | null;
    year?: string | null;
  }) => string;
  buildInitialSingleDraft: (
    stack: ImageStack,
    prefill?: DetailsSingleDraftPrefill,
  ) => DetailsSingleDraftSnapshotLike;
  applySecondaryTitleToMetadata: (
    metadata: DualLayerMetadata,
    input: { titleSecondary: string; secondLanguage: string | null },
  ) => DualLayerMetadata;
  buildSingleSaveCommandInput: (
    shotKey: string,
    draft: DualLayerMetadata,
    propagate: boolean,
    renames?: 'apply' | 'preview',
  ) => { items: Array<{ shotKey: string; metadata: DualLayerMetadata }>; renames?: unknown };
}

function makeStubExiftool(): ExifToolEngine {
  return { close: async () => {} } as unknown as ExifToolEngine;
}

function makeStack(overrides: Partial<ImageStack> = {}): ImageStack {
  const shotKey = overrides.shotKey ?? '/vault/2025/2025_001/2025_001_crop';
  const file: FileRecord = {
    fileId: 'file-1',
    rawFsPath: `${shotKey}.jpg`,
    canonicalNfcPath: `${shotKey}.jpg`,
    relativeNfcPath: '2025/2025_001/2025_001_crop.jpg',
    parentDirNfc: '/vault/2025/2025_001',
    logicalParentDirNfc: '/vault/2025/2025_001',
    fileNameNfc: '2025_001_crop.jpg',
    extension: '.jpg',
    shotKey,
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
    shotKey,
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
    ...overrides,
  };
}

describe('FIX-1 / S9a: credit defaults reach DetailsPanel and the retired photographer setting does not', () => {
  let server: ViteDevServer;
  let detailsPanelMod: DetailsPanelModule;
  const globalWithWindow = globalThis as unknown as { window?: unknown };
  const hadOwnWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const originalWindow = globalWithWindow.window;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    detailsPanelMod = (await server.ssrLoadModule(
      '/src/renderer/components/DetailsPanel.tsx',
    )) as unknown as DetailsPanelModule;
  });

  afterEach(() => {
    if (hadOwnWindow) {
      globalWithWindow.window = originalWindow;
    } else {
      delete globalWithWindow.window;
    }
  });

  afterAll(async () => {
    await server?.close();
  });

  it('ArchiveService.getIngestDefaults() returns persisted defaultPhotographer and defaultCreditLine across reopen', async () => {
    const tmpRoot = createTempDir('teka-fix1-vault-');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const vaultDir = path.join(tmpRoot, 'vault');
    fs.mkdirSync(path.join(vaultDir, '2025'), { recursive: true });
    fs.writeFileSync(path.join(vaultDir, '2025', 'note.txt'), 'fixture\n', 'utf8');

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });

    const svc = new ArchiveService(platform, makeStubExiftool());
    try {
      await svc.addVault({ path: vaultDir, label: 'Test Vault' });

      const initialDefaults = svc.getIngestDefaults();
      expect(initialDefaults.defaultPhotographer).toBe('');
      expect(initialDefaults.defaultCreditLine).toBe('© {artist}');
      expect(initialDefaults.creditTemplate).toBe('© {artist}');

      const baseProfile = svc.getArtistProfile();
      svc.saveArtistProfile({
        ...baseProfile,
        artistName: 'Anna Test',
        defaultPhotographer: '  Jan Kowalski  ',
        defaultCreditLine: '© Anna Test, photo: {photographer}',
      });
      await svc.flushVaultVocabulary();
    } finally {
      await svc.close();
    }

    const svcReopened = new ArchiveService(platform, makeStubExiftool());
    try {
      await svcReopened.addVault({ path: vaultDir, label: 'Test Vault' });
      const reopenedDefaults = svcReopened.getIngestDefaults();
      expect(reopenedDefaults.defaultPhotographer).toBe('Jan Kowalski');
      expect(reopenedDefaults.defaultCreditLine).toBe('© Anna Test, photo: {photographer}');
      expect(reopenedDefaults.creditTemplate).toBe('© Anna Test, photo: {photographer}');

      // Explicitly blank credit line must stay blank instead of snapping back to '© {artist}'.
      const currentProfile = svcReopened.getArtistProfile();
      svcReopened.saveArtistProfile({
        ...currentProfile,
        defaultCreditLine: '',
      });
      await svcReopened.flushVaultVocabulary();
    } finally {
      await svcReopened.close();
    }

    const svcBlank = new ArchiveService(platform, makeStubExiftool());
    try {
      await svcBlank.addVault({ path: vaultDir, label: 'Test Vault' });
      const blankDefaults = svcBlank.getIngestDefaults();
      expect(blankDefaults.defaultPhotographer).toBe('Jan Kowalski');
      expect(blankDefaults.defaultCreditLine).toBe('');
      expect(blankDefaults.creditTemplate).toBe('');

      // Explicit vault creditTemplate override wins for credit while keeping artist defaultPhotographer.
      const overridden = svcBlank.saveIngestDefaults({ creditTemplate: '© Vault Override' });
      expect(overridden.defaultPhotographer).toBe('Jan Kowalski');
      expect(overridden.defaultCreditLine).toBe('© Vault Override');
      expect(overridden.creditTemplate).toBe('© Vault Override');
    } finally {
      await svcBlank.close();
      cleanupTempDir(tmpRoot);
    }
  });

  it('ArchiveService.getIngestDefaults() falls back to legacy defaultCreditTemplate only when defaultCreditLine is absent', async () => {
    const tmpRoot = createTempDir('teka-fix1-legacy-');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });

    const prefsPath = path.join(configDir, 'preferences.json');
    fs.writeFileSync(
      prefsPath,
      JSON.stringify(
        {
          artistProfile: {
            artistName: 'Anna Test',
            defaultMedium: 'Oil on canvas',
            defaultCreditTemplate: '© Legacy Studio',
            defaultCopyright: '',
            defaultCity: '',
            defaultCountry: '',
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, makeStubExiftool());
    try {
      const defaults = svc.getIngestDefaults();
      expect(defaults.defaultPhotographer).toBe('');
      expect(defaults.defaultCreditLine).toBe('© Legacy Studio');
      expect(defaults.creditTemplate).toBe('© Legacy Studio');
    } finally {
      await svc.close();
      cleanupTempDir(tmpRoot);
    }
  });

  it('resolveDetailsCreditDefaults resolves the credit line only and ignores the retired defaultPhotographer key', () => {
    const { resolveDetailsCreditDefaults } = detailsPanelMod;

    expect(
      resolveDetailsCreditDefaults({
        ingestDefaults: {
          defaultCreditLine: '© Anna Test, courtesy of {venue}',
          creditTemplate: '© Ignored Template',
        },
        artistProfile: {
          defaultCreditLine: '© Old Line',
          defaultCreditTemplate: '© Legacy Template',
        },
      }),
    ).toEqual({
      defaultCreditLine: '© Anna Test, courtesy of {venue}',
    });

    // Explicit blank defaultCreditLine wins over creditTemplate / legacy fallback.
    expect(
      resolveDetailsCreditDefaults({
        ingestDefaults: {
          defaultCreditLine: '',
          creditTemplate: '© Legacy Fallback',
        },
        artistProfile: {
          defaultCreditLine: '© Profile Line',
          defaultCreditTemplate: '© Legacy Profile',
        },
      }),
    ).toEqual({
      defaultCreditLine: '',
    });

    // Falls back to artistProfile when ingestDefaults is unavailable.
    expect(
      resolveDetailsCreditDefaults({
        ingestDefaults: null,
        artistProfile: {
          defaultCreditLine: '© Ewa Line',
          defaultCreditTemplate: '© Legacy',
        },
      }),
    ).toEqual({
      defaultCreditLine: '© Ewa Line',
    });

    // Last-resort legacy fallback only when neither defaultCreditLine nor creditTemplate is set.
    expect(
      resolveDetailsCreditDefaults({
        ingestDefaults: null,
        artistProfile: {
          defaultCreditTemplate: '© Last Resort',
        },
      }),
    ).toEqual({
      defaultCreditLine: '© Last Resort',
    });
  });

  it('resolveCreditLineForDetails resolves templates, literals, venue defaults, and intentional blanks', () => {
    const { resolveCreditLineForDetails } = detailsPanelMod;

    expect(
      resolveCreditLineForDetails({
        defaultCreditLine: '',
        artistName: 'Katarzyna Kobro',
        photographer: 'Jan Kowalski',
        venue: 'Iolas',
      }),
    ).toBe('');

    expect(
      resolveCreditLineForDetails({
        defaultCreditLine: '© Fixed Studio Credit',
        artistName: '',
        photographer: '',
      }),
    ).toBe('© Fixed Studio Credit');

    expect(
      resolveCreditLineForDetails({
        defaultCreditLine: '© {artist}, photo: {photographer} ({year})',
        artistName: 'Katarzyna Kobro',
        photographer: 'Jan Kowalski',
        year: '2025',
      }),
    ).toBe('© Katarzyna Kobro, photo: Jan Kowalski (2025)');

    expect(
      resolveCreditLineForDetails({
        defaultCreditLine: '© {artist}',
        artistName: 'Katarzyna Kobro',
        venue: 'Galeria X',
      }),
    ).toBe('© Katarzyna Kobro, courtesy of Galeria X');
  });

  it('buildInitialSingleDraft pre-fills untagged fields without overwriting saved metadata and reaches buildDetailsMetadata', async () => {
    const { buildInitialSingleDraft, resolveDetailsCreditDefaults } = detailsPanelMod;

    // 1-arg call remains backwards-compatible.
    const bareStack = makeStack({ metadata: null });
    expect(buildInitialSingleDraft(bareStack)).toMatchObject({
      photographer: '',
      credit: '',
    });

    // With prefill from real ArchiveService save -> reopen -> getIngestDefaults():
    const tmpRoot = createTempDir('teka-fix1-e2e-');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const vaultDir = path.join(tmpRoot, 'vault');
    fs.mkdirSync(path.join(vaultDir, '2025'), { recursive: true });
    fs.writeFileSync(path.join(vaultDir, '2025', 'note.txt'), 'fixture\n', 'utf8');

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });

    let loadedDefaults: IngestDefaults;
    let loadedArtist: ArtistProfile;
    const svc = new ArchiveService(platform, makeStubExiftool());
    try {
      await svc.addVault({ path: vaultDir, label: 'E2E Vault' });
      svc.saveArtistProfile({
        ...svc.getArtistProfile(),
        artistName: 'Katarzyna Kobro',
        defaultPhotographer: 'Legacy Camera Name',
        defaultCreditLine: '© {artist}',
        defaultCopyright: '© {artist}, {year}',
      });
      await svc.flushVaultVocabulary();
    } finally {
      await svc.close();
    }

    const svcRead = new ArchiveService(platform, makeStubExiftool());
    try {
      await svcRead.addVault({ path: vaultDir, label: 'E2E Vault' });
      loadedDefaults = svcRead.getIngestDefaults();
      loadedArtist = svcRead.getArtistProfile();
      expect(loadedArtist.defaultPhotographer).toBe('Legacy Camera Name');
    } finally {
      await svcRead.close();
      cleanupTempDir(tmpRoot);
    }

    const resolved = resolveDetailsCreditDefaults({
      ingestDefaults: loadedDefaults,
      artistProfile: loadedArtist,
    });
    expect(resolved).toEqual({ defaultCreditLine: '© {artist}' });
    const prefill: DetailsSingleDraftPrefill = {
      ...resolved,
      defaultCopyright: loadedArtist.defaultCopyright,
      artistName: loadedArtist.artistName,
      userDisplayName: 'Katarzyna Kobro',
    };

    const hydrated = buildInitialSingleDraft(bareStack, prefill);
    // The retired Settings photographer key must not autofill the per-shot field.
    expect(hydrated.photographer).toBe('');
    expect(hydrated.credit).toBe('© Katarzyna Kobro');
    expect(hydrated.copyright).toBe('© Katarzyna Kobro, 2025');

    const builtMeta = buildDetailsMetadata(
      {
        assetType: hydrated.assetType,
        title: hydrated.title,
        creators: hydrated.creators,
        year: hydrated.year,
        heightStr: hydrated.heightStr,
        widthStr: hydrated.widthStr,
        depthStr: hydrated.depthStr,
        mediumParts: hydrated.mediumParts,
        artworkTypesList: hydrated.artworkTypesList,
        shotVariant: hydrated.shotVariant,
        visibleWorks: hydrated.visibleWorks,
        eventTitle: hydrated.eventTitle,
        openingDate: hydrated.openingDate,
        closingDate: hydrated.closingDate,
        eventKind: 'gallery',
        eventParticipants: hydrated.eventParticipants,
        participantsEdited: hydrated.participantsEdited,
        venue: hydrated.venue,
        city: hydrated.city,
        country: hydrated.country,
        countryCode: hydrated.countryCode,
        curator: hydrated.curator,
        photographer: hydrated.photographer,
        credit: hydrated.credit,
        copyright: hydrated.copyright,
        destinations: hydrated.destinations,
        captionExtra: hydrated.captionExtra,
      },
      { metadata: bareStack.metadata, dimensionsRawFallback: bareStack.parsed.dimensionsRaw },
    );
    expect(builtMeta.photographer).toBeNull();
    expect(builtMeta.credit).toBe('© Katarzyna Kobro');
    expect(builtMeta.artworks[0]?.copyright).toBe('© Katarzyna Kobro, 2025');

    // Saved photographer & credit on the stack are never overwritten.
    const savedBothStack = makeStack({
      metadata: {
        assetType: 'artwork',
        shotVariant: 'crop',
        artworks: [
          {
            invNo: '2025_001',
            title: 'Work',
            creator: 'Katarzyna Kobro',
            creators: ['Katarzyna Kobro'],
            year: '2025',
            medium: null,
            heightCm: null,
            widthCm: null,
            depthCm: null,
            dimensionsRaw: null,
            copyright: null,
          },
        ],
        eventTitle: null,
        eventKind: null,
        showKind: null,
        venue: null,
        city: null,
        country: null,
        curator: null,
        photographer: 'Saved Photographer',
        credit: '© Saved Credit',
        copyright: null,
        destinations: [],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: null,
        instanceId: null,
      },
    });
    expect(buildInitialSingleDraft(savedBothStack, prefill)).toMatchObject({
      photographer: 'Saved Photographer',
      credit: '© Saved Credit',
    });

    // Saved photographer survives; a blank credit still resolves from the artist template.
    const savedPhotoOnlyStack = makeStack({
      metadata: {
        ...savedBothStack.metadata!,
        photographer: 'Maria Nowak',
        credit: null,
      },
    });
    expect(buildInitialSingleDraft(savedPhotoOnlyStack, prefill)).toMatchObject({
      photographer: 'Maria Nowak',
      credit: '© Katarzyna Kobro',
    });

    // No profile photographer prefill: a blank photographer stays blank while saved credit wins.
    const savedCreditOnlyStack = makeStack({
      metadata: {
        ...savedBothStack.metadata!,
        photographer: null,
        credit: '© Fixed Archive Credit',
      },
    });
    expect(buildInitialSingleDraft(savedCreditOnlyStack, prefill)).toMatchObject({
      photographer: '',
      credit: '© Fixed Archive Credit',
    });

    // Blank defaultCreditLine leaves credit empty and still does not autofill photographer.
    expect(
      buildInitialSingleDraft(bareStack, {
        defaultCreditLine: '',
        artistName: 'Katarzyna Kobro',
      }),
    ).toMatchObject({
      photographer: '',
      credit: '',
    });
  });

  it('resolves a view copyright from the event opening year, not the import year', () => {
    const { buildInitialSingleDraft } = detailsPanelMod;
    const viewStack = makeStack({
      metadata: {
        assetType: 'view',
        shotVariant: 'Installation view',
        artworks: [],
        eventTitle: 'Winter Show',
        eventYear: '2021',
        openingDate: '2021-05-01',
        closingDate: null,
        eventKind: 'gallery',
        showKind: 'solo',
        venue: 'Galeria X',
        city: null,
        country: null,
        curator: null,
        photographer: null,
        credit: null,
        copyright: null,
        destinations: [],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: null,
        instanceId: null,
      },
    });

    expect(
      buildInitialSingleDraft(viewStack, {
        defaultCopyright: '© {artist}, {year}',
        artistName: 'Katarzyna Kobro',
      }).copyright,
    ).toBe('© Katarzyna Kobro, 2021');
  });

  it('edits the second title in DetailsPanel and saves it without changing a folder or file name (D-143)', () => {
    const { buildInitialSingleDraft, applySecondaryTitleToMetadata, buildSingleSaveCommandInput } =
      detailsPanelMod;

    const stack = makeStack();
    const fileNamesBefore = stack.files.map((file) => file.fileNameNfc);
    const snapshot = buildInitialSingleDraft(stack);
    expect(snapshot.titleSecondary).toBe('');

    const built = buildDetailsMetadata(
      {
        assetType: snapshot.assetType,
        title: snapshot.title,
        creators: snapshot.creators,
        year: snapshot.year,
        heightStr: snapshot.heightStr,
        widthStr: snapshot.widthStr,
        depthStr: snapshot.depthStr,
        mediumParts: snapshot.mediumParts,
        artworkTypesList: snapshot.artworkTypesList,
        shotVariant: snapshot.shotVariant,
        visibleWorks: snapshot.visibleWorks,
        eventTitle: snapshot.eventTitle,
        openingDate: snapshot.openingDate,
        closingDate: snapshot.closingDate,
        eventKind: snapshot.eventKind ?? 'gallery',
        eventParticipants: snapshot.eventParticipants,
        participantsEdited: snapshot.participantsEdited,
        venue: snapshot.venue,
        city: snapshot.city,
        country: snapshot.country,
        countryCode: snapshot.countryCode,
        curator: snapshot.curator,
        photographer: snapshot.photographer,
        credit: snapshot.credit,
        copyright: snapshot.copyright,
        destinations: snapshot.destinations,
        captionExtra: snapshot.captionExtra,
      },
      { metadata: stack.metadata, dimensionsRawFallback: stack.parsed.dimensionsRaw },
    );

    applySecondaryTitleToMetadata(built, {
      titleSecondary: '  Rozbłysk  ',
      secondLanguage: 'pl',
    });

    expect(built.artworks[0]).toMatchObject({
      title: snapshot.title,
      invNo: stack.metadata?.artworks[0]?.invNo ?? '',
      titleSecondary: 'Rozbłysk',
      titleSecondaryLang: 'pl',
    });

    // The primary title (which naming derives from) and every on-disk file name are untouched.
    expect(built.artworks[0]?.title).toBe(snapshot.title);
    expect(stack.files.map((file) => file.fileNameNfc)).toEqual(fileNamesBefore);
    const command = buildSingleSaveCommandInput(stack.shotKey, built, false);
    expect(command.renames).toBeUndefined();
    expect(command.items).toHaveLength(1);
    expect(command.items[0].metadata.artworks[0]?.titleSecondary).toBe('Rozbłysk');
  });

  it('shows the second-title field only when the vault has a second language (D-143)', () => {
    const renderPanel = (secondLanguage: string | null): string => {
      globalWithWindow.window = {};
      return renderToStaticMarkup(
        React.createElement(detailsPanelMod.DetailsPanel, {
          summary: null,
          selectedStacks: [makeStack()],
          allArtworks: [],
          secondLanguage,
          onSaveStackMetadata: async () => {},
          onBatchSaveMetadata: async () => {},
        }),
      );
    };

    const polish = renderPanel('pl');
    expect(polish).toContain('data-testid="details-secondary-title-input"');
    expect(polish).toContain('Title in Polish');

    const singleLanguage = renderPanel(null);
    expect(singleLanguage).not.toContain('data-testid="details-secondary-title-input"');
    expect(singleLanguage).not.toContain('Title in Polish');
  });

  it('renders DetailsPanel cleanly via SSR', () => {
    globalWithWindow.window = {};
    const html = renderToStaticMarkup(
      React.createElement(detailsPanelMod.DetailsPanel, {
        summary: null,
        selectedStacks: [makeStack()],
        allArtworks: [],
        onSaveStackMetadata: async () => {},
        onBatchSaveMetadata: async () => {},
      }),
    );
    expect(html).toContain('Photographer');
    expect(html).toContain('Photo credit (as published)');
  });
});
