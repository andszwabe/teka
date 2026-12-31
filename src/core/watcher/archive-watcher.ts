import fs from 'node:fs';
import path from 'node:path';
import type { FileRecord } from '../../shared/types';
import { normalizePathNfc } from '../naming/unicode';
import type { PlatformAdapter } from '../platform/types';


export { hashSample } from '../identity';

export interface ExternalCandidateIdentity {
  stDev: number;
  stIno: number;
  xmpDocId: string | null;
  stSize: number;
  headTailHash: string | null;
  imageDataHash?: string | null;
  fileName?: string | null;
}

export interface ReconcileMatch {
  tier: 'inode' | 'xmp_doc_id' | 'head_tail_hash';
  record: FileRecord;
}

function contentAgreesForInodeMatch(
  candidate: ExternalCandidateIdentity,
  existing: FileRecord,
): boolean {
  if (candidate.imageDataHash && existing.imageDataHash) {
    return candidate.imageDataHash === existing.imageDataHash;
  }
  return (
    !existing.isDataless &&
    Boolean(candidate.headTailHash && existing.headTailHash) &&
    existing.stSize === candidate.stSize &&
    existing.headTailHash === candidate.headTailHash
  );
}

/**
 * 3-tier identity reconciliation per SPEC.md §3:
 *   1. (st_dev, st_ino) — only when content also agrees (protects against inode reuse)
 *   2. xmpMM:DocumentID
 *   3. (st_size, 64 KB head/tail hash) for materialized files
 */
export function reconcileExternalMove(
  candidate: ExternalCandidateIdentity,
  indexedFiles: FileRecord[],
): ReconcileMatch | null {
  // Tier 1: filesystem device + inode, confirmed by content — or by the same file name when the
  // file was both edited and moved (external edit then rename: content legitimately changed, so
  // only the unchanged basename still ties it to the old record). Content agreement alone still
  // rejects inode reuse for differently named files; a same-named replacement is accepted, matching
  // the AUD-03 move+edit contract.
  if (candidate.stIno > 0) {
    const candidateName = candidate.fileName ?? null;
    const byInode = indexedFiles.find(
      (f) =>
        f.stDev === candidate.stDev &&
        f.stIno === candidate.stIno &&
        (contentAgreesForInodeMatch(candidate, f) ||
          (candidateName !== null && f.canonicalNfcPath.split('/').pop() === candidateName)),
    );
    if (byInode) return { tier: 'inode', record: byInode };
  }

  // Tier 2: embedded XMP DocumentID
  if (candidate.xmpDocId) {
    const byDocId = indexedFiles.find((f) => f.xmpDocId === candidate.xmpDocId);
    if (byDocId) return { tier: 'xmp_doc_id', record: byDocId };
  }

  // Tier 3: file size + head/tail 64 KB hash
  if (candidate.headTailHash) {
    const byHash = indexedFiles.find(
      (f) =>
        !f.isDataless &&
        f.stSize === candidate.stSize &&
        f.headTailHash === candidate.headTailHash &&
        (!candidate.imageDataHash ||
          !f.imageDataHash ||
          f.imageDataHash === candidate.imageDataHash),
    );
    if (byHash) return { tier: 'head_tail_hash', record: byHash };
  }

  return null;
}

export interface ExternalConflictCheck {
  hasConflict: boolean;
  diskMtimeMs: number;
  diskSize: number;
}

/**
 * Detects whether a file changed externally on disk while open in the Details editor.
 */
export async function checkExternalEditConflict(
  file: FileRecord,
  platform: PlatformAdapter,
): Promise<ExternalConflictCheck> {
  const st = await platform.statEntry(file.rawFsPath);
  const changed = st.stMtimeMs !== file.stMtimeMs || st.stSize !== file.stSize;
  return {
    hasConflict: changed,
    diskMtimeMs: st.stMtimeMs,
    diskSize: st.stSize,
  };
}

/**
 * Archive watcher with graceful handling of Linux inotify watch limits (ENOSPC). It reports after a quiet
 * period (750 ms), and during steady syncing at the latest 5 s after the first change not yet reported:
 * a report can lead to a scan of the whole vault, so a shorter limit would mean scanning almost without a pause.
 */
export class ArchiveWatcher {
  private watcher: fs.FSWatcher | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the oldest change not yet reported was seen. */
  private pendingSince: number | null = null;
  private watchLimitReached = false;
  /** Why watching stopped, so the app can say something truer than "stopped". */
  private watchLimitReason: string | null = null;
  private pendingPaths = new Set<string>();
  private hasWildcard = false;

  constructor(
    private readonly debounceMs = 750,
    private readonly maxDelayMs = 5000,
  ) {}

  start(archiveRootPath: string, onChange: (changedPaths?: readonly string[] | null) => void): void {
    this.stop();
    this.watchLimitReached = false;
    this.watchLimitReason = null;
    try {
      this.watcher = fs.watch(archiveRootPath, { recursive: true }, (_eventType, filename) => {
        if (typeof filename === 'string') {
          const normalized = filename.replace(/\\/g, '/').toLowerCase();
          const baseName = path.posix.basename(normalized);
          if (
            normalized === '_exports' ||
            normalized.startsWith('_exports/') ||
            normalized === '.teka' ||
            normalized.startsWith('.teka/') ||
            baseName.startsWith('.teka-tmp-') ||
            baseName.startsWith('.teka-rename-')
          ) {
            return;
          }
          if (filename.length > 0) {
            this.pendingPaths.add(normalizePathNfc(path.resolve(archiveRootPath, filename)));
          } else {
            this.hasWildcard = true;
          }
        } else {
          this.hasWildcard = true;
        }
        // Monotonic: a corrected system clock must not postpone the report.
        const now = performance.now();
        this.pendingSince ??= now;
        const untilLatest = Math.max(0, this.pendingSince + this.maxDelayMs - now);
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          this.debounceTimer = null;
          this.pendingSince = null;
          const paths = this.hasWildcard ? null : Array.from(this.pendingPaths);
          this.pendingPaths.clear();
          this.hasWildcard = false;
          onChange(paths);
        }, Math.min(this.debounceMs, untilLatest));
      });
      this.watcher.on('error', (err: NodeJS.ErrnoException) => {
        // Changes may have gone unreported, so the next report cannot name all of them.
        this.hasWildcard = true;
        if (err.code === 'ENOSPC' || err.code === 'EMFILE') {
          this.watchLimitReached = true;
          this.watchLimitReason = err.code === 'ENOSPC' ? 'watch-limit' : 'too-many-open-files';
          this.stop();
        }
      });
    } catch {
      this.watchLimitReached = true;
      this.watchLimitReason = 'start-failed';
    }
  }

  isWatchLimitReached(): boolean {
    return this.watchLimitReached;
  }

  getWatchLimitReason(): string | null {
    return this.watchLimitReason;
  }

  stop(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingSince = null;
    this.pendingPaths.clear();
    this.hasWildcard = false;
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
  }
}
