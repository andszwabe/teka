import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyVenueDetails, type StoredVenue } from '../../src/shared/entities';
import type { GalleristDocument } from '../../src/shared/gallerist';
import { createFakeDom, type FakeDomElement } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const VENUE_ID = 'ven_11111111-1111-4111-8111-111111111111';
const VAULT_A = '22222222-2222-4222-8222-222222222222';
const VAULT_B = '33333333-3333-4333-8333-333333333333';

function makeDoc(position: string, revision = position): GalleristDocument {
  return {
    info: { galleryId: VENUE_ID, position, artistVaults: [] },
    revision,
    vaultChoices: [],
  };
}

function makeVenue(): StoredVenue {
  const details = emptyVenueDetails();
  details.public.name = 'Example Gallery';
  return {
    record: { ...details, kind: 'venue', id: VENUE_ID } as StoredVenue['record'],
    token: 't1',
    readOnly: false,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

type Store = { unsaved(): unknown[] };

describe('F-031: the typed position in Gallery survives a refresh', () => {
  let server: ViteDevServer;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let GalleryView: React.FC<Record<string, unknown>>;
  let DraftStore: new () => Store;
  let describeUnsavedWork: (input: Record<string, unknown>) => string | null;

  let stored: GalleristDocument;
  let positions: Store;
  let venueDrafts: Store;
  let api: Record<string, ReturnType<typeof vi.fn>>;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    GalleryView = (
      (await server.ssrLoadModule('/src/renderer/gallery/GalleryView.tsx')) as {
        GalleryView: React.FC<Record<string, unknown>>;
      }
    ).GalleryView;
    DraftStore = (
      (await server.ssrLoadModule('/src/renderer/lib/draft-store.ts')) as {
        DraftStore: new () => Store;
      }
    ).DraftStore;
    describeUnsavedWork = (
      (await server.ssrLoadModule('/src/renderer/App.tsx')) as {
        describeUnsavedWork: (input: Record<string, unknown>) => string | null;
      }
    ).describeUnsavedWork;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
    root = null;
    stored = makeDoc('Director');
    positions = new DraftStore();
    venueDrafts = new DraftStore();
    api = {
      getGalleristInfo: vi.fn(async () => ({ ok: true, value: stored })),
      saveGalleristInfo: vi.fn(async (info: GalleristDocument['info']) => {
        stored = makeDoc(info.position);
        return { ok: true, value: stored };
      }),
      listVenueRecords: vi.fn(async () => ({
        ok: true,
        value: { venues: [makeVenue()], problems: [] },
      })),
      listPersonRecords: vi.fn(async () => ({ ok: true, value: { people: [], problems: [] } })),
      listEvents: vi.fn(async () => []),
      listExhibitions: vi.fn(async () => ({ ok: true, value: { exhibitions: [] } })),
      saveVenueRecord: vi.fn(async () => ({ ok: true, value: makeVenue() })),
    };
    (globalThis as unknown as { window: { teka: unknown } }).window.teka = api;
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    dom.cleanup();
  });

  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 15))));
  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const field = () => find('gallery-position')!;

  async function show(dataRevision = '1', vaultId = VAULT_A): Promise<void> {
    await act(async () => {
      root ??= createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(GalleryView, {
          // The app remounts the view for another vault.
          key: vaultId,
          drafts: venueDrafts,
          positionDrafts: positions,
          activeVaultId: vaultId,
          activeVaultRawPath: `/vaults/${vaultId}`,
          dataRevision,
          setMode: vi.fn(),
        }),
      );
    });
    await settle();
  }

  async function type(el: FakeDomElement, value: string): Promise<void> {
    await act(async () => {
      el.focus();
      const setter = Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')?.set;
      setter?.call(el, value);
      el.dispatchEvent(new dom.FakeEvent('input', { bubbles: true }));
      // React is loaded before the fake DOM, so it notices typing on key release.
      el.dispatchEvent(new dom.FakeEvent('keyup', { bubbles: true }));
    });
    await settle();
  }

  async function leave(): Promise<void> {
    await act(async () => (field() as unknown as { blur(): void }).blur());
    await settle();
  }

  const warning = () =>
    describeUnsavedWork({
      shotTitles: [],
      renamedTitles: [],
      batch: false,
      eventTitles: [],
      settings: false,
      venueNames: [],
      personNames: [],
      galleryPosition: positions.unsaved().length > 0,
    });

  it('keeps typed text when saved data changes while the field is still in use', async () => {
    await show('1');
    await type(field(), 'Senior curator');
    await show('2');

    expect(field().value).toBe('Senior curator');
    expect(api.saveGalleristInfo).not.toHaveBeenCalled();
  });

  it('keeps typed text when a venue save finishes while typing', async () => {
    const save = deferred<unknown>();
    api.saveVenueRecord.mockImplementation(() => save.promise);
    await show();
    await act(async () => find('venue-record-save')!.click());
    await type(field(), 'Senior curator');
    const reads = api.getGalleristInfo.mock.calls.length;
    await act(async () => save.resolve({ ok: true, value: makeVenue() }));
    await settle();

    expect(api.getGalleristInfo.mock.calls.length).toBeGreaterThan(reads);
    expect(field().value).toBe('Senior curator');
  });

  it('keeps typed text after a refused save and a later reload', async () => {
    api.saveGalleristInfo.mockResolvedValue({ ok: false, message: 'Not saved.' });
    await show('1');
    await type(field(), 'Senior curator');
    await leave();
    stored = makeDoc('Registrar');
    await show('2');

    expect(field().value).toBe('Senior curator');
    expect(find('gallery-message')!.textContent).toBe('Not saved.');
    expect(warning()).toBe('Unsaved changes: your position in Gallery.');
  });

  it('shows a newer stored position in an untouched field', async () => {
    await show('1');
    stored = makeDoc('Registrar');
    await show('2');

    expect(field().value).toBe('Registrar');
    expect(warning()).toBeNull();
  });

  it('warns about typing until leaving the field saves it, once', async () => {
    await show();
    await type(field(), 'Senior curator');
    expect(warning()).toBe('Unsaved changes: your position in Gallery.');
    await leave();

    expect(api.saveGalleristInfo).toHaveBeenCalledTimes(1);
    expect(api.saveGalleristInfo.mock.calls[0][0].position).toBe('Senior curator');
    expect(field().value).toBe('Senior curator');
    expect(warning()).toBeNull();
  });

  it('keeps what was typed while an earlier save was still running', async () => {
    const save = deferred<unknown>();
    api.saveGalleristInfo.mockImplementation(() => save.promise);
    await show();
    await type(field(), 'Senior');
    await leave();
    await type(field(), 'Senior curator');
    await act(async () => save.resolve({ ok: true, value: makeDoc('Senior') }));
    await settle();

    expect(field().value).toBe('Senior curator');
    expect(warning()).not.toBeNull();
  });

  it('does not let a reload that started before a save bring the old position back', async () => {
    await show('1');
    const read = deferred<unknown>();
    const old = stored;
    api.getGalleristInfo.mockImplementationOnce(() => read.promise);
    await show('2');
    await type(field(), 'Senior curator');
    await leave();
    await act(async () => read.resolve({ ok: true, value: old }));
    await settle();

    expect(field().value).toBe('Senior curator');
  });

  it('never shows or saves one vault’s typing in another', async () => {
    await show('1', VAULT_A);
    await type(field(), 'Senior curator');
    stored = makeDoc('Registrar');
    await show('1', VAULT_B);

    expect(field().value).toBe('Registrar');
    await act(async () => field().focus());
    await leave();
    expect(api.saveGalleristInfo).not.toHaveBeenCalled();

    stored = makeDoc('Director');
    await show('1', VAULT_A);
    expect(field().value).toBe('Senior curator');
  });
});
