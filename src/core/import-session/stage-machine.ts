import {
  ImportRefusalError,
  type ImportStage,
  type RawsDecision,
  type SessionRecord,
} from './types';

/**
 * The whole stage matrix. Anything not listed here is refused — there is no implicit "any other
 * transition", so a caller can rely on this table as the definition of a legal sequence.
 */
const TRANSITIONS: Record<ImportStage, readonly ImportStage[]> = {
  type: ['context', 'abandoned'],
  context: ['source', 'abandoned'],
  source: ['raws', 'summary', 'abandoned'],
  raws: ['summary', 'awaiting-edits', 'abandoned'],
  summary: ['copy', 'abandoned'],
  copy: ['classify', 'awaiting-edits', 'abandoned'],
  classify: ['describe', 'abandoned'],
  describe: ['review', 'abandoned'],
  review: ['commit', 'abandoned'],
  // A partial commit returns to `describe` when uncommitted shots remain so the session stays resumable.
  commit: ['committed', 'describe', 'abandoned'],
  'awaiting-edits': ['source'],
  committed: [],
  abandoned: [],
};

const TERMINAL_STAGES: ReadonlySet<ImportStage> = new Set<ImportStage>([
  'committed',
  'awaiting-edits',
  'abandoned',
]);

export const NON_TERMINAL_STAGES: readonly ImportStage[] = [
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
];

export function isTerminal(stage: ImportStage): boolean {
  return TERMINAL_STAGES.has(stage);
}

/**
 * The raws decision an edge requires. `'any'` means the artist must have chosen at all (the summary
 * is reached after either choice); a concrete value means only that choice may take the edge.
 *
 * `copy → awaiting-edits` is the stop state's only way in: without an `edit-first` decision there
 * are no separate exports to wait for, so a copy can always continue to classify instead.
 */
function requiredRawsDecision(
  from: ImportStage,
  to: ImportStage,
): RawsDecision | 'any' | null {
  if (from === 'raws' && to === 'summary') return 'any';
  if (from === 'raws' && to === 'awaiting-edits') return 'edit-first';
  if (from === 'copy' && to === 'awaiting-edits') return 'edit-first';
  return null;
}

function awaitingEditsRefusal(to: ImportStage): ImportRefusalError {
  return new ImportRefusalError(
    'RAWS_AWAITING_EDITS',
    `Cannot move an import session from "awaiting-edits" to "${to}": the camera originals are in "raw/", and TEKA waits for your exported files in "edited/". Press Resume: it re-reads the source and continues from there.`,
    [
      'Export the edited files from your editor into the session\'s "edited/" folder, then press Resume.',
      'TEKA never edits, renames or archives a camera original; the originals stay in "raw/".',
    ],
  );
}

export function assertTransition(
  from: ImportStage,
  to: ImportStage,
  record?: Pick<SessionRecord, 'rawsDecision'>,
): void {
  // The stop state is not an error and not a generic illegal move: it says exactly what is missing
  // and how to leave, so an agent reading the code cannot walk past it by trying another exit.
  if (from === 'awaiting-edits' && to !== 'source') {
    throw awaitingEditsRefusal(to);
  }

  const allowed = TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw new ImportRefusalError(
      'STAGE_ILLEGAL',
      `Cannot move an import session from "${from}" to "${to}".`,
      allowed.length > 0 ? [`Legal next stages from "${from}": ${allowed.join(', ')}.`] : undefined,
    );
  }

  const required = requiredRawsDecision(from, to);
  if (required === null) return;

  if (required === 'any') {
    if (record?.rawsDecision === null || record?.rawsDecision === undefined) {
      throw new ImportRefusalError(
        'STAGE_ILLEGAL',
        `Cannot move an import session from "${from}" to "${to}": no raws decision has been made; choose how the camera originals are handled before continuing.`,
        [
          'Decide "edit-first" or "pre-edited" on the raws screen, then move from "raws" to "summary".',
        ],
      );
    }
    return;
  }

  if (record?.rawsDecision !== required) {
    const reason =
      record?.rawsDecision === null || record?.rawsDecision === undefined
        ? 'no raws decision has been made'
        : `the raws decision is "${record.rawsDecision}"`;
    throw new ImportRefusalError(
      'STAGE_ILLEGAL',
      `Cannot move an import session from "${from}" to "${to}": ${reason}; this exit requires "${required}".`,
      [`Set the raws decision to "${required}" before moving from "${from}" to "${to}".`],
    );
  }
}
