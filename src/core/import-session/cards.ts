import path from 'node:path';
import type { IngestCard } from '../../shared/types';
import { IMPORT_CONTEXT_FILE, IMPORT_EDITED_DIR, type ImportContextFile } from '../../shared/import-context';
import { resolveSessionCachePaths } from '../db/paths';
import { cardsFromGroups, deriveIncomingGroups } from '../ingest/ingest-engine';
import {
  assignCardRoles,
  cleanBaseName,
  reverifyAgainst,
  selectPrimaryFrame,
  type CardGroup,
  type StackContext,
  type StackFile,
} from '../ingest/stacking';
import { normalizePathNfc } from '../naming/unicode';
import { createDefaultPlatformAdapter } from '../platform';
import { readVaultSecondLanguage } from '../profile/vault-profile';
import { readJson } from './atomic-json';
import { getSessionWithContext } from './service';
import type { SessionRecord } from './types';

/**
 * The session's cards (spec §10.1 `deriveCards`). Cards stay derived, never stored: read the record,
 * read the context the artist typed into `import.json`, run the same pipeline the plan runs, then
 * layer the session's own overrides (splits, joins, master picks) on top. Pure and deterministic —
 * the same record and the same `edited/` folder always produce the same card ids.
 *
 * This lives beside `service.ts` rather than inside it so the record layer stays free of sharp,
 * ExifTool and the PDQ verifier; only the callers that actually need cards pay that cost.
 */

function stackContextFromImport(context: ImportContextFile | null): StackContext {
  if (!context) return {};
  return {
    ...(context.venue ? { venue: context.venue } : {}),
    ...(context.hostGalleries && context.hostGalleries.length > 0
      ? { hostGalleries: context.hostGalleries }
      : {}),
    ...(context.artistName ? { artistName: context.artistName } : {}),
    ...(context.eventName ? { eventTitle: context.eventName } : {}),
  };
}

function movedFileSet(fsPaths: ReadonlyArray<string>): Set<string> {
  return new Set(fsPaths.map((fsPath) => normalizePathNfc(fsPath)));
}

/**
 * Re-runs the role ladder on one side of a split, so each card that holds a raster has a master.
 * `uncertain` and `divergent` compare a file against the frame it was stacked with; when no other
 * candidate is left on the card that frame is on the other side, and the verdict no longer applies.
 */
function reassignAfterSplit(group: CardGroup): void {
  const rasters = group.files.filter((file) => file.family === 'raster');
  if (!rasters.some((file) => file.verdict === 'verified' || file.verdict === 'unverified')) {
    for (const file of rasters) file.verdict = 'unverified';
  }
  assignCardRoles(group);
}

/** The frame a joined file is compared with. A split can leave unmatched files beside a matched one. */
function joinReference(group: CardGroup): StackFile | null {
  const verified = group.files.filter((file) => file.verdict === 'verified');
  return selectPrimaryFrame(verified) ?? selectPrimaryFrame(group.files);
}

/**
 * Applies the session's recorded overrides after derivation, in the order the record stores them:
 * every split first (creation order), then every join. An override naming a card or a file that is
 * not in this derivation belongs to another delivery and is ignored, never an error.
 */
function applySessionOverrides(groups: CardGroup[], record: SessionRecord): void {
  for (const split of record.splits) {
    const index = groups.findIndex((group) => group.cardId === split.baseCardId);
    if (index < 0) continue;
    if (groups.some((group) => group.cardId === split.cardId)) continue;

    const base = groups[index];
    const move = movedFileSet(split.fsPaths);
    const moving = base.files.filter((file) => move.has(normalizePathNfc(file.fsPath)));
    if (moving.length === 0) continue;

    base.files = base.files.filter((file) => !move.has(normalizePathNfc(file.fsPath)));
    const first = moving[0];
    const splitGroup: CardGroup = {
      cardId: split.cardId,
      // The new card is a different shot: it gets its own name and no sequence slot, and lands
      // immediately after the card it came from so the next keystroke reaches it.
      baseName: cleanBaseName(first.stem, first.variantLabel, first.analysisTokens) || first.stem,
      seq: null,
      seriesTemplate: base.seriesTemplate,
      files: moving,
    };

    reassignAfterSplit(splitGroup);
    if (base.files.length === 0) {
      groups.splice(index, 1, splitGroup);
    } else {
      reassignAfterSplit(base);
      groups.splice(index + 1, 0, splitGroup);
    }
  }

  // Each target's own reference frame, fixed before anything joins it, so a file that arrived by
  // an earlier join can never become what later ones are judged against.
  const references = new Map<CardGroup, StackFile>();
  for (const join of record.joins) {
    const fromIndex = groups.findIndex((group) => group.cardId === join.fromCardId);
    const intoIndex = groups.findIndex((group) => group.cardId === join.intoCardId);
    if (fromIndex < 0 || intoIndex < 0 || fromIndex === intoIndex) continue;
    const from = groups[fromIndex];
    const into = groups[intoIndex];
    const reference = references.get(into) ?? joinReference(into);
    // A card with no picture of its own has nothing to compare with; the files keep their verdicts.
    if (reference) {
      references.set(into, reference);
      reverifyAgainst(reference, from.files);
    }
    into.files = [...into.files, ...from.files];
    // A join merges two independently-resolved cards; without re-running the ladder the merged
    // card would carry two masters. The incoming files are candidates like any others.
    assignCardRoles(into);
    groups.splice(fromIndex, 1);
  }

  // A chosen master is a role change on the card, never a rename: the old master is kept in the
  // session, the chosen file becomes the archived `_master`.
  for (const [cardId, shot] of Object.entries(record.shots)) {
    if (!shot.masterPickFsPath) continue;
    const group = groups.find((candidate) => candidate.cardId === cardId);
    if (!group) continue;
    const wanted = normalizePathNfc(shot.masterPickFsPath);
    const chosen = group.files.find((file) => normalizePathNfc(file.fsPath) === wanted);
    if (!chosen || chosen.family !== 'raster') continue;
    if (chosen.role === 'master' || chosen.role === 'web' || chosen.role === null) continue;
    const previous = group.files.find((file) => file.role === 'master');
    if (previous) previous.role = 'other';
    chosen.role = 'master';
  }
}

/**
 * Every card of one import session, with the session's decisions already layered on. The context is
 * read from the session folder (not an empty one), so classify records against the same card ids the
 * plan will use.
 */
export async function deriveSessionCards(
  importsRoot: string,
  id: string,
): Promise<IngestCard[]> {
  const { record, sessionDir } = getSessionWithContext(importsRoot, id);

  let context: ImportContextFile | null = null;
  try {
    context = readJson<ImportContextFile>(path.join(sessionDir, IMPORT_CONTEXT_FILE));
  } catch {
    // A missing or unreadable context degrades to an empty one; the folder still derives.
  }

  const platform = createDefaultPlatformAdapter();
  // The resumed pass reuses the previous resume's measurements: the PDQ cache lives in the OS
  // cache tree, never in the vault, `imports/` or Google Drive.
  const { sessionCacheDir } = resolveSessionCachePaths(platform.getCacheBaseDir(), id);
  const { groups } = await deriveIncomingGroups(
    path.join(sessionDir, IMPORT_EDITED_DIR),
    platform,
    stackContextFromImport(context),
    {
      cacheDir: sessionCacheDir,
      refuseCloudOnly: true,
      secondLanguage: readVaultSecondLanguage(path.dirname(path.resolve(importsRoot))),
    },
  );
  applySessionOverrides(groups, record);
  return cardsFromGroups(groups);
}
