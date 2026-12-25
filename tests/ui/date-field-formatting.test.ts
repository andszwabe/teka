import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildArtworkFilename, buildExhibitionFilename } from '../../src/core/naming/engine';
import type { ImportContext } from '../../src/shared/import-context';
import type {
  AppSettings,
  ArchiveSummary,
  ArtistProfile,
  ArtworkSummary,
  BatchMetadataPatch,
  DualLayerMetadata,
  FileRecord,
  ImageStack,
  UserProfile,
  VaultState,
} from '../../src/shared/types';

type DateFormatSetting =
  | 'system'
  | 'DD-MM-YYYY'
  | 'DD.MM.YYYY'
  | 'DD/MM/YYYY'
  | 'MM/DD/YYYY'
  | 'YYYY-MM-DD';

type AppSettingsWithDateFormat = AppSettings & {
  dateFormat?: DateFormatSetting;
};

interface DateFormatModule {
  setActiveDateFormat: (format: DateFormatSetting) => void;
  setActiveSystemLocale: (locale: string | null | undefined) => void;
  resetActiveDateFormatForTests: () => void;
}

interface CommitDateFieldTextResult {
  nextIso: string;
  nextText: string;
  error: string | null;
}

interface DateFieldProps {
  value: string;
  onChange: (nextIso: string) => void;
  dateFormat?: DateFormatSetting;
  'data-testid'?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  name?: string;
  'aria-label'?: string;
}

interface DateFieldModule {
  DateField: React.FC<DateFieldProps>;
  commitDateFieldText: (
    rawText: string,
    fallbackIso: string,
    dateFormat?: DateFormatSetting,
  ) => CommitDateFieldTextResult;
  resetDateFormatHydrationForTests: () => void;
}

interface StepContextModule {
  StepContext: React.FC<{
    branch: 'event' | 'studio';
    initialName: string;
    initialContext: ImportContext | null;
    defaults: {
      artistName: string;
      displayName: string;
      city: string;
      country: string;
      creditTemplate: string;
      untitledWord: string;
      defaultMedium: string;
      defaultCopyright: string;
    };
    onNext: (payload: { context: ImportContext; studioName: string }) => void;
    busy: boolean;
    error: string | null;
    dateFormat?: DateFormatSetting;
  }>;
}

interface DetailsPanelModule {
  DetailsPanel: React.FC<{
    testId?: string;
    summary: ArchiveSummary | null;
    selectedStacks: ImageStack[];
    allArtworks: ArtworkSummary[];
    requiredFields?: readonly string[];
    onSaveStackMetadata: (shotKey: string, metadata: DualLayerMetadata) => Promise<void>;
    onBatchSaveMetadata: (shotKeys: string[], patch: BatchMetadataPatch) => Promise<void>;
    dateFormat?: DateFormatSetting;
  }>;
}

interface SettingsDrawerInitialData {
  userProfile: UserProfile;
  profile: ArtistProfile;
  settings: AppSettingsWithDateFormat;
  prefsPath?: string;
  identityLocked?: boolean;
}

interface PersistSettingsFormInput {
  userProfile: UserProfile;
  identityLocked: boolean;
  vaultState: VaultState;
  vaultDrafts: Record<string, { label: string; artistName: string }>;
  profile: ArtistProfile;
  defaultTypeText: string;
  settings: AppSettingsWithDateFormat;
  saveUserProfile: (profile: UserProfile) => Promise<UserProfile>;
  onUpdateVault: (
    vaultId: string,
    patch: { label?: string; artistName?: string | null },
  ) => Promise<void>;
  saveArtistProfile: (profile: ArtistProfile) => Promise<ArtistProfile>;
  saveAppSettings: (settings: AppSettingsWithDateFormat) => Promise<AppSettingsWithDateFormat>;
}

interface PersistSettingsFormResult {
  userProfile: UserProfile;
  userProfileSaved: boolean;
  profile: ArtistProfile;
  settings: AppSettingsWithDateFormat;
}

interface SettingsDrawerModule {
  SettingsDrawer: React.FC<{
    onClose: () => void;
    onSettingsSaved: (settings: AppSettingsWithDateFormat) => void;
    onUserProfileSaved?: (profile: UserProfile) => void;
    vaultState: VaultState;
    onAddVault: () => void;
    onSwitchVault: (vaultId: string) => void;
    onUpdateVault: (
      vaultId: string,
      patch: { label?: string; artistName?: string | null },
    ) => Promise<void>;
    onRemoveVault: (vaultId: string) => Promise<void>;
    initialData?: SettingsDrawerInitialData;
    identityLocked?: boolean;
  }>;
  persistSettingsForm: (input: PersistSettingsFormInput) => Promise<PersistSettingsFormResult>;
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function collectTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsxFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.tsx')) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function getAttr(tagHtml: string, attrName: string): string | null {
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // `(?<![\w-])` so `value` never matches inside `data-iso-value`.
  const match = tagHtml.match(new RegExp(`(?<![\\w-])${escaped}="([^"]*)"`, 'i'));
  return match ? match[1] : null;
}

function extractOpeningTags(html: string, tagName: string): string[] {
  return html.match(new RegExp(`<${tagName}\\b[^>]*>`, 'gi')) ?? [];
}

function findTagByTestId(html: string, tagName: string, testId: string): string | null {
  for (const tag of extractOpeningTags(html, tagName)) {
    if (getAttr(tag, 'data-testid') === testId) {
      return tag;
    }
  }
  return null;
}

function makeViewStack(overrides: Partial<ImageStack> = {}): ImageStack {
  const shotKey = overrides.shotKey ?? '/vault/2026/26_winter-show/26_winter-show_install_01';
  const file: FileRecord = {
    fileId: 'file-view-1',
    rawFsPath: `${shotKey}_web.jpg`,
    canonicalNfcPath: `${shotKey}_web.jpg`,
    relativeNfcPath: '2026/26_winter-show/26_winter-show_install_01_web.jpg',
    parentDirNfc: '/vault/2026/26_winter-show',
    logicalParentDirNfc: '/vault/2026/26_winter-show',
    fileNameNfc: '26_winter-show_install_01_web.jpg',
    extension: '.jpg',
    shotKey,
    assetRole: 'exhibition_view',
    imageRole: 'web',
    stDev: 1,
    stIno: 2,
    stSize: 2048,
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
  const metadata: DualLayerMetadata = {
    assetType: 'view',
    shotVariant: 'install',
    artworks: [],
    eventTitle: 'Winter Show',
    eventYear: '2026',
    openingDate: '2026-12-04',
    closingDate: '2026-12-20',
    eventKind: 'gallery',
    venue: 'Gallery',
    city: 'Warsaw',
    country: 'Poland',
    curator: null,
    photographer: null,
    credit: null,
    copyright: null,
    destinations: [],
    autoGeneratedJpeg: false,
    captionExtra: null,
    documentId: null,
    instanceId: null,
  };
  return {
    shotKey,
    baseName: '26_winter-show_install_01',
    displayTitle: 'Winter Show',
    logicalParentDirNfc: '/vault/2026/26_winter-show',
    relativeFolderNfc: '2026/26_winter-show',
    year: '2026',
    assetRole: 'exhibition_view',
    files: [file],
    previewFile: file,
    hasJpeg: true,
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: 2048,
    latestMtimeMs: 1_700_000_000_000,
    parsed: {
      year: '2026',
      title: 'Winter Show',
      dimensionsRaw: null,
      shotVariant: 'install',
      venue: 'Gallery',
    },
    metadata,
    ...overrides,
  };
}

function makeVaultState(): VaultState {
  return {
    vaults: [
      {
        id: 'vault-1',
        path: '/vaults/artist-archive',
        label: 'Primary Vault',
        artistName: 'Anna Test',
      },
    ],
    activeVaultId: 'vault-1',
  };
}

function makeSettingsInitialData(
  overrides: {
    userProfile?: Partial<UserProfile>;
    profile?: Partial<ArtistProfile>;
    settings?: Partial<AppSettingsWithDateFormat>;
  } = {},
): SettingsDrawerInitialData {
  return {
    userProfile: {
      displayName: 'Anna Test',
      role: 'artist',
      ...overrides.userProfile,
    },
    profile: {
      artistName: 'Anna Test',
      defaultMedium: 'oil on canvas',
      defaultMedia: ['oil on canvas'],
      defaultTypes: ['painting'],
      defaultCreditTemplate: '© {artist}, courtesy of {venue}',
      defaultCopyright: '',
      defaultCity: 'Warsaw',
      defaultCountry: 'Poland',
      ...overrides.profile,
    },
    settings: {
      artworkFilenameTemplate: '',
      exhibitionFilenameTemplate: '',
      folderStructurePreset: 'default_yy',
      showStackIndicators: true,
      jpegLongEdge: 2400,
      enableTpdfDither: true,
      gridColumns: 4,
      exportPacks: [
        {
          slug: 'web',
          label: 'Web Pack',
          destinations: ['website'],
          includeTexts: true,
          format: 'folder',
        },
      ],
      requiredFields: ['title', 'year'],
      ...overrides.settings,
    },
    prefsPath: '/home/test/.config/teka/preferences.json',
  };
}

describe('S3-S5: DateField & formatted date surfaces', () => {
  let server: ViteDevServer | undefined;
  let dateFormatMod: DateFormatModule | undefined;
  let dateFieldMod: DateFieldModule | undefined;
  let stepContextMod: StepContextModule | undefined;
  let detailsPanelMod: DetailsPanelModule | undefined;
  let settingsDrawerMod: SettingsDrawerModule | undefined;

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
    dateFormatMod = (await server.ssrLoadModule(
      '/src/shared/date-format.ts',
    )) as unknown as DateFormatModule;
    dateFieldMod = (await server.ssrLoadModule(
      '/src/renderer/components/DateField.tsx',
    )) as unknown as DateFieldModule;
    stepContextMod = (await server.ssrLoadModule(
      '/src/renderer/components/import/StepContext.tsx',
    )) as unknown as StepContextModule;
    detailsPanelMod = (await server.ssrLoadModule(
      '/src/renderer/components/DetailsPanel.tsx',
    )) as unknown as DetailsPanelModule;
    settingsDrawerMod = (await server.ssrLoadModule(
      '/src/renderer/components/SettingsDrawer.tsx',
    )) as unknown as SettingsDrawerModule;
  }, 30_000);

  afterEach(() => {
    dateFormatMod?.resetActiveDateFormatForTests();
    dateFieldMod?.resetDateFormatHydrationForTests();
    if (hadOwnWindow) {
      globalWithWindow.window = originalWindow;
    } else {
      delete globalWithWindow.window;
    }
  });

  afterAll(async () => {
    await server?.close();
  });

  it('1. Static guard: zero type="date" inputs remain in src/renderer/**/*.tsx', () => {
    const rendererDir = path.join(REPO_ROOT, 'src', 'renderer');
    const tsxFiles = collectTsxFiles(rendererDir);
    expect(tsxFiles.length).toBeGreaterThan(0);

    const offenders: string[] = [];
    const nativeDateInputRe = /\btype\s*=\s*["']date["']/;
    for (const filePath of tsxFiles) {
      const contents = fs.readFileSync(filePath, 'utf8');
      if (nativeDateInputRe.test(contents)) {
        offenders.push(path.relative(REPO_ROOT, filePath));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('2. <DateField /> SSR renders text input with formatted display value, ISO metadata, and calendar toggle button', () => {
    globalWithWindow.window = {};
    const html = renderToStaticMarkup(
      React.createElement(dateFieldMod!.DateField, {
        value: '2026-12-04',
        onChange: () => {},
        dateFormat: 'DD-MM-YYYY',
        'data-testid': 'test-date',
      }),
    );

    const inputTag = findTagByTestId(html, 'input', 'test-date');
    expect(inputTag).not.toBeNull();
    expect(getAttr(inputTag!, 'type')).toBe('text');
    expect(getAttr(inputTag!, 'value')).toBe('04-12-2026');
    expect(getAttr(inputTag!, 'placeholder')).toBe('DD-MM-YYYY');
    expect(getAttr(inputTag!, 'data-iso-value')).toBe('2026-12-04');
    expect(getAttr(inputTag!, 'data-date-format')).toBe('DD-MM-YYYY');

    const toggleBtn = findTagByTestId(html, 'button', 'test-date-calendar-btn');
    expect(toggleBtn).not.toBeNull();
    expect(html).not.toMatch(/\btype=["']date["']/i);
  });

  it('3. commitDateFieldText parses valid dates, rejects invalid calendar dates, and allows clearing', () => {
    const { commitDateFieldText } = dateFieldMod!;

    expect(commitDateFieldText('04-12-2026', '2026-01-01', 'DD-MM-YYYY')).toEqual({
      nextIso: '2026-12-04',
      nextText: '04-12-2026',
      error: null,
    });

    const invalid = commitDateFieldText('31-02-2026', '2026-01-01', 'DD-MM-YYYY');
    expect(invalid.nextIso).toBe('2026-01-01');
    expect(typeof invalid.error).toBe('string');
    expect(invalid.error!.length).toBeGreaterThan(0);

    expect(commitDateFieldText('', '2026-01-01', 'DD-MM-YYYY')).toEqual({
      nextIso: '',
      nextText: '',
      error: null,
    });
  });

  it('4. StepContext SSR formats opening/closing dates via prop and active format while keeping year chip in YYYY', () => {
    const initialContext: ImportContext = {
      captureType: 'exhibition',
      photographer: '',
      eventName: 'Winter Show',
      credit: '',
      year: '2026',
      venue: 'Gallery',
      city: 'Warsaw',
      country: 'Poland',
      curator: '',
      untitledWord: 'untitled',
      withArtists: [],
      eventKind: 'gallery',
      openingDate: '2026-12-04',
      closingDate: '2026-12-20',
    };

    const defaults = {
      artistName: 'Katarzyna Kobro',
      displayName: 'TEKA',
      city: 'Warsaw',
      country: 'Poland',
      creditTemplate: '{artist}',
      untitledWord: 'untitled',
      defaultMedium: '',
      defaultCopyright: '',
    };

    const assertStepContextHtml = (html: string) => {
      expect(html).not.toMatch(/\btype=["']date["']/i);

      const openingInput = findTagByTestId(html, 'input', 'import-opening-date');
      expect(openingInput).not.toBeNull();
      expect(getAttr(openingInput!, 'type')).toBe('text');
      expect(getAttr(openingInput!, 'value')).toBe('04-12-2026');
      expect(getAttr(openingInput!, 'data-iso-value')).toBe('2026-12-04');

      const closingInput = findTagByTestId(html, 'input', 'import-closing-date');
      expect(closingInput).not.toBeNull();
      expect(getAttr(closingInput!, 'type')).toBe('text');
      expect(getAttr(closingInput!, 'value')).toBe('20-12-2026');
      expect(getAttr(closingInput!, 'data-iso-value')).toBe('2026-12-20');

      const yearChipMatch = html.match(
        /<span\b[^>]*data-testid="import-year-chip"[^>]*>([\s\S]*?)<\/span>/i,
      );
      expect(yearChipMatch).not.toBeNull();
      expect(yearChipMatch![1].trim()).toBe('2026');
    };

    const htmlWithProp = renderToStaticMarkup(
      React.createElement(stepContextMod!.StepContext, {
        branch: 'event',
        initialName: '',
        initialContext,
        defaults,
        onNext: () => undefined,
        busy: false,
        error: null,
        dateFormat: 'DD-MM-YYYY',
      }),
    );
    assertStepContextHtml(htmlWithProp);

    dateFormatMod!.setActiveDateFormat('DD-MM-YYYY');
    const htmlWithActiveFormat = renderToStaticMarkup(
      React.createElement(stepContextMod!.StepContext, {
        branch: 'event',
        initialName: '',
        initialContext,
        defaults,
        onNext: () => undefined,
        busy: false,
        error: null,
      }),
    );
    assertStepContextHtml(htmlWithActiveFormat);
  });

  it('5. DetailsPanel SSR formats view opening/closing dates via prop and active format', () => {
    globalWithWindow.window = {};
    const viewStack = makeViewStack();

    const assertDetailsHtml = (html: string) => {
      expect(html).not.toMatch(/\btype=["']date["']/i);

      const openingInput = findTagByTestId(html, 'input', 'details-opening-date');
      expect(openingInput).not.toBeNull();
      expect(getAttr(openingInput!, 'type')).toBe('text');
      expect(getAttr(openingInput!, 'value')).toBe('04-12-2026');
      expect(getAttr(openingInput!, 'data-iso-value')).toBe('2026-12-04');

      const closingInput = findTagByTestId(html, 'input', 'details-closing-date');
      expect(closingInput).not.toBeNull();
      expect(getAttr(closingInput!, 'type')).toBe('text');
      expect(getAttr(closingInput!, 'value')).toBe('20-12-2026');
      expect(getAttr(closingInput!, 'data-iso-value')).toBe('2026-12-20');
    };

    const htmlWithProp = renderToStaticMarkup(
      React.createElement(detailsPanelMod!.DetailsPanel, {
        summary: null,
        selectedStacks: [viewStack],
        allArtworks: [],
        onSaveStackMetadata: async () => {},
        onBatchSaveMetadata: async () => {},
        dateFormat: 'DD-MM-YYYY',
      }),
    );
    assertDetailsHtml(htmlWithProp);

    dateFormatMod!.setActiveDateFormat('DD-MM-YYYY');
    const htmlWithActiveFormat = renderToStaticMarkup(
      React.createElement(detailsPanelMod!.DetailsPanel, {
        summary: null,
        selectedStacks: [viewStack],
        allArtworks: [],
        onSaveStackMetadata: async () => {},
        onBatchSaveMetadata: async () => {},
      }),
    );
    assertDetailsHtml(htmlWithActiveFormat);
  });

  it('6. SettingsDrawer SSR renders date format select with all 5 options and persists settings.dateFormat', async () => {
    globalWithWindow.window = {};
    const initialData = makeSettingsInitialData({
      settings: { dateFormat: 'DD.MM.YYYY' },
    });

    const html = renderToStaticMarkup(
      React.createElement(settingsDrawerMod!.SettingsDrawer, {
        onClose: () => {},
        onSettingsSaved: () => {},
        onUserProfileSaved: () => {},
        vaultState: makeVaultState(),
        onAddVault: () => {},
        onSwitchVault: () => {},
        onUpdateVault: async () => {},
        onRemoveVault: async () => {},
        initialData,
      }),
    );

    const selectMatch = html.match(
      /<select\b[^>]*data-testid="settings-date-format"[^>]*>([\s\S]*?)<\/select>/i,
    );
    expect(selectMatch).not.toBeNull();

    const selectOpenTag = selectMatch![0].match(/<select\b[^>]*>/i)?.[0] ?? '';
    const title = getAttr(selectOpenTag, 'title');
    expect(title).not.toBeNull();
    expect(title!.trim().length).toBeGreaterThan(0);

    const optionTags = extractOpeningTags(selectMatch![1], 'option');
    const optionValues = optionTags.map((tag) => getAttr(tag, 'value'));
    expect(optionValues).toEqual([
      'system',
      'DD-MM-YYYY',
      'DD.MM.YYYY',
      'DD/MM/YYYY',
      'MM/DD/YYYY',
      'YYYY-MM-DD',
    ]);

    const selectedOption = optionTags.find((tag) => /\bselected(?:=""|\b)/i.test(tag));
    expect(selectedOption).toBeDefined();
    expect(getAttr(selectedOption!, 'value')).toBe('DD.MM.YYYY');

    const savedSettingsCalls: AppSettingsWithDateFormat[] = [];
    const persistResult = await settingsDrawerMod!.persistSettingsForm({
      userProfile: initialData.userProfile,
      identityLocked: true,
      vaultState: makeVaultState(),
      vaultDrafts: {},
      profile: initialData.profile,
      defaultTypeText: 'Painting',
      settings: {
        ...initialData.settings,
        dateFormat: 'DD-MM-YYYY',
      },
      saveUserProfile: async (u) => u,
      onUpdateVault: async () => {},
      saveArtistProfile: async (p) => p,
      saveAppSettings: async (s) => {
        savedSettingsCalls.push(s);
        return s;
      },
    });

    expect(savedSettingsCalls).toHaveLength(1);
    expect(savedSettingsCalls[0].dateFormat).toBe('DD-MM-YYYY');
    expect(persistResult.settings.dateFormat).toBe('DD-MM-YYYY');
  });

  it('7. Filename generation stays invariant when active dateFormat is DD-MM-YYYY', () => {
    dateFormatMod!.setActiveDateFormat('DD-MM-YYYY');

    const untitledFilename = buildArtworkFilename({
      year: '2026',
      title: '',
      untitled: { word: 'untitled', dateIso: '2026-12-04', seq: 1 },
      tier: 'web',
      extension: '.jpg',
    });
    expect(untitledFilename).toBe('untitled-(2026-12-04)-01_web.jpg');
    expect(untitledFilename).not.toContain('04-12-2026');

    const exhibitionFilename = buildExhibitionFilename({
      year: '2026',
      showTitle: 'Winter Show',
      viewKind: 'install',
      sequence: 1,
      tier: 'web',
      extension: '.jpg',
    });
    expect(exhibitionFilename).toBe('26_winter-show_install_01_web.jpg');
  });

  it('8. DateField updates placeholder and accepted input in-place when systemLocale arrives after first render', async () => {
    function createDeferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    }

    type DomListener = (event: FakeDomEvent) => void;

    class FakeDomEvent {
      readonly type: string;
      readonly bubbles: boolean;
      readonly cancelable: boolean;
      readonly key: string;
      target: unknown = null;
      currentTarget: unknown = null;
      defaultPrevented = false;
      _stopped = false;
      _immediateStopped = false;

      constructor(type: string, init: { bubbles?: boolean; cancelable?: boolean; key?: string } = {}) {
        this.type = type;
        this.bubbles = Boolean(init.bubbles);
        this.cancelable = Boolean(init.cancelable);
        this.key = init.key ?? '';
      }

      preventDefault(): void {
        if (this.cancelable) this.defaultPrevented = true;
      }

      stopPropagation(): void {
        this._stopped = true;
      }

      stopImmediatePropagation(): void {
        this._stopped = true;
        this._immediateStopped = true;
      }
    }

    class FakeDomTarget {
      private readonly _listeners = new Map<string, Set<DomListener>>();

      addEventListener(
        type: string,
        listener: DomListener,
        options?: boolean | { capture?: boolean },
      ): void {
        const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
        const key = `${type}:${capture ? '1' : '0'}`;
        let set = this._listeners.get(key);
        if (!set) {
          set = new Set();
          this._listeners.set(key, set);
        }
        set.add(listener);
      }

      removeEventListener(
        type: string,
        listener: DomListener,
        options?: boolean | { capture?: boolean },
      ): void {
        const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
        this._listeners.get(`${type}:${capture ? '1' : '0'}`)?.delete(listener);
      }

      _listenersFor(type: string, capture: boolean): DomListener[] {
        return [...(this._listeners.get(`${type}:${capture ? '1' : '0'}`) ?? [])];
      }

      dispatchEvent(event: FakeDomEvent): boolean {
        event.target ??= this;
        const pathList: FakeDomTarget[] = [];
        const g = globalThis as unknown as { document?: FakeDomDocument; window?: FakeDomWindow };
        const pushAncestors = (start: FakeDomTarget): void => {
          let cur: FakeDomTarget | null = start;
          while (cur) {
            pathList.unshift(cur);
            if (cur instanceof FakeDomNode) {
              cur = cur.parentNode ?? (cur === g.document ? (g.window ?? null) : null);
            } else {
              cur = null;
            }
          }
        };
        pushAncestors(this);
        for (const node of pathList) {
          if (event._stopped) break;
          event.currentTarget = node;
          for (const fn of node._listenersFor(event.type, true)) {
            fn.call(node, event);
            if (event._immediateStopped) break;
          }
        }
        for (const node of [...pathList].reverse()) {
          if (event._stopped) break;
          event.currentTarget = node;
          for (const fn of node._listenersFor(event.type, false)) {
            fn.call(node, event);
            if (event._immediateStopped) break;
          }
          if (!event.bubbles) break;
        }
        return !event.defaultPrevented;
      }
    }

    class FakeDomNode extends FakeDomTarget {
      readonly nodeType: number;
      readonly nodeName: string;
      ownerDocument: FakeDomDocument | null;
      parentNode: FakeDomNode | null = null;
      childNodes: FakeDomNode[] = [];
      nodeValue: string | null = null;

      constructor(nodeType: number, nodeName: string, ownerDocument: FakeDomDocument | null) {
        super();
        this.nodeType = nodeType;
        this.nodeName = nodeName;
        this.ownerDocument = ownerDocument;
      }

      get firstChild(): FakeDomNode | null {
        return this.childNodes[0] ?? null;
      }

      get nextSibling(): FakeDomNode | null {
        if (!this.parentNode) return null;
        const i = this.parentNode.childNodes.indexOf(this);
        return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
      }

      appendChild(child: FakeDomNode): FakeDomNode {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.childNodes.push(child);
        return child;
      }

      insertBefore(child: FakeDomNode, before: FakeDomNode | null): FakeDomNode {
        if (!before) return this.appendChild(child);
        if (child.parentNode) child.parentNode.removeChild(child);
        const idx = this.childNodes.indexOf(before);
        child.parentNode = this;
        if (idx < 0) this.childNodes.push(child);
        else this.childNodes.splice(idx, 0, child);
        return child;
      }

      removeChild(child: FakeDomNode): FakeDomNode {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) {
          this.childNodes.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      }

      contains(node: FakeDomNode | null): boolean {
        let cur = node;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentNode;
        }
        return false;
      }

      get textContent(): string {
        if (this.nodeType === 3) return this.nodeValue ?? '';
        return this.childNodes.map((c) => c.textContent).join('');
      }

      set textContent(v: string) {
        if (this.nodeType === 3) {
          this.nodeValue = String(v);
          return;
        }
        for (const c of this.childNodes) c.parentNode = null;
        this.childNodes = [];
        if (v !== '' && this.ownerDocument) {
          this.appendChild(this.ownerDocument.createTextNode(String(v)));
        }
      }
    }

    class FakeDomElement extends FakeDomNode {
      readonly tagName: string;
      readonly namespaceURI = 'http://www.w3.org/1999/xhtml';
      private readonly _attrs = new Map<string, string>();
      private _value = '';
      readonly style: Record<string, string> & {
        setProperty: (k: string, v: string) => void;
        removeProperty: (k: string) => void;
      };
      defaultValue = '';
      checked = false;
      defaultChecked = false;
      disabled = false;
      readOnly = false;
      selected = false;
      multiple = false;
      type = '';
      tabIndex = 0;

      constructor(tag: string, ownerDocument: FakeDomDocument) {
        super(1, tag.toUpperCase(), ownerDocument);
        this.tagName = tag.toUpperCase();
        const styleObj: Record<string, string> & {
          setProperty: (k: string, v: string) => void;
          removeProperty: (k: string) => void;
        } = Object.assign(Object.create(null) as Record<string, string>, {
          setProperty: (k: string, v: string) => {
            styleObj[k] = v;
          },
          removeProperty: (k: string) => {
            delete styleObj[k];
          },
        });
        this.style = styleObj;
      }

      get value(): string {
        return this._value;
      }

      set value(v: string) {
        this._value = String(v);
      }

      setAttribute(name: string, value: string): void {
        const str = String(value);
        const key = name.toLowerCase();
        this._attrs.set(key, str);
        if (key === 'value') this._value = str;
        if (key === 'type') this.type = str;
      }

      getAttribute(name: string): string | null {
        return this._attrs.get(name.toLowerCase()) ?? null;
      }

      removeAttribute(name: string): void {
        this._attrs.delete(name.toLowerCase());
      }

      get className(): string {
        return this.getAttribute('class') ?? '';
      }

      set className(v: string) {
        this.setAttribute('class', v);
      }

      attachEvent(): void {}

      detachEvent(): void {}

      querySelectorAll(selector: string): FakeDomElement[] {
        const out: FakeDomElement[] = [];
        const attrMatch = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/);
        const visit = (node: FakeDomNode): void => {
          for (const child of node.childNodes) {
            if (child instanceof FakeDomElement) {
              const matches = attrMatch
                ? child.getAttribute(attrMatch[1]) === attrMatch[2]
                : child.tagName.toLowerCase() === selector.toLowerCase();
              if (matches) out.push(child);
              visit(child);
            }
          }
        };
        visit(this);
        return out;
      }

      querySelector(selector: string): FakeDomElement | null {
        return this.querySelectorAll(selector)[0] ?? null;
      }
    }

    class FakeDomIFrameElement extends FakeDomElement {}

    class FakeDomDocument extends FakeDomNode {
      readonly documentElement: FakeDomElement;
      readonly body: FakeDomElement;
      activeElement: FakeDomElement;
      defaultView: FakeDomWindow | null = null;
      oninput: unknown = null;

      constructor() {
        super(9, '#document', null);
        this.ownerDocument = this;
        this.documentElement = new FakeDomElement('html', this);
        this.body = new FakeDomElement('body', this);
        this.documentElement.appendChild(this.body);
        this.activeElement = this.body;
      }

      createElement(tag: string): FakeDomElement {
        return new FakeDomElement(tag, this);
      }

      createElementNS(_ns: string, tag: string): FakeDomElement {
        return new FakeDomElement(tag, this);
      }

      createTextNode(text: string): FakeDomNode {
        const node = new FakeDomNode(3, '#text', this);
        node.nodeValue = String(text);
        return node;
      }

      createComment(text: string): FakeDomNode {
        const node = new FakeDomNode(8, '#comment', this);
        node.nodeValue = String(text);
        return node;
      }

      createDocumentFragment(): FakeDomNode {
        return new FakeDomNode(11, '#document-fragment', this);
      }
    }

    class FakeDomWindow extends FakeDomTarget {
      readonly document: FakeDomDocument;
      readonly window: FakeDomWindow;
      readonly Node = FakeDomNode;
      readonly Element = FakeDomElement;
      readonly HTMLElement = FakeDomElement;
      readonly HTMLInputElement = FakeDomElement;
      readonly HTMLIFrameElement = FakeDomIFrameElement;
      readonly Event = FakeDomEvent;
      readonly KeyboardEvent = FakeDomEvent;
      readonly MouseEvent = FakeDomEvent;
      teka?: Record<string, unknown>;

      constructor(document: FakeDomDocument) {
        super();
        this.document = document;
        this.window = this;
        document.defaultView = this;
      }
    }

    const dSettings = createDeferred<AppSettingsWithDateFormat>();
    const doc = new FakeDomDocument();
    const win = new FakeDomWindow(doc);
    win.teka = {
      getAppSettings: () => dSettings.promise,
    };
    const container = doc.createElement('div');
    doc.body.appendChild(container);

    const g = globalThis as unknown as Record<string, unknown>;
    const keys = [
      'window',
      'document',
      'Node',
      'Element',
      'HTMLElement',
      'HTMLInputElement',
      'HTMLIFrameElement',
      'Event',
      'IS_REACT_ACT_ENVIRONMENT',
    ] as const;
    const saved = new Map<string, { had: boolean; value: unknown }>();
    for (const key of keys) {
      saved.set(key, {
        had: Object.prototype.hasOwnProperty.call(g, key),
        value: g[key],
      });
    }

    g.window = win;
    g.document = doc;
    g.Node = FakeDomNode;
    g.Element = FakeDomElement;
    g.HTMLElement = FakeDomElement;
    g.HTMLInputElement = FakeDomElement;
    g.HTMLIFrameElement = FakeDomIFrameElement;
    g.Event = FakeDomEvent;
    g.IS_REACT_ACT_ENVIRONMENT = true;

    const nativeValueSetter = Object.getOwnPropertyDescriptor(FakeDomElement.prototype, 'value')?.set;
    const typeInto = (el: FakeDomElement, text: string) => {
      el.dispatchEvent(new FakeDomEvent('focusin', { bubbles: true }));
      nativeValueSetter?.call(el, text);
      el.dispatchEvent(new FakeDomEvent('input', { bubbles: true }));
      el.dispatchEvent(new FakeDomEvent('keyup', { bubbles: true }));
    };

    const emitted: string[] = [];
    const Harness: React.FC = () => {
      const [iso, setIso] = React.useState('');
      return React.createElement(dateFieldMod!.DateField, {
        value: iso,
        onChange: (next) => {
          emitted.push(next);
          setIso(next);
        },
        'data-testid': 'late-locale-date',
      });
    };

    dateFormatMod!.setActiveSystemLocale('en-US');
    const root = createRoot(container as unknown as Element);

    try {
      await act(async () => {
        root.render(React.createElement(Harness));
      });

      const inputBefore = container.querySelector('[data-testid="late-locale-date"]');
      expect(inputBefore).not.toBeNull();
      expect(inputBefore!.getAttribute('placeholder')).toBe('MM/DD/YYYY');
      expect(inputBefore!.getAttribute('data-date-format')).toBe('MM/DD/YYYY');

      await act(async () => {
        typeInto(inputBefore!, '23.11.2024');
      });
      await act(async () => {
        inputBefore!.dispatchEvent(
          new FakeDomEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
        );
      });

      expect(emitted).toEqual([]);
      const errBefore = container.querySelector('[data-testid="late-locale-date-error"]');
      expect(errBefore?.textContent).toBe('Enter a real date as MM/DD/YYYY.');

      const baseSettings = makeSettingsInitialData().settings;
      await act(async () => {
        dSettings.resolve({
          ...baseSettings,
          dateFormat: 'system',
          systemLocale: 'de-CH',
        });
        await dSettings.promise;
      });

      const inputAfter = container.querySelector('[data-testid="late-locale-date"]');
      expect(inputAfter).toBe(inputBefore);
      expect(inputAfter!.getAttribute('placeholder')).toBe('DD.MM.YYYY');
      expect(inputAfter!.getAttribute('data-date-format')).toBe('DD.MM.YYYY');
      expect(container.querySelector('[data-testid="late-locale-date-error"]')).toBeNull();

      await act(async () => {
        typeInto(inputAfter!, '23.11.2024');
      });
      await act(async () => {
        inputAfter!.dispatchEvent(
          new FakeDomEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
        );
      });

      expect(emitted).toEqual(['2024-11-23']);
      expect(inputAfter!.getAttribute('data-iso-value')).toBe('2024-11-23');
      expect(inputAfter!.value).toBe('23.11.2024');
      expect(container.querySelector('[data-testid="late-locale-date-error"]')).toBeNull();
    } finally {
      container.querySelector('[data-testid="late-locale-date"]')?.dispatchEvent(
        new FakeDomEvent('focusout', { bubbles: true }),
      );
      await act(async () => {
        root.unmount();
      });
      for (const key of keys) {
        const prev = saved.get(key);
        if (prev?.had) {
          g[key] = prev.value;
        } else {
          delete g[key];
        }
      }
    }
  });
});
