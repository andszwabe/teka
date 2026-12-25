import type { ImportStageName, ResumableSummary } from './import-session';

/**
 * The Browse shell's filter (D-133 Q-5): the top bar offers only the stop state, where the originals
 * are copied and TEKA waits for the artist's exports. Every other unfinished stage is offered inside
 * Import, not on the Browse screen.
 */
export function awaitingEditsStageFilter(
  session: Pick<ResumableSummary, 'stage'>,
): boolean {
  return session.stage === 'awaiting-edits';
}

/**
 * The Import host offers every unfinished session, `awaiting-edits` included. `listResumable` never
 * returns a committed or abandoned record, so passing no filter and passing this predicate agree.
 */
export function isResumableStage(stage: ImportStageName): boolean {
  return stage !== 'committed' && stage !== 'abandoned';
}
