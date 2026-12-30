import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { parseDualLayerMetadata } from '../../src/core/metadata/reader';
import { buildDualLayerWritePlan } from '../../src/core/metadata/write-plan';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { EventParticipant } from '../../src/shared/event-participants';
import type { MetadataSaveCommandInput } from '../../src/shared/history';
import type { MediumPart } from '../../src/shared/medium-parts';
import type {
  ArchiveSummary,
  ArtworkObjectEntry,
  ArtworkSummary,
  BatchMetadataPatch,
  DualLayerMetadata,
  EventKind,
  FileRecord,
  ImageStack,
  RoutingDestination,
  ShowKind,
} from '../../src/shared/types';
import type { DetailsFormState, DetailsSelectionContext } from '../../src/shared/work-draft';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

/** The draft holds no event facts (91 s5); the form mapping still takes them. */
const NO_EVENT_FACTS = {
  openingDate: '',
  closingDate: '',
  eventKind: null,
  venue: '',
  city: '',
  country: '',
  countryCode: null,
  curator: [] as string[],
};

interface DetailsSingleDraftSnapshot {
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
  imageVariant: string;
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
  shotNote: string;
  visibleWorks: ArtworkObjectEntry[];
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
  buildInitialSingleDraft: (stack: ImageStack) => DetailsSingleDraftSnapshot;
  isSingleDraftDirty: (baselineJson: string | null, current: DetailsSingleDraftSnapshot) => boolean;
  buildSingleSaveCommandInput: (
    shotKey: string,
    draft: DualLayerMetadata,
    propagate: boolean,
    renames?: 'apply' | 'preview',
  ) => MetadataSaveCommandInput;
}

interface WorkDraftModule {
  buildDetailsMetadata: (form: DetailsFormState, ctx: DetailsSelectionContext) => DualLayerMetadata;
}

function countEnclosingLabels(html: string, testId: string): number {
  const idx = html.indexOf(`data-testid="${testId}"`);
  expect(idx).toBeGreaterThan(-1);
  const before = html.slice(0, idx);
  let depth = 0;
  const tagRe = /<\/?label(?:\s|>)/gi;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(before)) !== null) {
    if (match[0].startsWith('</')) depth = Math.max(0, depth - 1);
    else depth += 1;
  }
  return depth;
}

function findInputTagByTestId(html: string, testId: string): string | null {
  const re = new RegExp(`<input\\b[^>]*data-testid="${testId}"[^>]*>`, 'i');
  return html.match(re)?.[0] ?? null;
}

function getAttr(tagHtml: string, attr: string): string | null {
  const re = new RegExp(`${attr}="([^"]*)"`, 'i');
  return tagHtml.match(re)?.[1] ?? null;
}

/**
 * Minimal DOM for React 19 `createRoot` + `act` when testing post-effect hydration of
 * `DetailsPanel` (such as switching `assetType` to `'view'` for exhibition view stacks).
 */
function createMinimalDom() {
  class FakeDomEvent {
    readonly type: string;
    readonly bubbles: boolean;
    readonly cancelable: boolean;
    target: unknown = null;
    currentTarget: unknown = null;
    defaultPrevented = false;

    constructor(type: string, init: { bubbles?: boolean; cancelable?: boolean } = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
    }

    preventDefault(): void {
      if (this.cancelable) this.defaultPrevented = true;
    }

    stopPropagation(): void {}
    stopImmediatePropagation(): void {}
  }

  class FakeDomTarget {
    private readonly _listeners = new Map<string, Array<(ev: FakeDomEvent) => void>>();

    addEventListener(type: string, fn: (ev: FakeDomEvent) => void): void {
      const list = this._listeners.get(type) ?? [];
      list.push(fn);
      this._listeners.set(type, list);
    }

    removeEventListener(type: string, fn: (ev: FakeDomEvent) => void): void {
      const list = this._listeners.get(type);
      if (!list) return;
      this._listeners.set(
        type,
        list.filter((entry) => entry !== fn),
      );
    }

    dispatchEvent(): boolean {
      return true;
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
      if (this.tagName === 'INPUT') this.type = 'text';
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

    get children(): FakeDomElement[] {
      return this.childNodes.filter(
        (child): child is FakeDomElement => child instanceof FakeDomElement,
      );
    }

    focus(): void {}
    blur(): void {}
    select(): void {}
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
      this.appendChild(this.documentElement);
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
    readonly teka: Record<string, unknown> = {};
    readonly Node = FakeDomNode;
    readonly Element = FakeDomElement;
    readonly HTMLElement = FakeDomElement;
    readonly HTMLInputElement = FakeDomElement;
    readonly HTMLButtonElement = FakeDomElement;
    readonly HTMLIFrameElement = FakeDomIFrameElement;
    readonly Event = FakeDomEvent;

    constructor(document: FakeDomDocument) {
      super();
      this.document = document;
      this.window = this;
      document.defaultView = this;
    }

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
  }

  const document = new FakeDomDocument();
  const windowObj = new FakeDomWindow(document);
  const container = document.createElement('div');
  document.body.appendChild(container);

  const g = globalThis as Record<string, unknown>;
  const keys = [
    'window',
    'document',
    'Node',
    'Element',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLButtonElement',
    'HTMLIFrameElement',
    'Event',
    'IS_REACT_ACT_ENVIRONMENT',
  ] as const;

  const previous = new Map<string, { present: boolean; value: unknown }>();
  for (const key of keys) {
    previous.set(key, {
      present: Object.prototype.hasOwnProperty.call(g, key),
      value: g[key],
    });
  }

  g.window = windowObj;
  g.document = document;
  g.Node = FakeDomNode;
  g.Element = FakeDomElement;
  g.HTMLElement = FakeDomElement;
  g.HTMLInputElement = FakeDomElement;
  g.HTMLButtonElement = FakeDomElement;
  g.HTMLIFrameElement = FakeDomIFrameElement;
  g.Event = FakeDomEvent;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  return {
    container,
    restore(): void {
      for (const key of keys) {
        const prev = previous.get(key);
        if (prev?.present) g[key] = prev.value;
        else delete g[key];
      }
    },
  };
}

function makeArtworkEntry(overrides: Partial<ArtworkObjectEntry> = {}): ArtworkObjectEntry {
  return {
    invNo: 'TK-26-DVR1',
    title: 'Untitled Study',
    creator: 'Katarzyna Kobro',
    creators: ['Katarzyna Kobro'],
    year: '2025',
    medium: 'oil on canvas',
    heightCm: 40,
    widthCm: 30,
    depthCm: null,
    dimensionsRaw: '40 × 30 cm',
    copyright: null,
    ...overrides,
  };
}

function makeMetadata(overrides: Partial<DualLayerMetadata> = {}): DualLayerMetadata {
  return {
    assetType: 'artwork',
    shotVariant: 'crop',
    artworks: [makeArtworkEntry()],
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
    ...overrides,
  };
}

function makeFileRecord(shotKey: string, fileNameNfc: string, assetRole: FileRecord['assetRole']): FileRecord {
  const dot = fileNameNfc.lastIndexOf('.');
  const extension = dot >= 0 ? fileNameNfc.slice(dot).toLowerCase() : '.jpg';
  const parentDirNfc = path.dirname(shotKey);
  return {
    fileId: `file-${fileNameNfc}`,
    rawFsPath: `${shotKey}${extension}`,
    canonicalNfcPath: `${shotKey}${extension}`,
    relativeNfcPath: `2025/nowy-obraz/${fileNameNfc}`,
    parentDirNfc,
    logicalParentDirNfc: parentDirNfc,
    fileNameNfc,
    extension,
    shotKey,
    assetRole,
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
}

function makeArtworkStack(opts: {
  metadata: DualLayerMetadata | null;
  parsedImageVariant?: string | null;
}): ImageStack {
  const shotKey = '/vault/2025/2025_001/2025_001_web_crop';
  const file = makeFileRecord(shotKey, '2025_001_web_crop.jpg', 'work_stack');
  return {
    shotKey,
    baseName: '2025_001_web_crop',
    displayTitle: 'Untitled Study',
    logicalParentDirNfc: '/vault/2025/2025_001',
    relativeFolderNfc: '2025/2025_001',
    year: '2025',
    assetRole: 'work_stack',
    files: [file],
    previewFile: file,
    metadata: opts.metadata,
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
      ...(opts.parsedImageVariant !== undefined ? { imageVariant: opts.parsedImageVariant } : {}),
      venue: null,
    },
  };
}

function makeViewStack(shotNote: string | null = 'Wide gallery wall'): ImageStack {
  const shotKey = '/vault/2025/show/2025_install_01';
  const file = makeFileRecord(shotKey, '2025_install_01.jpg', 'exhibition_view');
  return {
    shotKey,
    baseName: '2025_install_01',
    displayTitle: 'Winter Exhibition',
    logicalParentDirNfc: '/vault/2025/show',
    relativeFolderNfc: '2025/show',
    year: '2025',
    assetRole: 'exhibition_view',
    files: [file],
    previewFile: file,
    metadata: makeMetadata({
      assetType: 'view',
      shotVariant: 'Installation view',
      artworks: [],
      eventTitle: 'Winter Exhibition',
      ...(shotNote !== null ? { shotNote } : {}),
    }),
    hasJpeg: true,
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: 1024,
    latestMtimeMs: 1_700_000_000_000,
    parsed: {
      year: '2025',
      title: 'Winter Exhibition',
      dimensionsRaw: null,
      shotVariant: 'install',
      venue: 'Test Gallery',
    },
  };
}

describe('DetailsPanel UI & draft helpers for imageVariant and shotNote', () => {
  let server: ViteDevServer | undefined;
  let detailsPanelMod: DetailsPanelModule | undefined;
  let workDraftMod: WorkDraftModule | undefined;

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
    workDraftMod = (await server.ssrLoadModule(
      '/src/shared/work-draft.ts',
    )) as unknown as WorkDraftModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  function renderDetailsStatic(stack: ImageStack): string {
    const globalWithWindow = globalThis as unknown as { window?: unknown };
    const hadWindow = Object.prototype.hasOwnProperty.call(globalWithWindow, 'window');
    const prevWindow = globalWithWindow.window;
    globalWithWindow.window = {};
    try {
      return renderToStaticMarkup(
        React.createElement(detailsPanelMod!.DetailsPanel, {
          summary: null,
          selectedStacks: [stack],
          allArtworks: [],
          onSaveStackMetadata: async () => {},
          onBatchSaveMetadata: async () => {},
        }),
      );
    } finally {
      if (hadWindow) globalWithWindow.window = prevWindow;
      else delete globalWithWindow.window;
    }
  }

  it('1. artwork stack renders Shot Variant, Image variant, and Note inputs hydrated with saved values and parsed fallback', () => {
    const savedStack = makeArtworkStack({
      metadata: makeMetadata({
        shotVariant: 'crop',
        imageVariant: 'no background',
        shotNote: 'DSC_0412.JPG',
      }),
    });
    const html = renderDetailsStatic(savedStack);

    expect(html).toContain('data-testid="details-variant-select"');
    expect(countEnclosingLabels(html, 'details-variant-select')).toBe(0);

    const imageVariantInput = findInputTagByTestId(html, 'details-image-variant-input');
    expect(imageVariantInput).not.toBeNull();
    expect(getAttr(imageVariantInput!, 'aria-label')).toBe('Image variant');
    expect(getAttr(imageVariantInput!, 'value')).toBe('no background');

    const shotNoteInput = findInputTagByTestId(html, 'details-shot-note-input');
    expect(shotNoteInput).not.toBeNull();
    expect(getAttr(shotNoteInput!, 'aria-label')).toBe('Note');
    expect(getAttr(shotNoteInput!, 'value')).toBe('DSC_0412.JPG');

    const fallbackStack = makeArtworkStack({
      metadata: null,
      parsedImageVariant: 'cutout',
    });
    const fallbackHtml = renderDetailsStatic(fallbackStack);
    const fallbackInput = findInputTagByTestId(fallbackHtml, 'details-image-variant-input');
    expect(fallbackInput).not.toBeNull();
    expect(getAttr(fallbackInput!, 'value')).toBe('cutout');
    const fallbackNoteInput = findInputTagByTestId(fallbackHtml, 'details-shot-note-input');
    expect(fallbackNoteInput).not.toBeNull();
    expect(getAttr(fallbackNoteInput!, 'value')).toBe('');
  });

  it('2. exhibition view stack renders details-shot-note-input and omits details-image-variant-input', async () => {
    const viewStack = makeViewStack('Opening night view');
    const dom = createMinimalDom();
    let root: Root | null = null;
    try {
      root = createRoot(dom.container as unknown as Element);
      await act(async () => {
        root!.render(
          React.createElement(detailsPanelMod!.DetailsPanel, {
            summary: null,
            selectedStacks: [viewStack],
            allArtworks: [],
            onSaveStackMetadata: async () => {},
            onBatchSaveMetadata: async () => {},
          }),
        );
      });

      const noteInput = dom.container.querySelector('[data-testid="details-shot-note-input"]');
      expect(noteInput).not.toBeNull();
      expect(noteInput!.value).toBe('Opening night view');
      expect(dom.container.querySelector('[data-testid="details-image-variant-input"]')).toBeNull();
    } finally {
      const mountedRoot = root;
      if (mountedRoot) {
        await act(async () => {
          mountedRoot.unmount();
        });
      }
      dom.restore();
    }
  });

  it('3. draft helpers track dirty state, emit null when cleared, and preserve preservedFileName', () => {
    const savedStack = makeArtworkStack({
      metadata: makeMetadata({
        shotVariant: 'crop',
        imageVariant: 'no background',
        shotNote: 'DSC_0412.JPG',
        preservedFileName: 'DSC_0412.JPG',
      }),
    });

    const initialDraft = detailsPanelMod!.buildInitialSingleDraft(savedStack);
    expect(initialDraft.imageVariant).toBe('no background');
    expect(initialDraft.shotNote).toBe('DSC_0412.JPG');

    const parsedFallbackDraft = detailsPanelMod!.buildInitialSingleDraft(
      makeArtworkStack({ metadata: null, parsedImageVariant: 'cutout' }),
    );
    expect(parsedFallbackDraft.imageVariant).toBe('cutout');

    const baselineJson = JSON.stringify(initialDraft);
    expect(detailsPanelMod!.isSingleDraftDirty(baselineJson, { ...initialDraft })).toBe(false);
    expect(
      detailsPanelMod!.isSingleDraftDirty(baselineJson, {
        ...initialDraft,
        imageVariant: 'cutout',
      }),
    ).toBe(true);
    expect(
      detailsPanelMod!.isSingleDraftDirty(baselineJson, {
        ...initialDraft,
        shotNote: 'Updated note',
      }),
    ).toBe(true);

    const toForm = (draft: DetailsSingleDraftSnapshot): DetailsFormState => ({
      assetType: draft.assetType,
      title: draft.title,
      creators: draft.creators,
      year: draft.year,
      heightStr: draft.heightStr,
      widthStr: draft.widthStr,
      depthStr: draft.depthStr,
      mediumParts: draft.mediumParts,
      artworkTypesList: draft.artworkTypesList,
      shotVariant: draft.shotVariant,
      imageVariant: draft.imageVariant,
      shotNote: draft.shotNote,
      visibleWorks: draft.visibleWorks,
      eventTitle: draft.eventTitle,
      ...NO_EVENT_FACTS,
      eventParticipants: draft.eventParticipants,
      participantsEdited: draft.participantsEdited,
      photographer: draft.photographer,
      credit: draft.credit,
      copyright: draft.copyright,
      destinations: draft.destinations,
      captionExtra: draft.captionExtra,
    });

    const clearedMetadata = workDraftMod!.buildDetailsMetadata(
      toForm({
        ...initialDraft,
        imageVariant: '   ',
        shotNote: '',
      }),
      {
        metadata: savedStack.metadata,
        dimensionsRawFallback: savedStack.parsed.dimensionsRaw,
      },
    );

    expect(clearedMetadata.imageVariant).toBeNull();
    expect(clearedMetadata.shotNote).toBeNull();
    expect(clearedMetadata.preservedFileName).toBe('DSC_0412.JPG');

    const cmdInput = detailsPanelMod!.buildSingleSaveCommandInput(
      savedStack.shotKey,
      clearedMetadata,
      false,
      'preview',
    );
    expect(cmdInput).toEqual({
      items: [{ shotKey: savedStack.shotKey, metadata: clearedMetadata }],
      renames: 'preview',
    });
  });
});

describe('DetailsPanel imageVariant & shotNote on-disk rename, undo/redo, and JPEG derivation', () => {
  let engine: PersistentExifToolEngine;
  const tempRoots: string[] = [];
  let stampSeq = 0;

  beforeAll(() => {
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    for (const root of tempRoots) cleanupTempDir(root);
  });

  const work = (opts: { invNo: string; title: string; year?: string }): ArtworkObjectEntry => ({
    invNo: opts.invNo,
    title: opts.title,
    creator: 'Katarzyna Kobro',
    year: opts.year ?? '2026',
    medium: 'oil on canvas',
    heightCm: 40,
    widthCm: 30,
    depthCm: null,
    dimensionsRaw: '40 × 30 cm',
    copyright: null,
  });

  const workMeta = (
    entry: ArtworkObjectEntry,
    opts: {
      shotVariant?: string | null;
      imageVariant?: string | null;
      shotNote?: string | null;
      preservedFileName?: string | null;
    } = {},
  ): DualLayerMetadata => ({
    assetType: 'artwork',
    shotVariant: opts.shotVariant === undefined ? 'crop' : opts.shotVariant,
    ...(opts.imageVariant !== undefined ? { imageVariant: opts.imageVariant } : {}),
    ...(opts.shotNote !== undefined ? { shotNote: opts.shotNote } : {}),
    ...(opts.preservedFileName !== undefined ? { preservedFileName: opts.preservedFileName } : {}),
    artworks: [entry],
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
  });

  async function stampFile(
    target: string,
    metadata: DualLayerMetadata,
    opts: { width?: number; height?: number; color?: { r: number; g: number; b: number } } = {},
  ): Promise<void> {
    fs.writeFileSync(
      target,
      await makeJpegBuffer(opts.width ?? 96, opts.height ?? 72, opts.color),
    );
    stampSeq += 1;
    const plan = buildDualLayerWritePlan({
      ...metadata,
      documentId: `xmp.did:dvr-${stampSeq}`,
    });
    const staged = `${target}.staged`;
    await engine.writeMetadataToStaging(target, staged, plan.args, plan.jsonPayload, {
      strictWarnings: true,
    });
    fs.renameSync(staged, target);
  }

  async function openVault(name: string): Promise<{
    service: ArchiveService;
    archiveDir: string;
  }> {
    const root = createTempDir(`teka-details-variant-${name}-`);
    tempRoots.push(root);
    const archiveDir = path.join(root, 'archive');
    fs.mkdirSync(archiveDir, { recursive: true });
    const service = new ArchiveService(
      createDefaultPlatformAdapter({
        cacheBaseDirOverride: path.join(root, 'cache'),
        configBaseDirOverride: path.join(root, 'config'),
      }),
      engine,
    );
    await service.openArchive(archiveDir);
    return { service, archiveDir };
  }

  function shotKeyForFile(service: ArchiveService, fileName: string): string {
    const stack = service
      .listStacks()
      .find((candidate) => candidate.files.some((file) => file.fileNameNfc === fileName));
    if (!stack) throw new Error(`No shot holds ${fileName}.`);
    return stack.shotKey;
  }

  async function readTagsAndMeta(target: string): Promise<{
    raw: Record<string, unknown>;
    meta: DualLayerMetadata;
  }> {
    const raw = await engine.readRawTags(target);
    return { raw, meta: parseDualLayerMetadata(raw) };
  }

  function snapshotTree(root: string): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const rel = path.relative(root, full);
        if (entry.isDirectory()) {
          out[rel] = { type: 'dir', mtimeMs: fs.statSync(full).mtimeMs };
          walk(full);
        } else {
          out[rel] = {
            type: 'file',
            mtimeMs: fs.statSync(full).mtimeMs,
            data: fs.readFileSync(full).toString('base64'),
          };
        }
      }
    };
    walk(root);
    return out;
  }

  it('1. adds, undoes, redoes, and clears imageVariant alongside shotVariant across master, _web, and .xmp sidecar', async () => {
    const { service, archiveDir } = await openVault('full-cycle');
    try {
      const invNo = 'TK-26-DVR1';
      const title = 'Nowy obraz';
      const folderName = 'nowy-obraz_40x30cm';
      const folder = path.join(archiveDir, '2026', folderName);
      const masterDir = path.join(folder, `${folderName}_master`);
      fs.mkdirSync(masterDir, { recursive: true });
      const entry = work({ invNo, title });

      const shot1MasterOld = path.join(masterDir, `${folderName}_master_crop.jpg`);
      const shot1WebOld = path.join(folder, `${folderName}_web_crop.jpg`);
      const shot1SidecarOld = path.join(masterDir, `${folderName}_master_crop.xmp`);
      await stampFile(
        shot1MasterOld,
        workMeta({ ...entry }, {
          shotVariant: 'crop',
          shotNote: 'DSC_0412.JPG',
          preservedFileName: 'DSC_0412.JPG',
        }),
      );
      await stampFile(
        shot1WebOld,
        workMeta({ ...entry }, {
          shotVariant: 'crop',
          shotNote: 'DSC_0412.JPG',
          preservedFileName: 'DSC_0412.JPG',
        }),
      );
      fs.writeFileSync(shot1SidecarOld, '<x:xmpmeta xmlns:x="adobe:ns:meta/"/>\n', 'utf8');

      const shot2Master = path.join(masterDir, `${folderName}_master_detail.jpg`);
      const shot2Web = path.join(folder, `${folderName}_web_detail.jpg`);
      await stampFile(
        shot2Master,
        workMeta({ ...entry }, { shotVariant: 'detail' }),
        { color: { r: 20, g: 130, b: 190 } },
      );
      await stampFile(
        shot2Web,
        workMeta({ ...entry }, { shotVariant: 'detail' }),
        { color: { r: 20, g: 130, b: 190 } },
      );
      const shot2MasterBytesBefore = fs.readFileSync(shot2Master);
      const shot2WebBytesBefore = fs.readFileSync(shot2Web);

      await service.rescanArchive();
      const shot1Key = shotKeyForFile(service, `${folderName}_web_crop.jpg`);
      const beforePreview = snapshotTree(archiveDir);

      // Preview save with imageVariant: 'no background'
      const preview = await service.saveMetadataCommand({
        items: [
          {
            shotKey: shot1Key,
            metadata: workMeta({ ...entry }, {
              shotVariant: 'crop',
              imageVariant: 'no background',
              shotNote: 'DSC_0412.JPG',
              preservedFileName: 'DSC_0412.JPG',
            }),
          },
        ],
        renames: 'preview',
      });
      expect(preview.ok).toBe(false);
      if (preview.ok) throw new Error('preview should require confirmation');
      expect(preview.code).toBe('RENAME_CONFIRMATION_REQUIRED');
      expect(preview.renamePreview).toEqual({
        folderName,
        currentFolder: folderName,
        folderCount: 0,
        fileCount: 3,
      });
      expect(snapshotTree(archiveDir)).toEqual(beforePreview);
      expect((await service.getMetadataHistoryStatus()).undoDepth).toBe(0);

      // Apply save
      const apply = await service.saveMetadataCommand({
        items: [
          {
            shotKey: shot1Key,
            metadata: workMeta({ ...entry }, {
              shotVariant: 'crop',
              imageVariant: 'no background',
              shotNote: 'DSC_0412.JPG',
              preservedFileName: 'DSC_0412.JPG',
            }),
          },
        ],
        renames: 'apply',
      });
      expect(apply.ok).toBe(true);

      const shot1MasterNew = path.join(masterDir, `${folderName}_master_crop_no-background.jpg`);
      const shot1WebNew = path.join(folder, `${folderName}_web_crop_no-background.jpg`);
      const shot1SidecarNew = path.join(masterDir, `${folderName}_master_crop_no-background.xmp`);
      expect(fs.existsSync(shot1MasterNew)).toBe(true);
      expect(fs.existsSync(shot1WebNew)).toBe(true);
      expect(fs.existsSync(shot1SidecarNew)).toBe(true);
      expect(fs.existsSync(shot1MasterOld)).toBe(false);
      expect(fs.existsSync(shot1WebOld)).toBe(false);
      expect(fs.existsSync(shot1SidecarOld)).toBe(false);

      expect(fs.existsSync(shot2Master)).toBe(true);
      expect(fs.existsSync(shot2Web)).toBe(true);
      expect(fs.readFileSync(shot2Master).equals(shot2MasterBytesBefore)).toBe(true);
      expect(fs.readFileSync(shot2Web).equals(shot2WebBytesBefore)).toBe(true);

      for (const filePath of [shot1MasterNew, shot1WebNew]) {
        const { raw, meta } = await readTagsAndMeta(filePath);
        expect(meta.imageVariant).toBe('no background');
        expect(meta.shotNote).toBe('DSC_0412.JPG');
        expect(raw['XMP-xmpMM:PreservedFileName']).toBe('DSC_0412.JPG');
      }
      expect((await service.getMetadataHistoryStatus()).undoDepth).toBe(1);

      // Undo
      const undo = await service.undoMetadataSave();
      expect(undo.ok).toBe(true);
      if (!undo.ok) throw new Error(undo.message);
      expect(undo.data.fileOpsReversed).toBe(3);
      expect(fs.existsSync(shot1MasterOld)).toBe(true);
      expect(fs.existsSync(shot1WebOld)).toBe(true);
      expect(fs.existsSync(shot1SidecarOld)).toBe(true);
      expect(fs.existsSync(shot1MasterNew)).toBe(false);
      expect(fs.existsSync(shot1WebNew)).toBe(false);
      expect(fs.existsSync(shot1SidecarNew)).toBe(false);
      const afterUndo = await readTagsAndMeta(shot1WebOld);
      expect(afterUndo.meta.imageVariant).toBeUndefined();
      expect(afterUndo.meta.preservedFileName).toBe('DSC_0412.JPG');

      // Redo
      const redo = await service.redoMetadataSave();
      expect(redo.ok).toBe(true);
      if (!redo.ok) throw new Error(redo.message);
      expect(redo.data.fileOpsReversed).toBe(3);
      expect(fs.existsSync(shot1MasterNew)).toBe(true);
      expect(fs.existsSync(shot1WebNew)).toBe(true);
      expect(fs.existsSync(shot1SidecarNew)).toBe(true);
      const afterRedo = await readTagsAndMeta(shot1WebNew);
      expect(afterRedo.meta.imageVariant).toBe('no background');
      expect(afterRedo.meta.preservedFileName).toBe('DSC_0412.JPG');

      // Change shotVariant to 'wall' and clear imageVariant in one save
      const shot1RenamedKey = shotKeyForFile(service, `${folderName}_web_crop_no-background.jpg`);
      const wallSave = await service.saveMetadataCommand({
        items: [
          {
            shotKey: shot1RenamedKey,
            metadata: workMeta({ ...entry }, {
              shotVariant: 'wall',
              imageVariant: null,
              shotNote: 'DSC_0412.JPG',
              preservedFileName: 'DSC_0412.JPG',
            }),
          },
        ],
        renames: 'apply',
      });
      expect(wallSave.ok).toBe(true);

      const shot1MasterWall = path.join(masterDir, `${folderName}_master_wall.jpg`);
      const shot1WebWall = path.join(folder, `${folderName}_web_wall.jpg`);
      const shot1SidecarWall = path.join(masterDir, `${folderName}_master_wall.xmp`);
      expect(fs.existsSync(shot1MasterWall)).toBe(true);
      expect(fs.existsSync(shot1WebWall)).toBe(true);
      expect(fs.existsSync(shot1SidecarWall)).toBe(true);
      expect(fs.existsSync(shot1MasterNew)).toBe(false);
      expect(fs.existsSync(shot1WebNew)).toBe(false);
      expect(fs.existsSync(shot1SidecarNew)).toBe(false);
      const afterWall = await readTagsAndMeta(shot1WebWall);
      expect(afterWall.meta.shotVariant).toBe('wall');
      expect(afterWall.meta.imageVariant).toBeUndefined();
      expect(afterWall.meta.preservedFileName).toBe('DSC_0412.JPG');

      const undoWall = await service.undoMetadataSave();
      expect(undoWall.ok).toBe(true);
      if (!undoWall.ok) throw new Error(undoWall.message);
      expect(undoWall.data.fileOpsReversed).toBe(3);
      expect(fs.existsSync(shot1MasterNew)).toBe(true);
      expect(fs.existsSync(shot1WebNew)).toBe(true);
      expect(fs.existsSync(shot1SidecarNew)).toBe(true);
      expect(fs.existsSync(shot1MasterWall)).toBe(false);
      expect(fs.existsSync(shot1WebWall)).toBe(false);
      expect(fs.existsSync(shot1SidecarWall)).toBe(false);
      const restoredNoBg = await readTagsAndMeta(shot1WebNew);
      expect(restoredNoBg.meta.shotVariant).toBe('crop');
      expect(restoredNoBg.meta.imageVariant).toBe('no background');
    } finally {
      await service.closeArchive();
    }
  });

  it('2. plain shot adds imageVariant alone, clears it back, and undoes cleanly', async () => {
    const { service, archiveDir } = await openVault('plain-shot');
    try {
      const invNo = 'TK-26-DVR2';
      const title = 'Nowy obraz';
      const folderName = 'nowy-obraz_40x30cm';
      const folder = path.join(archiveDir, '2026', folderName);
      const masterDir = path.join(folder, `${folderName}_master`);
      fs.mkdirSync(masterDir, { recursive: true });
      const entry = work({ invNo, title });

      const plainMaster = path.join(masterDir, `${folderName}_master.jpg`);
      const plainWeb = path.join(folder, `${folderName}_web.jpg`);
      await stampFile(plainMaster, workMeta({ ...entry }, { shotVariant: null }));
      await stampFile(plainWeb, workMeta({ ...entry }, { shotVariant: null }));
      await service.rescanArchive();

      const plainShotKey = shotKeyForFile(service, `${folderName}_web.jpg`);
      const addRes = await service.saveMetadataCommand({
        items: [
          {
            shotKey: plainShotKey,
            metadata: workMeta({ ...entry }, { shotVariant: null, imageVariant: 'cutout' }),
          },
        ],
        renames: 'apply',
      });
      expect(addRes.ok).toBe(true);

      const cutoutMaster = path.join(masterDir, `${folderName}_master_cutout.jpg`);
      const cutoutWeb = path.join(folder, `${folderName}_web_cutout.jpg`);
      expect(fs.existsSync(cutoutMaster)).toBe(true);
      expect(fs.existsSync(cutoutWeb)).toBe(true);
      expect(fs.existsSync(plainMaster)).toBe(false);
      expect(fs.existsSync(plainWeb)).toBe(false);
      expect((await readTagsAndMeta(cutoutWeb)).meta.imageVariant).toBe('cutout');

      // Undo restores plain names and clears imageVariant XMP
      const undoAdd = await service.undoMetadataSave();
      expect(undoAdd.ok).toBe(true);
      if (!undoAdd.ok) throw new Error(undoAdd.message);
      expect(undoAdd.data.fileOpsReversed).toBe(2);
      expect(fs.existsSync(plainMaster)).toBe(true);
      expect(fs.existsSync(plainWeb)).toBe(true);
      expect(fs.existsSync(cutoutMaster)).toBe(false);
      expect(fs.existsSync(cutoutWeb)).toBe(false);
      expect((await readTagsAndMeta(plainWeb)).meta.imageVariant).toBeUndefined();

      // Redo back to cutout, then clear imageVariant explicitly and undo back to cutout
      const redoAdd = await service.redoMetadataSave();
      expect(redoAdd.ok).toBe(true);

      const cutoutShotKey = shotKeyForFile(service, `${folderName}_web_cutout.jpg`);
      const clearRes = await service.saveMetadataCommand({
        items: [
          {
            shotKey: cutoutShotKey,
            metadata: workMeta({ ...entry }, { shotVariant: null, imageVariant: null }),
          },
        ],
        renames: 'apply',
      });
      expect(clearRes.ok).toBe(true);
      expect(fs.existsSync(plainMaster)).toBe(true);
      expect(fs.existsSync(plainWeb)).toBe(true);
      expect(fs.existsSync(cutoutMaster)).toBe(false);
      expect(fs.existsSync(cutoutWeb)).toBe(false);
      expect((await readTagsAndMeta(plainWeb)).meta.imageVariant).toBeUndefined();

      const undoClear = await service.undoMetadataSave();
      expect(undoClear.ok).toBe(true);
      if (!undoClear.ok) throw new Error(undoClear.message);
      expect(undoClear.data.fileOpsReversed).toBe(2);
      expect(fs.existsSync(cutoutMaster)).toBe(true);
      expect(fs.existsSync(cutoutWeb)).toBe(true);
      expect((await readTagsAndMeta(cutoutWeb)).meta.imageVariant).toBe('cutout');
    } finally {
      await service.closeArchive();
    }
  });

  it('3. deduplicates matching shotVariant and imageVariant in filenames while keeping XMP-teka:ImageVariant', async () => {
    const { service, archiveDir } = await openVault('dedup');
    try {
      const invNo = 'TK-26-DVR3';
      const title = 'Nowy obraz';
      const folderName = 'nowy-obraz_40x30cm';
      const folder = path.join(archiveDir, '2026', folderName);
      const masterDir = path.join(folder, `${folderName}_master`);
      fs.mkdirSync(masterDir, { recursive: true });
      const entry = work({ invNo, title });

      const masterCrop = path.join(masterDir, `${folderName}_master_crop.jpg`);
      const webCrop = path.join(folder, `${folderName}_web_crop.jpg`);
      await stampFile(masterCrop, workMeta({ ...entry }, { shotVariant: 'crop' }));
      await stampFile(webCrop, workMeta({ ...entry }, { shotVariant: 'crop' }));
      await service.rescanArchive();

      const shotKey = shotKeyForFile(service, `${folderName}_web_crop.jpg`);
      const save = await service.saveMetadataCommand({
        items: [
          {
            shotKey,
            metadata: workMeta({ ...entry }, { shotVariant: 'crop', imageVariant: 'crop' }),
          },
        ],
        renames: 'preview',
      });
      expect(save.ok).toBe(true);
      expect(fs.existsSync(masterCrop)).toBe(true);
      expect(fs.existsSync(webCrop)).toBe(true);
      expect(fs.existsSync(path.join(folder, `${folderName}_web_crop_crop.jpg`))).toBe(false);
      expect(fs.existsSync(path.join(masterDir, `${folderName}_master_crop_crop.jpg`))).toBe(false);

      const { raw } = await readTagsAndMeta(webCrop);
      expect(raw['XMP-teka:ImageVariant']).toBe('crop');
    } finally {
      await service.closeArchive();
    }
  });

  it('4. note-only edit renames nothing, skips preview confirmation, and undoes with fileOpsReversed === 0', async () => {
    const { service, archiveDir } = await openVault('note-only');
    try {
      const invNo = 'TK-26-DVR4';
      const title = 'Nowy obraz';
      const folderName = 'nowy-obraz_40x30cm';
      const folder = path.join(archiveDir, '2026', folderName);
      const masterDir = path.join(folder, `${folderName}_master`);
      fs.mkdirSync(masterDir, { recursive: true });
      const entry = work({ invNo, title });

      const masterCrop = path.join(masterDir, `${folderName}_master_crop.jpg`);
      const webCrop = path.join(folder, `${folderName}_web_crop.jpg`);
      await stampFile(
        masterCrop,
        workMeta({ ...entry }, {
          shotVariant: 'crop',
          shotNote: 'Initial note',
          preservedFileName: 'DSC_0412.JPG',
        }),
      );
      await stampFile(
        webCrop,
        workMeta({ ...entry }, {
          shotVariant: 'crop',
          shotNote: 'Initial note',
          preservedFileName: 'DSC_0412.JPG',
        }),
      );
      await service.rescanArchive();

      const shotKey = shotKeyForFile(service, `${folderName}_web_crop.jpg`);
      const save = await service.saveMetadataCommand({
        items: [
          {
            shotKey,
            metadata: workMeta({ ...entry }, {
              shotVariant: 'crop',
              shotNote: 'Color-checked in studio',
              preservedFileName: 'DSC_0412.JPG',
            }),
          },
        ],
        renames: 'preview',
      });
      expect(save.ok).toBe(true);
      expect(fs.existsSync(masterCrop)).toBe(true);
      expect(fs.existsSync(webCrop)).toBe(true);

      const afterSave = await readTagsAndMeta(webCrop);
      expect(afterSave.meta.shotNote).toBe('Color-checked in studio');
      expect(afterSave.raw['XMP-xmpMM:PreservedFileName']).toBe('DSC_0412.JPG');

      const undo = await service.undoMetadataSave();
      expect(undo.ok).toBe(true);
      if (!undo.ok) throw new Error(undo.message);
      expect(undo.data.fileOpsReversed).toBe(0);
      expect(fs.existsSync(masterCrop)).toBe(true);
      expect(fs.existsSync(webCrop)).toBe(true);
      const afterUndo = await readTagsAndMeta(webCrop);
      expect(afterUndo.meta.shotNote).toBe('Initial note');
      expect(afterUndo.raw['XMP-xmpMM:PreservedFileName']).toBe('DSC_0412.JPG');
    } finally {
      await service.closeArchive();
    }
  });

  it('5. refuses an imageVariant rename onto an existing file with zero writes and undoDepth === 0', async () => {
    const { service, archiveDir } = await openVault('collision');
    try {
      const invNo = 'TK-26-DVR5';
      const title = 'Nowy obraz';
      const folderName = 'nowy-obraz_40x30cm';
      const folder = path.join(archiveDir, '2026', folderName);
      const masterDir = path.join(folder, `${folderName}_master`);
      fs.mkdirSync(masterDir, { recursive: true });
      const entry = work({ invNo, title });

      await stampFile(
        path.join(masterDir, `${folderName}_master_crop.jpg`),
        workMeta({ ...entry }, { shotVariant: 'crop' }),
      );
      await stampFile(
        path.join(folder, `${folderName}_web_crop.jpg`),
        workMeta({ ...entry }, { shotVariant: 'crop' }),
      );

      const collidingPath = path.join(folder, `${folderName}_web_crop_cutout.jpg`);
      fs.writeFileSync(collidingPath, await makeJpegBuffer(96, 72, { r: 10, g: 180, b: 80 }));
      await service.rescanArchive();

      const shotKey = shotKeyForFile(service, `${folderName}_web_crop.jpg`);
      const before = snapshotTree(archiveDir);

      const save = await service.saveMetadataCommand({
        items: [
          {
            shotKey,
            metadata: workMeta({ ...entry }, { shotVariant: 'crop', imageVariant: 'cutout' }),
          },
        ],
        renames: 'apply',
      });

      expect(save.ok).toBe(false);
      if (save.ok) throw new Error('collision save should refuse');
      expect(save.code).toBe('RENAME_CONFLICT');
      expect(save.affectedPaths).toContain(collidingPath);
      expect(snapshotTree(archiveDir)).toEqual(before);
      expect((await service.getMetadataHistoryStatus()).undoDepth).toBe(0);
    } finally {
      await service.closeArchive();
    }
  });

  it('6. generateMissingJpeg preserves incoming XMP-xmpMM:PreservedFileName onto the derived _web JPEG', async () => {
    const { service, archiveDir } = await openVault('gen-jpeg-preserved');
    try {
      const invNo = 'TK-26-DVR6';
      const title = 'Nowy obraz';
      const folderName = 'nowy-obraz_40x30cm';
      const folder = path.join(archiveDir, '2026', folderName);
      const masterDir = path.join(folder, `${folderName}_master`);
      fs.mkdirSync(masterDir, { recursive: true });
      const entry = work({ invNo, title });

      const masterPath = path.join(masterDir, `${folderName}_master_crop.jpg`);
      await stampFile(
        masterPath,
        workMeta({ ...entry }, { shotVariant: 'crop', preservedFileName: 'IMG_9999.TIF' }),
        { width: 300, height: 200 },
      );

      await service.saveAppSettings({
        ...service.getAppSettings(),
        jpegLongEdge: 120,
      });
      await service.rescanArchive();

      const shotKey = shotKeyForFile(service, `${folderName}_master_crop.jpg`);
      const generated = await service.generateMissingJpeg(shotKey);

      expect(fs.existsSync(generated.outputPath)).toBe(true);
      const rawWebTags = await engine.readRawTags(generated.outputPath);
      expect(rawWebTags['XMP-xmpMM:PreservedFileName']).toBe('IMG_9999.TIF');
    } finally {
      await service.closeArchive();
    }
  });
});
