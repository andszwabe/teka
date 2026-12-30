import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeJsonAtomic } from '../import-session/atomic-json';
import { ensureDirInVault } from '../vault/root-guard';
import {
  collectReferencedShotIdsFromMaster,
  collectReferencedShotIdsFromVersion,
  hasShotIdentityRefTokens,
  isValidVersionId,
  recordShotRefsForIds,
  slugifyVersionId,
} from './ids';
import {
  PortfolioConflictError,
  PortfolioCorruptFileError,
  PortfolioNewerSchemaError,
  PortfolioSchemaError,
  assertNoIssues,
  createDefaultMaster,
  createDefaultVersion,
  parseMaster,
  parseVersion,
  serializeMaster,
  serializeVersion,
  validateMaster,
  validateVersion,
  type ValidationIssue,
} from './schema';
import {
  DEFAULT_VERSION_ID,
  DEFAULT_VERSION_NAME,
  PORTFOLIO_SCHEMA_VERSION,
  type Master,
  type ShotId,
  type ShotIdentityFile,
  type ShotIdentityRef,
  type Version,
  type VersionId,
} from './types';

export interface LoadedRecord<T> {
  data: T;
  readOnly: boolean;
  schema: number;
  filePath: string;
  revision: string;
  created: boolean;
}

export interface CorruptFileEntry {
  id: VersionId | 'master';
  filePath: string;
  backupPath: string | null;
  message: string;
  issues: ValidationIssue[];
}

export interface PortfolioState {
  master: LoadedRecord<Master>;
  versions: LoadedRecord<Version>[];
  corruptVersions: CorruptFileEntry[];
}

export interface SaveOptions {
  /**
   * SHA-256 revision returned by `loadMaster`/`loadVersion`/`save*`.
   * P6 and UI callers should always pass this when updating an existing file so
   * external edits are never overwritten silently.
   */
  expectedRevision?: string;
  /**
   * When true, saving over an existing file without `expectedRevision` throws
   * `PortfolioConflictError`. Defaults to false for backwards compatibility.
   */
  requireExpectedRevision?: boolean;
  /**
   * Identity files for referenced shots so photo-keyed choices (`excludedShots`,
   * `hiddenShots`, `intro.shotId`, pinned `slides[*].shots`, `shots[*]`) record
   * durable `Master.shotRefs` anchors automatically on save.
   */
  shotFilesById?:
    | ReadonlyMap<ShotId, readonly ShotIdentityFile[]>
    | Readonly<Record<ShotId, readonly ShotIdentityFile[]>>;
  /**
   * When true, throws `PortfolioSchemaError` if any referenced `ShotId` still lacks
   * a durable anchor in `Master.shotRefs` after applying `shotFilesById`.
   */
  requireShotRefs?: boolean;
}

const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 1_000;
const LOCK_RETRY_MS = 15;
const LOCK_WAIT_BUFFER = new Int32Array(new SharedArrayBuffer(4));

/**
 * Returns the external (outside-vault) lock file path for a portfolio JSON file.
 * Lock files are never placed inside the user's archive or `.teka/`.
 */
export function portfolioLockFilePath(filePath: string): string {
  const hash = sha256Hex(path.resolve(filePath)).slice(0, 24);
  return path.join(os.tmpdir(), 'teka-portfolio-locks', `${hash}.lock`);
}

function withFileLock<T>(filePath: string, fn: () => T): T {
  const lockPath = portfolioLockFilePath(filePath);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  const deadline = Date.now() + LOCK_WAIT_MS;
  let acquired = false;

  while (!acquired) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeFileSync(fd, `${process.pid}:${Date.now()}\n`, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw err;
      }
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
          fs.rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new PortfolioConflictError(filePath);
      }
      Atomics.wait(LOCK_WAIT_BUFFER, 0, 0, LOCK_RETRY_MS);
    }
  }

  try {
    return fn();
  } finally {
    try {
      fs.rmSync(lockPath, { force: true });
    } catch {
      // Best effort: stale lock recovery will reclaim it if unlink fails.
    }
  }
}

function findMissingShotRefIds(
  shotIds: readonly ShotId[],
  shotRefs: Readonly<Record<ShotId, ShotIdentityRef>> | undefined,
): ShotId[] {
  const missing: ShotId[] = [];
  for (const id of shotIds) {
    const ref =
      shotRefs && Object.prototype.hasOwnProperty.call(shotRefs, id)
        ? shotRefs[id]
        : undefined;
    if (!hasShotIdentityRefTokens(ref)) {
      missing.push(id);
    }
  }
  return missing;
}

function assertShotRefsPresent(
  label: string,
  missing: readonly ShotId[],
): void {
  if (missing.length === 0) return;
  const issues: ValidationIssue[] = missing.map((id) => ({
    path: `shotRefs.${id}`,
    message: 'Missing durable identity anchor for referenced photo.',
  }));
  throw new PortfolioSchemaError(
    `Cannot save ${label}: ${missing.length} referenced photo(s) lack identity anchors (${missing.slice(0, 5).join(', ')}).`,
    issues,
  );
}

export interface CreateVersionInput {
  name: string;
  id?: VersionId;
  selection?: Version['selection'];
  order?: Version['order'];
  hiddenShots?: Version['hiddenShots'];
  intro?: Version['intro'];
  settings?: Version['settings'];
  slides?: Version['slides'];
  shots?: Version['shots'];
}

export function portfolioDirPath(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), '.teka', 'portfolios');
}

export function portfolioMasterPath(vaultRoot: string): string {
  return path.join(portfolioDirPath(vaultRoot), 'master.json');
}

export function portfolioVersionsDirPath(vaultRoot: string): string {
  return path.join(portfolioDirPath(vaultRoot), 'versions');
}

export function portfolioVersionPath(vaultRoot: string, versionId: VersionId): string {
  if (!isValidVersionId(versionId)) {
    throw new PortfolioSchemaError(
      `Invalid portfolio version id "${versionId}". Expected a lowercase slug (letters, digits, "-" or "_").`,
      [{ path: 'id', message: 'Expected a lowercase version slug (letters, digits, "-" or "_").' }],
    );
  }
  return path.join(portfolioVersionsDirPath(vaultRoot), `${versionId}.json`);
}

function sha256Hex(bytes: Buffer | string): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function backupCorruptBytes(filePath: string, bytes: Buffer, revision: string): string | null {
  const backupPath = `${filePath}.corrupt-${revision.slice(0, 12)}`;
  try {
    if (!fs.existsSync(backupPath)) {
      fs.writeFileSync(backupPath, bytes);
    }
    return backupPath;
  } catch {
    return null;
  }
}

interface RawFileRead {
  bytes: Buffer;
  revision: string;
  json: Record<string, unknown>;
}

function readRawRecord(filePath: string): RawFileRead | null {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`Cannot read ${filePath}; nothing was changed.`, { cause: err });
  }

  const revision = sha256Hex(bytes);
  let parsed: unknown;
  let cause: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    cause = err;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const backupPath = backupCorruptBytes(filePath, bytes, revision);
    const copyNote = backupPath ? ` A copy was kept at ${backupPath}.` : '';
    throw new PortfolioCorruptFileError(
      filePath,
      backupPath,
      `${filePath} is damaged and was not overwritten.${copyNote} Restore it from a backup, or delete it to start fresh.`,
      [{ path: '$', message: cause ? 'File is not valid JSON.' : 'File must contain a JSON object.' }],
      cause,
    );
  }

  return { bytes, revision, json: parsed as Record<string, unknown> };
}

function writePayloadAtomic(
  vaultRoot: string,
  filePath: string,
  payload: Record<string, unknown>,
): string {
  ensureDirInVault(vaultRoot, path.dirname(filePath));
  writeJsonAtomic(filePath, payload, { createDir: false });
  return sha256Hex(`${JSON.stringify(payload, null, 2)}\n`);
}

function parseMasterOrThrowCorrupt(rawFile: RawFileRead, filePath: string): {
  data: Master;
  readOnly: boolean;
  schema: number;
  raw: Record<string, unknown>;
} {
  const result = parseMaster(rawFile.json);
  if (!result.ok) {
    const backupPath = backupCorruptBytes(filePath, rawFile.bytes, rawFile.revision);
    const copyNote = backupPath ? ` A copy was kept at ${backupPath}.` : '';
    const detail = result.issues
      .slice(0, 5)
      .map((i) => `${i.path}: ${i.message}`)
      .join('; ');
    throw new PortfolioCorruptFileError(
      filePath,
      backupPath,
      `${filePath} is invalid (${detail}) and was not overwritten.${copyNote}`,
      result.issues,
    );
  }
  return {
    data: result.value,
    readOnly: result.readOnly,
    schema: result.schema,
    raw: result.raw,
  };
}

function parseVersionOrThrowCorrupt(
  rawFile: RawFileRead,
  filePath: string,
  expectedId: VersionId,
): {
  data: Version;
  readOnly: boolean;
  schema: number;
  raw: Record<string, unknown>;
} {
  const result = parseVersion(rawFile.json, expectedId);
  if (!result.ok) {
    const backupPath = backupCorruptBytes(filePath, rawFile.bytes, rawFile.revision);
    const copyNote = backupPath ? ` A copy was kept at ${backupPath}.` : '';
    const detail = result.issues
      .slice(0, 5)
      .map((i) => `${i.path}: ${i.message}`)
      .join('; ');
    throw new PortfolioCorruptFileError(
      filePath,
      backupPath,
      `${filePath} is invalid (${detail}) and was not overwritten.${copyNote}`,
      result.issues,
    );
  }
  return {
    data: result.value,
    readOnly: result.readOnly,
    schema: result.schema,
    raw: result.raw,
  };
}

export function loadMaster(
  vaultRoot: string,
  options: { createIfMissing?: boolean } = {},
): LoadedRecord<Master> | null {
  const filePath = portfolioMasterPath(vaultRoot);
  const rawFile = readRawRecord(filePath);
  if (rawFile === null) {
    if (!options.createIfMissing) return null;
    const master = createDefaultMaster();
    const payload = serializeMaster(master);
    const revision = writePayloadAtomic(vaultRoot, filePath, payload);
    return {
      data: master,
      readOnly: false,
      schema: PORTFOLIO_SCHEMA_VERSION,
      filePath,
      revision,
      created: true,
    };
  }

  const parsed = parseMasterOrThrowCorrupt(rawFile, filePath);
  return {
    data: parsed.data,
    readOnly: parsed.readOnly,
    schema: parsed.schema,
    filePath,
    revision: rawFile.revision,
    created: false,
  };
}

export function saveMaster(
  vaultRoot: string,
  master: Master,
  options: SaveOptions = {},
): LoadedRecord<Master> {
  const masterToSave = structuredClone(master);
  const referencedIds = collectReferencedShotIdsFromMaster(masterToSave);
  if (options.shotFilesById && referencedIds.length > 0) {
    const nextRefs: Record<ShotId, ShotIdentityRef> = masterToSave.shotRefs
      ? { ...masterToSave.shotRefs }
      : {};
    const changed = recordShotRefsForIds(nextRefs, referencedIds, options.shotFilesById);
    if (changed || masterToSave.shotRefs !== undefined) {
      masterToSave.shotRefs = nextRefs;
    }
  }

  assertNoIssues('portfolio master', validateMaster(masterToSave));

  if (options.requireShotRefs && referencedIds.length > 0) {
    assertShotRefsPresent(
      'portfolio master',
      findMissingShotRefIds(referencedIds, masterToSave.shotRefs),
    );
  }

  const filePath = portfolioMasterPath(vaultRoot);
  return withFileLock(filePath, () => {
    const existing = readRawRecord(filePath);
    let existingRaw: Record<string, unknown> | undefined;

    if (existing !== null) {
      const existingParsed = parseMasterOrThrowCorrupt(existing, filePath);
      if (existingParsed.schema > PORTFOLIO_SCHEMA_VERSION) {
        throw new PortfolioNewerSchemaError(filePath, existingParsed.schema);
      }
      if (options.requireExpectedRevision && options.expectedRevision === undefined) {
        throw new PortfolioConflictError(filePath);
      }
      if (options.expectedRevision !== undefined && existing.revision !== options.expectedRevision) {
        throw new PortfolioConflictError(filePath);
      }
      existingRaw = existingParsed.raw;
    } else if (options.expectedRevision !== undefined) {
      throw new PortfolioConflictError(filePath);
    }

    const payload = serializeMaster(masterToSave, existingRaw);
    const revision = writePayloadAtomic(vaultRoot, filePath, payload);
    return {
      data: structuredClone(masterToSave),
      readOnly: false,
      schema: PORTFOLIO_SCHEMA_VERSION,
      filePath,
      revision,
      created: existing === null,
    };
  });
}

export function listVersionIds(vaultRoot: string): VersionId[] {
  const dir = portfolioVersionsDirPath(vaultRoot);
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error(`Cannot read ${dir}; nothing was changed.`, { cause: err });
  }

  const ids: VersionId[] = [];
  for (const entry of entries) {
    if (entry.startsWith('.')) continue;
    if (!entry.endsWith('.json')) continue;
    const stem = entry.slice(0, -'.json'.length);
    if (!isValidVersionId(stem)) continue;
    ids.push(stem);
  }
  return ids.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function loadVersion(vaultRoot: string, versionId: VersionId): LoadedRecord<Version> | null {
  const filePath = portfolioVersionPath(vaultRoot, versionId);
  const rawFile = readRawRecord(filePath);
  if (rawFile === null) return null;

  const parsed = parseVersionOrThrowCorrupt(rawFile, filePath, versionId);
  return {
    data: parsed.data,
    readOnly: parsed.readOnly,
    schema: parsed.schema,
    filePath,
    revision: rawFile.revision,
    created: false,
  };
}

function syncMasterShotRefsForVersion(
  vaultRoot: string,
  referencedIds: readonly ShotId[],
  options: SaveOptions,
): void {
  const masterPath = portfolioMasterPath(vaultRoot);
  withFileLock(masterPath, () => {
    const existing = readRawRecord(masterPath);
    let masterData: Master;
    let existingRaw: Record<string, unknown> | undefined;

    if (existing !== null) {
      const parsed = parseMasterOrThrowCorrupt(existing, masterPath);
      if (parsed.schema > PORTFOLIO_SCHEMA_VERSION) {
        throw new PortfolioNewerSchemaError(masterPath, parsed.schema);
      }
      masterData = structuredClone(parsed.data);
      existingRaw = parsed.raw;
    } else {
      masterData = createDefaultMaster();
    }

    let refsChanged = false;
    if (options.shotFilesById) {
      const nextRefs: Record<ShotId, ShotIdentityRef> = masterData.shotRefs
        ? structuredClone(masterData.shotRefs)
        : {};
      refsChanged = recordShotRefsForIds(nextRefs, referencedIds, options.shotFilesById);
      if (refsChanged) {
        masterData.shotRefs = nextRefs;
      }
    }

    if (options.requireShotRefs) {
      assertShotRefsPresent(
        'portfolio version',
        findMissingShotRefIds(referencedIds, masterData.shotRefs),
      );
    }

    if (refsChanged) {
      assertNoIssues('portfolio master', validateMaster(masterData));
      const payload = serializeMaster(masterData, existingRaw);
      writePayloadAtomic(vaultRoot, masterPath, payload);
    }
  });
}

export function saveVersion(
  vaultRoot: string,
  version: Version,
  options: SaveOptions = {},
): LoadedRecord<Version> {
  assertNoIssues('portfolio version', validateVersion(version));

  // Fixed lock order: master first (if recording/checking shotRefs), then version.
  const referencedIds = collectReferencedShotIdsFromVersion(version);
  if (referencedIds.length > 0 && (options.shotFilesById || options.requireShotRefs)) {
    syncMasterShotRefsForVersion(vaultRoot, referencedIds, options);
  }

  const filePath = portfolioVersionPath(vaultRoot, version.id);
  return withFileLock(filePath, () => {
    const existing = readRawRecord(filePath);
    let existingRaw: Record<string, unknown> | undefined;

    if (existing !== null) {
      const existingParsed = parseVersionOrThrowCorrupt(existing, filePath, version.id);
      if (existingParsed.schema > PORTFOLIO_SCHEMA_VERSION) {
        throw new PortfolioNewerSchemaError(filePath, existingParsed.schema);
      }
      if (options.requireExpectedRevision && options.expectedRevision === undefined) {
        throw new PortfolioConflictError(filePath);
      }
      if (options.expectedRevision !== undefined && existing.revision !== options.expectedRevision) {
        throw new PortfolioConflictError(filePath);
      }
      existingRaw = existingParsed.raw;
    } else if (options.expectedRevision !== undefined) {
      throw new PortfolioConflictError(filePath);
    }

    const payload = serializeVersion(version, existingRaw);
    const revision = writePayloadAtomic(vaultRoot, filePath, payload);
    return {
      data: structuredClone(version),
      readOnly: false,
      schema: PORTFOLIO_SCHEMA_VERSION,
      filePath,
      revision,
      created: existing === null,
    };
  });
}

export function loadPortfolio(
  vaultRoot: string,
  options: { createIfMissing?: boolean } = {},
): PortfolioState {
  const createIfMissing = options.createIfMissing ?? true;
  const master = loadMaster(vaultRoot, { createIfMissing });
  if (!master) {
    throw new Error(`Portfolio master does not exist at ${portfolioMasterPath(vaultRoot)}.`);
  }

  const versions: LoadedRecord<Version>[] = [];
  const corruptVersions: CorruptFileEntry[] = [];

  for (const id of listVersionIds(vaultRoot)) {
    try {
      const loaded = loadVersion(vaultRoot, id);
      if (loaded) versions.push(loaded);
    } catch (err) {
      if (err instanceof PortfolioCorruptFileError) {
        corruptVersions.push({
          id,
          filePath: err.filePath,
          backupPath: err.backupPath,
          message: err.message,
          issues: err.issues,
        });
        continue;
      }
      throw err;
    }
  }

  if (createIfMissing && versions.length === 0 && corruptVersions.length === 0) {
    const created = saveVersion(
      vaultRoot,
      createDefaultVersion(DEFAULT_VERSION_ID, DEFAULT_VERSION_NAME),
    );
    versions.push({ ...created, created: true });
  }

  return { master, versions, corruptVersions };
}

export function createVersion(
  vaultRoot: string,
  input: CreateVersionInput,
  options: SaveOptions = {},
): LoadedRecord<Version> {
  const existingIds = new Set(listVersionIds(vaultRoot));
  const id = input.id ?? slugifyVersionId(input.name, existingIds);
  const filePath = portfolioVersionPath(vaultRoot, id);
  if (fs.existsSync(filePath)) {
    throw new Error(`A portfolio version with id "${id}" already exists.`);
  }

  const base = createDefaultVersion(id, input.name);
  const version: Version = {
    ...base,
    ...(input.selection !== undefined ? { selection: structuredClone(input.selection) } : {}),
    ...(input.order !== undefined ? { order: [...input.order] } : {}),
    ...(input.hiddenShots !== undefined ? { hiddenShots: [...input.hiddenShots] } : {}),
    ...(input.intro !== undefined ? { intro: structuredClone(input.intro) } : {}),
    ...(input.settings !== undefined ? { settings: structuredClone(input.settings) } : {}),
    ...(input.slides !== undefined ? { slides: structuredClone(input.slides) } : {}),
    ...(input.shots !== undefined ? { shots: structuredClone(input.shots) } : {}),
  };

  return saveVersion(vaultRoot, version, options);
}

export function duplicateVersion(
  vaultRoot: string,
  sourceVersionId: VersionId,
  newName: string,
  newId?: VersionId,
): LoadedRecord<Version> {
  const sourcePath = portfolioVersionPath(vaultRoot, sourceVersionId);
  const sourceRawFile = readRawRecord(sourcePath);
  if (sourceRawFile === null) {
    throw new Error(`Portfolio version "${sourceVersionId}" does not exist.`);
  }
  const sourceParsed = parseVersionOrThrowCorrupt(sourceRawFile, sourcePath, sourceVersionId);
  if (sourceParsed.schema > PORTFOLIO_SCHEMA_VERSION) {
    throw new PortfolioNewerSchemaError(sourcePath, sourceParsed.schema);
  }

  const existingIds = new Set(listVersionIds(vaultRoot));
  const targetId = newId ?? slugifyVersionId(newName, existingIds);
  const targetPath = portfolioVersionPath(vaultRoot, targetId);
  if (fs.existsSync(targetPath)) {
    throw new Error(`A portfolio version with id "${targetId}" already exists.`);
  }

  const cloned: Version = {
    ...structuredClone(sourceParsed.data),
    id: targetId,
    name: newName,
  };
  assertNoIssues('portfolio version', validateVersion(cloned));

  const payload = serializeVersion(cloned, sourceParsed.raw);
  const revision = writePayloadAtomic(vaultRoot, targetPath, payload);
  return {
    data: cloned,
    readOnly: false,
    schema: PORTFOLIO_SCHEMA_VERSION,
    filePath: targetPath,
    revision,
    created: true,
  };
}

export function deleteVersion(vaultRoot: string, versionId: VersionId): boolean {
  const filePath = portfolioVersionPath(vaultRoot, versionId);
  const existing = readRawRecord(filePath);
  if (existing === null) return false;

  const existingParsed = parseVersionOrThrowCorrupt(existing, filePath, versionId);
  if (existingParsed.schema > PORTFOLIO_SCHEMA_VERSION) {
    throw new PortfolioNewerSchemaError(filePath, existingParsed.schema);
  }

  fs.unlinkSync(filePath);
  return true;
}
