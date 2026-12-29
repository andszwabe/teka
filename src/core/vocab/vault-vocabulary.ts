import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveCreators } from '../../shared/creators';
import { personNames } from '../../shared/person-names';
import { normalizeTitleQuery } from '../../shared/title-matcher';
import type {
  DualLayerMetadata,
  FieldSuggestion,
  SuggestField,
  VocabularyField,
} from '../../shared/types';
import {
  ARTWORK_TYPE_SEEDS,
  CURATOR_SEEDS,
  EVENT_KIND_SEEDS,
  MEDIUM_SEEDS,
  PERSON_SEEDS,
  VIEW_KIND_SEEDS,
  formatArtworkTypeLabel,
  mediumPartLabel,
  normalizeArtworkTypeValue,
  resolveEntryMediumParts,
  resolveEntryTypes,
} from '../../shared/vocabularies';
import { ensureDirInVault, VaultLinkError } from '../vault/root-guard';
import { isVaultId } from '../vault/vault-id';

export const VOCABULARY_DIR_NAME = '.teka';
/** One synced file per vault holds vocabulary, defaults and recents. */
export const VAULT_STATE_FILE_NAME = 'vault.json';
/** Read-only legacy file, merged and removed once. */
export const LEGACY_VOCABULARY_FILE_NAME = 'vocabulary.json';
export const VAULT_STATE_SCHEMA_VERSION = 1;
export const VOCABULARY_FIELD_CAP = 500;
export const VOCABULARY_DEBOUNCE_MS = 2000;
export const RECENT_FIELD_CAP = 20;

export const VOCABULARY_FIELDS: readonly VocabularyField[] = [
  'medium',
  'artwork_type',
  'view_kind',
  'venue',
  'curator',
  'city',
  'country',
  'event_kind',
  'photographer',
  'person',
];

export interface VaultVocabularyEntry {
  value: string;
  count: number;
  lastUsed: number;
}

/**
 * Vault-scoped defaults. Every key is optional and additive: unknown keys are preserved on write.
 * These are *prefills*, never constraints — the archive stays the source of truth.
 */
export interface VaultDefaults {
  defaultMedia: string[];
  defaultTypes: string[];
  creditTemplate: string;
  requiredFields: string[];
  viewKinds: string[];
}

export interface VaultStateFile {
  schemaVersion: number;
  vocabulary: Record<string, VaultVocabularyEntry[]>;
  defaults: VaultDefaults;
  recent: Record<string, string[]>;
  [key: string]: unknown;
}

export const EMPTY_VAULT_DEFAULTS: VaultDefaults = {
  defaultMedia: [],
  defaultTypes: [],
  creditTemplate: '',
  requiredFields: [],
  viewKinds: [],
};

export const VOCABULARY_SEEDS: Record<VocabularyField, readonly string[]> = {
  medium: MEDIUM_SEEDS,
  artwork_type: ARTWORK_TYPE_SEEDS.map((d) => d.slug),
  view_kind: VIEW_KIND_SEEDS,
  venue: [],
  curator: CURATOR_SEEDS,
  city: [],
  country: [],
  event_kind: EVENT_KIND_SEEDS,
  photographer: [],
  person: PERSON_SEEDS,
};

type FieldsMap = Record<VocabularyField, Map<string, VaultVocabularyEntry>>;

function createEmptyFieldsMap(): FieldsMap {
  return {
    medium: new Map(),
    artwork_type: new Map(),
    view_kind: new Map(),
    venue: new Map(),
    curator: new Map(),
    city: new Map(),
    country: new Map(),
    event_kind: new Map(),
    photographer: new Map(),
    person: new Map(),
  };
}

function normalizeEntryValue(field: SuggestField, raw: string): string {
  const clean = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (field === 'artwork_type') return normalizeArtworkTypeValue(clean);
  if (field === 'event_kind') return clean.toLowerCase();
  return clean;
}

function entryKey(field: SuggestField, value: string): string {
  const norm = normalizeEntryValue(field, value);
  return normalizeTitleQuery(norm);
}

function capFieldEntries(
  entries: Iterable<VaultVocabularyEntry>,
  cap = VOCABULARY_FIELD_CAP,
): VaultVocabularyEntry[] {
  const arr = Array.from(entries);
  arr.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    if (b.lastUsed !== a.lastUsed) return b.lastUsed - a.lastUsed;
    return a.value.localeCompare(b.value);
  });
  return arr.slice(0, cap);
}

/** Puts `newer` values in front of `older` ones, without duplicates, capped at `RECENT_FIELD_CAP`. */
function mergeRecentList(
  field: VocabularyField,
  newer: readonly string[],
  older: readonly string[],
): string[] {
  const newerKeys = new Set(newer.map((v) => entryKey(field, v)));
  return [...newer, ...older.filter((v) => !newerKeys.has(entryKey(field, v)))].slice(
    0,
    RECENT_FIELD_CAP,
  );
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.normalize('NFC').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function parseDefaults(raw: unknown): VaultDefaults {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...EMPTY_VAULT_DEFAULTS };
  const rec = raw as Record<string, unknown>;
  return {
    defaultMedia: asStringArray(rec.defaultMedia),
    defaultTypes: asStringArray(rec.defaultTypes),
    creditTemplate: typeof rec.creditTemplate === 'string' ? rec.creditTemplate.trim() : '',
    requiredFields: asStringArray(rec.requiredFields),
    viewKinds: asStringArray(rec.viewKinds),
  };
}

function parseRecent(raw: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const list = asStringArray(value).slice(0, RECENT_FIELD_CAP);
    if (list.length > 0) out[key] = list;
  }
  return out;
}

function parseVocabularyMap(raw: unknown): FieldsMap {
  const result = createEmptyFieldsMap();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const field of VOCABULARY_FIELDS) {
    const rawList = (raw as Record<string, unknown>)[field];
    if (!Array.isArray(rawList)) continue;
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<VaultVocabularyEntry>;
      if (typeof rec.value !== 'string') continue;
      const val = normalizeEntryValue(field, rec.value);
      const key = entryKey(field, val);
      if (!val || !key) continue;
      const count =
        typeof rec.count === 'number' && Number.isFinite(rec.count) && rec.count >= 0
          ? Math.floor(rec.count)
          : 0;
      const lastUsed =
        typeof rec.lastUsed === 'number' && Number.isFinite(rec.lastUsed) && rec.lastUsed >= 0
          ? rec.lastUsed
          : 0;
      const prev = result[field].get(key);
      if (!prev || count > prev.count || (count === prev.count && lastUsed > prev.lastUsed)) {
        result[field].set(key, { value: val, count, lastUsed });
      }
    }
  }
  return result;
}

function mergeSeedsIntoMap(fieldsMap: FieldsMap): void {
  for (const field of VOCABULARY_FIELDS) {
    for (const seed of VOCABULARY_SEEDS[field]) {
      const val = normalizeEntryValue(field, seed);
      const key = entryKey(field, val);
      if (!val || !key || fieldsMap[field].has(key)) continue;
      fieldsMap[field].set(key, { value: val, count: 0, lastUsed: 0 });
    }
  }
}

function atomicWriteJsonSync(vaultRoot: string, targetPath: string, payload: unknown): void {
  const dir = path.dirname(targetPath);
  ensureDirInVault(vaultRoot, dir);
  const tmpPath = path.join(dir, `.vault.tmp-${process.pid}-${crypto.randomUUID()}`);
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeFileSync(fd, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // best-effort cleanup
    }
    throw err;
  }
}

export function resolveVaultStatePath(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), VOCABULARY_DIR_NAME, VAULT_STATE_FILE_NAME);
}

export function resolveLegacyVocabularyPath(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), VOCABULARY_DIR_NAME, LEGACY_VOCABULARY_FILE_NAME);
}

interface LoadedState {
  fieldsMap: FieldsMap;
  defaults: VaultDefaults;
  recent: Record<string, string[]>;
  extras: Record<string, unknown>;
  migratedLegacy: boolean;
  /** Unless it is `read`, the empty state means "unknown". */
  file: 'read' | 'missing' | 'damaged';
}

type PendingDeltas = Map<
  VocabularyField,
  Map<string, { value: string; delta: number; lastUsed: number }>
>;

/** Keeps the bytes of a file that is not JSON instead of overwriting user data. */
function keepDamagedFile(statePath: string, how: 'move' | 'copy'): void {
  const keptPath = `${statePath}.corrupt-${Date.now()}`;
  if (how === 'move') fs.renameSync(statePath, keptPath);
  else fs.copyFileSync(statePath, keptPath);
}

/**
 * Vault-scoped state service: `<vault>/.teka/vault.json` holds the vocabulary, the prefills
 * (`defaults`) and the recent values in one file, so the whole vault follows the folder when it
 * is synced (Drive/Dropbox) or copied to another machine.
 *
 * - Deleting the file is harmless; it is re-created on the next commit.
 * - It is not a lock-in format: the archive (images + embedded XMP + rebuildable index) is the
 *   source of truth, and the SQLite index stays in OS app data (D-113), never in the vault.
 * - Writes are debounced (2 s) and atomic (tmp file + fsync + rename).
 */
export class VaultVocabularyService {
  private readonly debounceMs: number;
  private vaultRoot: string | null = null;
  private fieldsMap = createEmptyFieldsMap();
  private defaults: VaultDefaults = { ...EMPTY_VAULT_DEFAULTS };
  private recent: Record<string, string[]> = {};
  private extras: Record<string, unknown> = {};
  private stateDirty = false;
  /** Defaults this instance changed since the last flush; every other key belongs to the disk. */
  private changedDefaults: Set<keyof VaultDefaults> = new Set();
  /** Recents this instance added since the last flush, most recent first. */
  private pendingRecent: Map<VocabularyField, string[]> = new Map();
  private pendingDeltas: PendingDeltas = new Map();
  /** Changes of vaults that were closed while their folder was not there, by vault id. */
  private readonly unsavedByVault = new Map<
    string,
    {
      deltas: PendingDeltas;
      recent: Map<VocabularyField, string[]>;
      defaults: Partial<VaultDefaults>;
    }
  >();
  private sessionValues: Map<SuggestField, Array<{ value: string; seq: number }>> = new Map();
  private sessionSeq = 0;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: { debounceMs?: number } = {}) {
    this.debounceMs = options.debounceMs ?? VOCABULARY_DEBOUNCE_MS;
  }

  /**
   * Reads the vault's state. With `vaultId`, a folder that is not that vault, or a file that cannot be
   * read, throws and is left alone.
   */
  openVault(vaultRoot: string, options: { vaultId?: string } = {}): void {
    this.cancelTimer();
    const loaded = this.loadState(path.resolve(vaultRoot), options.vaultId ?? null);
    if (loaded.file === 'damaged') {
      if (options.vaultId !== undefined) throw new VaultLinkError('identity-missing');
      keepDamagedFile(resolveVaultStatePath(vaultRoot), 'move');
    }
    const carriedDefaults = this.pendingDeltas.size > 0 || this.stateDirty ? this.defaults : null;
    this.vaultRoot = path.resolve(vaultRoot);
    this.pendingDeltas.clear();
    this.changedDefaults.clear();
    this.pendingRecent.clear();
    this.sessionValues.clear();
    this.sessionSeq = 0;
    this.stateDirty = false;

    this.fieldsMap = loaded.fieldsMap;
    this.defaults = loaded.defaults;
    this.recent = loaded.recent;
    this.extras = loaded.extras;
    mergeSeedsIntoMap(this.fieldsMap);

    // Defaults edited before the vault was open (e.g. profile saved on the start screen) are kept
    // unless the file already has a value for that key.
    if (carriedDefaults) {
      const merged: VaultDefaults = { ...this.defaults };
      if (!merged.creditTemplate && carriedDefaults.creditTemplate) {
        merged.creditTemplate = carriedDefaults.creditTemplate;
      }
      for (const key of ['defaultMedia', 'defaultTypes', 'requiredFields', 'viewKinds'] as const) {
        if (merged[key].length === 0 && carriedDefaults[key].length > 0) {
          merged[key] = [...carriedDefaults[key]];
        }
      }
      if (JSON.stringify(merged) !== JSON.stringify(this.defaults)) {
        this.markChangedDefaults(merged);
        this.defaults = merged;
        this.stateDirty = true;
        this.scheduleFlush();
      }
    }
    this.replayUnsaved();

    // A legacy `.teka/vocabulary.json` is merged once and then removed, so exactly one file remains.
    if (loaded.migratedLegacy) {
      this.stateDirty = true;
      try {
        this.flushSync();
      } catch {
        // non-fatal: the next commit retries
      }
    }
  }

  /** The id of the open vault; null for a folder that has none yet. */
  private get vaultId(): string | null {
    const id = this.extras.vaultId;
    return typeof id === 'string' && isVaultId(id) ? id : null;
  }

  /** What the last visit to this vault could not save, because its folder was not there. */
  private replayUnsaved(): void {
    const id = this.vaultId;
    const unsaved = id === null ? undefined : this.unsavedByVault.get(id);
    if (id === null || !unsaved) return;
    this.unsavedByVault.delete(id);
    for (const [field, deltas] of unsaved.deltas) {
      for (const [key, { value, delta, lastUsed }] of deltas) {
        const current = this.fieldsMap[field].get(key);
        this.fieldsMap[field].set(key, {
          value,
          count: (current?.count ?? 0) + delta,
          lastUsed: Math.max(current?.lastUsed ?? 0, lastUsed),
        });
      }
    }
    this.pendingDeltas = unsaved.deltas;
    for (const [field, values] of unsaved.recent) {
      this.recent[field] = mergeRecentList(field, values, this.recent[field] ?? []);
    }
    this.pendingRecent = unsaved.recent;
    const defaults = { ...this.defaults, ...unsaved.defaults };
    this.markChangedDefaults(defaults);
    this.defaults = defaults;
    this.stateDirty = true;
    this.scheduleFlush();
  }

  /**
   * Reads the state file and, once, the legacy one. A file that cannot be read throws: it says nothing
   * about what is in it. With `expectedId`, so does a folder that no longer holds that id; both before
   * anything is touched.
   */
  private loadState(vaultRoot: string, expectedId: string | null): LoadedState {
    const statePath = resolveVaultStatePath(vaultRoot);
    const legacyPath = resolveLegacyVocabularyPath(vaultRoot);
    let fieldsMap = createEmptyFieldsMap();
    let defaults: VaultDefaults = { ...EMPTY_VAULT_DEFAULTS };
    let recent: Record<string, string[]> = {};
    let extras: Record<string, unknown> = {};
    let migratedLegacy = false;
    let file: LoadedState['file'] = 'missing';

    let content: string | null = null;
    try {
      content = fs.readFileSync(statePath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    if (content !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(content);
      } catch {
        parsed = null;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        file = 'damaged';
      } else {
        file = 'read';
        const rec = parsed as Record<string, unknown>;
        extras = Object.fromEntries(
          Object.entries(rec).filter(
            ([key]) => !['schemaVersion', 'vocabulary', 'defaults', 'recent'].includes(key),
          ),
        );
        fieldsMap = parseVocabularyMap(rec.vocabulary ?? rec.fields);
        defaults = parseDefaults(rec.defaults);
        recent = parseRecent(rec.recent);
      }
    }
    if (expectedId !== null && file !== 'damaged' && extras.vaultId !== expectedId) {
      const isAnotherVault = extras.vaultId !== undefined || !fs.existsSync(vaultRoot);
      throw new VaultLinkError(isAnotherVault ? 'unlinked' : 'identity-missing');
    }

    if (fs.existsSync(legacyPath)) {
      try {
        const legacy = JSON.parse(fs.readFileSync(legacyPath, 'utf8')) as { fields?: unknown };
        const legacyMap = parseVocabularyMap(legacy.fields ?? legacy);
        for (const field of VOCABULARY_FIELDS) {
          for (const [key, entry] of legacyMap[field].entries()) {
            const prev = fieldsMap[field].get(key);
            fieldsMap[field].set(key, {
              value: prev?.value ?? entry.value,
              count: (prev?.count ?? 0) + entry.count,
              lastUsed: Math.max(prev?.lastUsed ?? 0, entry.lastUsed),
            });
          }
        }
        fs.rmSync(legacyPath, { force: true });
        migratedLegacy = true;
      } catch {
        // Unreadable legacy file stays on disk untouched; nothing is deleted.
      }
    }

    return { fieldsMap, defaults, recent, extras, migratedLegacy, file };
  }

  getDefaults(): VaultDefaults {
    return {
      defaultMedia: [...this.defaults.defaultMedia],
      defaultTypes: [...this.defaults.defaultTypes],
      creditTemplate: this.defaults.creditTemplate,
      requiredFields: [...this.defaults.requiredFields],
      viewKinds: [...this.defaults.viewKinds],
    };
  }

  /** Callers pass whole groups of defaults, so only keys whose value really differs count. */
  private markChangedDefaults(next: VaultDefaults): void {
    for (const key of Object.keys(next) as Array<keyof VaultDefaults>) {
      if (JSON.stringify(next[key]) !== JSON.stringify(this.defaults[key])) {
        this.changedDefaults.add(key);
      }
    }
  }

  /** Merges a defaults patch and schedules a debounced atomic write. */
  setDefaults(patch: Partial<VaultDefaults>): VaultDefaults {
    const next: VaultDefaults = { ...this.defaults };
    if (patch.defaultMedia !== undefined) next.defaultMedia = asStringArray(patch.defaultMedia);
    if (patch.defaultTypes !== undefined) next.defaultTypes = asStringArray(patch.defaultTypes);
    if (patch.creditTemplate !== undefined) next.creditTemplate = patch.creditTemplate.trim();
    if (patch.requiredFields !== undefined) next.requiredFields = asStringArray(patch.requiredFields);
    if (patch.viewKinds !== undefined) next.viewKinds = asStringArray(patch.viewKinds);
    this.markChangedDefaults(next);
    this.defaults = next;
    this.stateDirty = true;
    this.scheduleFlush();
    return this.getDefaults();
  }

  getRecent(): Record<string, string[]> {
    return Object.fromEntries(Object.entries(this.recent).map(([k, v]) => [k, [...v]]));
  }

  recordSessionValue(field: SuggestField, rawValue: string): void {
    const val = normalizeEntryValue(field, rawValue);
    const key = entryKey(field, val);
    if (!val || !key) return;

    const list = this.sessionValues.get(field) ?? [];
    const filtered = list.filter((item) => entryKey(field, item.value) !== key);
    filtered.unshift({ value: val, seq: ++this.sessionSeq });
    this.sessionValues.set(field, filtered.slice(0, 100));
  }

  clearSession(): void {
    this.sessionValues.clear();
    this.sessionSeq = 0;
  }

  recordCommittedValues(
    items: ReadonlyArray<{ field: VocabularyField; value: string | null | undefined }>,
    now = Date.now(),
  ): void {
    if (!this.vaultRoot || items.length === 0) return;

    let recordedAny = false;
    for (const item of items) {
      if (!item.value) continue;
      const val = normalizeEntryValue(item.field, item.value);
      const key = entryKey(item.field, val);
      if (!val || !key) continue;

      recordedAny = true;
      this.recordSessionValue(item.field, val);

      const current = this.fieldsMap[item.field].get(key);
      this.fieldsMap[item.field].set(key, {
        value: val,
        count: (current?.count ?? 0) + 1,
        lastUsed: Math.max(current?.lastUsed ?? 0, now),
      });

      let fieldPending = this.pendingDeltas.get(item.field);
      if (!fieldPending) {
        fieldPending = new Map();
        this.pendingDeltas.set(item.field, fieldPending);
      }
      const prevPending = fieldPending.get(key);
      fieldPending.set(key, {
        value: val,
        delta: (prevPending?.delta ?? 0) + 1,
        lastUsed: Math.max(prevPending?.lastUsed ?? 0, now),
      });

      this.pushRecent(item.field, val);
    }

    if (recordedAny) {
      this.scheduleFlush();
    }
  }

  private pushRecent(field: VocabularyField, value: string): void {
    this.recent = {
      ...this.recent,
      [field]: mergeRecentList(field, [value], this.recent[field] ?? []),
    };
    this.pendingRecent.set(
      field,
      mergeRecentList(field, [value], this.pendingRecent.get(field) ?? []),
    );
    this.stateDirty = true;
  }

  recordFromMetadata(meta: DualLayerMetadata, now = Date.now()): void {
    const items: Array<{ field: VocabularyField; value: string }> = [];

    if (meta.venue?.trim()) items.push({ field: 'venue', value: meta.venue });
    for (const name of [
      ...personNames(meta.curator),
      ...personNames(meta.exhibitionTextAuthor),
    ]) {
      items.push({ field: 'curator', value: name });
      items.push({ field: 'person', value: name });
    }
    if (meta.pressReleaseAuthor?.trim()) {
      items.push({ field: 'curator', value: meta.pressReleaseAuthor });
      items.push({ field: 'person', value: meta.pressReleaseAuthor });
    }
    if (meta.city?.trim()) items.push({ field: 'city', value: meta.city });
    if (meta.country?.trim()) items.push({ field: 'country', value: meta.country });
    if (meta.eventKind) items.push({ field: 'event_kind', value: meta.eventKind });
    if (meta.photographer?.trim()) items.push({ field: 'photographer', value: meta.photographer });
    if (meta.assetType === 'view' && meta.shotVariant?.trim()) {
      items.push({ field: 'view_kind', value: meta.shotVariant });
    }
    for (const p of meta.eventParticipants ?? []) {
      if (p.name?.trim()) items.push({ field: 'person', value: p.name });
    }
    for (const art of meta.artworks ?? []) {
      // D-106 / R-02: every creator of the work lands in the person vocabulary.
      for (const c of resolveCreators(art)) {
        items.push({ field: 'person', value: c });
      }
      if (art.title?.trim()) {
        this.recordSessionValue('work_title', art.title);
      }
      for (const part of resolveEntryMediumParts(art)) {
        items.push({ field: 'medium', value: mediumPartLabel(part) });
      }
      for (const t of resolveEntryTypes(art)) {
        items.push({ field: 'artwork_type', value: t });
      }
    }

    if (items.length > 0) {
      this.recordCommittedValues(items, now);
    }
  }

  private scheduleFlush(): void {
    this.cancelTimer();
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      try {
        this.flushSync();
      } catch {
        // non-fatal background flush
      }
    }, this.debounceMs);
  }

  private cancelTimer(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private buildPayload(
    fieldsMap: FieldsMap,
    defaults: VaultDefaults,
    recent: Record<string, string[]>,
    extras: Record<string, unknown>,
  ): VaultStateFile {
    const vocabulary: Record<string, VaultVocabularyEntry[]> = {};
    for (const field of VOCABULARY_FIELDS) {
      vocabulary[field] = capFieldEntries(fieldsMap[field].values());
    }
    return {
      ...extras,
      schemaVersion: VAULT_STATE_SCHEMA_VERSION,
      vocabulary,
      defaults,
      recent,
    };
  }

  flushSync(): boolean {
    this.cancelTimer();
    if (!this.vaultRoot) return false;
    if (this.pendingDeltas.size === 0 && !this.stateDirty) return false;

    const statePath = resolveVaultStatePath(this.vaultRoot);

    // Start from memory (it already holds this session's counted deltas) and fold in the disk
    // so a parallel session or a synced copy does not lose entries. It throws, with everything still
    // pending, when the folder is no longer this vault.
    const disk = this.loadState(this.vaultRoot, this.vaultId);
    if (disk.file === 'damaged') keepDamagedFile(statePath, 'copy');
    const merged: FieldsMap = this.fieldsMap;
    for (const field of VOCABULARY_FIELDS) {
      for (const [key, entry] of disk.fieldsMap[field].entries()) {
        const prev = merged[field].get(key);
        if (!prev || entry.count > prev.count) {
          merged[field].set(key, {
            value: entry.value,
            count: entry.count,
            lastUsed: Math.max(prev?.lastUsed ?? 0, entry.lastUsed),
          });
        } else if (entry.lastUsed > prev.lastUsed) {
          merged[field].set(key, { ...prev, lastUsed: entry.lastUsed });
        }
      }
    }
    mergeSeedsIntoMap(merged);

    // Defaults and recents start from the disk and take only what this instance changed. Without a
    // readable file there is nothing newer to respect, so memory is the best state left.
    let defaults: VaultDefaults = disk.file === 'read' ? disk.defaults : this.defaults;
    for (const key of this.changedDefaults) {
      defaults = { ...defaults, [key]: this.defaults[key] };
    }
    const recent = { ...(disk.file === 'read' ? disk.recent : this.recent) };
    for (const [field, values] of this.pendingRecent) {
      recent[field] = mergeRecentList(field, values, recent[field] ?? []);
    }

    // Keys this service does not know belong to the disk. From a damaged file memory restores them, the
    // vault's id first of all.
    const extras = { ...this.extras, ...disk.extras };
    const payload = this.buildPayload(merged, defaults, recent, extras);
    atomicWriteJsonSync(this.vaultRoot, statePath, payload);
    this.extras = extras;

    // Refresh in-memory capped map
    this.fieldsMap = parseVocabularyMap(payload.vocabulary);
    mergeSeedsIntoMap(this.fieldsMap);
    this.defaults = defaults;
    this.recent = recent;
    this.changedDefaults.clear();
    this.pendingRecent.clear();
    this.pendingDeltas.clear();
    this.stateDirty = false;
    return true;
  }

  /** After the vault's own file was lost: the next flush writes all that is in memory, not only changes. */
  saveEverythingAgain(): void {
    if (!this.vaultRoot) return;
    for (const key of Object.keys(this.defaults) as Array<keyof VaultDefaults>) {
      if (this.defaults[key].length > 0) this.changedDefaults.add(key);
    }
    for (const field of VOCABULARY_FIELDS) {
      const values = this.recent[field];
      if (values) this.pendingRecent.set(field, [...values]);
    }
    this.stateDirty = true;
    this.scheduleFlush();
  }

  async flush(): Promise<boolean> {
    return this.flushSync();
  }

  closeVault(): void {
    this.cancelTimer();
    const { vaultId } = this;
    if (vaultId !== null && (this.stateDirty || this.pendingDeltas.size > 0)) {
      // The last flush could not write. This belongs to that vault, never to the one opened next.
      this.unsavedByVault.set(vaultId, {
        deltas: this.pendingDeltas,
        recent: this.pendingRecent,
        defaults: Object.fromEntries(
          [...this.changedDefaults].map((key) => [key, this.defaults[key]]),
        ),
      });
      this.pendingDeltas = new Map();
      this.pendingRecent = new Map();
      this.changedDefaults.clear();
      this.defaults = { ...EMPTY_VAULT_DEFAULTS };
      this.stateDirty = false;
    }
    this.vaultRoot = null;
    this.fieldsMap = createEmptyFieldsMap();
    // Defaults and the dirty flag survive a close so a profile saved before/while switching
    // vaults still lands in the next vault.json.
    this.recent = {};
    this.extras = {};
    this.pendingRecent.clear();
    this.pendingDeltas.clear();
    this.clearSession();
  }

  /**
   * Unified ranking across all fields:
   * 1. Session values (in memory, most recent first)
   * 2. Vault recents (`recent` in vault.json), then vault frequencies
   * 3. Extra archive SQLite values
   * 4. Built-in static seeds
   */
  suggest(
    field: SuggestField,
    query: string,
    limit = 10,
    extraArchiveValues: readonly string[] = [],
    now = Date.now(),
  ): FieldSuggestion[] {
    if (limit <= 0) return [];
    const qNorm = normalizeTitleQuery(query);
    const seen = new Set<string>();
    const results: FieldSuggestion[] = [];

    const matchesQuery = (val: string, label?: string): boolean => {
      if (!qNorm) return true;
      if (normalizeTitleQuery(val).includes(qNorm)) return true;
      if (label && normalizeTitleQuery(label).includes(qNorm)) return true;
      return false;
    };

    const labelFor = (val: string): string | undefined =>
      field === 'artwork_type' ? formatArtworkTypeLabel(val) : undefined;

    const pushIfNew = (item: FieldSuggestion) => {
      const key = entryKey(field, item.value);
      if (!key || seen.has(key)) return;
      if (!matchesQuery(item.value, item.label)) return;
      seen.add(key);
      results.push(item);
    };

    // 1. Session values (most recent first)
    const sessionList = this.sessionValues.get(field) ?? [];
    for (const item of sessionList) {
      pushIfNew({
        value: item.value,
        label: labelFor(item.value),
        source: 'session',
      });
      if (results.length >= limit) return results;
    }

    // 2a. Persisted recents
    for (const raw of this.recent[field] ?? []) {
      const val = normalizeEntryValue(field, raw);
      if (!val) continue;
      pushIfNew({ value: val, label: labelFor(val), source: 'vault' });
      if (results.length >= limit) return results;
    }

    // 2b. Vault vocabulary (count > 0), blended frequency + recency score
    if (field !== 'work_title') {
      const vaultEntries = Array.from(this.fieldsMap[field].values())
        .filter((e) => e.count > 0)
        .map((e) => {
          const ageDays = Math.max(0, now - e.lastUsed) / (86400 * 1000);
          const recencyBonus = 1 / (1 + ageDays / 30);
          const score = e.count * 2 + recencyBonus;
          return { entry: e, score };
        })
        .sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          return a.entry.value.localeCompare(b.entry.value);
        });

      for (const { entry } of vaultEntries) {
        pushIfNew({
          value: entry.value,
          label: labelFor(entry.value),
          source: 'vault',
          count: entry.count,
          lastUsed: entry.lastUsed,
        });
        if (results.length >= limit) return results;
      }
    }

    // 3. Extra archive SQLite values (not yet in vault file)
    for (const raw of extraArchiveValues) {
      const val = normalizeEntryValue(field, raw);
      if (!val) continue;
      pushIfNew({
        value: val,
        label: labelFor(val),
        source: 'archive',
      });
      if (results.length >= limit) return results;
    }

    // 4. Static seeds
    if (field !== 'work_title') {
      const seedEntries = Array.from(this.fieldsMap[field].values()).filter((e) => e.count === 0);
      for (const seed of seedEntries) {
        pushIfNew({
          value: seed.value,
          label: labelFor(seed.value),
          source: 'seed',
          count: 0,
        });
        if (results.length >= limit) return results;
      }
      for (const rawSeed of VOCABULARY_SEEDS[field]) {
        const val = normalizeEntryValue(field, rawSeed);
        if (!val) continue;
        pushIfNew({
          value: val,
          label: labelFor(val),
          source: 'seed',
          count: 0,
        });
        if (results.length >= limit) return results;
      }
    }

    return results.slice(0, limit);
  }
}
