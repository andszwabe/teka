#!/usr/bin/env node
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import asar from '@electron/asar';
import yaml from 'js-yaml';
import { minimatch } from 'minimatch';

const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d]); // "\0asm"

const REQUIRED_UNPACK_FILES = [
  'node_modules/libheif-js/libheif-wasm/libheif.wasm',
  'node_modules/libheif-js/libheif-wasm/libheif-bundle.js',
  'node_modules/libheif-js/libheif-wasm/libheif.js',
  'node_modules/libheif-js/wasm-bundle.js',
  'node_modules/libheif-js/LICENSE',
  'node_modules/libheif-js/libheif-wasm/LICENSE',
  'node_modules/heic-decode/index.js',
];

const CRITICAL_PACKAGED_FILES = [
  'node_modules/heic-decode/index.js',
  'node_modules/libheif-js/libheif-wasm/libheif.wasm',
  'node_modules/libheif-js/libheif-wasm/libheif-bundle.js',
];

function toPosix(filePath) {
  return filePath.split(path.sep).join('/');
}

function matchesAnyPattern(relPath, patterns) {
  const posixRel = toPosix(relPath);
  return patterns.some((pattern) => minimatch(posixRel, pattern, { dot: true }));
}

function hasWasmMagic(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(4);
    const bytesRead = fs.readSync(fd, buf, 0, 4, 0);
    return bytesRead === 4 && buf.equals(WASM_MAGIC);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

function collectJsFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectJsFiles(fullPath, acc);
    } else if (entry.isFile() && /\.(?:js|mjs|cjs)$/.test(entry.name)) {
      acc.push(fullPath);
    }
  }
  return acc;
}

export function checkBuilderConfig(repoRoot) {
  const errors = [];
  const builderPath = path.join(repoRoot, 'electron-builder.yml');
  if (!fs.existsSync(builderPath)) {
    return { errors: [`Missing electron-builder.yml at ${builderPath}`], asarUnpackPatterns: [] };
  }

  let parsed;
  try {
    parsed = yaml.load(fs.readFileSync(builderPath, 'utf8'));
  } catch (err) {
    return {
      errors: [`Failed to parse electron-builder.yml: ${err instanceof Error ? err.message : String(err)}`],
      asarUnpackPatterns: [],
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { errors: ['electron-builder.yml did not parse to an object'], asarUnpackPatterns: [] };
  }

  const rawUnpack = parsed.asarUnpack;
  if (!Array.isArray(rawUnpack) || rawUnpack.length === 0 || !rawUnpack.every((x) => typeof x === 'string')) {
    errors.push('electron-builder.yml must define a non-empty string array for asarUnpack');
    return { errors, asarUnpackPatterns: [] };
  }

  for (const relPath of REQUIRED_UNPACK_FILES) {
    if (!matchesAnyPattern(relPath, rawUnpack)) {
      errors.push(`electron-builder.yml asarUnpack does not match required path: ${relPath}`);
    }
  }

  const filesEntries = Array.isArray(parsed.files) ? parsed.files : [];
  const negativeGlobs = filesEntries
    .filter((entry) => typeof entry === 'string' && entry.startsWith('!'))
    .map((entry) => entry.slice(1));

  for (const relPath of CRITICAL_PACKAGED_FILES) {
    for (const neg of negativeGlobs) {
      if (minimatch(relPath, neg, { dot: true })) {
        errors.push(`electron-builder.yml files exclusion "!${neg}" excludes required decoder file: ${relPath}`);
      }
    }
  }

  const extraResources = Array.isArray(parsed.extraResources) ? parsed.extraResources : [];
  const requiredResources = [
    { from: 'packaging/THIRD-PARTY-LICENSES.md', to: 'THIRD-PARTY-LICENSES.md' },
    { from: 'node_modules/libheif-js/libheif-wasm/LICENSE', to: 'licenses/libheif-LGPL-3.0-GPL-3.0.txt' },
  ];

  for (const reqRes of requiredResources) {
    const matched = extraResources.some(
      (entry) => entry && typeof entry === 'object' && entry.from === reqRes.from && entry.to === reqRes.to,
    );
    if (!matched) {
      errors.push(`electron-builder.yml extraResources missing entry: from=${reqRes.from} -> to=${reqRes.to}`);
    }
    const sourcePath = path.join(repoRoot, reqRes.from);
    if (!fs.existsSync(sourcePath)) {
      errors.push(`electron-builder.yml extraResources source file does not exist: ${reqRes.from}`);
    }
  }

  return { errors, asarUnpackPatterns: rawUnpack };
}

export function checkLicenseNotice(repoRoot) {
  const errors = [];
  const noticePath = path.join(repoRoot, 'packaging', 'THIRD-PARTY-LICENSES.md');
  if (!fs.existsSync(noticePath)) {
    return { errors: [`Missing third-party license notice: ${noticePath}`] };
  }

  const heicPkgPath = path.join(repoRoot, 'node_modules', 'heic-decode', 'package.json');
  const libheifPkgPath = path.join(repoRoot, 'node_modules', 'libheif-js', 'package.json');
  if (!fs.existsSync(heicPkgPath)) {
    errors.push(`Missing installed package metadata: ${heicPkgPath}`);
  }
  if (!fs.existsSync(libheifPkgPath)) {
    errors.push(`Missing installed package metadata: ${libheifPkgPath}`);
  }
  if (errors.length > 0) {
    return { errors };
  }

  const heicPkg = JSON.parse(fs.readFileSync(heicPkgPath, 'utf8'));
  const libheifPkg = JSON.parse(fs.readFileSync(libheifPkgPath, 'utf8'));
  const notice = fs.readFileSync(noticePath, 'utf8');
  const lower = notice.toLowerCase();

  const checks = [
    { ok: notice.includes('heic-decode'), msg: 'THIRD-PARTY-LICENSES.md must mention heic-decode' },
    {
      ok: typeof heicPkg.version === 'string' && notice.includes(heicPkg.version),
      msg: `THIRD-PARTY-LICENSES.md must mention installed heic-decode version (${heicPkg.version})`,
    },
    { ok: /\bISC\b/.test(notice), msg: 'THIRD-PARTY-LICENSES.md must mention ISC license for heic-decode' },
    { ok: notice.includes('libheif-js'), msg: 'THIRD-PARTY-LICENSES.md must mention libheif-js' },
    {
      ok: typeof libheifPkg.version === 'string' && notice.includes(libheifPkg.version),
      msg: `THIRD-PARTY-LICENSES.md must mention installed libheif-js version (${libheifPkg.version})`,
    },
    { ok: notice.includes('LGPL-3.0'), msg: 'THIRD-PARTY-LICENSES.md must mention LGPL-3.0' },
    { ok: notice.includes('libheif'), msg: 'THIRD-PARTY-LICENSES.md must mention libheif' },
    { ok: notice.includes('libde265'), msg: 'THIRD-PARTY-LICENSES.md must mention libde265' },
    {
      ok: notice.includes('licenses/libheif-LGPL-3.0-GPL-3.0.txt'),
      msg: 'THIRD-PARTY-LICENSES.md must reference licenses/libheif-LGPL-3.0-GPL-3.0.txt',
    },
    { ok: lower.includes('lgpl-3.0'), msg: 'THIRD-PARTY-LICENSES.md must include lgpl-3.0 reference' },
    { ok: lower.includes('gpl-3.0'), msg: 'THIRD-PARTY-LICENSES.md must include gpl-3.0 reference' },
    {
      ok: lower.includes('source') && (lower.includes('available') || lower.includes('availability')),
      msg: 'THIRD-PARTY-LICENSES.md must include a source-availability statement',
    },
    {
      ok: notice.includes('github.com/catdad-experiments/libheif-js'),
      msg: 'THIRD-PARTY-LICENSES.md must reference github.com/catdad-experiments/libheif-js',
    },
    {
      ok: notice.includes('github.com/strukturag/libheif'),
      msg: 'THIRD-PARTY-LICENSES.md must reference github.com/strukturag/libheif',
    },
    {
      ok: notice.includes('app.asar.unpacked'),
      msg: 'THIRD-PARTY-LICENSES.md must document app.asar.unpacked location',
    },
    {
      ok: notice.includes('libheif.wasm'),
      msg: 'THIRD-PARTY-LICENSES.md must document libheif.wasm',
    },
  ];

  for (const check of checks) {
    if (!check.ok) {
      errors.push(check.msg);
    }
  }

  return {
    errors,
    versions: {
      heicDecode: heicPkg.version,
      libheifJs: libheifPkg.version,
    },
  };
}

export function checkBuiltOutTree(repoRoot, outDir, asarUnpackPatterns) {
  const errors = [];
  const mainIndex = path.join(outDir, 'main', 'index.js');
  if (!fs.existsSync(mainIndex)) {
    return {
      errors: [`Missing built main entry: ${mainIndex} (run npm run build first)`],
      resolved: null,
    };
  }

  const mainJsFiles = collectJsFiles(path.join(outDir, 'main'));
  let hasExternalHeicImport = false;
  for (const jsFile of mainJsFiles) {
    const content = fs.readFileSync(jsFile, 'utf8');
    if (/(?:import|require)\(\s*["']heic-decode["']\s*\)/.test(content)) {
      hasExternalHeicImport = true;
    }
    if (content.includes('data:application/octet-stream;base64,AGFzbQ')) {
      errors.push(`Built main bundle inlines base64 WASM payload in ${path.relative(repoRoot, jsFile)}`);
    }
    if (content.includes('libheif-bundle')) {
      errors.push(`Built main bundle unexpectedly references libheif-bundle inline in ${path.relative(repoRoot, jsFile)}`);
    }
  }

  if (!hasExternalHeicImport) {
    errors.push('Built out/main/ does not keep heic-decode externalized via import("heic-decode") or require("heic-decode")');
  }

  let heicEntry;
  let wasmBundleEntry;
  let wasmBundleImpl;
  let wasmPath;

  try {
    const mainReq = createRequire(mainIndex);
    heicEntry = mainReq.resolve('heic-decode');
    const heicReq = createRequire(heicEntry);
    wasmBundleEntry = heicReq.resolve('libheif-js/wasm-bundle');
    wasmBundleImpl = heicReq.resolve('libheif-js/libheif-wasm/libheif-bundle.js');
    wasmPath = heicReq.resolve('libheif-js/libheif-wasm/libheif.wasm');
  } catch (err) {
    errors.push(`Failed to resolve heic-decode/libheif.wasm from ${mainIndex}: ${err instanceof Error ? err.message : String(err)}`);
    return { errors, resolved: null };
  }

  if (!hasWasmMagic(wasmPath)) {
    errors.push(`Resolved libheif.wasm does not start with valid WASM magic bytes (\\0asm): ${wasmPath}`);
  }

  const realRepoRoot = fs.realpathSync(repoRoot);
  const resolvedTargets = [
    ['heicEntry', heicEntry],
    ['wasmBundleEntry', wasmBundleEntry],
    ['wasmBundleImpl', wasmBundleImpl],
    ['wasmPath', wasmPath],
  ];

  let unpackedRelativeWasmPath = null;
  for (const [label, targetPath] of resolvedTargets) {
    const realTarget = fs.realpathSync(targetPath);
    const relPosix = toPosix(path.relative(realRepoRoot, realTarget));
    if (relPosix.startsWith('..') || path.isAbsolute(relPosix)) {
      errors.push(`Resolved ${label} escapes repository root: ${realTarget}`);
      continue;
    }
    if (!matchesAnyPattern(relPosix, asarUnpackPatterns)) {
      errors.push(`Resolved ${label} (${relPosix}) does not match electron-builder.yml asarUnpack patterns`);
    }
    if (label === 'wasmPath') {
      unpackedRelativeWasmPath = `app.asar.unpacked/${relPosix}`;
    }
  }

  return {
    errors,
    resolved: {
      heicEntry,
      wasmBundleEntry,
      wasmBundleImpl,
      wasmPath,
      unpackedRelativeWasmPath,
    },
  };
}

export function checkPackagedResources(resourcesDir) {
  const errors = [];
  const asarPath = path.join(resourcesDir, 'app.asar');
  const unpackedDir = path.join(resourcesDir, 'app.asar.unpacked');
  const thirdPartyLicensePath = path.join(resourcesDir, 'THIRD-PARTY-LICENSES.md');
  const libheifLicensePath = path.join(resourcesDir, 'licenses', 'libheif-LGPL-3.0-GPL-3.0.txt');

  for (const [label, filePath] of [
    ['app.asar', asarPath],
    ['THIRD-PARTY-LICENSES.md', thirdPartyLicensePath],
    ['licenses/libheif-LGPL-3.0-GPL-3.0.txt', libheifLicensePath],
  ]) {
    if (!fs.existsSync(filePath) || fs.statSync(filePath).size === 0) {
      errors.push(`Missing or empty packaged ${label} at ${filePath}`);
    }
  }

  if (!fs.existsSync(unpackedDir) || !fs.statSync(unpackedDir).isDirectory()) {
    errors.push(`Missing packaged app.asar.unpacked directory at ${unpackedDir}`);
  }

  if (fs.existsSync(libheifLicensePath)) {
    const licenseText = fs.readFileSync(libheifLicensePath, 'utf8');
    if (!licenseText.includes('GNU LESSER GENERAL PUBLIC LICENSE')) {
      errors.push('Packaged licenses/libheif-LGPL-3.0-GPL-3.0.txt missing GNU LESSER GENERAL PUBLIC LICENSE text');
    }
    if (!licenseText.includes('GNU GENERAL PUBLIC LICENSE')) {
      errors.push('Packaged licenses/libheif-LGPL-3.0-GPL-3.0.txt missing GNU GENERAL PUBLIC LICENSE text');
    }
  }

  if (!fs.existsSync(asarPath)) {
    return { errors, packagedWasmPath: null };
  }

  let packagedWasmPath = null;
  try {
    try {
      asar.statFile(asarPath, 'out/main/index.js');
    } catch {
      errors.push('Packaged app.asar is missing out/main/index.js');
    }

    const expectedUnpacked = [
      'node_modules/heic-decode/index.js',
      'node_modules/libheif-js/wasm-bundle.js',
      'node_modules/libheif-js/libheif-wasm/libheif-bundle.js',
      'node_modules/libheif-js/libheif-wasm/libheif.wasm',
    ];

    for (const relPath of expectedUnpacked) {
      let stat = null;
      try {
        stat = asar.statFile(asarPath, relPath);
      } catch {
        errors.push(`Packaged app.asar missing metadata entry for ${relPath}`);
        continue;
      }

      if (!stat || stat.unpacked !== true) {
        errors.push(`Packaged file is NOT marked unpacked in app.asar (must be outside archive): ${relPath}`);
      }

      const diskUnpackedPath = path.join(unpackedDir, ...relPath.split('/'));
      if (!fs.existsSync(diskUnpackedPath) || fs.statSync(diskUnpackedPath).size === 0) {
        errors.push(`Unpacked file missing on disk outside app.asar: ${diskUnpackedPath}`);
      } else if (relPath.endsWith('.wasm') && !hasWasmMagic(diskUnpackedPath)) {
        errors.push(`Unpacked WASM file has invalid magic bytes: ${diskUnpackedPath}`);
      }
    }

    const unpackedHeicEntry = path.join(unpackedDir, 'node_modules', 'heic-decode', 'index.js');
    if (fs.existsSync(unpackedHeicEntry) && fs.existsSync(unpackedDir)) {
      try {
        const unpackedReq = createRequire(unpackedHeicEntry);
        const resolvedWasm = unpackedReq.resolve('libheif-js/libheif-wasm/libheif.wasm');
        const realUnpackedDir = fs.realpathSync(unpackedDir);
        const realResolvedWasm = fs.realpathSync(resolvedWasm);
        if (!realResolvedWasm.startsWith(realUnpackedDir + path.sep)) {
          errors.push(
            `Packaged libheif.wasm resolved outside app.asar.unpacked (${realResolvedWasm} vs ${realUnpackedDir})`,
          );
        } else {
          packagedWasmPath = realResolvedWasm;
        }
      } catch (err) {
        errors.push(
          `Failed to resolve libheif-js/libheif-wasm/libheif.wasm from unpacked heic-decode: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  } finally {
    asar.uncache(asarPath);
  }

  return { errors, packagedWasmPath };
}

function parseArgs(argv) {
  const opts = {
    repoRoot: process.cwd(),
    outDir: null,
    resourcesDir: null,
    skipOut: false,
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--repo' && argv[i + 1]) {
      opts.repoRoot = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--out' && argv[i + 1]) {
      opts.outDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--resources' && argv[i + 1]) {
      opts.resourcesDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--skip-out') {
      opts.skipOut = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }

  opts.outDir ??= path.join(opts.repoRoot, 'out');
  return opts;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }

  const errors = [];
  const builderRes = checkBuilderConfig(opts.repoRoot);
  errors.push(...builderRes.errors);

  const licenseRes = checkLicenseNotice(opts.repoRoot);
  errors.push(...licenseRes.errors);

  let outRes = { errors: [], resolved: null };
  if (!opts.skipOut) {
    outRes = checkBuiltOutTree(opts.repoRoot, opts.outDir, builderRes.asarUnpackPatterns);
    errors.push(...outRes.errors);
  }

  let resourcesRes = { errors: [], packagedWasmPath: null };
  if (opts.resourcesDir) {
    resourcesRes = checkPackagedResources(opts.resourcesDir);
    errors.push(...resourcesRes.errors);
  }

  const payload = {
    ok: errors.length === 0,
    errors,
    details: {
      repoRoot: opts.repoRoot,
      outDir: opts.skipOut ? null : opts.outDir,
      resourcesDir: opts.resourcesDir,
      versions: licenseRes.versions ?? null,
      outResolved: outRes.resolved,
      packagedWasmPath: resourcesRes.packagedWasmPath,
    },
  };

  if (opts.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else if (payload.ok) {
    console.log('check-lgpl-packaging: OK');
    if (outRes.resolved) {
      console.log(`  out/main wasmPath: ${outRes.resolved.wasmPath}`);
      console.log(`  unpacked target:   ${outRes.resolved.unpackedRelativeWasmPath}`);
    }
    if (resourcesRes.packagedWasmPath) {
      console.log(`  packaged wasmPath: ${resourcesRes.packagedWasmPath}`);
    }
  } else {
    console.error('check-lgpl-packaging: FAILED');
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
  }

  process.exit(payload.ok ? 0 : 1);
}

const isEntrypoint =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main();
}
