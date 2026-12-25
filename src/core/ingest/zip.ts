import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const JUNK_BASENAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

export interface ZipExtractionResult {
  zipPath: string;
  fingerprint: string;
  stagingDir: string;
  deliveryRoot: string;
  detectedRootName: string;
  reusedCache: boolean;
}

export interface ZipExtractProgress {
  done: number;
  total: number;
}

export interface ExtractZipOptions {
  platform?: NodeJS.Platform;
  onProgress?: (progress: ZipExtractProgress) => void;
}

export function hasZipMagicBytes(buf: Uint8Array): boolean {
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) return false;
  return (
    (buf[2] === 0x03 && buf[3] === 0x04) ||
    (buf[2] === 0x05 && buf[3] === 0x06) ||
    (buf[2] === 0x07 && buf[3] === 0x08)
  );
}

/**
 * Reads the first 4 bytes of `filePath` and verifies a ZIP signature (`PK\x03\x04`, `PK\x05\x06`,
 * or `PK\x07\x08`). Lets filesystem read errors propagate to distinguish unreadable files.
 */
export function isZipFileByMagic(filePath: string): boolean {
  const header = Buffer.alloc(4);
  const fd = fs.openSync(filePath, 'r');
  try {
    const bytesRead = fs.readSync(fd, header, 0, 4, 0);
    return bytesRead === 4 && hasZipMagicBytes(header);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Lists the archive's entry names without extracting anything. Used by the source probe to spot a
 * vault marker in the archive's root before a single byte is written to the cache.
 */
export async function listZipEntries(zipPathRaw: string): Promise<string[]> {
  const res = await execFileAsync('unzip', ['-Z1', path.resolve(zipPathRaw)], {
    maxBuffer: 32 * 1024 * 1024,
  });
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function isZipJunkName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === '__macosx') return true;
  if (JUNK_BASENAMES.has(lower)) return true;
  if (name.startsWith('._')) return true;
  return false;
}

/**
 * Validates that a ZIP archive entry path cannot escape `stagingDir`.
 * Rejects absolute POSIX/Windows paths and any `..` path traversal segment.
 */
export function validateZipEntryPath(entryPath: string, stagingDir: string): void {
  const trimmed = entryPath.trim();
  if (!trimmed) return;

  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error(`Unsafe ZIP entry path (absolute path rejected): "${entryPath}"`);
  }

  const segments = trimmed.split(/[/\\]+/);
  if (segments.some((seg) => seg === '..')) {
    throw new Error(`Unsafe ZIP entry path (directory traversal rejected): "${entryPath}"`);
  }

  const resolvedStaging = path.resolve(stagingDir);
  const resolvedEntry = path.resolve(resolvedStaging, trimmed);
  const stagingPrefix = resolvedStaging.endsWith(path.sep)
    ? resolvedStaging
    : `${resolvedStaging}${path.sep}`;

  if (resolvedEntry !== resolvedStaging && !resolvedEntry.startsWith(stagingPrefix)) {
    throw new Error(`Unsafe ZIP entry path (escapes staging directory): "${entryPath}"`);
  }
}

export function computeZipFingerprint(zipPath: string, size: number, mtimeMs: number): string {
  const resolved = path.resolve(zipPath);
  return crypto
    .createHash('sha256')
    .update(`${resolved}\0${size}\0${Math.trunc(mtimeMs)}`, 'utf8')
    .digest('hex')
    .slice(0, 16);
}

async function pruneJunkAndSymlinks(dir: string): Promise<void> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (isZipJunkName(entry.name) || entry.isSymbolicLink()) {
      await fs.promises.rm(full, { recursive: true, force: true });
      continue;
    }
    if (entry.isDirectory()) {
      await pruneJunkAndSymlinks(full);
    }
  }
}

async function detectDeliveryRoot(
  stagingDir: string,
  zipPath: string,
): Promise<{ deliveryRoot: string; detectedRootName: string }> {
  const entries = await fs.promises.readdir(stagingDir, { withFileTypes: true });
  const visible = entries.filter((e) => !isZipJunkName(e.name) && !e.isSymbolicLink());

  if (visible.length === 1 && visible[0].isDirectory()) {
    return {
      deliveryRoot: path.join(stagingDir, visible[0].name),
      detectedRootName: visible[0].name,
    };
  }

  const zipBase = path.basename(zipPath, path.extname(zipPath)) || path.basename(zipPath);
  return {
    deliveryRoot: stagingDir,
    detectedRootName: zipBase,
  };
}

function formatUnzipError(err: unknown, fallback: string): Error {
  const e = err as { code?: string | number; stderr?: string; message?: string };
  if (e?.code === 'ENOENT') {
    return new Error('The "unzip" command is not available on this system.');
  }
  const detail = (e?.stderr || e?.message || '').trim();
  return new Error(detail ? `${fallback}: ${detail}` : fallback);
}

function readCachedEntryCount(readyMarker: string): number {
  try {
    const parsed = JSON.parse(fs.readFileSync(readyMarker, 'utf8')) as { entryCount?: unknown };
    return typeof parsed.entryCount === 'number' &&
      Number.isInteger(parsed.entryCount) &&
      parsed.entryCount > 0
      ? parsed.entryCount
      : 0;
  } catch {
    return 0;
  }
}

const UNZIP_ENTRY_LINE = /^\s*(?:creating|inflating|extracting|linking):/i;
const MAX_STDERR_BYTES = 64 * 1024;

function runUnzipWithProgress(
  zipPath: string,
  stagingDir: string,
  totalEntries: number,
  onProgress?: (progress: ZipExtractProgress) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn('unzip', ['-o', zipPath, '-d', stagingDir], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const everyItem = totalEntries <= 50;
    let extracted = 0;
    let lastEmitted = 0;
    let lastEmittedAt = Date.now();
    let stdoutRemainder = '';
    let stderrText = '';

    const handleLine = (line: string): void => {
      if (!UNZIP_ENTRY_LINE.test(line)) return;
      extracted = Math.min(totalEntries, extracted + 1);
      if (!onProgress) return;
      const now = Date.now();
      if (everyItem || extracted === totalEntries || now - lastEmittedAt >= 50) {
        lastEmittedAt = now;
        lastEmitted = extracted;
        onProgress({ done: extracted, total: totalEntries });
      }
    };

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      stdoutRemainder += chunk;
      const lines = stdoutRemainder.split(/\r?\n/);
      stdoutRemainder = lines.pop() ?? '';
      for (const line of lines) {
        handleLine(line);
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk: string) => {
      if (stderrText.length < MAX_STDERR_BYTES) {
        stderrText += chunk.slice(0, MAX_STDERR_BYTES - stderrText.length);
      }
    });

    proc.on('error', (err) => {
      reject(err);
    });

    proc.on('close', (code) => {
      if (stdoutRemainder) {
        handleLine(stdoutRemainder);
        stdoutRemainder = '';
      }
      if (code !== 0) {
        const err = new Error(stderrText.trim() || `unzip exited with code ${String(code)}`) as Error & {
          code?: number | null;
          stderr?: string;
        };
        err.code = code;
        err.stderr = stderrText;
        reject(err);
        return;
      }
      if (onProgress && lastEmitted < totalEntries) {
        onProgress({ done: totalEntries, total: totalEntries });
      }
      resolve();
    });
  });
}

/**
 * Extracts a read-only `.zip` delivery into `<cacheBaseDir>/ingest/<sha256(zipPath+size+mtime)[:16]>/staging`.
 * - Never modifies the source `.zip` file and never extracts inside the zip's folder or vault.
 * - Reuses an existing completed extraction when the fingerprint matches.
 * - Rejects absolute paths and `..` traversal entries before extracting anything.
 * - Ignores macOS/Windows archive junk (`__MACOSX/`, `.DS_Store`, `._*`, `Thumbs.db`, `desktop.ini`).
 * - If extraction yields exactly one top-level folder, returns that folder as `deliveryRoot`.
 */
export async function extractZipSource(
  zipPathRaw: string,
  cacheBaseDir: string,
  options: ExtractZipOptions = {},
): Promise<ZipExtractionResult> {
  const platform = options.platform ?? process.platform;
  if (platform === 'win32') {
    throw new Error('zip source not supported on this platform yet');
  }

  const zipPath = path.resolve(zipPathRaw);
  let st: fs.Stats;
  try {
    st = await fs.promises.stat(zipPath);
  } catch {
    throw new Error(`ZIP file not found or unreadable: ${zipPath}`);
  }
  if (!st.isFile()) {
    throw new Error(`Selected ZIP source is not a file: ${zipPath}`);
  }

  let magicOk: boolean;
  try {
    magicOk = isZipFileByMagic(zipPath);
  } catch {
    throw new Error(`ZIP file not found or unreadable: ${zipPath}`);
  }
  if (!magicOk) {
    throw new Error(`"${path.basename(zipPath)}" is not a valid .zip archive (missing ZIP signature).`);
  }

  const fingerprint = computeZipFingerprint(zipPath, st.size, st.mtimeMs);
  const workRoot = path.join(path.resolve(cacheBaseDir), 'ingest', fingerprint);
  const stagingDir = path.join(workRoot, 'staging');
  const readyMarker = path.join(workRoot, '.ready');

  if (fs.existsSync(readyMarker) && fs.existsSync(stagingDir)) {
    const { deliveryRoot, detectedRootName } = await detectDeliveryRoot(stagingDir, zipPath);
    if (options.onProgress) {
      const entryCount = readCachedEntryCount(readyMarker);
      options.onProgress(
        entryCount > 0 ? { done: entryCount, total: entryCount } : { done: 0, total: 0 },
      );
    }
    return {
      zipPath,
      fingerprint,
      stagingDir,
      deliveryRoot,
      detectedRootName,
      reusedCache: true,
    };
  }

  // Step 1: Inspect entries without extracting to guard against path traversal and corrupt archives
  let listingStdout: string;
  try {
    const res = await execFileAsync('unzip', ['-Z1', zipPath], {
      maxBuffer: 32 * 1024 * 1024,
    });
    listingStdout = res.stdout;
  } catch (err) {
    throw formatUnzipError(err, 'Invalid or unreadable ZIP archive');
  }

  const entryPaths = listingStdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (entryPaths.length === 0) {
    throw new Error('ZIP archive is empty.');
  }

  for (const entry of entryPaths) {
    validateZipEntryPath(entry, stagingDir);
  }

  const totalEntries = entryPaths.length;
  options.onProgress?.({ done: 0, total: totalEntries });

  // Step 2: Verify integrity (CRC check) before extracting
  try {
    await execFileAsync('unzip', ['-tqq', zipPath], {
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    throw formatUnzipError(err, 'ZIP archive failed integrity check (corrupted or bad CRC)');
  }

  // Step 3: Extract cleanly into cache staging directory
  await fs.promises.rm(workRoot, { recursive: true, force: true });
  await fs.promises.mkdir(stagingDir, { recursive: true });

  try {
    await runUnzipWithProgress(zipPath, stagingDir, totalEntries, options.onProgress);
    await pruneJunkAndSymlinks(stagingDir);

    const { deliveryRoot, detectedRootName } = await detectDeliveryRoot(stagingDir, zipPath);
    await fs.promises.writeFile(
      readyMarker,
      JSON.stringify({
        zipPath,
        fingerprint,
        extractedAt: Date.now(),
        entryCount: totalEntries,
      }),
      'utf8',
    );

    return {
      zipPath,
      fingerprint,
      stagingDir,
      deliveryRoot,
      detectedRootName,
      reusedCache: false,
    };
  } catch (err) {
    await fs.promises.rm(workRoot, { recursive: true, force: true });
    throw formatUnzipError(err, 'Failed to extract ZIP archive');
  }
}
