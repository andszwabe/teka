import { describe, expect, it } from 'vitest';
import {
  NON_TERMINAL_STAGES,
  assertTransition,
  isTerminal,
} from '../../src/core/import-session/stage-machine';
import {
  ImportRefusalError,
  type ImportStage,
  type RawsDecision,
  type SessionRecord,
} from '../../src/core/import-session/types';

interface Edge {
  from: ImportStage;
  to: ImportStage;
  rawsDecision?: RawsDecision;
}

function recordWith(rawsDecision: RawsDecision | null): Pick<SessionRecord, 'rawsDecision'> {
  return { rawsDecision };
}

const LEGAL_EDGES: ReadonlyArray<Edge> = [
  { from: 'type', to: 'context' },
  { from: 'context', to: 'source' },
  { from: 'source', to: 'raws' },
  { from: 'source', to: 'summary' },
  { from: 'raws', to: 'awaiting-edits', rawsDecision: 'edit-first' },
  // Either choice reaches the summary: the copy is confirmed there, and `awaiting-edits` only
  // comes after the copy (spec §4 branch A).
  { from: 'raws', to: 'summary', rawsDecision: 'edit-first' },
  { from: 'raws', to: 'summary', rawsDecision: 'pre-edited' },
  { from: 'summary', to: 'copy' },
  { from: 'copy', to: 'classify' },
  { from: 'copy', to: 'awaiting-edits', rawsDecision: 'edit-first' },
  { from: 'classify', to: 'describe' },
  { from: 'describe', to: 'review' },
  { from: 'review', to: 'commit' },
  { from: 'commit', to: 'committed' },
  { from: 'commit', to: 'describe' },
  { from: 'awaiting-edits', to: 'source' },
  ...NON_TERMINAL_STAGES.map((from) => ({ from, to: 'abandoned' as ImportStage })),
];

const ILLEGAL_EDGES: ReadonlyArray<Edge> = [
  { from: 'context', to: 'classify' },
  { from: 'type', to: 'commit' },
  { from: 'classify', to: 'commit' },
  { from: 'review', to: 'committed' },
  { from: 'raws', to: 'summary' },
  { from: 'raws', to: 'awaiting-edits' },
  { from: 'raws', to: 'awaiting-edits', rawsDecision: 'pre-edited' },
  // The stop state is only reachable from a copy after "edit first" was chosen.
  { from: 'copy', to: 'awaiting-edits' },
  { from: 'copy', to: 'awaiting-edits', rawsDecision: 'pre-edited' },
  { from: 'copy', to: 'source' },
  { from: 'source', to: 'commit' },
  { from: 'committed', to: 'abandoned' },
  { from: 'committed', to: 'context' },
  { from: 'abandoned', to: 'source' },
  { from: 'type', to: 'type' },
];

describe('Import stage matrix', () => {
  it('accepts every legal edge, with the raws decision each exit needs', () => {
    for (const edge of LEGAL_EDGES) {
      expect(
        () => assertTransition(edge.from, edge.to, recordWith(edge.rawsDecision ?? null)),
        `${edge.from} -> ${edge.to} must be legal`,
      ).not.toThrow();
    }
  });

  it('refuses every illegal edge with STAGE_ILLEGAL naming both stages', () => {
    for (const edge of ILLEGAL_EDGES) {
      let caught: unknown;
      try {
        assertTransition(edge.from, edge.to, recordWith(edge.rawsDecision ?? null));
      } catch (error) {
        caught = error;
      }

      expect(caught, `${edge.from} -> ${edge.to} must be refused`).toBeInstanceOf(
        ImportRefusalError,
      );
      const error = caught as ImportRefusalError;
      expect(error.code).toBe('STAGE_ILLEGAL');
      expect(error.message).toContain(`"${edge.from}"`);
      expect(error.message).toContain(`"${edge.to}"`);
      expect(error.message.length).toBeGreaterThan(0);
    }
  });

  it('says when the raws decision is the reason', () => {
    let caught: unknown;
    try {
      assertTransition('raws', 'summary');
    } catch (error) {
      caught = error;
    }
    const error = caught as ImportRefusalError;
    expect(error.code).toBe('STAGE_ILLEGAL');
    expect(error.message).toContain('raws decision');
    expect(error.message).toContain('"raws"');
    expect(error.message).toContain('"summary"');

    // A wrong decision is named too: edit-first may reach the summary, but pre-edited alone may
    // leave `raws` for `awaiting-edits`.
    let editFirst: unknown;
    try {
      assertTransition('raws', 'awaiting-edits', recordWith('pre-edited'));
    } catch (error) {
      editFirst = error;
    }
    const wrong = editFirst as ImportRefusalError;
    expect(wrong.code).toBe('STAGE_ILLEGAL');
    expect(wrong.message).toContain('"pre-edited"');
    expect(wrong.message).toContain('"edit-first"');
  });

  it('refuses every exit from awaiting-edits except source with RAWS_AWAITING_EDITS', () => {
    const stages: readonly ImportStage[] = [
      'type',
      'context',
      'source',
      'raws',
      'summary',
      'copy',
      'classify',
      'describe',
      'review',
      'commit',
      'committed',
      'awaiting-edits',
      'abandoned',
    ];

    for (const to of stages) {
      if (to === 'source') continue;
      let caught: unknown;
      try {
        assertTransition('awaiting-edits', to, recordWith('edit-first'));
      } catch (error) {
        caught = error;
      }
      expect(caught, `awaiting-edits -> ${to} must be refused`).toBeInstanceOf(
        ImportRefusalError,
      );
      const error = caught as ImportRefusalError;
      // Never the generic code: an agent must be able to tell this stop state from a bad sequence.
      expect(error.code).toBe('RAWS_AWAITING_EDITS');
      expect(error.message).toContain('raw/');
      expect(error.message).toContain('edited/');
      expect(error.message).toContain('Resume');
      expect(error.message).toContain(`"awaiting-edits"`);
      expect(error.message).toContain(`"${to}"`);
    }

    expect(() => assertTransition('awaiting-edits', 'source', recordWith('edit-first'))).not.toThrow();
  });

  it('refuses every ordered stage pair outside the null-decision legal set', () => {
    const stages: readonly ImportStage[] = [
      'type',
      'context',
      'source',
      'raws',
      'summary',
      'copy',
      'classify',
      'describe',
      'review',
      'commit',
      'committed',
      'awaiting-edits',
      'abandoned',
    ];

    // Exits that need a raws decision are excluded from the null-decision legal set.
    const legalWithNullDecision = new Set(
      LEGAL_EDGES.filter((edge) => edge.rawsDecision === undefined).map(
        (edge) => `${edge.from}>${edge.to}`,
      ),
    );

    let refusedPairs = 0;
    let awaitingPairs = 0;
    for (const from of stages) {
      for (const to of stages) {
        if (legalWithNullDecision.has(`${from}>${to}`)) continue;

        let caught: unknown;
        try {
          assertTransition(from, to, recordWith(null));
        } catch (error) {
          caught = error;
        }

        expect(caught, `${from} -> ${to} must be refused`).toBeInstanceOf(
          ImportRefusalError,
        );
        // The stop state has its own code; every other refusal stays generic.
        const expectedCode =
          from === 'awaiting-edits' && to !== 'source' ? 'RAWS_AWAITING_EDITS' : 'STAGE_ILLEGAL';
        expect((caught as ImportRefusalError).code, `${from} -> ${to}`).toBe(expectedCode);
        if (expectedCode === 'RAWS_AWAITING_EDITS') awaitingPairs += 1;
        refusedPairs += 1;
      }
    }

    expect(refusedPairs).toBe(147);
    expect(awaitingPairs).toBe(12);

    for (const to of ['awaiting-edits', 'summary'] as const) {
      expect(() => assertTransition('raws', to, recordWith(null))).toThrowError(
        ImportRefusalError,
      );
    }
  });

  it('marks only committed, awaiting-edits and abandoned as terminal', () => {
    expect(isTerminal('committed')).toBe(true);
    expect(isTerminal('awaiting-edits')).toBe(true);
    expect(isTerminal('abandoned')).toBe(true);

    for (const stage of NON_TERMINAL_STAGES) {
      expect(isTerminal(stage)).toBe(false);
    }
    expect(NON_TERMINAL_STAGES).toHaveLength(10);
  });
});
