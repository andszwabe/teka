import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDom } from '../fixtures/fake-dom';

const { getDocument, render } = vi.hoisted(() => ({ getDocument: vi.fn(), render: vi.fn() }));

vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument }));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: 'worker.js' }));

// A path in a variable: the test type check has no JSX, so it must not follow the import.
const VIEWER = path.resolve(__dirname, '../../src/renderer/components/documents/PdfViewer.tsx');

const PAGE = 300;
/** Two pictures that overlap in the middle of a 300 point page, drawn without any turn. */
const PICTURES = [
  { index: 0, order: 0, width: 60, height: 40, matrix: [200, 0, 0, 200, 0, 0] },
  { index: 1, order: 1, width: 30, height: 30, matrix: [200, 0, 0, 200, 50, 50] },
];

describe('the PDF viewer on difficult files', () => {
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let teka: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    dom = createFakeDom();
    teka = {
      readDocument: vi.fn(async () => new Uint8Array([1])),
      listPagePictures: vi.fn(async () => ({ pictures: PICTURES, unsupported: 0 })),
      savePagePictures: vi.fn(),
    };
    (dom.win as unknown as { teka: object }).teka = teka;
    Object.defineProperties(dom.FakeElement.prototype, {
      dataset: { configurable: true, value: {} },
      getBoundingClientRect: { configurable: true, value: () => ({ left: 0, top: 0 }) },
    });
    render.mockReset().mockImplementation(() => ({ promise: Promise.resolve(), cancel: () => {} }));
    getDocument.mockReset().mockImplementation(() => ({
      promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({
          getViewport: ({ scale }: { scale: number }) => ({
            transform: [scale, 0, 0, -scale, 0, PAGE * scale],
            width: PAGE * scale,
            height: PAGE * scale,
          }),
          render,
        }),
      }),
      destroy: async () => {},
    }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
    vi.restoreAllMocks();
  });

  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const text = () => dom.container.textContent;
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

  async function open(): Promise<void> {
    const { default: PdfViewer } = (await import(VIEWER)) as {
      default: React.FC<Record<string, unknown>>;
    };
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(PdfViewer, {
          documentId: 'example',
          title: 'Catalogue.pdf',
          artistName: 'Marcel Broodthaers',
          canPick: true,
          onPicturesSaved: () => {},
          onOpenExternally: () => {},
          onClose: () => {},
        }),
      );
    });
    await settle();
  }

  const remote = (message: string): Error =>
    new Error(`Error invoking remote method 'teka:readDocument': Error: ${message}`);

  it.each([
    'This PDF is too large to show inside TEKA. Use “Open in default app” instead.',
    'TEKA cannot find this PDF in the _documents folder of your vault. Nothing was changed.',
  ])('says why a PDF cannot be shown: %s', async (message) => {
    teka.readDocument.mockRejectedValue(remote(message));
    await open();
    expect(text()).toContain(message);
    expect(text()).not.toContain('remote method');
    expect(text()).not.toContain('Click a picture');
    expect(text()).toContain('Open in default app');
  });

  it('does not pass a system error on to the reader', async () => {
    teka.readDocument.mockRejectedValue(remote("EACCES: permission denied, open 'x'"));
    await open();
    expect(text()).toContain('TEKA could not show this PDF.');
    expect(text()).not.toContain('EACCES');
  });

  it('has no click targets while the page is redrawn at another zoom', async () => {
    await open();
    expect(find('pdf-picture-overlay')).not.toBeNull();

    let drawn = (): void => {};
    render.mockImplementation(() => ({
      promise: new Promise<void>((resolve) => {
        drawn = resolve;
      }),
      cancel: () => {},
    }));
    const zoomIn = dom.container
      .querySelectorAll('button')
      .find((button) => button.textContent === 'Zoom in')!;
    await act(async () => zoomIn.click());
    await settle();
    expect(find('pdf-picture-overlay')).toBeNull();

    await act(async () => drawn());
    expect(find('pdf-picture-overlay')!.getAttribute('width')).toBe(String(PAGE * 1.25));
  });

  it('opens the list of overlapping pictures where the click was', async () => {
    await open();
    const click = new dom.FakeEvent('click', { bubbles: true });
    Object.assign(click, { clientX: 250 - 100, clientY: 160 });
    await act(async () => void find('pdf-picture-overlay')!.dispatchEvent(click));

    const under = find('pdf-pictures-under') as unknown as { style: Record<string, string> };
    expect(under.style).toMatchObject({ left: '100px', top: '160px' });
  });

  const button = (label: string) =>
    dom.container.querySelectorAll('button').find((b) => b.textContent === label)!;

  it('explains a password and keeps the default app within reach', async () => {
    const locked = Object.assign(new Error('No password given'), { name: 'PasswordException' });
    getDocument.mockImplementation(() => ({
      promise: Promise.reject(locked),
      destroy: async () => {},
    }));
    await open();
    expect(text()).toContain('This PDF asks for a password');
    expect(button('Open in default app')).toBeDefined();
  });

  it('drops a page problem once the page draws', async () => {
    render.mockImplementationOnce(() => ({
      promise: Promise.reject(new Error('broken page')),
      cancel: () => {},
    }));
    await open();
    expect(text()).toContain('TEKA could not show this page.');

    await act(async () => button('Zoom in').click());
    await settle();
    expect(text()).not.toContain('TEKA could not show this page.');
  });

  it('saves only on request and says when a picked picture was already saved', async () => {
    teka.savePagePictures.mockResolvedValue({ saved: 0, alreadySaved: 1, unsupported: 0 });
    await open();
    const click = new dom.FakeEvent('click', { bubbles: true });
    Object.assign(click, { clientX: 10, clientY: 290 });
    await act(async () => void find('pdf-picture-overlay')!.dispatchEvent(click));
    expect(teka.savePagePictures).not.toHaveBeenCalled();

    await act(async () => button('Save to vault').click());
    await settle();
    expect(teka.savePagePictures).toHaveBeenCalledWith({
      documentId: 'example',
      artistName: 'Marcel Broodthaers',
      picks: [{ page: 1, index: 0 }],
    });
    expect(text()).toContain('1 already there, so nothing was added.');
  });
});
