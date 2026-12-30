import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  AssetRole,
  FileRecord,
  ImageStack as ImageStackModel,
  ImageRole,
} from '../../src/shared/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface ImageStackModule {
  ImageStack: React.FC<{
    stack: ImageStackModel;
    selected: boolean;
    focused?: boolean;
    onSelect: (e: React.MouseEvent) => void;
    onOpenLoupe: () => void;
    onToggleSelect?: () => void;
  }>;
}

interface ShotStackPopoutModule {
  ShotStackPopout: React.FC<{
    stack: ImageStackModel;
    selectedIndex: number;
    onSelectIndex: (index: number) => void;
    onClose: () => void;
    onSetCover?: (fileId: string | null) => void | Promise<void>;
  }>;
  isShotStackCoverFile: (stack: ImageStackModel, file: FileRecord) => boolean;
  getShotStackCoverIndex: (stack: ImageStackModel) => number;
  orderShotStackFilesForCover: (
    stack: ImageStackModel,
    coverFileId?: string | null,
  ) => FileRecord[];
  resolveShotStackCoverDrop: (
    targetIndex: number,
    sourceFileId: string | null | undefined,
    stack: ImageStackModel,
    coverFileId?: string | null,
  ) => string | null;
  handleShotStackTileDrop: (
    targetIndex: number,
    sourceFileId: string | null | undefined,
    stack: ImageStackModel,
    onMakeCover: (fileId: string) => void,
    coverFileId?: string | null,
  ) => boolean;
  buildShotStackMakeCoverButtonProps: (
    file: FileRecord,
    onMakeCover: () => void,
  ) => {
    type: 'button';
    onClick: () => void;
    title: string;
    'aria-label': string;
  };
  clampShotStackIndex: (index: number, count: number) => number;
  formatShotStackCounter: (index: number, count: number) => string;
  reduceShotStackPopoutKey: (
    key: string,
    index: number,
    count: number,
  ) => { handled: boolean; close: boolean; index: number };
  handleShotStackBackdropClick: (
    event: { target: unknown; currentTarget: unknown },
    onClose: () => void,
  ) => boolean;
  attachShotStackPopoutKeyListener: (
    win:
      | {
          addEventListener: (
            type: string,
            listener: (event: {
              key: string;
              preventDefault: () => void;
              stopPropagation: () => void;
            }) => void,
            options?: boolean,
          ) => void;
          removeEventListener: (
            type: string,
            listener: (event: {
              key: string;
              preventDefault: () => void;
              stopPropagation: () => void;
            }) => void,
            options?: boolean,
          ) => void;
        }
      | null
      | undefined,
    index: number,
    count: number,
    onClose: () => void,
    onSelectIndex: (index: number) => void,
  ) => () => void;
  buildShotStackCloseButtonProps: (onClose: () => void) => {
    type: 'button';
    onClick: () => void;
    title: string;
    'aria-label': string;
  };
  createShotStackButtonClickHandler: (
    open: () => void,
  ) => (event: { preventDefault?: () => void; stopPropagation?: () => void }) => void;
}

function makeFileRecord(overrides: Partial<FileRecord> = {}): FileRecord {
  const fileId = overrides.fileId ?? 'file-1';
  const shotKey = overrides.shotKey ?? '/vault/2026/26_alpha/26_alpha_master';
  const extension = overrides.extension ?? '.tif';
  const fileNameNfc = overrides.fileNameNfc ?? `26_alpha_master${extension}`;
  return {
    fileId,
    rawFsPath: `/vault/2026/26_alpha/${fileNameNfc}`,
    canonicalNfcPath: `/vault/2026/26_alpha/${fileNameNfc}`,
    relativeNfcPath: `2026/26_alpha/${fileNameNfc}`,
    parentDirNfc: '/vault/2026/26_alpha',
    logicalParentDirNfc: '/vault/2026/26_alpha',
    fileNameNfc,
    extension,
    shotKey,
    assetRole: overrides.assetRole ?? ('work_stack' as AssetRole),
    imageRole: overrides.imageRole ?? ('master' as ImageRole),
    pixelWidth: overrides.pixelWidth ?? 4000,
    pixelHeight: overrides.pixelHeight ?? 3000,
    stDev: 1,
    stIno: 1,
    stSize: overrides.stSize ?? 2048,
    stMtimeMs: overrides.stMtimeMs ?? 1_700_000_000_000,
    isDataless: overrides.isDataless ?? false,
    imageDataHash: null,
    pdq: null,
    headTailHash: null,
    xmpDocId: null,
    xmpInstanceId: null,
    stackOrder: overrides.stackOrder ?? 1,
    metadataJson: null,
    indexedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeShot(files: FileRecord[], previewFile: FileRecord | null): ImageStackModel {
  return {
    shotKey: '/vault/2026/26_alpha/26_alpha',
    baseName: '26_alpha',
    displayTitle: 'Alpha',
    logicalParentDirNfc: '/vault/2026/26_alpha',
    relativeFolderNfc: '2026/26_alpha',
    year: '2026',
    assetRole: 'work_stack',
    files,
    previewFile,
    hasJpeg: files.some((file) => file.extension === '.jpg'),
    hasMaster: files.some((file) => file.imageRole === 'master'),
    hasRaw: files.some((file) => file.imageRole === 'raw'),
    hasCloudOnlyFiles: files.some((file) => file.isDataless),
    totalSizeBytes: files.reduce((total, file) => total + file.stSize, 0),
    latestMtimeMs: 1_700_000_000_000,
    parsed: {
      year: '2026',
      title: 'Alpha',
      dimensionsRaw: null,
      shotVariant: null,
      venue: null,
    },
    metadata: null,
  };
}

function makeThreeFileShot(): ImageStackModel {
  const master = makeFileRecord({
    fileId: 'file-master',
    fileNameNfc: '26_alpha_master.tif',
    extension: '.tif',
    imageRole: 'master',
    pixelWidth: 4000,
    pixelHeight: 3000,
  });
  const web = makeFileRecord({
    fileId: 'file-web',
    fileNameNfc: '26_alpha_web.jpg',
    extension: '.jpg',
    imageRole: 'web',
    pixelWidth: 2400,
    pixelHeight: 1800,
  });
  const raw = makeFileRecord({
    fileId: 'file-raw',
    fileNameNfc: '26_alpha_raw.cr3',
    extension: '.cr3',
    imageRole: 'raw',
    pixelWidth: null,
    pixelHeight: null,
  });
  return makeShot([master, web, raw], web);
}

function makeSingleFileShot(): ImageStackModel {
  const only = makeFileRecord({ fileId: 'file-only', fileNameNfc: '26_solo_master.tif' });
  return makeShot([only], only);
}

function attr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'));
  return match ? match[1] : null;
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe('S3-S14b-1: every image in a shot opens in its own window', () => {
  let server: ViteDevServer;
  let imageStackMod: ImageStackModule;
  let popoutMod: ShotStackPopoutModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    imageStackMod = (await server.ssrLoadModule(
      '/src/renderer/components/ImageStack.tsx',
    )) as unknown as ImageStackModule;
    popoutMod = (await server.ssrLoadModule(
      '/src/renderer/components/ShotStackPopout.tsx',
    )) as unknown as ShotStackPopoutModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  function renderCard(stack: ImageStackModel): string {
    return renderToStaticMarkup(
      React.createElement(imageStackMod.ImageStack, {
        stack,
        selected: false,
        focused: false,
        onSelect: () => {},
        onOpenLoupe: () => {},
      }),
    );
  }

  function renderPopout(
    stack: ImageStackModel,
    selectedIndex: number,
    onSetCover?: (fileId: string | null) => void | Promise<void>,
  ): string {
    return renderToStaticMarkup(
      React.createElement(popoutMod.ShotStackPopout, {
        stack,
        selectedIndex,
        onSelectIndex: () => {},
        onClose: () => {},
        onSetCover,
      }),
    );
  }

  function makeKeyboardWindow(): {
    win: Parameters<ShotStackPopoutModule['attachShotStackPopoutKeyListener']>[0];
    press: (key: string) => { prevented: boolean; stopped: boolean };
  } {
    const listeners: Array<{
      type: string;
      fn: (event: {
        key: string;
        preventDefault: () => void;
        stopPropagation: () => void;
      }) => void;
      capture: boolean | undefined;
    }> = [];
    return {
      win: {
        addEventListener: (type, fn, options) => {
          listeners.push({ type, fn, capture: options });
        },
        removeEventListener: (type, fn, options) => {
          const index = listeners.findIndex(
            (listener) =>
              listener.type === type && listener.fn === fn && listener.capture === options,
          );
          if (index >= 0) listeners.splice(index, 1);
        },
      },
      press: (key) => {
        let prevented = false;
        let stopped = false;
        for (const listener of listeners) {
          listener.fn({
            key,
            preventDefault: () => {
              prevented = true;
            },
            stopPropagation: () => {
              stopped = true;
            },
          });
        }
        return { prevented, stopped };
      },
    };
  }

  it('offers the hover/focus-only stack button only on a shot with more than one image', () => {
    const multiHtml = renderCard(makeThreeFileShot());
    const buttonMatch = multiHtml.match(/<button\b[^>]*data-testid="shot-stack-button"[^>]*>/i);
    expect(buttonMatch).not.toBeNull();
    const button = buttonMatch![0];
    expect(attr(button, 'type')).toBe('button');
    expect(attr(button, 'title')).toBe('Show all images in this Shot');
    expect(attr(button, 'aria-label')).toBe('Show all images in this Shot');
    const className = attr(button, 'class') ?? '';
    expect(className).toContain('opacity-0');
    expect(className).toContain('group-hover:opacity-100');
    expect(className).toContain('group-focus-within:opacity-100');

    const singleHtml = renderCard(makeSingleFileShot());
    expect(singleHtml).not.toContain('data-testid="shot-stack-button"');
  });

  it('lists every file by its on-disk name and marks exactly one, the preview file, as Cover', () => {
    const stack = makeThreeFileShot();
    const coverIndex = popoutMod.getShotStackCoverIndex(stack);
    // S14b-2: the cover always occupies the first display slot.
    expect(coverIndex).toBe(0);
    const html = renderPopout(stack, coverIndex);

    for (const file of stack.files) {
      expect(html).toContain(file.fileNameNfc);
    }
    expect(countOccurrences(html, 'data-testid="shot-stack-cover"')).toBe(1);
    expect(countOccurrences(html, 'data-cover="true"')).toBe(1);
    expect(html).toContain('>Cover<');

    const coverTile = html.match(/<div\b[^>]*data-cover="true"[^>]*>/i);
    expect(coverTile).not.toBeNull();
    expect(attr(coverTile![0], 'data-file-id')).toBe(stack.previewFile?.fileId);
    expect(
      popoutMod.isShotStackCoverFile(stack, stack.previewFile as FileRecord),
    ).toBe(true);

    // Dimensions and the shared role/format vocabulary travel with each file.
    expect(html).toContain('4000 × 3000 px');
    expect(html).toContain('2400 × 1800 px');
    expect(html).toContain('Artwork · JPG');
  });

  it('closes on Escape, on the close button, and on a click outside the content', () => {
    const keyboard = makeKeyboardWindow();
    const onKeyClose = vi.fn();
    const onKeySelect = vi.fn();
    const detach = popoutMod.attachShotStackPopoutKeyListener(
      keyboard.win,
      1,
      3,
      onKeyClose,
      onKeySelect,
    );
    expect(keyboard.press('Enter')).toEqual({ prevented: false, stopped: false });
    expect(onKeyClose).not.toHaveBeenCalled();
    expect(keyboard.press('Escape')).toEqual({ prevented: true, stopped: true });
    expect(onKeyClose).toHaveBeenCalledTimes(1);
    expect(onKeySelect).not.toHaveBeenCalled();
    detach();
    keyboard.press('Escape');
    expect(onKeyClose).toHaveBeenCalledTimes(1);

    let closeCalls = 0;
    const closeProps = popoutMod.buildShotStackCloseButtonProps(() => {
      closeCalls += 1;
    });
    expect(closeProps.type).toBe('button');
    expect(closeProps['aria-label']).toBe('Close');
    closeProps.onClick();
    expect(closeCalls).toBe(1);

    const stack = makeThreeFileShot();
    const html = renderPopout(stack, 0);
    expect(html).toContain('data-testid="shot-stack-close"');
    expect(html).toContain('data-testid="shot-stack-popout"');

    const overlay = { id: 'overlay' };
    const tile = { id: 'tile' };
    let backdropCloseCalls = 0;
    const onBackdropClose = () => {
      backdropCloseCalls += 1;
    };
    expect(popoutMod.handleShotStackBackdropClick({ target: tile, currentTarget: overlay }, onBackdropClose)).toBe(false);
    expect(backdropCloseCalls).toBe(0);
    expect(popoutMod.handleShotStackBackdropClick({ target: overlay, currentTarget: overlay }, onBackdropClose)).toBe(true);
    expect(backdropCloseCalls).toBe(1);
  });

  it('moves the selection with the arrow keys and shows "2 of 3"', () => {
    const stack = makeThreeFileShot();
    const keyboard = makeKeyboardWindow();
    const onSelectIndex = vi.fn();
    popoutMod.attachShotStackPopoutKeyListener(
      keyboard.win,
      0,
      3,
      () => {},
      onSelectIndex,
    );
    expect(keyboard.press('ArrowRight')).toEqual({ prevented: true, stopped: true });
    expect(onSelectIndex).toHaveBeenCalledWith(1);

    const fromFirst = popoutMod.reduceShotStackPopoutKey('ArrowRight', 0, 3);
    expect(fromFirst).toEqual({ handled: true, close: false, index: 1 });
    expect(popoutMod.formatShotStackCounter(fromFirst.index, 3)).toBe('2 of 3');

    const opened = popoutMod.reduceShotStackPopoutKey(
      'ArrowRight',
      popoutMod.getShotStackCoverIndex(stack),
      stack.files.length,
    );
    expect(opened).toEqual({ handled: true, close: false, index: 1 });

    const html = renderPopout(stack, fromFirst.index);
    expect(html).toContain('data-testid="shot-stack-counter"');
    expect(html).toContain('>2 of 3<');
    const activeTile = html.match(/<div\b[^>]*data-active="true"[^>]*>/i);
    expect(activeTile).not.toBeNull();
    expect(attr(activeTile![0], 'data-file-id')).toBe(
      popoutMod.orderShotStackFilesForCover(stack)[1].fileId,
    );

    expect(popoutMod.reduceShotStackPopoutKey('ArrowLeft', 1, 3)).toEqual({
      handled: true,
      close: false,
      index: 0,
    });
    // Never walks past either end.
    expect(popoutMod.reduceShotStackPopoutKey('ArrowLeft', 0, 3).index).toBe(0);
    expect(popoutMod.reduceShotStackPopoutKey('ArrowRight', 2, 3).index).toBe(2);
    expect(popoutMod.reduceShotStackPopoutKey('Enter', 1, 3).handled).toBe(false);
  });

  it('re-orders around the chosen cover and moves the Cover marker to the first slot', () => {
    const stack = makeThreeFileShot();
    const [master, web, raw] = stack.files;

    expect(
      popoutMod.orderShotStackFilesForCover(stack, master.fileId).map((file) => file.fileId),
    ).toEqual([master.fileId, web.fileId, raw.fileId]);
    expect(
      popoutMod.orderShotStackFilesForCover(stack, raw.fileId).map((file) => file.fileId),
    ).toEqual([raw.fileId, master.fileId, web.fileId]);

    const chosen = { ...stack, previewFile: master };
    const html = renderPopout(chosen, 0);
    const firstTile = html.match(/<div\b[^>]*data-testid="shot-stack-tile"[^>]*>/i);
    expect(firstTile).not.toBeNull();
    expect(attr(firstTile![0], 'data-file-id')).toBe(master.fileId);
    expect(attr(firstTile![0], 'data-cover')).toBe('true');
    expect(attr(firstTile![0], 'draggable')).toBe('false');
    expect(countOccurrences(html, 'data-testid="shot-stack-cover"')).toBe(1);

    // The other tiles are the ones that can be dragged to the front.
    const otherTile = html.match(/<div\b[^>]*data-file-id="file-web"[^>]*>/i);
    expect(otherTile).not.toBeNull();
    expect(attr(otherTile![0], 'draggable')).toBe('true');
    expect(countOccurrences(html, 'data-testid="shot-stack-make-cover"')).toBe(2);
  });

  it('promotes a dropped tile to slot 1 and stores the same choice from Make cover', () => {
    const stack = makeThreeFileShot();
    const master = stack.files[0];

    const dropped: string[] = [];
    expect(
      popoutMod.handleShotStackTileDrop(0, master.fileId, stack, (fileId) =>
        dropped.push(fileId),
      ),
    ).toBe(true);
    expect(dropped).toEqual([master.fileId]);

    // The drop re-orders the pop-out and moves the marker onto the promoted file.
    const afterDrop = renderPopout({ ...stack, previewFile: master }, 0);
    const firstTile = afterDrop.match(/<div\b[^>]*data-testid="shot-stack-tile"[^>]*>/i);
    expect(firstTile).not.toBeNull();
    expect(attr(firstTile![0], 'data-file-id')).toBe(master.fileId);
    expect(attr(firstTile![0], 'data-cover')).toBe('true');
    expect(countOccurrences(afterDrop, 'data-testid="shot-stack-cover"')).toBe(1);

    // Only slot 1 promotes, the cover itself is a no-op, and unknown ids are refused.
    expect(
      popoutMod.handleShotStackTileDrop(2, master.fileId, stack, () => {
        throw new Error('must not promote outside slot 1');
      }),
    ).toBe(false);
    expect(
      popoutMod.resolveShotStackCoverDrop(0, stack.previewFile?.fileId ?? null, stack),
    ).toBeNull();
    expect(popoutMod.resolveShotStackCoverDrop(0, 'file-missing', stack)).toBeNull();

    const chosen: string[] = [];
    const props = popoutMod.buildShotStackMakeCoverButtonProps(master, () =>
      chosen.push(master.fileId),
    );
    expect(props.type).toBe('button');
    expect(props.title).toContain(master.fileNameNfc);
    props.onClick();

    // The keyboard/button path and the drag path write exactly the same preference value.
    expect(chosen).toEqual(dropped);
  });

  it('opens from the stack button without selecting or focusing the shot', () => {
    let opened = false;
    let stopped = false;
    let prevented = false;
    const onSelect = vi.fn();
    const handler = popoutMod.createShotStackButtonClickHandler(() => {
      opened = true;
    });
    handler({
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      },
    });

    // The card's own onClick is the only path to a selection/focus change; the handler stops it
    // before it reaches the card and never calls onSelect.
    expect(opened).toBe(true);
    expect(stopped).toBe(true);
    expect(prevented).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();

    const html = renderCard(makeThreeFileShot());
    const cardMatch = html.match(/<div\b[^>]*data-testid="stack-card"[^>]*>/i);
    expect(cardMatch).not.toBeNull();
    expect(attr(cardMatch![0], 'data-selected')).toBe('false');
    expect(attr(cardMatch![0], 'data-focused')).toBe('false');
  });

  it('renders frameless tiles, plain Cover text, state-filled active title, and Drive/missing placeholders', () => {
    const stack = makeThreeFileShot();
    const html = renderPopout(stack, 0);

    const tileMatch = html.match(/<div\b[^>]*data-testid="shot-stack-tile"[^>]*>/i);
    expect(tileMatch).not.toBeNull();
    const tileClass = attr(tileMatch![0], 'class') ?? '';
    expect(tileClass).toContain('border-0');
    expect(tileClass).toContain('overflow-visible');
    expect(tileClass).toContain('bg-transparent');
    expect(tileClass).not.toMatch(/\bborder\b(?!-0)/);

    expect(html).toContain('max-w-full max-h-full object-contain');
    expect(html).toContain('var(--thumb-radius)');
    expect(html).toContain('var(--thumb-shadow)');

    const coverBadgeMatch = html.match(/<span\b[^>]*data-testid="shot-stack-cover"[^>]*>Cover<\/span>/i);
    expect(coverBadgeMatch).not.toBeNull();
    expect(coverBadgeMatch![0]).not.toMatch(/\bborder\b/);

    const activePillMatch = html.match(/<span\b[^>]*data-testid="card-title-pill"[^>]*data-active="true"[^>]*>/i);
    expect(activePillMatch).not.toBeNull();
    expect(activePillMatch![0]).toContain('background-color:var(--state-selected)');

    const makeCoverMatch = html.match(/<button\b[^>]*data-testid="shot-stack-make-cover"[^>]*>/i);
    expect(makeCoverMatch).not.toBeNull();
    const makeCoverClass = attr(makeCoverMatch![0], 'class') ?? '';
    expect(makeCoverClass).toContain('border-0');
    expect(makeCoverClass).toContain('opacity-0');
    expect(makeCoverClass).toContain('group-hover:opacity-100');
    expect(makeCoverClass).toContain('group-focus-within:opacity-100');
    expect(makeCoverClass).toContain('focus-visible:opacity-100');

    const closeBtnMatch = html.match(/<button\b[^>]*data-testid="shot-stack-close"[^>]*>/i);
    expect(closeBtnMatch).not.toBeNull();
    expect(attr(closeBtnMatch![0], 'class') ?? '').toContain('border-0');

    const cloudFile = makeFileRecord({
      fileId: 'file-cloud',
      fileNameNfc: '26_alpha_cloud.jpg',
      extension: '.jpg',
      imageRole: 'web',
      isDataless: true,
    });
    const cloudHtml = renderPopout(makeShot([cloudFile], cloudFile), 0);
    expect(cloudHtml).toContain('data-testid="image-thumb-cloud"');
    expect(cloudHtml).not.toContain('thumb://asset/file-cloud');

    const missingHtml = renderPopout(
      makeShot(
        [
          makeFileRecord({
            fileId: 'file-missing',
            fileNameNfc: '26_alpha_missing.jpg',
            extension: '.jpg',
            imageRole: 'web',
          }),
        ],
        null,
      ),
      0,
    );
    expect(missingHtml).toContain('thumb://asset/file-missing?size=loupe');
  });
});
