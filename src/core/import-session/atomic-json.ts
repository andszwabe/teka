import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The one atomic JSON writer. A record becomes visible only after its bytes are on disk, so a
 * crash can leave a stale temp file but never a torn `session.json`.
 */

export class JsonRecordError extends Error {
  readonly filePath: string;

  constructor(filePath: string, cause?: unknown) {
    super(`Unreadable JSON record: ${filePath}`, cause === undefined ? undefined : { cause });
    this.name = 'JsonRecordError';
    this.filePath = filePath;
  }
}

export function readJson<T>(filePath: string): T | null {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }

  try {
    return JSON.parse(raw) as T;
  } catch (cause) {
    // The file is only ever reported, never deleted or rewritten.
    throw new JsonRecordError(filePath, cause);
  }
}

function removeStaleTemps(dir: string, base: string): void {
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.startsWith(`${base}.tmp-`)) continue;
    try {
      fs.rmSync(path.join(dir, entry), { force: true });
    } catch {
      // Best effort: a leftover temp is harmless.
    }
  }
}

const SWEPT_TARGETS_LIMIT = 1024;
const sweptTargets = new Set<string>();

export interface WriteJsonOptions {
  /**
   * False for a record inside a vault: its folder is there, or the vault was moved away, and then a
   * recursive `mkdir` would bring the old folder back.
   */
  createDir?: boolean;
}

function openTempFile(dir: string, tmpPath: string, createDir: boolean): number {
  try {
    return fs.openSync(tmpPath, 'w');
  } catch (error) {
    if (!createDir || (error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
    fs.mkdirSync(dir, { recursive: true });
    return fs.openSync(tmpPath, 'w');
  }
}

export function writeJsonAtomic(
  filePath: string,
  value: unknown,
  options: WriteJsonOptions = {},
): void {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  // The temp lives in the same directory: rename is only atomic within one filesystem.
  const tmpPath = path.join(dir, `${base}.tmp-${crypto.randomUUID()}`);
  const content = `${JSON.stringify(value, null, 2)}\n`;

  let fd: number | null = null;
  let renamed = false;
  try {
    fd = openTempFile(dir, tmpPath, options.createDir ?? true);
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, filePath);
    renamed = true;
  } catch (error) {
    sweptTargets.delete(filePath);
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Best effort: preserve the original failure.
      }
    }
    if (!renamed) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Best effort: leftover temp will be swept on the next write.
      }
    }
    throw error;
  }

  if (!sweptTargets.has(filePath)) {
    removeStaleTemps(dir, base);
    if (sweptTargets.size >= SWEPT_TARGETS_LIMIT) {
      sweptTargets.clear();
    }
    sweptTargets.add(filePath);
  }
}
