import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { NavigationHistory } from '../../src/core/history/navigation';
import type { NavigationLocation, NavigationViewMode } from '../../src/shared/history';
import type {
  AppStage,
  ArchiveSummary,
  ArtworkDetail,
  ArtworkObjectEntry,
  ArtworkSummary,
  DualLayerMetadata,
  EventDetail,
  EventSummary,
  FileRecord,
  ImageStack,
  UserProfile,
  VaultState,
} from '../../src/shared/types';
import type { VaultIdentityStatus } from '../../src/shared/profile';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface ShotSelectionState {
  focusedShotKey: string | null;
  selectedShotKeys: string[];
}

interface AppInitialState {
  summary?: ArchiveSummary | null;
  vaultState?: VaultState;
  userProfile?: UserProfile;
  vaultIdentityStatus?: VaultIdentityStatus | null;
  stage?: AppStage;
  viewMode?: NavigationViewMode;
  stacks?: ImageStack[];
  artworkInvNo?: string | null;
  artworkDetail?: ArtworkDetail | null;
  focusedShotKey?: string | null;
  selectedShotKeys?: string[];
  showSettings?: boolean;
}

interface AppModule {
  App: React.FC<{ initialState?: AppInitialState }>;
  normalizeNavigationLocation: (location: NavigationLocation) => NavigationLocation;
  getFocusedShotKeyFromLocation: (location: NavigationLocation) => string | null;
  applyFocusShot: (prev: NavigationLocation, shotKey: string | null) => NavigationLocation;
  toggleShotSelectionKey: (selectedShotKeys: readonly string[], shotKey: string) => string[];
  applyShotClick: (
    state: ShotSelectionState,
    shotKey: string,
  ) => { state: ShotSelectionState; mode: 'focus' | 'toggle-selection' };
  applyShotCheckboxToggle: (state: ShotSelectionState, shotKey: string) => ShotSelectionState;
  applyClearShotSelection: (state: ShotSelectionState) => ShotSelectionState;
  resolveInspectorShotKeys: (
    focusedShotKey: string | null,
    selectedShotKeys: readonly string[],
  ) => string[];
  clearFocusOnRecordChange: (
    prev: NavigationLocation,
    next: NavigationLocation,
  ) => NavigationLocation;
  resolvePanelShotKey: (input: {
    stage: AppStage;
    viewMode: NavigationViewMode;
    artworkInvNo: string | null;
    artworkDetail: ArtworkDetail | null;
    focusedShotKey: string | null;
  }) => string | null;
  resolveRightPanel: (input: {
    stage: AppStage;
    viewMode: NavigationViewMode;
    artworkInvNo?: string | null;
    eventId: string | null;
    checkedCount: number;
    focusedShotKey: string | null;
    visibleShotKeys: readonly string[];
  }) => 'photo' | 'event' | 'none';
  describeDraftsBlockingEvent: (
    detail: unknown,
    eventId: string,
    unsavedKeys: readonly string[],
  ) => string | null;
}

interface ImageStackModule {
  ImageStack: React.FC<{
    stack: ImageStack;
    focused?: boolean;
    selected: boolean;
    selectionMode?: boolean;
    compact?: boolean;
    showStackIndicators?: boolean;
    onSelect: (e: React.MouseEvent) => void;
    onToggleSelect?: () => void;
    onOpenLoupe: () => void;
  }>;
}

interface EventsViewModule {
  EventsView: React.FC<{
    events: EventSummary[];
    detail: EventDetail | null;
    focusedShotKey?: string | null;
    selectedShotKeys: string[];
    onSelectEvent: (eventId: string | null) => void;
    onOpenArtwork: (invNo: string) => void;
    onSelectStack: (shotKey: string) => void;
    onToggleSelectStack?: (shotKey: string) => void;
    onOpenLoupe: (shotKey: string) => void;
    showStackIndicators?: boolean;
    headingTitle: string;
    headingSubtitle: string;
  }>;
}

function makeFileRecord(
  fileId: string,
  shotKey: string,
  overrides: Partial<FileRecord> = {},
): FileRecord {
  const fileName = overrides.fileNameNfc ?? `${shotKey}_web.jpg`;
  return {
    fileId,
    rawFsPath: `/vault/2026/blue-field/${fileName}`,
    canonicalNfcPath: `/vault/2026/blue-field/${fileName}`,
    relativeNfcPath: `2026/blue-field/${fileName}`,
    parentDirNfc: '/vault/2026/blue-field',
    logicalParentDirNfc: '/vault/2026/blue-field',
    fileNameNfc: fileName,
    extension: '.jpg',
    shotKey,
    assetRole: 'work_stack',
    imageRole: 'web',
    stDev: 1,
    stIno: 1,
    stSize: 2048,
    stMtimeMs: 1_700_000_000_000,
    isDataless: false,
    imageDataHash: `hash-${fileId}`,
    pdq: null,
    headTailHash: null,
    xmpDocId: null,
    xmpInstanceId: null,
    metadataJson: null,
    indexedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeArtworkEntry(invNo: string, title: string): ArtworkObjectEntry {
  return {
    invNo,
    title,
    creator: 'Katarzyna Kobro',
    year: '2026',
    medium: 'Oil on linen',
    heightCm: 100,
    widthCm: 80,
    depthCm: null,
    dimensionsRaw: '100 x 80 cm',
    copyright: '© Katarzyna Kobro',
  };
}

function makeMetadata(title: string, invNo = 'inv-blue-field'): DualLayerMetadata {
  return {
    assetType: 'artwork',
    shotVariant: 'wall',
    artworks: [makeArtworkEntry(invNo, title)],
    eventTitle: null,
    eventYear: null,
    venue: null,
    city: null,
    country: null,
    curator: null,
    photographer: null,
    credit: null,
    copyright: '© Katarzyna Kobro',
    destinations: [],
    autoGeneratedJpeg: false,
    captionExtra: null,
    documentId: null,
    instanceId: null,
  };
}

function makeStack(
  shotKey: string,
  title: string,
  overrides: Partial<ImageStack> = {},
): ImageStack {
  const previewFile =
    overrides.previewFile !== undefined
      ? overrides.previewFile
      : makeFileRecord(`file-${shotKey}`, shotKey);
  return {
    shotKey,
    baseName: shotKey,
    displayTitle: title,
    logicalParentDirNfc: '/vault/2026/blue-field',
    relativeFolderNfc: '2026/blue-field',
    year: '2026',
    assetRole: 'work_stack',
    files: previewFile ? [previewFile] : [],
    previewFile,
    hasJpeg: Boolean(previewFile),
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: Boolean(previewFile?.isDataless),
    totalSizeBytes: 2048,
    latestMtimeMs: 1_700_000_000_000,
    parsed: {
      year: '2026',
      title,
      dimensionsRaw: '100 x 80 cm',
      shotVariant: 'wall',
      venue: null,
    },
    metadata: makeMetadata(title),
    ...overrides,
  };
}

function makeSummary(): ArchiveSummary {
  return {
    archiveRootNfc: '/vault',
    archiveHash: 'hash-vault-1',
    totalFiles: 2,
    totalStacks: 2,
    unclassifiedCount: 0,
    cloudOnlyCount: 0,
    missingJpegCount: 0,
    years: ['2026'],
    mediums: ['Oil on linen'],
    eventKinds: [],
    indexedAt: 1_700_000_000_000,
  };
}

function makeArtworkSummary(artworkInvNo: string, title: string, thumbnailFile: FileRecord | null): ArtworkSummary {
  return {
    artworkInvNo,
    title,
    creator: 'Katarzyna Kobro',
    year: '2026',
    dimensionsRaw: '100 x 80 cm',
    heightCm: 100,
    widthCm: 80,
    depthCm: null,
    medium: 'Oil on linen',
    copyright: '© Katarzyna Kobro',
    stackCount: 2,
    folderPathNfc: `/vault/2026/${artworkInvNo}`,
    thumbnailFile,
  };
}

function makeBaseLocation(overrides: Partial<NavigationLocation['selection']> = {}): NavigationLocation {
  return {
    stage: 'browse',
    viewMode: 'artworks',
    selection: {
      folderPathNfc: null,
      artworkInvNo: null,
      eventId: null,
      venueKey: null,
      personKey: null,
      shotKeys: [],
      loupeShotKey: null,
      ...overrides,
    },
    filters: {
      search: '',
      year: null,
      assetRole: 'all',
      missingJpegOnly: false,
      cloudOnly: false,
      artwork: {},
      event: {},
      venue: {},
      person: {},
    },
  };
}

function extractElementsByTestId(html: string, testId: string): string[] {
  const results: string[] = [];
  const marker = `data-testid="${testId}"`;
  let cursor = 0;

  while (true) {
    const attrIdx = html.indexOf(marker, cursor);
    if (attrIdx === -1) break;
    const tagStart = html.lastIndexOf('<', attrIdx);
    const tagNameMatch = /^<([a-zA-Z0-9-]+)/.exec(html.slice(tagStart));
    if (!tagNameMatch) {
      cursor = attrIdx + marker.length;
      continue;
    }
    const tagName = tagNameMatch[1];
    const openRe = new RegExp(`<${tagName}\\b`, 'g');
    const closeRe = new RegExp(`</${tagName}>`, 'g');
    let depth = 0;
    let pos = tagStart;

    while (pos < html.length) {
      openRe.lastIndex = pos;
      closeRe.lastIndex = pos;
      const nextOpen = openRe.exec(html);
      const nextClose = closeRe.exec(html);
      if (!nextClose) break;
      if (nextOpen && nextOpen.index < nextClose.index) {
        depth += 1;
        pos = nextOpen.index + nextOpen[0].length;
      } else {
        depth -= 1;
        pos = nextClose.index + nextClose.length;
        if (depth === 0) {
          results.push(html.slice(tagStart, pos));
          break;
        }
      }
    }
    cursor = pos;
  }

  return results;
}

describe('Shot focus vs checkbox selection mode (S3-S13 / #32)', () => {
  let server: ViteDevServer;
  let appMod: AppModule;
  let imageStackMod: ImageStackModule;
  let eventsViewMod: EventsViewModule;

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
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
    imageStackMod = (await server.ssrLoadModule(
      '/src/renderer/components/ImageStack.tsx',
    )) as unknown as ImageStackModule;
    eventsViewMod = (await server.ssrLoadModule(
      '/src/renderer/components/EventsView.tsx',
    )) as unknown as EventsViewModule;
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

  function renderApp(initialState: AppInitialState): string {
    globalWithWindow.window = { teka: {} };
    return renderToStaticMarkup(React.createElement(appMod.App, { initialState }));
  }

  it('pure state transitions keep plain clicks in focus mode until checkbox enters selection mode', () => {
    const {
      applyShotClick,
      applyShotCheckboxToggle,
      applyClearShotSelection,
      resolveInspectorShotKeys,
    } = appMod;

    // 1. Plain click when not in selection mode focuses shot-a without selecting it.
    const clickA = applyShotClick({ focusedShotKey: null, selectedShotKeys: [] }, 'shot-a');
    expect(clickA.mode).toBe('focus');
    expect(clickA.state).toEqual({ focusedShotKey: 'shot-a', selectedShotKeys: [] });
    expect(resolveInspectorShotKeys(clickA.state.focusedShotKey, clickA.state.selectedShotKeys)).toEqual([
      'shot-a',
    ]);

    // 2. Plain click on shot-b shifts focus to shot-b while selection stays empty.
    const clickB = applyShotClick(clickA.state, 'shot-b');
    expect(clickB.mode).toBe('focus');
    expect(clickB.state).toEqual({ focusedShotKey: 'shot-b', selectedShotKeys: [] });

    // 3. Clicking checkbox on shot-a enters selection mode while preserving focusedShotKey.
    const checkA = applyShotCheckboxToggle(clickB.state, 'shot-a');
    expect(checkA).toEqual({ focusedShotKey: 'shot-b', selectedShotKeys: ['shot-a'] });
    expect(resolveInspectorShotKeys(checkA.focusedShotKey, checkA.selectedShotKeys)).toEqual([
      'shot-a',
    ]);

    // 4. While in selection mode, plain click anywhere on shot-b toggles it in selectedShotKeys.
    const selectB = applyShotClick(checkA, 'shot-b');
    expect(selectB.mode).toBe('toggle-selection');
    expect(selectB.state.selectedShotKeys).toEqual(['shot-a', 'shot-b']);
    expect(
      resolveInspectorShotKeys(selectB.state.focusedShotKey, selectB.state.selectedShotKeys),
    ).toEqual(['shot-a', 'shot-b']);

    // 5. Clicking shot-b again toggles it back out.
    const unselectB = applyShotClick(selectB.state, 'shot-b');
    expect(unselectB.mode).toBe('toggle-selection');
    expect(unselectB.state.selectedShotKeys).toEqual(['shot-a']);

    // 6. Unchecking the last selected shot exits selection mode and falls back to focusedShotKey.
    const uncheckLast = applyShotCheckboxToggle(unselectB.state, 'shot-a');
    expect(uncheckLast).toEqual({ focusedShotKey: 'shot-b', selectedShotKeys: [] });
    expect(
      resolveInspectorShotKeys(uncheckLast.focusedShotKey, uncheckLast.selectedShotKeys),
    ).toEqual(['shot-b']);

    // 7. Clearing selection drops selectedShotKeys to [] without discarding focusedShotKey.
    const cleared = applyClearShotSelection({
      focusedShotKey: 'shot-b',
      selectedShotKeys: ['shot-a', 'shot-b'],
    });
    expect(cleared).toEqual({ focusedShotKey: 'shot-b', selectedShotKeys: [] });
  });

  it('P4 NavigationHistory Back/Forward restores focusedShotKey without triggering selection mode', () => {
    const {
      applyFocusShot,
      applyShotCheckboxToggle,
      applyShotClick,
      applyClearShotSelection,
      getFocusedShotKeyFromLocation,
      normalizeNavigationLocation,
    } = appMod;

    const history = new NavigationHistory();
    const loc0 = normalizeNavigationLocation(makeBaseLocation());
    history.commit(loc0);

    const loc1 = normalizeNavigationLocation(applyFocusShot(loc0, 'shot-a'));
    history.commit(loc1);

    const loc2 = normalizeNavigationLocation(applyFocusShot(loc1, 'shot-b'));
    history.commit(loc2);

    // Selection mode happens outside P4 navigation history.
    let selState = applyShotCheckboxToggle(
      { focusedShotKey: getFocusedShotKeyFromLocation(loc2), selectedShotKeys: [] },
      'shot-b',
    );
    selState = applyShotClick(selState, 'shot-c').state;
    expect(selState.selectedShotKeys).toEqual(['shot-b', 'shot-c']);
    selState = applyClearShotSelection(selState);
    expect(selState.selectedShotKeys).toEqual([]);

    expect(history.back()).toBe(true);
    const backPresent = history.status().present!;
    expect(getFocusedShotKeyFromLocation(backPresent)).toBe('shot-a');
    expect(selState.selectedShotKeys).toEqual([]);

    expect(history.forward()).toBe(true);
    const fwdPresent = history.status().present!;
    expect(getFocusedShotKeyFromLocation(fwdPresent)).toBe('shot-b');
    expect(selState.selectedShotKeys).toEqual([]);

    // normalizeNavigationLocation collapses any multi-key selection.shotKeys to at most the focused key.
    const normalizedMulti = normalizeNavigationLocation(
      makeBaseLocation({ shotKeys: ['shot-a', 'shot-b'] }),
    );
    expect(normalizedMulti.selection.shotKeys).toEqual(['shot-a']);
    expect(getFocusedShotKeyFromLocation(normalizedMulti)).toBe('shot-a');
  });

  it('ImageStack renders focus highlight, selection state, and checkbox visibility independently', () => {
    const { ImageStack } = imageStackMod;
    const stack = makeStack('shot-a', 'Blue Field — Wall');

    // Focused only (not in selection mode): soft fill behind title, unchecked checkbox hidden until hover.
    const focusedHtml = renderToStaticMarkup(
      React.createElement(ImageStack, {
        stack,
        focused: true,
        selected: false,
        selectionMode: false,
        onSelect: () => undefined,
        onToggleSelect: () => undefined,
        onOpenLoupe: () => undefined,
      }),
    );
    const [focusedCard] = extractElementsByTestId(focusedHtml, 'stack-card');
    const [focusedTitlePill] = extractElementsByTestId(focusedHtml, 'card-title-pill');
    const [focusedCheckbox] = extractElementsByTestId(focusedHtml, 'stack-checkbox');
    expect(focusedCard).toContain('data-focused="true"');
    expect(focusedCard).toContain('data-selected="false"');
    expect(focusedCard).toContain('data-selection-mode="false"');
    expect(focusedCard).toContain('border-0');
    expect(focusedCard).not.toContain('border-color:');
    expect(focusedTitlePill).toContain('data-active="true"');
    expect(focusedTitlePill).toContain('background-color:var(--state-selected)');
    expect(focusedCheckbox).toContain('data-checked="false"');
    expect(focusedCheckbox).toContain('aria-pressed="false"');
    expect(focusedCheckbox).toContain('opacity-0');
    expect(focusedCheckbox).not.toContain('<path');

    // Selected inside selection mode: soft fill behind title, checked visible checkbox with SVG check.
    const selectedHtml = renderToStaticMarkup(
      React.createElement(ImageStack, {
        stack,
        focused: false,
        selected: true,
        selectionMode: true,
        onSelect: () => undefined,
        onToggleSelect: () => undefined,
        onOpenLoupe: () => undefined,
      }),
    );
    const [selectedCard] = extractElementsByTestId(selectedHtml, 'stack-card');
    const [selectedTitlePill] = extractElementsByTestId(selectedHtml, 'card-title-pill');
    const [selectedCheckbox] = extractElementsByTestId(selectedHtml, 'stack-checkbox');
    expect(selectedCard).toContain('data-selected="true"');
    expect(selectedCard).toContain('data-selection-mode="true"');
    expect(selectedCard).toContain('border-0');
    expect(selectedCard).not.toContain('border-color:');
    expect(selectedTitlePill).toContain('data-active="true"');
    expect(selectedTitlePill).toContain('background-color:var(--state-selected)');
    expect(selectedCheckbox).toContain('data-checked="true"');
    expect(selectedCheckbox).toContain('aria-pressed="true"');
    expect(selectedCheckbox).toContain('opacity-100');
    expect(selectedCheckbox).toContain('<path');

    // Unselected sibling while selectionMode is active: checkbox stays visible, active title fill suppressed.
    const siblingHtml = renderToStaticMarkup(
      React.createElement(ImageStack, {
        stack,
        focused: true,
        selected: false,
        selectionMode: true,
        onSelect: () => undefined,
        onToggleSelect: () => undefined,
        onOpenLoupe: () => undefined,
      }),
    );
    const [siblingCard] = extractElementsByTestId(siblingHtml, 'stack-card');
    const [siblingTitlePill] = extractElementsByTestId(siblingHtml, 'card-title-pill');
    const [siblingCheckbox] = extractElementsByTestId(siblingHtml, 'stack-checkbox');
    expect(siblingCard).toContain('data-focused="true"');
    expect(siblingCard).toContain('data-selected="false"');
    expect(siblingCard).toContain('data-selection-mode="true"');
    expect(siblingCard).toContain('border-0');
    expect(siblingCard).not.toContain('border-color:');
    expect(siblingTitlePill).toContain('data-active="false"');
    expect(siblingTitlePill).not.toContain('background-color:var(--state-selected)');
    expect(siblingCheckbox).toContain('data-checked="false"');
    expect(siblingCheckbox).toContain('opacity-100');
  });

  it('App hides SelectionDock and drives DetailsPanel from focusedShotKey, then shows SelectionDock only in selection mode', () => {
    const shotA = makeStack('shot-a', 'Blue Field — Shot A');
    const shotB = makeStack('shot-b', 'Blue Field — Shot B');
    const artworkSummary = makeArtworkSummary('inv-blue-field', 'Blue Field', shotA.previewFile);
    const artworkDetail: ArtworkDetail = {
      artwork: artworkSummary,
      shotsByVariant: {
        crop: [],
        wall: [shotA, shotB],
        view: [],
        detail: [],
        angle: [],
        verso: [],
        other: [],
      },
      artworkShots: [shotA, shotB],
      eventImages: [],
      events: [],
      hasNoEvents: true,
    };

    // Focus mode: focusedShotKey = 'shot-a', selectedShotKeys = [].
    const focusedAppHtml = renderApp({
      summary: makeSummary(),
      vaultIdentityStatus: null,
      stage: 'browse',
      viewMode: 'artworks',
      stacks: [shotA, shotB],
      artworkDetail,
      focusedShotKey: 'shot-a',
      selectedShotKeys: [],
    });

    expect(focusedAppHtml).not.toContain('data-testid="selection-dock"');
    expect(focusedAppHtml).toContain('Blue Field — Shot A');
    expect(focusedAppHtml).not.toContain('shots selected');

    const focusedCards = extractElementsByTestId(focusedAppHtml, 'stack-card');
    expect(focusedCards).toHaveLength(2);
    expect(focusedCards[0]).toContain('data-shot-key="shot-a"');
    expect(focusedCards[0]).toContain('data-focused="true"');
    expect(focusedCards[0]).toContain('data-selected="false"');
    expect(focusedCards[0]).toContain('data-checked="false"');
    expect(focusedCards[1]).toContain('data-shot-key="shot-b"');
    expect(focusedCards[1]).toContain('data-focused="false"');

    // Selection mode with 1 checked shot: SelectionDock renders, checkboxes are exposed.
    const singleSelectedAppHtml = renderApp({
      summary: makeSummary(),
      vaultIdentityStatus: null,
      stage: 'browse',
      viewMode: 'artworks',
      stacks: [shotA, shotB],
      artworkDetail,
      focusedShotKey: 'shot-a',
      selectedShotKeys: ['shot-a'],
    });

    expect(singleSelectedAppHtml).toContain('data-testid="selection-dock"');
    expect(singleSelectedAppHtml).toContain('1 selected');
    const singleSelCards = extractElementsByTestId(singleSelectedAppHtml, 'stack-card');
    expect(singleSelCards[0]).toContain('data-selected="true"');
    expect(singleSelCards[0]).toContain('data-selection-mode="true"');
    expect(singleSelCards[0]).toContain('data-checked="true"');
    expect(singleSelCards[1]).toContain('data-selected="false"');
    expect(singleSelCards[1]).toContain('data-selection-mode="true"');
    expect(singleSelCards[1]).toContain('data-checked="false"');
    expect(singleSelCards[1]).toContain('opacity-100');

    // Selection mode with 2 checked shots: SelectionDock shows 2 items, DetailsPanel enters batch edit.
    const multiSelectedAppHtml = renderApp({
      summary: makeSummary(),
      vaultIdentityStatus: null,
      stage: 'browse',
      viewMode: 'artworks',
      stacks: [shotA, shotB],
      artworkDetail,
      focusedShotKey: 'shot-a',
      selectedShotKeys: ['shot-a', 'shot-b'],
    });

    expect(multiSelectedAppHtml).toContain('data-testid="selection-dock"');
    expect(multiSelectedAppHtml).toContain('2 selected');
    expect(multiSelectedAppHtml).toContain('2 shots selected');
  });

  it('91 s1: an open artwork starts on its first photo, ready to edit, unless one of its photos is focused', () => {
    const shotA = makeStack('shot-a', 'Blue Field — Shot A');
    const shotB = makeStack('shot-b', 'Blue Field — Shot B');
    const artworkDetail: ArtworkDetail = {
      artwork: makeArtworkSummary('inv-blue-field', 'Blue Field', shotA.previewFile),
      shotsByVariant: { crop: [], wall: [shotA, shotB], view: [], detail: [], angle: [], verso: [], other: [] },
      artworkShots: [shotA, shotB],
      eventImages: [],
      events: [],
      hasNoEvents: true,
    };
    const open = {
      stage: 'browse' as const,
      viewMode: 'artworks' as const,
      artworkInvNo: 'inv-blue-field',
      artworkDetail,
    };

    const { resolvePanelShotKey } = appMod;
    expect(resolvePanelShotKey({ ...open, focusedShotKey: null })).toBe('shot-a');
    expect(resolvePanelShotKey({ ...open, focusedShotKey: 'shot-b' })).toBe('shot-b');
    expect(resolvePanelShotKey({ ...open, focusedShotKey: 'elsewhere' })).toBe('shot-a');
    // The detail of the artwork open before must not supply a photo while the new one loads.
    expect(resolvePanelShotKey({ ...open, artworkInvNo: 'inv-other', focusedShotKey: null })).toBeNull();
    expect(resolvePanelShotKey({ ...open, viewMode: 'other_files', focusedShotKey: null })).toBeNull();

    const html = renderApp({
      summary: makeSummary(),
      vaultIdentityStatus: null,
      ...open,
    });
    const cards = extractElementsByTestId(html, 'stack-card');
    expect(cards[0]).toContain('data-focused="true"');
    expect(cards[1]).toContain('data-focused="false"');
    expect(html).toContain('data-testid="details-year-input"');
    expect(html).toContain('data-testid="details-save-btn"');
  });

  it('91 s2: right panel shows only for open event, open artwork, checked photos, details_missing, or focused other file', () => {
    const { resolveRightPanel } = appMod;
    const open = {
      stage: 'browse' as const,
      viewMode: 'events' as const,
      artworkInvNo: null,
      eventId: 'ev-1',
      checkedCount: 0,
      focusedShotKey: null,
      visibleShotKeys: ['shot-a'],
    };
    expect(resolveRightPanel(open)).toBe('event');
    expect(resolveRightPanel({ ...open, focusedShotKey: 'shot-a' })).toBe('photo');
    expect(resolveRightPanel({ ...open, focusedShotKey: 'elsewhere' })).toBe('event');
    expect(resolveRightPanel({ ...open, checkedCount: 2 })).toBe('photo');
    expect(resolveRightPanel({ ...open, eventId: null })).toBe('none');
    expect(resolveRightPanel({ ...open, viewMode: 'artworks' })).toBe('none');
    expect(resolveRightPanel({ ...open, viewMode: 'artworks', artworkInvNo: 'inv-1' })).toBe('photo');
    expect(resolveRightPanel({ ...open, viewMode: 'details_missing', eventId: null })).toBe('photo');
    expect(resolveRightPanel({ ...open, viewMode: 'venues', eventId: null })).toBe('none');
    expect(resolveRightPanel({ ...open, viewMode: 'people', eventId: null })).toBe('none');
    expect(resolveRightPanel({ ...open, viewMode: 'other_files', eventId: null })).toBe('none');
    expect(
      resolveRightPanel({
        ...open,
        viewMode: 'other_files',
        eventId: null,
        focusedShotKey: 'shot-a',
      }),
    ).toBe('photo');
  });

  it('91 s2: saving an event is held back by unsaved text on one of its photos, which is named', () => {
    const { describeDraftsBlockingEvent } = appMod;
    const own = makeStack('shot-a', 'Blue Field');
    const other = makeStack('shot-b', 'Red Field');
    other.metadata = { ...other.metadata!, eventId: 'ev-2' };
    const detail = { views: [own], artworks: [{ shots: [other] }], texts: [] };

    expect(describeDraftsBlockingEvent(detail, 'ev-1', ['shot-a'])).toBe(
      `Save or discard your changes to “${own.displayTitle}” before saving the event.`,
    );
    // Another event's photo, and one that is not on this page, are not touched by the save.
    expect(describeDraftsBlockingEvent(detail, 'ev-1', ['shot-b', 'shot-z'])).toBeNull();
    expect(describeDraftsBlockingEvent(detail, 'ev-1', [])).toBeNull();
  });

  it('91 s1: opening or leaving an artwork or event forgets the earlier photo; revealing its folder keeps it', () => {
    const at = (
      viewMode: NavigationViewMode,
      selection: Partial<NavigationLocation['selection']>,
    ): NavigationLocation => ({
      stage: 'browse',
      viewMode,
      selection: {
        folderPathNfc: null,
        artworkInvNo: null,
        eventId: null,
        venueKey: null,
        personKey: null,
        shotKeys: ['shot-a'],
        loupeShotKey: null,
        ...selection,
      },
      filters: {
        search: '',
        year: null,
        assetRole: 'all',
        missingJpegOnly: false,
        cloudOnly: false,
        artwork: {},
        event: {},
        venue: {},
        person: {},
      },
    });
    const keys = (prev: NavigationLocation, next: NavigationLocation) =>
      appMod.clearFocusOnRecordChange(prev, next).selection.shotKeys;

    const list = at('artworks', {});
    const artwork = at('artworks', { artworkInvNo: 'inv-1' });
    expect(keys(list, artwork)).toEqual([]);
    expect(keys(artwork, list)).toEqual([]);
    expect(keys(list, at('events', { eventId: 'ev-1' }))).toEqual([]);
    expect(keys(artwork, artwork)).toEqual(['shot-a']);
    expect(keys(artwork, at('other_files', {}))).toEqual([]);
    expect(keys(artwork, at('venues', {}))).toEqual(['shot-a']);
  });

  it('EventsView wires focusedShotKey and selectedShotKeys across installation views and texts', () => {
    const view1 = makeStack('view-1', 'North Wall View', { assetRole: 'exhibition_view' });
    const text1 = makeStack('txt-1', 'Press Release', {
      assetRole: 'accompanying_text',
      previewFile: makeFileRecord('file-txt-1', 'txt-1', {
        fileNameNfc: 'press.md',
        extension: '.md',
        assetRole: 'accompanying_text',
      }),
    });
    const detail: EventDetail = {
      event: {
        eventId: 'ev-1',
        title: 'Light & Surface',
        kind: 'gallery',
        composition: 'solo',
        year: '2026',
        openingDate: '2026-05-01',
        closingDate: '2026-06-15',
        venue: 'Iolas Gallery',
        city: 'Warsaw',
        country: 'Poland',
        curators: ['Anna Nowak'],
        defaultFolderPath: '/vault/2026/ev-1',
        artworkCount: 0,
        viewCount: 1,
        fileCount: 2,
        stackCount: 2,
        previewFile: view1.previewFile,
      },
      views: [view1],
      artworks: [],
      texts: [text1],
    };

    const focusOnlyHtml = renderToStaticMarkup(
      React.createElement(eventsViewMod.EventsView, {
        events: [detail.event],
        detail,
        focusedShotKey: 'view-1',
        selectedShotKeys: [],
        onSelectEvent: () => undefined,
        onOpenArtwork: () => undefined,
        onSelectStack: () => undefined,
        onToggleSelectStack: () => undefined,
        onOpenLoupe: () => undefined,
        headingTitle: 'Events',
        headingSubtitle: 'Exhibitions, fairs & shows',
      }),
    );

    const focusCards = extractElementsByTestId(focusOnlyHtml, 'stack-card');
    expect(focusCards).toHaveLength(2);
    expect(focusCards[0]).toContain('data-shot-key="view-1"');
    expect(focusCards[0]).toContain('data-focused="true"');
    expect(focusCards[0]).toContain('data-selected="false"');
    expect(focusCards[0]).toContain('data-selection-mode="false"');
    expect(focusCards[1]).toContain('data-shot-key="txt-1"');
    expect(focusCards[1]).toContain('data-focused="false"');

    const selectedTextHtml = renderToStaticMarkup(
      React.createElement(eventsViewMod.EventsView, {
        events: [detail.event],
        detail,
        focusedShotKey: 'view-1',
        selectedShotKeys: ['txt-1'],
        onSelectEvent: () => undefined,
        onOpenArtwork: () => undefined,
        onSelectStack: () => undefined,
        onToggleSelectStack: () => undefined,
        onOpenLoupe: () => undefined,
        headingTitle: 'Events',
        headingSubtitle: 'Exhibitions, fairs & shows',
      }),
    );

    const selCards = extractElementsByTestId(selectedTextHtml, 'stack-card');
    expect(selCards[0]).toContain('data-shot-key="view-1"');
    expect(selCards[0]).toContain('data-selected="false"');
    expect(selCards[0]).toContain('data-selection-mode="true"');
    expect(selCards[1]).toContain('data-shot-key="txt-1"');
    expect(selCards[1]).toContain('data-selected="true"');
    expect(selCards[1]).toContain('data-selection-mode="true"');
    expect(selCards[1]).toContain('data-checked="true"');
  });
});
