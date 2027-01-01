import fs from 'node:fs';
import path from 'node:path';
import { READ_ONLY_MESSAGE } from '../../shared/linked-archive';
import { vaultLinkMessage, type VaultLinkState } from '../../shared/vault-link';
import { toNfc } from '../naming/unicode';
import type { PlatformAdapter } from '../platform/types';
import { resolveVaultPath } from './paths';
import { isVaultId, readVaultId, vaultStatePath } from './vault-id';

/**
 * The root guard: is the folder at the vault's path still the vault that was opened? The user or a sync
 * client may rename, move, replace or unplug it at any moment, so this is asked before every write and
 * around every scan. Two `stat` calls answer it as long as nothing changed.
 *
 * The guard only reads. A folder that does not answer is `paused`: silence is never taken for an answer.
 */

export interface RootBaseline {
  vaultId: string;
  dev: number;
  ino: number;
  /** `vault.json` as last seen with the right id in it. */
  stateSize: number;
  stateMtimeMs: number;
}

interface FolderFacts {
  kind: 'folder';
  dev: number;
  ino: number;
  /** Null when there is no `vault.json`. */
  state: { size: number; mtimeMs: number } | null;
  /** The id in the file; null when it holds none; undefined when it was not read. */
  vaultId?: string | null;
  /** Other folders with the same id; looked for only when the folder itself was replaced. */
  twins?: string[];
}

export type RootFacts =
  | { kind: 'gone' }
  /** Any error other than "not there", a file only in the cloud, or no answer in time. */
  | { kind: 'no-answer' }
  | FolderFacts;

export type RootDecision =
  | { state: 'ok'; change: 'none' | 'state-file' | 'folder' }
  | { state: Exclude<VaultLinkState, 'ok'> };

function isSameFolder(baseline: RootBaseline, facts: FolderFacts): boolean {
  return facts.dev === baseline.dev && facts.ino === baseline.ino;
}

function isUnchanged(baseline: RootBaseline, facts: FolderFacts): boolean {
  return (
    isSameFolder(baseline, facts) &&
    facts.state?.size === baseline.stateSize &&
    facts.state.mtimeMs === baseline.stateMtimeMs
  );
}

/** The whole decision table; `tests/vault/root-guard.test.ts` has a case for each row. */
export function decideRoot(baseline: RootBaseline, facts: RootFacts): RootDecision {
  if (facts.kind === 'gone') return { state: 'unlinked' };
  if (facts.kind === 'no-answer') return { state: 'paused' };
  if (isUnchanged(baseline, facts)) return { state: 'ok', change: 'none' };
  if (facts.state !== null && facts.vaultId === undefined) return { state: 'paused' };

  const sameFolder = isSameFolder(baseline, facts);
  const id = facts.state === null ? null : (facts.vaultId ?? null);
  if (id === null) return { state: sameFolder ? 'identity-missing' : 'unlinked' };
  if (id !== baseline.vaultId) return { state: 'unlinked' };
  if (sameFolder) return { state: 'ok', change: 'state-file' };
  return facts.twins && facts.twins.length > 0
    ? { state: 'two-folders' }
    : { state: 'ok', change: 'folder' };
}

/** A write was refused because the vault folder is not the one that was opened. */
export class VaultLinkError extends Error {
  readonly state: Exclude<VaultLinkState, 'ok'>;

  /** Without a `message` it says that nothing was changed; a write that had already begun says otherwise. */
  constructor(state: Exclude<VaultLinkState, 'ok'>, message?: string) {
    super(message ?? vaultLinkMessage({ state, scanProblem: null }) ?? '');
    this.name = 'VaultLinkError';
    this.state = state;
  }
}

/** A write was refused because the vault is only linked, to be looked at. */
export class ReadOnlyVaultError extends Error {
  constructor() {
    super(READ_ONLY_MESSAGE);
    this.name = 'ReadOnlyVaultError';
  }
}

/** The file calls the guard makes; tests replace them to stall or fail. */
export interface RootGuardIo {
  stat(target: string): Promise<{ dev: number; ino: number; size: number; mtimeMs: number }>;
  readFile(target: string): Promise<string>;
  readdir(target: string): Promise<string[]>;
}

const DEFAULT_IO: RootGuardIo = {
  stat: (target) => fs.promises.stat(target),
  readFile: (target) => fs.promises.readFile(target, 'utf8'),
  readdir: (target) => fs.promises.readdir(target),
};

export interface VaultLink {
  state: VaultLinkState;
  found: string[];
}

export interface VaultRootGuardOptions {
  platform?: Pick<PlatformAdapter, 'statEntry'>;
  /** Where the vault was before: more places to look for it. */
  previousPaths?: readonly string[];
  io?: Partial<RootGuardIo>;
  timeoutMs?: number;
  /** How long a write waits before it asks a folder that did not answer again. */
  retryDelayMs?: number;
  /** Refuses every write; the folder is still watched for being moved or unplugged. */
  readOnly?: boolean;
  /** Called when the answer differs from the one before, or the folder was replaced by the same vault. */
  onChange?: (link: VaultLink, folderReplaced: boolean) => void;
}

const TIMEOUT_MS = 4000;
const RETRY_DELAY_MS = 700;
const WRITE_ATTEMPTS = 3;
/** A folder with more entries than this is not a place vaults are kept side by side. */
const MAX_SIBLINGS = 1000;

function isNotThere(err: unknown): boolean {
  const { code } = err as NodeJS.ErrnoException;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** Null for a file that holds no id, a damaged one included. */
function parseVaultId(content: string): string | null {
  try {
    const id = (JSON.parse(content) as { vaultId?: unknown } | null)?.vaultId;
    return typeof id === 'string' && isVaultId(id) ? id : null;
  } catch {
    return null;
  }
}

export class VaultRootGuard {
  readonly root: string;
  private baseline: RootBaseline;
  private current: VaultLink = { state: 'ok', found: [] };
  private readonly io: RootGuardIo;
  private running: Promise<VaultLink> | null = null;
  private queued: Promise<VaultLink> | null = null;
  private closed = false;

  /** Takes the folder as it is now for the vault; throws when it does not hold `vaultId`. */
  constructor(
    root: string,
    vaultId: string,
    private readonly options: VaultRootGuardOptions = {},
  ) {
    this.root = path.resolve(root);
    this.io = { ...DEFAULT_IO, ...options.io };
    this.baseline = this.readBaseline(vaultId);
  }

  get vaultId(): string {
    return this.baseline.vaultId;
  }

  get link(): VaultLink {
    return this.current;
  }

  /** No callback after this, not even from a check that still waits for the disk. */
  close(): void {
    this.closed = true;
  }

  /** The user chose this folder, or its identity was just restored. */
  acceptFolder(): void {
    this.baseline = this.readBaseline(this.baseline.vaultId);
    this.apply({ state: 'ok', found: [] }, true);
  }

  /** Asks the disk; no answer in time counts as `paused`. */
  async check(): Promise<VaultLink> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.options.timeoutMs ?? TIMEOUT_MS);
    });
    try {
      const answer = await Promise.race([this.ask(), timeout]);
      // A late answer still counts when it comes; until then nothing is written.
      if (answer === null) this.apply({ state: 'paused', found: [] }, false);
      return answer ?? this.current;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Before a write. A short silence is waited out; anything else refuses in plain words. */
  async assertWritable(): Promise<void> {
    if (this.options.readOnly) throw new ReadOnlyVaultError();
    for (let attempt = 1; ; attempt += 1) {
      const { state } = await this.check();
      if (state === 'ok') return;
      if (state !== 'paused' || attempt === WRITE_ATTEMPTS) throw new VaultLinkError(state);
      await new Promise((resolve) =>
        setTimeout(resolve, this.options.retryDelayMs ?? RETRY_DELAY_MS),
      );
    }
  }

  /**
   * For the small synchronous writes into `.teka`. It accepts only the folder that was opened; a replaced
   * one is refused here and judged by the full check, which can look around without blocking.
   */
  assertWritableSync(): void {
    if (this.options.readOnly) throw new ReadOnlyVaultError();
    if (this.current.state !== 'ok') throw new VaultLinkError(this.current.state);
    const facts = this.gatherSync();
    const decision = decideRoot(this.baseline, facts);
    if (decision.state === 'ok' && decision.change !== 'folder') {
      this.remember(facts);
      return;
    }
    void this.check();
    throw new VaultLinkError(decision.state === 'ok' ? 'paused' : decision.state);
  }

  private readBaseline(vaultId: string): RootBaseline {
    const statePath = vaultStatePath(this.root);
    const { dev, ino } = fs.statSync(this.root);
    const state = fs.statSync(statePath);
    if (parseVaultId(fs.readFileSync(statePath, 'utf8')) !== vaultId) {
      throw new VaultLinkError('unlinked');
    }
    return { vaultId, dev, ino, stateSize: state.size, stateMtimeMs: state.mtimeMs };
  }

  private remember(facts: RootFacts): void {
    if (facts.kind !== 'folder' || facts.state === null) return;
    this.baseline = {
      vaultId: this.baseline.vaultId,
      dev: facts.dev,
      ino: facts.ino,
      stateSize: facts.state.size,
      stateMtimeMs: facts.state.mtimeMs,
    };
  }

  /**
   * A folder that never answers holds one worker thread, not one per question: at most one further
   * question waits behind the running one, and everybody who asks meanwhile shares it. The running one
   * may predate the latest change, so its answer alone is not enough.
   */
  private ask(): Promise<VaultLink> {
    if (!this.running) {
      this.running = this.probe().finally(() => {
        this.running = null;
      });
      return this.running;
    }
    this.queued ??= this.running.then(() => {
      this.queued = null;
      return this.ask();
    });
    return this.queued;
  }

  private async probe(): Promise<VaultLink> {
    const facts = await this.gather();
    const decision = decideRoot(this.baseline, facts);
    if (decision.state === 'ok') {
      this.remember(facts);
      this.apply({ state: 'ok', found: [] }, decision.change === 'folder');
    } else {
      const twins = facts.kind === 'folder' ? facts.twins : undefined;
      const found = twins ?? (decision.state === 'unlinked' ? await this.findElsewhere() : []);
      this.apply({ state: decision.state, found }, false);
    }
    return this.current;
  }

  private apply(next: VaultLink, folderReplaced: boolean): void {
    const before = this.current;
    this.current = next;
    const changed =
      before.state !== next.state || before.found.join('\n') !== next.found.join('\n');
    if ((changed || folderReplaced) && !this.closed) this.options.onChange?.(next, folderReplaced);
  }

  private async gather(): Promise<RootFacts> {
    const statePath = vaultStatePath(this.root);
    try {
      const { dev, ino } = await this.io.stat(this.root);
      const facts: FolderFacts = { kind: 'folder', dev, ino, state: null };
      try {
        const { size, mtimeMs } = await this.io.stat(statePath);
        facts.state = { size, mtimeMs };
      } catch (err) {
        if (!isNotThere(err)) throw err;
        // `vault.json` is also "not there" when the whole folder vanished between the two questions.
        await this.io.stat(this.root);
        return facts;
      }
      if (isUnchanged(this.baseline, facts)) return facts;

      // Reading a file that is only in the cloud would download it, or hang while offline.
      if ((await this.options.platform?.statEntry(statePath))?.isDataless) {
        return { kind: 'no-answer' };
      }
      facts.vaultId = parseVaultId(await this.io.readFile(statePath));
      if (!isSameFolder(this.baseline, facts) && facts.vaultId === this.baseline.vaultId) {
        facts.twins = await this.findElsewhere();
      }
      return facts;
    } catch (err) {
      return { kind: isNotThere(err) ? 'gone' : 'no-answer' };
    }
  }

  private gatherSync(): RootFacts {
    const statePath = vaultStatePath(this.root);
    try {
      const { dev, ino } = fs.statSync(this.root);
      const st = fs.statSync(statePath, { throwIfNoEntry: false });
      const facts: FolderFacts = {
        kind: 'folder',
        dev,
        ino,
        state: st ? { size: st.size, mtimeMs: st.mtimeMs } : null,
      };
      if (st && !isUnchanged(this.baseline, facts)) {
        facts.vaultId = parseVaultId(fs.readFileSync(statePath, 'utf8'));
      }
      return facts;
    } catch (err) {
      return { kind: isNotThere(err) ? 'gone' : 'no-answer' };
    }
  }

  /** Folders with this vault's id at its earlier places and beside them; the folder itself excepted. */
  private async findElsewhere(): Promise<string[]> {
    const places = [this.root, ...(this.options.previousPaths ?? [])];
    const candidates = [...places];
    for (const parent of new Set(places.map((place) => path.dirname(place)))) {
      const names = await this.io.readdir(parent).catch((): string[] => []);
      if (names.length <= MAX_SIBLINGS) {
        candidates.push(...names.map((name) => path.join(parent, name)));
      }
    }
    // By inode: one folder may be reached by two names (a link, or another spelling).
    const seen = new Set<string>();
    const own = await this.io.stat(this.root).catch(() => null);
    if (own) seen.add(`${own.dev}:${own.ino}`);
    const found: string[] = [];
    for (const candidate of candidates) {
      try {
        const statePath = vaultStatePath(candidate);
        if ((await this.options.platform?.statEntry(statePath))?.isDataless) continue;
        if (parseVaultId(await this.io.readFile(statePath)) !== this.baseline.vaultId) continue;
        const { dev, ino } = await this.io.stat(candidate);
        if (seen.has(`${dev}:${ino}`)) continue;
        seen.add(`${dev}:${ino}`);
        found.push(candidate);
      } catch {
        // No vault, or not readable now: nothing to offer from here.
      }
    }
    return found;
  }
}

/**
 * A guard for work that runs without an open vault. Null for a folder that never became a vault; one
 * whose `vault.json` is there but cannot be read is refused.
 */
export function guardVaultFolder(
  vaultRoot: string,
  options: VaultRootGuardOptions = {},
): VaultRootGuard | null {
  const vaultId = readVaultId(vaultRoot);
  if (vaultId) return new VaultRootGuard(vaultRoot, vaultId, options);
  try {
    fs.accessSync(vaultStatePath(vaultRoot), fs.constants.R_OK);
  } catch (err) {
    if (!isNotThere(err)) throw new VaultLinkError('paused');
  }
  return null;
}

/**
 * Creates `dir` inside the vault, never the vault folder itself: a recursive `mkdir` would bring back an
 * empty vault at the path the user has just moved it away from.
 */
export function ensureDirInVault(vaultRoot: string, dir: string): void {
  const root = path.resolve(vaultRoot);
  // Null for the vault folder itself too, which may be spelled NFC here and NFD on disk.
  const target = resolveVaultPath(root, path.resolve(dir));
  if (target === null && toNfc(path.resolve(dir)) !== toNfc(root)) {
    throw new Error(`${dir} is outside the vault.`);
  }
  if (!fs.existsSync(root)) throw new VaultLinkError('unlinked');
  let current = root;
  for (const part of path.relative(root, target ?? root).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (fs.existsSync(current)) continue;
    try {
      fs.mkdirSync(current);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}
