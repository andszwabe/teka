import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import type { ExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { appearancePath } from '../../src/core/vault/appearance';
import {
  ACCENT_MIN_CONTRAST,
  ACCENT_PRESETS,
  ACCENT_WORST_SURFACE,
  accentCssVariables,
  accentShade,
  applyAccent,
  contrastRatio,
  normalizeAccent,
} from '../../src/shared/accent';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const BLUE = '#2456c8';

describe('accent shades', () => {
  const colours = [
    ...ACCENT_PRESETS.map((preset) => preset.value),
    '#000000',
    '#ffffff',
    '#ffff00',
    '#00ff00',
    '#0000ff',
    '#808080',
    '#111111',
  ];

  it('offers eight different presets', () => {
    expect(new Set(ACCENT_PRESETS.map((preset) => preset.value)).size).toBe(8);
  });

  it.each(['light', 'dark'] as const)('keeps any colour readable in the %s theme', (theme) => {
    for (const colour of colours) {
      const { color, onColor } = accentShade(colour, theme);
      expect(contrastRatio(color, ACCENT_WORST_SURFACE[theme]), colour).toBeGreaterThanOrEqual(
        ACCENT_MIN_CONTRAST,
      );
      expect(contrastRatio(color, onColor), colour).toBeGreaterThanOrEqual(ACCENT_MIN_CONTRAST);
    }
  });

  it('leaves a colour that is already readable as it is', () => {
    expect(accentShade(BLUE, 'light').color).toBe(BLUE);
    expect(accentShade(BLUE, 'dark').color).not.toBe(BLUE);
  });

  it('sets nothing for the default look, and clears a colour on reset', () => {
    expect(accentCssVariables(null, 'light')).toEqual({});
    expect(accentCssVariables('red', 'dark')).toEqual({});
    const set = new Map<string, string>();
    const target = {
      style: {
        setProperty: (name: string, value: string) => void set.set(name, value),
        removeProperty: (name: string) => void set.delete(name),
      },
    };
    applyAccent(target, BLUE, 'light');
    expect([...set.keys()].sort()).toEqual(['--accent-bg', '--accent-fg', '--brand-text']);
    applyAccent(target, null, 'light');
    expect(set.size).toBe(0);
  });

  it('accepts only #rrggbb', () => {
    expect(normalizeAccent(' #ABCDEF ')).toBe('#abcdef');
    for (const bad of ['#abc', 'blue', '#12345g', 3, null, undefined]) {
      expect(normalizeAccent(bad)).toBeNull();
    }
  });
});

describe('the accent colour is kept with the vault', () => {
  let tmpRoot: string;
  let vault: string;
  let svc: ArchiveService;

  /** A new computer each time: nothing carries over but the vault folder. */
  const computer = (name: string): ArchiveService =>
    new ArchiveService(
      createDefaultPlatformAdapter({
        cacheBaseDirOverride: path.join(tmpRoot, name, 'cache'),
        configBaseDirOverride: path.join(tmpRoot, name, 'config'),
      }),
      { close: async () => {} } as unknown as ExifToolEngine,
    );

  beforeEach(() => {
    tmpRoot = createTempDir('teka-accent-');
    vault = path.join(tmpRoot, 'vault');
    fs.mkdirSync(vault);
    svc = computer('first');
  });

  afterEach(async () => {
    await svc.close();
    cleanupTempDir(tmpRoot);
  });

  it('is black and white for a vault that never had one, and writes nothing to find out', async () => {
    await svc.openArchive(vault);
    expect(svc.getVaultAccent()).toBeNull();
    expect(fs.existsSync(appearancePath(vault))).toBe(false);
  });

  it('follows the vault to another computer, and can be reset', async () => {
    await svc.openArchive(vault);
    expect(svc.saveVaultAccent('#2456C8')).toBe(BLUE);
    await svc.close();

    svc = computer('second');
    await svc.openArchive(vault);
    expect(svc.getVaultAccent()).toBe(BLUE);
    expect(svc.saveVaultAccent(null)).toBeNull();
    expect(svc.getVaultAccent()).toBeNull();
  });

  it('belongs to one vault, and is not saved into a vault that was switched away from', async () => {
    const other = path.join(tmpRoot, 'other');
    fs.mkdirSync(other);
    await svc.openArchive(vault);
    const firstId = svc.getOpenVaultId();
    svc.saveVaultAccent(BLUE, firstId);

    await svc.openArchive(other);
    expect(svc.getVaultAccent()).toBeNull();
    expect(() => svc.saveVaultAccent('#c0392b', firstId)).toThrow();
    expect(fs.existsSync(appearancePath(other))).toBe(false);
  });

  it('shows black and white for damaged data and does not overwrite it', async () => {
    await svc.openArchive(vault);
    fs.writeFileSync(appearancePath(vault), '{ not json');
    expect(svc.getVaultAccent()).toBeNull();
    expect(() => svc.saveVaultAccent(BLUE)).toThrow();
    expect(fs.readFileSync(appearancePath(vault), 'utf8')).toBe('{ not json');
  });

  it('keeps what it does not know, and leaves a newer file alone', async () => {
    await svc.openArchive(vault);
    fs.writeFileSync(appearancePath(vault), JSON.stringify({ schemaVersion: 1, extra: 'kept' }));
    svc.saveVaultAccent(BLUE);
    expect(JSON.parse(fs.readFileSync(appearancePath(vault), 'utf8'))).toEqual({
      schemaVersion: 1,
      extra: 'kept',
      accent: BLUE,
    });
    fs.writeFileSync(appearancePath(vault), JSON.stringify({ schemaVersion: 2, accent: BLUE }));
    expect(() => svc.saveVaultAccent(null)).toThrow();
    expect(svc.getVaultAccent()).toBe(BLUE);
  });

  it('refuses something that is not a colour', async () => {
    await svc.openArchive(vault);
    expect(() => svc.saveVaultAccent('blue')).toThrow();
  });

  it('is saved by first-run identity, and by creating a vault', async () => {
    await svc.openArchive(vault);
    svc.completeFirstRunIdentity({ role: 'curator', accent: BLUE });
    expect(svc.getVaultAccent()).toBe(BLUE);

    const parent = path.join(tmpRoot, 'parent');
    fs.mkdirSync(parent);
    await svc.createVault({
      parentFolder: parent,
      name: { firstName: 'Marcel', surname: 'Broodthaers' },
      role: 'curator',
      accent: '#c0392b',
    });
    expect(svc.getVaultAccent()).toBe('#c0392b');
  });
});
