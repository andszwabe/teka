import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DIALOG_SELECTOR = '[role="dialog"], [aria-modal="true"]';

interface AdvanceEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
  preventDefault?: () => void;
}

interface AdvanceButtonLike {
  disabled?: boolean;
  click: () => void;
}

interface AdvanceDocumentLike {
  querySelector: (selector: string) => Element | null;
}

interface AdvanceWindowLike {
  addEventListener: (type: 'keydown', listener: (event: AdvanceEventLike) => void) => void;
  removeEventListener: (type: 'keydown', listener: (event: AdvanceEventLike) => void) => void;
}

interface AdvanceShortcutModule {
  isAdvanceShortcut: (event: AdvanceEventLike) => boolean;
  handleAdvanceShortcut: (
    event: AdvanceEventLike,
    options: { selector: string | null; doc?: AdvanceDocumentLike | null },
  ) => boolean;
  attachAdvanceShortcutListener: (
    win: AdvanceWindowLike | null | undefined,
    options: { selector: string | null; doc?: AdvanceDocumentLike | null },
  ) => () => void;
}

interface ImportFlowModule {
  importAdvanceSelector: (screen: string) => string | null;
}

interface IngestWizardModule {
  ingestAdvanceSelector: (step: string) => string | null;
}

interface StepContextModule {
  StepContext: React.FC<Record<string, unknown>>;
}

function keyEvent(overrides: Partial<AdvanceEventLike> & { key: string }): AdvanceEventLike & {
  preventDefault: ReturnType<typeof vi.fn<() => void>>;
} {
  return {
    key: overrides.key,
    ctrlKey: overrides.ctrlKey ?? false,
    metaKey: overrides.metaKey ?? false,
    altKey: overrides.altKey ?? false,
    shiftKey: overrides.shiftKey ?? false,
    defaultPrevented: overrides.defaultPrevented ?? false,
    preventDefault: vi.fn<() => void>(),
  };
}

function makeDoc(options: { target?: AdvanceButtonLike | null; dialogOpen?: boolean } = {}) {
  const target = options.target ?? null;
  const dialogOpen = options.dialogOpen ?? false;
  return {
    querySelector: vi.fn((selector: string): Element | null => {
      if (selector === DIALOG_SELECTOR) {
        return dialogOpen ? ({ role: 'dialog' } as unknown as Element) : null;
      }
      return target as unknown as Element | null;
    }),
  } satisfies AdvanceDocumentLike;
}

function makeWindow() {
  const listeners: Array<(event: AdvanceEventLike) => void> = [];
  const win: AdvanceWindowLike = {
    addEventListener: vi.fn((type, listener) => {
      if (type === 'keydown') listeners.push(listener);
    }),
    removeEventListener: vi.fn((type, listener) => {
      if (type !== 'keydown') return;
      const idx = listeners.indexOf(listener);
      if (idx >= 0) listeners.splice(idx, 1);
    }),
  };
  return {
    win,
    listeners,
    dispatch(event: AdvanceEventLike) {
      for (const listener of [...listeners]) listener(event);
    },
  };
}

function buttonTag(html: string, testId: string): string {
  const pattern = new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`);
  return html.match(pattern)?.[0] ?? '';
}

function isDisabled(tag: string): boolean {
  return /\sdisabled(?:="")?(?=\s|>)/.test(tag);
}

describe('Ctrl+Enter advances the step', () => {
  let server: ViteDevServer;
  let advanceMod: AdvanceShortcutModule;
  let importFlowMod: ImportFlowModule;
  let wizardMod: IngestWizardModule;
  let stepContextMod: StepContextModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    advanceMod = (await server.ssrLoadModule(
      '/src/renderer/components/advance-shortcut.ts',
    )) as AdvanceShortcutModule;
    importFlowMod = (await server.ssrLoadModule(
      '/src/renderer/components/import/ImportFlow.tsx',
    )) as ImportFlowModule;
    wizardMod = (await server.ssrLoadModule(
      '/src/renderer/components/IngestWizard.tsx',
    )) as IngestWizardModule;
    stepContextMod = (await server.ssrLoadModule(
      '/src/renderer/components/import/StepContext.tsx',
    )) as StepContextModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  describe('isAdvanceShortcut', () => {
    it('accepts Ctrl+Enter and Cmd+Enter only', () => {
      expect(advanceMod.isAdvanceShortcut(keyEvent({ key: 'Enter', ctrlKey: true }))).toBe(true);
      expect(advanceMod.isAdvanceShortcut(keyEvent({ key: 'Enter', metaKey: true }))).toBe(true);
    });

    it('leaves plain Enter, modified variants and other keys alone', () => {
      expect(advanceMod.isAdvanceShortcut(keyEvent({ key: 'Enter' }))).toBe(false);
      expect(
        advanceMod.isAdvanceShortcut(keyEvent({ key: 'Enter', ctrlKey: true, shiftKey: true })),
      ).toBe(false);
      expect(
        advanceMod.isAdvanceShortcut(keyEvent({ key: 'Enter', ctrlKey: true, altKey: true })),
      ).toBe(false);
      expect(advanceMod.isAdvanceShortcut(keyEvent({ key: 'Tab', ctrlKey: true }))).toBe(false);
      expect(advanceMod.isAdvanceShortcut(keyEvent({ key: 'Escape' }))).toBe(false);
    });
  });

  describe('handleAdvanceShortcut', () => {
    const selector = '[data-testid="import-next"]';

    it('clicks the step primary button, exactly like Continue', () => {
      const click = vi.fn();
      const doc = makeDoc({ target: { click } });
      const event = keyEvent({ key: 'Enter', ctrlKey: true });

      expect(advanceMod.handleAdvanceShortcut(event, { selector, doc })).toBe(true);
      expect(click).toHaveBeenCalledTimes(1);
      expect(event.preventDefault).toHaveBeenCalledTimes(1);
    });

    it('does nothing when the primary button is disabled — no error, no toast', () => {
      const click = vi.fn();
      const doc = makeDoc({ target: { disabled: true, click } });
      const event = keyEvent({ key: 'Enter', ctrlKey: true });

      expect(advanceMod.handleAdvanceShortcut(event, { selector, doc })).toBe(false);
      expect(click).not.toHaveBeenCalled();
      expect(event.preventDefault).not.toHaveBeenCalled();
    });

    it('does nothing when the step has no primary button', () => {
      const event = keyEvent({ key: 'Enter', ctrlKey: true });
      expect(
        advanceMod.handleAdvanceShortcut(event, { selector: null, doc: makeDoc() }),
      ).toBe(false);
      expect(
        advanceMod.handleAdvanceShortcut(event, { selector, doc: makeDoc({ target: null }) }),
      ).toBe(false);
      expect(event.preventDefault).not.toHaveBeenCalled();
    });

    it('does not hook while a modal or confirmation dialog is open', () => {
      const click = vi.fn();
      const doc = makeDoc({ target: { click }, dialogOpen: true });
      const event = keyEvent({ key: 'Enter', ctrlKey: true });

      expect(advanceMod.handleAdvanceShortcut(event, { selector, doc })).toBe(false);
      expect(click).not.toHaveBeenCalled();
    });

    it('advances from inside a textarea (the event target is never inspected)', () => {
      const click = vi.fn();
      const doc = makeDoc({ target: { click } });
      const inTextarea = { ...keyEvent({ key: 'Enter', ctrlKey: true }), target: { tagName: 'TEXTAREA' } };

      expect(
        advanceMod.handleAdvanceShortcut(inTextarea as AdvanceEventLike, { selector, doc }),
      ).toBe(true);
      expect(click).toHaveBeenCalledTimes(1);
    });

    it('skips an Enter that a field already handled (default prevented)', () => {
      const click = vi.fn();
      const doc = makeDoc({ target: { click } });
      const event = keyEvent({ key: 'Enter', ctrlKey: true, defaultPrevented: true });

      expect(advanceMod.handleAdvanceShortcut(event, { selector, doc })).toBe(false);
      expect(click).not.toHaveBeenCalled();
    });
  });

  describe('attachAdvanceShortcutListener', () => {
    it('triggers on Ctrl+Enter, ignores Escape and Tab, and detaches cleanly', () => {
      const click = vi.fn();
      const doc = makeDoc({ target: { click } });
      const fake = makeWindow();
      const detach = advanceMod.attachAdvanceShortcutListener(fake.win, {
        selector: '[data-testid="import-next"]',
        doc,
      });

      expect(fake.listeners).toHaveLength(1);
      fake.dispatch(keyEvent({ key: 'Escape' }));
      fake.dispatch(keyEvent({ key: 'Tab' }));
      expect(click).not.toHaveBeenCalled();

      fake.dispatch(keyEvent({ key: 'Enter', ctrlKey: true }));
      expect(click).toHaveBeenCalledTimes(1);

      detach();
      expect(fake.listeners).toHaveLength(0);
      fake.dispatch(keyEvent({ key: 'Enter', ctrlKey: true }));
      expect(click).toHaveBeenCalledTimes(1);
    });
  });

  describe('each step names its primary button', () => {
    it('maps the import screens to the same buttons a click would hit', () => {
      expect(importFlowMod.importAdvanceSelector('type')).toBe(
        '[data-testid="import-type-next"]',
      );
      expect(importFlowMod.importAdvanceSelector('context')).toBe('[data-testid="import-next"]');
      expect(importFlowMod.importAdvanceSelector('source')).toBe('[data-testid="import-next"]');
      expect(importFlowMod.importAdvanceSelector('raws')).toBe(
        '[data-testid="import-raws-confirm"]',
      );
      expect(importFlowMod.importAdvanceSelector('summary')).toBe(
        '[data-testid="import-confirm"]',
      );
      expect(importFlowMod.importAdvanceSelector('copy')).toBeNull();
      expect(importFlowMod.importAdvanceSelector('awaiting-edits')).toBeNull();
    });

    it('maps the wizard passes to their Continue / Review / Commit buttons', () => {
      expect(wizardMod.ingestAdvanceSelector('classify')).toBe(
        '[data-testid="ingest-classify-continue-btn"]',
      );
      expect(wizardMod.ingestAdvanceSelector('describe')).toBe(
        '[data-testid="ingest-review-summary-btn"]',
      );
      expect(wizardMod.ingestAdvanceSelector('summary')).toBe('[data-testid="import-commit"]');
      expect(wizardMod.ingestAdvanceSelector('prestage')).toBeNull();
    });
  });

  describe('import context step', () => {
    const defaults = {
      artistName: '',
      displayName: '',
      city: '',
      country: '',
      creditTemplate: '',
      untitledWord: 'untitled',
      defaultMedium: '',
      defaultCopyright: '',
    };

    function renderStudio(initialName: string): string {
      return renderToStaticMarkup(
        React.createElement(stepContextMod.StepContext, {
          branch: 'studio',
          initialName,
          initialContext: null,
          defaults,
          onNext: () => {},
          busy: false,
          error: null,
        }),
      );
    }

    it('renders the same enabled Continue that Ctrl+Enter will click once a name is typed', () => {
      const tag = buttonTag(renderStudio('autumn-studio'), 'import-next');
      expect(tag).toContain('data-testid="import-next"');
      expect(isDisabled(tag)).toBe(false);
    });

    it('has a disabled Continue while the required name is empty, so the shortcut does nothing', () => {
      const tag = buttonTag(renderStudio('   '), 'import-next');
      expect(tag).toContain('data-testid="import-next"');
      expect(isDisabled(tag)).toBe(true);
    });
  });
});
