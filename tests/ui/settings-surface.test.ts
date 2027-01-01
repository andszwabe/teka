import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import type { ExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import type { PastImport } from '../../src/shared/import-session';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type {
  ProfileCreditFields,
  ProfileCreditFieldsInput,
} from '../../src/shared/credit';
import type { SaveVaultNameInput, SaveVaultNameResult } from '../../src/shared/ipc';
import type { VaultNameParts } from '../../src/shared/profile';
import { CONFIGURABLE_REQUIRED_FIELDS } from '../../src/shared/required-fields';
import type { VaultLanguages } from '../../src/shared/title-languages';
import type {
  AppSettings,
  ArtistProfile,
  UserProfile,
  VaultState,
} from '../../src/shared/types';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

type SettingsTabId = 'you' | 'vault' | 'import' | 'display' | 'advanced';

interface SettingsTabDefinition {
  id: SettingsTabId;
  label: string;
}

type SettingsSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

interface SettingsSaveFeedback {
  status: SettingsSaveStatus;
  message: string | null;
}

interface PersistSettingsFormInput {
  userProfile: UserProfile;
  identityLocked: boolean;
  vaultState: VaultState;
  vaultDrafts: Record<string, { label: string }>;
  profile: ArtistProfile;
  defaultTypeText: string;
  settings: AppSettings;
  vaultLanguages?: VaultLanguages;
  expectedVaultId?: string | null;
  saveUserProfile: (profile: UserProfile) => Promise<UserProfile>;
  saveVaultLanguages?: (
    languages: VaultLanguages,
    expectedVaultId?: string | null,
  ) => Promise<VaultLanguages>;
  onUpdateVault: (
    vaultId: string,
    patch: { label?: string; artistName?: string | null },
  ) => Promise<void>;
  saveArtistProfile: (
    profile: ArtistProfile,
    expectedVaultId?: string | null,
  ) => Promise<ArtistProfile>;
  saveAppSettings: (settings: AppSettings) => Promise<AppSettings>;
}

interface PersistSettingsFormResult {
  userProfile: UserProfile;
  userProfileSaved: boolean;
  profile: ArtistProfile;
  settings: AppSettings;
  vaultLanguages?: VaultLanguages;
}

interface SettingsDrawerInitialData {
  userProfile: UserProfile;
  profile: ArtistProfile;
  settings: AppSettings;
  prefsPath?: string;
  activeTab?: SettingsTabId;
  saveFeedback?: SettingsSaveFeedback;
  identityLocked?: boolean;
  mainLanguage?: string;
  secondLanguage?: string | null;
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface SettingsDrawerModule {
  SettingsDrawer: React.FC<{
    onClose: () => void;
    onSettingsSaved: (settings: AppSettings) => void;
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
    vaultNameParts?: VaultNameParts;
    vaultBirthDate?: string;
    onSaveVaultName?: (input: SaveVaultNameInput) => Promise<SaveVaultNameResult>;
  }>;
  settingsNameProblem: (input: {
    userProfile: UserProfile;
    vaultName?: VaultNameParts | null;
  }) => string | null;
  getRequiredFieldTooltip: (key: string, label: string) => string;
  formatDefaultCopyrightExample: (artistName?: string | null, year?: number) => string;
  normalizeSingleDefaultArtworkType: (raw: string | null | undefined) => string;
  toSingleDefaultArtworkTypes: (
    input: string | readonly string[] | null | undefined,
  ) => string[];
  SETTINGS_FIELD_TOOLTIPS: Readonly<Record<string, string>>;
  SETTINGS_TABS: readonly SettingsTabDefinition[];
  DEFAULT_SETTINGS_TAB: SettingsTabId;
  INITIAL_SAVE_FEEDBACK: SettingsSaveFeedback;
  transitionSaveFeedback: (
    event: 'start' | 'success' | 'dirty' | 'error',
    errorMessage?: string,
  ) => SettingsSaveFeedback;
  isIdentityLocked: (
    userProfile: UserProfile | null | undefined,
    vaultCount: number,
    override?: boolean,
  ) => boolean;
  persistSettingsForm: (input: PersistSettingsFormInput) => Promise<PersistSettingsFormResult>;
  migrateProfileCreditFields: (input?: ProfileCreditFieldsInput | null) => ProfileCreditFields;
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

function makeInitialData(
  overrides: {
    userProfile?: Partial<UserProfile>;
    profile?: Partial<ArtistProfile>;
    settings?: Partial<AppSettings>;
    prefsPath?: string;
    activeTab?: SettingsTabId;
    saveFeedback?: SettingsSaveFeedback;
    identityLocked?: boolean;
    mainLanguage?: string;
    secondLanguage?: string | null;
  } = {},
): SettingsDrawerInitialData {
  return {
    userProfile: {
      displayName: 'Galeria Test',
      role: 'gallerist',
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
    prefsPath: overrides.prefsPath ?? '/home/test/.config/teka/preferences.json',
    ...(overrides.activeTab !== undefined ? { activeTab: overrides.activeTab } : {}),
    ...(overrides.saveFeedback !== undefined ? { saveFeedback: overrides.saveFeedback } : {}),
    ...(overrides.identityLocked !== undefined ? { identityLocked: overrides.identityLocked } : {}),
    ...(overrides.mainLanguage !== undefined ? { mainLanguage: overrides.mainLanguage } : {}),
    ...(overrides.secondLanguage !== undefined
      ? { secondLanguage: overrides.secondLanguage }
      : {}),
  };
}

function extractOpeningTags(html: string, tagName: string): string[] {
  return html.match(new RegExp(`<${tagName}\\b[^>]*>`, 'gi')) ?? [];
}

function getAttr(tag: string, attrName: string): string | null {
  const match = tag.match(new RegExp(`\\b${attrName}="([^"]*)"`, 'i'));
  return match ? match[1] : null;
}

interface ErrorBoundaryModule {
  ErrorBoundary: React.ComponentType<{ children: React.ReactNode }>;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

type DomEventListener = (event: FakeEvent) => void;

class FakeEvent {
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

class FakeEventTarget {
  private readonly _listeners = new Map<string, Set<DomEventListener>>();

  addEventListener(
    type: string,
    listener: DomEventListener,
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
    listener: DomEventListener,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const key = `${type}:${capture ? '1' : '0'}`;
    this._listeners.get(key)?.delete(listener);
  }

  _listenersFor(type: string, capture: boolean): DomEventListener[] {
    return [...(this._listeners.get(`${type}:${capture ? '1' : '0'}`) ?? [])];
  }

  dispatchEvent(event: FakeEvent): boolean {
    event.target ??= this;
    const path = buildEventPath(this);
    for (const node of path) {
      if (event._stopped) break;
      event.currentTarget = node;
      for (const fn of node._listenersFor(event.type, true)) {
        fn.call(node, event);
        if (event._immediateStopped) break;
      }
    }
    for (const node of [...path].reverse()) {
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

class FakeNode extends FakeEventTarget {
  readonly nodeType: number;
  readonly nodeName: string;
  ownerDocument: FakeDocument | null;
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  nodeValue: string | null = null;

  constructor(nodeType: number, nodeName: string, ownerDocument: FakeDocument | null) {
    super();
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): FakeNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }

  get previousSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
  }

  appendChild(child: FakeNode): FakeNode {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore(child: FakeNode, before: FakeNode | null): FakeNode {
    if (!before) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(before);
    child.parentNode = this;
    if (idx < 0) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
    return child;
  }

  removeChild(child: FakeNode): FakeNode {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  contains(node: FakeNode | null): boolean {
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

function buildEventPath(start: FakeEventTarget): FakeEventTarget[] {
  const path: FakeEventTarget[] = [];
  let cur: FakeEventTarget | null = start;
  const g = globalThis as unknown as { document?: FakeDocument; window?: FakeWindow };
  while (cur) {
    path.unshift(cur);
    if (cur instanceof FakeNode) {
      cur = cur.parentNode ?? (cur === g.document ? (g.window ?? null) : null);
    } else {
      cur = null;
    }
  }
  return path;
}

function matchesSelector(el: FakeElement, selector: string): boolean {
  const attrMatch = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/);
  if (attrMatch) {
    return el.getAttribute(attrMatch[1]) === attrMatch[2];
  }
  return el.tagName.toLowerCase() === selector.toLowerCase();
}

class FakeElement extends FakeNode {
  readonly tagName: string;
  readonly namespaceURI = 'http://www.w3.org/1999/xhtml';
  private readonly _attrs = new Map<string, string>();
  readonly style: Record<string, string> & {
    setProperty: (k: string, v: string) => void;
    removeProperty: (k: string) => void;
  };
  private _value = '';
  defaultValue = '';
  checked = false;
  defaultChecked = false;
  disabled = false;
  readOnly = false;
  selected = false;
  multiple = false;
  type = '';
  tabIndex = 0;

  constructor(tag: string, ownerDocument: FakeDocument) {
    super(1, tag.toUpperCase(), ownerDocument);
    this.tagName = tag.toUpperCase();
    if (this.tagName === 'INPUT') {
      this.type = 'text';
    }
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

  get children(): FakeElement[] {
    return this.childNodes.filter((n): n is FakeElement => n instanceof FakeElement);
  }

  get options(): FakeElement[] {
    return this.querySelectorAll('option');
  }

  setAttribute(name: string, value: string): void {
    const str = String(value);
    const key = name.toLowerCase();
    this._attrs.set(key, str);
    if (key === 'value') this._value = str;
    if (key === 'type') this.type = str;
  }

  getAttribute(name: string): string | null {
    const key = name.toLowerCase();
    return this._attrs.has(key) ? (this._attrs.get(key) ?? null) : null;
  }

  removeAttribute(name: string): void {
    this._attrs.delete(name.toLowerCase());
  }

  hasAttribute(name: string): boolean {
    return this._attrs.has(name.toLowerCase());
  }

  get className(): string {
    return this.getAttribute('class') ?? '';
  }

  set className(v: string) {
    this.setAttribute('class', v);
  }

  get id(): string {
    return this.getAttribute('id') ?? '';
  }

  set id(v: string) {
    this.setAttribute('id', v);
  }

  focus(): void {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
  }

  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  select(): void {}

  attachEvent(): void {}

  detachEvent(): void {}

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeNode): void => {
      for (const child of node.childNodes) {
        if (child instanceof FakeElement) {
          if (matchesSelector(child, selector)) out.push(child);
          visit(child);
        }
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  click(): void {
    this.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }));
  }
}

class FakeIFrameElement extends FakeElement {}

class FakeDocument extends FakeNode {
  readonly documentElement: FakeElement;
  readonly head: FakeElement;
  readonly body: FakeElement;
  activeElement: FakeElement;
  defaultView: FakeWindow | null = null;

  constructor() {
    super(9, '#document', null);
    this.ownerDocument = this;
    this.documentElement = new FakeElement('html', this);
    this.head = new FakeElement('head', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  createTextNode(text: string): FakeNode {
    const node = new FakeNode(3, '#text', this);
    node.nodeValue = String(text);
    return node;
  }

  createComment(text: string): FakeNode {
    const node = new FakeNode(8, '#comment', this);
    node.nodeValue = String(text);
    return node;
  }

  createDocumentFragment(): FakeNode {
    return new FakeNode(11, '#document-fragment', this);
  }

  querySelector(selector: string): FakeElement | null {
    return this.documentElement.querySelector(selector);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

class FakeWindow extends FakeEventTarget {
  readonly document: FakeDocument;
  readonly window: FakeWindow;
  readonly Node = FakeNode;
  readonly Element = FakeElement;
  readonly HTMLElement = FakeElement;
  readonly HTMLInputElement = FakeElement;
  readonly HTMLIFrameElement = FakeIFrameElement;
  readonly Event = FakeEvent;
  readonly KeyboardEvent = FakeEvent;
  readonly MouseEvent = FakeEvent;
  teka?: Record<string, unknown>;

  getSelection() {
    return {
      rangeCount: 0,
      removeAllRanges: () => {},
      toString: () => '',
      anchorNode: null,
      anchorOffset: 0,
      focusNode: null,
      focusOffset: 0,
    };
  }

  constructor(document: FakeDocument) {
    super();
    this.document = document;
    this.window = this;
    document.defaultView = this;
  }
}

function installDomHarness(tekaBridge?: Record<string, unknown>): {
  win: FakeWindow;
  doc: FakeDocument;
  container: FakeElement;
  cleanup: () => void;
} {
  const doc = new FakeDocument();
  const win = new FakeWindow(doc);
  if (tekaBridge) {
    win.teka = tekaBridge;
  }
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
  g.Node = FakeNode;
  g.Element = FakeElement;
  g.HTMLElement = FakeElement;
  g.HTMLInputElement = FakeElement;
  g.HTMLIFrameElement = FakeIFrameElement;
  g.Event = FakeEvent;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  return {
    win,
    doc,
    container,
    cleanup: () => {
      for (const key of keys) {
        const prev = saved.get(key);
        if (prev?.had) {
          g[key] = prev.value;
        } else {
          delete g[key];
        }
      }
    },
  };
}

describe('SettingsDrawer surface & defaults', () => {
  let server: ViteDevServer;
  let settingsDrawerMod: SettingsDrawerModule;
  let errorBoundaryMod: ErrorBoundaryModule;
  const globalWithWindow = globalThis as unknown as { window?: unknown };
  const hadOwnWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const originalWindow = globalWithWindow.window;

  function stubWindowForSsr(): void {
    globalWithWindow.window = {};
  }

  function renderDrawer(
    initialData: SettingsDrawerInitialData,
    vaultState: VaultState = makeVaultState(),
    identityLocked?: boolean,
  ): string {
    stubWindowForSsr();
    return renderToStaticMarkup(
      React.createElement(settingsDrawerMod.SettingsDrawer, {
        onClose: () => {},
        onSettingsSaved: () => {},
        onUserProfileSaved: () => {},
        vaultState,
        onAddVault: () => {},
        onSwitchVault: () => {},
        onUpdateVault: async () => {},
        onRemoveVault: async () => {},
        initialData,
        ...(typeof identityLocked === 'boolean' ? { identityLocked } : {}),
      }),
    );
  }

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    settingsDrawerMod = (await server.ssrLoadModule(
      '/src/renderer/components/SettingsDrawer.tsx',
    )) as unknown as SettingsDrawerModule;
    errorBoundaryMod = (await server.ssrLoadModule(
      '/src/renderer/components/ErrorBoundary.tsx',
    )) as unknown as ErrorBoundaryModule;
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

  it('shows the import folder of the open vault, read-only and always inside it (D-95)', () => {
    const input = extractOpeningTags(renderDrawer(makeInitialData()), 'input').find((tag) =>
      tag.includes('data-testid="settings-session-root-path"'),
    );
    expect(input).toMatch(/value="[^"]+\/imports"/);
    expect(input).toMatch(/readonly/i);
  });

  it('marks a vault that is not at its folder as missing and offers Locate (D-164)', () => {
    const there = { id: 'there', path: '/vaults/there', label: 'there', artistName: null };
    const gone = { id: 'gone', path: '/vaults/gone', label: 'gone', artistName: null };
    const listed = (missing: boolean): VaultState => ({
      vaults: [there, missing ? { ...gone, missing: true } : gone],
      activeVaultId: 'there',
    });
    const html = renderDrawer(makeInitialData(), listed(true));
    expect(html.match(/data-testid="settings-vault-missing"/g)).toHaveLength(1);
    expect(html.match(/data-testid="settings-vault-locate"/g)).toHaveLength(1);
    expect(html).not.toContain('Set active');
    expect(renderDrawer(makeInitialData(), listed(false))).toContain('Set active');
  });

  it('shows a partial past import with its totals, reason, failures and unreadable reports', async () => {
    const { PastImportRow } = (await server.ssrLoadModule(
      '/src/renderer/components/SettingsDiagnostics.tsx',
    )) as unknown as { PastImportRow: React.FC<{ entry: PastImport }> };
    const entry: PastImport = {
      id: 's1',
      folderName: 'import_example-gallery_show_2026-01-02',
      branch: 'event',
      stage: 'describe',
      createdAt: '2026-01-01T10:00:00.000Z',
      archivedShots: 3,
      reports: [
        {
          fileName: 'import-report.json',
          generatedAt: '2026-01-02T10:00:00.000Z',
          filesWritten: 4,
          committedShots: 3,
          remainingShots: 1,
          partial: true,
          stoppedReason: 'The disk is full.',
          failedCards: [{ cardId: 'c4', baseName: 'shot-004', reason: 'Not enough space.' }],
          warnings: ['No year on one work.'],
        },
      ],
      unreadableReports: ['import-report.previous-01.json'],
    };
    const html = renderToStaticMarkup(React.createElement(PastImportRow, { entry }));
    expect(html).toContain('2026-01-02');
    expect(html).toContain('4 files · 3 shots · Partial · 1 failed · 1 warning · 1 unreadable report');
    expect(html).toContain('Stopped: The disk is full.');
    expect(html).toContain('shot-004 — Not enough space.');
    expect(html).toContain('import-report.previous-01.json could not be read.');
  });

  it('adds non-empty hover tooltips on every settings field, checkbox, wrapper, and role button', () => {
    const html = renderDrawer(makeInitialData());

    const labels = extractOpeningTags(html, 'label');
    expect(labels.length).toBeGreaterThan(0);
    for (const tag of labels) {
      const title = getAttr(tag, 'title');
      expect(title, `Expected non-empty title on ${tag}`).toBeTruthy();
      expect(title!.trim().length).toBeGreaterThan(0);
    }

    const selects = extractOpeningTags(html, 'select');
    expect(selects.length).toBeGreaterThan(0);
    for (const tag of selects) {
      const title = getAttr(tag, 'title');
      expect(title, `Expected non-empty title on ${tag}`).toBeTruthy();
      expect(title!.trim().length).toBeGreaterThan(0);
    }

    const inputs = extractOpeningTags(html, 'input');
    const checkboxes = inputs.filter((tag) => getAttr(tag, 'type') === 'checkbox');
    // Including "Install updates automatically" and "Check for updates on startup".
    expect(checkboxes).toHaveLength(3 + CONFIGURABLE_REQUIRED_FIELDS.length + 2);
    for (const tag of checkboxes) {
      const title = getAttr(tag, 'title');
      expect(title, `Expected non-empty title on checkbox ${tag}`).toBeTruthy();
      expect(title!.trim().length).toBeGreaterThan(0);
    }

    const nonComboboxInputs = inputs.filter((tag) => {
      const testId = getAttr(tag, 'data-testid');
      return (
        testId !== 'settings-default-media-input' && testId !== 'settings-default-types-input'
      );
    });
    expect(nonComboboxInputs.length).toBeGreaterThan(0);
    for (const tag of nonComboboxInputs) {
      const title = getAttr(tag, 'title');
      expect(title, `Expected non-empty title on input ${tag}`).toBeTruthy();
      expect(title!.trim().length).toBeGreaterThan(0);
    }

    const defaultMediumWrapper = html.match(/<div\b[^>]*><span[^>]*>Default Medium<\/span>/i);
    expect(defaultMediumWrapper).not.toBeNull();
    const defaultMediumTitle = getAttr(defaultMediumWrapper![0], 'title');
    expect(defaultMediumTitle).toBeTruthy();
    expect(defaultMediumTitle!.trim().length).toBeGreaterThan(0);

    const defaultTypesWrapper = html.match(
      /<div\b[^>]*data-testid="settings-default-types"[^>]*>/i,
    );
    expect(defaultTypesWrapper).not.toBeNull();
    const defaultTypesTitle = getAttr(defaultTypesWrapper![0], 'title');
    expect(defaultTypesTitle).toBeTruthy();
    expect(defaultTypesTitle!.trim().length).toBeGreaterThan(0);

    const preFirstRunHtml = renderDrawer(
      makeInitialData({
        userProfile: { displayName: '', role: 'artist' },
      }),
      { vaults: [], activeVaultId: null },
    );
    for (const roleTestId of ['profile-role-artist', 'profile-role-gallerist']) {
      const btnMatch = preFirstRunHtml.match(
        new RegExp(`<button\\b[^>]*data-testid="${roleTestId}"[^>]*>`, 'i'),
      );
      expect(btnMatch, `Missing button ${roleTestId}`).not.toBeNull();
      const title = getAttr(btnMatch![0], 'title');
      expect(title, `Expected non-empty title on ${roleTestId}`).toBeTruthy();
      expect(title!.trim().length).toBeGreaterThan(0);
    }

    for (const field of CONFIGURABLE_REQUIRED_FIELDS) {
      const tooltip = settingsDrawerMod.getRequiredFieldTooltip(field.key, field.label);
      expect(tooltip.trim().length, `Missing tooltip for ${field.key}`).toBeGreaterThan(0);
    }
  });

  it('offers the Interface scale beside Date Format, with the current value and the grid caveat (D-145)', () => {
    const html = renderDrawer(makeInitialData({ settings: { interfaceScale: 1.2 } }));

    const dateFormatIdx = html.indexOf('data-testid="settings-date-format"');
    const scaleIdx = html.indexOf('data-testid="settings-interface-scale"');
    expect(dateFormatIdx).toBeGreaterThan(-1);
    expect(scaleIdx).toBeGreaterThan(dateFormatIdx);
    expect(html).toMatch(/data-testid="settings-interface-scale-value"[^>]*>120%</);
    expect(html.replace(/&#x27;/g, "'")).toContain(
      "This changes the app's own text and controls, not the pictures in the grid.",
    );
    for (const percent of [80, 90, 100, 110, 120, 130, 140]) {
      expect(html).toContain(`data-testid="settings-interface-scale-${percent}"`);
    }
    expect(html).not.toContain('data-testid="settings-interface-scale-150"');

    // The default arrives as 100% when the stored settings have no value.
    const defaultHtml = renderDrawer(makeInitialData());
    expect(defaultHtml).toMatch(/data-testid="settings-interface-scale-value"[^>]*>100%</);
  });

  it('normalizes and renders Default Artwork Type as a single value', () => {
    const { normalizeSingleDefaultArtworkType, toSingleDefaultArtworkTypes } = settingsDrawerMod;

    expect(normalizeSingleDefaultArtworkType('')).toBe('');
    expect(normalizeSingleDefaultArtworkType('   ')).toBe('');
    expect(normalizeSingleDefaultArtworkType(null)).toBe('');
    expect(normalizeSingleDefaultArtworkType(undefined)).toBe('');
    expect(normalizeSingleDefaultArtworkType('Work on paper')).toBe('work_on_paper');
    expect(normalizeSingleDefaultArtworkType('painting')).toBe('painting');
    expect(normalizeSingleDefaultArtworkType('painting; sculpture')).toBe('painting');
    expect(normalizeSingleDefaultArtworkType('Tapestry')).toBe('Tapestry');

    expect(toSingleDefaultArtworkTypes('')).toEqual([]);
    expect(toSingleDefaultArtworkTypes('   ')).toEqual([]);
    expect(toSingleDefaultArtworkTypes(null)).toEqual([]);
    expect(toSingleDefaultArtworkTypes(undefined)).toEqual([]);
    expect(toSingleDefaultArtworkTypes('Work on paper')).toEqual(['work_on_paper']);
    expect(toSingleDefaultArtworkTypes('painting')).toEqual(['painting']);
    expect(toSingleDefaultArtworkTypes('painting; sculpture')).toEqual(['painting']);
    expect(toSingleDefaultArtworkTypes(['work_on_paper', 'painting'])).toEqual(['work_on_paper']);
    expect(toSingleDefaultArtworkTypes(['', 'Tapestry'])).toEqual(['Tapestry']);

    const html = renderDrawer(
      makeInitialData({
        profile: {
          defaultTypes: ['work_on_paper', 'painting'],
        },
      }),
    );

    expect(html).not.toContain('settings-default-types-chip');
    const typeInputMatch = html.match(
      /<input\b[^>]*data-testid="settings-default-types-input"[^>]*>/i,
    );
    expect(typeInputMatch).not.toBeNull();
    const inputValue = getAttr(typeInputMatch![0], 'value');
    expect(inputValue).toBe('Work on paper');
    expect(inputValue).not.toContain('Painting');
  });

  it('keeps Default Copyright blank and renders a concrete example', () => {
    const { formatDefaultCopyrightExample } = settingsDrawerMod;

    expect(formatDefaultCopyrightExample('', 2026)).toBe('© Anna Kowalska, 2026');
    expect(formatDefaultCopyrightExample('Marek Zieliński', 2026)).toBe(
      '© Marek Zieliński, 2026',
    );

    const blankArtistHtml = renderDrawer(
      makeInitialData({
        profile: {
          artistName: '',
          defaultCopyright: '',
        },
      }),
    );

    const blankInputMatch = blankArtistHtml.match(
      /<input\b[^>]*data-testid="settings-default-copyright"[^>]*>/i,
    );
    expect(blankInputMatch).not.toBeNull();
    expect(getAttr(blankInputMatch![0], 'value')).toBe('');
    const placeholder = getAttr(blankInputMatch![0], 'placeholder');
    expect(placeholder).toMatch(/© .+,\s*\d{4}/);
    expect(placeholder).not.toContain('{');
    expect(placeholder).not.toContain('}');

    const blankExampleMatch = blankArtistHtml.match(
      /<span\b[^>]*data-testid="settings-default-copyright-example"[^>]*>([\s\S]*?)<\/span>/i,
    );
    expect(blankExampleMatch).not.toBeNull();
    expect(blankExampleMatch![1]).toMatch(/© Anna Kowalska,\s*\d{4}/);
    expect(blankExampleMatch![1]).not.toContain('{');
    expect(blankExampleMatch![1]).not.toContain('}');

    const namedArtistHtml = renderDrawer(
      makeInitialData({
        profile: {
          artistName: 'Marek Zieliński',
          defaultCopyright: '',
        },
      }),
    );

    const namedInputMatch = namedArtistHtml.match(
      /<input\b[^>]*data-testid="settings-default-copyright"[^>]*>/i,
    );
    expect(namedInputMatch).not.toBeNull();
    expect(getAttr(namedInputMatch![0], 'value')).toBe('');

    const namedExampleMatch = namedArtistHtml.match(
      /<span\b[^>]*data-testid="settings-default-copyright-example"[^>]*>([\s\S]*?)<\/span>/i,
    );
    expect(namedExampleMatch).not.toBeNull();
    expect(namedExampleMatch![1]).toContain('© Marek Zieliński,');
  });

  it('no longer offers "Photographer (camera)" in Settings but keeps "Credit line (as published)" and loads a legacy photographer key', () => {
    const html = renderDrawer(
      makeInitialData({
        profile: {
          defaultPhotographer: 'Jan Kowalski',
          defaultCreditLine: '© Anna Test, courtesy of Galeria X',
        },
      }),
    );

    expect(html).not.toContain('Photographer (camera)');
    expect(html).toContain('Credit line (as published)');
    expect(html).not.toContain('settings-default-photographer');
    expect(html).not.toContain('Default Photo Credit Template');
    expect(html).not.toContain('settings-credit-template');
    expect('defaultPhotographer' in settingsDrawerMod.SETTINGS_FIELD_TOOLTIPS).toBe(false);

    const creditLineMatch = html.match(
      /<input\b[^>]*data-testid="settings-credit-line"[^>]*>/i,
    );
    expect(creditLineMatch).not.toBeNull();
    expect(getAttr(creditLineMatch![0], 'value')).toBe('© Anna Test, courtesy of Galeria X');
    expect(getAttr(creditLineMatch![0], 'title')).toBe(
      settingsDrawerMod.SETTINGS_FIELD_TOOLTIPS.defaultCreditLine,
    );
  });

  it('migrates legacy defaultCreditTemplate once without dropping it and respects explicit defaultCreditLine', () => {
    const { migrateProfileCreditFields } = settingsDrawerMod;

    expect(migrateProfileCreditFields(undefined)).toEqual({
      defaultPhotographer: '',
      defaultCreditLine: '© {artist}',
      migratedFromLegacy: false,
    });

    expect(
      migrateProfileCreditFields({
        defaultCreditTemplate: '© Studio Legacy',
      }),
    ).toEqual({
      defaultPhotographer: '',
      defaultCreditLine: '© Studio Legacy',
      migratedFromLegacy: true,
    });

    expect(
      migrateProfileCreditFields({
        defaultCreditTemplate: '',
      }),
    ).toEqual({
      defaultPhotographer: '',
      defaultCreditLine: '',
      migratedFromLegacy: true,
    });

    expect(
      migrateProfileCreditFields({
        defaultPhotographer: 'Jan Kowalski',
        defaultCreditLine: '© New Credit',
        defaultCreditTemplate: '© Legacy Credit',
      }),
    ).toEqual({
      defaultPhotographer: 'Jan Kowalski',
      defaultCreditLine: '© New Credit',
      migratedFromLegacy: false,
    });

    expect(
      migrateProfileCreditFields({
        defaultPhotographer: 'Jan Kowalski',
        defaultCreditLine: '',
        defaultCreditTemplate: '© Legacy Credit',
      }),
    ).toEqual({
      defaultPhotographer: 'Jan Kowalski',
      defaultCreditLine: '',
      migratedFromLegacy: false,
    });

    const legacyHtml = renderDrawer(
      makeInitialData({
        profile: {
          defaultCreditTemplate: '© Studio Legacy',
        },
      }),
    );
    expect(legacyHtml).not.toContain('settings-default-photographer');
    const legacyCreditMatch = legacyHtml.match(
      /<input\b[^>]*data-testid="settings-credit-line"[^>]*>/i,
    );
    expect(legacyCreditMatch).not.toBeNull();
    expect(getAttr(legacyCreditMatch![0], 'value')).toBe('© Studio Legacy');

    const migratedHtml = renderDrawer(
      makeInitialData({
        profile: {
          defaultPhotographer: 'Jan Kowalski',
          defaultCreditLine: '',
          defaultCreditTemplate: '© Old',
        },
      }),
    );
    expect(migratedHtml).not.toContain('settings-default-photographer');
    const migratedCreditMatch = migratedHtml.match(
      /<input\b[^>]*data-testid="settings-credit-line"[^>]*>/i,
    );
    expect(migratedCreditMatch).not.toBeNull();
    expect(getAttr(migratedCreditMatch![0], 'value')).toBe('');
  });

  it('ArchiveService migrates legacy defaultCreditTemplate once on read and stores photographer and credit line separately', async () => {
    const tmpRoot = createTempDir('teka-settings-credit-mig-');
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
            defaultMedium: 'oil on canvas',
            defaultCreditTemplate: '© Studio Legacy',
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

    const stubExiftool = { close: async () => {} } as unknown as ExifToolEngine;
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, stubExiftool);
    try {
      const firstRead = svc.getArtistProfile();
      expect(firstRead.defaultPhotographer).toBe('');
      expect(firstRead.defaultCreditLine).toBe('© Studio Legacy');

      const storedAfterFirstRead = JSON.parse(fs.readFileSync(prefsPath, 'utf8')) as {
        artistProfile: Record<string, unknown>;
      };
      expect(storedAfterFirstRead.artistProfile.defaultPhotographer).toBe('');
      expect(storedAfterFirstRead.artistProfile.defaultCreditLine).toBe('© Studio Legacy');
      expect(storedAfterFirstRead.artistProfile.defaultCreditTemplate).toBe('© Studio Legacy');

      storedAfterFirstRead.artistProfile.defaultCreditTemplate = '© Stale';
      fs.writeFileSync(prefsPath, JSON.stringify(storedAfterFirstRead, null, 2), 'utf8');

      const secondRead = svc.getArtistProfile();
      expect(secondRead.defaultCreditLine).toBe('© Studio Legacy');

      svc.saveArtistProfile({
        ...secondRead,
        defaultPhotographer: '  Jan Kowalski  ',
        defaultCreditLine: '© Anna Test, courtesy of {venue}',
      });
    } finally {
      await svc.close();
    }

    const svcReloaded = new ArchiveService(platform, stubExiftool);
    try {
      const reloaded = svcReloaded.getArtistProfile();
      expect(reloaded.defaultPhotographer).toBe('Jan Kowalski');
      expect(reloaded.defaultCreditLine).toBe('© Anna Test, courtesy of {venue}');

      svcReloaded.saveArtistProfile({
        ...reloaded,
        defaultCreditLine: '',
      });
    } finally {
      await svcReloaded.close();
    }

    const svcEmptyCredit = new ArchiveService(platform, stubExiftool);
    try {
      const reloadedEmpty = svcEmptyCredit.getArtistProfile();
      expect(reloadedEmpty.defaultPhotographer).toBe('Jan Kowalski');
      expect(reloadedEmpty.defaultCreditLine).toBe('');
    } finally {
      await svcEmptyCredit.close();
      cleanupTempDir(tmpRoot);
    }
  });

  it('renders a visible "Saved" indicator in the fixed footer next to Save Settings without scrolling (N-7)', () => {
    const { INITIAL_SAVE_FEEDBACK, transitionSaveFeedback } = settingsDrawerMod;

    expect(INITIAL_SAVE_FEEDBACK).toEqual({ status: 'idle', message: null });
    expect(transitionSaveFeedback('start')).toEqual({ status: 'saving', message: 'Saving…' });
    expect(transitionSaveFeedback('success')).toEqual({ status: 'saved', message: 'Saved' });
    expect(transitionSaveFeedback('dirty')).toEqual({ status: 'idle', message: null });
    expect(transitionSaveFeedback('error', 'Disk full')).toEqual({
      status: 'error',
      message: 'Disk full',
    });
    expect(transitionSaveFeedback('error')).toEqual({
      status: 'error',
      message: 'Failed to save settings.',
    });

    const savedHtml = renderDrawer(
      makeInitialData({
        saveFeedback: { status: 'saved', message: 'Saved' },
      }),
    );

    const headerEndIdx = savedHtml.indexOf('Close</button>');
    const tablistIdx = savedHtml.indexOf('data-testid="settings-tablist"');
    expect(headerEndIdx).toBeGreaterThan(-1);
    expect(tablistIdx).toBeGreaterThan(headerEndIdx);
    const headerMarkup = savedHtml.slice(0, tablistIdx);
    expect(headerMarkup).not.toContain('Your settings are saved');
    expect(headerMarkup).not.toContain('data-testid="settings-save-status"');

    const footerIdx = savedHtml.indexOf('data-testid="settings-modal-footer"');
    const scrollablePanelIdx = savedHtml.indexOf('data-testid="settings-tabpanel"');
    expect(scrollablePanelIdx).toBeGreaterThan(-1);
    expect(footerIdx).toBeGreaterThan(scrollablePanelIdx);

    const footerTagMatch = savedHtml.match(
      /<div\b[^>]*data-testid="settings-modal-footer"[^>]*>/i,
    );
    expect(footerTagMatch).not.toBeNull();
    expect(getAttr(footerTagMatch![0], 'class') ?? '').toContain('shrink-0');

    const footerMarkup = savedHtml.slice(footerIdx);
    const statusMatch = footerMarkup.match(
      /<span\b[^>]*data-testid="settings-save-status"[^>]*>([\s\S]*?)<\/span>/i,
    );
    expect(statusMatch).not.toBeNull();
    expect(getAttr(statusMatch![0], 'role')).toBe('status');
    expect(getAttr(statusMatch![0], 'aria-live')).toBe('polite');
    expect(getAttr(statusMatch![0], 'data-save-status')).toBe('saved');
    expect(statusMatch![1]).toBe('Saved');

    const statusPos = footerMarkup.indexOf('data-testid="settings-save-status"');
    const saveBtnPos = footerMarkup.indexOf('data-testid="settings-save-btn"');
    expect(statusPos).toBeGreaterThan(-1);
    expect(saveBtnPos).toBeGreaterThan(statusPos);

    const savedBtnMatch = footerMarkup.match(
      /<button\b[^>]*data-testid="settings-save-btn"[^>]*>/i,
    );
    expect(savedBtnMatch).not.toBeNull();
    expect(getAttr(savedBtnMatch![0], 'data-save-state')).toBe('saved');
    expect(getAttr(savedBtnMatch![0], 'style')).toContain('background-color:var(--btn-success-bg)');

    const savingHtml = renderDrawer(
      makeInitialData({
        saveFeedback: { status: 'saving', message: 'Saving…' },
      }),
    );
    const savingStatusMatch = savingHtml.match(
      /<span\b[^>]*data-testid="settings-save-status"[^>]*>([\s\S]*?)<\/span>/i,
    );
    expect(savingStatusMatch?.[1]).toBe('Saving…');
    const savingBtnMatch = savingHtml.match(
      /<button\b[^>]*data-testid="settings-save-btn"[^>]*>/i,
    );
    expect(savingBtnMatch?.[0]).toMatch(/\bdisabled(?:=""|\b)/i);
    expect(getAttr(savingBtnMatch![0], 'data-save-state')).toBe('saving');
    expect(getAttr(savingBtnMatch![0], 'style')).toContain('background-color:var(--accent-bg)');
    expect(getAttr(savingBtnMatch![0], 'style')).not.toContain('--btn-success-bg');

    const errorHtml = renderDrawer(
      makeInitialData({
        saveFeedback: { status: 'error', message: 'Disk full' },
      }),
    );
    const errorStatusMatch = errorHtml.match(
      /<span\b[^>]*data-testid="settings-save-status"[^>]*>([\s\S]*?)<\/span>/i,
    );
    expect(errorStatusMatch?.[1]).toBe('Disk full');
    const errorBtnMatch = errorHtml.match(
      /<button\b[^>]*data-testid="settings-save-btn"[^>]*>/i,
    );
    expect(getAttr(errorBtnMatch![0], 'data-save-state')).toBe('error');
    expect(getAttr(errorBtnMatch![0], 'style')).toContain('background-color:var(--accent-bg)');
    expect(getAttr(errorBtnMatch![0], 'style')).not.toContain('--btn-success-bg');

    const idleHtml = renderDrawer(makeInitialData());
    const idleStatusMatch = idleHtml.match(
      /<span\b[^>]*data-testid="settings-save-status"[^>]*>([\s\S]*?)<\/span>/i,
    );
    expect(idleStatusMatch?.[1]).toBe('');
    const idleBtnMatch = idleHtml.match(
      /<button\b[^>]*data-testid="settings-save-btn"[^>]*>/i,
    );
    expect(getAttr(idleBtnMatch![0], 'data-save-state')).toBe('idle');
    expect(getAttr(idleBtnMatch![0], 'style')).toContain('background-color:var(--accent-bg)');
    expect(getAttr(idleBtnMatch![0], 'style')).not.toContain('--btn-success-bg');
  });

  /** The markup of every group of one tab; groups follow each other and never nest. */
  function groupMarkup(html: string, tab: string): string {
    return html
      .split('data-settings-group="')
      .slice(1)
      .filter((part) => part.startsWith(`${tab}"`))
      .join('');
  }

  it('splits Settings into You, Vault, Import, Display and Advanced', () => {
    const { SETTINGS_TABS, DEFAULT_SETTINGS_TAB } = settingsDrawerMod;

    expect(DEFAULT_SETTINGS_TAB).toBe('you');
    expect(SETTINGS_TABS.map((tab) => tab.label)).toEqual([
      'You',
      'Vault',
      'Import',
      'Display',
      'Advanced',
    ]);

    const html = renderDrawer(makeInitialData());

    const tablistMatch = html.match(/<div\b[^>]*data-testid="settings-tablist"[^>]*>/i);
    expect(tablistMatch).not.toBeNull();
    expect(getAttr(tablistMatch![0], 'role')).toBe('tablist');

    const tabMatch = html.match(
      /<button\b[^>]*data-testid="settings-tab-you"[^>]*>([\s\S]*?)<\/button>/i,
    );
    expect(tabMatch).not.toBeNull();
    expect(getAttr(tabMatch![0], 'role')).toBe('tab');
    expect(getAttr(tabMatch![0], 'aria-selected')).toBe('true');
    expect(getAttr(tabMatch![0], 'aria-controls')).toBe('settings-tabpanel');
    expect(tabMatch![1]).toBe('You');

    const panelMatch = html.match(/<div\b[^>]*data-testid="settings-tabpanel"[^>]*>/i);
    expect(panelMatch).not.toBeNull();
    expect(getAttr(panelMatch![0], 'role')).toBe('tabpanel');
    expect(getAttr(panelMatch![0], 'aria-labelledby')).toBe('settings-tab-you');
    expect(getAttr(panelMatch![0], 'class') ?? '').toContain('overflow-y-auto');

    expect(groupMarkup(html, 'you')).toContain('data-testid="settings-profile-section"');
    expect(groupMarkup(html, 'vault')).toContain('data-testid="settings-vaults-section"');
    expect(groupMarkup(html, 'vault')).toContain('data-testid="settings-main-language"');
    expect(groupMarkup(html, 'import')).toContain('data-testid="settings-required-fields"');
    expect(groupMarkup(html, 'display')).toContain('data-testid="settings-date-format"');
    expect(groupMarkup(html, 'advanced')).toContain('data-testid="settings-packs-section"');
    expect(html).not.toContain('Pipeline');
  });

  it('shows only the groups of the open Settings tab', () => {
    const html = renderDrawer(makeInitialData({ activeTab: 'display' }));
    const groups = html.match(/<div\b[^>]*data-settings-group="[^"]+"[^>]*>/g) ?? [];
    expect(groups.length).toBeGreaterThanOrEqual(5);
    for (const group of groups) {
      const open = getAttr(group, 'data-settings-group') === 'display';
      expect(/\bhidden=""/.test(group), group).toBe(!open);
    }
  });

  it('keeps Display Name editable after first run while Role stays read-only, and always saves the profile (D-141)', async () => {
    const { isIdentityLocked, persistSettingsForm } = settingsDrawerMod;

    expect(isIdentityLocked({ displayName: 'Galeria Test', role: 'gallerist' }, 0)).toBe(true);
    expect(isIdentityLocked({ displayName: '   ', role: 'artist' }, 1)).toBe(true);
    expect(isIdentityLocked({ displayName: '', role: 'artist' }, 0)).toBe(false);
    expect(isIdentityLocked({ displayName: '', role: 'artist' }, 0, true)).toBe(true);
    expect(isIdentityLocked({ displayName: 'Galeria Test', role: 'gallerist' }, 1, false)).toBe(
      false,
    );

    const lockedGalleristHtml = renderDrawer(
      makeInitialData({
        userProfile: { displayName: 'Galeria Test', role: 'gallerist' },
      }),
    );
    const lockedNameMatch = lockedGalleristHtml.match(
      /<input\b[^>]*data-testid="profile-display-name"[^>]*>/i,
    );
    expect(lockedNameMatch).not.toBeNull();
    expect(lockedNameMatch![0]).not.toMatch(/\breadonly(?:=""|\b)/i);
    expect(getAttr(lockedNameMatch![0], 'aria-readonly')).toBeNull();
    expect(getAttr(lockedNameMatch![0], 'value')).toBe('Galeria Test');
    expect(lockedNameMatch![0]).not.toContain('displayNameLocked');

    const lockedRoleMatch = lockedGalleristHtml.match(
      /<input\b[^>]*data-testid="profile-role-readonly"[^>]*>/i,
    );
    expect(lockedRoleMatch).not.toBeNull();
    expect(lockedRoleMatch![0]).toMatch(/\breadonly(?:=""|\b)/i);
    expect(getAttr(lockedRoleMatch![0], 'aria-readonly')).toBe('true');
    expect(getAttr(lockedRoleMatch![0], 'value')).toBe('Gallerist');
    expect(lockedGalleristHtml).toContain('data-testid="profile-identity-locked-note"');
    expect(lockedGalleristHtml).not.toContain('data-testid="profile-role-artist"');
    expect(lockedGalleristHtml).not.toContain('data-testid="profile-role-gallerist"');

    const lockedArtistHtml = renderDrawer(
      makeInitialData({
        userProfile: { displayName: 'Anna Test', role: 'artist' },
      }),
    );
    const lockedArtistRoleMatch = lockedArtistHtml.match(
      /<input\b[^>]*data-testid="profile-role-readonly"[^>]*>/i,
    );
    expect(getAttr(lockedArtistRoleMatch![0], 'value')).toBe('Artist');
    const lockedArtistNameMatch = lockedArtistHtml.match(
      /<input\b[^>]*data-testid="profile-display-name"[^>]*>/i,
    );
    expect(lockedArtistNameMatch![0]).not.toMatch(/\breadonly(?:=""|\b)/i);

    const preRunHtml = renderDrawer(
      makeInitialData({
        userProfile: { displayName: '', role: 'artist' },
      }),
      { vaults: [], activeVaultId: null },
    );
    const editableNameMatch = preRunHtml.match(
      /<input\b[^>]*data-testid="profile-display-name"[^>]*>/i,
    );
    expect(editableNameMatch).not.toBeNull();
    expect(editableNameMatch![0]).not.toMatch(/\breadonly(?:=""|\b)/i);
    expect(preRunHtml).toContain('data-testid="profile-role-artist"');
    expect(preRunHtml).toContain('data-testid="profile-role-gallerist"');
    expect(preRunHtml).not.toContain('data-testid="profile-role-readonly"');

    const initial = makeInitialData();
    let saveUserCalls = 0;
    let saveArtistCalls = 0;
    let saveSettingsCalls = 0;
    const updatedVaults: Array<{ id: string; label?: string; artistName?: string | null }> = [];
    const lockedResult = await persistSettingsForm({
      userProfile: { displayName: 'Renamed In Settings', role: 'gallerist' },
      identityLocked: true,
      vaultState: makeVaultState(),
      vaultDrafts: { 'vault-1': { label: 'Renamed Vault' } },
      profile: initial.profile,
      defaultTypeText: 'Work on paper',
      settings: initial.settings,
      saveUserProfile: async (u) => {
        saveUserCalls += 1;
        return u;
      },
      onUpdateVault: async (id, patch) => {
        updatedVaults.push({ id, ...patch });
      },
      saveArtistProfile: async (p) => {
        saveArtistCalls += 1;
        return p;
      },
      saveAppSettings: async (s) => {
        saveSettingsCalls += 1;
        return s;
      },
    });
    expect(saveUserCalls).toBe(1);
    expect(lockedResult.userProfileSaved).toBe(true);
    expect(lockedResult.userProfile.displayName).toBe('Renamed In Settings');
    expect(updatedVaults).toEqual([{ id: 'vault-1', label: 'Renamed Vault' }]);
    expect(saveArtistCalls).toBe(1);
    expect(lockedResult.profile.defaultTypes).toEqual(['work_on_paper']);
    expect(saveSettingsCalls).toBe(1);

    let unlockedSaveUserCalls = 0;
    const unlockedResult = await persistSettingsForm({
      userProfile: { displayName: 'New User', role: 'artist' },
      identityLocked: false,
      vaultState: { vaults: [], activeVaultId: null },
      vaultDrafts: {},
      profile: initial.profile,
      defaultTypeText: 'Painting',
      settings: initial.settings,
      saveUserProfile: async (u) => {
        unlockedSaveUserCalls += 1;
        return u;
      },
      onUpdateVault: async () => {},
      saveArtistProfile: async (p) => p,
      saveAppSettings: async (s) => s,
    });
    expect(unlockedSaveUserCalls).toBe(1);
    expect(unlockedResult.userProfileSaved).toBe(true);
  });

  it('offers both title-language controls, says the next save renames, and persists through a reload (D-143)', async () => {
    const html = renderDrawer(
      makeInitialData({ mainLanguage: 'en', secondLanguage: null }),
    );

    const mainSelect = html.match(
      /<select\b[^>]*data-testid="settings-main-language"[^>]*>([\s\S]*?)<\/select>/i,
    );
    expect(mainSelect).not.toBeNull();
    expect(mainSelect![1]).toMatch(
      /<option[^>]*value="en"[^>]*selected(?:=""|\b)[^>]*>English<\/option>/i,
    );

    const secondSelect = html.match(
      /<select\b[^>]*data-testid="settings-second-language"[^>]*>([\s\S]*?)<\/select>/i,
    );
    expect(secondSelect).not.toBeNull();
    expect(secondSelect![1]).toMatch(
      /<option[^>]*value=""[^>]*selected(?:=""|\b)[^>]*>None<\/option>/i,
    );
    expect(secondSelect![1]).toContain('>Polski</option>');

    // The main-language tooltip must admit that changing it does not rename by itself.
    expect(settingsDrawerMod.SETTINGS_FIELD_TOOLTIPS.mainLanguage).toMatch(/next save/i);
    expect(settingsDrawerMod.SETTINGS_FIELD_TOOLTIPS.mainLanguage).toMatch(/rename/i);

    const initial = makeInitialData();
    let savedLanguages: VaultLanguages | null = null;
    const result = await settingsDrawerMod.persistSettingsForm({
      userProfile: initial.userProfile,
      identityLocked: true,
      vaultState: makeVaultState(),
      vaultDrafts: {},
      profile: initial.profile,
      defaultTypeText: '',
      settings: initial.settings,
      vaultLanguages: { mainLanguage: 'pl', secondLanguage: 'en' },
      saveUserProfile: async (u) => u,
      saveVaultLanguages: async (languages) => {
        savedLanguages = languages;
        return languages;
      },
      onUpdateVault: async () => {},
      saveArtistProfile: async (p) => p,
      saveAppSettings: async (s) => s,
    });
    expect(savedLanguages).toEqual({ mainLanguage: 'pl', secondLanguage: 'en' });
    expect(result.vaultLanguages).toEqual({ mainLanguage: 'pl', secondLanguage: 'en' });

    // Persistence survives a real service reload.
    const tmpRoot = createTempDir('teka-settings-languages-');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const vaultDir = path.join(tmpRoot, 'vault');
    fs.mkdirSync(vaultDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const stubExiftool = { close: async () => {} } as unknown as ExifToolEngine;
    const svc = new ArchiveService(platform, stubExiftool);
    try {
      await svc.addVault({ path: vaultDir, label: 'Language Vault' });
      svc.completeFirstRunIdentity({
        displayName: 'Ada Nowak',
        role: 'artist',
        mainLanguage: 'en',
      });
      svc.saveVaultLanguages({ mainLanguage: 'pl', secondLanguage: 'en' });
    } finally {
      await svc.close();
    }

    const reopened = new ArchiveService(platform, stubExiftool);
    try {
      await reopened.addVault({ path: vaultDir, label: 'Language Vault' });
      expect(reopened.getVaultLanguages()).toEqual({
        mainLanguage: 'pl',
        secondLanguage: 'en',
      });
    } finally {
      await reopened.close();
      cleanupTempDir(tmpRoot);
    }
  });

  it('keeps Display Name editable whatever identityLocked says, and honors the role override', () => {
    const unlockedWithVaultHtml = renderDrawer(
      makeInitialData({
        userProfile: { displayName: '', role: 'artist' },
      }),
      makeVaultState(),
      false,
    );
    const editableNameMatch = unlockedWithVaultHtml.match(
      /<input\b[^>]*data-testid="profile-display-name"[^>]*>/i,
    );
    expect(editableNameMatch).not.toBeNull();
    expect(editableNameMatch![0]).not.toMatch(/\breadonly(?:=""|\b)/i);
    expect(unlockedWithVaultHtml).toContain('data-testid="profile-role-artist"');
    expect(unlockedWithVaultHtml).toContain('data-testid="profile-role-gallerist"');
    expect(unlockedWithVaultHtml).not.toContain('data-testid="profile-role-readonly"');

    const lockedExplicitHtml = renderDrawer(
      makeInitialData({
        userProfile: { displayName: '', role: 'artist' },
      }),
      { vaults: [], activeVaultId: null },
      true,
    );
    const lockedNameMatch = lockedExplicitHtml.match(
      /<input\b[^>]*data-testid="profile-display-name"[^>]*>/i,
    );
    expect(lockedNameMatch).not.toBeNull();
    expect(lockedNameMatch![0]).not.toMatch(/\breadonly(?:=""|\b)/i);
    expect(lockedExplicitHtml).toContain('data-testid="profile-role-readonly"');
    expect(lockedExplicitHtml).not.toContain('data-testid="profile-role-artist"');
    expect(lockedExplicitHtml).not.toContain('data-testid="profile-role-gallerist"');
  });

  it('mounts without initialData, renders null first, then renders the full form after async resolution with no hook-order error', async () => {
    const initial = makeInitialData();
    const dUser = createDeferred<UserProfile>();
    const dProfile = createDeferred<ArtistProfile>();
    const dSettings = createDeferred<AppSettings>();
    const dPrefsPath = createDeferred<string>();
    const dLanguages = createDeferred<VaultLanguages>();

    const { container, cleanup } = installDomHarness({
      getUserProfile: () => dUser.promise,
      getArtistProfile: () => dProfile.promise,
      getAppSettings: () => dSettings.promise,
      getPreferencesPath: () => dPrefsPath.promise,
      getVaultLanguages: () => dLanguages.promise,
    });

    const root = createRoot(container as unknown as Element);
    try {
      await act(async () => {
        root.render(
          React.createElement(settingsDrawerMod.SettingsDrawer, {
            onClose: () => {},
            onSettingsSaved: () => {},
            onUserProfileSaved: () => {},
            vaultState: makeVaultState(),
            onAddVault: () => {},
            onSwitchVault: () => {},
            onUpdateVault: async () => {},
            onRemoveVault: async () => {},
          }),
        );
      });

      expect(container.childNodes).toHaveLength(0);
      expect(container.querySelector('[data-testid="settings-modal"]')).toBeNull();

      await act(async () => {
        dUser.resolve(initial.userProfile);
        dProfile.resolve(initial.profile);
        dSettings.resolve(initial.settings);
        dPrefsPath.resolve(initial.prefsPath ?? '');
        dLanguages.resolve({ mainLanguage: 'en', secondLanguage: null });
        await Promise.all([
          dUser.promise,
          dProfile.promise,
          dSettings.promise,
          dPrefsPath.promise,
          dLanguages.promise,
        ]);
      });

      expect(container.querySelector('[data-testid="settings-modal"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="settings-interface-scale"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="settings-save-btn"]')).not.toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      cleanup();
    }
  });

  it('mounts with initialData and closes when Escape is pressed', async () => {
    let closeCount = 0;
    const { win, container, cleanup } = installDomHarness();
    const root = createRoot(container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(settingsDrawerMod.SettingsDrawer, {
            onClose: () => {
              closeCount += 1;
            },
            onSettingsSaved: () => {},
            onUserProfileSaved: () => {},
            vaultState: makeVaultState(),
            onAddVault: () => {},
            onSwitchVault: () => {},
            onUpdateVault: async () => {},
            onRemoveVault: async () => {},
            initialData: makeInitialData(),
          }),
        );
      });

      expect(container.querySelector('[data-testid="settings-modal"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="settings-save-btn"]')).not.toBeNull();

      await act(async () => {
        win.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });

      expect(closeCount).toBe(1);
    } finally {
      await act(async () => {
        root.unmount();
      });
      cleanup();
    }
  });

  it('renders a fallback panel in ErrorBoundary when a child throws and recovers on Try again', async () => {
    let shouldThrow = true;
    const Flaky: React.FC = () => {
      if (shouldThrow) {
        throw new Error('boom from child');
      }
      return React.createElement('div', { 'data-testid': 'recovered-child' }, 'Recovered content');
    };

    const { container, cleanup } = installDomHarness();
    const root = createRoot(container as unknown as Element, {
      onCaughtError: () => {},
    });
    const origError = console.error;

    try {
      console.error = () => {};
      try {
        await act(async () => {
          root.render(
            React.createElement(
              errorBoundaryMod.ErrorBoundary,
              null,
              React.createElement(Flaky),
            ),
          );
        });
      } finally {
        console.error = origError;
      }

      const panel = container.querySelector('[data-testid="error-boundary-panel"]');
      expect(panel).not.toBeNull();
      expect(panel!.textContent).toContain('Something went wrong in this view.');
      expect(panel!.textContent).toContain('boom from child');

      const retryBtn = container.querySelector('[data-testid="error-boundary-retry"]');
      expect(retryBtn).not.toBeNull();
      expect(retryBtn!.textContent).toBe('Try again');

      shouldThrow = false;
      await act(async () => {
        retryBtn!.click();
      });

      expect(container.querySelector('[data-testid="error-boundary-panel"]')).toBeNull();
      const recovered = container.querySelector('[data-testid="recovered-child"]');
      expect(recovered).not.toBeNull();
      expect(recovered!.textContent).toBe('Recovered content');
    } finally {
      await act(async () => {
        root.unmount();
      });
      cleanup();
    }
  });

  it('renders Default City, Default Country, and Represented Galleries (optional) with tooltips and vault-only note', () => {
    const emptyGalleriesHtml = renderDrawer(
      makeInitialData({
        profile: {
          defaultCity: 'Warsaw',
          defaultCountry: 'Poland',
          representedGalleries: [],
        },
      }),
    );

    const cityInputMatch = emptyGalleriesHtml.match(
      /<input\b[^>]*data-testid="settings-default-city"[^>]*>/i,
    );
    expect(cityInputMatch).not.toBeNull();
    expect(getAttr(cityInputMatch![0], 'value')).toBe('Warsaw');
    expect(getAttr(cityInputMatch![0], 'title')).toBe(
      settingsDrawerMod.SETTINGS_FIELD_TOOLTIPS.defaultCity,
    );

    const countryInputMatch = emptyGalleriesHtml.match(
      /<input\b[^>]*data-testid="settings-default-country"[^>]*>/i,
    );
    expect(countryInputMatch).not.toBeNull();
    expect(getAttr(countryInputMatch![0], 'value')).toBe('Poland');
    expect(getAttr(countryInputMatch![0], 'title')).toBe(
      settingsDrawerMod.SETTINGS_FIELD_TOOLTIPS.defaultCountry,
    );

    // The artist name and galleries have one home, under People → Me.
    expect(emptyGalleriesHtml).toContain('data-testid="settings-artist-in-me"');
    expect(emptyGalleriesHtml).not.toContain('data-testid="settings-artist-name"');
    expect(emptyGalleriesHtml).not.toContain('data-testid="settings-represented-galleries"');
  });

  it('persists Default City and Country through a real ArchiveService reload and keeps the galleries', async () => {
    const initial = makeInitialData({
      profile: {
        defaultCity: '  Krakow  ',
        defaultCountry: '  Poland  ',
      },
    });

    const formResult = await settingsDrawerMod.persistSettingsForm({
      userProfile: initial.userProfile,
      identityLocked: true,
      vaultState: makeVaultState(),
      vaultDrafts: {},
      profile: initial.profile,
      defaultTypeText: 'Painting',
      settings: initial.settings,
      saveUserProfile: async (u) => u,
      onUpdateVault: async () => {},
      saveArtistProfile: async (p) => p,
      saveAppSettings: async (s) => s,
    });

    expect(formResult.profile.defaultCity).toBe('Krakow');
    expect(formResult.profile.defaultCountry).toBe('Poland');

    const tmpRoot = createTempDir('teka-settings-galleries-');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const vaultDir = path.join(tmpRoot, 'vault');
    fs.mkdirSync(vaultDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const stubExiftool = { close: async () => {} } as unknown as ExifToolEngine;

    const svc = new ArchiveService(platform, stubExiftool);
    try {
      await svc.addVault({ path: vaultDir, label: 'Gallery Vault' });
      svc.completeFirstRunIdentity({
        displayName: 'Ada Nowak',
        role: 'artist',
        representedGalleries: ['Galeria Iolas'],
      });
      const current = svc.getArtistProfile();
      await settingsDrawerMod.persistSettingsForm({
        userProfile: svc.getUserProfile(),
        identityLocked: true,
        vaultState: svc.getVaultState(),
        vaultDrafts: {},
        profile: {
          ...current,
          defaultCity: '  Berlin  ',
          defaultCountry: '  Germany  ',
          // A stale copy of the galleries in the form does not reach the vault.
          representedGalleries: ['Dwan Gallery'],
        },
        defaultTypeText: '',
        settings: svc.getAppSettings(),
        saveUserProfile: async (u) => svc.saveUserProfile(u),
        onUpdateVault: async () => {},
        saveArtistProfile: async (p) => svc.saveArtistProfile(p),
        saveAppSettings: async (s) => svc.saveAppSettings(s),
      });
    } finally {
      await svc.close();
    }

    const reloaded = new ArchiveService(platform, stubExiftool);
    try {
      await reloaded.addVault({ path: vaultDir, label: 'Gallery Vault' });
      const loaded = reloaded.getArtistProfile();
      expect(loaded.defaultCity).toBe('Berlin');
      expect(loaded.defaultCountry).toBe('Germany');
      expect(loaded.representedGalleries).toEqual(['Galeria Iolas']);
    } finally {
      await reloaded.close();
      cleanupTempDir(tmpRoot);
    }
  });

  it('saves edited Default City/Country and leaves the name and galleries to Me', async () => {
    const savedArtistProfiles: ArtistProfile[] = [];
    const initial = makeInitialData({
      profile: {
        defaultCity: 'Warsaw',
        defaultCountry: 'Poland',
        representedGalleries: [],
      },
    });

    const { doc, container, cleanup } = installDomHarness({
      saveUserProfile: async (u: UserProfile) => u,
      saveArtistProfile: async (p: ArtistProfile) => {
        savedArtistProfiles.push(p);
        return p;
      },
      saveAppSettings: async (s: AppSettings) => s,
      saveVaultLanguages: async (l: VaultLanguages) => l,
    });

    const nativeValueSetter = Object.getOwnPropertyDescriptor(
      FakeElement.prototype,
      'value',
    )?.set;
    const setInputValue = async (el: FakeElement, text: string): Promise<void> => {
      await act(async () => {
        if (doc.activeElement !== el) {
          const prev = doc.activeElement;
          doc.activeElement = el;
          if (prev && prev !== doc.body) {
            prev.dispatchEvent(new FakeEvent('focusout', { bubbles: true }));
          }
          el.dispatchEvent(new FakeEvent('focusin', { bubbles: true }));
        }
        nativeValueSetter?.call(el, text);
        el.dispatchEvent(new FakeEvent('input', { bubbles: true }));
        el.dispatchEvent(new FakeEvent('keyup', { bubbles: true }));
      });
    };

    const root = createRoot(container as unknown as Element);
    try {
      await act(async () => {
        root.render(
          React.createElement(settingsDrawerMod.SettingsDrawer, {
            onClose: () => {},
            onSettingsSaved: () => {},
            onUserProfileSaved: () => {},
            vaultState: makeVaultState(),
            onAddVault: () => {},
            onSwitchVault: () => {},
            onUpdateVault: async () => {},
            onRemoveVault: async () => {},
            initialData: initial,
          }),
        );
      });

      const cityInput = container.querySelector('[data-testid="settings-default-city"]');
      const countryInput = container.querySelector('[data-testid="settings-default-country"]');
      const form = container.querySelector('[data-testid="settings-modal"]');

      expect(cityInput).not.toBeNull();
      expect(countryInput).not.toBeNull();
      expect(form).not.toBeNull();

      await setInputValue(cityInput!, '  Berlin  ');
      await setInputValue(countryInput!, '  Germany  ');

      await act(async () => {
        form!.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
      });

      expect(savedArtistProfiles).toHaveLength(1);
      expect(savedArtistProfiles[0].defaultCity).toBe('Berlin');
      expect(savedArtistProfiles[0].defaultCountry).toBe('Germany');
      expect(savedArtistProfiles[0]).not.toHaveProperty('representedGalleries');
      expect(savedArtistProfiles[0]).not.toHaveProperty('artistName');
    } finally {
      await act(async () => {
        root.unmount();
      });
      cleanup();
    }
  });

  it('never saves an empty display name or vault name', () => {
    const { settingsNameProblem } = settingsDrawerMod;
    const artist: UserProfile = { displayName: 'TEKA', role: 'artist' };
    const ok = { userProfile: artist };
    expect(settingsNameProblem(ok)).toBeNull();
    expect(
      settingsNameProblem({ ...ok, userProfile: { ...artist, displayName: ' ' } }),
    ).toMatch(/display name/);
    expect(
      settingsNameProblem({
        ...ok,
        vaultName: { firstName: 'Marcel', secondName: '', surname: ' ', pseudonym: '' },
      }),
    ).toMatch(/surname/);
  });

  describe('changing the name of the vault', () => {
    const vaultNameParts: VaultNameParts = {
      firstName: 'Marcel',
      secondName: '',
      surname: 'Broodthaers',
      pseudonym: '',
    };

    /** Opens Settings on a vault at `vaultPath`, types another first name and presses Save. */
    async function saveOtherFirstName(
      vaultPath: string,
      check: (page: {
        container: FakeElement;
        saveUserProfile: ReturnType<typeof vi.fn>;
        onSaveVaultName: ReturnType<typeof vi.fn>;
      }) => Promise<void>,
      vaultBirthDate?: string,
      typed = 'Maria',
    ): Promise<void> {
      const saveUserProfile = vi.fn(async (u: UserProfile) => u);
      const onSaveVaultName = vi.fn(
        async (_input: SaveVaultNameInput) => ({ ok: true }) as unknown as SaveVaultNameResult,
      );
      const { doc, container, cleanup } = installDomHarness({
        saveUserProfile,
        saveArtistProfile: async (p: ArtistProfile) => p,
        saveAppSettings: async (s: AppSettings) => s,
        saveVaultLanguages: async (l: VaultLanguages) => l,
      });
      const root = createRoot(container as unknown as Element);
      const base = makeVaultState();
      try {
        await act(async () => {
          root.render(
            React.createElement(settingsDrawerMod.SettingsDrawer, {
              onClose: () => {},
              onSettingsSaved: () => {},
              vaultState: { ...base, vaults: [{ ...base.vaults[0], path: vaultPath }] },
              onAddVault: () => {},
              onSwitchVault: () => {},
              onUpdateVault: async () => {},
              onRemoveVault: async () => {},
              initialData: makeInitialData(),
              vaultNameParts,
              vaultBirthDate,
              onSaveVaultName,
            }),
          );
        });
        const input = container.querySelector('[data-testid="settings-vault-name-firstName"]')!;
        await act(async () => {
          doc.activeElement = input;
          input.dispatchEvent(new FakeEvent('focusin', { bubbles: true }));
          Object.getOwnPropertyDescriptor(FakeElement.prototype, 'value')?.set?.call(input, typed);
          input.dispatchEvent(new FakeEvent('input', { bubbles: true }));
          input.dispatchEvent(new FakeEvent('keyup', { bubbles: true }));
        });
        await act(async () => {
          container
            .querySelector('[data-testid="settings-modal"]')!
            .dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
        });
        await check({ container, saveUserProfile, onSaveVaultName });
      } finally {
        await act(async () => {
          root.unmount();
        });
        cleanup();
      }
    }

    it('warns first, saves nothing on Cancel and renames the folder on Confirm', async () => {
      await saveOtherFirstName('/vaults/Marcel-Broodthaers_teka', async (page) => {
        const dialog = () => page.container.querySelector('[data-testid="rename-vault-dialog"]');
        expect(dialog()!.textContent).toContain('This will rename your vault folder');
        expect(dialog()!.textContent).toContain('may break links to it');
        expect(dialog()!.textContent).toContain('Undo keeps working');
        expect(dialog()!.textContent).toContain('/vaults/Marcel-Broodthaers_teka');
        expect(dialog()!.textContent).toContain('Maria-Broodthaers_teka');

        await act(async () => {
          page.container.querySelector('[data-testid="rename-vault-cancel"]')!.click();
        });
        expect(dialog()).toBeNull();
        expect(page.saveUserProfile).not.toHaveBeenCalled();
        expect(page.onSaveVaultName).not.toHaveBeenCalled();

        await act(async () => {
          page.container
            .querySelector('[data-testid="settings-modal"]')!
            .dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
        });
        await act(async () => {
          page.container.querySelector('[data-testid="rename-vault-confirm"]')!.click();
        });
        expect(page.saveUserProfile).toHaveBeenCalledTimes(1);
        expect(page.onSaveVaultName).toHaveBeenCalledWith({
          name: { ...vaultNameParts, firstName: 'Maria' },
          renameFolder: true,
          expectedVaultId: 'vault-1',
        });
      });
    });

    it('shows the new folder name with its icon and the date kept', async () => {
      await saveOtherFirstName(
        '/vaults/Marcel-Broodthaers_870512_teka',
        async (page) => {
          const preview = page.container.querySelector('[data-testid="settings-folder-preview"]')!;
          expect(preview.textContent).toBe('Maria-Broodthaers_870512_teka');
          expect(preview.querySelector('[data-testid="folder-icon"]')).not.toBeNull();
        },
        '1987-05-12',
      );
    });

    it('saves another spelling without asking, and shows the unchanged folder', async () => {
      await saveOtherFirstName(
        '/vaults/Marcel-Broodthaers_870512_teka',
        async (page) => {
          expect(page.container.querySelector('[data-testid="rename-vault-dialog"]')).toBeNull();
          expect(
            page.container.querySelector('[data-testid="settings-vault-name-folder"]')!.textContent,
          ).toBe('Marcel-Broodthaers_870512_teka');
          expect(page.onSaveVaultName).toHaveBeenCalledWith(
            expect.objectContaining({
              name: { ...vaultNameParts, firstName: 'Marcél' },
              renameFolder: false,
            }),
          );
        },
        '1987-05-12',
        'Marcél',
      );
    });

    it('names the character that cannot be used and saves nothing', async () => {
      await saveOtherFirstName(
        '/vaults/Marcel-Broodthaers_teka',
        async (page) => {
          expect(
            page.container.querySelector('[data-testid="settings-vault-name-error"]')!.textContent,
          ).toContain('The character < cannot be used');
          expect(
            page.container.querySelector('[data-testid="settings-vault-name-folder"]'),
          ).toBeNull();
          expect(page.onSaveVaultName).not.toHaveBeenCalled();
        },
        undefined,
        'Marcel<',
      );
    });

    it('says that a folder renamed by hand stays as it is, and saves only the name', async () => {
      await saveOtherFirstName('/vaults/my archive', async (page) => {
        expect(
          page.container.querySelector('[data-testid="settings-vault-name-folder"]'),
        ).toBeNull();
        expect(page.container.querySelector('[data-testid="rename-vault-dialog"]')).toBeNull();
        expect(
          page.container.querySelector('[data-testid="settings-vault-name-note"]')!.textContent,
        ).toContain('renamed by hand');
        expect(page.onSaveVaultName).toHaveBeenCalledWith(
          expect.objectContaining({ renameFolder: false }),
        );
      });
    });
  });

  it('marks Settings unsaved when automatic updates are toggled and saves the choice', async () => {
    const saveAppSettings = vi.fn(async (s: AppSettings) => s);
    const { container, cleanup } = installDomHarness({
      saveUserProfile: async (u: UserProfile) => u,
      saveArtistProfile: async (p: ArtistProfile) => p,
      saveAppSettings,
      saveVaultLanguages: async (l: VaultLanguages) => l,
    });
    const root = createRoot(container as unknown as Element);
    try {
      await act(async () => {
        root.render(
          React.createElement(settingsDrawerMod.SettingsDrawer, {
            onClose: () => {},
            onSettingsSaved: () => {},
            onUserProfileSaved: () => {},
            vaultState: makeVaultState(),
            onAddVault: () => {},
            onSwitchVault: () => {},
            onUpdateVault: async () => {},
            onRemoveVault: async () => {},
            initialData: makeInitialData({
              saveFeedback: { status: 'saved', message: 'Saved' },
            }),
          }),
        );
      });
      const status = container.querySelector('[data-testid="settings-save-status"]')!;
      const box = container.querySelector('[data-testid="update-auto-install"]')!;
      expect(status.getAttribute('data-save-status')).toBe('saved');
      expect(box.checked).toBe(false);

      box.checked = true;
      await act(async () => {
        box.click();
      });
      expect(status.getAttribute('data-save-status')).toBe('idle');
      expect(saveAppSettings).not.toHaveBeenCalled();

      const form = container.querySelector('[data-testid="settings-modal"]')!;
      await act(async () => {
        form.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
      });
      expect(saveAppSettings).toHaveBeenCalledTimes(1);
      expect(saveAppSettings.mock.calls[0][0].installUpdatesAutomatically).toBe(true);
    } finally {
      await act(async () => {
        root.unmount();
      });
      cleanup();
    }
  });

  describe('P-28 settings vault isolation', () => {
  /** Mounts the real App, so these check what its wiring does rather than how it is spelled. */
  async function mountApp(
    initialState: Record<string, unknown>,
    options: { teka?: Record<string, unknown>; strict?: boolean } = {},
  ) {
    const { App } = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as {
      App: React.FC<{ initialState?: Record<string, unknown> }>;
    };
    const vaultState = (activeVaultId: string): VaultState => ({
      vaults: ['vault-a', 'vault-b'].map((id) => ({
        id,
        path: `/vaults/${id}`,
        label: id,
        artistName: null,
      })),
      activeVaultId,
    });
    const summary = (id: string) => ({
      archiveRootNfc: `/vaults/${id}`,
      archiveHash: id,
      totalFiles: 0,
      totalStacks: 0,
      unclassifiedCount: 0,
      cloudOnlyCount: 0,
      missingJpegCount: 0,
      years: [],
      mediums: [],
      eventKinds: [],
    });
    const { userProfile, profile, settings } = makeInitialData();
    const empty = async () => [];
    let externalChange: (() => void) | null = null;
    const rescanArchive = vi.fn(async () => null);
    const switchVault = vi.fn(async (id: string) => ({
      summary: summary(id),
      state: vaultState(id),
    }));
    const { win, doc, container, cleanup } = installDomHarness({
      getIngestDefaults: async () => ({
        defaultMedia: [],
        defaultTypes: [],
        creditTemplate: '',
        requiredFields: [],
        viewKinds: [],
      }),
      nextStudioImportName: async () => 'studio',
      getUserProfile: async () => userProfile,
      getArtistProfile: async () => profile,
      getAppSettings: async () => settings,
      getVaultState: async () => vaultState('vault-a'),
      getLastArchivePath: async () => null,
      listResumableImports: async () => ({ ok: true, data: [] }),
      listPendingRecoveryTransactions: empty,
      getFolderTree: empty,
      listArtworks: empty,
      listEvents: empty,
      listVenues: empty,
      listPeople: empty,
      listStacks: empty,
      onArchiveExternalChange: (listener: () => void) => {
        externalChange = listener;
        return () => {
          externalChange = null;
        };
      },
      rescanArchive,
      switchVault,
      // A gallerist lands on Gallery when a vault is opened, which reads these.
      getGalleristInfo: async () => ({
        ok: true,
        value: {
          info: { galleryId: null, position: '', artistVaults: [] },
          revision: '',
          vaultChoices: [],
        },
      }),
      listVenueRecords: async () => ({ ok: true, value: { venues: [], problems: [] } }),
      listPersonRecords: async () => ({ ok: true, value: { people: [], problems: [] } }),
      listExhibitions: async () => ({ ok: true, value: { exhibitions: [] } }),
      ...options.teka,
    });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    const settle = async () => {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 15));
      });
    };
    // App writes the theme to <html data-theme>, which the minimal DOM does not model.
    Object.assign(doc.documentElement, { dataset: {} });
    const root = createRoot(container as unknown as Element);
    const page = React.createElement(App, {
      initialState: {
        summary: summary('vault-a'),
        vaultState: vaultState('vault-a'),
        userProfile,
        ...initialState,
      },
    });
    await act(async () => {
      root.render(options.strict ? React.createElement(React.StrictMode, null, page) : page);
    });
    await settle();
    const find = (testId: string) => container.querySelector(`[data-testid="${testId}"]`);
    return {
      container,
      find,
      type: async (testId: string, text: string) => {
        const input = find(testId);
        expect(input).not.toBeNull();
        await act(async () => {
          doc.activeElement = input!;
          input!.dispatchEvent(new FakeEvent('focusin', { bubbles: true }));
          Object.getOwnPropertyDescriptor(FakeElement.prototype, 'value')?.set?.call(input, text);
          input!.dispatchEvent(new FakeEvent('input', { bubbles: true }));
          input!.dispatchEvent(new FakeEvent('keyup', { bubbles: true }));
        });
      },
      click: async (testId: string) => {
        const button = find(testId);
        expect(button).not.toBeNull();
        await act(async () => button!.click());
        await settle();
      },
      setVaultActive: async () => {
        const button = container
          .querySelectorAll('[data-testid="settings-vault-item"]')
          .flatMap((item) => item.querySelectorAll('button'))
          .find((btn) => btn.textContent.trim() === 'Set active');
        expect(button).toBeDefined();
        await act(async () => button!.click());
        await settle();
      },
      /** True when the window would stay open and ask about unsaved changes. */
      closeWindowAsks: async () => {
        const event = new FakeEvent('beforeunload', { cancelable: true });
        await act(async () => {
          win.dispatchEvent(event);
        });
        return event.defaultPrevented;
      },
      rescanArchive,
      switchVault,
      settle,
      notifyExternalChange: async () => {
        expect(externalChange).not.toBeNull();
        await act(async () => externalChange!());
      },
      pressStageShortcut: async (key: string) => {
        await act(async () => {
          win.dispatchEvent(
            Object.assign(new FakeEvent('keydown', { bubbles: true, cancelable: true, key }), {
              ctrlKey: true,
              metaKey: false,
              altKey: false,
              shiftKey: false,
            }),
          );
        });
        await settle();
      },
      press: async (key: string, held: { ctrlKey?: boolean; shiftKey?: boolean } = {}) => {
        await act(async () => {
          win.dispatchEvent(
            Object.assign(new FakeEvent('keydown', { bubbles: true, cancelable: true, key }), {
              ctrlKey: false,
              metaKey: false,
              altKey: false,
              shiftKey: false,
              ...held,
            }),
          );
        });
        await settle();
      },
      /** A click on a submit button submits its form in a browser; the minimal DOM does not do that. */
      submitOnClick: (testId: string) => {
        const button = find(testId)!;
        button.addEventListener('click', () => {
          button.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
        });
      },
      focusedTestId: () => doc.activeElement.getAttribute('data-testid'),
      unmount: async () => {
        await act(async () => root.unmount());
        vi.unstubAllGlobals();
        cleanup();
      },
    };
  }

  describe('half-typed venue and person records are never lost (F-902)', () => {
    const gallery = {
      record: {
        id: 'venue-1',
        public: {
          type: 'gallery',
          name: 'Example Gallery',
          otherNames: [],
          address: { street: '', postalCode: '', city: '', country: '' },
          email: '',
          phone: '',
          hours: '',
          links: [],
          description: '',
        },
        private: { contacts: [], notes: '', eventIds: [] },
        representations: [],
      },
      token: 't1',
      readOnly: false,
    };

    const mountRecords = (viewMode: 'venues' | 'people', extra: Record<string, unknown> = {}) =>
      mountApp(
        { viewMode },
        {
          teka: {
            listVenues: async () => [
              {
                venueKey: 'example-hall',
                name: 'Example Hall',
                city: null,
                country: null,
                eventCount: 0,
                artworkCount: 0,
                years: [],
                events: [],
              },
            ],
            listVenueRecords: async () => ({ ok: true, value: { venues: [gallery], problems: [] } }),
            listPersonRecords: async () => ({ ok: true, value: { people: [], problems: [] } }),
            listExhibitions: async () => ({ ok: true, value: { exhibitions: [] } }),
            ...extra,
          },
        },
      );

    type App = Awaited<ReturnType<typeof mountApp>>;
    const valueOf = (app: App, testId: string) =>
      (app.find(testId) as unknown as { value: string }).value;
    const leaveAndReturn = async (app: App, viewMode: 'venues' | 'people') => {
      await app.click('view-tab-artworks');
      await app.click(`view-tab-${viewMode}`);
    };
    /** The sidebar's entry for the venue; the row in the main list only unfolds its events. */
    const selectVenue = async (app: App) => {
      const entry = app.container
        .querySelectorAll('button')
        .find(
          (button) =>
            button.getAttribute('data-testid') === null &&
            button.textContent.includes('Example Hall'),
        );
      expect(entry).toBeDefined();
      await act(async () => entry!.click());
      await app.settle();
      expect(app.find('venue-detail-back')).not.toBeNull();
    };

    it('keeps a new venue record through selecting a venue and switching views', async () => {
      const app = await mountRecords('venues');
      try {
        await app.click('venue-record-new');
        await app.type('venue-record-name', 'Half typed venue');

        await selectVenue(app);
        await app.click('venue-detail-back');
        expect(valueOf(app, 'venue-record-name')).toBe('Half typed venue');

        await selectVenue(app);
        await leaveAndReturn(app, 'venues');
        if (app.find('venue-detail-back')) await app.click('venue-detail-back');
        expect(valueOf(app, 'venue-record-name')).toBe('Half typed venue');
      } finally {
        await app.unmount();
      }
    });

    it('keeps a person record through switching views, and asks before the window closes', async () => {
      const app = await mountRecords('people');
      try {
        await app.click('person-record-new');
        expect(await app.closeWindowAsks()).toBe(false);
        await app.type('person-record-name', 'Marcel Broodthaers');

        await leaveAndReturn(app, 'people');
        expect(valueOf(app, 'person-record-name')).toBe('Marcel Broodthaers');

        await app.click('view-tab-artworks');
        expect(await app.closeWindowAsks()).toBe(true);
        expect(app.container.textContent).toContain(
          'Unsaved changes: the person “Marcel Broodthaers”.',
        );
        await app.click('view-tab-people');
        expect(valueOf(app, 'person-record-name')).toBe('Marcel Broodthaers');
      } finally {
        await app.unmount();
      }
    });

    it('keeps a typed represented artist, and does not ask about a record only looked at', async () => {
      const app = await mountRecords('venues');
      try {
        await app.click('venue-record-row');
        expect(await app.closeWindowAsks()).toBe(false);
        await app.type('representation-new-name', 'Marcel Broodthaers');

        await leaveAndReturn(app, 'venues');
        expect(valueOf(app, 'representation-new-name')).toBe('Marcel Broodthaers');

        await app.click('view-tab-artworks');
        expect(await app.closeWindowAsks()).toBe(true);
        expect(app.container.textContent).toContain('the venue “Example Gallery”');
      } finally {
        await app.unmount();
      }
    });

    it('does not let a save that is still running be sent twice after leaving the view', async () => {
      let finish: (reply: unknown) => void = () => {};
      const createVenueRecord = vi.fn(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const app = await mountRecords('venues', { createVenueRecord });
      try {
        await app.click('venue-record-new');
        await app.type('venue-record-name', 'Slow venue');
        app.submitOnClick('venue-record-save');
        await app.click('venue-record-save');

        await leaveAndReturn(app, 'venues');
        expect(app.find('venue-record-save')!.getAttribute('disabled')).not.toBeNull();

        await act(async () => finish({ ok: true, value: gallery }));
        await app.settle();
        expect(app.find('venue-record-form')).toBeNull();
        expect(createVenueRecord).toHaveBeenCalledTimes(1);
        expect(await app.closeWindowAsks()).toBe(false);
      } finally {
        await app.unmount();
      }
    });
  });

  describe('typed work is never lost (S6-26)', () => {
    function makeShot(): Record<string, unknown> {
      const shotKey = '/vaults/vault-a/2026/26_alpha/26_alpha';
      const parsed = {
        year: '2026',
        baseName: '26_alpha',
        shotVariant: 'wall',
        imageVariant: null,
        dimensionsRaw: '40 × 30 cm',
        venue: null,
      };
      const file = {
        fileId: 'file-alpha',
        shotKey,
        rawFsPath: `${shotKey}_master.jpg`,
        canonicalNfcPath: `${shotKey}_master.jpg`,
        relativeNfcPath: '2026/26_alpha/26_alpha_master.jpg',
        fileNameNfc: '26_alpha_master.jpg',
        extension: '.jpg',
        assetRole: 'work_stack',
        imageRole: 'master',
        pixelWidth: 800,
        pixelHeight: 600,
        stSize: 2048,
        stMtimeMs: 1_700_000_000_000,
        isDataless: false,
        headTailHash: 'ht-alpha',
      };
      return {
        shotKey,
        baseName: '26_alpha',
        displayTitle: 'Original',
        relativeFolderNfc: '2026/26_alpha',
        logicalParentDirNfc: '/vaults/vault-a/2026/26_alpha',
        assetRole: 'work_stack',
        year: '2026',
        files: [file],
        previewFile: file,
        hasMaster: true,
        hasJpeg: true,
        hasRaw: false,
        hasCloudOnlyFiles: false,
        totalSizeBytes: 2048,
        latestMtimeMs: 1_700_000_000_000,
        metadata: {
          assetType: 'artwork',
          shotVariant: 'wall',
          artworks: [
            {
              invNo: 'TK-26-ALPHA',
              title: 'Original',
              creator: 'Marcel Broodthaers',
              creators: ['Marcel Broodthaers'],
              year: '2026',
              medium: 'Ink on paper',
              heightCm: 40,
              widthCm: 30,
              depthCm: null,
              dimensionsRaw: '40 × 30 cm',
              copyright: null,
            },
          ],
          eventTitle: null,
          venue: null,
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
        parsed,
      };
    }

    function mountWithShot(strict = false, teka: Record<string, unknown> = {}) {
      const shot = makeShot();
      return mountApp(
        { viewMode: 'other_files', stacks: [shot], focusedShotKey: shot.shotKey },
        { teka: { listStacks: async () => [shot], ...teka }, strict },
      );
    }

    it('? shows the shortcuts and Esc closes them; Ctrl+, opens Settings (S6-32)', async () => {
      const app = await mountWithShot();
      try {
        await app.press('?');
        expect(app.find('shortcuts-dialog')).not.toBeNull();
        expect(app.focusedTestId()).toBe('shortcuts-close');
        // Nothing under the list reacts while it is open.
        await app.press(',', { ctrlKey: true });
        expect(app.find('settings-modal')).toBeNull();
        await app.press('Escape');
        expect(app.find('shortcuts-dialog')).toBeNull();

        await app.press(',', { ctrlKey: true });
        expect(app.find('settings-modal')).not.toBeNull();
      } finally {
        await app.unmount();
      }
    });

    it('Ctrl+S saves the text just typed in Settings (S6-32)', async () => {
      const { settings } = makeInitialData();
      const saveArtistProfile = vi.fn(async (p: ArtistProfile) => p);
      const app = await mountApp(
        { showSettings: true },
        {
          teka: {
            getAppSettings: async () => settings,
            saveUserProfile: async (u: UserProfile) => u,
            saveArtistProfile,
            saveAppSettings: async (s: AppSettings) => s,
          },
        },
      );
      try {
        app.submitOnClick('settings-save-btn');
        await app.type('settings-default-city', 'Krakow');
        await app.press('s', { ctrlKey: true });
        expect(saveArtistProfile).toHaveBeenCalledTimes(1);
        expect(saveArtistProfile.mock.calls[0][0].defaultCity).toBe('Krakow');
        expect(app.find('settings-modal')).not.toBeNull();
      } finally {
        await app.unmount();
      }
    });

    it('Ctrl+S saves in the details panel; a large undo runs at once and offers Redo (S6-32, D-170)', async () => {
      const command = {
        txId: 'tx-save',
        sequence: 1,
        label: 'Rename Edited',
        timestamp: '2026-12-29T12:00:00.000Z',
        fileCount: 1,
      };
      let done: 'nothing' | 'saved' | 'undone' = 'nothing';
      const getMetadataHistoryStatus = async () => ({
        historySessionId: 'session-1',
        canUndo: done === 'saved',
        canRedo: done === 'undone',
        undoLabel: done === 'saved' ? 'Undo: Rename Edited' : null,
        redoLabel: done === 'undone' ? 'Redo: Rename Edited' : null,
        undoCommand: done === 'saved' ? command : null,
        redoCommand: done === 'undone' ? command : null,
        undoDepth: done === 'saved' ? 1 : 0,
        redoDepth: done === 'undone' ? 1 : 0,
        undoFileOps: done === 'saved' ? 21 : 0,
        blockedReason: null,
        blockedMessage: null,
        nextSteps: null,
      });
      const step = (next: typeof done, txId: string) =>
        vi.fn(async (..._args: unknown[]) => {
          done = next;
          return { ok: true, code: 'DONE', data: { txId, updatedFiles: 1, fileOpsReversed: 21 } };
        });
      const saveMetadataCommand = step('saved', 'tx-save');
      const undoMetadataSave = step('undone', 'tx-undo');
      const redoMetadataSave = step('saved', 'tx-redo');
      const original = makeShot();
      const edited = JSON.parse(JSON.stringify(original).replaceAll('Original', 'Edited'));
      const app = await mountWithShot(false, {
        getSummary: async () => null,
        listStacks: async () => [done === 'saved' ? edited : original],
        getMetadataHistoryStatus,
        saveMetadataCommand,
        undoMetadataSave,
        redoMetadataSave,
      });
      try {
        app.submitOnClick('details-save-btn');
        await app.type('details-title-input', 'Edited');
        await app.press('s', { ctrlKey: true });
        expect(saveMetadataCommand).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(saveMetadataCommand.mock.calls[0])).toContain('Edited');
        expect(app.find('large-undo-notice')).toBeNull();

        await app.press('z', { ctrlKey: true });
        expect(undoMetadataSave).toHaveBeenCalledExactlyOnceWith();
        expect(app.find('large-undo-notice')!.textContent).toContain(
          '21 files are back to their previous names.',
        );
        expect(app.find('large-undo-notice')!.textContent).toContain('InDesign');

        await app.click('large-undo-redo');
        expect(redoMetadataSave).toHaveBeenCalledTimes(1);
        expect(app.find('large-undo-notice')).toBeNull();
      } finally {
        await app.unmount();
      }
    });

    // The app runs in StrictMode, which mounts every panel twice in development.
    it.each([false, true])(
      'keeps details text across Browse and Import (StrictMode: %s)',
      async (strict) => {
        const app = await mountWithShot(strict);
        try {
          expect(app.find('details-title-input')!.value).toBe('Original');
          await app.type('details-title-input', 'Edited in Browse');

          await app.pressStageShortcut('i');
          expect(app.find('details-title-input')).toBeNull();
          // Nothing shows the draft now, and closing still asks and says where it is.
          expect(await app.closeWindowAsks()).toBe(true);
          expect(app.find('vault-switch-history-notice')!.textContent).toContain(
            'Unsaved changes: “Edited in Browse”.',
          );

          await app.pressStageShortcut('b');
          expect(app.find('details-title-input')!.value).toBe('Edited in Browse');
          expect(app.find('external-dirty-notice')).toBeNull();
        } finally {
          await app.unmount();
        }
      },
    );

    it.each([
      ['rename-stack-toggle', 'rename-stack-input'],
      ['details-rename-artwork', 'rename-artwork-input'],
    ])('keeps a new name typed after %s across screens until Cancel (S6-34)', async (toggle, input) => {
      const app = await mountWithShot();
      try {
        await app.click(toggle);
        await app.type(input, 'New name');
        for (const key of ['i', 'b']) await app.pressStageShortcut(key);
        expect(app.find(input)!.value).toBe('New name');
        expect(app.find('rename-unsaved-note')!.textContent).toContain("isn't in use yet");
        expect(await app.closeWindowAsks()).toBe(true);
        expect(app.find('vault-switch-history-notice')!.textContent).toContain(
          'Unsaved changes: a new name for “Original”.',
        );

        await app.click(toggle);
        expect(app.find(input)).toBeNull();
        expect(await app.closeWindowAsks()).toBe(false);
      } finally {
        await app.unmount();
      }
    });

    it('settles unsaved details before a rename, so no draft stays under the old name (S6-34)', async () => {
      const renameShotImages = vi.fn(async () => {});
      const app = await mountWithShot(false, { renameShotImages });
      try {
        await app.type('details-title-input', 'Edited');
        await app.click('rename-stack-toggle');
        await app.type('rename-stack-input', '26_beta');
        await app.click('rename-stack-confirm');
        expect(renameShotImages).not.toHaveBeenCalled();
        expect(app.find('metadata-dirty-draft-notice')!.textContent).toContain(
          'Save or discard your changes before renaming.',
        );
        expect(app.find('details-title-input')!.value).toBe('Edited');

        await app.click('details-discard-draft-btn');
        expect(app.find('details-title-input')!.value).toBe('Original');
        expect(app.find('rename-stack-input')!.value).toBe('26_beta');
        await app.click('rename-stack-confirm');
        expect(renameShotImages).toHaveBeenCalledExactlyOnceWith(makeShot().shotKey, '26_beta');
        expect(await app.closeWindowAsks()).toBe(false);
      } finally {
        await app.unmount();
      }
    });

    it('creates no draft and shows no warning when nothing was typed, or it was typed back', async () => {
      const app = await mountWithShot();
      try {
        for (const key of ['i', 'b']) await app.pressStageShortcut(key);
        expect(app.find('details-title-input')!.value).toBe('Original');
        expect(app.find('metadata-dirty-draft-notice')).toBeNull();
        expect(await app.closeWindowAsks()).toBe(false);

        await app.type('details-title-input', 'Edited');
        expect(await app.closeWindowAsks()).toBe(true);
        await app.type('details-title-input', 'Original');
        expect(await app.closeWindowAsks()).toBe(false);
      } finally {
        await app.unmount();
      }
    });

    it('brings a settings edit back after Close, with Save and Discard', async () => {
      const app = await mountApp({ showSettings: true });
      try {
        expect(app.find('settings-unsaved-notice')).toBeNull();
        await app.type('settings-default-city', 'Krakow');
        // The notice is for coming back, not for typing.
        expect(app.find('settings-unsaved-notice')).toBeNull();

        await app.click('settings-modal-close');
        expect(app.find('settings-modal')).toBeNull();
        expect(await app.closeWindowAsks()).toBe(true);

        await app.click('topbar-settings-btn');
        expect(app.find('settings-default-city')!.value).toBe('Krakow');
        expect(app.find('settings-unsaved-notice')!.textContent).toContain('Unsaved changes');

        await app.click('settings-unsaved-discard');
        expect(app.find('settings-default-city')!.value).toBe('Warsaw');
        expect(app.find('settings-unsaved-notice')).toBeNull();

        await app.click('settings-modal-close');
        expect(await app.closeWindowAsks()).toBe(false);
        await app.click('topbar-settings-btn');
        expect(app.find('settings-default-city')!.value).toBe('Warsaw');
        expect(app.find('settings-unsaved-notice')).toBeNull();
      } finally {
        await app.unmount();
      }
    });

    it('remembers the theme when it is switched, and keeps every other setting', async () => {
      let stored = makeInitialData().settings;
      const saveAppSettings = vi.fn(async (s: AppSettings) => (stored = s));
      const app = await mountApp({}, { teka: { getAppSettings: async () => stored, saveAppSettings } });
      try {
        const before = stored;
        expect(app.find('topbar-theme-btn')!.getAttribute('aria-pressed')).toBe('false');
        await app.click('topbar-theme-btn');
        expect(app.find('topbar-theme-btn')!.getAttribute('aria-pressed')).toBe('true');
        expect(saveAppSettings).toHaveBeenCalledExactlyOnceWith({ ...before, theme: 'dark' });
      } finally {
        await app.unmount();
      }
    });

    it('saves a restored settings edit on top of what changed in the meantime', async () => {
      let stored = makeInitialData().settings;
      const saveArtistProfile = vi.fn(async (p: ArtistProfile) => p);
      const saveAppSettings = vi.fn(async (s: AppSettings) => s);
      const app = await mountApp(
        { showSettings: true },
        {
          teka: {
            getAppSettings: async () => stored,
            saveUserProfile: async (u: UserProfile) => u,
            saveArtistProfile,
            saveAppSettings,
          },
        },
      );
      try {
        await app.type('settings-default-city', 'Krakow');
        await app.click('settings-modal-close');
        // For example the grid density, which is stored without Settings.
        stored = { ...stored, gridColumns: 7 };
        await app.click('topbar-settings-btn');

        await act(async () => {
          app
            .find('settings-modal')!
            .dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
        });
        await app.settle();
        expect(saveArtistProfile.mock.calls[0][0].defaultCity).toBe('Krakow');
        expect(saveAppSettings.mock.calls[0][0].gridColumns).toBe(7);
        expect(app.find('settings-unsaved-notice')).toBeNull();

        await app.click('settings-modal-close');
        expect(await app.closeWindowAsks()).toBe(false);
      } finally {
        await app.unmount();
      }
    });

    it('keeps a settings edit with its own vault', async () => {
      const app = await mountApp({ showSettings: true });
      try {
        await app.type('settings-default-city', 'Krakow');
        await app.setVaultActive();
        expect(app.switchVault).toHaveBeenLastCalledWith('vault-b');
        expect(app.find('settings-default-city')!.value).toBe('Warsaw');
        expect(app.find('settings-unsaved-notice')).toBeNull();

        await app.setVaultActive();
        expect(app.switchVault).toHaveBeenLastCalledWith('vault-a');
        expect(app.find('settings-default-city')!.value).toBe('Krakow');
        expect(app.find('settings-unsaved-notice')).not.toBeNull();
      } finally {
        await app.unmount();
      }
    });
  });

  it('opens an unlisted vault directly without a Switch? confirmation modal and keeps existing vaults remembered', async () => {
    const artist: UserProfile = { displayName: 'Marcel Broodthaers', role: 'artist' };
    const folder = '/vaults/other-studio';
    const addVault = vi.fn(async (_input: Record<string, unknown>) => {
      throw new Error('The folder could not be opened.');
    });
    const app = await mountApp(
      { userProfile: artist },
      {
        teka: {
          getUserProfile: async () => artist,
          pickArchiveFolder: async () => folder,
          checkVaultFolder: async () => ({ status: 'new' }),
          addVault,
        },
      },
    );
    try {
      await app.click('vault-switcher-trigger');
      await app.click('vault-switcher-add');
      expect(app.find('artist-replace-vault-modal')).toBeNull();
      expect(addVault).toHaveBeenCalledExactlyOnceWith({ path: folder, replaceExisting: false });
      expect(app.container.textContent).toContain('The folder could not be opened.');
    } finally {
      await app.unmount();
    }
  });

  it('App holds external changes back during Import and replays them once on return to Browse', async () => {
    const app = await mountApp({ stage: 'ingest' });
    try {
      await app.notifyExternalChange();
      await app.notifyExternalChange();
      expect(app.rescanArchive).not.toHaveBeenCalled();

      await app.pressStageShortcut('1');
      expect(app.rescanArchive).toHaveBeenCalledTimes(1);

      await app.notifyExternalChange();
      expect(app.rescanArchive).toHaveBeenCalledTimes(2);

      await app.pressStageShortcut('i');
      await app.notifyExternalChange();
      expect(app.rescanArchive).toHaveBeenCalledTimes(2);
    } finally {
      await app.unmount();
    }
  });

  it('a gallerist opening a vault starts on Gallery, with its four areas and a first step', async () => {
    const app = await mountApp({ showSettings: true });
    try {
      await app.setVaultActive();
      for (const area of [
        'gallery-area',
        'gallery-represented',
        'gallery-artist-vaults',
        'gallery-exhibitions',
        'gallery-first-step',
        'gallery-create',
      ]) {
        expect(app.find(area), area).not.toBeNull();
      }
      expect(app.find('gallery-open-archive')).toBeNull();
    } finally {
      await app.unmount();
    }
  });

  it('a connected represented artist has Open archive, which opens the linked archive', async () => {
    const openLinkedArchive = vi.fn(async (_id: string) => {
      throw new Error('Not opened in this test.');
    });
    const app = await mountApp(
      { showSettings: true },
      {
        teka: {
          openLinkedArchive,
          switchVault: async (id: string) => ({
            summary: {
              archiveRootNfc: `/vaults/${id}`,
              archiveHash: id,
              totalFiles: 0,
              totalStacks: 0,
              unclassifiedCount: 0,
              cloudOnlyCount: 0,
              missingJpegCount: 0,
              years: [],
              mediums: [],
              eventKinds: [],
            },
            state: {
              vaults: [{ id, path: `/vaults/${id}`, label: id, artistName: null }],
              activeVaultId: id,
              archives: [
                { archiveId: 'arc-1', name: 'Artist', vaultId: 'linked-1', path: '/artist' },
              ],
            },
          }),
          getGalleristInfo: async () => ({
            ok: true,
            value: {
              info: {
                galleryId: null,
                position: '',
                artistVaults: [{ personId: 'per_1', vaultId: 'linked-1' }],
              },
              revision: '1',
              vaultChoices: [{ vaultId: 'linked-1', name: 'Artist', kind: 'linked' }],
            },
          }),
        },
      },
    );
    try {
      await app.setVaultActive();
      await app.click('gallery-open-archive');
      expect(openLinkedArchive).toHaveBeenCalledExactlyOnceWith('arc-1');
    } finally {
      await app.unmount();
    }
  });

  it('switching vault in App remounts the settings form and drops changes queued for the old vault', async () => {
    const artist: UserProfile = { displayName: 'Marcel Broodthaers', role: 'artist' };
    const app = await mountApp(
      { stage: 'ingest', showSettings: true, userProfile: artist },
      { teka: { getUserProfile: async () => artist } },
    );
    try {
      await app.notifyExternalChange();
      const formBefore = app.container.querySelector('[data-testid="settings-modal"]');
      expect(formBefore).not.toBeNull();

      const setActive = app.container
        .querySelectorAll('[data-testid="settings-vault-item"]')
        .flatMap((item) => item.querySelectorAll('button'))
        .find((btn) => btn.textContent.trim() === 'Set active');
      expect(setActive).toBeDefined();
      await act(async () => setActive!.click());
      await app.settle();
      expect(app.switchVault).toHaveBeenCalledWith('vault-b');

      // A new form element means a remount: no draft of vault A survives into vault B.
      const formAfter = app.container.querySelector('[data-testid="settings-modal"]');
      expect(formAfter).not.toBeNull();
      expect(formAfter === formBefore).toBe(false);

      // Opening a vault returns to Browse; the change queued for vault A must not replay there.
      expect(app.find('gallery-view')).toBeNull();
      expect(app.rescanArchive).not.toHaveBeenCalled();
      await app.notifyExternalChange();
      expect(app.rescanArchive).toHaveBeenCalledTimes(1);
    } finally {
      await app.unmount();
    }
  });

  it('reloads form when activeVaultId changes while mounted, preserves both vaults, and allows normal save in A', async () => {
    const tmpRoot = createTempDir('teka-p28-isolation-');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const vaultADir = path.join(tmpRoot, 'vault-a');
    const vaultBDir = path.join(tmpRoot, 'vault-b');
    fs.mkdirSync(vaultADir, { recursive: true });
    fs.mkdirSync(vaultBDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const stubExiftool = { close: async () => {} } as unknown as ExifToolEngine;
    const svc = new ArchiveService(platform, stubExiftool);

    const addedA = await svc.addVault({ path: vaultADir, label: 'Vault A' });
    const vaultAId = addedA.vault.id;
    svc.completeFirstRunIdentity({
      displayName: 'Artist A',
      role: 'artist',
      mainLanguage: 'pl',
      secondLanguage: 'en',
    });
    svc.saveArtistProfile({
      ...svc.getArtistProfile(),
      artistName: 'Artist A',
      defaultCity: 'Warsaw',
      defaultCountry: 'Poland',
    });

    const addedB = await svc.addVault({ path: vaultBDir, label: 'Vault B' });
    const vaultBId = addedB.vault.id;
    svc.completeFirstRunIdentity({
      displayName: 'Artist B',
      role: 'artist',
      mainLanguage: 'en',
      secondLanguage: 'fr',
    });
    svc.saveArtistProfile({
      ...svc.getArtistProfile(),
      artistName: 'Artist B',
      defaultCity: 'Berlin',
      defaultCountry: 'Germany',
    });

    await svc.switchVault(vaultAId);

    const { doc, container, cleanup } = installDomHarness({
      getUserProfile: async () => svc.getUserProfile(),
      getArtistProfile: async () => svc.getArtistProfile(),
      getAppSettings: async () => svc.getAppSettings(),
      getPreferencesPath: async () => svc.getPreferencesPath(),
      getVaultLanguages: async () => svc.getVaultLanguages(),
      saveUserProfile: async (u: UserProfile) => svc.saveUserProfile(u),
      saveArtistProfile: async (p: ArtistProfile, expectedVaultId?: string | null) =>
        svc.saveArtistProfile(p, expectedVaultId),
      saveVaultLanguages: async (l: VaultLanguages, expectedVaultId?: string | null) =>
        svc.saveVaultLanguages(l, expectedVaultId),
      saveAppSettings: async (s: AppSettings) => svc.saveAppSettings(s),
    });

    const nativeValueSetter = Object.getOwnPropertyDescriptor(
      FakeElement.prototype,
      'value',
    )?.set;
    const setInputValue = async (el: FakeElement, text: string): Promise<void> => {
      await act(async () => {
        if (doc.activeElement !== el) {
          const prev = doc.activeElement;
          doc.activeElement = el;
          if (prev && prev !== doc.body) {
            prev.dispatchEvent(new FakeEvent('focusout', { bubbles: true }));
          }
          el.dispatchEvent(new FakeEvent('focusin', { bubbles: true }));
        }
        nativeValueSetter?.call(el, text);
        el.dispatchEvent(new FakeEvent('input', { bubbles: true }));
        el.dispatchEvent(new FakeEvent('keyup', { bubbles: true }));
      });
    };

    const flush = async () => {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 15));
      });
    };

    const root = createRoot(container as unknown as Element);
    let pendingSwitch: Promise<void> | null = null;
    const renderWithState = async (vs: VaultState) => {
      await act(async () => {
        root.render(
          React.createElement(settingsDrawerMod.SettingsDrawer, {
            onClose: () => {},
            onSettingsSaved: () => {},
            onUserProfileSaved: () => {},
            vaultState: vs,
            onAddVault: () => {},
            onSwitchVault: (id: string) => {
              pendingSwitch = svc.switchVault(id).then((res) => renderWithState(res.state));
            },
            onUpdateVault: async (id: string, patch) => {
              svc.updateVault(id, patch);
            },
            onRemoveVault: async () => {},
          }),
        );
      });
    };

    const saveProfileSpy = vi.spyOn(svc, 'saveArtistProfile');
    // The last write of a save: once it has run, the whole form is persisted.
    const saveSettingsSpy = vi.spyOn(svc, 'saveAppSettings');
    try {
      await renderWithState(svc.getVaultState());
      await flush();

      const cityInput = container.querySelector('[data-testid="settings-default-city"]');
      expect(cityInput).not.toBeNull();
      expect(cityInput!.value).toBe('Warsaw');

      // Normal save in vault A still works.
      await setInputValue(cityInput!, 'Krakow');
      const formA = container.querySelector('[data-testid="settings-modal"]')!;
      await act(async () => {
        formA.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
      });
      await vi.waitFor(async () => {
        await flush();
        expect(svc.getArtistProfile().defaultCity).toBe('Krakow');
        expect(saveSettingsSpy).toHaveBeenCalledTimes(1);
      });
      expect(svc.getVaultLanguages()).toEqual({ mainLanguage: 'pl', secondLanguage: 'en' });

      // Click "Set active" on vault B while drawer remains mounted.
      const vaultItems = container.querySelectorAll('[data-testid="settings-vault-item"]');
      const setActiveBtn = vaultItems
        .flatMap((item) => item.querySelectorAll('button'))
        .find((btn) => btn.textContent?.trim() === 'Set active');
      expect(setActiveBtn).toBeTruthy();

      await act(async () => {
        setActiveBtn!.click();
      });
      // The switch does real file I/O; a fixed delay is not enough on a loaded machine.
      expect(pendingSwitch).not.toBeNull();
      await pendingSwitch;
      await flush();

      expect(svc.getVaultState().activeVaultId).toBe(vaultBId);
      const cityInputAfterSwitch = container.querySelector('[data-testid="settings-default-city"]');
      const mainLangAfterSwitch = container.querySelector('[data-testid="settings-main-language"]');
      const secondLangAfterSwitch = container.querySelector(
        '[data-testid="settings-second-language"]',
      );
      expect(cityInputAfterSwitch!.value).toBe('Berlin');
      expect(mainLangAfterSwitch!.options.find((o) => o.selected)?.value).toBe('en');
      expect(secondLangAfterSwitch!.options.find((o) => o.selected)?.value).toBe('fr');

      // Save while in B: B stays B and A stays A.
      saveProfileSpy.mockClear();
      const formB = container.querySelector('[data-testid="settings-modal"]')!;
      await act(async () => {
        formB.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
      });
      await vi.waitFor(async () => {
        await flush();
        expect(saveSettingsSpy).toHaveBeenCalledTimes(2);
      });
      expect(saveProfileSpy).toHaveBeenCalledTimes(1);
      expect(saveProfileSpy).toHaveBeenCalledWith(
        expect.objectContaining({ defaultCity: 'Berlin' }),
        vaultBId,
      );

      expect(svc.getArtistProfile().artistName).toBe('Artist B');
      expect(svc.getArtistProfile().defaultCity).toBe('Berlin');
      expect(svc.getVaultLanguages()).toEqual({ mainLanguage: 'en', secondLanguage: 'fr' });

      await svc.switchVault(vaultAId);
      expect(svc.getArtistProfile().artistName).toBe('Artist A');
      expect(svc.getArtistProfile().defaultCity).toBe('Krakow');
      expect(svc.getVaultLanguages()).toEqual({ mainLanguage: 'pl', secondLanguage: 'en' });
    } finally {
      await act(async () => {
        root.unmount();
      });
      cleanup();
      await svc.close();
      cleanupTempDir(tmpRoot);
    }
  });

  it('rejects stale expectedVaultId in ArchiveService, persistSettingsForm, and race-switched SettingsDrawer', async () => {
    const tmpRoot = createTempDir('teka-p28-mismatch-');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const vaultADir = path.join(tmpRoot, 'vault-a');
    const vaultBDir = path.join(tmpRoot, 'vault-b');
    fs.mkdirSync(vaultADir, { recursive: true });
    fs.mkdirSync(vaultBDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const stubExiftool = { close: async () => {} } as unknown as ExifToolEngine;
    const svc = new ArchiveService(platform, stubExiftool);

    const addedA = await svc.addVault({ path: vaultADir, label: 'Vault A' });
    const vaultAId = addedA.vault.id;
    svc.completeFirstRunIdentity({
      displayName: 'Artist A',
      role: 'artist',
      mainLanguage: 'pl',
      secondLanguage: 'en',
    });
    svc.saveArtistProfile({
      ...svc.getArtistProfile(),
      artistName: 'Artist A',
      defaultCity: 'Warsaw',
    });

    const addedB = await svc.addVault({ path: vaultBDir, label: 'Vault B' });
    const vaultBId = addedB.vault.id;
    svc.completeFirstRunIdentity({
      displayName: 'Artist B',
      role: 'artist',
      mainLanguage: 'en',
      secondLanguage: 'fr',
    });
    svc.saveArtistProfile({
      ...svc.getArtistProfile(),
      artistName: 'Artist B',
      defaultCity: 'Berlin',
    });

    // Direct ArchiveService guard while B is open.
    expect(() =>
      svc.saveArtistProfile(
        { ...svc.getArtistProfile(), artistName: 'Artist A', defaultCity: 'Warsaw' },
        vaultAId,
      ),
    ).toThrow(/expected active vault/i);
    expect(() =>
      svc.saveVaultLanguages({ mainLanguage: 'pl', secondLanguage: 'de' }, vaultAId),
    ).toThrow(/expected active vault/i);
    expect(svc.getArtistProfile().artistName).toBe('Artist B');
    expect(svc.getArtistProfile().defaultCity).toBe('Berlin');
    expect(svc.getVaultLanguages()).toEqual({ mainLanguage: 'en', secondLanguage: 'fr' });

    // Renderer persistSettingsForm guard rejects before any writer runs.
    const calls: string[] = [];
    const initial = makeInitialData();
    await expect(
      settingsDrawerMod.persistSettingsForm({
        userProfile: initial.userProfile,
        identityLocked: true,
        vaultState: {
          vaults: [
            { id: vaultAId, path: vaultADir, label: 'Vault A', artistName: null },
            { id: vaultBId, path: vaultBDir, label: 'Vault B', artistName: null },
          ],
          activeVaultId: vaultBId,
        },
        vaultDrafts: {},
        profile: initial.profile,
        defaultTypeText: '',
        settings: initial.settings,
        vaultLanguages: { mainLanguage: 'pl', secondLanguage: 'en' },
        expectedVaultId: vaultAId,
        saveUserProfile: async (u) => {
          calls.push('user');
          return u;
        },
        saveArtistProfile: async (p) => {
          calls.push('artist');
          return p;
        },
        saveVaultLanguages: async (l) => {
          calls.push('languages');
          return l;
        },
        onUpdateVault: async () => {
          calls.push('vault');
        },
        saveAppSettings: async (s) => {
          calls.push('settings');
          return s;
        },
      }),
    ).rejects.toThrow(/loaded for vault/i);
    expect(calls).toEqual([]);

    // Race simulation: drawer loaded for A, main switches to B behind renderer's back, Save fails cleanly.
    await svc.switchVault(vaultAId);
    const staleVaultState = svc.getVaultState();
    const { container, cleanup } = installDomHarness({
      getUserProfile: async () => svc.getUserProfile(),
      getArtistProfile: async () => svc.getArtistProfile(),
      getAppSettings: async () => svc.getAppSettings(),
      getPreferencesPath: async () => svc.getPreferencesPath(),
      getVaultLanguages: async () => svc.getVaultLanguages(),
      saveUserProfile: async (u: UserProfile) => svc.saveUserProfile(u),
      saveArtistProfile: async (p: ArtistProfile, expectedVaultId?: string | null) =>
        svc.saveArtistProfile(p, expectedVaultId),
      saveVaultLanguages: async (l: VaultLanguages, expectedVaultId?: string | null) =>
        svc.saveVaultLanguages(l, expectedVaultId),
      saveAppSettings: async (s: AppSettings) => svc.saveAppSettings(s),
    });

    const flush = async () => {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 15));
      });
    };

    const root = createRoot(container as unknown as Element);
    try {
      await act(async () => {
        root.render(
          React.createElement(settingsDrawerMod.SettingsDrawer, {
            onClose: () => {},
            onSettingsSaved: () => {},
            onUserProfileSaved: () => {},
            vaultState: staleVaultState,
            onAddVault: () => {},
            onSwitchVault: () => {},
            onUpdateVault: async () => {},
            onRemoveVault: async () => {},
          }),
        );
      });
      await flush();

      // Switch main to B behind the drawer's back.
      await svc.switchVault(vaultBId);

      const form = container.querySelector('[data-testid="settings-modal"]')!;
      await act(async () => {
        form.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
      });
      await flush();

      expect(container.textContent).toMatch(/expected active vault/i);
      expect(svc.getUserProfile().displayName).toBe('Artist B');
      expect(svc.getArtistProfile().artistName).toBe('Artist B');
      expect(svc.getArtistProfile().defaultCity).toBe('Berlin');
      expect(svc.getVaultLanguages()).toEqual({ mainLanguage: 'en', secondLanguage: 'fr' });

      await svc.switchVault(vaultAId);
      expect(svc.getUserProfile().displayName).toBe('Artist A');
      expect(svc.getArtistProfile().artistName).toBe('Artist A');
      expect(svc.getArtistProfile().defaultCity).toBe('Warsaw');
      expect(svc.getVaultLanguages()).toEqual({ mainLanguage: 'pl', secondLanguage: 'en' });
    } finally {
      await act(async () => {
        root.unmount();
      });
      cleanup();
      await svc.close();
      cleanupTempDir(tmpRoot);
    }
  });
});
});
