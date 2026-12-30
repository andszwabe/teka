import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from '../import-session/atomic-json';
import { ensureDirInVault } from '../vault/root-guard';
import { isValidVersionId, slugifyVersionId } from './ids';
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
  expectedRevision?: string;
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
  assertNoIssues('portfolio master', validateMaster(master));

  const filePath = portfolioMasterPath(vaultRoot);
  const existing = readRawRecord(filePath);
  let existingRaw: Record<string, unknown> | undefined;

  if (existing !== null) {
    const existingParsed = parseMasterOrThrowCorrupt(existing, filePath);
    if (existingParsed.schema > PORTFOLIO_SCHEMA_VERSION) {
      throw new PortfolioNewerSchemaError(filePath, existingParsed.schema);
    }
    if (options.expectedRevision !== undefined && existing.revision !== options.expectedRevision) {
      throw new PortfolioConflictError(filePath);
    }
    existingRaw = existingParsed.raw;
  } else if (options.expectedRevision !== undefined) {
    throw new PortfolioConflictError(filePath);
  }

  const payload = serializeMaster(master, existingRaw);
  const revision = writePayloadAtomic(vaultRoot, filePath, payload);
  return {
    data: structuredClone(master),
    readOnly: false,
    schema: PORTFOLIO_SCHEMA_VERSION,
    filePath,
    revision,
    created: existing === null,
  };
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

export function saveVersion(
  vaultRoot: string,
  version: Version,
  options: SaveOptions = {},
): LoadedRecord<Version> {
  assertNoIssues('portfolio version', validateVersion(version));

  const filePath = portfolioVersionPath(vaultRoot, version.id);
  const existing = readRawRecord(filePath);
  let existingRaw: Record<string, unknown> | undefined;

  if (existing !== null) {
    const existingParsed = parseVersionOrThrowCorrupt(existing, filePath, version.id);
    if (existingParsed.schema > PORTFOLIO_SCHEMA_VERSION) {
      throw new PortfolioNewerSchemaError(filePath, existingParsed.schema);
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

export function createVersion(vaultRoot: string, input: CreateVersionInput): LoadedRecord<Version> {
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

  return saveVersion(vaultRoot, version);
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
