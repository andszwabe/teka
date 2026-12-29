import fs from 'node:fs';
import path from 'node:path';

/** Kept free on every volume a write touches: database pages, directory entries, other programs. */
export const DISK_SPACE_MARGIN_BYTES = 16 * 1024 * 1024;

/** What embedding IPTC/XMP may add to one file. */
export const METADATA_GROWTH_BYTES = 64 * 1024;

export type SpaceRole = 'cache' | 'archive';

const ROLE_LABEL: Record<SpaceRole, string> = {
  cache: 'local cache disk space',
  archive: 'disk space on the drive that holds the vault',
};

interface VolumeNeed {
  /** An existing folder on the volume, for `statfs`. */
  probePath: string;
  role: SpaceRole;
  /** Bytes that are all on the volume at the same time. */
  bytes: number;
  /** The largest of the copies that exist only one at a time. */
  largestTransient: number;
}

function volumeOf(targetPath: string): { dev: number; probePath: string } {
  let current = path.resolve(targetPath);
  for (;;) {
    const stat = fs.statSync(current, { throwIfNoEntry: false });
    if (stat?.isDirectory()) return { dev: stat.dev, probePath: current };
    const parent = path.dirname(current);
    if (parent === current) return { dev: -1, probePath: current };
    current = parent;
  }
}

/**
 * The peak extra bytes one operation needs, per volume. Only bytes that are still to be written
 * count: a file that already exists is no longer part of the free space, and moving it within its
 * volume is a rename that takes none.
 */
export class DiskSpaceNeeds {
  private readonly volumes = new Map<number, VolumeNeed>();
  private readonly volumeByDir = new Map<string, { dev: number; probePath: string }>();

  private locate(dir: string): { dev: number; probePath: string } {
    let volume = this.volumeByDir.get(dir);
    if (!volume) {
      volume = volumeOf(dir);
      this.volumeByDir.set(dir, volume);
    }
    return volume;
  }

  private needAt(dir: string, role: SpaceRole): VolumeNeed {
    const { dev, probePath } = this.locate(dir);
    let need = this.volumes.get(dev);
    if (!need) {
      need = { probePath, role, bytes: 0, largestTransient: 0 };
      this.volumes.set(dev, need);
    }
    return need;
  }

  /** New bytes written into `dir` that stay there until the operation ends. */
  addWrite(dir: string, bytes: number, role: SpaceRole): void {
    this.needAt(dir, role).bytes += bytes;
  }

  /** Files moved from `fromDir` into `toDir`: free within a volume, a full copy across two. */
  addMove(fromDir: string, toDir: string, bytes: number): void {
    if (this.locate(fromDir).dev === this.locate(toDir).dev) return;
    this.addWrite(toDir, bytes, 'archive');
  }

  /** Like `addMove`, but only one such copy exists at a time, so the largest counts, not the sum. */
  addReplace(
    fromDir: string,
    toDir: string,
    bytes: number,
    role: SpaceRole = 'archive',
  ): void {
    if (this.locate(fromDir).dev === this.locate(toDir).dev) return;
    const need = this.needAt(toDir, role);
    need.largestTransient = Math.max(need.largestTransient, bytes);
  }

  /** Throws when a volume cannot hold what was added, plus the margin. */
  async assertAvailable(prefix: string): Promise<void> {
    if (typeof fs.promises.statfs !== 'function') return;
    for (const need of this.volumes.values()) {
      const stats = await fs.promises.statfs(need.probePath);
      // Some network and sync mounts report no size at all: that is "unknown", not "full".
      if (Number(stats.blocks) === 0) continue;
      const freeBytes = Number(stats.bavail) * Number(stats.bsize);
      const neededBytes = need.bytes + need.largestTransient + DISK_SPACE_MARGIN_BYTES;
      if (freeBytes < neededBytes) {
        throw new Error(
          `${prefix}: insufficient ${ROLE_LABEL[need.role]} (need ${neededBytes} bytes, free ${freeBytes} bytes).`,
        );
      }
    }
  }
}

/** Size of a file, or of everything inside a folder. */
export async function entryBytes(entryPath: string): Promise<number> {
  const stat = await fs.promises.lstat(entryPath);
  if (!stat.isDirectory()) return stat.size;
  let total = 0;
  for (const name of await fs.promises.readdir(entryPath)) {
    total += await entryBytes(path.join(entryPath, name));
  }
  return total;
}
