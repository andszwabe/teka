import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { LinuxPosixAdapter } from '../../src/core/platform';
import {
  clampGridColumns,
  GRID_COLUMNS_DEFAULT,
  GRID_COLUMNS_MAX,
  GRID_COLUMNS_MIN,
  gridColumnDeltaForZoom,
  gridColumnsForZoom,
} from '../../src/shared/grid-density';

describe('Grid density clamp & persistence', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function createTempCacheDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-grid-density-'));
    tmpDirs.push(dir);
    return dir;
  }

  it('clamps grid columns to [2, 8] and falls back to default 4', () => {
    expect(GRID_COLUMNS_MIN).toBe(2);
    expect(GRID_COLUMNS_MAX).toBe(8);
    expect(GRID_COLUMNS_DEFAULT).toBe(4);

    expect(clampGridColumns(undefined)).toBe(4);
    expect(clampGridColumns(Number.NaN)).toBe(4);
    expect(clampGridColumns('6')).toBe(4);

    expect(clampGridColumns(2)).toBe(2);
    expect(clampGridColumns(1)).toBe(2);
    expect(clampGridColumns(-10)).toBe(2);

    expect(clampGridColumns(8)).toBe(8);
    expect(clampGridColumns(9)).toBe(8);
    expect(clampGridColumns(100)).toBe(8);

    expect(clampGridColumns(3)).toBe(3);
    expect(clampGridColumns(6)).toBe(6);
  });

  it('zooms the picture size, not the column number: in = fewer columns, out = more', () => {
    expect(gridColumnDeltaForZoom('in')).toBe(-1);
    expect(gridColumnDeltaForZoom('out')).toBe(1);

    expect(gridColumnsForZoom(4, 'in')).toBe(3);
    expect(gridColumnsForZoom(4, 'out')).toBe(5);
    expect(gridColumnsForZoom(GRID_COLUMNS_MIN, 'in')).toBe(GRID_COLUMNS_MIN);
    expect(gridColumnsForZoom(GRID_COLUMNS_MAX, 'out')).toBe(GRID_COLUMNS_MAX);
  });

  it('defaults to 4 and round-trips persisted gridColumns and interfaceScale across ArchiveService restarts', async () => {
    const baseDir = createTempCacheDir();
    const cacheDir = path.join(baseDir, 'cache');
    const configDir = path.join(baseDir, 'config');
    const platform = new LinuxPosixAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });

    const svc1 = new ArchiveService(platform);
    try {
      const initial = svc1.getAppSettings();
      expect(initial.gridColumns).toBe(4);
      expect(initial.interfaceScale).toBe(1);

      const saved = svc1.saveAppSettings({
        ...initial,
        gridColumns: 6,
        interfaceScale: 1.2,
      });
      expect(saved.gridColumns).toBe(6);
      expect(saved.interfaceScale).toBe(1.2);

      // Clamping on save at bounds; the scale stays whatever was chosen.
      expect(svc1.saveAppSettings({ ...saved, gridColumns: 1 }).gridColumns).toBe(2);
      expect(svc1.saveAppSettings({ ...saved, gridColumns: 12 }).gridColumns).toBe(8);

      // Save final value 3 and verify round-trip in a fresh service instance
      svc1.saveAppSettings({ ...saved, gridColumns: 3 });
    } finally {
      await svc1.close();
    }

    const svc2 = new ArchiveService(
      new LinuxPosixAdapter({
        cacheBaseDirOverride: cacheDir,
        configBaseDirOverride: configDir,
      }),
    );
    try {
      const reloaded = svc2.getAppSettings();
      expect(reloaded.gridColumns).toBe(3);
      expect(reloaded.interfaceScale).toBe(1.2);
    } finally {
      await svc2.close();
    }
  });
});
