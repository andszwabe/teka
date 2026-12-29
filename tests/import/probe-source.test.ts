import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  extractZipSource,
  hasZipMagicBytes,
  isZipFileByMagic,
} from '../../src/core/ingest/zip';
import {
  detectSourceKind,
  probeSource,
  type SourceProbe,
} from '../../src/core/import-session/probe';
import { ImportRefusalError } from '../../src/core/import-session/types';
import { LinuxPosixAdapter } from '../../src/core/platform';
import type { ImportProbeSummary, ImportReply } from '../../src/shared/import-session';
import { makeJpegBuffer } from '../fixtures/helpers';
import {
  createScaledSeriesDelivery,
  createShotSeriesDelivery,
  THUMB_NAME,
} from './synthetic-deliveries';

function walkFiles(root: string): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) found.push(...walkFiles(fullPath));
    else if (entry.isFile()) found.push(fullPath);
  }
  return found.sort();
}

/** (size, mtimeMs) per path, the evidence that the probe never writes into the source. */
function snapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const filePath of walkFiles(root)) {
    const stat = fs.statSync(filePath);
    result[path.relative(root, filePath)] = `${stat.size}:${stat.mtimeMs}`;
  }
  return result;
}

function summary(probe: SourceProbe): unknown {
  return {
    imageCount: probe.imageCount,
    shotCount: probe.shotCount,
    subfolderCount: probe.subfolderCount,
    rawsFound: probe.rawsFound,
    rawsByExtension: probe.rawsByExtension,
    notices: probe.outlierNotices
      .map((notice) => ({ code: notice.code, reason: notice.reason }))
      .sort((left, right) => left.reason.localeCompare(right.reason)),
  };
}

describe('probeSource', () => {
  const tmpDirs: string[] = [];
  let seriesRoot = '';
  let scaledRoot = '';
  let zipDir = '';
  let scaledZip = '';

  beforeAll(async () => {
    seriesRoot = await createShotSeriesDelivery();
    scaledRoot = await createScaledSeriesDelivery();
    zipDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-probe-zip-'));
    scaledZip = path.join(zipDir, 'scaled-series.zip');
    // The archive holds the delivery folder itself, the way a photographer zips it.
    execFileSync('zip', ['-qr', scaledZip, path.basename(scaledRoot)], {
      cwd: path.dirname(scaledRoot),
    });
  }, 120000);

  afterAll(() => {
    for (const dir of [seriesRoot, scaledRoot, zipDir]) {
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tmpDirs.push(dir);
    return dir;
  }

  it(
    'reads a scaled series as 22 images / 22 shots / 1 outlier notice in the I4 words',
    async () => {
      const probe = await probeSource(scaledRoot, new LinuxPosixAdapter());

      expect(probe.kind).toBe('folder');
      expect(probe.imageCount).toBe(22);
      expect(probe.shotCount).toBe(22);
      expect(probe.outlierNotices).toHaveLength(1);
      expect(probe.rawsFound).toBe(false);
      expect(probe.rawsByExtension).toEqual({});

      const [thumb] = probe.outlierNotices;
      expect(path.basename(thumb.fsPath)).toBe(THUMB_NAME);
      expect(thumb.reason).toContain('240×320');
    },
    120000,
  );

  it(
    'reads a shot series as 59 images / 28 shots / 0 notices',
    async () => {
      const probe = await probeSource(seriesRoot, new LinuxPosixAdapter());

      expect(probe.kind).toBe('folder');
      expect(probe.imageCount).toBe(59);
      expect(probe.shotCount).toBe(28);
      expect(probe.outlierNotices).toEqual([]);
      expect(probe.rawsFound).toBe(false);
    },
    120000,
  );

  it(
    'gives a .zip the same reading as its extraction and as the folder it was made from',
    async () => {
      const cacheDir = makeTempDir('teka-probe-zip-cache-');
      const platform = new LinuxPosixAdapter({ cacheBaseDirOverride: cacheDir });

      const zipProbe = await probeSource(scaledZip, platform);
      const extraction = await extractZipSource(scaledZip, cacheDir, { platform: 'linux' });
      const extractedProbe = await probeSource(extraction.deliveryRoot, platform);
      const folderProbe = await probeSource(scaledRoot, platform);

      expect(zipProbe.kind).toBe('zip');
      expect(summary(zipProbe)).toEqual(summary(extractedProbe));
      expect(summary(zipProbe)).toEqual(summary(folderProbe));
    },
    240000,
  );

  it('reports a synthetic camera original by extension', async () => {
    const source = makeTempDir('teka-probe-raw-');
    fs.writeFileSync(path.join(source, 'shot-001.CR3'), Buffer.from('not a real raw'));

    const probe = await probeSource(source, new LinuxPosixAdapter());

    expect(probe.rawsFound).toBe(true);
    expect(probe.rawsByExtension).toEqual({ '.cr3': 1 });
    expect(probe.imageCount).toBe(1);
  }, 120000);

  it('hydrates import.json from the delivery root', async () => {
    const source = makeTempDir('teka-probe-context-');
    fs.copyFileSync(walkFiles(seriesRoot)[0], path.join(source, 'shot.jpg'));
    fs.writeFileSync(
      path.join(source, 'import.json'),
      JSON.stringify({
        schema: 1,
        created: '2026-05-04T10:00:00.000Z',
        updated: '2026-05-04T10:00:00.000Z',
        sourceLabel: 'card',
        fileCount: 1,
        totalBytes: 1,
        captureType: 'exhibition',
        photographer: 'Anna Nowak',
        eventName: 'Spring Show',
        credit: '',
        year: '2026',
        venue: 'Galerie Nord',
        city: '',
        country: '',
        curator: 'Ewa Lis', // the shape written before curators became a list
        untitledWord: 'untitled',
        withArtists: [],
      }),
    );

    const probe = await probeSource(source, new LinuxPosixAdapter());

    expect(probe.importContext).not.toBeNull();
    expect(probe.importContext?.captureType).toBe('exhibition');
    expect(probe.importContext?.curator).toEqual(['Ewa Lis']);
    expect(probe.imageCount).toBe(1);
  }, 120000);

  it('refuses an empty folder with SOURCE_EMPTY', async () => {
    const empty = makeTempDir('teka-probe-empty-');

    const error = await probeSource(empty, new LinuxPosixAdapter()).catch((caught) => caught);

    expect(error).toBeInstanceOf(ImportRefusalError);
    expect((error as ImportRefusalError).code).toBe('SOURCE_EMPTY');
    expect((error as ImportRefusalError).message).toContain(empty);
  });

  it('refuses a non-existent path with SOURCE_UNREADABLE', async () => {
    const missing = path.join(makeTempDir('teka-probe-missing-'), 'not-there');

    const error = await probeSource(missing, new LinuxPosixAdapter()).catch((caught) => caught);

    expect(error).toBeInstanceOf(ImportRefusalError);
    expect((error as ImportRefusalError).code).toBe('SOURCE_UNREADABLE');
    expect((error as ImportRefusalError).message).toContain(missing);
  });

  it('still probes an otherwise-readable folder holding one unreadable file', async () => {
    const source = makeTempDir('teka-probe-unreadable-');
    const readable = path.join(source, 'readable.jpg');
    const unreadable = path.join(source, 'unreadable.jpg');
    fs.copyFileSync(walkFiles(seriesRoot)[0], readable);
    fs.copyFileSync(walkFiles(seriesRoot)[0], unreadable);
    fs.chmodSync(unreadable, 0o000);

    try {
      const probe = await probeSource(source, new LinuxPosixAdapter());
      expect(probe.imageCount).toBe(2);
    } finally {
      fs.chmodSync(unreadable, 0o644);
    }
  }, 120000);

  it(
    'writes nothing into the source folder or the .zip',
    async () => {
      const sourceBefore = snapshot(scaledRoot);
      const zipBefore = fs.statSync(scaledZip);
      const cacheDir = makeTempDir('teka-probe-readonly-cache-');
      const platform = new LinuxPosixAdapter({ cacheBaseDirOverride: cacheDir });

      await probeSource(scaledRoot, platform);
      await probeSource(scaledZip, platform);

      expect(snapshot(scaledRoot)).toEqual(sourceBefore);
      const zipAfter = fs.statSync(scaledZip);
      expect(zipAfter.size).toBe(zipBefore.size);
      expect(zipAfter.mtimeMs).toBe(zipBefore.mtimeMs);
    },
    240000,
  );
});

describe('probeSource & extractZipSource — runtime folder/zip detection (S4-04)', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tmpDirs.push(dir);
    return dir;
  }

  async function createRuntimeDeliveryAndZip(): Promise<{
    parentDir: string;
    deliveryDir: string;
    zipPath: string;
  }> {
    const parentDir = makeTempDir('teka-s404-');
    const deliveryDir = path.join(parentDir, 'studio-delivery');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.writeFileSync(
      path.join(deliveryDir, 'shot-01.jpg'),
      await makeJpegBuffer(400, 300, { r: 120, g: 90, b: 70 }),
    );
    fs.writeFileSync(
      path.join(deliveryDir, 'shot-02.jpg'),
      await makeJpegBuffer(400, 300, { r: 60, g: 110, b: 140 }),
    );
    const zipPath = path.join(parentDir, 'studio-delivery.zip');
    execFileSync('zip', ['-qr', zipPath, 'studio-delivery'], { cwd: parentDir });
    return { parentDir, deliveryDir, zipPath };
  }

  it('recognizes all three ZIP magic signatures and rejects non-zip/short buffers', () => {
    expect(hasZipMagicBytes(Uint8Array.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
    expect(hasZipMagicBytes(Uint8Array.from([0x50, 0x4b, 0x05, 0x06]))).toBe(true);
    expect(hasZipMagicBytes(Uint8Array.from([0x50, 0x4b, 0x07, 0x08]))).toBe(true);
    expect(hasZipMagicBytes(Uint8Array.from([0x50, 0x4b, 0x01, 0x02]))).toBe(false);
    expect(hasZipMagicBytes(Uint8Array.from([0x50, 0x4b, 0x03]))).toBe(false);
    expect(hasZipMagicBytes(Buffer.from('not a zip'))).toBe(false);
  });

  it('detects a runtime directory with two files as folder', async () => {
    const { deliveryDir } = await createRuntimeDeliveryAndZip();
    const cacheDir = makeTempDir('teka-s404-cache-');
    const platform = new LinuxPosixAdapter({ cacheBaseDirOverride: cacheDir });

    expect(detectSourceKind(deliveryDir)).toBe('folder');
    const probe = await probeSource(deliveryDir, platform);
    expect(probe.kind).toBe('folder');
    expect(probe.imageCount).toBe(2);
    expect(probe.shotCount).toBe(2);
  });

  it('detects a runtime zip of that directory and extracts its entries', async () => {
    const { zipPath } = await createRuntimeDeliveryAndZip();
    const cacheDir = makeTempDir('teka-s404-cache-');
    const platform = new LinuxPosixAdapter({ cacheBaseDirOverride: cacheDir });

    expect(detectSourceKind(zipPath)).toBe('zip');
    expect(isZipFileByMagic(zipPath)).toBe(true);

    const probe = await probeSource(zipPath, platform);
    expect(probe.kind).toBe('zip');
    expect(probe.imageCount).toBe(2);
    expect(probe.shotCount).toBe(2);

    const extraction = await extractZipSource(zipPath, cacheDir, { platform: 'linux' });
    const extractedFiles = fs.readdirSync(extraction.deliveryRoot).sort();
    expect(extractedFiles).toEqual(['shot-01.jpg', 'shot-02.jpg']);
  });

  it('detects a zip renamed to not-a-zip.dat via magic bytes and extracts it', async () => {
    const { parentDir, zipPath } = await createRuntimeDeliveryAndZip();
    const renamedPath = path.join(parentDir, 'not-a-zip.dat');
    fs.copyFileSync(zipPath, renamedPath);

    const cacheDir = makeTempDir('teka-s404-cache-');
    const platform = new LinuxPosixAdapter({ cacheBaseDirOverride: cacheDir });

    expect(detectSourceKind(renamedPath)).toBe('zip');
    const probe = await probeSource(renamedPath, platform);
    expect(probe.kind).toBe('zip');
    expect(probe.imageCount).toBe(2);
    expect(probe.shotCount).toBe(2);

    const extraction = await extractZipSource(renamedPath, cacheDir, { platform: 'linux' });
    expect(fs.readdirSync(extraction.deliveryRoot).sort()).toEqual(['shot-01.jpg', 'shot-02.jpg']);
  });

  it('refuses a plain text fake.zip without invoking unzip, while preserving missing-unzip error', async () => {
    const { zipPath } = await createRuntimeDeliveryAndZip();
    const workDir = makeTempDir('teka-s404-fakezip-');
    const fakeZipPath = path.join(workDir, 'fake.zip');
    fs.writeFileSync(fakeZipPath, 'hello, this is plain text pretending to be a zip', 'utf8');

    const fakeBinDir = path.join(workDir, 'fake-bin');
    const emptyBinDir = path.join(workDir, 'empty-bin');
    const markerPath = path.join(workDir, 'unzip-was-called');
    fs.mkdirSync(fakeBinDir, { recursive: true });
    fs.mkdirSync(emptyBinDir, { recursive: true });

    const stubUnzip = path.join(fakeBinDir, 'unzip');
    fs.writeFileSync(stubUnzip, `#!/usr/bin/env sh\ntouch "${markerPath}"\nexit 1\n`, 'utf8');
    fs.chmodSync(stubUnzip, 0o755);

    const cacheDir = makeTempDir('teka-s404-cache-');
    const platform = new LinuxPosixAdapter({ cacheBaseDirOverride: cacheDir });
    const prevPath = process.env.PATH ?? '';

    try {
      process.env.PATH = fakeBinDir;

      const probeErr = await probeSource(fakeZipPath, platform).catch((caught) => caught);
      expect(probeErr).toBeInstanceOf(ImportRefusalError);
      expect((probeErr as ImportRefusalError).code).toBe('SOURCE_UNREADABLE');
      expect((probeErr as ImportRefusalError).message).toContain('fake.zip');
      expect((probeErr as ImportRefusalError).message).toContain('not a folder or a .zip file');
      expect(fs.existsSync(markerPath)).toBe(false);

      const extractErr = await extractZipSource(fakeZipPath, cacheDir, { platform: 'linux' }).catch(
        (caught) => caught,
      );
      expect(extractErr).toBeInstanceOf(Error);
      expect((extractErr as Error).message).toContain('fake.zip');
      expect((extractErr as Error).message).toContain('is not a zip file');
      expect(fs.existsSync(markerPath)).toBe(false);

      process.env.PATH = emptyBinDir;
      const missingUnzipCache = makeTempDir('teka-s404-missing-unzip-');
      const missingErr = await extractZipSource(zipPath, missingUnzipCache, {
        platform: 'linux',
      }).catch((caught) => caught);
      expect(missingErr).toBeInstanceOf(Error);
      expect((missingErr as Error).message).toBe(
        'TEKA cannot open zip files on this computer. Unpack the zip file yourself, then choose the folder.',
      );
    } finally {
      process.env.PATH = prevPath;
    }
  });
});

interface StepSourceModule {
  StepSource: React.FC<{
    initialPath?: string | null;
    initialKind?: 'folder' | 'zip' | null;
    initialProbe?: ImportProbeSummary | null;
    onNext: (payload: {
      sourcePath: string;
      kind: 'folder' | 'zip';
      probe: ImportProbeSummary;
    }) => void;
    busy: boolean;
    error: string | null;
  }>;
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeProbeSummary(kind: 'folder' | 'zip'): ImportProbeSummary {
  return {
    kind,
    imageCount: 2,
    totalBytes: 4096,
    shotCount: 2,
    subfolderCount: 0,
    rawsFound: false,
    rawsByExtension: {},
    outlierNotices: [],
    importContext: null,
  };
}

function createFakeDom() {
  type DomListener = (event: FakeDomEvent) => void;

  class FakeDomEvent {
    readonly type: string;
    readonly bubbles: boolean;
    readonly cancelable: boolean;
    readonly dataTransfer?: { files: File[]; dropEffect?: string };
    target: FakeDomTarget | null = null;
    currentTarget: FakeDomTarget | null = null;
    defaultPrevented = false;
    _stopped = false;
    _immediateStopped = false;

    constructor(
      type: string,
      init: {
        bubbles?: boolean;
        cancelable?: boolean;
        dataTransfer?: { files: File[]; dropEffect?: string };
      } = {},
    ) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.dataTransfer = init.dataTransfer;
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
      if (key === 'disabled') this.disabled = true;
    }

    getAttribute(name: string): string | null {
      return this._attrs.get(name.toLowerCase()) ?? null;
    }

    removeAttribute(name: string): void {
      const key = name.toLowerCase();
      this._attrs.delete(key);
      if (key === 'disabled') this.disabled = false;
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

  const doc = new FakeDomDocument();
  const win = new FakeDomWindow(doc);
  return { doc, win, FakeDomNode, FakeDomElement, FakeDomIFrameElement, FakeDomEvent };
}

describe('StepSource UI — folder picker, .zip picker, and drop zone (S4-04)', () => {
  let server: ViteDevServer;
  let stepSourceMod: StepSourceModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    stepSourceMod = (await server.ssrLoadModule(
      '/src/renderer/components/import/StepSource.tsx',
    )) as StepSourceModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  async function withDomHarness(
    tekaBridge: Record<string, unknown>,
    run: (ctx: {
      container: ReturnType<typeof createFakeDom>['doc']['body'];
      FakeDomEvent: ReturnType<typeof createFakeDom>['FakeDomEvent'];
      nextPayloads: Array<{ sourcePath: string; kind: 'folder' | 'zip'; probe: ImportProbeSummary }>;
    }) => Promise<void>,
  ): Promise<void> {
    const { doc, win, FakeDomNode, FakeDomElement, FakeDomIFrameElement, FakeDomEvent } =
      createFakeDom();
    win.teka = tekaBridge;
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

    const nextPayloads: Array<{
      sourcePath: string;
      kind: 'folder' | 'zip';
      probe: ImportProbeSummary;
    }> = [];
    const root = createRoot(container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(stepSourceMod.StepSource, {
            onNext: (payload) => {
              nextPayloads.push(payload);
            },
            busy: false,
            error: null,
          }),
        );
      });

      await run({ container, FakeDomEvent, nextPayloads });
    } finally {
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
  }

  it('renders both Choose folder… and Choose .zip… buttons and calls matching bridge pickers', async () => {
    const pickIncomingFolder = vi.fn(async () => '/deliveries/folder-shoot');
    const pickIncomingZip = vi.fn(async () => '/deliveries/archive.zip');
    const probeImportSource = vi.fn(
      async (candidate: string): Promise<ImportReply<ImportProbeSummary>> => ({
        schemaVersion: 2,
        ok: true,
        data: makeProbeSummary(candidate.endsWith('.zip') ? 'zip' : 'folder'),
      }),
    );

    await withDomHarness(
      {
        pickIncomingFolder,
        pickIncomingZip,
        probeImportSource,
        getPathForFile: () => '',
      },
      async ({ container, FakeDomEvent }) => {
        const folderBtn = container.querySelector('[data-testid="import-choose-folder"]');
        const zipBtn = container.querySelector('[data-testid="import-choose-zip"]');
        const pasteToggle = container.querySelector('[data-testid="import-paste-path-toggle"]');
        const dropZone = container.querySelector('[data-testid="import-source-dropzone"]');

        expect(folderBtn).not.toBeNull();
        expect(zipBtn).not.toBeNull();
        expect(pasteToggle).not.toBeNull();
        expect(dropZone).not.toBeNull();
        expect(folderBtn!.textContent).toBe('Choose folder…');
        expect(zipBtn!.textContent).toBe('Choose .zip…');

        await act(async () => {
          folderBtn!.dispatchEvent(new FakeDomEvent('click', { bubbles: true, cancelable: true }));
        });
        expect(pickIncomingFolder).toHaveBeenCalledTimes(1);
        expect(probeImportSource).toHaveBeenNthCalledWith(
          1,
          '/deliveries/folder-shoot',
          expect.objectContaining({ onProgress: expect.any(Function) }),
        );
        expect(container.querySelector('[data-testid="import-counts"]')?.textContent).toBe(
          '2 images · 2 shots',
        );

        await act(async () => {
          zipBtn!.dispatchEvent(new FakeDomEvent('click', { bubbles: true, cancelable: true }));
        });
        expect(pickIncomingZip).toHaveBeenCalledTimes(1);
        expect(probeImportSource).toHaveBeenNthCalledWith(
          2,
          '/deliveries/archive.zip',
          expect.objectContaining({ onProgress: expect.any(Function) }),
        );
        expect(container.querySelector('[data-testid="import-counts"]')?.textContent).toBe(
          '2 images · 2 shots',
        );
      },
    );
  });

  it('routes a dropped File through mocked getPathForFile into probeImportSource and Next', async () => {
    const droppedFile = new File(['zip-bytes'], 'not-a-zip.dat');
    const getPathForFile = vi.fn((file: File) =>
      file === droppedFile ? '/tmp/deliveries/not-a-zip.dat' : '',
    );
    const probeImportSource = vi.fn(
      async (): Promise<ImportReply<ImportProbeSummary>> => ({
        schemaVersion: 2,
        ok: true,
        data: makeProbeSummary('zip'),
      }),
    );

    await withDomHarness(
      {
        pickIncomingFolder: vi.fn(async () => null),
        pickIncomingZip: vi.fn(async () => null),
        probeImportSource,
        getPathForFile,
      },
      async ({ container, FakeDomEvent, nextPayloads }) => {
        const dropZone = container.querySelector('[data-testid="import-source-dropzone"]');
        expect(dropZone).not.toBeNull();

        await act(async () => {
          dropZone!.dispatchEvent(
            new FakeDomEvent('drop', {
              bubbles: true,
              cancelable: true,
              dataTransfer: { files: [droppedFile] },
            }),
          );
        });

        expect(getPathForFile).toHaveBeenCalledTimes(1);
        expect(getPathForFile).toHaveBeenCalledWith(droppedFile);
        expect(probeImportSource).toHaveBeenCalledTimes(1);
        expect(probeImportSource).toHaveBeenCalledWith(
          '/tmp/deliveries/not-a-zip.dat',
          expect.objectContaining({ onProgress: expect.any(Function) }),
        );
        expect(container.querySelector('[data-testid="import-counts"]')?.textContent).toBe(
          '2 images · 2 shots',
        );

        const nextBtn = container.querySelector('[data-testid="import-next"]');
        expect(nextBtn).not.toBeNull();
        await act(async () => {
          nextBtn!.dispatchEvent(new FakeDomEvent('click', { bubbles: true, cancelable: true }));
        });

        expect(nextPayloads).toHaveLength(1);
        expect(nextPayloads[0]).toMatchObject({
          sourcePath: '/tmp/deliveries/not-a-zip.dat',
          kind: 'zip',
        });
      },
    );
  });

  it('shows a readable error without calling probeImportSource when getPathForFile returns empty string', async () => {
    const droppedFile = new File(['zip-bytes'], 'browser-only.zip');
    const getPathForFile = vi.fn(() => '');
    const probeImportSource = vi.fn();

    await withDomHarness(
      {
        pickIncomingFolder: vi.fn(async () => null),
        pickIncomingZip: vi.fn(async () => null),
        probeImportSource,
        getPathForFile,
      },
      async ({ container, FakeDomEvent }) => {
        const dropZone = container.querySelector('[data-testid="import-source-dropzone"]');
        await act(async () => {
          dropZone!.dispatchEvent(
            new FakeDomEvent('drop', {
              bubbles: true,
              cancelable: true,
              dataTransfer: { files: [droppedFile] },
            }),
          );
        });

        expect(getPathForFile).toHaveBeenCalledTimes(1);
        expect(probeImportSource).not.toHaveBeenCalled();
        const err = container.querySelector('[data-testid="import-source-error"]');
        expect(err?.textContent).toContain('Could not read the dropped path');
      },
    );
  });
});
