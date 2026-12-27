import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { resolveExifToolPaths } from '../../src/core/metadata/exiftool-adapter';
import {
  MacOsPlatformAdapter,
  type MacOsNativeBindings,
} from '../../src/core/platform/macos';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

describe('Milestone 6 Acceptance Criteria — macOS Addon, Packaging & CI', () => {
  it('provides native/macos/ Objective-C++ N-API addon implementing SF_DATALESS, setiopolicy_np, and NSFileCoordinator', () => {
    const mmPath = path.join(REPO_ROOT, 'native', 'macos', 'teka_macos.mm');
    const gypPath = path.join(REPO_ROOT, 'native', 'macos', 'binding.gyp');
    const pkgPath = path.join(REPO_ROOT, 'native', 'macos', 'package.json');
    const indexPath = path.join(REPO_ROOT, 'native', 'macos', 'index.js');

    expect(fs.existsSync(mmPath)).toBe(true);
    expect(fs.existsSync(gypPath)).toBe(true);
    expect(fs.existsSync(pkgPath)).toBe(true);
    expect(fs.existsSync(indexPath)).toBe(true);

    const source = fs.readFileSync(mmPath, 'utf8');
    expect(source).toContain('SF_DATALESS');
    expect(source).toContain('setiopolicy_np');
    expect(source).toContain('IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES');
    expect(source).toContain('IOPOL_MATERIALIZE_DATALESS_FILES_OFF');
    expect(source).toContain('NSFileCoordinator');
    expect(source).toContain('itemAtURL:');
    expect(source).toContain('isDataless');
    expect(source).toContain('disableDatalessMaterializationForThread');
    expect(source).toContain('coordinatedReplace');
    expect(source).toContain('coordinatedMove');
  });

  it('MacOsPlatformAdapter delegates SF_DATALESS & NSFileCoordinator calls cleanly and skips dataless files without opening them', async () => {
    const tmp = createTempDir('teka-m6-mac-');
    const archiveDir = path.join(tmp, 'archive');
    const cacheDir = path.join(tmp, 'cache');
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });

    const localJpg = path.join(archiveDir, '26_local_100x120cm_crop.jpg');
    const cloudJpg = path.join(archiveDir, '26_cloud_100x120cm_crop.jpg');
    fs.writeFileSync(localJpg, await makeJpegBuffer(120, 90));
    fs.writeFileSync(cloudJpg, await makeJpegBuffer(120, 90));

    const disableSpy = vi.fn();
    const replaceSpy = vi.fn();
    const moveSpy = vi.fn();

    const mockNative: MacOsNativeBindings = {
      isDataless: (p: string) => path.resolve(p) === path.resolve(cloudJpg),
      disableDatalessMaterializationForThread: disableSpy,
      coordinatedReplace: replaceSpy,
      coordinatedMove: moveSpy,
    };

    const macAdapter = new MacOsPlatformAdapter(
      {
        cacheBaseDirOverride: cacheDir,
        configBaseDirOverride: path.join(tmp, 'config'),
      },
      mockNative,
    );

    const svc = new ArchiveService(macAdapter);
    try {
      await svc.openArchive(archiveDir);
      expect(disableSpy).toHaveBeenCalled();

      const stacks = svc.listStacks({});
      const cloudStack = stacks.find((s) => s.baseName === '26_cloud_100x120cm_crop')!;
      expect(cloudStack.hasCloudOnlyFiles).toBe(true);
      const thumb = await svc.getThumbnail(cloudStack.previewFile!.fileId, 'grid');
      expect(thumb.status).toBe('cloud_only');

      await macAdapter.coordinatedReplace('/tmp/a', '/tmp/b');
      await macAdapter.coordinatedMove('/tmp/c', '/tmp/d');
      expect(replaceSpy).toHaveBeenCalledWith('/tmp/a', '/tmp/b');
      expect(moveSpy).toHaveBeenCalledWith('/tmp/c', '/tmp/d');
    } finally {
      await svc.close();
      cleanupTempDir(tmp);
    }
  });

  it('resolves bundled relocatable Perl + ExifTool inside packaged app resources when present', () => {
    const tmp = createTempDir('teka-m6-res-');
    try {
      const resDir = path.join(tmp, 'resources');
      const perlBin = path.join(resDir, 'perl', 'bin', 'perl');
      const exifBin = path.join(resDir, 'exiftool', 'exiftool');
      fs.mkdirSync(path.dirname(perlBin), { recursive: true });
      fs.mkdirSync(path.dirname(exifBin), { recursive: true });
      fs.writeFileSync(perlBin, '#!/bin/sh\n');
      fs.writeFileSync(exifBin, '#!/usr/bin/env perl\n');

      const resolved = resolveExifToolPaths({ resourcesPath: resDir });
      expect(resolved.perlPath).toBe(perlBin);
      expect(resolved.exiftoolPath).toBe(exifBin);
    } finally {
      cleanupTempDir(tmp);
    }
  });

  it('configures electron-builder and GitHub Actions CI + macOS/Linux release workflows', () => {
    const ebConfigPath = path.join(REPO_ROOT, 'electron-builder.yml');
    const ciPath = path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml');
    const macReleasePath = path.join(REPO_ROOT, '.github', 'workflows', 'release-macos.yml');
    const macBuildPath = path.join(REPO_ROOT, '.github', 'workflows', 'build-test-mac.yml');
    const linuxReleasePath = path.join(REPO_ROOT, '.github', 'workflows', 'release-linux.yml');
    const readmePath = path.join(REPO_ROOT, 'README.md');

    expect(fs.existsSync(ebConfigPath)).toBe(true);
    expect(fs.existsSync(ciPath)).toBe(true);
    expect(fs.existsSync(macReleasePath)).toBe(true);
    expect(fs.existsSync(macBuildPath)).toBe(true);
    expect(fs.existsSync(linuxReleasePath)).toBe(true);

    const eb = fs.readFileSync(ebConfigPath, 'utf8');
    expect(eb).toContain('dmg');
    expect(eb).toContain('AppImage');
    expect(eb).toContain('sRGB-v2-compact.icc');
    expect(eb).toContain('exiftool');

    const ci = fs.readFileSync(ciPath, 'utf8');
    expect(ci).toContain('npm run typecheck');
    expect(ci).toContain('npm run lint');
    expect(ci).toContain('npm test');
    expect(ci).toContain('SHARP_IGNORE_GLOBAL_LIBVIPS');

    const mac = fs.readFileSync(macReleasePath, 'utf8');
    const macBuild = fs.readFileSync(macBuildPath, 'utf8');
    expect(mac).toContain('macos');
    expect(macBuild).toContain('native/macos');
    expect(mac).toContain('scripts/macos/sign-app.sh');
    expect(mac).toContain('scripts/macos/package.sh');
    // macOS builds are manual-only: a runner that bills 10x minutes must never start on push.
    expect(mac).toMatch(/^on:\s*\n\s+workflow_dispatch:/m);

    const linux = fs.readFileSync(linuxReleasePath, 'utf8');
    expect(linux).toContain('AppImage');
    expect(linux).toContain('ci-builder-config');
    expect(linux).toContain('--publish never');

    const readme = fs.readFileSync(readmePath, 'utf8');
    expect(readme).toMatch(/^# Releases\r?$/m);
    expect(readme).toMatch(/^# What is TEKA\r?$/m);
    expect(readme).toMatch(/^## Development\r?$/m);
    expect(readme).toContain('npm run dev');
    expect(readme).toContain('npm test');
    expect(readme).toContain('Open Anyway');
  });
});
