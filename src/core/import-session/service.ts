import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  IMPORT_CONTEXT_FILE,
  normalizeImportContext,
  type ImportContext,
  type ImportContextFile,
} from '../../shared/import-context';
import { sanitizeSlugAscii } from '../naming/engine';
import { normalizePathNfc, toNfc } from '../naming/unicode';
import { ensureDirInVault } from '../vault/root-guard';
import { JsonRecordError, readJson, writeJsonAtomic } from './atomic-json';
import { allocateImportFolderName, eventFolderName, nextStudioName } from './names';
import { NON_TERMINAL_STAGES, assertTransition } from './stage-machine';
import {
  IMPORT_SESSIONS_DIR,
  ImportRefusalError,
  SESSION_RECORD_FILE,
  type CreateSessionInput,
  type ImportJoinOverride,
  type ImportSplitOverride,
  type ImportStage,
  type RawsDecision,
  type SessionRecord,
  type ShotDecision,
} from './types';

/**
 * The import session service (D-128): every function takes explicit paths, every mutation re-reads
 * `session.json`, applies, advances `updatedAt` and writes atomically. Nothing is renamed, moved or
 * deleted — a session record is a label over a folder, not a second source of truth.
 */

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * `updatedAt` must advance on every mutation. The wall clock can return the same millisecond for two
 * consecutive calls, so the stored timestamp is strictly monotonic instead.
 */
function advanceIso(previous: string): string {
  const now = Date.now();
  const prior = Date.parse(previous);
  return new Date(Number.isFinite(prior) && prior >= now ? prior + 1 : now).toISOString();
}

const COMMIT_ONLY_TARGET_STAGES: ReadonlySet<ImportStage> = new Set<ImportStage>([
  'commit',
  'committed',
]);
const PRE_COPY_MUTATION_STAGES: ReadonlySet<ImportStage> = new Set<ImportStage>([
  'type',
  'context',
  'source',
  'raws',
  'summary',
]);
export const SHOT_MUTATION_FORBIDDEN_STAGES: ReadonlySet<ImportStage> = new Set<ImportStage>([
  'copy',
  'commit',
  'committed',
  'awaiting-edits',
  'abandoned',
]);
const PLACED_RECORD_FORBIDDEN_STAGES: ReadonlySet<ImportStage> = new Set<ImportStage>([
  'commit',
  'committed',
  'abandoned',
]);

function listSessionDirNames(importsRoot: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(importsRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

export interface ScannedRecord {
  filePath: string;
  value: unknown;
}

/** A stored folder name is only ever a label; one that could steer a path elsewhere marks a tampered record. */
function isPlainFolderName(stored: unknown, actualName: string): boolean {
  if (stored === undefined) return true;
  if (typeof stored !== 'string') return false;
  return toNfc(stored) === toNfc(actualName) || !(/[\\/]/.test(stored) || stored.includes('..'));
}

export function scanSessionRecords(importsRoot: string): {
  records: ScannedRecord[];
  corruptPaths: string[];
} {
  const records: ScannedRecord[] = [];
  const corruptPaths: string[] = [];

  for (const name of listSessionDirNames(importsRoot)) {
    const filePath = path.join(importsRoot, name, SESSION_RECORD_FILE);
    let value: unknown;
    try {
      value = readJson<unknown>(filePath);
    } catch (error) {
      if (error instanceof JsonRecordError) {
        corruptPaths.push(filePath);
        continue;
      }
      throw error;
    }
    if (value === null) continue;
    if (typeof value === 'object' && !Array.isArray(value)) {
      const record = value as { folderName?: unknown };
      if (!isPlainFolderName(record.folderName, name)) {
        corruptPaths.push(filePath);
        continue;
      }
      // The folder may have been renamed since the record was written: its name on disk is the name.
      record.folderName = toNfc(name);
    }
    records.push({ filePath, value });
  }

  return { records, corruptPaths };
}

function corruptRecord(filePath: string): ImportRefusalError {
  return new ImportRefusalError(
    'SESSION_RECORD_CORRUPT',
    `The import session record is unreadable: ${filePath}. The file was left in place.`,
    ['Inspect the file; TEKA never deletes or rewrites a corrupt record.'],
  );
}

function validateRecord(value: unknown, filePath: string): SessionRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw corruptRecord(filePath);
  }

  const candidate = value as Partial<SessionRecord> & { schemaVersion?: unknown };
  if (candidate.schemaVersion !== 2) {
    if (typeof candidate.schemaVersion === 'number') {
      throw new ImportRefusalError(
        'SESSION_UNSUPPORTED_SCHEMA',
        `The import session record ${filePath} uses schema ${candidate.schemaVersion}; this build reads schema 2.`,
        ['Open the session with the TEKA build that wrote it, or start a new import session.'],
      );
    }
    throw corruptRecord(filePath);
  }

  if (typeof candidate.id !== 'string' || !candidate.id) {
    throw corruptRecord(filePath);
  }
  if (!isPlainFolderName(candidate.folderName, path.basename(path.dirname(filePath)))) {
    throw corruptRecord(filePath);
  }
  return candidate as SessionRecord;
}

function isV2Record(value: unknown): value is SessionRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Partial<SessionRecord>;
  return candidate.schemaVersion === 2 && typeof candidate.id === 'string' && candidate.id !== '';
}

function findSessionRecord(
  importsRoot: string,
  id: string,
): { filePath: string; record: SessionRecord } {
  const { records, corruptPaths } = scanSessionRecords(importsRoot);

  for (const entry of records) {
    if (!entry.value || typeof entry.value !== 'object' || Array.isArray(entry.value)) continue;
    if ((entry.value as { id?: unknown }).id !== id) continue;
    return { filePath: entry.filePath, record: validateRecord(entry.value, entry.filePath) };
  }

  // A corrupt record cannot carry a readable id; surface it rather than claim the session is missing.
  if (corruptPaths.length > 0) throw corruptRecord(corruptPaths[0]);

  throw new ImportRefusalError(
    'SESSION_NOT_FOUND',
    `No import session with id "${id}" exists under ${importsRoot}.`,
  );
}

function byUpdatedAtDesc(a: SessionRecord, b: SessionRecord): number {
  const aTime = Date.parse(a.updatedAt);
  const bTime = Date.parse(b.updatedAt);
  if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) return bTime - aTime;
  return b.updatedAt.localeCompare(a.updatedAt);
}

function mutateSession(
  importsRoot: string,
  id: string,
  apply: (record: SessionRecord) => void,
): SessionRecord {
  const { filePath, record } = findSessionRecord(importsRoot, id);
  apply(record);
  record.updatedAt = advanceIso(record.updatedAt);
  writeJsonAtomic(filePath, record, { createDir: false });
  return record;
}

function ensureShot(record: SessionRecord, cardId: string): ShotDecision {
  const existing = record.shots[cardId];
  if (existing) return existing;

  const created: ShotDecision = {
    classification: null,
    masterPickFsPath: null,
    excludedFsPaths: [],
    describe: {},
    updatedAt: nowIso(),
  };
  record.shots[cardId] = created;
  return created;
}

export function createSession(input: CreateSessionInput): SessionRecord {
  if (input.dateIso !== undefined && !/^\d{4}-\d{2}-\d{2}/.test(input.dateIso)) {
    throw new TypeError(
      `createSession: dateIso must be an ISO date (YYYY-MM-DD…), got "${input.dateIso}".`,
    );
  }

  if (!input.vault) {
    throw new ImportRefusalError('PROJECT_NOT_FOUND', 'No project folder was given.');
  }
  const vault = path.resolve(input.vault);
  if (!fs.existsSync(vault)) {
    throw new ImportRefusalError(
      'PROJECT_NOT_FOUND',
      `No project folder exists at ${vault}.`,
    );
  }

  const createdAt = nowIso();
  const dateIso = input.dateIso ?? createdAt;
  const importsRoot = path.join(vault, IMPORT_SESSIONS_DIR);

  // The branch fixes the capture type once; the context and its folder name are both built from it.
  const context: ImportContext = normalizeImportContext({
    ...input.context,
    captureType: input.branch === 'event' ? 'exhibition' : 'studio',
  });

  // The studio name is a label the artist typed; sanitise it into a folder base and let the same
  // allocator that guards event folders settle uniqueness. Empty/whitespace keeps the old prefill.
  const studioBase =
    input.branch === 'studio' && input.studioName?.trim()
      ? sanitizeSlugAscii(toNfc(input.studioName.trim()))
      : '';

  const folderName =
    input.branch === 'event'
      ? eventFolderName(context, dateIso, importsRoot)
      : studioBase
        ? allocateImportFolderName(importsRoot, studioBase)
        : nextStudioName(dateIso, new Set(listSessionDirNames(importsRoot)));

  const folderPath = path.join(importsRoot, folderName);
  ensureDirInVault(vault, folderPath);

  const contextFile: ImportContextFile = {
    ...context,
    schema: 1,
    created: createdAt,
    updated: createdAt,
    sourceLabel: '',
    fileCount: 0,
    totalBytes: 0,
  };
  writeJsonAtomic(path.join(folderPath, IMPORT_CONTEXT_FILE), contextFile, { createDir: false });

  const record: SessionRecord = {
    schemaVersion: 2,
    id: `ses_${crypto.randomUUID()}`,
    branch: input.branch,
    folderName: toNfc(folderName),
    stage: 'type',
    createdAt,
    updatedAt: createdAt,
    rawsDecision: null,
    sourcePath: null,
    sourceKind: null,
    shots: {},
    splits: [],
    joins: [],
  };
  writeJsonAtomic(path.join(folderPath, SESSION_RECORD_FILE), record, { createDir: false });

  return record;
}

export function getSession(importsRoot: string, id: string): SessionRecord {
  return findSessionRecord(importsRoot, id).record;
}

export interface SessionWithContext {
  record: SessionRecord;
  /** The typed context, so a resumed wizard can render screen 2/5 without guessing. */
  context: ImportContextFile | null;
  sessionDir: string;
}

/**
 * `getSession` plus the two facts a renderer needs to render a resumed screen: the typed context
 * (`import.json`) and the folder the record actually lives in. Read-only.
 */
export function getSessionWithContext(importsRoot: string, id: string): SessionWithContext {
  const { filePath, record } = findSessionRecord(importsRoot, id);
  const sessionDir = path.dirname(filePath);
  let context: ImportContextFile | null;
  try {
    context = normalizeImportContext(
      readJson<ImportContextFile>(path.join(sessionDir, IMPORT_CONTEXT_FILE)),
    );
  } catch {
    // A corrupt context is reported by the import screen itself; the session record still reads.
    context = null;
  }
  return { record, context, sessionDir };
}

/**
 * `raw/` or `edited/` inside a session. Refused when it is a link: writing or deleting through it would act on
 * files outside the session.
 */
export function sessionSubfolder(sessionDir: string, name: string): string {
  const folder = path.join(sessionDir, name);
  if (fs.lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new ImportRefusalError(
      'SESSION_RECORD_CORRUPT',
      `${folder} is a link to another place, not a folder of this import; nothing was changed.`,
      ['Replace the link with a plain folder, then try again.'],
    );
  }
  return folder;
}

/**
 * The name the studio screen offers before the session exists. Reads the import root's directory
 * names (not only readable records), so a leftover folder can never be reused by mistake.
 */
export function nextStudioNameForVault(vault: string, dateIso?: string): string {
  const importsRoot = path.join(path.resolve(vault), IMPORT_SESSIONS_DIR);
  return nextStudioName(dateIso ?? nowIso(), new Set(listSessionDirNames(importsRoot)));
}

export function listSessions(importsRoot: string): SessionRecord[] {
  const { records } = scanSessionRecords(importsRoot);
  return records
    .map((entry) => entry.value)
    .filter(isV2Record)
    .sort(byUpdatedAtDesc);
}

export function listResumable(importsRoot: string): SessionRecord[] {
  const resumableStages = new Set<ImportStage>([...NON_TERMINAL_STAGES, 'awaiting-edits']);
  return listSessions(importsRoot).filter((record) => resumableStages.has(record.stage));
}

export function setStage(importsRoot: string, id: string, to: ImportStage): SessionRecord {
  if (COMMIT_ONLY_TARGET_STAGES.has(to)) {
    throw new ImportRefusalError(
      'STAGE_ILLEGAL',
      `Cannot move an import session directly to "${to}" via setStage; only commitImport may enter "${to}".`,
      ['Run commitImport after reviewing the plan instead of setting the stage manually.'],
    );
  }
  return mutateSession(importsRoot, id, (record) => {
    if (record.stage === 'commit' && to !== 'abandoned') {
      throw new ImportRefusalError(
        'STAGE_ILLEGAL',
        `Cannot move an import session out of "commit" to "${to}" via setStage; only commitImport may finalize or return a commit.`,
        ['Resume commitImport or abandon the session instead.'],
      );
    }
    assertTransition(record.stage, to, record);
    record.stage = to;
  });
}

/** Commit-service-only transition into or out of `commit`. Never exposed via IPC or `setStage`. */
export function transitionCommitStage(
  importsRoot: string,
  id: string,
  to: 'commit' | 'committed' | 'describe',
): SessionRecord {
  return mutateSession(importsRoot, id, (record) => {
    assertTransition(record.stage, to, record);
    record.stage = to;
  });
}

/**
 * How the delivery's camera originals are handled (spec §4). A record mutation like `setStage`:
 * the decision is information the artist typed, so it is read-modify-written atomically and
 * `updatedAt` advances. The stage machine, not this function, decides which exits the value opens.
 */
export function setRawsDecision(
  importsRoot: string,
  id: string,
  decision: RawsDecision,
): SessionRecord {
  if (decision !== 'edit-first' && decision !== 'pre-edited') {
    throw new TypeError(
      `setRawsDecision: unknown raws decision "${String(decision)}"; expected "edit-first" or "pre-edited".`,
    );
  }
  return mutateSession(importsRoot, id, (record) => {
    if (!PRE_COPY_MUTATION_STAGES.has(record.stage)) {
      throw new ImportRefusalError(
        'STAGE_ILLEGAL',
        `Cannot change the raws decision when the import session is at "${record.stage}".`,
        ['Raws decisions can only be set before copying starts.'],
      );
    }
    record.rawsDecision = decision;
  });
}

/**
 * The chosen delivery. A label on the session, not a copy: this mutation writes the record only.
 * The path is absolute and NFC-normalised so the same delivery never gets two spellings.
 */
export function setSource(
  importsRoot: string,
  id: string,
  sourcePath: string,
  kind: 'folder' | 'zip',
): SessionRecord {
  return mutateSession(importsRoot, id, (record) => {
    const resolvedPath = path.resolve(sourcePath);
    if (!PRE_COPY_MUTATION_STAGES.has(record.stage)) {
      throw new ImportRefusalError(
        'STAGE_ILLEGAL',
        `Cannot change the import source when the import session is at "${record.stage}".`,
        ['The source can only be changed before copying starts.'],
      );
    }
    if (
      record.sourcePath !== null &&
      normalizePathNfc(path.resolve(record.sourcePath)) !== normalizePathNfc(resolvedPath)
    ) {
      record.rawsDecision = null;
      record.shots = {};
      record.splits = [];
      record.joins = [];
      delete record.completedCopy;
      if (record.stage === 'raws' || record.stage === 'summary') {
        record.stage = 'source';
      }
    }
    record.sourcePath = resolvedPath;
    record.sourceKind = kind;
  });
}

/** Records one shot's decision; `null` takes it back, so the shot is undecided again. */
export function decideShot(
  importsRoot: string,
  id: string,
  cardId: string,
  cls: 'artwork' | 'view' | 'other' | 'reject' | null,
): SessionRecord {
  return mutateSession(importsRoot, id, (record) => {
    if (SHOT_MUTATION_FORBIDDEN_STAGES.has(record.stage)) {
      throw new ImportRefusalError(
        'STAGE_ILLEGAL',
        `Cannot modify shot decisions via decideShot when the import session is at "${record.stage}".`,
        ['Wait for copy to finish or work in an active classify/describe/review session.'],
      );
    }
    const shot = ensureShot(record, cardId);
    shot.classification = cls;
    shot.updatedAt = advanceIso(shot.updatedAt);
  });
}

/** Follows join chains to the card whose files are actually archived. */
function finalJoinedCard(record: SessionRecord, cardId: string): string {
  let current = cardId;
  const seen = new Set<string>([current]);
  for (;;) {
    const next = record.joins.find((join) => join.fromCardId === current)?.intoCardId;
    if (!next || seen.has(next)) return current;
    seen.add(next);
    current = next;
  }
}

export function splitShot(
  importsRoot: string,
  id: string,
  override: ImportSplitOverride,
): SessionRecord {
  return mutateSession(importsRoot, id, (record) => {
    if (SHOT_MUTATION_FORBIDDEN_STAGES.has(record.stage)) {
      throw new ImportRefusalError(
        'STAGE_ILLEGAL',
        `Cannot modify shot decisions via splitShot when the import session is at "${record.stage}".`,
        ['Wait for copy to finish or work in an active classify/describe/review session.'],
      );
    }
    record.splits.push(override);
  });
}

export function joinShots(
  importsRoot: string,
  id: string,
  override: ImportJoinOverride,
): SessionRecord {
  return mutateSession(importsRoot, id, (record) => {
    if (SHOT_MUTATION_FORBIDDEN_STAGES.has(record.stage)) {
      throw new ImportRefusalError(
        'STAGE_ILLEGAL',
        `Cannot modify shot decisions via joinShots when the import session is at "${record.stage}".`,
        ['Wait for copy to finish or work in an active classify/describe/review session.'],
      );
    }
    // An archived shot is never planned again, so a file joined into it would silently be left out.
    // Follow any earlier join chain: the card that ends up archived may not be the direct target.
    if (record.shots[finalJoinedCard(record, override.intoCardId)]?.committedAt) {
      throw new ImportRefusalError(
        'SHOT_ARCHIVED',
        'That shot is already in your archive, so TEKA cannot add files to it. Nothing was changed.',
        ['Keep these files as their own shot.'],
      );
    }
    // Moving files out of an archived shot would offer them for archiving a second time.
    if (record.shots[finalJoinedCard(record, override.fromCardId)]?.committedAt) {
      throw new ImportRefusalError(
        'SHOT_ARCHIVED',
        'That shot is already in your archive, so TEKA cannot move files out of it. Nothing was changed.',
        ['Start a new import for new versions of an archived shot.'],
      );
    }
    record.joins.push(override);
  });
}

/** Takes a join back. Cards are derived from the record, so roles and checks return with it. */
export function unjoinShots(
  importsRoot: string,
  id: string,
  override: ImportJoinOverride,
): SessionRecord {
  return mutateSession(importsRoot, id, (record) => {
    if (SHOT_MUTATION_FORBIDDEN_STAGES.has(record.stage)) {
      throw new ImportRefusalError(
        'STAGE_ILLEGAL',
        `Cannot modify shot decisions via unjoinShots when the import session is at "${record.stage}".`,
        ['Wait for copy to finish or work in an active classify/describe/review session.'],
      );
    }
    const remaining = record.joins.filter(
      (join) =>
        join.fromCardId !== override.fromCardId || join.intoCardId !== override.intoCardId,
    );
    if (remaining.length === record.joins.length) {
      throw new ImportRefusalError(
        'JOIN_NOT_FOUND',
        'These two shots are not joined. Nothing was changed.',
      );
    }
    // Separating them now would offer an already archived file for archiving a second time.
    // A chain joined through the target can end at an archived card even if the target itself is not archived.
    if (
      record.shots[finalJoinedCard(record, override.intoCardId)]?.committedAt ||
      record.shots[finalJoinedCard(record, override.fromCardId)]?.committedAt
    ) {
      throw new ImportRefusalError(
        'SHOT_ARCHIVED',
        'That shot is already in your archive, so TEKA cannot separate it. Nothing was changed.',
      );
    }
    record.joins = remaining;
  });
}

export function pickMaster(
  importsRoot: string,
  id: string,
  cardId: string,
  fsPath: string,
): SessionRecord {
  return mutateSession(importsRoot, id, (record) => {
    if (SHOT_MUTATION_FORBIDDEN_STAGES.has(record.stage)) {
      throw new ImportRefusalError(
        'STAGE_ILLEGAL',
        `Cannot modify shot decisions via pickMaster when the import session is at "${record.stage}".`,
        ['Wait for copy to finish or work in an active classify/describe/review session.'],
      );
    }
    const shot = ensureShot(record, cardId);
    shot.masterPickFsPath = fsPath;
    shot.updatedAt = advanceIso(shot.updatedAt);
  });
}

export function describeShot(
  importsRoot: string,
  id: string,
  cardId: string,
  patch: Record<string, string | string[]>,
): SessionRecord {
  return mutateSession(importsRoot, id, (record) => {
    if (SHOT_MUTATION_FORBIDDEN_STAGES.has(record.stage)) {
      throw new ImportRefusalError(
        'STAGE_ILLEGAL',
        `Cannot modify shot decisions via describeShot when the import session is at "${record.stage}".`,
        ['Wait for copy to finish or work in an active classify/describe/review session.'],
      );
    }
    const shot = ensureShot(record, cardId);
    Object.assign(shot.describe, patch);
    shot.updatedAt = advanceIso(shot.updatedAt);
  });
}

/**
 * Stamps `committedAt` on every shot whose archive writes succeeded in a commit pass.
 * Preserves an earlier `committedAt` if already set.
 */
export function markShotsCommitted(
  importsRoot: string,
  id: string,
  cardIds: readonly string[],
  committedAt?: string,
): SessionRecord {
  if (cardIds.length === 0) return getSession(importsRoot, id);
  const stamp = committedAt ?? nowIso();
  return mutateSession(importsRoot, id, (record) => {
    if (record.stage !== 'commit') {
      throw new ImportRefusalError(
        'STAGE_ILLEGAL',
        `Cannot mark shots committed when the import session is at "${record.stage}"; expected "commit".`,
      );
    }
    for (const cardId of cardIds) {
      const shot = ensureShot(record, cardId);
      if (!shot.committedAt) {
        shot.committedAt = stamp;
        shot.updatedAt = advanceIso(shot.updatedAt);
      }
      delete record.plannedTargets?.[cardId];
    }
  });
}

/**
 * Records where a commit is about to put its shots. Shots it does not plan keep their entry: they
 * may be in the archive already, still waiting for their mark.
 */
export function recordPlannedTargets(
  importsRoot: string,
  id: string,
  targets: Readonly<Record<string, Record<string, string>>>,
): SessionRecord {
  if (Object.keys(targets).length === 0) return getSession(importsRoot, id);
  return mutateSession(importsRoot, id, (record) => {
    if (record.stage !== 'commit') {
      throw new ImportRefusalError(
        'STAGE_ILLEGAL',
        `Cannot record planned targets when the import session is at "${record.stage}"; expected "commit".`,
      );
    }
    record.plannedTargets = { ...record.plannedTargets, ...targets };
  });
}

/** Records SHA-256 digests of regular files TEKA itself placed or converted under `edited/`. */
export function recordPlacedEditedFiles(
  importsRoot: string,
  id: string,
  entries: ReadonlyArray<{ relativePath: string; sha256: string }>,
): SessionRecord {
  if (entries.length === 0) return getSession(importsRoot, id);
  return mutateSession(importsRoot, id, (record) => {
    if (PLACED_RECORD_FORBIDDEN_STAGES.has(record.stage)) {
      throw new ImportRefusalError(
        'STAGE_ILLEGAL',
        `Cannot record placed files when the import session is at "${record.stage}".`,
      );
    }
    const next = { ...(record.placedEditedHashes ?? {}) };
    for (const entry of entries) {
      next[toNfc(entry.relativePath)] = entry.sha256;
    }
    record.placedEditedHashes = next;
  });
}

/** Marks the copy of one delivery listing as finished, or (with null) as unfinished again. */
export function recordCompletedCopy(
  importsRoot: string,
  id: string,
  listingFingerprint: string | null,
): SessionRecord {
  const current = getSession(importsRoot, id);
  if ((current.completedCopy ?? null) === listingFingerprint) return current;
  return mutateSession(importsRoot, id, (record) => {
    if (PLACED_RECORD_FORBIDDEN_STAGES.has(record.stage)) {
      throw new ImportRefusalError(
        'STAGE_ILLEGAL',
        `Cannot record a completed copy when the import session is at "${record.stage}".`,
      );
    }
    if (listingFingerprint === null) delete record.completedCopy;
    else record.completedCopy = listingFingerprint;
  });
}

/** Records SHA-256 digests of `edited/` source files whose content was confirmed archived. */
export function recordArchivedEditedFiles(
  importsRoot: string,
  id: string,
  entries: ReadonlyArray<{ relativePath: string; sha256: string }>,
): SessionRecord {
  if (entries.length === 0) return getSession(importsRoot, id);
  return mutateSession(importsRoot, id, (record) => {
    if (record.stage !== 'commit') {
      throw new ImportRefusalError(
        'STAGE_ILLEGAL',
        `Cannot record archived files when the import session is at "${record.stage}"; expected "commit".`,
      );
    }
    const next = { ...(record.archivedEditedHashes ?? {}) };
    for (const entry of entries) {
      next[toNfc(entry.relativePath)] = entry.sha256;
    }
    record.archivedEditedHashes = next;
  });
}

export function abandonSession(importsRoot: string, id: string): SessionRecord {
  return setStage(importsRoot, id, 'abandoned');
}
