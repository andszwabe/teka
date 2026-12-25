import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { atomicMoveExdevSafe } from './linux';
import type { FsEntryStat, PlatformAdapter, PlatformAdapterOptions } from './types';

export interface MacOsNativeBindings {
  isDataless(filePath: string): boolean;
  disableDatalessMaterializationForThread(): void;
  coordinatedReplace(stagingPath: string, targetPath: string): void;
  coordinatedMove(srcPath: string, dstPath: string): void;
}

function tryLoadCompiledMacOsAddon(): MacOsNativeBindings | null {
  if (process.platform !== 'darwin') return null;
  try {
    const req = createRequire(import.meta.url);
    const procResources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    const candidates = [
      path.resolve(process.cwd(), 'native', 'macos', 'build', 'Release', 'teka_macos.node'),
      ...(typeof procResources === 'string'
        ? [path.join(procResources, 'native', 'teka_macos.node')]
        : []),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return req(candidate) as MacOsNativeBindings;
      }
    }
  } catch {
    // Fall back gracefully when native addon is not yet compiled
  }
  return null;
}

/**
 * macOS platform adapter.
 * Uses ~/Library/Caches/teka and delegates SF_DATALESS, setiopolicy_np, and NSFileCoordinator
 * calls to the optional native/macos/ N-API addon when compiled on macOS (Milestone 6).
 */
export class MacOsPlatformAdapter implements PlatformAdapter {
  readonly platformName = 'darwin' as const;
  private readonly cacheOverride?: string;
  private readonly configOverride?: string;
  private readonly nativeBindings: MacOsNativeBindings | null;

  constructor(options: PlatformAdapterOptions = {}, nativeBindings?: MacOsNativeBindings | null) {
    this.cacheOverride = options.cacheBaseDirOverride;
    this.configOverride = options.configBaseDirOverride;
    this.nativeBindings =
      nativeBindings !== undefined ? nativeBindings : tryLoadCompiledMacOsAddon();
  }

  getCacheBaseDir(): string {
    if (this.cacheOverride) return this.cacheOverride;
    return path.join(os.homedir(), 'Library', 'Caches', 'teka');
  }

  getConfigBaseDir(): string {
    if (this.configOverride) return this.configOverride;
    // macOS has no XDG convention, but honouring XDG_CONFIG_HOME when it is explicitly set is what keeps the test
    // suite and the verify scripts out of the real Application Support directory — the same guarantee the Linux
    // adapter gives. Unset, nothing changes for a user.
    const xdg = process.env.XDG_CONFIG_HOME;
    const base = xdg && xdg.trim().length > 0 ? xdg : path.join(os.homedir(), 'Library', 'Application Support');
    return path.join(base, 'teka');
  }

  // On macOS the canonical app-data location IS Application Support, so data and config coincide;
  // the split matters on Linux (XDG_DATA_HOME vs XDG_CONFIG_HOME) and for the overrides in tests.
  getDataBaseDir(): string {
    if (this.configOverride) return this.configOverride;
    const xdg = process.env.XDG_DATA_HOME;
    if (xdg && xdg.trim().length > 0) return path.join(xdg, 'teka');
    return this.getConfigBaseDir();
  }

  async statEntry(rawFsPath: string): Promise<FsEntryStat> {
    const st = await fs.promises.lstat(rawFsPath);
    let isDataless = false;
    if (this.nativeBindings) {
      isDataless = this.nativeBindings.isDataless(rawFsPath);
    } else if (st.isFile() && st.size > 0 && st.blocks === 0) {
      // Conservative heuristic fallback when native addon is unavailable
      isDataless = true;
    }

    return {
      stDev: Number(st.dev),
      stIno: Number(st.ino),
      stSize: Number(st.size),
      stMtimeMs: Math.round(st.mtimeMs),
      isDirectory: st.isDirectory(),
      isFile: st.isFile(),
      isSymlink: st.isSymbolicLink(),
      isDataless,
    };
  }

  disableDatalessMaterializationForThread(): void {
    this.nativeBindings?.disableDatalessMaterializationForThread();
  }

  async coordinatedReplace(stagingPath: string, targetPath: string): Promise<void> {
    if (this.nativeBindings) {
      this.nativeBindings.coordinatedReplace(stagingPath, targetPath);
      return;
    }
    await atomicMoveExdevSafe(stagingPath, targetPath);
  }

  async coordinatedMove(srcPath: string, dstPath: string): Promise<void> {
    if (this.nativeBindings) {
      this.nativeBindings.coordinatedMove(srcPath, dstPath);
      return;
    }
    await atomicMoveExdevSafe(srcPath, dstPath);
  }
}
