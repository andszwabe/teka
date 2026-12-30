import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AppSettings,
  ArtistProfile,
  ImageStack,
  IngestCard,
  UserProfile,
  VaultState,
} from '../../src/shared/types';
import type { VaultLinkStatus } from '../../src/shared/vault-link';
import type { CardDraft } from '../../src/shared/ingest-draft';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function getAttr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'));
  return match ? match[1] : null;
}

function getTagByTestId(html: string, testId: string): string {
  const re = new RegExp(`<[a-z0-9-]+\\b[^>]*data-testid="${testId}"[^>]*>`, 'i');
  const match = html.match(re);
  expect(match, `expected element with data-testid="${testId}"`).not.toBeNull();
  return match![0];
}

function hasBorderClass(tag: string): boolean {
  const cls = getAttr(tag, 'class') ?? '';
  return cls
    .split(/\s+/)
    .some((token) => /^border(?:-(?:t|r|b|l|x|y|[1248]))?$/.test(token));
}

const noop = () => {};

const SAMPLE_FILE = {
  fileId: 'file-1',
  shotKey: '/vault/2026/work/work',
  rawFsPath: '/vault/2026/work/work_master.jpg',
  canonicalNfcPath: '/vault/2026/work/work_master.jpg',
  relativeNfcPath: '2026/work/work_master.jpg',
  fileNameNfc: 'work_master.jpg',
  extension: '.jpg',
  assetRole: 'work_stack',
  imageRole: 'master',
  pixelWidth: 2000,
  pixelHeight: 1500,
  stSize: 1024,
  stMtimeMs: 1_700_000_000_000,
  isDataless: false,
  headTailHash: 'abc',
};

const SAMPLE_STACK = {
  shotKey: '/vault/2026/work/work',
  baseName: 'work',
  displayTitle: 'Untitled Study With A Very Long Exhibition Title',
  relativeFolderNfc: '2026/work',
  logicalParentDirNfc: '/vault/2026/work',
  assetRole: 'work_stack',
  year: '2026',
  files: [SAMPLE_FILE],
  previewFile: SAMPLE_FILE,
  hasMaster: true,
  hasJpeg: false,
  hasRaw: false,
  hasCloudOnlyFiles: false,
  totalSizeBytes: 1024,
  latestMtimeMs: 1_700_000_000_000,
  metadata: { assetType: 'artwork', shotVariant: 'wall', artworks: [], destinations: [] },
  parsed: {
    year: '2026',
    baseName: 'work',
    shotVariant: 'wall',
    imageVariant: null,
    dimensionsRaw: null,
    venue: null,
  },
} as unknown as ImageStack;

const SAMPLE_INGEST_CARD: IngestCard = {
  cardId: 'card-1',
  groupKey: 'card-1',
  baseName: 'DSC0001',
  seq: 1,
  previewFsPath: '/tmp/import/DSC0001.jpg',
  flags: [],
  files: [
    {
      rawFsPath: '/tmp/import/DSC0001.tif',
      fileNameNfc: 'DSC0001.tif',
      extension: '.tif',
      sizeBytes: 4096,
      mtimeMs: 1_700_000_000_000,
      imageRole: 'master',
      pixelWidth: 4000,
      pixelHeight: 3000,
      flags: [],
      metadata: null,
    } as unknown as IngestCard['files'][number],
    {
      rawFsPath: '/tmp/import/DSC0001.jpg',
      fileNameNfc: 'DSC0001.jpg',
      extension: '.jpg',
      sizeBytes: 2048,
      mtimeMs: 1_700_000_000_000,
      imageRole: 'web',
      pixelWidth: 2000,
      pixelHeight: 1500,
      flags: [],
      metadata: null,
    } as unknown as IngestCard['files'][number],
  ],
} as unknown as IngestCard;

const SAMPLE_DRAFT: CardDraft = {
  classification: 'artwork',
  cardBranch: 'studio',
  workTitle: 'Study',
  artworkInvNo: '',
  titleSecondary: '',
  titleSecondaryLang: null,
  year: '2026',
  shotVariant: 'wall',
  imageVariant: '',
  heightStr: '100',
  widthStr: '80',
  depthStr: '',
  medium: 'oil on canvas',
  media: ['oil on canvas'],
  mediumParts: [],
  artworkType: 'painting',
  artworkTypes: ['painting'],
  viewKind: '',
  visibleArtworkInvNos: [],
  shotNote: '',
  captionExtra: '',
  photographer: 'Jan Kowalski',
  credit: '',
  copyright: '',
  eventName: '',
  venue: '',
  city: '',
  country: '',
  countryCode: null,
  curator: [],
  dirtyFields: {},
  autofilledFields: {},
  autofilledChips: {},
} as unknown as CardDraft;

const SAMPLE_VAULT_STATE: VaultState = {
  vaults: [{ id: 'v1', path: '/vaults/studio', label: 'Studio', artistName: 'Marcel Broodthaers' }],
  activeVaultId: 'v1',
};

const SAMPLE_SETTINGS: AppSettings = {
  artworkFilenameTemplate: '',
  exhibitionFilenameTemplate: '',
  folderStructurePreset: 'default_yy',
  showStackIndicators: true,
  jpegLongEdge: 2400,
  enableTpdfDither: true,
  gridColumns: 4,
  interfaceScale: 1.4,
  exportPacks: [
    {
      slug: 'press',
      label: 'Press',
      destinations: ['press'],
      includeTexts: true,
      format: 'zip',
    },
  ],
  requiredFields: ['title', 'year'],
};

const SAMPLE_USER: UserProfile = { displayName: 'Marcel Broodthaers', role: 'artist' };
const SAMPLE_PROFILE: ArtistProfile = {
  artistName: 'Marcel Broodthaers',
  defaultMedium: '',
  defaultMedia: [],
  defaultTypes: [],
  defaultCreditTemplate: '© {artist}',
  defaultCopyright: '',
  defaultCity: '',
  defaultCountry: '',
  representedGalleries: ['Example Gallery'],
};

describe('flat chrome for large view, dialogs, settings, and import (94 s6)', () => {
  let server: ViteDevServer;
  const load = async <T>(p: string): Promise<T> =>
    (await server.ssrLoadModule(`/src/renderer/components/${p}`)) as T;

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

  it('LoupeOverlay uses a dark overlay with flat borderless buttons and square image', async () => {
    const { LoupeOverlay } = await load<{ LoupeOverlay: React.FC<Record<string, unknown>> }>(
      'LoupeOverlay.tsx',
    );
    const html = renderToStaticMarkup(
      React.createElement(LoupeOverlay, {
        stacks: [SAMPLE_STACK],
        activeShotKey: SAMPLE_STACK.shotKey,
        onChangeStack: noop,
        onClose: noop,
      }),
    );

    const overlay = getTagByTestId(html, 'loupe-overlay');
    expect(getAttr(overlay, 'style')).toContain('background-color:#141414');
    expect(html).toContain('aria-pressed="false"');
    const buttons = html.match(/<button\b[^>]*>/gi) ?? [];
    expect(buttons.length).toBe(4);
    for (const btn of buttons) {
      expect(getAttr(btn, 'class')).toContain('border-0');
      expect(hasBorderClass(btn)).toBe(false);
    }
    const imgTag = html.match(/<img\b[^>]*>/i)?.[0] ?? '';
    expect(getAttr(imgTag, 'style') ?? '').not.toContain('box-shadow');
    expect(getAttr(imgTag, 'style') ?? '').not.toContain('border-radius');
  });

  it('ZoomableImageViewer uses borderless round arrows and borderless zoom pill', async () => {
    const { ZoomableImageViewer } = await load<{
      ZoomableImageViewer: React.FC<Record<string, unknown>>;
    }>('ZoomableImageViewer.tsx');
    const html = renderToStaticMarkup(
      React.createElement(ZoomableImageViewer, {
        fitSrc: 'thumb://incoming?path=a&size=large',
        viewSrc: 'thumb://incoming?path=a&size=view',
        alt: 'Study',
        onPrevShot: noop,
        onNextShot: noop,
      }),
    );

    const prev = getTagByTestId(html, 'viewer-prev-shot');
    const next = getTagByTestId(html, 'viewer-next-shot');
    expect(getAttr(prev, 'class')).toContain('rounded-full');
    expect(getAttr(prev, 'class')).toContain('border-0');
    expect(getAttr(next, 'class')).toContain('rounded-full');
    expect(getAttr(next, 'class')).toContain('border-0');

    const controls = getTagByTestId(html, 'zoom-controls');
    expect(getAttr(controls, 'class')).toContain('border-0');
    for (const testId of ['zoom-out', 'zoom-fit-toggle', 'zoom-in']) {
      const btn = getTagByTestId(html, testId);
      expect(getAttr(btn, 'class')).toContain('border-0');
      expect(getAttr(btn, 'class')).not.toContain('border-r');
    }
  });

  it('floating dialogs keep one outer border and strip inner button/path borders', async () => {
    const { ShortcutsDialog } = await load<{ ShortcutsDialog: React.FC<{ onClose: () => void }> }>(
      'ShortcutsDialog.tsx',
    );
    const g = globalThis as unknown as { document?: unknown };
    const hadDoc = Object.prototype.hasOwnProperty.call(globalThis, 'document');
    const prevDoc = g.document;
    let shortcutsHtml: string;
    try {
      g.document = { activeElement: null };
      shortcutsHtml = renderToStaticMarkup(React.createElement(ShortcutsDialog, { onClose: noop }));
    } finally {
      if (hadDoc) g.document = prevDoc;
      else delete g.document;
    }
    expect(hasBorderClass(getTagByTestId(shortcutsHtml, 'shortcuts-dialog'))).toBe(true);
    expect(getAttr(getTagByTestId(shortcutsHtml, 'shortcuts-close'), 'class')).toContain(
      'border-0',
    );

    const { CrashRecoveryModal } = await load<{
      CrashRecoveryModal: React.FC<Record<string, unknown>>;
    }>('CrashRecoveryModal.tsx');
    const crashHtml = renderToStaticMarkup(
      React.createElement(CrashRecoveryModal, {
        transactions: [
          {
            txId: 'tx-1',
            txType: 'rename',
            state: 'COMMITTING',
            opCount: 2,
            doneCount: 1,
            createdAt: 1,
            updatedAt: 1,
            errorMessage: null,
          },
        ],
        onRecover: async () => {},
      }),
    );
    expect(hasBorderClass(getTagByTestId(crashHtml, 'crash-recovery-dialog'))).toBe(true);
    expect(getAttr(getTagByTestId(crashHtml, 'crash-recovery-rollback'), 'class')).toContain(
      'border-0',
    );
    expect(getAttr(getTagByTestId(crashHtml, 'crash-recovery-resume'), 'class')).toContain(
      'border-0',
    );

    const { NewVaultDialog } = await load<{ NewVaultDialog: React.FC<Record<string, unknown>> }>(
      'NewVaultDialog.tsx',
    );
    const newVaultHtml = renderToStaticMarkup(
      React.createElement(NewVaultDialog, {
        folderPath: '/tmp/folder',
        onCreate: noop,
        onChooseAnother: noop,
        onCancel: noop,
      }),
    );
    expect(getAttr(getTagByTestId(newVaultHtml, 'new-vault-create'), 'class')).toContain(
      'border-0',
    );

    const { VaultCopyDialog } = await load<{
      VaultCopyDialog: React.FC<Record<string, unknown>>;
    }>('VaultCopyDialog.tsx');
    const copyHtml = renderToStaticMarkup(
      React.createElement(VaultCopyDialog, {
        original: SAMPLE_VAULT_STATE.vaults[0],
        copyPath: '/tmp/copy',
        onChoose: noop,
        onCancel: noop,
      }),
    );
    expect(getAttr(getTagByTestId(copyHtml, 'vault-copy-use'), 'class')).toContain('border-0');

    const { ExportModal } = await load<{ ExportModal: React.FC<Record<string, unknown>> }>(
      'ExportModal.tsx',
    );
    const exportHtml = renderToStaticMarkup(
      React.createElement(ExportModal, {
        activeVaultRoot: '/vaults/studio',
        selectedShotKeys: [],
        visibleShotKeys: ['a'],
        totalArchiveCount: 1,
        onClose: noop,
      }),
    );
    expect(getAttr(getTagByTestId(exportHtml, 'export-dest-csv'), 'class')).toContain('border-0');
    expect(getAttr(getTagByTestId(exportHtml, 'export-choose-csv'), 'class')).toContain(
      'border-0',
    );
  });

  it('notices and empty states drop decorative boxes', async () => {
    const { VaultLinkBanner } = await load<{
      VaultLinkBanner: React.FC<Record<string, unknown>>;
    }>('VaultLinkBanner.tsx');
    const status: VaultLinkStatus = {
      state: 'unlinked',
      path: '/vaults/studio',
      found: ['/vaults/moved'],
      scanProblem: null,
    };
    const bannerHtml = renderToStaticMarkup(
      React.createElement(VaultLinkBanner, {
        status,
        onUseFound: noop,
        onLocate: noop,
        onRestoreIdentity: noop,
        onKeepFolder: noop,
      }),
    );
    expect(getAttr(getTagByTestId(bannerHtml, 'vault-link-use-found'), 'class')).toContain(
      'border-0',
    );
    expect(getAttr(getTagByTestId(bannerHtml, 'vault-link-locate'), 'class')).toContain('border-0');

    const { EmptyState } = await load<{ EmptyState: React.FC<{ onOpenArchive: () => void }> }>(
      'EmptyState.tsx',
    );
    const emptyHtml = renderToStaticMarkup(
      React.createElement(EmptyState, { onOpenArchive: noop }),
    );
    expect(emptyHtml).not.toContain('border p-10');
    expect(emptyHtml).toContain('border-0 rounded-[5px]');

    const { ResumeBanner } = await load<{ ResumeBanner: React.FC<Record<string, unknown>> }>(
      'import/ResumeBanner.tsx',
    );
    const resumeHtml = renderToStaticMarkup(
      React.createElement(ResumeBanner, {
        sessions: [
          {
            id: 's1',
            name: 'Studio 2026',
            branch: 'studio',
            stage: 'classify',
            createdAt: '2026-12-01T10:00:00Z',
            updatedAt: '2026-12-01T12:00:00Z',
            cardCount: 3,
            classifiedCount: 1,
          },
        ],
        onResume: noop,
      }),
    );
    expect(getAttr(getTagByTestId(resumeHtml, 'import-resume-banner'), 'class')).toContain(
      'border-0',
    );
    expect(getAttr(getTagByTestId(resumeHtml, 'import-resume-button'), 'class')).toContain(
      'border-0',
    );
  });

  it('settings keeps modal outer border while stripping read-only input, scale, and card borders', async () => {
    const { SettingsDrawer } = await load<{ SettingsDrawer: React.FC<Record<string, unknown>> }>(
      'SettingsDrawer.tsx',
    );
    const html = renderToStaticMarkup(
      React.createElement(SettingsDrawer, {
        onClose: noop,
        onSettingsSaved: noop,
        vaultState: SAMPLE_VAULT_STATE,
        onAddVault: noop,
        onSwitchVault: noop,
        onUpdateVault: async () => {},
        onRemoveVault: async () => {},
        initialData: {
          userProfile: SAMPLE_USER,
          profile: SAMPLE_PROFILE,
          settings: SAMPLE_SETTINGS,
          prefsPath: '/home/test/.config/teka/preferences.json',
        },
      }),
    );

    const modal = getTagByTestId(html, 'settings-modal');
    expect(hasBorderClass(modal)).toBe(true);
    expect(getAttr(modal, 'class')).not.toContain('border-l');
    expect(getAttr(getTagByTestId(html, 'settings-modal-close'), 'class')).toContain('border-0');
    expect(getAttr(getTagByTestId(html, 'profile-role-readonly'), 'class')).toContain('border-0');
    expect(getAttr(getTagByTestId(html, 'settings-session-root-path'), 'class')).toContain(
      'border-0',
    );
    expect(getAttr(getTagByTestId(html, 'settings-preferences-path'), 'class')).toContain(
      'border-0',
    );
    expect(getAttr(getTagByTestId(html, 'settings-interface-scale-140'), 'class')).toContain(
      'border-0',
    );
    expect(getAttr(getTagByTestId(html, 'settings-interface-scale-140'), 'class')).not.toContain(
      'border-r',
    );
    expect(hasBorderClass(getTagByTestId(html, 'settings-vault-item'))).toBe(false);
    expect(hasBorderClass(getTagByTestId(html, 'settings-represented-gallery-chip'))).toBe(false);
  });

  it('import screens and ingest workspace drop decorative boxes and keep frameless thumbnails', async () => {
    const { StepType } = await load<{ StepType: React.FC<Record<string, unknown>> }>(
      'import/StepType.tsx',
    );
    const typeHtml = renderToStaticMarkup(
      React.createElement(StepType, { selected: 'event', onSelect: noop, onConfirm: noop }),
    );
    expect(getAttr(getTagByTestId(typeHtml, 'import-type-event'), 'class')).toContain('border-0');
    expect(getAttr(getTagByTestId(typeHtml, 'import-type-event'), 'style')).toContain(
      'var(--state-selected)',
    );
    expect(getAttr(getTagByTestId(typeHtml, 'import-type-studio'), 'class')).toContain('border-0');

    const { StepRaws } = await load<{ StepRaws: React.FC<Record<string, unknown>> }>(
      'import/StepRaws.tsx',
    );
    const rawsHtml = renderToStaticMarkup(
      React.createElement(StepRaws, {
        rawsByExtension: { '.cr3': 2 },
        rawDir: '/v/imports/s/raw',
        editedDir: '/v/imports/s/edited',
        selected: 'pre-edited',
        onSelect: noop,
        onConfirm: noop,
        onBack: noop,
        busy: false,
        error: null,
      }),
    );
    expect(getAttr(getTagByTestId(rawsHtml, 'import-raws-edit-first'), 'class')).toContain(
      'border-0',
    );
    expect(getAttr(getTagByTestId(rawsHtml, 'import-raws-pre-edited'), 'style')).toContain(
      'var(--state-selected)',
    );

    const { StepSource } = await load<{ StepSource: React.FC<Record<string, unknown>> }>(
      'import/StepSource.tsx',
    );
    const sourceHtml = renderToStaticMarkup(
      React.createElement(StepSource, {
        onNext: noop,
        onBack: noop,
        busy: false,
        error: null,
      }),
    );
    expect(hasBorderClass(getTagByTestId(sourceHtml, 'import-source-dropzone'))).toBe(false);
    expect(sourceHtml).toContain('border-dashed');
    expect(getAttr(getTagByTestId(sourceHtml, 'import-choose-folder'), 'class')).toContain(
      'border-0',
    );

    const { CardRail } = await load<{ CardRail: React.FC<Record<string, unknown>> }>(
      'ingest/CardRail.tsx',
    );
    const railHtml = renderToStaticMarkup(
      React.createElement(CardRail, {
        cards: [SAMPLE_INGEST_CARD],
        drafts: { [SAMPLE_INGEST_CARD.cardId]: SAMPLE_DRAFT },
        order: [0],
        activeCardIdx: 0,
        captureType: 'mixed',
        onSelect: noop,
        onBranchChange: noop,
      }),
    );
    expect(hasBorderClass(getTagByTestId(railHtml, 'ingest-card-row'))).toBe(false);
    expect(hasBorderClass(getTagByTestId(railHtml, 'ingest-card-thumb'))).toBe(false);
    const thumbImg = railHtml.match(/<img\b[^>]*>/i)?.[0] ?? '';
    expect(getAttr(thumbImg, 'class')).toContain('max-w-full max-h-full object-contain');
    expect(getAttr(thumbImg, 'style')).toContain('var(--thumb-radius)');
    expect(getAttr(thumbImg, 'style')).toContain('var(--thumb-shadow)');

    const { ClassifyStage } = await load<{ ClassifyStage: React.FC<Record<string, unknown>> }>(
      'ingest/ClassifyStage.tsx',
    );
    const classifyHtml = renderToStaticMarkup(
      React.createElement(ClassifyStage, {
        cards: [SAMPLE_INGEST_CARD],
        drafts: { [SAMPLE_INGEST_CARD.cardId]: SAMPLE_DRAFT },
        activeCardIdx: 0,
        captureType: 'event',
        masterNotice: null,
        splitOpen: false,
        onSelect: noop,
        onClassify: noop,
        onPickMaster: noop,
        onToggleSplit: noop,
        onCloseSplit: noop,
        onSplit: noop,
      }),
    );
    expect(getAttr(getTagByTestId(classifyHtml, 'classify-card'), 'class')).toContain('border-0');
    expect(getAttr(getTagByTestId(classifyHtml, 'classify-artwork'), 'class')).toContain(
      'border-0',
    );
    expect(getAttr(getTagByTestId(classifyHtml, 'classify-artwork'), 'style')).toContain(
      'var(--state-selected)',
    );

    const { DescribeStage } = await load<{ DescribeStage: React.FC<Record<string, unknown>> }>(
      'ingest/DescribeStage.tsx',
    );
    const describeHtml = renderToStaticMarkup(
      React.createElement(DescribeStage, {
        cards: [SAMPLE_INGEST_CARD],
        activeCardIdx: 0,
        activeCard: SAMPLE_INGEST_CARD,
        activeDraft: SAMPLE_DRAFT,
        batchDefaults: {
          captureType: 'studio',
          artistName: 'Marcel Broodthaers',
          year: '2026',
          venue: '',
          city: '',
          country: '',
          curator: [],
          photographer: '',
          credit: '',
          defaultCopyright: '',
          defaultMedium: '',
          defaultMedia: [],
          defaultArtworkTypes: [],
          untitledWord: 'untitled',
          withArtists: [],
        },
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
        setSessionWorks: noop,
        creditTemplate: '© {artist}',
        userDisplayName: 'Marcel Broodthaers',
        curatorOptions: [],
        inputClass: 'w-full h-8 px-2.5 text-[12px] border',
        mediumOptions: [],
        artworkTypeOptions: [],
        viewKindOptions: [],
        loadUnifiedOptions: async () => [],
        isReq: () => false,
        patchActiveDraft: noop,
        flushNow: noop,
        recordSessionValue: noop,
        handleAcceptTitleCandidate: noop,
        handleCreateOrLinkTitle: noop,
        renameAsk: { oldTitle: 'Old', newTitle: 'New' },
        onRenameForAll: noop,
        onMakeNewWork: noop,
        onRenameCancel: noop,
        onNextShot: noop,
      }),
    );
    expect(hasBorderClass(getTagByTestId(describeHtml, 'ingest-stack-composition'))).toBe(false);
    expect(hasBorderClass(getTagByTestId(describeHtml, 'ingest-card-files'))).toBe(false);
    expect(getAttr(getTagByTestId(describeHtml, 'title-rename-make-new'), 'class')).toContain(
      'border-0',
    );
    expect(getAttr(getTagByTestId(describeHtml, 'title-rename-all'), 'class')).toContain(
      'border-0',
    );

    const { SessionWideChoice } = await load<{
      SessionWideChoice: React.FC<Record<string, unknown>>;
    }>('ingest/SessionWideChoice.tsx');
    const wideHtml = renderToStaticMarkup(
      React.createElement(SessionWideChoice, {
        field: 'photographer',
        offers: [{ field: 'photographer', otherCount: 2, shortcut: true }],
      }),
    );
    expect(hasBorderClass(getTagByTestId(wideHtml, 'session-wide-photographer'))).toBe(false);
    expect(getAttr(getTagByTestId(wideHtml, 'session-wide-this'), 'class')).toContain('border-0');
    expect(getAttr(getTagByTestId(wideHtml, 'session-wide-all'), 'class')).toContain('border-0');
  });
});
