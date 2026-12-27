import { describe, expect, it } from 'vitest';
import {
  createDefaultBatchDefaults,
  createInitialCardDraft,
  planTitleCorrection,
  renameSessionWork,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import type { ArtworkObjectEntry } from '../../src/shared/types';

const WORK: ArtworkObjectEntry = {
  invNo: 'TK-26-A',
  title: 'Blue Horse',
  creator: 'Marcel Broodthaers',
  year: '1968',
  medium: null,
  heightCm: null,
  widthCm: null,
  depthCm: null,
  dimensionsRaw: null,
  copyright: null,
};

const draft = (patch: Partial<CardDraft>): CardDraft => ({
  ...createInitialCardDraft(createDefaultBatchDefaults()),
  classification: 'artwork',
  ...patch,
});

/** The shot being retitled: typing has already cleared its link. */
const typed = draft({ workTitle: 'Blue Hores' });
const linked = draft({ artworkInvNo: WORK.invNo, workTitle: WORK.title });

const plan = (
  drafts: Record<string, CardDraft>,
  title = 'Blue Hores',
  archiveArtworks: { artworkInvNo: string }[] = [],
) =>
  planTitleCorrection({
    drafts,
    cardId: 'one',
    linkedInvNo: WORK.invNo,
    title,
    sessionWorks: [WORK],
    archiveArtworks,
  });

describe('mistyped title on import', () => {
  it('renames in place when only this shot uses the work, keeping the inventory number', () => {
    const drafts = { one: typed };
    expect(plan(drafts)).toBe('rename');

    const next = renameSessionWork({
      drafts,
      sessionWorks: [WORK],
      cardId: 'one',
      invNo: WORK.invNo,
      title: 'Blue Hores',
    });
    expect(next.sessionWorks).toEqual([{ ...WORK, title: 'Blue Hores' }]);
    expect(next.drafts.one).toMatchObject({ artworkInvNo: WORK.invNo, workTitle: 'Blue Hores' });
  });

  it('treats a dropped or an added letter as a near-miss', () => {
    expect(plan({ one: typed }, 'Blue Hors')).toBe('rename');
    expect(plan({ one: typed }, 'Blue Horses')).toBe('rename');
  });

  it('asks when another shot or a view uses the work', () => {
    expect(plan({ one: typed, two: linked })).toBe('ask');
    const view = draft({ classification: 'view', visibleArtworkInvNos: [WORK.invNo] });
    expect(plan({ one: typed, two: view })).toBe('ask');
  });

  it('"Rename for all" renames the work on every shot that uses it', () => {
    const view = draft({
      classification: 'view',
      visibleArtworkInvNos: [WORK.invNo],
      createdWorks: [WORK],
    });
    const other = draft({ artworkInvNo: 'TK-26-B', workTitle: 'Red Square' });
    const next = renameSessionWork({
      drafts: { one: typed, two: linked, three: view, four: other },
      sessionWorks: [WORK],
      cardId: 'one',
      invNo: WORK.invNo,
      title: 'Blue Hores',
    });
    expect(next.drafts.one.workTitle).toBe('Blue Hores');
    expect(next.drafts.two).toMatchObject({ artworkInvNo: WORK.invNo, workTitle: 'Blue Hores' });
    expect(next.drafts.three.createdWorks?.[0].title).toBe('Blue Hores');
    expect(next.drafts.three.visibleArtworkInvNos).toEqual([WORK.invNo]);
    expect(next.drafts.four).toBe(other);
  });

  it('never offers to rename an archived work', () => {
    expect(plan({ one: typed }, 'Blue Hores', [{ artworkInvNo: WORK.invNo }])).toBe('new');
    const committed = { ...linked, committedAt: '2026-12-27T10:00:00Z' };
    expect(plan({ one: typed, two: committed })).toBe('new');
  });

  it('makes a new work for a genuinely different title', () => {
    expect(plan({ one: typed }, 'Red Square')).toBe('new');
    expect(plan({ one: typed }, 'Horse')).toBe('new');
  });
});
