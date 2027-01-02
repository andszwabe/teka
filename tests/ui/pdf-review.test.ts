import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PdfReview, PdfReviewItem, SavePdfReviewInput } from '../../src/shared/pdf-review';
import { createFakeDom } from '../fixtures/fake-dom';

const { getDocument, render } = vi.hoisted(() => ({ getDocument: vi.fn(), render: vi.fn() }));

vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument }));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: 'worker.js' }));

// A path in a variable: the test type check has no JSX, so it must not follow the import.
const VIEWER = path.resolve(__dirname, '../../src/renderer/components/documents/PdfViewer.tsx');
const FORM = path.resolve(__dirname, '../../src/renderer/components/documents/review-state.ts');

interface Form {
  reviewDraft: (review: PdfReview) => { items: Record<string, { action: string }> };
  reviewInput: (review: PdfReview, draft: object) => SavePdfReviewInput;
  confirmLabel: (input: SavePdfReviewInput) => string;
  draftAfterSave: (
    review: PdfReview,
    before: object,
    sent: SavePdfReviewInput,
  ) => { items: Record<string, { title: string }> };
}

const PAGE = 300;
const PICTURES = [
  { index: 0, order: 0, width: 600, height: 400, matrix: [200, 0, 0, 200, 0, 0] },
  { index: 1, order: 1, width: 3000, height: 2000, matrix: [200, 0, 0, 200, 50, 50] },
];

const ITEM: PdfReviewItem = {
  id: 'p1b1',
  page: 1,
  caption: 'Paul Klee\nGarden Wall, 1921',
  box: [10, 210, 120, 240],
  match: 'position',
  pictures: [{ page: 1, index: 0, width: 600, height: 400, cropped: false, box: [0, 0, 200, 200] }],
  fields: [
    {
      field: 'title',
      value: 'Garden Wall',
      sourceText: 'Garden Wall, 1921',
      page: 1,
      box: [10, 225, 120, 240],
      method: 'text',
      alternatives: [],
      confidence: 'read',
    },
  ],
  values: { artists: ['Paul Klee'], title: 'Garden Wall', year: '1921', medium: '', dimensions: '' },
  artistFrom: 'caption',
  status: 'new',
};

const REVIEW: PdfReview = {
  documentId: 'example',
  documentSha256: 'abc',
  role: 'artist',
  defaultArtist: 'Marcel Broodthaers',
  knownArtists: ['Marcel Broodthaers'],
  pageCount: 1,
  pagesRead: 1,
  scannedPages: [],
  items: [ITEM],
  exhibition: {
    fields: [],
    values: { title: 'Quiet Gardens', startDate: '', endDate: '', venue: '', city: '' },
    suggested: false,
    saved: false,
  },
};

describe('what the review form sends (F-046)', () => {
  let form: Form;
  const reviewDraft = (review: PdfReview) => form.reviewDraft(review);
  const reviewInput = (review: PdfReview, draft: object) => form.reviewInput(review, draft);
  const confirmLabel = (input: SavePdfReviewInput) => form.confirmLabel(input);

  beforeAll(async () => {
    form = (await import(FORM)) as Form;
  });

  it('sends nothing for a form that was only looked at', () => {
    const input = reviewInput(REVIEW, reviewDraft(REVIEW));
    expect(input).toMatchObject({ decisions: [], exhibition: null });
    expect(confirmLabel(input)).toBe('Nothing chosen yet');
  });

  it('sends edits and several artists, and leaves unused fields empty', () => {
    const draft = reviewDraft(REVIEW);
    Object.assign(draft.items.p1b1, {
      action: 'save',
      artists: 'Paul Klee; Marcel Broodthaers;',
      title: 'Wall',
      use: { artist: true, title: true, year: false, medium: true, dimensions: true },
    });
    expect(reviewInput(REVIEW, draft).decisions[0].values).toEqual({
      artists: ['Paul Klee', 'Marcel Broodthaers'],
      title: 'Wall',
      year: '',
      medium: '',
      dimensions: '',
    });
  });

  it('keeps what was typed but not confirmed after a save', () => {
    const two = { ...REVIEW, items: [ITEM, { ...ITEM, id: 'p1b2' }] };
    const draft = reviewDraft(two);
    draft.items.p1b1.action = 'save';
    Object.assign(draft.items.p1b2, { title: 'Still being typed' });
    const after = form.draftAfterSave(two, draft, reviewInput(two, draft));
    expect(after.items.p1b1.title).toBe('Garden Wall');
    expect(after.items.p1b2.title).toBe('Still being typed');
  });

  it('keeps an ignored suggestion quiet until it is changed', () => {
    const ignored = { ...REVIEW, items: [{ ...ITEM, status: 'ignored' as const }] };
    const draft = reviewDraft(ignored);
    expect(reviewInput(ignored, draft).decisions).toEqual([]);
    draft.items.p1b1.action = 'undecided';
    expect(reviewInput(ignored, draft).decisions).toMatchObject([{ action: 'undecided' }]);
  });
});

describe('the review beside a PDF page (F-046)', () => {
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let teka: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    dom = createFakeDom();
    teka = {
      readDocument: vi.fn(async () => new Uint8Array([1])),
      listPagePictures: vi.fn(async () => ({ pictures: PICTURES, unsupported: 0 })),
      savePagePictures: vi.fn(),
      getPdfReview: vi.fn(async () => REVIEW),
      savePdfReview: vi.fn(async () => ({
        saved: 1,
        alreadySaved: 0,
        ignored: 0,
        unsupported: 0,
        exhibition: null,
      })),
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
  const button = (label: string) =>
    dom.container.querySelectorAll('button').find((b) => b.textContent === label)!;
  const press = async (label: string) => {
    await act(async () => button(label).click());
    await settle();
  };
  const clickPage = async (clientX: number, clientY: number) => {
    const click = new dom.FakeEvent('click', { bubbles: true });
    Object.assign(click, { clientX, clientY });
    await act(async () => void find('pdf-picture-overlay')!.dispatchEvent(click));
  };

  async function open(canPick = true): Promise<void> {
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
          canPick,
          onPicturesSaved: () => {},
          onOpenExternally: () => {},
          onClose: () => {},
        }),
      );
    });
    await settle();
  }

  it('is not offered where nothing can be saved', async () => {
    await open(false);
    expect(button('Review suggestions')).toBeUndefined();
  });

  it('shows the source and saves only after the confirmation', async () => {
    await open();
    expect(teka.getPdfReview).not.toHaveBeenCalled();
    await press('Review suggestions');
    expect(text()).toContain('page 1: “Garden Wall, 1921”');
    expect(text()).toContain('Low resolution');
    expect(find('pdf-picture-overlay')).toBeNull();

    await press('Show page 1');
    expect(find('pdf-source-highlight')).not.toBeNull();
    expect(find('pdf-source-picture')).not.toBeNull();

    await press('Accept');
    expect(teka.savePdfReview).not.toHaveBeenCalled();
    await press('Confirm: save 1 work');
    expect(teka.savePdfReview).toHaveBeenCalledTimes(1);
    expect(teka.savePdfReview.mock.calls[0][0]).toMatchObject({
      documentSha256: 'abc',
      decisions: [{ id: 'p1b1', action: 'save', pictures: [{ page: 1, index: 0 }] }],
      exhibition: null,
    });
    expect(text()).toContain('1 work saved to your vault.');
    expect(teka.savePagePictures).not.toHaveBeenCalled();
  });

  it('lets a wrong picture be replaced by hand, and marks only the small one', async () => {
    await open();
    await press('Review suggestions');
    await press('Choose pictures on the page');
    // Off the first, small picture, then on to the large one.
    await clickPage(10, 290);
    expect(find('pdf-review-picture')).toBeNull();
    await clickPage(230, 60);
    expect(find('pdf-review-picture')!.textContent).toContain('3000 × 2000');
    expect(find('pdf-review-low-resolution')).toBeNull();
    await press('Done choosing');
    expect(find('pdf-picture-overlay')).toBeNull();
    expect(teka.savePdfReview).not.toHaveBeenCalled();
  });

  it('ignores a suggestion on request and says so before doing it', async () => {
    await open();
    await press('Review suggestions');
    await press('Ignore');
    expect(button('Confirm: ignore 1 suggestion')).toBeDefined();
    expect(teka.savePdfReview).not.toHaveBeenCalled();
  });

  const withExhibition = (uncertain: boolean): PdfReview => ({
    ...REVIEW,
    role: 'curator',
    exhibition: { ...REVIEW.exhibition, suggested: !uncertain, uncertain },
  });
  const tickBox = () =>
    find('pdf-review-exhibition')!.querySelector('input') as unknown as {
      checked: boolean;
      click: () => void;
    };

  it('ticks a certain exhibition for the person (F-048)', async () => {
    teka.getPdfReview.mockResolvedValueOnce(withExhibition(false));
    await open();
    await press('Review suggestions');
    expect(tickBox().checked).toBe(true);
    expect(find('pdf-review-exhibition-unsure')).toBeNull();
    expect(button('Confirm: record the exhibition')).toBeDefined();
  });

  it('leaves a doubtful exhibition unticked, names it, and lets it be ticked (F-048)', async () => {
    teka.getPdfReview.mockResolvedValueOnce(withExhibition(true));
    await open();
    await press('Review suggestions');
    expect(tickBox().checked).toBe(false);
    expect(find('pdf-review-exhibition-unsure')!.textContent).toContain('“Quiet Gardens”');
    expect(button('Nothing chosen yet')).toBeDefined();
    // The fake page does not flip a box on click, so it is flipped here as a browser would.
    await act(async () => {
      tickBox().checked = true;
      tickBox().click();
    });
    await settle();
    expect(find('pdf-review-exhibition-unsure')).toBeNull();
    await press('Confirm: record the exhibition “Quiet Gardens”');
    expect(teka.savePdfReview.mock.calls[0][0].exhibition).toMatchObject({
      title: 'Quiet Gardens',
    });
  });

  const waiting: PdfReview = {
    ...REVIEW,
    items: [],
    scannedPages: [1],
    scan: { available: true, waiting: [1], read: [], regions: [] },
  };

  it('reads scanned pages on request, shows how far it is and can be stopped (F-047)', async () => {
    let finish: (result: object) => void = () => {};
    teka.getPdfReview.mockResolvedValueOnce(waiting);
    teka.readPdfScans = vi.fn(
      (_id: string, onProgress: (p: object) => void) =>
        new Promise((resolve) => {
          onProgress({ documentId: 'example', done: 0, total: 1 });
          finish = resolve;
        }),
    );
    teka.cancelPdfScan = vi.fn(async () => {});
    await open();
    await press('Review suggestions');
    expect(teka.readPdfScans).not.toHaveBeenCalled();

    await press('Read scanned pages');
    expect(text()).toContain('Reading scanned page 1 of 1…');
    await press('Stop reading');
    expect(teka.cancelPdfScan).toHaveBeenCalledWith('example');
    await act(async () => finish({ read: 0, failed: 0, cancelled: true }));
    await settle();
    expect(text()).toContain('Reading stopped.');
    expect(find('pdf-review-scanning')).toBeNull();
    expect(teka.savePdfReview).not.toHaveBeenCalled();
  });

  it('says why reading failed and leaves the review usable (F-047)', async () => {
    teka.getPdfReview.mockResolvedValueOnce(waiting);
    teka.readPdfScans = vi.fn(async () => {
      throw new Error('Reading text from scanned pages is not available. Nothing was changed.');
    });
    await open();
    await press('Review suggestions');
    await press('Read scanned pages');
    expect(text()).toContain('is not available. Nothing was changed.');
    expect(button('Add a work by hand')).toBeDefined();
  });

  it('offers a cut-out of a scanned page to click, and sends its area (F-047)', async () => {
    const region = [0.5, 0.5, 0.9, 0.9] as const;
    teka.getPdfReview.mockResolvedValueOnce({
      ...REVIEW,
      items: [{ ...ITEM, match: null, pictures: [] }],
      scan: {
        available: true,
        waiting: [],
        read: [1],
        regions: [
          {
            page: 1,
            index: 1000,
            width: 800,
            height: 800,
            cropped: false,
            box: [150, 150, 270, 270],
            region,
          },
        ],
      },
    });
    await open();
    await press('Review suggestions');
    await press('Choose pictures on the page');
    await clickPage(200, 200);
    expect(find('pdf-review-picture')!.textContent).toContain('cut-out 1');
    await press('Accept');
    await press('Confirm: save 1 work');
    expect(teka.savePdfReview.mock.calls[0][0].decisions[0].pictures).toContainEqual({
      page: 1,
      index: 1000,
      region,
    });
  });

  const withPicture = (words: { page: number; index: number; text: string }[]): PdfReview => ({
    ...REVIEW,
    scan: {
      available: true,
      waiting: [],
      read: [],
      regions: [],
      pictures: ITEM.pictures,
      words,
    },
  });

  it('reads the words in a picture only on request, and can be stopped (F-047)', async () => {
    let finish: (result: object) => void = () => {};
    teka.getPdfReview.mockResolvedValue(withPicture([]));
    teka.readPdfPicture = vi.fn(() => new Promise((resolve) => (finish = resolve)));
    teka.cancelPdfScan = vi.fn(async () => {});
    await open();
    await press('Review suggestions');
    expect(teka.readPdfPicture).not.toHaveBeenCalled();

    await press('Read words in picture 1');
    expect(teka.readPdfPicture).toHaveBeenCalledWith('example', 1, 0);
    expect(find('pdf-review-reading-picture')).not.toBeNull();
    await press('Stop reading');
    expect(teka.cancelPdfScan).toHaveBeenCalledWith('example');
    await act(async () => finish({ words: '', works: 0, cancelled: true }));
    await settle();
    expect(text()).toContain('Reading stopped. Nothing was changed.');
    expect(button('Read words in picture 1')).toBeDefined();
    expect(teka.savePdfReview).not.toHaveBeenCalled();
  });

  it('shows what was read in a picture, and says why when it cannot (F-047)', async () => {
    teka.getPdfReview.mockResolvedValueOnce(withPicture([]));
    teka.getPdfReview.mockResolvedValueOnce(
      withPicture([{ page: 1, index: 0, text: 'Please do not touch' }]),
    );
    teka.readPdfPicture = vi.fn(async () => ({
      words: 'Please do not touch',
      works: 0,
      cancelled: false,
    }));
    await open();
    await press('Review suggestions');
    await press('Read words in picture 1');
    expect(text()).toContain('Please do not touch');
    expect(text()).toContain('found no caption');
    expect(button('Read words in picture 1')).toBeUndefined();
    expect(teka.savePdfReview).not.toHaveBeenCalled();
  });

  it('keeps the review usable when reading a picture fails (F-047)', async () => {
    teka.getPdfReview.mockResolvedValueOnce(withPicture([]));
    teka.readPdfPicture = vi.fn(async () => {
      throw new Error('Reading this picture took too long, so TEKA stopped. Nothing was changed.');
    });
    await open();
    await press('Review suggestions');
    await press('Read words in picture 1');
    expect(text()).toContain('took too long');
    expect(button('Read words in picture 1')).toBeDefined();
    expect(button('Add a work by hand')).toBeDefined();
  });

  it('gives the manual picker back with its choice after the review is hidden', async () => {
    await open();
    await clickPage(10, 290);
    expect(text()).toContain('1 picture chosen');
    await press('Review suggestions');
    expect(button('Save to vault')).toBeUndefined();
    await press('Hide suggestions');
    expect(text()).toContain('1 picture chosen');
    expect(button('Save to vault')).toBeDefined();
  });
});
