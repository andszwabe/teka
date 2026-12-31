import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyArtistInfo, type ArtistInfo, type ArtistInfoDocument } from '../../src/shared/artist-info';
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

  beforeAll(async () => {
    const modulePath = '../../src/renderer/components/PeopleView';
    ({ PeopleView } = await import(/* @vite-ignore */ modulePath));
  });

  beforeEach(() => {
    harness = installDomHarness({ getArtistInfo: async () => stored, saveArtistInfo });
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
});
