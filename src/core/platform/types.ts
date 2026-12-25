export interface FsEntryStat {
  stDev: number;
  stIno: number;
  stSize: number;
  stMtimeMs: number;
  isDirectory: boolean;
  isFile: boolean;
  isSymlink: boolean;
  isDataless: boolean;
}

export interface PlatformAdapterOptions {
  cacheBaseDirOverride?: string;
  configBaseDirOverride?: string;
}

export interface PlatformAdapter {
  readonly platformName: 'linux' | 'darwin' | 'other';
  getCacheBaseDir(): string;
  getConfigBaseDir(): string;
  /**
   * App data — the home of derived-but-expensive-to-rebuild state per D-113: the per-vault index keyed
   * by the vault's own id. Cache holds genuinely disposable derivations; data holds what a rebuild
   * costs real work to recreate (and what D-113 keeps outside the synced vault).
   */
  getDataBaseDir(): string;
  statEntry(rawFsPath: string): Promise<FsEntryStat>;
  disableDatalessMaterializationForThread(): void;
  coordinatedReplace(stagingPath: string, targetPath: string): Promise<void>;
  coordinatedMove(srcPath: string, dstPath: string): Promise<void>;
}
