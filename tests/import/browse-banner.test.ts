import { describe, expect, it } from 'vitest';
import {
  awaitingEditsStageFilter,
  isResumableStage,
} from '../../src/shared/import-resume-filter';
import type {
  ImportStageName,
  ResumableSummary,
} from '../../src/shared/import-session';

/**
 * D-133 Q-5: one banner component, two hosts, one filter. Browse offers only the stop state; Import
 * offers every unfinished session. These are filter assertions, not DOM assertions — the same
 * `ResumableSummary` shape feeds both hosts.
 */

const ALL_STAGES: readonly ImportStageName[] = [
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

function summary(stage: ImportStageName): ResumableSummary {
  return {
    id: `ses_${stage}`,
    name: `import_${stage}`,
    stage,
    progress: 'a sentence',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    sourcePath: null,
  };
}

describe('the resume banner filter', () => {
  it('passes an awaiting-edits session in Browse', () => {
    expect(awaitingEditsStageFilter(summary('awaiting-edits'))).toBe(true);
  });

  it('fails the Browse filter for every other stage, finished or not', () => {
    const others = ALL_STAGES.filter((stage) => stage !== 'awaiting-edits');
    expect(others.length).toBe(ALL_STAGES.length - 1);
    for (const stage of others) {
      expect(awaitingEditsStageFilter(summary(stage)), stage).toBe(false);
    }
  });

  it('offers a classify session inside Import only', () => {
    const sessions = [summary('classify'), summary('awaiting-edits')].sort(
      (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );
    expect(sessions.filter(awaitingEditsStageFilter).map((s) => s.stage)).toEqual([
      'awaiting-edits',
    ]);
  });

  it('passes every non-terminal stage plus awaiting-edits in Import', () => {
    const nonTerminal = ALL_STAGES.filter(
      (stage) => stage !== 'committed' && stage !== 'abandoned',
    );
    for (const stage of nonTerminal) {
      expect(isResumableStage(stage), stage).toBe(true);
    }
    expect(nonTerminal).toContain('awaiting-edits');
    expect(isResumableStage('committed')).toBe(false);
    expect(isResumableStage('abandoned')).toBe(false);
  });
});
