import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARTIST_PORTRAIT_RELATIVE_PATH,
  emptyArtistInfo,
  type ArtistInfo,
  type ArtistInfoDocument,
  type ArtistPortraitActionResult,
} from '../../src/shared/artist-info';
import type { PersonSummary } from '../../src/shared/types';
import { installDomHarness, type FakeElement } from '../helpers/fake-dom';

const person = (name: string, isSelf: boolean): PersonSummary => ({
  personKey: name.toLowerCase(),
  name,
  roles: ['artist'],
  isSelf,
  artworkCount: 0,
  eventCount: 0,
  artworkInvNos: [],
  eventIds: [],
});

describe('Me hub', () => {
  let PeopleView: React.FC<Record<string, unknown>>;
  let harness: ReturnType<typeof installDomHarness>;
  let root: Root;
  const gallery = { id: 'g1', name: 'Example Gallery', website: '', instagram: '', email: '' };
  const stored: ArtistInfoDocument = {
    info: { ...emptyArtistInfo(), galleries: [gallery] },
    revision: 'r1',
    languages: ['en', 'pl'],
    vaultBirthDate: null,
  };
  const saveArtistInfo = vi.fn(async (info: ArtistInfo) => ({ ...stored, info }));
  const pickArtistPortraitFromDisk = vi.fn(async (): Promise<ArtistPortraitActionResult> => ({
    ok: true,
    doc: {
      ...stored,
      info: {
        ...stored.info,
        portrait: { relativePath: ARTIST_PORTRAIT_RELATIVE_PATH, imageDataHash: 'jpeg-scan:abc' },
      },
      revision: 'r2',
      portraitAvailable: true,
    },
  }));
  const removeArtistPortrait = vi.fn(async (): Promise<ArtistPortraitActionResult> => ({
    ok: true,
    doc: { ...stored, info: { ...stored.info, portrait: null }, revision: 'r3', portraitAvailable: false },
  }));

  beforeAll(async () => {
    const modulePath = '../../src/renderer/components/PeopleView';
    ({ PeopleView } = await import(/* @vite-ignore */ modulePath));
  });

  beforeEach(() => {
    saveArtistInfo.mockClear();
    pickArtistPortraitFromDisk.mockClear();
    removeArtistPortrait.mockClear();
    harness = installDomHarness({
      getArtistInfo: async () => stored,
      saveArtistInfo,
      pickArtistPortraitFromDisk,
      removeArtistPortrait,
    });
    // React looks up the other radios of a group from the document.
    Object.assign((globalThis as unknown as { document: object }).document, { querySelectorAll: () => [] });
    root = createRoot(harness.container as unknown as Parameters<typeof createRoot>[0]);
  });

  afterEach(() => {
    act(() => root.unmount());
    harness.cleanup();
  });

  const find = (testId: string) => harness.container.querySelector(`[data-testid="${testId}"]`);
  const click = async (el: FakeElement | null) => {
    await act(async () => el!.click());
  };

  it('pins Me outside the count, unfolds the profile and saves the chosen gallery', async () => {
    await act(async () => {
      root.render(
        React.createElement(PeopleView, {
          people: [person('Marcel Broodthaers', true), person('Example Curator', false)],
          artworks: [],
          events: [],
          selectedPersonKey: null,
          onSelectPerson: () => {},
          onOpenArtwork: () => {},
          onOpenEvent: () => {},
          headingTitle: 'People',
          headingSubtitle: '',
          vaultId: 'vault-1',
        }),
      );
    });

    expect(harness.container.textContent).toContain('1 person');
    expect(find('artist-profile')).toBeNull();
    const row = find('people-me')!.querySelector('button')!;
    expect(row.getAttribute('aria-expanded')).toBe('false');

    await click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(find('artist-profile')!.textContent).toContain('Example Gallery');

    await click(find('me-edit'));
    await click(find('me-gallery-primary'));
    const form = find('artist-profile')!.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent({
        type: 'submit',
        bubbles: true,
        target: null,
        currentTarget: null,
        defaultPrevented: false,
        stopped: false,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    });

    expect(saveArtistInfo).toHaveBeenCalledWith(
      expect.objectContaining({ primaryGalleryId: 'g1' }),
      'r1',
      'vault-1',
    );
    expect(find('me-save')).toBeNull();
  });

  it('shows a placeholder, chooses a portrait, surfaces errors without clearing, and removes it', async () => {
    await act(async () => {
      root.render(
        React.createElement(PeopleView, {
          people: [person('Marcel Broodthaers', true)],
          artworks: [],
          events: [],
          selectedPersonKey: null,
          onSelectPerson: () => {},
          onOpenArtwork: () => {},
          onOpenEvent: () => {},
          headingTitle: 'People',
          headingSubtitle: '',
          vaultId: 'vault-1',
        }),
      );
    });

    await click(find('people-me')!.querySelector('button')!);
    expect(find('me-portrait-placeholder')).not.toBeNull();
    expect(find('me-portrait-img')).toBeNull();
    expect(find('me-remove-portrait')).toBeNull();

    // Choose portrait succeeds and switches placeholder -> img.
    await click(find('me-choose-portrait'));
    expect(pickArtistPortraitFromDisk).toHaveBeenCalledWith('r1', 'vault-1');
    expect(find('me-portrait-img')).not.toBeNull();
    expect(find('me-portrait-img')!.getAttribute('src')).toContain('thumb://image/artist/portrait.jpg');
    expect(find('me-remove-portrait')).not.toBeNull();

    // Failed replace shows alert and keeps existing portrait.
    pickArtistPortraitFromDisk.mockResolvedValueOnce({
      ok: false,
      reason: 'UNREADABLE_IMAGE',
      message: 'TEKA could not read “bad.txt” as an image.',
    });
    await click(find('me-choose-portrait'));
    expect(find('me-portrait-img')).not.toBeNull();
    expect(harness.container.querySelector('[role="alert"]')?.textContent).toContain('could not read');

    // Remove portrait clears it back to placeholder.
    await click(find('me-remove-portrait'));
    expect(removeArtistPortrait).toHaveBeenCalledWith('r2', 'vault-1');
    expect(find('me-portrait-placeholder')).not.toBeNull();
    expect(find('me-portrait-img')).toBeNull();
    expect(find('me-remove-portrait')).toBeNull();
  });
});
