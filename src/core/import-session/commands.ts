import {
  abandonSession,
  createSession,
  decideShot,
  describeShot,
  getSession,
  getSessionWithContext,
  joinShots,
  listResumable,
  listSessions,
  nextStudioNameForVault,
  pickMaster,
  setRawsDecision,
  setSource,
  setStage,
  splitShot,
  unjoinShots,
} from './service';
import { deriveSessionCards } from './cards';
import { commitImport, cleanupEditedCopies } from './commit';
import { confirmImport } from './copy';
import { listPastImports } from './past-imports';
import { planImport, readPersistedAppSettings } from './plan';
import { probeSource } from './probe';
import { suggestShotClassifications } from './suggest';
import { createDefaultPlatformAdapter } from '../platform';
import {
  ImportRefusalError,
  type ImportBranch,
  type ImportJoinOverride,
  type ImportResult,
  type ImportSplitOverride,
  type ImportStage,
  type RawsDecision,
} from './types';
import type { CopyProgress } from './copy';
import type { ImportContext } from '../../shared/import-context';
import type { AppSettings } from '../../shared/types';

/**
 * The headless import-session surface (D-128). Every verb is plain data in, a well-formed
 * `ImportResult` out; no wizard, no Electron, no thrown bare strings.
 */

function stringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === 'string' ? value : '';
}

function importsRootOf(args: Record<string, unknown>): string {
  return stringArg(args, 'importsRoot');
}

function sessionIdOf(args: Record<string, unknown>): string {
  const id = args.sessionId ?? args.id;
  return typeof id === 'string' ? id : '';
}

function resolveSplitOverride(args: Record<string, unknown>): ImportSplitOverride {
  const source =
    args.override && typeof args.override === 'object'
      ? (args.override as Record<string, unknown>)
      : args;
  return {
    baseCardId: stringArg(source, 'baseCardId'),
    cardId: stringArg(source, 'cardId'),
    fsPaths: Array.isArray(source.fsPaths) ? source.fsPaths.map((entry) => String(entry)) : [],
  };
}

function resolveJoinOverride(args: Record<string, unknown>): ImportJoinOverride {
  return {
    fromCardId: stringArg(args, 'fromCardId'),
    intoCardId: stringArg(args, 'intoCardId'),
  };
}

const IMPORT_STAGES: readonly ImportStage[] = [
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

function stageArg(args: Record<string, unknown>): ImportStage {
  const value = args.to;
  if (typeof value !== 'string' || !(IMPORT_STAGES as readonly string[]).includes(value)) {
    throw new TypeError(
      `setStage: unknown stage "${String(args.to)}"; expected one of: ${IMPORT_STAGES.join(', ')}.`,
    );
  }
  return value as ImportStage;
}

function classificationArg(
  args: Record<string, unknown>,
): 'artwork' | 'view' | 'other' | 'reject' | null {
  const value = args.cls;
  if (value === 'undecided') return null;
  if (value !== 'artwork' && value !== 'view' && value !== 'other' && value !== 'reject') {
    throw new TypeError(
      `decideShot: unknown classification "${String(args.cls)}"; expected artwork, view, other, reject or undecided.`,
    );
  }
  return value;
}

function sourceKindArg(args: Record<string, unknown>): 'folder' | 'zip' {
  const value = args.kind;
  if (value !== 'folder' && value !== 'zip') {
    throw new TypeError(
      `setSource: unknown source kind "${String(args.kind)}"; expected folder or zip.`,
    );
  }
  return value;
}

function rawsDecisionArg(args: Record<string, unknown>): RawsDecision {
  const value = args.decision ?? args.d;
  if (value !== 'edit-first' && value !== 'pre-edited') {
    throw new TypeError(
      `setRaws: unknown raws decision "${String(value)}"; expected edit-first or pre-edited.`,
    );
  }
  return value;
}

function resolveCommandSettings(
  args: Record<string, unknown>,
  options: ImportCommandOptions,
): Partial<AppSettings> {
  const configBaseDir =
    (typeof args.configBaseDir === 'string' && args.configBaseDir.trim()) ||
    options.configBaseDir ||
    createDefaultPlatformAdapter().getConfigBaseDir();
  const persisted = readPersistedAppSettings(configBaseDir);
  const argSettings =
    args.settings && typeof args.settings === 'object' && !Array.isArray(args.settings)
      ? (args.settings as Partial<AppSettings>)
      : undefined;
  return { ...persisted, ...(options.settings ?? {}), ...(argSettings ?? {}) };
}

async function execute(
  verb: string,
  args: Record<string, unknown>,
  options: ImportCommandOptions,
): Promise<unknown> {
  switch (verb) {
    case 'create': {
      const branch: ImportBranch = args.branch === 'event' ? 'event' : 'studio';
      return createSession({
        vault: stringArg(args, 'vault'),
        branch,
        context: (args.context ?? {}) as ImportContext,
        dateIso: typeof args.dateIso === 'string' ? args.dateIso : undefined,
        studioName: typeof args.studioName === 'string' ? args.studioName : undefined,
      });
    }
    case 'get':
      return getSession(importsRootOf(args), sessionIdOf(args));
    case 'getWithContext':
      return getSessionWithContext(importsRootOf(args), sessionIdOf(args));
    case 'status': {
      const record = getSession(importsRootOf(args), sessionIdOf(args));
      const shotsDecided = Object.values(record.shots).filter(
        (shot) => shot.classification !== null,
      ).length;
      return { ...record, shotsDecided, updatedAt: record.updatedAt };
    }
    case 'list':
      return listSessions(importsRootOf(args));
    case 'listResumable':
      return listResumable(importsRootOf(args));
    case 'listPast':
      return listPastImports(importsRootOf(args));
    case 'setStage':
      return setStage(importsRootOf(args), sessionIdOf(args), stageArg(args));
    case 'setRaws':
      return setRawsDecision(importsRootOf(args), sessionIdOf(args), rawsDecisionArg(args));
    case 'probe':
      return probeSource(stringArg(args, 'path'), {
        currentVaultPath:
          stringArg(args, 'currentVaultPath') || stringArg(args, 'vault') || undefined,
      });
    case 'setSource':
      return setSource(
        importsRootOf(args),
        sessionIdOf(args),
        stringArg(args, 'sourcePath'),
        sourceKindArg(args),
      );
    case 'confirm':
      return confirmImport(importsRootOf(args), sessionIdOf(args), {
        onProgress: options.onProgress,
      });
    case 'cards':
      return deriveSessionCards(importsRootOf(args), sessionIdOf(args));
    case 'suggestClassifications':
      return suggestShotClassifications(
        importsRootOf(args),
        sessionIdOf(args),
        Array.isArray(args.cardIds) ? args.cardIds.map((entry) => String(entry)) : undefined,
      );
    case 'nextStudioName':
      return nextStudioNameForVault(
        stringArg(args, 'vault'),
        typeof args.dateIso === 'string' ? args.dateIso : undefined,
      );
    case 'decideShot':
      return decideShot(
        importsRootOf(args),
        sessionIdOf(args),
        stringArg(args, 'cardId'),
        classificationArg(args),
      );
    case 'splitShot':
      return splitShot(importsRootOf(args), sessionIdOf(args), resolveSplitOverride(args));
    case 'joinShots':
      return joinShots(importsRootOf(args), sessionIdOf(args), resolveJoinOverride(args));
    case 'unjoinShots':
      return unjoinShots(importsRootOf(args), sessionIdOf(args), resolveJoinOverride(args));
    case 'pickMaster':
      return pickMaster(
        importsRootOf(args),
        sessionIdOf(args),
        stringArg(args, 'cardId'),
        stringArg(args, 'fsPath'),
      );
    case 'describeShot':
      return describeShot(
        importsRootOf(args),
        sessionIdOf(args),
        stringArg(args, 'cardId'),
        (args.patch ?? {}) as Record<string, string | string[]>,
      );
    case 'abandon':
      return abandonSession(importsRootOf(args), sessionIdOf(args));
    case 'plan':
      return planImport(importsRootOf(args), sessionIdOf(args), {
        settings: resolveCommandSettings(args, options),
      });
    case 'commit':
      return commitImport(
        importsRootOf(args),
        sessionIdOf(args),
        typeof args.planId === 'string' && args.planId.length > 0 ? args.planId : undefined,
        { settings: resolveCommandSettings(args, options) },
      );
    case 'cleanupEdited':
      return cleanupEditedCopies(importsRootOf(args), sessionIdOf(args));
    default:
      throw new ImportRefusalError(
        'UNKNOWN_VERB',
        `Unknown import command "${verb}".`,
        [
          'Known verbs: create, get, getWithContext, status, list, listResumable, listPast, setStage, setRaws, probe, setSource, confirm, cards, suggestClassifications, nextStudioName, decideShot, splitShot, joinShots, unjoinShots, pickMaster, describeShot, abandon, plan, commit, cleanupEdited.',
        ],
      );
  }
}

export interface ImportCommandOptions {
  /** Copy progress, passed through to `confirm`; the only long-running verb. */
  onProgress?: (progress: CopyProgress) => void;
  /** Override config directory for reading persisted appSettings (headless callers/tests). */
  configBaseDir?: string;
  /** Explicit appSettings overrides merged over persisted settings. */
  settings?: Partial<AppSettings>;
}

export async function runImportCommand(
  verb: string,
  args: Record<string, unknown>,
  options: ImportCommandOptions = {},
): Promise<ImportResult<unknown>> {
  try {
    return { schemaVersion: 2, ok: true, data: await execute(verb, args, options) };
  } catch (error) {
    if (error instanceof ImportRefusalError) {
      return {
        schemaVersion: 2,
        ok: false,
        code: error.code,
        message: error.message || 'The import command was refused.',
        nextSteps: error.nextSteps,
        vaultPath: error.vaultPath,
      };
    }
    throw error;
  }
}
