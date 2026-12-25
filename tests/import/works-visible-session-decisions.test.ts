import { describe, expect, it } from 'vitest';
import {
  buildIngestItemDecisions,
  buildTitleCandidates,
  createDefaultBatchDefaults,
  createInitialCardDraft,
  sessionArtworksFromDrafts,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import {
  cardDraftFromSession,
  cardDraftToDescribePatch,
} from '../../src/shared/card-draft-session';
import type { ArtworkObjectEntry, IngestCard } from '../../src/shared/types';

/**
 * #14: a View described in the same session as the artwork it shows used to archive with
 * "Works Visible (0)", because the works the session itself creates were never handed to
 * `buildIngestItemDecisions` — and that function drops every `invNo` it has no candidate for.
 *
 * These tests stay at the decision layer: no files, no corpora, nothing to skip in CI.
 */

const DEFAULTS = createDefaultBatchDefaults({
  artistName: 'Meret Oppenheim Katarzyna Kobro',
  defaultCopyright: '© Meret Oppenheim Katarzyna Kobro',
});

function card(cardId: string, baseName: string): IngestCard {
  return {
    cardId,
    baseName,
    seq: null,
    seriesTemplate: '',
    files: [],
    previewFsPath: null,
    hasJpeg: true,
    hasDerivative: false,
    hasMaster: true,
    hasRaw: false,
    flags: [],
  };
}

function draftFor(patch: Partial<CardDraft>): CardDraft {
  return { ...createInitialCardDraft(DEFAULTS), ...patch };
}

describe('session artworks reach the view that shows them (#14)', () => {
  it('rebuilds the session artworks from the persisted describe patches', () => {
    const drafts = {
      'shot-1': draftFor({
        classification: 'artwork',
        artworkInvNo: 'TK-26-BLUEFIELD',
        workTitle: 'Blue  Field',
        year: '2025',
        heightStr: '120',
        widthStr: '90',
        media: ['oil on canvas'],
      }),
      'shot-2': draftFor({ classification: 'view', viewKind: 'Installation view' }),
      'shot-3': draftFor({ classification: 'artwork', workTitle: 'Untitled (no invNo)' }),
    };

    const works = sessionArtworksFromDrafts(drafts, DEFAULTS);

    expect(works).toHaveLength(1);
    expect(works[0]).toMatchObject({
      invNo: 'TK-26-BLUEFIELD',
      title: 'Blue Field',
      year: '2025',
      creator: 'Meret Oppenheim Katarzyna Kobro',
      heightCm: 120,
      widthCm: 90,
      medium: 'oil on canvas',
      copyright: '© Meret Oppenheim Katarzyna Kobro',
    });
  });

  it('resolves a view`s Works Visible from the session works — and only then', () => {
    const cards = [card('shot-2', 'view'), card('shot-1', 'blue-field')];
    const drafts = {
      'shot-1': draftFor({
        classification: 'artwork',
        artworkInvNo: 'TK-26-BLUEFIELD',
        workTitle: 'Blue Field',
      }),
      'shot-2': draftFor({
        classification: 'view',
        viewKind: 'Installation view',
        visibleArtworkInvNos: ['TK-26-BLUEFIELD'],
      }),
    };

    // The regression: without the session works, the reference has no candidate and is dropped.
    const withoutSession = buildIngestItemDecisions(cards, drafts, [], DEFAULTS);
    const emptyView = withoutSession.find((d) => d.classification === 'view');
    expect(emptyView).toBeDefined();
    expect(emptyView?.classification === 'view' && emptyView.visibleArtworks).toHaveLength(0);

    // With them, the same decision carries the work the artist named.
    const works = sessionArtworksFromDrafts(drafts, DEFAULTS);
    const candidates = buildTitleCandidates(works, []);
    const withSession = buildIngestItemDecisions(cards, drafts, candidates, DEFAULTS);
    const view = withSession.find((d) => d.classification === 'view');
    expect(view).toBeDefined();
    if (view?.classification !== 'view') throw new Error('the view decision went missing');
    expect(view.visibleArtworks ?? []).toHaveLength(1);
    expect((view.visibleArtworks ?? [])[0]).toMatchObject({
      invNo: 'TK-26-BLUEFIELD',
      title: 'Blue Field',
    });
  });

  it('P-31: createdWorks round-trips, and a described artwork wins over a created one', () => {
    const created = (invNo: string, title: string): ArtworkObjectEntry => ({
      invNo,
      title,
      creator: null,
      year: null,
      medium: null,
      media: [],
      artworkType: null,
      artworkTypes: [],
      heightCm: null,
      widthCm: null,
      depthCm: null,
      dimensionsRaw: null,
      copyright: null,
    });
    const view = draftFor({
      classification: 'view',
      visibleArtworkInvNos: ['TK-26-RED', 'TK-26-BLUEFIELD'],
      createdWorks: [created('TK-26-RED', 'Red Field'), created('TK-26-BLUEFIELD', 'Blue')],
    });
    const restored = cardDraftFromSession(DEFAULTS, {
      classification: 'view',
      describe: cardDraftToDescribePatch(view),
    });
    expect(restored.createdWorks).toEqual(view.createdWorks);

    const works = sessionArtworksFromDrafts(
      {
        'shot-view': restored,
        'shot-art': draftFor({
          classification: 'artwork',
          artworkInvNo: 'TK-26-BLUEFIELD',
          workTitle: 'Blue Field',
          year: '2025',
        }),
      },
      DEFAULTS,
    );
    expect(works.map((w) => [w.invNo, w.title, w.year])).toEqual([
      ['TK-26-BLUEFIELD', 'Blue Field', '2025'],
      ['TK-26-RED', 'Red Field', null],
    ]);
  });

  it('keeps the archive`s own works working and ranks session works first', () => {
    const works = sessionArtworksFromDrafts(
      {
        'shot-1': draftFor({
          classification: 'artwork',
          artworkInvNo: 'TK-26-BLUEFIELD',
          workTitle: 'Blue Field',
        }),
      },
      DEFAULTS,
    );
    const candidates = buildTitleCandidates(works, [
      {
        artworkInvNo: 'TK-25-ARCHIVED',
        title: 'Blue Field (study)',
        creator: 'Meret Oppenheim Katarzyna Kobro',
        year: '2025',
        medium: null,
        media: [],
        mediumParts: [],
        artworkType: null,
        artworkTypes: [],
        heightCm: null,
        widthCm: null,
        depthCm: null,
        dimensionsRaw: null,
        copyright: null,
        stackCount: 1,
        folderPathNfc: null,
      },
    ]);

    expect(candidates).toHaveLength(2);
    expect(candidates[0]).toMatchObject({ invNo: 'TK-26-BLUEFIELD', source: 'session' });
    expect(candidates[1]).toMatchObject({ invNo: 'TK-25-ARCHIVED', source: 'archive' });
  });
});
