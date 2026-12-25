import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FsEntryStat, PlatformAdapter, PlatformAdapterOptions } from './types';

async function copyDirectoryRecursive(srcDir: string, dstDir: string): Promise<void> {
  await fs.promises.mkdir(dstDir, { recursive: true });
  const entries = await fs.promises.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const srcEntry = path.join(srcDir, entry.name);
    const dstEntry = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirectoryRecursive(srcEntry, dstEntry);
    } else if (entry.isFile()) {
      await fs.promises.copyFile(srcEntry, dstEntry);
      await fsyncFile(dstEntry);
    }
  }
  await fsyncDirectory(dstDir);
}

/**
 * Atomic file or directory replacement / move safe across EXDEV (cross-filesystem) boundaries on POSIX/Linux:
 * copies to a hidden .teka-tmp-<uuid> in the destination directory, fsyncs, atomically
 * renames into place, and fsyncs the parent directory.
 */
export async function atomicMoveExdevSafe(srcPath: string, dstPath: string): Promise<void> {
  const dstDir = path.dirname(dstPath);
  await fs.promises.mkdir(dstDir, { recursive: true });

  try {
    await fs.promises.rename(srcPath, dstPath);
    await fsyncDirectory(dstDir);
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'EXDEV') throw err;
  }

  const st = await fs.promises.lstat(srcPath);
  const tmpName = `.teka-tmp-${crypto.randomUUID()}`;
  const tmpDst = path.join(dstDir, tmpName);
  try {
    if (st.isDirectory()) {
      await copyDirectoryRecursive(srcPath, tmpDst);
      await fs.promises.rename(tmpDst, dstPath);
      await fsyncDirectory(dstDir);
      await fs.promises.rm(srcPath, { recursive: true, force: true });
    } else {
      await fs.promises.copyFile(srcPath, tmpDst);
      await fsyncFile(tmpDst);
      await fs.promises.rename(tmpDst, dstPath);
      await fsyncDirectory(dstDir);
      await fs.promises.unlink(srcPath);
    }
  } catch (err) {
    await fs.promises.rm(tmpDst, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
}

async function fsyncFile(filePath: string): Promise<void> {
  const handle = await fs.promises.open(filePath, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function fsyncDirectory(dirPath: string): Promise<void> {
  try {
    const handle = await fs.promises.open(dirPath, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // Some virtual filesystems do not support fsync on directories; best effort.
  }
}

export class LinuxPosixAdapter implements PlatformAdapter {
  readonly platformName = 'linux' as const;
  private readonly cacheOverride?: string;
  private readonly configOverride?: string;

  constructor(options: PlatformAdapterOptions = {}) {
    this.cacheOverride = options.cacheBaseDirOverride;
    this.configOverride = options.configBaseDirOverride;
  }

  getCacheBaseDir(): string {
    if (this.cacheOverride) return this.cacheOverride;
    const xdg = process.env.XDG_CACHE_HOME;
    const base = xdg && xdg.trim().length > 0 ? xdg : path.join(os.homedir(), '.cache');
    return path.join(base, 'teka');
  }

  getConfigBaseDir(): string {
    if (this.configOverride) return this.configOverride;
    const xdg = process.env.XDG_CONFIG_HOME;
    const base = xdg && xdg.trim().length > 0 ? xdg : path.join(os.homedir(), '.config');
    return path.join(base, 'teka');
  }

  getDataBaseDir(): string {
    if (this.configOverride) return this.configOverride;
    const xdg = process.env.XDG_DATA_HOME;
    const base = xdg && xdg.trim().length > 0 ? xdg : path.join(os.homedir(), '.local', 'share');
    return path.join(base, 'teka');
  }

  async statEntry(rawFsPath: string): Promise<FsEntryStat> {
    const st = await fs.promises.lstat(rawFsPath);
    return {
      stDev: Number(st.dev),
      stIno: Number(st.ino),
      stSize: Number(st.size),
      stMtimeMs: Math.round(st.mtimeMs),
      isDirectory: st.isDirectory(),
      isFile: st.isFile(),
      isSymlink: st.isSymbolicLink(),
      isDataless: false,
    };
  }

  disableDatalessMaterializationForThread(): void {
    // No-op on Linux POSIX
  }

  async coordinatedReplace(stagingPath: string, targetPath: string): Promise<void> {
    await atomicMoveExdevSafe(stagingPath, targetPath);
  }

  async coordinatedMove(srcPath: string, dstPath: string): Promise<void> {
    await atomicMoveExdevSafe(srcPath, dstPath);
  }
}
