import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { canonicalizeTitleImportPayload } from '../../shared/title-languages';
import { isJpegBuffer, selectLargestJpeg } from '../imaging/jpeg-dimensions';
import { metadataWriteStrategy } from '../scanner/classify';
import {
  ALL_TEKA_PROPERTIES,
  assertWritableMetadataPath,
} from './namespace';

const execFileAsync = promisify(execFile);

/**
 * Tags that can carry a useful preview, in the order worth paying two ExifTool spawns for.
 * `JpgFromRaw` is the full-size camera JPEG on Sony, Nikon and several others; `PreviewImage` is
 * full-size only on some bodies (Fujifilm) and a screen preview on others — which is why the result
 * is chosen by measured area rather than by which tag answered first.
 */
const EMBEDDED_PREVIEW_TAGS_PRIMARY = ['-JpgFromRaw', '-PreviewImage'] as const;
/** Only consulted when the primary pair yields nothing parseable. */
const EMBEDDED_PREVIEW_TAGS_FALLBACK = ['-OtherImage', '-ThumbnailImage'] as const;


export type RawTagRecord = Record<string, unknown>;

export class ExifToolConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExifToolConfigError';
  }
}

export interface ExifToolRunResult {
  stdout: string;
  stderr: string;
  warnings: string[];
  errors: string[];
}

export interface ExifToolValidationResult {
  valid: boolean;
  warnings: string[];
  errors: string[];
  raw: RawTagRecord;
}

export interface WriteStagingOptions {
  stampIptcDigest?: boolean;
  strictWarnings?: boolean;
}

/**
 * Abstract ExifTool backend interface so Milestone 6 can swap in a bundled
 * relocatable Perl + ExifTool inside Electron app resources without changing core logic.
 */
export interface ExifToolEngine {
  getVersion(): Promise<string>;
  verifyConfigLoaded(): Promise<void>;
  validateFile(filePath: string): Promise<ExifToolValidationResult>;
  verifyWrittenFile(filePath: string): Promise<ExifToolValidationResult>;
  extractEmbeddedPreview(rawFsPath: string): Promise<Buffer | null>;
  readRawTags(filePath: string): Promise<RawTagRecord>;
  readRawTagsBatch(filePaths: string[]): Promise<Map<string, RawTagRecord>>;
  writeMetadataToStaging(
    sourcePath: string,
    stagingOutputPath: string,
    args: string[],
    jsonImportPayload?: Record<string, unknown>,
    options?: WriteStagingOptions,
  ): Promise<ExifToolRunResult>;
  close(): Promise<void>;
}

export interface PersistentExifToolOptions {
  perlPath?: string;
  exiftoolPath?: string;
  configPath?: string;
  resourcesPath?: string;
  maxWorkers?: number;
  commandTimeoutMs?: number;
}

const DEFAULT_COMMAND_TIMEOUT_MS = 60_000;

function isReadableFile(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.R_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolves ExifTool >= 13.64, Perl, and `teka.config` in strict priority order:
 *   1. Explicit constructor overrides or TEKA_PERL_PATH / TEKA_EXIFTOOL_PATH / TEKA_EXIFTOOL_CONFIG env vars
 *   2. Packaged app resources (`<resourcesPath>/perl/bin/perl` + `<resourcesPath>/exiftool/exiftool` + `<resourcesPath>/exiftool/teka.config`)
 *   3. Development vendored package (`node_modules/exiftool-vendored.pl/bin/exiftool` + `packaging/teka.config` + system perl)
 */
export function resolveExifToolPaths(options: PersistentExifToolOptions = {}): {
  perlPath: string;
  exiftoolPath: string;
  configPath: string;
} {
  const procResources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const resourcesBase =
    options.resourcesPath ??
    process.env.TEKA_RESOURCES_PATH ??
    (typeof procResources === 'string' ? procResources : undefined);

  let perlPath = options.perlPath ?? process.env.TEKA_PERL_PATH;
  let exiftoolPath = options.exiftoolPath ?? process.env.TEKA_EXIFTOOL_PATH;
  const explicitConfigPath = options.configPath ?? process.env.TEKA_EXIFTOOL_CONFIG;

  if (resourcesBase) {
    const bundledPerl = path.join(resourcesBase, 'perl', 'bin', 'perl');
    const bundledExif = path.join(resourcesBase, 'exiftool', 'exiftool');
    if (!perlPath && fs.existsSync(bundledPerl)) {
      perlPath = bundledPerl;
    }
    if (!exiftoolPath && fs.existsSync(bundledExif)) {
      exiftoolPath = bundledExif;
    }
  }

  const finalPerl = perlPath ?? 'perl';
  const candidateBases = [
    process.cwd(),
    path.resolve(__dirname, '..', '..', '..'),
    path.resolve(__dirname, '..', '..'),
  ];

  let resolvedExiftool = exiftoolPath;
  if (!resolvedExiftool) {
    for (const base of candidateBases) {
      const candidate = path.join(base, 'node_modules', 'exiftool-vendored.pl', 'bin', 'exiftool');
      if (fs.existsSync(candidate)) {
        resolvedExiftool = candidate;
        break;
      }
    }
  }

  if (!resolvedExiftool) {
    throw new Error('Could not locate vendored ExifTool script (exiftool-vendored.pl/bin/exiftool).');
  }

  let resolvedConfig: string | null = null;
  if (explicitConfigPath !== undefined) {
    if (!explicitConfigPath || !isReadableFile(explicitConfigPath)) {
      throw new ExifToolConfigError(
        `Specified ExifTool config file is missing or unreadable: ${explicitConfigPath || '(empty)'}`,
      );
    }
    resolvedConfig = explicitConfigPath;
  } else {
    if (resourcesBase) {
      const bundledConfig = path.join(resourcesBase, 'exiftool', 'teka.config');
      if (isReadableFile(bundledConfig)) {
        resolvedConfig = bundledConfig;
      }
    }
    if (!resolvedConfig) {
      for (const base of candidateBases) {
        const candidate = path.join(base, 'packaging', 'teka.config');
        if (isReadableFile(candidate)) {
          resolvedConfig = candidate;
          break;
        }
      }
    }
  }

  if (!resolvedConfig) {
    throw new ExifToolConfigError(
      'Could not locate readable packaging/teka.config for XMP-teka namespace registration.',
    );
  }

  return { perlPath: finalPerl, exiftoolPath: resolvedExiftool, configPath: resolvedConfig };
}

function parseStderrLines(stderrText: string): { warnings: string[]; errors: string[] } {
  const warnings: string[] = [];
  const errors: string[] = [];
  for (const rawLine of stderrText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^Error\b/i.test(line)) {
      errors.push(line);
    } else if (/^Warning\b/i.test(line) || /\[Minor\]/i.test(line)) {
      warnings.push(line);
    }
  }
  return { warnings, errors };
}

function toStringList(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .map((item) => (typeof item === 'string' ? item.trim() : String(item ?? '').trim()))
      .filter((s) => s.length > 0);
  }
  if (typeof val === 'string' && val.trim().length > 0) {
    return [val.trim()];
  }
  return [];
}

/**
 * Retries transient filesystem errors (`EPERM` / `EBUSY`) caused by sync clients
 * such as Google Drive for Desktop holding a file open briefly.
 */
export async function retryOnTransientFsError<T>(
  fn: () => Promise<T>,
  options: {
    delaysMs?: readonly number[];
    onRetry?: (attempt: number, code: string, delayMs: number) => void;
  } = {},
): Promise<T> {
  const delaysMs = options.delaysMs ?? [50, 150, 400, 1000, 2000];
  let attempt = 0;

  while (true) {
    try {
      return await fn();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      const isTransient = code === 'EPERM' || code === 'EBUSY';
      if (!isTransient || attempt >= delaysMs.length) {
        throw err;
      }
      const delayMs = delaysMs[attempt];
      attempt += 1;
      options.onRetry?.(attempt, code, delayMs);
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/** True when a value cannot travel as one line of the `-@ -` argfile. */
export function hasArgfileUnsafeChar(value: string): boolean {
  return value.includes('\n') || value.includes('\r') || value.includes('\0');
}

export class ExifToolArgumentError extends Error {
  constructor(arg: string) {
    super(`Refusing ExifTool argument containing a line break or NUL: ${JSON.stringify(arg)}`);
    this.name = 'ExifToolArgumentError';
  }
}

/** The argfile has no escaping: a line break inside one argument starts another argument. */
function findUnsafeArgument(args: readonly string[]): ExifToolArgumentError | null {
  const unsafe = args.find(hasArgfileUnsafeChar);
  return unsafe === undefined ? null : new ExifToolArgumentError(unsafe);
}

interface PendingTask {
  args: string[];
  resolve: (result: ExifToolRunResult) => void;
  reject: (err: Error) => void;
}

class StayOpenWorker {
  private readonly proc: ChildProcessWithoutNullStreams;
  private readonly commandTimeoutMs: number;
  private stdoutBuf = '';
  private stderrBuf = '';
  private busy = false;
  private closed = false;
  private fatalError: Error | null = null;
  private commandTimer: ReturnType<typeof setTimeout> | null = null;
  private hasRunFirstCommand = false;
  private verified = false;
  private verifyPromise: Promise<void> | null = null;
  private currentSeq = 0;
  private currentResolve: ((res: ExifToolRunResult) => void) | null = null;
  private currentReject: ((err: Error) => void) | null = null;

  constructor(
    perlPath: string,
    exiftoolPath: string,
    configPath: string,
    commandTimeoutMs: number,
  ) {
    this.commandTimeoutMs = commandTimeoutMs;
    // Strictly spawn without shell; -config MUST precede -stay_open so ExifTool loads it in BEGIN
    this.proc = spawn(
      perlPath,
      [exiftoolPath, '-config', configPath, '-stay_open', 'True', '-@', '-'],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );

    this.proc.stdout.setEncoding('utf8');
    this.proc.stderr.setEncoding('utf8');

    this.proc.stdout.on('data', (chunk: string) => {
      this.stdoutBuf += chunk;
      this.checkReady();
    });

    this.proc.stderr.on('data', (chunk: string) => {
      this.stderrBuf += chunk;
    });

    this.proc.on('error', (err: Error) => {
      this.failWorker(
        new Error(`ExifTool worker failed to start or run: ${err.message}`, { cause: err }),
      );
    });

    this.proc.stdin.on('error', (err: Error) => {
      this.failWorker(new Error(`ExifTool worker stdin error: ${err.message}`, { cause: err }));
    });

    this.proc.on('exit', (code, signal) => {
      if (this.closed) {
        this.clearCommandTimer();
        return;
      }
      this.failWorker(
        new Error(
          `ExifTool worker exited unexpectedly (code ${code}${signal ? `, signal ${signal}` : ''}): ${this.stderrBuf}`,
        ),
      );
    });
  }

  private clearCommandTimer(): void {
    if (this.commandTimer !== null) {
      clearTimeout(this.commandTimer);
      this.commandTimer = null;
    }
  }

  private failWorker(err: Error): void {
    this.clearCommandTimer();
    const wasClosed = this.closed;
    this.closed = true;
    this.busy = false;
    this.fatalError ??= err;
    if (this.currentReject) {
      const rej = this.currentReject;
      this.currentReject = null;
      this.currentResolve = null;
      rej(err);
    }
    if (!wasClosed) {
      try {
        this.proc.stdin.destroy();
      } catch {
        // ignore broken pipe
      }
      if (this.proc.exitCode === null && !this.proc.killed) {
        try {
          this.proc.kill('SIGKILL');
        } catch {
          // ignore process already gone
        }
      }
    }
  }

  isIdle(): boolean {
    return !this.busy && !this.closed;
  }

  isVerified(): boolean {
    return this.verified;
  }

  isClosed(): boolean {
    return this.closed;
  }

  async ensureVerified(): Promise<void> {
    if (this.verified) return;
    if (!this.verifyPromise) {
      this.verifyPromise = this.verifyConfigLoaded();
    }
    return this.verifyPromise;
  }

  private async verifyConfigLoaded(): Promise<void> {
    const res = await this.runStructured(['-listw', '-XMP-teka:All']);
    if (res.stderr.trim().length > 0) {
      await this.close();
      throw new ExifToolConfigError(
        `ExifTool config startup error/warning with teka.config: ${res.stderr.trim()}`,
      );
    }

    const tokenSet = new Set(
      res.stdout
        .replace(/^Writable\s+XMP-teka\s+tags:\s*/i, '')
        .split(/\s+/)
        .map((t) => t.trim())
        .filter(Boolean),
    );
    const missing = ALL_TEKA_PROPERTIES.filter((prop) => !tokenSet.has(prop));
    if (missing.length > 0) {
      await this.close();
      throw new ExifToolConfigError(
        `ExifTool failed to register XMP-teka properties from teka.config (missing: ${missing.join(', ')})`,
      );
    }

    this.verified = true;
  }

  runStructured(args: string[]): Promise<ExifToolRunResult> {
    if (this.closed) {
      return Promise.reject(this.fatalError ?? new Error('ExifTool worker is closed'));
    }
    const unsafe = findUnsafeArgument(args);
    if (unsafe) return Promise.reject(unsafe);
    this.busy = true;
    this.stdoutBuf = '';
    // Preserve any config startup warnings in stderrBuf for the very first command
    if (this.hasRunFirstCommand) {
      this.stderrBuf = '';
    }
    this.hasRunFirstCommand = true;
    const seq = ++this.currentSeq;

    return new Promise<ExifToolRunResult>((resolve, reject) => {
      this.currentResolve = resolve;
      this.currentReject = reject;

      this.commandTimer = setTimeout(() => {
        this.failWorker(new Error(`ExifTool command timed out after ${this.commandTimeoutMs}ms`));
      }, this.commandTimeoutMs);

      const lines = [...args, `-execute${seq}`, ''].join('\n');
      try {
        this.proc.stdin.write(lines, 'utf8', (err) => {
          if (err) {
            this.failWorker(
              new Error(`ExifTool worker stdin write failed: ${err.message}`, { cause: err }),
            );
          }
        });
      } catch (err) {
        this.failWorker(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private checkReady(): void {
    const marker = `{ready${this.currentSeq}}`;
    const idx = this.stdoutBuf.indexOf(marker);
    if (idx === -1) return;

    this.clearCommandTimer();
    const output = this.stdoutBuf.slice(0, idx).trim();
    const errText = this.stderrBuf.trim();
    this.stdoutBuf = this.stdoutBuf.slice(idx + marker.length).replace(/^\r?\n/, '');
    this.stderrBuf = '';
    this.busy = false;

    const resolve = this.currentResolve;
    const reject = this.currentReject;
    this.currentResolve = null;
    this.currentReject = null;

    const { warnings, errors } = parseStderrLines(errText);

    if (errText && /error:/i.test(errText) && !output) {
      reject?.(new Error(errText));
    } else {
      resolve?.({
        stdout: output,
        stderr: errText,
        warnings,
        errors,
      });
    }
  }

  async close(): Promise<void> {
    this.clearCommandTimer();
    if (this.currentReject) {
      const rej = this.currentReject;
      this.currentReject = null;
      this.currentResolve = null;
      rej(new Error('ExifTool worker closed'));
    }
    if (this.closed) return;
    this.closed = true;
    try {
      this.proc.stdin.write('-stay_open\nFalse\n', 'utf8');
      this.proc.stdin.end();
    } catch {
      // ignore broken pipe
    }
    if (this.proc.exitCode !== null || this.proc.pid === undefined) {
      return;
    }
    await new Promise<void>((resolve) => {
      const cleanup = (): void => {
        clearTimeout(timer);
        this.proc.off('exit', onDone);
        this.proc.off('error', onDone);
        resolve();
      };
      const onDone = (): void => cleanup();
      const timer = setTimeout(() => {
        try {
          this.proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        cleanup();
      }, 2000);
      this.proc.once('exit', onDone);
      this.proc.once('error', onDone);
    });
  }
}

/**
 * Persistent -stay_open ExifTool worker pool (>= 13.64).
 * - Never invokes a shell.
 * - Always loads `packaging/teka.config` via `-config` and verifies registration on boot.
 * - Never runs `-overwrite_original` inside user archive folders.
 * - Strictly refuses metadata writes to proprietary camera RAW files.
 */
export class PersistentExifToolEngine implements ExifToolEngine {
  private readonly perlPath: string;
  private readonly exiftoolPath: string;
  private readonly configPath: string;
  private readonly maxWorkers: number;
  private readonly commandTimeoutMs: number;
  private readonly workers: StayOpenWorker[] = [];
  private readonly queue: PendingTask[] = [];
  private closed = false;

  constructor(options: PersistentExifToolOptions = {}) {
    const resolved = resolveExifToolPaths(options);
    this.perlPath = resolved.perlPath;
    this.exiftoolPath = resolved.exiftoolPath;
    this.configPath = resolved.configPath;
    this.maxWorkers = Math.max(1, options.maxWorkers ?? 2);
    this.commandTimeoutMs = Math.max(1, options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS);
  }

  private dispatchStructured(args: string[]): Promise<ExifToolRunResult> {
    if (this.closed) {
      return Promise.reject(new Error('PersistentExifToolEngine is closed'));
    }
    // Refuse before a worker is spawned or verified; runStructured repeats the check at the pipe.
    const unsafe = findUnsafeArgument(args);
    if (unsafe) return Promise.reject(unsafe);

    return new Promise<ExifToolRunResult>((resolve, reject) => {
      this.queue.push({ args, resolve, reject });
      this.pump();
    });
  }

  private removeWorker(worker: StayOpenWorker): void {
    const idx = this.workers.indexOf(worker);
    if (idx !== -1) {
      this.workers.splice(idx, 1);
    }
  }

  private pump(): void {
    // A worker that dies while idle has no failing task to remove it; left in the pool it would
    // hold a slot forever and, with every slot dead, queued commands would never run.
    for (const worker of this.workers.filter((w) => w.isClosed())) this.removeWorker(worker);

    while (this.queue.length > 0) {
      let worker = this.workers.find((w) => w.isIdle());
      if (!worker && this.workers.length < this.maxWorkers) {
        worker = new StayOpenWorker(
          this.perlPath,
          this.exiftoolPath,
          this.configPath,
          this.commandTimeoutMs,
        );
        this.workers.push(worker);
      }
      if (!worker) return;

      const task = this.queue.shift()!;
      const activeWorker = worker;

      const runTask = activeWorker.isVerified()
        ? activeWorker.runStructured(task.args)
        : activeWorker.ensureVerified().then(() => activeWorker.runStructured(task.args));

      runTask
        .then(task.resolve, (err: Error) => {
          if (!activeWorker.isVerified() || activeWorker.isClosed()) {
            this.removeWorker(activeWorker);
          }
          task.reject(err);
        })
        .finally(() => this.pump());
    }
  }

  async verifyConfigLoaded(): Promise<void> {
    await this.dispatchStructured(['-ver']);
  }

  async getVersion(): Promise<string> {
    const res = await this.dispatchStructured(['-ver']);
    return res.stdout.trim();
  }

  async validateFile(filePath: string): Promise<ExifToolValidationResult> {
    const res = await this.dispatchStructured([
      '-j',
      '-G1',
      '-validate',
      '-warning',
      '-error',
      '-a',
      '-charset',
      'utf8',
      '-charset',
      'filename=utf8',
      '-charset',
      'iptc=UTF8',
      filePath,
    ]);

    let raw: RawTagRecord = {};
    if (res.stdout) {
      const parsed = JSON.parse(res.stdout) as RawTagRecord[];
      raw = parsed[0] ?? {};
    }

    const warnings = [...res.warnings, ...toStringList(raw['ExifTool:Warning'])];
    const errors = [...res.errors, ...toStringList(raw['ExifTool:Error'])];

    return {
      valid: errors.length === 0,
      warnings,
      errors,
      raw,
    };
  }

  async verifyWrittenFile(filePath: string): Promise<ExifToolValidationResult> {
    const res = await this.dispatchStructured([
      '-j',
      '-G1',
      '-struct',
      '-validate',
      '-warning',
      '-error',
      '-a',
      '-charset',
      'utf8',
      '-charset',
      'filename=utf8',
      '-charset',
      'iptc=UTF8',
      '-Photoshop:IPTCDigest',
      '-CurrentIPTCDigest',
      '-XMP:All',
      '-IPTC:All',
      filePath,
    ]);

    let raw: RawTagRecord = {};
    if (res.stdout) {
      const parsed = JSON.parse(res.stdout) as RawTagRecord[];
      raw = parsed[0] ?? {};
    }

    const warnings = [...res.warnings, ...toStringList(raw['ExifTool:Warning'])];
    const errors = [...res.errors, ...toStringList(raw['ExifTool:Error'])];

    return {
      valid: errors.length === 0,
      warnings,
      errors,
      raw,
    };
  }

  /**
   * Extract an embedded JPEG preview from a RAW file using ExifTool
   * (`-b -JpgFromRaw` / `-b -PreviewImage`, then the smaller-candidate tags). Never mutates the RAW file.
   *
   * The choice is made by measured pixel area, not by tag order: tag semantics differ per body, and
   * `PreviewImage` is a screen-sized preview on several cameras (Sony ARW 1616×1080, Nikon NEF 640×424)
   * while `JpgFromRaw` holds the full-size camera JPEG. Returning the first tag that answers shipped a
   * 640 px thumbnail into an 1800 px loupe.
   */
  async extractEmbeddedPreview(rawFsPath: string): Promise<Buffer | null> {
    if (this.closed) return null;

    const primary: Array<Buffer | null> = [];
    for (const tag of EMBEDDED_PREVIEW_TAGS_PRIMARY) {
      primary.push(await this.readPreviewTag(rawFsPath, tag));
    }
    const best = selectLargestJpeg(primary);
    if (best) return best;

    const fallback: Array<Buffer | null> = [];
    for (const tag of EMBEDDED_PREVIEW_TAGS_FALLBACK) {
      fallback.push(await this.readPreviewTag(rawFsPath, tag));
    }
    return selectLargestJpeg(fallback);
  }

  /** One `-b <tag>` read. Returns `null` for an absent tag, a non-JPEG payload or a failed call. */
  private async readPreviewTag(rawFsPath: string, tag: string): Promise<Buffer | null> {
    try {
      const { stdout } = await execFileAsync(
        this.perlPath,
        [this.exiftoolPath, '-b', tag, rawFsPath],
        {
          encoding: 'buffer',
          maxBuffer: 25 * 1024 * 1024,
          timeout: this.commandTimeoutMs,
        },
      );
      if (Buffer.isBuffer(stdout) && stdout.length > 100 && isJpegBuffer(stdout)) {
        return stdout;
      }
    } catch {
      // Absent tag, unreadable payload, or a non-JPEG container preview (CR3 stores a CISZ box).
    }
    return null;
  }

  async readRawTags(filePath: string): Promise<RawTagRecord> {
    const res = await this.dispatchStructured([
      '-j',
      '-G1',
      '-struct',
      '-charset',
      'utf8',
      '-charset',
      'filename=utf8',
      '-charset',
      'iptc=UTF8',
      filePath,
    ]);
    if (!res.stdout) return {};
    const parsed = JSON.parse(res.stdout) as RawTagRecord[];
    return parsed[0] ?? {};
  }

  async readRawTagsBatch(
    filePaths: string[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<Map<string, RawTagRecord>> {
    const result = new Map<string, RawTagRecord>();
    if (filePaths.length === 0) return result;

    // Batch in chunks of 40 files by default, or smaller slices when reporting progress
    const chunkSize = onProgress
      ? Math.min(20, Math.max(1, Math.ceil(filePaths.length / 10)))
      : 40;
    let processed = 0;

    for (let i = 0; i < filePaths.length; i += chunkSize) {
      const chunk = filePaths.slice(i, i + chunkSize);
      try {
        const res = await this.dispatchStructured([
          '-j',
          '-G1',
          '-struct',
          '-charset',
          'utf8',
          '-charset',
          'filename=utf8',
          '-charset',
          'iptc=UTF8',
          ...chunk,
        ]);
        if (res.stdout) {
          const parsed = JSON.parse(res.stdout) as RawTagRecord[];
          for (const item of parsed) {
            const sf = typeof item.SourceFile === 'string' ? item.SourceFile : null;
            if (sf) {
              result.set(path.resolve(sf), item);
            }
          }
        }
        processed = Math.min(filePaths.length, i + chunk.length);
        onProgress?.(processed, filePaths.length);
      } catch (err) {
        if (err instanceof ExifToolConfigError) {
          throw err;
        }
        // Fallback per-file if one file in the chunk is unreadable
        for (const fp of chunk) {
          try {
            const single = await this.readRawTags(fp);
            result.set(path.resolve(fp), single);
          } catch (singleErr) {
            if (singleErr instanceof ExifToolConfigError) {
              throw singleErr;
            }
            // ignore corrupt file during scan
          } finally {
            processed = Math.min(filePaths.length, processed + 1);
            onProgress?.(processed, filePaths.length);
          }
        }
      }
    }
    return result;
  }

  /**
   * Writes metadata ONLY to a local staging output path using `-o <stagingOutputPath>`.
   * Never modifies `sourcePath` in place, never passes `-P`, and strictly blocks proprietary RAW formats.
   */
  async writeMetadataToStaging(
    sourcePath: string,
    stagingOutputPath: string,
    args: string[],
    jsonImportPayload?: Record<string, unknown>,
    options: WriteStagingOptions = {},
  ): Promise<ExifToolRunResult> {
    assertWritableMetadataPath(sourcePath);
    const ext = path.extname(sourcePath).toLowerCase();
    if (metadataWriteStrategy(ext) !== 'embedded') {
      throw new Error(
        `Refusing to write embedded metadata into index-only container (${ext}): ${path.basename(sourcePath)}. Metadata is kept in the vault index instead.`,
      );
    }

    await fs.promises.mkdir(path.dirname(stagingOutputPath), { recursive: true });
    await fs.promises.rm(stagingOutputPath, { force: true });

    let jsonArgFile: string | null = null;
    try {
      const fullArgs: string[] = [
        '-codedcharacterset=utf8',
        '-charset',
        'utf8',
        '-charset',
        'filename=utf8',
        '-charset',
        'iptc=UTF8',
        '-IPTC:CodedCharacterSet=UTF8',
        '-api',
        'NoDups',
      ];

      fullArgs.push(...args);

      if (jsonImportPayload) {
        jsonArgFile = path.join(
          os.tmpdir(),
          `teka-xmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
        );
        // A bare `XMP-dc:Title` import would delete every other language member. The plan keeps
        // that key for its readers; ExifTool gets the x-default alias instead.
        const payloadWithSource = [
          { SourceFile: sourcePath, ...canonicalizeTitleImportPayload(jsonImportPayload) },
        ];
        await fs.promises.writeFile(jsonArgFile, JSON.stringify(payloadWithSource), 'utf8');
        fullArgs.push(`-json=${jsonArgFile}`);
      }

      const alreadyStampsDigest = fullArgs.some((a) => /^-Photoshop:IPTCDigest=new$/i.test(a));
      if (options.stampIptcDigest !== false && !alreadyStampsDigest) {
        fullArgs.push('-Photoshop:IPTCDigest=new');
      }

      fullArgs.push('-o', stagingOutputPath, sourcePath);

      const res = await this.dispatchStructured(fullArgs);
      if (options.strictWarnings) {
        const actionableWarnings = res.warnings.filter(
          (w) => !/creating non-standard iptc in png/i.test(w),
        );
        if (actionableWarnings.length > 0) {
          await fs.promises.rm(stagingOutputPath, { force: true }).catch(() => undefined);
          throw new Error(
            `ExifTool emitted warnings during strict metadata write: ${actionableWarnings.join('; ')}`,
          );
        }
      }

      if (!fs.existsSync(stagingOutputPath)) {
        throw new Error(
          `ExifTool did not produce staged output (${stagingOutputPath}): ${res.stdout} ${res.stderr}`.trim(),
        );
      }

      return res;
    } finally {
      if (jsonArgFile) {
        await fs.promises.rm(jsonArgFile, { force: true }).catch(() => undefined);
      }
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const queued = this.queue.splice(0, this.queue.length);
    for (const task of queued) {
      task.reject(new Error('PersistentExifToolEngine is closed'));
    }
    await Promise.all(this.workers.map((w) => w.close()));
    this.workers.length = 0;
  }
}

/** Backwards-compatible alias for Milestone 1 callers */
export { PersistentExifToolEngine as VendoredExifToolEngine };
