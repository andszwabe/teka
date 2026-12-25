import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type {
  ArchiveSummary,
  ArtworkSummary,
  BatchMetadataPatch,
  DualLayerMetadata,
  FileRecord,
  ImageStack,
} from '../../src/shared/types';

type SaveButtonState = 'idle' | 'saving' | 'saved' | 'error';
type SaveStateEvent = 'start' | 'success' | 'error' | 'reset';

interface SaveButtonProps {
  state: SaveButtonState;
  label: string;
  savingLabel?: string;
  savedLabel?: string;
  type?: 'button' | 'submit' | 'reset';
  disabled?: boolean;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  className?: string;
  style?: React.CSSProperties;
  'data-testid'?: string;
  'aria-label'?: string;
  title?: string;
}

interface BlurtableElementLike {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  blur?: () => void;
}

interface EscapeKeyboardEventLike {
  key: string;
  target?: unknown;
  preventDefault: () => void;
  stopPropagation: () => void;
  stopImmediatePropagation?: () => void;
}

interface EscapeDocumentLike {
  activeElement?: unknown;
}

interface EscapeWindowLike {
  document?: EscapeDocumentLike | null;
  addEventListener: (
    type: 'keydown',
    listener: (e: EscapeKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
  removeEventListener: (
    type: 'keydown',
    listener: (e: EscapeKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
}

interface ModalKeyboardEventLike {
  key: string;
  target?: unknown;
  preventDefault: () => void;
  stopPropagation: () => void;
  stopImmediatePropagation?: () => void;
}

interface ModalWindowLike {
  document?: EscapeDocumentLike | null;
  addEventListener: (
    type: 'keydown',
    listener: (e: ModalKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
  removeEventListener: (
    type: 'keydown',
    listener: (e: ModalKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface SaveButtonModule {
  SaveButton: React.FC<SaveButtonProps>;
  transitionSaveButtonState: (event: SaveStateEvent) => SaveButtonState;
  resolveSaveButtonStyle: (state: SaveButtonState) => {
    backgroundColor: string;
    color: string;
    borderColor: string;
  };
  runConfirmedSave: <T>(
    setState: (state: SaveButtonState) => void,
    action: () => Promise<T>,
    isConfirmed?: (result: T) => boolean,
  ) => Promise<T>;
}

interface KeyboardFocusModule {
  isEditableFocusTarget: (el: unknown) => el is BlurtableElementLike;
  resolveActiveEditableElement: (
    eventTarget: unknown,
    doc?: EscapeDocumentLike | null,
  ) => BlurtableElementLike | null;
  handleEscapeToBlur: (
    event: EscapeKeyboardEventLike,
    doc?: EscapeDocumentLike | null,
  ) => boolean;
  attachEscapeBlurListener: (
    win: EscapeWindowLike | null | undefined,
    doc?: EscapeDocumentLike | null,
  ) => () => void;
}

interface SettingsDrawerModule {
  attachModalEscapeListener: (
    win: ModalWindowLike | null | undefined,
    onDismiss: () => void,
  ) => () => void;
}

interface DetailsPanelModule {
  DetailsPanel: React.FC<{
    testId?: string;
    summary: ArchiveSummary | null;
    selectedStacks: ImageStack[];
    allArtworks: ArtworkSummary[];
    onSaveStackMetadata: (shotKey: string, metadata: DualLayerMetadata) => Promise<void>;
    onBatchSaveMetadata: (shotKeys: string[], patch: BatchMetadataPatch) => Promise<void>;
  }>;
}

function getAttr(tagHtml: string, attrName: string): string | null {
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = tagHtml.match(new RegExp(`\\b${escaped}="([^"]*)"`, 'i'));
  return match ? match[1] : null;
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
    mediums: [],
    eventKinds: [],
    indexedAt: 1_700_000_000_000,
  };
}

function makeFileRecord(shotKey: string): FileRecord {
  const base = path.basename(shotKey);
  return {
    fileId: `file-${base}`,
    rawFsPath: `${shotKey}.jpg`,
    canonicalNfcPath: `${shotKey}.jpg`,
    relativeNfcPath: `2026/26_alpha/${base}.jpg`,
    parentDirNfc: '/vault/2026/26_alpha',
    logicalParentDirNfc: '/vault/2026/26_alpha',
    fileNameNfc: `${base}.jpg`,
    extension: '.jpg',
    shotKey,
    assetRole: 'work_stack',
    imageRole: 'web',
    stDev: 1,
    stIno: 1,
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
}

function makeEditableStack(shotKey: string): ImageStack {
  const file = makeFileRecord(shotKey);
  return {
    shotKey,
    baseName: path.basename(shotKey),
    displayTitle: 'Alpha',
    logicalParentDirNfc: '/vault/2026/26_alpha',
    relativeFolderNfc: '2026/26_alpha',
    year: '2026',
    assetRole: 'work_stack',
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
      title: 'Alpha',
      dimensionsRaw: null,
      shotVariant: 'wall',
      venue: null,
    },
    metadata: null,
  };
}

function createFakeEventTargetWindow(doc: EscapeDocumentLike) {
  type ListenerEntry = {
    fn: (e: ModalKeyboardEventLike & EscapeKeyboardEventLike) => void;
    capture: boolean;
  };
  const listeners: ListenerEntry[] = [];

  const win: EscapeWindowLike & ModalWindowLike = {
    document: doc,
    addEventListener: (
      type: 'keydown',
      fn: (e: ModalKeyboardEventLike) => void,
      options?: boolean,
    ) => {
      if (type !== 'keydown') return;
      listeners.push({
        fn: fn as ListenerEntry['fn'],
        capture: Boolean(options),
      });
    },
    removeEventListener: (
      type: 'keydown',
      fn: (e: ModalKeyboardEventLike) => void,
      options?: boolean,
    ) => {
      if (type !== 'keydown') return;
      const capture = Boolean(options);
      const idx = listeners.findIndex((l) => l.fn === fn && l.capture === capture);
      if (idx >= 0) listeners.splice(idx, 1);
    },
  };

  const dispatchKeydown = (
    key: string,
    target: unknown,
  ): {
    prevented: boolean;
    stopped: boolean;
    immediateStopped: boolean;
  } => {
    let prevented = false;
    let stopped = false;
    let immediateStopped = false;

    const event: ModalKeyboardEventLike & EscapeKeyboardEventLike = {
      key,
      target,
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      },
      stopImmediatePropagation: () => {
        immediateStopped = true;
        stopped = true;
      },
    };

    const ordered = [
      ...listeners.filter((l) => l.capture),
      ...listeners.filter((l) => !l.capture),
    ];
    for (const entry of ordered) {
      if (entry.capture && immediateStopped) break;
      if (!entry.capture && stopped) break;
      entry.fn(event);
    }

    return { prevented, stopped, immediateStopped };
  };

  return { win, listeners, dispatchKeydown };
}

describe('S3-S4b: SaveButton feedback & global Esc-to-blur', () => {
  let server: ViteDevServer;
  let saveButtonMod: SaveButtonModule;
  let keyboardFocusMod: KeyboardFocusModule;
  let settingsDrawerMod: SettingsDrawerModule;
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
    saveButtonMod = (await server.ssrLoadModule(
      '/src/renderer/components/SaveButton.tsx',
    )) as unknown as SaveButtonModule;
    keyboardFocusMod = (await server.ssrLoadModule(
      '/src/renderer/lib/keyboard-focus.ts',
    )) as unknown as KeyboardFocusModule;
    settingsDrawerMod = (await server.ssrLoadModule(
      '/src/renderer/components/SettingsDrawer.tsx',
    )) as unknown as SettingsDrawerModule;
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

  it('defines --btn-success-bg and --btn-success-fg in both light and dark themes', () => {
    const css = fs.readFileSync(
      path.join(REPO_ROOT, 'src/renderer/styles/tokens.css'),
      'utf8',
    );
    const rootBlock = css.match(/:root\s*\{[\s\S]*?\}/)?.[0] ?? '';
    const darkBlock = css.match(/\[data-theme='dark'\]\s*\{[\s\S]*?\}/)?.[0] ?? '';

    expect(rootBlock).toContain('--btn-success-bg:');
    expect(rootBlock).toContain('--btn-success-fg:');
    expect(darkBlock).toContain('--btn-success-bg:');
    expect(darkBlock).toContain('--btn-success-fg:');
  });

  it('renders SaveButton green only when state is "saved", stays monochrome during idle/saving/error', () => {
    const { SaveButton } = saveButtonMod;

    const renderBtn = (state: SaveButtonState) =>
      renderToStaticMarkup(
        React.createElement(SaveButton, {
          state,
          label: 'Save Metadata',
          savingLabel: 'Saving…',
          'data-testid': 'test-save-btn',
        }),
      );

    const idleHtml = renderBtn('idle');
    expect(getAttr(idleHtml, 'data-save-state')).toBe('idle');
    expect(getAttr(idleHtml, 'style')).toContain('background-color:var(--accent-bg)');
    expect(getAttr(idleHtml, 'style')).not.toContain('--btn-success-bg');
    expect(idleHtml).not.toMatch(/\sdisabled(?:=""|(?=\s|>))/i);

    const savingHtml = renderBtn('saving');
    expect(getAttr(savingHtml, 'data-save-state')).toBe('saving');
    expect(getAttr(savingHtml, 'aria-busy')).toBe('true');
    expect(savingHtml).toMatch(/\sdisabled(?:=""|(?=\s|>))/i);
    expect(savingHtml).toContain('Saving…');
    expect(getAttr(savingHtml, 'style')).toContain('background-color:var(--accent-bg)');
    expect(getAttr(savingHtml, 'style')).not.toContain('--btn-success-bg');

    const savedHtml = renderBtn('saved');
    expect(getAttr(savedHtml, 'data-save-state')).toBe('saved');
    expect(getAttr(savedHtml, 'style')).toContain('background-color:var(--btn-success-bg)');
    expect(getAttr(savedHtml, 'style')).toContain('color:var(--btn-success-fg)');
    expect(getAttr(savedHtml, 'style')).toContain('border-color:var(--btn-success-bg)');
    expect(savedHtml).not.toMatch(/\sdisabled(?:=""|(?=\s|>))/i);

    const errorHtml = renderBtn('error');
    expect(getAttr(errorHtml, 'data-save-state')).toBe('error');
    expect(getAttr(errorHtml, 'style')).toContain('background-color:var(--accent-bg)');
    expect(getAttr(errorHtml, 'style')).not.toContain('--btn-success-bg');
  });

  it('runConfirmedSave stays in "saving" until promise resolves and only turns "saved" when confirmed', async () => {
    const { runConfirmedSave, transitionSaveButtonState } = saveButtonMod;

    expect(transitionSaveButtonState('start')).toBe('saving');
    expect(transitionSaveButtonState('success')).toBe('saved');
    expect(transitionSaveButtonState('error')).toBe('error');
    expect(transitionSaveButtonState('reset')).toBe('idle');

    const states: SaveButtonState[] = [];
    let currentState: SaveButtonState = 'idle';
    const setState = (next: SaveButtonState) => {
      currentState = next;
      states.push(next);
    };

    // 1. Confirmed save
    let resolveConfirmed!: (value: { ok: boolean }) => void;
    const confirmedPromise = new Promise<{ ok: boolean }>((resolve) => {
      resolveConfirmed = resolve;
    });
    const pendingConfirmed = runConfirmedSave(
      setState,
      () => confirmedPromise,
      (res) => res.ok,
    );
    expect(currentState).toBe('saving');
    resolveConfirmed({ ok: true });
    await pendingConfirmed;
    expect(currentState).toBe('saved');
    expect(states).toEqual(['saving', 'saved']);

    // 2. Unconfirmed result ({ ok: false }) must become 'error', never 'saved'
    states.length = 0;
    await runConfirmedSave(
      setState,
      async () => ({ ok: false }),
      (res) => res.ok,
    );
    expect(currentState).toBe('error');
    expect(states).toEqual(['saving', 'error']);

    // 3. Rejected save must become 'error', never 'saved'
    states.length = 0;
    await expect(
      runConfirmedSave(setState, async () => {
        throw new Error('disk full');
      }),
    ).rejects.toThrow('disk full');
    expect(currentState).toBe('error');
    expect(states).toEqual(['saving', 'error']);
  });

  it('renders DetailsPanel Save Metadata and Batch Apply buttons with data-save-state="idle" initially', () => {
    globalWithWindow.window = { teka: {} };

    const singleStack = makeEditableStack('/vault/2026/26_alpha/26_alpha_wall');
    const singleHtml = renderToStaticMarkup(
      React.createElement(detailsPanelMod.DetailsPanel, {
        summary: makeSummary(),
        selectedStacks: [singleStack],
        allArtworks: [],
        onSaveStackMetadata: async () => {},
        onBatchSaveMetadata: async () => {},
      }),
    );
    const singleBtnMatch = singleHtml.match(
      /<button\b[^>]*data-testid="details-save-btn"[^>]*>/i,
    );
    expect(singleBtnMatch).not.toBeNull();
    expect(getAttr(singleBtnMatch![0], 'data-save-state')).toBe('idle');
    expect(getAttr(singleBtnMatch![0], 'style')).toContain('background-color:var(--accent-bg)');
    expect(getAttr(singleBtnMatch![0], 'style')).not.toContain('--btn-success-bg');

    const stack2 = makeEditableStack('/vault/2026/26_alpha/26_alpha_crop');
    const multiHtml = renderToStaticMarkup(
      React.createElement(detailsPanelMod.DetailsPanel, {
        summary: makeSummary(),
        selectedStacks: [singleStack, stack2],
        allArtworks: [],
        onSaveStackMetadata: async () => {},
        onBatchSaveMetadata: async () => {},
      }),
    );
    const batchBtnMatch = multiHtml.match(
      /<button\b[^>]*data-testid="batch-apply-btn"[^>]*>/i,
    );
    expect(batchBtnMatch).not.toBeNull();
    expect(getAttr(batchBtnMatch![0], 'data-save-state')).toBe('idle');
    expect(getAttr(batchBtnMatch![0], 'style')).toContain('background-color:var(--accent-bg)');
    expect(getAttr(batchBtnMatch![0], 'style')).not.toContain('--btn-success-bg');
  });

  it('recognizes editable focus targets accurately', () => {
    const { isEditableFocusTarget } = keyboardFocusMod;

    expect(isEditableFocusTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isEditableFocusTarget({ tagName: 'INPUT', type: 'text' })).toBe(true);
    expect(isEditableFocusTarget({ tagName: 'INPUT', type: 'search' })).toBe(true);
    expect(isEditableFocusTarget({ tagName: 'INPUT', type: 'number' })).toBe(true);
    expect(isEditableFocusTarget({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isEditableFocusTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isEditableFocusTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);

    expect(isEditableFocusTarget({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
    expect(isEditableFocusTarget({ tagName: 'INPUT', type: 'radio' })).toBe(false);
    expect(isEditableFocusTarget({ tagName: 'INPUT', type: 'button' })).toBe(false);
    expect(isEditableFocusTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isEditableFocusTarget({ tagName: 'DIV' })).toBe(false);
    expect(isEditableFocusTarget({ tagName: 'BODY' })).toBe(false);
    expect(isEditableFocusTarget(null)).toBe(false);
    expect(isEditableFocusTarget(undefined)).toBe(false);
  });

  it('blurs active editable input and stops propagation on first Esc, then dismisses modal on second Esc', () => {
    const bodyEl: BlurtableElementLike = { tagName: 'BODY' };
    const doc: EscapeDocumentLike = { activeElement: bodyEl };
    const { win, listeners, dispatchKeydown } = createFakeEventTargetWindow(doc);

    let comboboxOpen = true;
    let blurCalls = 0;
    const comboboxInput: BlurtableElementLike = {
      tagName: 'INPUT',
      type: 'text',
      blur: () => {
        blurCalls += 1;
        comboboxOpen = false;
        doc.activeElement = bodyEl;
      },
    };

    let modalDismissCount = 0;
    let importGoBackCount = 0;

    // App mounts global capture-phase Esc-to-blur first
    const detachGlobalBlur = keyboardFocusMod.attachEscapeBlurListener(win);
    // Modal mounts capture-phase Esc dismiss
    const detachModal = settingsDrawerMod.attachModalEscapeListener(win, () => {
      modalDismissCount += 1;
    });
    // ImportFlow-style bubble-phase Esc listener
    const bubbleListener = (e: EscapeKeyboardEventLike) => {
      if (e.key === 'Escape') {
        importGoBackCount += 1;
      }
    };
    win.addEventListener('keydown', bubbleListener);

    expect(listeners).toHaveLength(3);

    // Non-Escape keys inside input are ignored
    doc.activeElement = comboboxInput;
    for (const key of ['Enter', 'Tab', 'a']) {
      const res = dispatchKeydown(key, comboboxInput);
      expect(res.prevented).toBe(false);
      expect(res.stopped).toBe(false);
      expect(res.immediateStopped).toBe(false);
    }
    expect(blurCalls).toBe(0);
    expect(comboboxOpen).toBe(true);

    // First Escape while combobox input is focused: blurs input, closes dropdown, keeps modal/import open
    const firstEsc = dispatchKeydown('Escape', comboboxInput);
    expect(firstEsc.prevented).toBe(true);
    expect(firstEsc.stopped).toBe(true);
    expect(firstEsc.immediateStopped).toBe(true);
    expect(blurCalls).toBe(1);
    expect(comboboxOpen).toBe(false);
    expect(doc.activeElement).toBe(bodyEl);
    expect(modalDismissCount).toBe(0);
    expect(importGoBackCount).toBe(0);

    // Second Escape with no focused input: dismisses modal without calling blur again
    const secondEsc = dispatchKeydown('Escape', bodyEl);
    expect(secondEsc.prevented).toBe(true);
    expect(secondEsc.stopped).toBe(true);
    expect(blurCalls).toBe(1);
    expect(modalDismissCount).toBe(1);
    expect(importGoBackCount).toBe(0);

    // Repeat with <textarea> and <select>
    for (const tagName of ['TEXTAREA', 'SELECT']) {
      const dismissBefore = modalDismissCount;
      let fieldBlurCount = 0;
      const fieldEl: BlurtableElementLike = {
        tagName,
        blur: () => {
          fieldBlurCount += 1;
          doc.activeElement = bodyEl;
        },
      };
      doc.activeElement = fieldEl;

      const esc1 = dispatchKeydown('Escape', fieldEl);
      expect(esc1.prevented).toBe(true);
      expect(esc1.stopped).toBe(true);
      expect(fieldBlurCount).toBe(1);
      expect(modalDismissCount).toBe(dismissBefore);

      const esc2 = dispatchKeydown('Escape', bodyEl);
      expect(esc2.prevented).toBe(true);
      expect(fieldBlurCount).toBe(1);
      expect(modalDismissCount).toBe(dismissBefore + 1);
    }

    // Detach cleans up capture-phase blur listener
    detachGlobalBlur();
    detachModal();
    win.removeEventListener('keydown', bubbleListener);
    expect(listeners).toHaveLength(0);
  });
});
