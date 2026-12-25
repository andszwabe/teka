import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import asar from '@electron/asar';
import { minimatch } from 'minimatch';
import { beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml') as { load(src: string): unknown };

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'check-lgpl-packaging.mjs');
const BUILDER_YML_PATH = path.join(REPO_ROOT, 'electron-builder.yml');
const LICENSE_NOTICE_PATH = path.join(REPO_ROOT, 'packaging', 'THIRD-PARTY-LICENSES.md');

interface BuilderConfig {
  files?: unknown;
  asarUnpack?: unknown;
  extraResources?: unknown;
  linux?: {
    extraResources?: unknown;
  };
}

interface ExtraResourceEntry {
  from?: string;
  to?: string;
}

interface CheckScriptOutput {
  ok: boolean;
  errors: string[];
  details: {
    repoRoot: string;
    outDir: string | null;
    resourcesDir: string | null;
    versions: { heicDecode: string; libheifJs: string } | null;
    outResolved: {
      heicEntry: string;
      wasmBundleEntry: string;
      wasmBundleImpl: string;
      wasmPath: string;
      unpackedRelativeWasmPath: string | null;
    } | null;
    packagedWasmPath: string | null;
  };
}

function readBuilderConfig(): BuilderConfig {
  const parsed = yaml.load(fs.readFileSync(BUILDER_YML_PATH, 'utf8'));
  expect(parsed).toBeTypeOf('object');
  return parsed as BuilderConfig;
}

function runCheckScript(args: string[]): { status: number | null; stdout: string; stderr: string; parsed: CheckScriptOutput } {
  const res = spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  const parsed = JSON.parse(res.stdout) as CheckScriptOutput;
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, parsed };
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function stagePackagedTree(stageDir: string): void {
  fs.cpSync(path.join(REPO_ROOT, 'out'), path.join(stageDir, 'out'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(stageDir, 'package.json'));
  fs.mkdirSync(path.join(stageDir, 'node_modules'), { recursive: true });
  fs.cpSync(
    path.join(REPO_ROOT, 'node_modules', 'heic-decode'),
    path.join(stageDir, 'node_modules', 'heic-decode'),
    { recursive: true },
  );
  fs.cpSync(
    path.join(REPO_ROOT, 'node_modules', 'libheif-js'),
    path.join(stageDir, 'node_modules', 'libheif-js'),
    { recursive: true },
  );
}

function copyExtraResources(resourcesDir: string): void {
  fs.mkdirSync(path.join(resourcesDir, 'licenses'), { recursive: true });
  fs.copyFileSync(LICENSE_NOTICE_PATH, path.join(resourcesDir, 'THIRD-PARTY-LICENSES.md'));
  fs.copyFileSync(
    path.join(REPO_ROOT, 'node_modules', 'libheif-js', 'libheif-wasm', 'LICENSE'),
    path.join(resourcesDir, 'licenses', 'libheif-LGPL-3.0-GPL-3.0.txt'),
  );
}

describe('SL-3: LGPL HEIC decoder packaging and asarUnpack verification', () => {
  beforeAll(() => {
    const mainIndex = path.join(REPO_ROOT, 'out', 'main', 'index.js');
    if (!fs.existsSync(mainIndex)) {
      const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const build = spawnSync(npmCmd, ['run', 'build'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...process.env, SHARP_IGNORE_GLOBAL_LIBVIPS: '1' },
      });
      if (build.status !== 0) {
        throw new Error(`npm run build failed (${build.status}):\n${build.stdout}\n${build.stderr}`);
      }
    }
  }, 60_000);

  it('electron-builder.yml unpacks heic-decode, libheif-js, and libheif.wasm and ships license resources', () => {
    const config = readBuilderConfig();
    const asarUnpack = config.asarUnpack;
    expect(Array.isArray(asarUnpack)).toBe(true);
    const patterns = asarUnpack as string[];

    for (const target of [
      'node_modules/libheif-js/libheif-wasm/libheif.wasm',
      'node_modules/libheif-js/libheif-wasm/libheif-bundle.js',
      'node_modules/libheif-js/libheif-wasm/libheif.js',
      'node_modules/libheif-js/wasm-bundle.js',
      'node_modules/libheif-js/LICENSE',
      'node_modules/libheif-js/libheif-wasm/LICENSE',
      'node_modules/heic-decode/index.js',
    ]) {
      expect(patterns.some((pat) => minimatch(target, pat, { dot: true }))).toBe(true);
    }

    const extraResources = (config.extraResources ?? []) as ExtraResourceEntry[];
    expect(
      extraResources.some(
        (entry) => entry.from === 'packaging/THIRD-PARTY-LICENSES.md' && entry.to === 'THIRD-PARTY-LICENSES.md',
      ),
    ).toBe(true);
    expect(
      extraResources.some(
        (entry) =>
          entry.from === 'node_modules/libheif-js/libheif-wasm/LICENSE' &&
          entry.to === 'licenses/libheif-LGPL-3.0-GPL-3.0.txt',
      ),
    ).toBe(true);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-ci-builder-'));
    try {
      const ciOut = path.join(tmpDir, 'electron-builder.ci.json');
      const ciScript = path.join(REPO_ROOT, 'scripts', 'ci-builder-config.mjs');
      const res = spawnSync(process.execPath, [ciScript, '/tmp/fake-perl', ciOut], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
      expect(res.status).toBe(0);
      const ciConfig = JSON.parse(fs.readFileSync(ciOut, 'utf8')) as BuilderConfig;
      expect(ciConfig.asarUnpack).toEqual(config.asarUnpack);
      expect(ciConfig.extraResources).toEqual(config.extraResources);
      const linuxExtra = (ciConfig.linux?.extraResources ?? []) as ExtraResourceEntry[];
      expect(linuxExtra.some((entry) => entry.from === '/tmp/fake-perl' && entry.to === 'perl')).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('packaging/THIRD-PARTY-LICENSES.md documents heic-decode, libheif-js, LGPL-3.0, source availability, and unpacked paths', () => {
    const notice = fs.readFileSync(LICENSE_NOTICE_PATH, 'utf8');
    const heicPkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'node_modules', 'heic-decode', 'package.json'), 'utf8'),
    ) as { version: string };
    const libheifPkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'node_modules', 'libheif-js', 'package.json'), 'utf8'),
    ) as { version: string };

    expect(notice).toContain('heic-decode');
    expect(notice).toContain(heicPkg.version);
    expect(notice).toMatch(/\bISC\b/);
    expect(notice).toContain('libheif-js');
    expect(notice).toContain(libheifPkg.version);
    expect(notice).toContain('LGPL-3.0');
    expect(notice).toContain('libheif');
    expect(notice).toContain('libde265');
    expect(notice).toContain('licenses/libheif-LGPL-3.0-GPL-3.0.txt');
    expect(notice.toLowerCase()).toContain('lgpl-3.0');
    expect(notice.toLowerCase()).toContain('gpl-3.0');
    expect(notice.toLowerCase()).toMatch(/source.*availab/);
    expect(notice).toContain('github.com/catdad-experiments/libheif-js');
    expect(notice).toContain('github.com/strukturag/libheif');
    expect(notice).toContain('app.asar.unpacked');
    expect(notice).toContain('libheif.wasm');
  });

  it('built out/ tree externalizes heic-decode and resolves libheif.wasm to an unpacked-matched path', () => {
    const { status, parsed } = runCheckScript(['--json']);
    expect(status).toBe(0);
    expect(parsed.ok).toBe(true);
    expect(parsed.errors).toEqual([]);
    expect(parsed.details.outResolved).not.toBeNull();
    const resolved = parsed.details.outResolved!;
    expect(fs.existsSync(resolved.wasmPath)).toBe(true);
    expect(fs.readFileSync(resolved.wasmPath).subarray(0, 4).toString('latin1')).toBe('\0asm');
    expect(resolved.unpackedRelativeWasmPath).toBe(
      'app.asar.unpacked/node_modules/libheif-js/libheif-wasm/libheif.wasm',
    );
  });

  it('real @electron/asar archive built with electron-builder.yml asarUnpack keeps libheif.wasm unpacked and replaceable outside app.asar', async () => {
    const config = readBuilderConfig();
    const patterns = config.asarUnpack as string[];
    // Stage outside hidden directories: minimatch's unpack matching ignores paths through dot-dirs.
    const unpackTmpRoot = process.platform === 'win32' ? os.tmpdir() : '/tmp';
    const tmpDir = fs.mkdtempSync(path.join(unpackTmpRoot, 'teka-asar-unpack-'));
    const stageDir = path.join(tmpDir, 'stage');
    const resourcesDir = path.join(tmpDir, 'resources');
    const asarPath = path.join(resourcesDir, 'app.asar');

    try {
      stagePackagedTree(stageDir);
      copyExtraResources(resourcesDir);
      await asar.createPackageWithOptions(stageDir, asarPath, {
        unpack: `{${patterns.join(',')}}`,
      });

      const { status, parsed } = runCheckScript(['--resources', resourcesDir, '--json']);
      expect(status).toBe(0);
      expect(parsed.ok).toBe(true);
      expect(parsed.errors).toEqual([]);

      const wasmStat = asar.statFile(asarPath, 'node_modules/libheif-js/libheif-wasm/libheif.wasm');
      expect(wasmStat.unpacked).toBe(true);

      const unpackedWasmPath = path.join(
        resourcesDir,
        'app.asar.unpacked',
        'node_modules',
        'libheif-js',
        'libheif-wasm',
        'libheif.wasm',
      );
      expect(fs.existsSync(unpackedWasmPath)).toBe(true);
      expect(fs.readFileSync(unpackedWasmPath).subarray(0, 4).toString('latin1')).toBe('\0asm');
      expect(fs.realpathSync(parsed.details.packagedWasmPath!)).toBe(fs.realpathSync(unpackedWasmPath));

      // Verify replaceability outside app.asar: updating unpacked wasm does not touch app.asar bytes.
      const asarHashBefore = sha256File(asarPath);
      const originalWasm = fs.readFileSync(unpackedWasmPath);
      const patchedWasm = Buffer.concat([originalWasm, Buffer.from([0x00, 0x00])]);
      fs.writeFileSync(unpackedWasmPath, patchedWasm);
      expect(sha256File(asarPath)).toBe(asarHashBefore);
      expect(fs.readFileSync(unpackedWasmPath).length).toBe(originalWasm.length + 2);
    } finally {
      asar.uncache(asarPath);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('check-lgpl-packaging.mjs fails loudly when libheif.wasm is packed inside app.asar or THIRD-PARTY-LICENSES.md is missing', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-asar-regress-'));
    const stageDir = path.join(tmpDir, 'stage');
    const brokenUnpackRes = path.join(tmpDir, 'broken-unpack-resources');
    const brokenLicenseRes = path.join(tmpDir, 'broken-license-resources');
    const brokenAsar = path.join(brokenUnpackRes, 'app.asar');
    const validAsar = path.join(brokenLicenseRes, 'app.asar');

    try {
      stagePackagedTree(stageDir);

      // Case 1: only *.node unpacked -> libheif.wasm stays inside app.asar
      copyExtraResources(brokenUnpackRes);
      await asar.createPackageWithOptions(stageDir, brokenAsar, {
        unpack: '{**/*.node}',
      });
      const resPacked = runCheckScript(['--resources', brokenUnpackRes, '--skip-out', '--json']);
      expect(resPacked.status).toBe(1);
      expect(resPacked.parsed.ok).toBe(false);
      expect(
        resPacked.parsed.errors.some(
          (err) => err.includes('libheif.wasm') && err.toLowerCase().includes('unpacked'),
        ),
      ).toBe(true);

      // Case 2: properly unpacked, but THIRD-PARTY-LICENSES.md removed from resources
      const config = readBuilderConfig();
      const patterns = config.asarUnpack as string[];
      copyExtraResources(brokenLicenseRes);
      await asar.createPackageWithOptions(stageDir, validAsar, {
        unpack: `{${patterns.join(',')}}`,
      });
      fs.rmSync(path.join(brokenLicenseRes, 'THIRD-PARTY-LICENSES.md'));
      const resNoLicense = runCheckScript(['--resources', brokenLicenseRes, '--skip-out', '--json']);
      expect(resNoLicense.status).toBe(1);
      expect(resNoLicense.parsed.ok).toBe(false);
      expect(resNoLicense.parsed.errors.some((err) => err.includes('THIRD-PARTY-LICENSES.md'))).toBe(true);
    } finally {
      asar.uncache(brokenAsar);
      asar.uncache(validAsar);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
