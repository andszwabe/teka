import type { RawTagRecord } from '../metadata/exiftool-adapter';
import {
  classifyTag,
  getStructFieldIdentityRule,
  isRestorableTag,
  LANG_ALT_TAG_FAMILIES,
  parseLangAltTagKey,
  RESTORABLE_TAG_NAMES,
} from '../metadata/mutation-tags';
import { ABSENT_RAW_TAG, rawTagValuesEqual } from '../metadata/write-verify';
import { canonicalSnapshotDigest, type MetadataSnapshotV2 } from './journal-records';

// Re-exported for the planner's existing public surface; the definition lives in mutation-tags
// so classification, snapshot extraction and this planner cannot drift apart.
export { LANG_ALT_TAG_FAMILIES };

/**
 * P4 §2.4 / A3 — the pure restore planner.
 *
 * Turns one exact `MetadataSnapshotV2` into a NEW ExifTool write plan. It never touches the
 * filesystem, a service, the renderer or Electron; it is deterministic apart from the injected
 * `mintInstanceId`. H4 stages and verifies the result through the existing WAL path.
 *
 * Serializer rules (empirically pinned against ExifTool 13.64 in
 * `tests/metadata/restore-plan.test.ts`):
 *  - every class-1 tag present in the target is written as its RAW value through the JSON import
 *    payload (never a parsed-model reconstruction, never a `+=`/`-=` delta);
 *  - a class-1 tag absent from the target but present on the file is deleted with `-Tag=`
 *    (CLI empty assignment is a delete; JSON `""` is an empty VALUE, so absence and empty stay
 *    distinct);
 *  - `-api NoDups=0` overrides the write path's `-api NoDups`, so an exact keyword list keeps
 *    duplicate items and order;
 *  - `-m` is added when an `IPTC:Keywords` item exceeds the 64-byte IIM limit, because without it
 *    ExifTool silently truncates the value;
 *  - lang-alt families are written per language (`Title` is x-default, `Title-de` is German). A
 *    bare family write deletes the other languages, so a non-default language member present on
 *    the file but absent from the target refuses rather than being dropped. The default language
 *    is written exactly once, always through the bare family key — a snapshot carrying both
 *    `Title` and its `Title-x-default` alias must not produce two default writes;
 *  - a whole-struct write replaces the entire struct. An unchanged struct gets no write at all; a
 *    changed struct with a member ExifTool cannot re-write (unknown/foreign members, including a
 *    language member inside a struct such as `AOTitle-de`) refuses rather than dropping it.
 *
 * Class 2 is always minted fresh, class 3 is never emitted (only asserted), class 4 is untouched.
 */

export type RestoreRefusalKind = 'HISTORY_UNSUPPORTED' | 'HISTORY_CONFLICT';

export interface RestoreRefusal {
  readonly kind: RestoreRefusalKind;
  /** Readable message naming the tag (and, where relevant, the language/struct member). */
  readonly message: string;
}

export interface RestoreWritePlan {
  readonly args: string[];
  readonly jsonPayload: Record<string, unknown>;
  /**
   * Every expected readback: all class-1 tags (present → raw value, absent → `ABSENT_RAW_TAG`),
   * the fresh `XMP-xmpMM:InstanceID`, the class-3 survival assertions, and — per A3 — every
   * foreign/unknown-namespace XMP property the pre-restore readback exposed, which the plan never
   * writes and therefore must survive untouched. Feeds H2's
   * `verifyStagedMetadataFile({ expectedRawTags })`.
   */
  readonly expectedRawTags: Record<string, unknown>;
  /**
   * True when the target already matches every restorable tag, so the plan restores no class-1
   * value: no captured-value writes, no captured-value deletes; only the fresh InstanceID
   * remains. One arg is exempt from that meaning: when the target omits
   * `IPTC:CodedCharacterSet`, the plan still pushes `-IPTC:CodedCharacterSet=` unconditionally.
   * That delete is not a restorable mutation and is not counted — it merely cancels the
   * `-IPTC:CodedCharacterSet=UTF8` the staging write path always prepends, so the target's
   * asserted absence round-trips. H4 still commits the version bump.
   */
  readonly writesNothing: boolean;
}

export type RestorePlanResult = RestoreWritePlan | RestoreRefusal;

export interface RestoreIdentity {
  documentId: string;
  originalDocumentId: string | null;
}

export interface RestorePlanInput {
  /** The exact state to restore: undo gets `target.before`, redo gets `target.after`. */
  target: MetadataSnapshotV2;
  /** Fresh raw read of the file being restored (the write source). */
  currentRaw: RawTagRecord;
  /** The v2 file record's identity fields — what the restored file must still carry. */
  recordIdentity: RestoreIdentity;
  /** Mints the fresh InstanceID for this restore write. */
  mintInstanceId: () => string;
}

export function isRestoreRefusal(result: RestorePlanResult): result is RestoreRefusal {
  return 'kind' in result;
}

/**
 * Class-1 tags whose XMP value is a language alternative. The family list, and the member-key
 * parser below, are owned by `mutation-tags` — this module re-exports them (above) and uses the
 * same matcher, so a member is captured, classified and restored by one rule.
 */
const LANG_ALT_FAMILY_SET: ReadonlySet<string> = new Set(LANG_ALT_TAG_FAMILIES);

/** Class-1 tags whose value is a repeatable struct that a write replaces wholesale. */
export const WHOLE_STRUCT_TAG_NAMES: readonly string[] = Object.freeze([
  'XMP-iptcExt:ArtworkOrObject',
  'XMP-iptcExt:LocationShown',
  'XMP-iptcExt:Contributor',
]);

const WHOLE_STRUCT_TAG_SET: ReadonlySet<string> = new Set(WHOLE_STRUCT_TAG_NAMES);

/**
 * The writable member names of each whole struct, exactly as ExifTool 13.64 exposes them in
 * `-struct` JSON. Any other key is foreign: ExifTool cannot re-write it, so a whole-struct write
 * would silently drop it. `AOTitle-de` and friends are intentionally absent — a struct lang-alt
 * member with a non-default language is not writable through a whole-struct import.
 */
export const STRUCT_MEMBER_NAMES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'XMP-iptcExt:ArtworkOrObject': Object.freeze([
    'AOCircaDateCreated',
    'AOContentDescription',
    'AOContributionDescription',
    'AOCopyrightNotice',
    'AOCreator',
    'AOCreatorId',
    'AOCurrentCopyrightOwnerId',
    'AOCurrentCopyrightOwnerName',
    'AOCurrentLicensorId',
    'AOCurrentLicensorName',
    'AODateCreated',
    'AOPhysicalDescription',
    'AOSource',
    'AOSourceInvNo',
    'AOSourceInvURL',
    'AOStylePeriod',
    'AOTitle',
  ]),
  'XMP-iptcExt:LocationShown': Object.freeze([
    'City',
    'CountryCode',
    'CountryName',
    'GPSAltitude',
    'GPSAltitudeRef',
    'GPSLatitude',
    'GPSLongitude',
    'Identifier',
    'LocationId',
    'LocationName',
    'ProvinceState',
    'Sublocation',
    'WorldRegion',
  ]),
  'XMP-iptcExt:Contributor': Object.freeze(['Identifier', 'Name', 'Role']),
});

/** IIM keyword byte limit; a longer value needs `-m` or ExifTool truncates it to 64 bytes. */
export const IPTC_KEYWORD_MAX_BYTES = 64;

/**
 * Struct members whose XMP type is lang-alt. A whole-struct JSON import accepts only the
 * x-default string for these; an object or array is malformed and would be dropped by ExifTool.
 */
const STRUCT_LANG_ALT_MEMBERS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'XMP-iptcExt:ArtworkOrObject': Object.freeze([
    'AOContentDescription',
    'AOContributionDescription',
    'AOPhysicalDescription',
    'AOTitle',
  ]),
  'XMP-iptcExt:LocationShown': Object.freeze(['LocationName']),
  'XMP-iptcExt:Contributor': Object.freeze(['Name']),
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * Rejects the values a JSON snapshot can never legitimately carry: `null` (A3: it imports as the
 * literal text "null"), `undefined` (canonical JSON refuses it), non-finite numbers and
 * non-JSON primitives. Returns a readable path or null.
 */
function describeForbiddenValue(value: unknown, path: string): string | null {
  if (value === null) return `JSON null is forbidden at "${path}"`;
  if (value === undefined) return `an undefined value is forbidden at "${path}"`;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const problem = describeForbiddenValue(value[index], `${path}[${index}]`);
      if (problem !== null) return problem;
    }
    return null;
  }
  if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      const problem = describeForbiddenValue(child, `${path}.${key}`);
      if (problem !== null) return problem;
    }
    return null;
  }
  if (typeof value === 'object') {
    return `an unsupported object value is forbidden at "${path}"`;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return `a non-finite number is forbidden at "${path}"`;
  }
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
    return `a ${typeof value} value is forbidden at "${path}"`;
  }
  return null;
}

/** Deep copy of a validated JSON value so the returned plan never aliases the caller's input. */
function cloneJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => cloneJsonValue(item));
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) copy[key] = cloneJsonValue(child);
    return copy;
  }
  return value;
}

function normalizeStructList(value: unknown): Array<Record<string, unknown>> | null {
  if (Array.isArray(value)) {
    const list: Array<Record<string, unknown>> = [];
    for (const entry of value) {
      if (!isPlainObject(entry)) return null;
      list.push(entry);
    }
    return list;
  }
  if (isPlainObject(value)) return [value];
  return null;
}

function findForeignStructMember(
  tag: string,
  list: readonly Record<string, unknown>[],
): string | null {
  const known = STRUCT_MEMBER_NAMES[tag];
  if (known === undefined) return null;
  const knownSet = new Set(known);
  for (const entry of list) {
    for (const key of Object.keys(entry)) {
      if (!knownSet.has(key)) return key;
    }
  }
  return null;
}

function refusal(kind: RestoreRefusalKind, message: string): RestoreRefusal {
  return { kind, message };
}

interface PlanContext {
  deleteArgs: string[];
  jsonPayload: Record<string, unknown>;
  expectedRawTags: Record<string, unknown>;
  restorableMutations: number;
}

interface LangMember {
  key: string;
  value: unknown;
}

/**
 * Both `XMP-dc:Title` and its `XMP-dc:Title-x-default` alias name the same x-default item. When
 * one source carries both with DIFFERENT values there is no single truth to restore, so the family
 * refuses instead of silently resolving last-key-wins.
 */
interface LangMemberConflict {
  readonly language: string;
  readonly firstKey: string;
  readonly secondKey: string;
}

interface LangMemberCollection {
  members: Map<string, LangMember>;
  conflict: LangMemberConflict | null;
}

function collectLangMembers(
  source: Record<string, unknown>,
  family: string,
): LangMemberCollection {
  const members = new Map<string, LangMember>();
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const parsed = parseLangAltTagKey(key);
    if (parsed === null || parsed.family !== family) continue;
    const previous = members.get(parsed.language);
    if (previous !== undefined && previous.value !== value) {
      return {
        members,
        conflict: { language: parsed.language, firstKey: previous.key, secondKey: key },
      };
    }
    // Equal duplicate representations fold into one member; the write key below is derived from
    // the language, so the fold never produces a second default write.
    members.set(parsed.language, { key, value });
  }
  return { members, conflict: null };
}

function langMemberConflictRefusal(family: string, conflict: LangMemberConflict): RestoreRefusal {
  return refusal(
    'HISTORY_UNSUPPORTED',
    `Cannot restore ${family}: the "${conflict.language}" item is carried twice with different values ("${conflict.firstKey}" and "${conflict.secondKey}"); refusing rather than picking one.`,
  );
}

function planLangAltFamily(
  family: string,
  targetTags: Record<string, unknown>,
  currentRaw: RawTagRecord,
  context: PlanContext,
): RestoreRefusal | null {
  const targetCollection = collectLangMembers(targetTags, family);
  if (targetCollection.conflict !== null) {
    return langMemberConflictRefusal(family, targetCollection.conflict);
  }
  const currentCollection = collectLangMembers(currentRaw, family);
  if (currentCollection.conflict !== null) {
    return langMemberConflictRefusal(family, currentCollection.conflict);
  }
  const targetMembers = targetCollection.members;
  const currentMembers = currentCollection.members;

  for (const [language, member] of currentMembers) {
    if (language === 'x-default') continue;
    if (targetMembers.has(language)) continue;
    return refusal(
      'HISTORY_CONFLICT',
      `Cannot restore ${family}: the file also carries language member "${member.key}" that the restore target does not account for; a language write would delete it.`,
    );
  }

  for (const [language, member] of targetMembers) {
    if (member.value === '') {
      // A3: an empty string into a lang-alt item is a removal, not a value — an empty item cannot
      // be re-written, so a target that asks for one is malformed, not restorable. Absence must be
      // expressed by omitting the member.
      return refusal(
        'HISTORY_UNSUPPORTED',
        `Cannot restore ${family}: language member "${member.key}" is an empty string, which a lang-alt write treats as removing the item; the snapshot must omit the member instead.`,
      );
    }
    if (typeof member.value !== 'string') {
      return refusal(
        'HISTORY_UNSUPPORTED',
        `Cannot restore ${family}: language member "${member.key}" is not a string value.`,
      );
    }
    const writeKey = language === 'x-default' ? family : `${family}-${language}`;
    context.jsonPayload[writeKey] = member.value;
    context.expectedRawTags[writeKey] = member.value;
    context.restorableMutations += 1;
  }

  const currentDefault = currentMembers.get('x-default');
  const targetDefault = targetMembers.get('x-default');
  if (currentDefault !== undefined && targetDefault === undefined) {
    // Delete only the x-default item; a bare `-Family=` would delete every language.
    context.deleteArgs.push(`-${family}-x-default=`);
    context.restorableMutations += 1;
  }
  context.expectedRawTags[family] =
    targetDefault === undefined ? ABSENT_RAW_TAG : cloneJsonValue(targetDefault.value);

  return null;
}

function checkStructIdentity(
  tag: string,
  targetList: readonly Record<string, unknown>[],
  currentList: readonly Record<string, unknown>[],
): RestoreRefusal | null {
  const fields = getStructFieldIdentityRule(tag);
  if (fields === null) return null;

  for (const field of fields) {
    const currentIds = new Set<string>();
    for (const entry of currentList) {
      const id = entry[field];
      if (typeof id === 'string' && id.length > 0) currentIds.add(id);
    }
    const targetIds = new Set<string>();
    for (const entry of targetList) {
      const id = entry[field];
      if (typeof id === 'string' && id.length > 0) targetIds.add(id);
    }

    const overlap = Math.min(targetList.length, currentList.length);
    for (let index = 0; index < overlap; index += 1) {
      const currentId = currentList[index][field];
      const targetId = targetList[index][field];
      if (currentId === undefined || targetId === undefined) continue;
      if (typeof currentId !== 'string' || typeof targetId !== 'string') {
        return refusal(
          'HISTORY_UNSUPPORTED',
          `Cannot restore ${tag}: identity field "${field}" must be a string in both the file and the restore target.`,
        );
      }
      if (currentId === targetId) continue;
      // A reorder keeps both ids somewhere in the other side; only a genuine identity swap at
      // this position is refused.
      if (currentIds.has(targetId) || targetIds.has(currentId)) continue;
      return refusal(
        'HISTORY_CONFLICT',
        `Cannot restore ${tag}: existing ${field} "${currentId}" cannot be replaced by "${targetId}".`,
      );
    }
  }
  return null;
}

function planWholeStruct(
  tag: string,
  targetTags: Record<string, unknown>,
  currentRaw: RawTagRecord,
  context: PlanContext,
): RestoreRefusal | null {
  const targetHas = hasOwn(targetTags, tag);
  const currentHas = hasOwn(currentRaw, tag) && currentRaw[tag] !== undefined;

  if (!targetHas) {
    context.expectedRawTags[tag] = ABSENT_RAW_TAG;
    if (!currentHas) return null;

    const currentList = normalizeStructList(currentRaw[tag]);
    if (currentList === null) {
      return refusal(
        'HISTORY_CONFLICT',
        `Cannot restore ${tag}: the file's current value is not a struct list, so a whole-struct delete would replace it blindly.`,
      );
    }
    const foreign = findForeignStructMember(tag, currentList);
    if (foreign !== null) {
      return refusal(
        'HISTORY_CONFLICT',
        `Cannot restore ${tag}: the file carries struct member "${foreign}" that ExifTool cannot re-write; deleting the struct would drop it.`,
      );
    }
    context.deleteArgs.push(`-${tag}=`);
    context.restorableMutations += 1;
    return null;
  }

  const targetList = normalizeStructList(targetTags[tag]);
  if (targetList === null) {
    return refusal(
      'HISTORY_UNSUPPORTED',
      `Cannot restore ${tag}: the restore target is not an array of structs.`,
    );
  }

  const langAltMembers = STRUCT_LANG_ALT_MEMBERS[tag];
  if (langAltMembers !== undefined) {
    for (const entry of targetList) {
      for (const field of langAltMembers) {
        if (!hasOwn(entry, field)) continue;
        if (typeof entry[field] !== 'string') {
          return refusal(
            'HISTORY_UNSUPPORTED',
            `Cannot restore ${tag}: lang-alt struct member "${field}" must be a string value.`,
          );
        }
      }
    }
  }

  const currentList = currentHas ? normalizeStructList(currentRaw[tag]) : null;
  if (currentHas && currentList === null) {
    return refusal(
      'HISTORY_CONFLICT',
      `Cannot restore ${tag}: the file's current value is not a struct list, so a whole-struct write would replace it blindly.`,
    );
  }

  if (currentList !== null && rawTagValuesEqual(targetList, currentList)) {
    // A whole-struct write replaces every member. If the target already equals the file, writing
    // it would only risk dropping members ExifTool does not understand — so write nothing.
    context.expectedRawTags[tag] = cloneJsonValue(targetList);
    return null;
  }

  if (currentList !== null) {
    const currentForeign = findForeignStructMember(tag, currentList);
    if (currentForeign !== null) {
      return refusal(
        'HISTORY_CONFLICT',
        `Cannot restore ${tag}: the file carries struct member "${currentForeign}" that ExifTool cannot re-write; a whole-struct write would drop it.`,
      );
    }
  }
  const targetForeign = findForeignStructMember(tag, targetList);
  if (targetForeign !== null) {
    return refusal(
      'HISTORY_UNSUPPORTED',
      `Cannot restore ${tag}: the restore target contains struct member "${targetForeign}" that ExifTool cannot write.`,
    );
  }

  const identityProblem = checkStructIdentity(tag, targetList, currentList ?? []);
  if (identityProblem !== null) return identityProblem;

  context.jsonPayload[tag] = cloneJsonValue(targetList);
  context.expectedRawTags[tag] = cloneJsonValue(targetList);
  context.restorableMutations += 1;
  return null;
}

function hasOversizedIptcKeyword(value: unknown): boolean {
  const list = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return list.some((item) => Buffer.byteLength(String(item), 'utf8') > IPTC_KEYWORD_MAX_BYTES);
}

/**
 * Builds the restore plan. Returns a typed refusal for a malformed snapshot
 * (`HISTORY_UNSUPPORTED`) or a file state that cannot be restored without dropping data
 * (`HISTORY_CONFLICT`). Throws only for a broken `mintInstanceId` contract.
 */
export function buildRestorePlan(input: RestorePlanInput): RestorePlanResult {
  const { target, currentRaw, recordIdentity, mintInstanceId } = input;

  const forbidden = describeForbiddenValue(target.tags, 'tags');
  if (forbidden !== null) {
    return refusal('HISTORY_UNSUPPORTED', `The restore snapshot is malformed: ${forbidden}.`);
  }

  let digestMatches: boolean;
  try {
    digestMatches = canonicalSnapshotDigest(target) === target.digest;
  } catch {
    digestMatches = false;
  }
  if (!digestMatches) {
    return refusal(
      'HISTORY_UNSUPPORTED',
      'The restore snapshot digest does not match its tags; refusing to write from a corrupted snapshot.',
    );
  }

  if (typeof recordIdentity.documentId !== 'string' || recordIdentity.documentId.length === 0) {
    return refusal(
      'HISTORY_UNSUPPORTED',
      'The history record has no XMP-xmpMM:DocumentID; a restore needs the file identity.',
    );
  }

  for (const key of Object.keys(target.tags)) {
    // A lang-alt member (`XMP-dc:Title-de`) is class-1 in its own right, so `isRestorableTag`
    // covers both the bare family and every language member.
    if (isRestorableTag(key)) continue;
    const tagClass = classifyTag(key);
    if (tagClass === 'identity') {
      return refusal(
        'HISTORY_UNSUPPORTED',
        `The restore snapshot is malformed: "${key}" is stable identity/provenance and is never restored by history.`,
      );
    }
    if (tagClass === 'outside-undo') {
      return refusal(
        'HISTORY_UNSUPPORTED',
        `The restore snapshot is malformed: "${key}" is outside undo and is never restored by history.`,
      );
    }
    if (tagClass === 'fresh') {
      return refusal(
        'HISTORY_UNSUPPORTED',
        `The restore snapshot is malformed: "${key}" is minted fresh on every write and cannot be restored.`,
      );
    }
    return refusal(
      'HISTORY_UNSUPPORTED',
      `The restore snapshot is malformed: "${key}" has no mutation classification.`,
    );
  }

  const currentDocumentId = currentRaw['XMP-xmpMM:DocumentID'];
  if (currentDocumentId !== recordIdentity.documentId) {
    return refusal(
      'HISTORY_CONFLICT',
      `Cannot restore: XMP-xmpMM:DocumentID on the file is ${JSON.stringify(currentDocumentId ?? '<absent>')} but the history record expects ${JSON.stringify(recordIdentity.documentId)}.`,
    );
  }

  if (recordIdentity.originalDocumentId !== null) {
    const currentOriginal = currentRaw['XMP-xmpMM:OriginalDocumentID'];
    if (currentOriginal !== recordIdentity.originalDocumentId) {
      return refusal(
        'HISTORY_CONFLICT',
        `Cannot restore: XMP-xmpMM:OriginalDocumentID on the file is ${JSON.stringify(currentOriginal ?? '<absent>')} but the history record expects ${JSON.stringify(recordIdentity.originalDocumentId)}.`,
      );
    }
  }

  const context: PlanContext = {
    deleteArgs: [],
    jsonPayload: {},
    expectedRawTags: {},
    restorableMutations: 0,
  };

  for (const tag of RESTORABLE_TAG_NAMES) {
    if (LANG_ALT_FAMILY_SET.has(tag)) {
      const problem = planLangAltFamily(tag, target.tags, currentRaw, context);
      if (problem !== null) return problem;
      continue;
    }
    if (WHOLE_STRUCT_TAG_SET.has(tag)) {
      const problem = planWholeStruct(tag, target.tags, currentRaw, context);
      if (problem !== null) return problem;
      continue;
    }

    if (hasOwn(target.tags, tag)) {
      const value = target.tags[tag];
      context.jsonPayload[tag] = cloneJsonValue(value);
      context.expectedRawTags[tag] = cloneJsonValue(value);
      context.restorableMutations += 1;
      continue;
    }

    context.expectedRawTags[tag] = ABSENT_RAW_TAG;
    if (hasOwn(currentRaw, tag) && currentRaw[tag] !== undefined) {
      context.deleteArgs.push(`-${tag}=`);
      context.restorableMutations += 1;
    } else if (tag === 'IPTC:CodedCharacterSet') {
      // The staging write path always emits `-IPTC:CodedCharacterSet=UTF8` before the plan args,
      // so an absent target needs an explicit delete even when the file has no marker today.
      context.deleteArgs.push(`-${tag}=`);
    }
  }

  const instanceId = mintInstanceId();
  if (typeof instanceId !== 'string' || instanceId.length === 0) {
    throw new Error('buildRestorePlan: mintInstanceId() must return a non-empty string');
  }
  if (instanceId === currentRaw['XMP-xmpMM:InstanceID']) {
    throw new Error(
      'buildRestorePlan: mintInstanceId() returned the current XMP-xmpMM:InstanceID; every restore must mint a new version id',
    );
  }
  context.jsonPayload['XMP-xmpMM:InstanceID'] = instanceId;
  context.expectedRawTags['XMP-xmpMM:InstanceID'] = instanceId;

  // Class 3 — never emitted, but every value that is on the file must survive the write.
  context.expectedRawTags['XMP-xmpMM:DocumentID'] = recordIdentity.documentId;
  if (recordIdentity.originalDocumentId !== null) {
    context.expectedRawTags['XMP-xmpMM:OriginalDocumentID'] = recordIdentity.originalDocumentId;
  }
  for (const [tag, value] of Object.entries(currentRaw)) {
    if (value === undefined) continue;
    const tagClass = classifyTag(tag);
    if (tagClass === null && tag.startsWith('XMP-')) {
      // A3: a foreign/unknown-namespace property exposed by the pre-restore readback must still be
      // there after the restore unless its struct was intentionally rewritten — and a whole-struct
      // tag is classified, so a rewritten struct never reaches this branch. Undo never emits a
      // write for an unknown namespace, so the survival assertion is the readback's only proof.
      context.expectedRawTags[tag] = cloneJsonValue(value);
      continue;
    }
    if (tagClass !== 'identity') continue;
    if (tag === 'XMP-xmpMM:DocumentID') continue;
    if (tag === 'XMP-xmpMM:OriginalDocumentID' && recordIdentity.originalDocumentId !== null) {
      continue;
    }
    context.expectedRawTags[tag] = cloneJsonValue(value);
  }

  const args: string[] = ['-api', 'NoDups=0'];
  if (hasOversizedIptcKeyword(target.tags['IPTC:Keywords'])) {
    args.push('-m');
  }
  args.push(...context.deleteArgs);

  return {
    args,
    jsonPayload: context.jsonPayload,
    expectedRawTags: context.expectedRawTags,
    writesNothing: context.restorableMutations === 0,
  };
}
