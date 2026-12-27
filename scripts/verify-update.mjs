#!/usr/bin/env node
// Real Linux AppImage self-update e2e verifier.
//
// Proves the shipped electron-updater pipeline works end-to-end with zero test hooks:
//   1. Builds an older AppImage (default 0.1.99) pointing at a local generic HTTP feed
//      (unless --skip-old-build --old <path> is supplied).
//   2. Serves the NEW AppImage + transformed latest-linux.yml on 127.0.0.1:<port>.
//   3. Launches the old AppImage under a directly managed Xvfb (not xvfb-run, which dies
//      when the old app exits), drives Settings via CDP, verifies self-update, replacement,
//      relaunch survival (>= 10 s), restarted version, backup cleanliness, and untouched vault.
//   4. Runs negative cases on fresh copies of the old AppImage:
//      (a) wrong sha512 in latest-linux.yml,
//      (b) HTTP 404 feed,
//      (c) server stopped after check before download.
//   5. Runs the automatic update on a fresh copy: "Install updates automatically" is ticked and
//      saved in Settings, the next start downloads by itself (no clicks), and an ordinary window
//      close installs without relaunching. The old versioned path must become a symlink to the
//      new file, and a start through that symlink must run the new version with APPIMAGE set to
//      the real file, then clear the leftover staged and backup files.
//
// Usage:
//   node scripts/verify-update.mjs --new <newAppImage> --latest-yml <latest-linux.yml>
//     [--old-version 0.1.99] [--port 43117] [--skip-old-build] [--old <oldAppImage>] [--keep]

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXPECTED_DISPLAY_NAME = 'Marcel Broodthaers';
const EXPECTED_VAULT_LABEL = 'Example Gallery';

function appImageName(version) {
  return `TEKA-${version}-x86_64.AppImage`;
}

function printUsage() {
  console.error(
    [
      'Usage: node scripts/verify-update.mjs --new <newAppImage> --latest-yml <latest-linux.yml>',
      '  [--old-version <x.y.z>] [--port 43117] [--skip-old-build] [--old <oldAppImage>] [--keep]',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  const opts = {
    newAppImage: '',
    latestYml: '',
    oldVersion: '',
    port: 43117,
    skipOldBuild: false,
    oldAppImage: '',
    keep: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--new') opts.newAppImage = argv[++i] ?? '';
    else if (arg === '--latest-yml') opts.latestYml = argv[++i] ?? '';
    else if (arg === '--old-version') opts.oldVersion = argv[++i] ?? '';
    else if (arg === '--port') opts.port = Number(argv[++i]);
    else if (arg === '--skip-old-build') opts.skipOldBuild = true;
    else if (arg === '--old') opts.oldAppImage = argv[++i] ?? '';
    else if (arg === '--keep') opts.keep = true;
    else if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!opts.newAppImage || !opts.latestYml) {
    printUsage();
    throw new Error('Both --new and --latest-yml are required.');
  }
  if (!Number.isInteger(opts.port) || opts.port <= 0 || opts.port > 65535) {
    throw new Error(`Invalid --port: ${opts.port}`);
  }
  if (opts.oldVersion && !/^\d+\.\d+\.\d+$/.test(opts.oldVersion)) {
    throw new Error('Invalid --old-version.');
  }
  opts.newAppImage = path.resolve(opts.newAppImage);
  opts.latestYml = path.resolve(opts.latestYml);
  if (opts.oldAppImage) opts.oldAppImage = path.resolve(opts.oldAppImage);
  if (!fs.existsSync(opts.newAppImage)) {
    throw new Error(`New AppImage not found: ${opts.newAppImage}`);
  }
  if (!fs.existsSync(opts.latestYml)) {
    throw new Error(`latest-linux.yml not found: ${opts.latestYml}`);
  }
  if (opts.skipOldBuild && (!opts.oldAppImage || !fs.existsSync(opts.oldAppImage))) {
    throw new Error('When using --skip-old-build, pass an existing AppImage via --old <path>.');
  }
  return opts;
}

function unquoteYamlScalar(raw) {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}


function parseSemver(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`Invalid semver: ${version}`);
  return match.slice(1).map(Number);
}

function compareSemver(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

function parseLatestLinuxYml(content) {
  const versionMatch = content.match(/^version:\s*(.+)$/m);
  const pathMatch = content.match(/^path:\s*(.+)$/m);
  const sha512Match = content.match(/^sha512:\s*(.+)$/m);
  const sizeMatch = content.match(/^\s+size:\s*(\d+)\s*$/m);
  const urlMatch = content.match(/^\s+-?\s*url:\s*(.+)$/m);
  const releaseDateMatch = content.match(/^releaseDate:\s*(.+)$/m);

  const version = versionMatch ? unquoteYamlScalar(versionMatch[1]) : '';
  const sha512 = sha512Match ? unquoteYamlScalar(sha512Match[1]) : '';
  const size = sizeMatch ? Number(sizeMatch[1]) : 0;
  if (!version || !sha512) {
    throw new Error('latest-linux.yml is missing required version or sha512 field.');
  }
  return {
    version,
    path: pathMatch ? unquoteYamlScalar(pathMatch[1]) : '',
    url: urlMatch ? unquoteYamlScalar(urlMatch[1]) : '',
    sha512,
    size,
    releaseDate: releaseDateMatch
      ? unquoteYamlScalar(releaseDateMatch[1])
      : new Date().toISOString(),
  };
}

function formatLatestLinuxYml({ version, sha512, size, releaseDate, filename }) {
  const asset = filename ?? appImageName(version);
  return [
    `version: ${version}`,
    'files:',
    `  - url: ${asset}`,
    `    sha512: ${sha512}`,
    `    size: ${size}`,
    `path: ${asset}`,
    `sha512: ${sha512}`,
    `releaseDate: '${releaseDate}'`,
    '',
  ].join('\n');
}

function sha512Base64(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('base64')));
    stream.on('error', reject);
  });
}

function sha256Hex(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

async function fileDigest(filePath) {
  const stat = fs.statSync(filePath);
  return { size: stat.size, sha512: await sha512Base64(filePath) };
}

function snapshotDirectory(dirPath) {
  const entries = new Map();
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.teka') continue;
      const fullPath = path.join(current, entry.name);
      const rel = path.relative(dirPath, fullPath);
      if (entry.isDirectory()) walk(fullPath);
      else entries.set(rel, sha256Hex(fullPath));
    }
  };
  walk(dirPath);
  return entries;
}

function assertSnapshotEqual(before, after, label) {
  const diff = [];
  for (const [k, v] of before) {
    if (!after.has(k)) diff.push(`removed: ${k}`);
    else if (after.get(k) !== v) diff.push(`modified: ${k}`);
  }
  for (const k of after.keys()) {
    if (!before.has(k)) diff.push(`added: ${k}`);
  }
  if (diff.length > 0) {
    throw new Error(`${label} vault changed unexpectedly: ${diff.join(', ')}`);
  }
}

function isSameOrInside(candidate, protectedDir) {
  const rel = path.relative(protectedDir, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertIsolatedDirs(dirs) {
  const home = os.homedir();
  const realAppDirs = [
    path.join(home, '.config', 'teka'),
    path.join(home, '.local', 'share', 'teka'),
    path.join(home, '.cache', 'teka'),
    ...(process.env.XDG_CONFIG_HOME?.trim()
      ? [path.join(process.env.XDG_CONFIG_HOME.trim(), 'teka')]
      : []),
    ...(process.env.XDG_DATA_HOME?.trim()
      ? [path.join(process.env.XDG_DATA_HOME.trim(), 'teka')]
      : []),
    ...(process.env.XDG_CACHE_HOME?.trim()
      ? [path.join(process.env.XDG_CACHE_HOME.trim(), 'teka')]
      : []),
  ].map((dir) => path.resolve(dir));

  for (const candidate of dirs.map((d) => path.resolve(d))) {
    const hit = realAppDirs.find((realDir) => isSameOrInside(candidate, realDir));
    if (hit) {
      throw new Error(`Isolated path "${candidate}" overlaps real app directory "${hit}".`);
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
    server.on('error', reject);
  });
}

async function waitForCdpTarget(port, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {
      // retry until Electron opens CDP
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for Electron CDP target on port ${port}`);
}

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();

    const failPending = (error) => {
      for (const { rej } of pending.values()) rej(error);
      pending.clear();
    };

    let settled = false;
    ws.addEventListener('open', () => {
      settled = true;
      resolve({
        send(method, params = {}) {
          if (ws.readyState !== WebSocket.OPEN) {
            return Promise.reject(new Error('CDP connection closed'));
          }
          const id = nextId++;
          return new Promise((res, rej) => {
            pending.set(id, { res, rej });
            try {
              ws.send(JSON.stringify({ id, method, params }));
            } catch (error) {
              pending.delete(id);
              rej(error);
            }
          });
        },
        close() {
          ws.close();
        },
      });
    });

    ws.addEventListener('close', () => {
      failPending(new Error('CDP connection closed'));
      if (!settled) {
        settled = true;
        reject(new Error('CDP connection closed before open'));
      }
    });

    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      }
    });

    ws.addEventListener('error', (err) => {
      failPending(err instanceof Error ? err : new Error(String(err)));
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopPid(pid, timeoutMs = 5000) {
  if (!pid || !isPidAlive(pid)) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return;
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && isPidAlive(pid)) {
    await sleep(100);
  }
  if (isPidAlive(pid)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already exited
    }
  }
}

function findProcessesWithAppImage(targetAppImage, excludePids = new Set()) {
  const needle = `APPIMAGE=${targetAppImage}`;
  const matches = [];
  let entries;
  try {
    entries = fs.readdirSync('/proc');
  } catch {
    return matches;
  }
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (pid === process.pid || excludePids.has(pid)) continue;
    try {
      const environ = fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
      if (!environ.split('\0').includes(needle)) continue;
      const statText = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const rparen = statText.lastIndexOf(')');
      const after = statText.slice(rparen + 2).split(' ');
      const ppid = Number(after[1]);
      matches.push({ pid, ppid });
    } catch {
      // process exited or unreadable
    }
  }
  return matches;
}

function findProcessesWithUserDataDir(userDataDir, excludePids = new Set()) {
  const needle = `--user-data-dir=${userDataDir}`;
  const matches = [];
  let entries;
  try {
    entries = fs.readdirSync('/proc');
  } catch {
    return matches;
  }
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (pid === process.pid || excludePids.has(pid)) continue;
    try {
      const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      if (!cmdline.includes(needle)) continue;
      const statText = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const rparen = statText.lastIndexOf(')');
      const after = statText.slice(rparen + 2).split(' ');
      const ppid = Number(after[1]);
      matches.push({ pid, ppid });
    } catch {
      // process exited or unreadable
    }
  }
  return matches;
}

function pickRootProcess(matches) {
  const pidSet = new Set(matches.map((m) => m.pid));
  const roots = matches.filter((m) => !pidSet.has(m.ppid));
  return roots.length > 0 ? roots[0] : matches[0];
}

async function startXvfb() {
  let displayNum = -1;
  for (let candidate = 99; candidate <= 150; candidate += 1) {
    if (
      !fs.existsSync(`/tmp/.X${candidate}-lock`) &&
      !fs.existsSync(`/tmp/.X11-unix/X${candidate}`)
    ) {
      displayNum = candidate;
      break;
    }
  }
  if (displayNum < 0) {
    throw new Error('Could not find a free Xvfb display number in :99..:150.');
  }
  const display = `:${displayNum}`;
  const socketPath = `/tmp/.X11-unix/X${displayNum}`;
  const proc = spawn('Xvfb', [display, '-screen', '0', '1440x920x24', '-nolisten', 'tcp'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  proc.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (fs.existsSync(socketPath)) {
      return { display, proc };
    }
    if (proc.exitCode !== null) {
      throw new Error(`Xvfb exited early (${proc.exitCode}): ${stderr}`);
    }
    await sleep(50);
  }
  await stopPid(proc.pid);
  throw new Error(`Timed out waiting for Xvfb socket ${socketPath}: ${stderr}`);
}

function startFeedServer({ port, ymlContent, binaryPath, mode = 'ok' }) {
  const servedFilename = path.basename(binaryPath);
  return new Promise((resolve, reject) => {
    let currentMode = mode;
    let currentYml = ymlContent;
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      if (currentMode === '404') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
        return;
      }

      if (reqUrl.pathname === '/latest-linux.yml') {
        const body = Buffer.from(currentYml, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/yaml; charset=utf-8',
          'Content-Length': body.length,
          'Cache-Control': 'no-store',
        });
        if (req.method === 'HEAD') res.end();
        else res.end(body);
        return;
      }

      if (reqUrl.pathname === `/${servedFilename}`) {
        const stat = fs.statSync(binaryPath);
        const range = req.headers.range;
        if (range) {
          const match = /^bytes=(\d*)-(\d*)$/.exec(range);
          if (!match) {
            res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
            res.end();
            return;
          }
          const start = match[1] ? Number(match[1]) : 0;
          const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
          if (start > end || start >= stat.size) {
            res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
            res.end();
            return;
          }
          res.writeHead(206, {
            'Content-Type': 'application/octet-stream',
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Content-Length': end - start + 1,
          });
          if (req.method === 'HEAD') res.end();
          else fs.createReadStream(binaryPath, { start, end }).pipe(res);
          return;
        }

        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Accept-Ranges': 'bytes',
          'Content-Length': stat.size,
        });
        if (req.method === 'HEAD') res.end();
        else fs.createReadStream(binaryPath).pipe(res);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    });

    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({
        server,
        setMode(nextMode) {
          currentMode = nextMode;
        },
        setYml(nextYml) {
          currentYml = nextYml;
        },
        close() {
          return new Promise((resClose) => {
            server.closeAllConnections?.();
            server.close(() => resClose());
          });
        },
      });
    });
  });
}

async function buildOldAppImage({ tmpRoot, oldVersion, port }) {
  const builtEntry = path.join(rootDir, 'out', 'main', 'index.js');
  if (!fs.existsSync(builtEntry)) {
    throw new Error('Built app not found at out/main/index.js. Run `npm run build` first.');
  }

  let yaml;
  try {
    yaml = (await import('js-yaml')).default;
  } catch {
    throw new Error('js-yaml not found in node_modules. Run `npm ci` or pass --skip-old-build --old <path>.');
  }

  const base = yaml.load(fs.readFileSync(path.join(rootDir, 'electron-builder.yml'), 'utf8'));
  const oldOutDir = path.join(tmpRoot, 'old-build');
  fs.mkdirSync(oldOutDir, { recursive: true });

  const cfg = {
    ...base,
    directories: {
      ...(base.directories ?? {}),
      output: oldOutDir,
    },
    extraMetadata: {
      ...(base.extraMetadata ?? {}),
      version: oldVersion,
    },
    publish: {
      provider: 'generic',
      url: `http://127.0.0.1:${port}`,
    },
    appImage: {
      ...(base.appImage ?? {}),
      artifactName: appImageName(oldVersion),
    },
    linux: {
      ...(base.linux ?? {}),
    },
  };

  const perlDir = path.join(rootDir, 'build', 'relocatable-perl');
  if (fs.existsSync(perlDir)) {
    cfg.linux.extraResources = [
      ...(cfg.linux.extraResources ?? []),
      { from: perlDir, to: 'perl' },
    ];
  }

  const cfgPath = path.join(tmpRoot, 'electron-builder.old.json');
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');

  const builderBin = path.join(rootDir, 'node_modules', '.bin', 'electron-builder');
  const cmd = fs.existsSync(builderBin) ? builderBin : 'npx';
  const args = fs.existsSync(builderBin)
    ? ['--linux', 'AppImage', '--config', cfgPath, '--publish', 'never']
    : ['electron-builder', '--linux', 'AppImage', '--config', cfgPath, '--publish', 'never'];

  console.log(`Building old AppImage (${oldVersion}) targeting http://127.0.0.1:${port}...`);
  await new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, {
      cwd: rootDir,
      env: { ...process.env, SHARP_IGNORE_GLOBAL_LIBVIPS: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const lines = [];
    proc.stdout.on('data', (c) => lines.push(String(c)));
    proc.stderr.on('data', (c) => lines.push(String(c)));
    proc.on('error', reject);
    proc.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`electron-builder exited with ${code}:\n${lines.join('').slice(-4000)}`));
      }
    });
  });

  const builtPath = path.join(oldOutDir, appImageName(oldVersion));
  if (!fs.existsSync(builtPath)) {
    throw new Error(`Expected built old AppImage at ${builtPath}`);
  }
  return builtPath;
}

function createScenarioEnv(tmpRoot, name, oldSourcePath, oldVersion) {
  const dir = path.join(tmpRoot, `scenario-${name}`);
  const appDir = path.join(dir, 'app');
  const appImagePath = path.join(appDir, appImageName(oldVersion));
  const homeDir = path.join(dir, 'home');
  const configDir = path.join(dir, 'config');
  const cacheDir = path.join(dir, 'cache');
  const dataDir = path.join(dir, 'data');
  const userDataDir = path.join(dir, 'user-data');
  const vaultDir = path.join(dir, 'vault');
  const tekaConfigDir = path.join(configDir, 'teka');

  for (const d of [appDir, homeDir, configDir, cacheDir, dataDir, userDataDir, vaultDir, tekaConfigDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
  assertIsolatedDirs([tekaConfigDir, path.join(dataDir, 'teka'), path.join(cacheDir, 'teka'), userDataDir]);

  const sampleDir = path.join(vaultDir, '2026', '26_sample_10x10cm');
  fs.mkdirSync(sampleDir, { recursive: true });
  fs.writeFileSync(
    path.join(sampleDir, 'note.txt'),
    `${EXPECTED_DISPLAY_NAME} — ${EXPECTED_VAULT_LABEL}\n`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(tekaConfigDir, 'preferences.json'),
    JSON.stringify(
      {
        userProfile: {
          displayName: EXPECTED_DISPLAY_NAME,
          role: 'artist',
        },
        vaults: [
          {
            id: 'v_verify_update',
            path: vaultDir,
            label: EXPECTED_VAULT_LABEL,
            artistName: null,
          },
        ],
        activeVaultId: 'v_verify_update',
      },
      null,
      2,
    ),
    'utf8',
  );

  fs.copyFileSync(oldSourcePath, appImagePath);
  fs.chmodSync(appImagePath, 0o755);

  return {
    dir,
    appDir,
    appImagePath,
    homeDir,
    configDir,
    cacheDir,
    dataDir,
    userDataDir,
    vaultDir,
    logPath: path.join(dir, 'app.log'),
  };
}

/** `presetAppImage: false` leaves APPIMAGE to the AppImage runtime, as a real user start does. */
async function launchAppImage(
  env,
  display,
  activePids,
  { presetAppImage = true, inspectPort } = {},
) {
  const cdpPort = await getFreePort();
  const childEnv = { ...process.env };
  delete childEnv.WAYLAND_DISPLAY;
  delete childEnv.ELECTRON_RUN_AS_NODE;
  childEnv.DISPLAY = display;
  childEnv.HOME = env.homeDir;
  childEnv.XDG_CONFIG_HOME = env.configDir;
  childEnv.XDG_CACHE_HOME = env.cacheDir;
  childEnv.XDG_DATA_HOME = env.dataDir;
  if (presetAppImage) childEnv.APPIMAGE = env.appImagePath;
  else delete childEnv.APPIMAGE;
  childEnv.TEKA_INITIAL_ARCHIVE = env.vaultDir;
  childEnv.SHARP_IGNORE_GLOBAL_LIBVIPS = '1';
  // electron-updater relaunches without our args; the env var carries --no-sandbox across.
  childEnv.ELECTRON_DISABLE_SANDBOX = '1';

  const output = [];
  const logStream = fs.createWriteStream(env.logPath, { flags: 'a' });
  // Output can still drain after `exit`; a late write must not crash the verifier.
  logStream.on('error', () => {});
  const args = [
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${env.userDataDir}`,
    '--no-sandbox',
    '--disable-gpu',
  ];
  if (inspectPort) args.unshift(`--inspect=${inspectPort}`);
  const proc = spawn(env.appImagePath, args, {
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  activePids.add(proc.pid);
  proc.stdout.on('data', (chunk) => {
    const text = String(chunk);
    output.push(text);
    logStream.write(text);
  });
  proc.stderr.on('data', (chunk) => {
    const text = String(chunk);
    output.push(text);
    logStream.write(text);
  });

  const exited = new Promise((resolve) => {
    proc.once('exit', (code, signal) => {
      logStream.end();
      resolve({ code, signal });
    });
  });

  const wsUrl = await waitForCdpTarget(cdpPort, 30000);
  const cdp = await createCdpClient(wsUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  return { proc, cdp, output, exited };
}

async function evalValue(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) {
    throw new Error(`Renderer eval failed: ${res.exceptionDetails.text}`);
  }
  return res.result?.value;
}

async function openSettingsAndLocateUpdater(cdp, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const opened = await evalValue(
      cdp,
      `(() => {
        if (document.querySelector('[data-testid="settings-modal"]')) return 'open';
        const btn = document.querySelector('[data-testid="topbar-settings-btn"]');
        if (btn && !btn.disabled) { btn.click(); return 'clicked'; }
        return 'waiting';
      })()`,
    );
    if (opened === 'open') break;
    await sleep(250);
  }

  while (Date.now() < deadline) {
    const found = await evalValue(
      cdp,
      `(() => {
        if (document.querySelector('[data-testid="update-version"]')) return 'found';
        const tabs = Array.from(document.querySelectorAll('[data-testid^="settings-tab-"]'));
        const unselected = tabs.find((tab) => tab.getAttribute('aria-selected') !== 'true');
        if (unselected) {
          unselected.click();
          if (document.querySelector('[data-testid="update-version"]')) return 'found';
        }
        return 'waiting';
      })()`,
    );
    if (found === 'found') return;
    await sleep(250);
  }
  throw new Error('Timed out waiting for Settings [data-testid="update-version"].');
}

async function readUpdateState(cdp) {
  return evalValue(
    cdp,
    `(() => {
      const q = (id) => document.querySelector('[data-testid="' + id + '"]');
      const versionEl = q('update-version');
      const statusEl = q('update-status');
      const errorEl = q('update-error');
      const checkBtn = q('update-check');
      const downloadBtn = q('update-download');
      const restartBtn = q('update-restart');
      const confirmBtn = q('update-restart-confirm');
      return {
        versionText: (versionEl?.textContent || '').trim(),
        statusText: (statusEl?.textContent || '').trim(),
        statusPhase: statusEl?.getAttribute('data-phase') || statusEl?.closest('[data-phase]')?.getAttribute('data-phase') || '',
        errorText: (errorEl?.textContent || '').trim(),
        hasCheck: Boolean(checkBtn),
        checkDisabled: Boolean(checkBtn?.disabled),
        hasDownload: Boolean(downloadBtn),
        downloadDisabled: Boolean(downloadBtn?.disabled),
        hasRestart: Boolean(restartBtn),
        restartDisabled: Boolean(restartBtn?.disabled),
        hasRestartConfirm: Boolean(confirmBtn),
        restartConfirmDisabled: Boolean(confirmBtn?.disabled),
      };
    })()`,
  );
}

async function clickTestId(cdp, id) {
  const ok = await evalValue(
    cdp,
    `(() => {
      const el = document.querySelector('[data-testid="${id}"]');
      if (!el || el.disabled) return false;
      el.click();
      return true;
    })()`,
  );
  if (!ok) {
    throw new Error(`Could not click [data-testid="${id}"] (missing or disabled).`);
  }
}

function isErrorState(state) {
  if (state.errorText) return true;
  if (state.statusPhase && state.statusPhase.toLowerCase() === 'error') return true;
  return /\b(error|failed|failure|checksum|sha512|mismatch|integrity|not found|404|unreachable|econnrefused|invalid)\b/i.test(
    state.statusText,
  );
}

async function waitForCondition(cdp, predicate, { timeoutMs, label, logChanges = false }) {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = '';
  let lastState = null;
  while (Date.now() < deadline) {
    lastState = await readUpdateState(cdp);
    if (logChanges && lastState.statusText !== lastStatus) {
      lastStatus = lastState.statusText;
      console.log(`  [${label}] status: ${lastStatus || '(empty)'}`);
    }
    if (predicate(lastState)) return lastState;
    await sleep(300);
  }
  throw new Error(
    `Timed out waiting for ${label}. Last state: ${JSON.stringify(lastState)}`,
  );
}

async function stopAppSession(session, appImagePath, activePids) {
  try {
    session?.cdp?.close();
  } catch {
    // ignore close error
  }
  if (session?.proc?.pid) {
    await stopPid(session.proc.pid);
    activePids.delete(session.proc.pid);
  }
  for (const m of findProcessesWithAppImage(appImagePath)) {
    await stopPid(m.pid);
    activePids.delete(m.pid);
  }
}

async function triggerManualCheck(cdp) {
  const initial = await readUpdateState(cdp);
  if (initial.hasCheck && !initial.checkDisabled) {
    try {
      await clickTestId(cdp, 'update-check');
      return;
    } catch {
      // The startup check may have started between reading the state and clicking.
    }
  }
  const ready = await waitForCondition(
    cdp,
    (s) => (s.hasDownload && !s.downloadDisabled) || (s.hasCheck && !s.checkDisabled) || isErrorState(s),
    { timeoutMs: 30000, label: 'update-check enabled or initial check settled' },
  );
  if (!ready.hasDownload && !isErrorState(ready) && ready.hasCheck && !ready.checkDisabled) {
    await clickTestId(cdp, 'update-check');
  }
}

// --- Automatic update on quit -----------------------------------------------------------------

/**
 * Quits the way a user does: the window is closed, which ends the app through `before-quit`.
 * No signal is sent, so an install-on-quit cannot be cut short.
 */
async function quitByClosingWindow(session, activePids, label) {
  await evalValue(session.cdp, 'setTimeout(() => window.close(), 100); true');
  let timer;
  const result = await Promise.race([
    session.exited,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), 60000);
    }),
  ]);
  clearTimeout(timer);
  if (!result) {
    throw new Error(
      `${label}: TEKA (pid=${session.proc.pid}) did not exit within 60s of closing its window.`,
    );
  }
  activePids.delete(session.proc.pid);
  session.cdp.close();
  if (result.code !== 0) {
    throw new Error(
      `${label}: TEKA did not quit cleanly (code=${result.code}, signal=${result.signal}).`,
    );
  }
}

/** Ticks "Install updates automatically" and saves, both through the Settings UI. */
async function enableAutoInstall(cdp) {
  const isChecked = () =>
    evalValue(
      cdp,
      `Boolean(document.querySelector('[data-testid="update-auto-install"]')?.checked)`,
    );
  if (await isChecked()) {
    throw new Error('update-auto-install is already ticked in a fresh profile.');
  }
  await clickTestId(cdp, 'update-auto-install');
  if (!(await isChecked())) throw new Error('Clicking update-auto-install did not tick it.');
  await clickTestId(cdp, 'settings-save-btn');
  const deadline = Date.now() + 20000;
  let status = '';
  while (Date.now() < deadline) {
    status = await evalValue(
      cdp,
      `document.querySelector('[data-testid="settings-save-status"]')?.getAttribute('data-save-status') || ''`,
    );
    if (status === 'saved') return;
    await sleep(250);
  }
  throw new Error(`Settings were not saved (save status "${status}").`);
}

/** Records clicks on the manual update controls, to show that the automatic flow needed none. */
function watchManualUpdateClicks(cdp) {
  return evalValue(
    cdp,
    `(() => {
      window.__manualUpdateClicks = [];
      document.addEventListener('click', (event) => {
        const id = event.target.closest?.('[data-testid]')?.getAttribute('data-testid') || '';
        if (/^update-(check|download|restart|restart-confirm|notice-action)$/.test(id)) {
          window.__manualUpdateClicks.push(id);
        }
      }, true);
      return true;
    })()`,
  );
}

/** Waits on the sidebar notice alone: nothing is opened or clicked. */
async function waitForReadyNotice(cdp, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    const text = await evalValue(
      cdp,
      `(document.querySelector('[data-testid="update-notice-action"], [data-testid="update-notice-text"]')?.textContent || '').trim()`,
    );
    if (text !== last) {
      last = text;
      console.log(`  [notice] ${text || '(none)'}`);
    }
    if (text === 'Update will install on restart') return;
    if (text === 'Update failed') break;
    await sleep(300);
  }
  throw new Error(
    `The sidebar notice never showed "Update will install on restart" (last: "${last || '(none)'}").`,
  );
}

/** Electron clears its own /proc/<pid>/environ, so read main-process env via the Node inspector. */
async function readMainEnv(inspectPort, name) {
  const deadline = Date.now() + 15000;
  let target = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${inspectPort}/json/list`);
      const list = await res.json();
      target = list.find((t) => t.type === 'node' && t.webSocketDebuggerUrl);
      if (target) break;
    } catch {
      // inspector not listening yet
    }
    await sleep(200);
  }
  if (!target) throw new Error(`The main-process inspector on ${inspectPort} never appeared.`);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Inspector socket timeout')), 5000);
      ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('Inspector socket error'));
      };
    });
    const response = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Inspector evaluation timeout')), 5000);
      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.id !== 1) return;
        clearTimeout(timer);
        resolve(msg);
      };
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: {
            expression: `process.env[${JSON.stringify(name)}] ?? null`,
            returnByValue: true,
          },
        }),
      );
    });
    return response.result?.result?.value ?? null;
  } finally {
    ws.close();
  }
}

/** Fails if the app starts again by itself after a quit, or does not go away completely. */
async function assertNoRelaunch(findAlive, familyPids, activePids) {
  const alive = () => findAlive();
  const fresh = () => alive().filter((m) => !familyPids.has(m.pid));
  await sleep(5000);
  let strays = fresh();
  if (strays.length > 0) {
    // A short-lived helper of the quitting app is not a relaunch; a process that stays is.
    await sleep(3000);
    const earlier = new Set(strays.map((m) => m.pid));
    strays = fresh().filter((m) => earlier.has(m.pid));
  }
  if (strays.length > 0) {
    for (const m of strays) activePids.add(m.pid);
    throw new Error(
      `TEKA relaunched after an ordinary quit (pids ${strays.map((m) => m.pid).join(', ')}).`,
    );
  }
  const deadline = Date.now() + 10000;
  while (alive().length > 0 && Date.now() < deadline) await sleep(250);
  const remaining = alive();
  if (remaining.length > 0) {
    throw new Error(`TEKA is still running: pids ${remaining.map((m) => m.pid).join(', ')}`);
  }
}

function assertSymlinkTo(linkPath, targetPath) {
  const stat = fs.lstatSync(linkPath, { throwIfNoEntry: false });
  if (!stat) throw new Error(`The old path is gone: ${linkPath}`);
  if (!stat.isSymbolicLink()) throw new Error(`The old path is not a symlink: ${linkPath}`);
  const resolved = fs.realpathSync(linkPath);
  if (resolved !== fs.realpathSync(targetPath)) {
    throw new Error(`${linkPath} resolves to ${resolved}, expected ${targetPath}`);
  }
}

async function runAutoInstallScenario(ctx) {
  const { opts, newMeta, newDigest, oldDigest, activePids, activeServers } = ctx;
  const scenario = createScenarioEnv(
    ctx.tmpRoot,
    'auto-on-quit',
    ctx.oldSourcePath,
    opts.oldVersion,
  );
  const oldPath = scenario.appImagePath;
  const newName = appImageName(newMeta.version);
  const newPath = path.join(scenario.appDir, newName);
  const preferencesPath = path.join(scenario.configDir, 'teka', 'preferences.json');
  const readPreferences = () => JSON.parse(fs.readFileSync(preferencesPath, 'utf8'));
  const vaultBefore = snapshotDirectory(scenario.vaultDir);
  // No feed while the setting is being saved: otherwise a slow run could find the update at
  // startup, and saving would download it and install it on this first quit.
  const feed = await startFeedServer({
    port: opts.port,
    ymlContent: ctx.validServedYml,
    binaryPath: opts.newAppImage,
    mode: '404',
  });
  activeServers.add(feed);

  const launch = (options = {}) =>
    launchAppImage(scenario, ctx.display, activePids, { presetAppImage: false, ...options });
  const alive = () => findProcessesWithUserDataDir(scenario.userDataDir);
  const family = (session) => new Set([session.proc.pid, ...alive().map((m) => m.pid)]);
  const assertVersion = async (session, version) => {
    const state = await readUpdateState(session.cdp);
    if (state.versionText !== `Current version: ${version}`) {
      throw new Error(`Expected version ${version}, got "${state.versionText}"`);
    }
  };

  let session = null;
  try {
    console.log('Scenario 5/5: automatic update, installed on quit');
    session = await launch();
    await openSettingsAndLocateUpdater(session.cdp);
    await assertVersion(session, opts.oldVersion);
    await enableAutoInstall(session.cdp);
    let familyPids = family(session);
    await quitByClosingWindow(session, activePids, 'quit after enabling');
    await assertNoRelaunch(alive, familyPids, activePids);
    if (readPreferences().appSettings?.installUpdatesAutomatically !== true) {
      throw new Error('installUpdatesAutomatically was not saved to preferences.json.');
    }

    feed.setMode('ok');
    session = await launch();
    await watchManualUpdateClicks(session.cdp);
    // Startup delay (10 s) plus the download.
    await waitForReadyNotice(session.cdp, 180000);
    const clicks = await evalValue(session.cdp, 'window.__manualUpdateClicks');
    if (clicks.length > 0) {
      throw new Error(`Manual update controls were clicked: ${clicks.join(', ')}`);
    }
    await openSettingsAndLocateUpdater(session.cdp);
    const ready = await readUpdateState(session.cdp);
    if (ready.statusPhase !== 'ready' || !ready.statusText.includes('will be installed when you quit')) {
      throw new Error(`Settings do not report install on quit: ${JSON.stringify(ready)}`);
    }
    if (!fs.existsSync(`${oldPath}.teka-staged`)) {
      throw new Error(`No staged copy beside the app: ${oldPath}.teka-staged`);
    }
    if ((await fileDigest(oldPath)).sha512 !== oldDigest.sha512) {
      throw new Error('The app was replaced before it quit.');
    }

    familyPids = family(session);
    await quitByClosingWindow(session, activePids, 'installing quit');
    await assertNoRelaunch(alive, familyPids, activePids);

    assertSymlinkTo(oldPath, newPath);
    const installed = fs.lstatSync(newPath, { throwIfNoEntry: false });
    if (!installed?.isFile() || (installed.mode & 0o111) === 0 || installed.size === 0) {
      throw new Error(
        `The new AppImage is missing, empty or not an executable regular file: ${newPath}`,
      );
    }
    const digest = await fileDigest(newPath);
    if (digest.size !== newDigest.size || digest.sha512 !== newDigest.sha512) {
      throw new Error(`Installed bytes differ from the served AppImage: ${JSON.stringify(digest)}`);
    }
    // The backup waits beside the new file until that version has started once.
    const allowed = new Set([path.basename(oldPath), newName, `${newName}.teka-backup`]);
    const unexpected = fs.readdirSync(scenario.appDir).filter((entry) => !allowed.has(entry));
    if (unexpected.length > 0) {
      throw new Error(`Leftover files after install on quit: ${unexpected.join(', ')}`);
    }
    assertSnapshotEqual(vaultBefore, snapshotDirectory(scenario.vaultDir), 'auto-on-quit');

    // The new build has its own release feed: keep the last start off the network.
    const preferences = readPreferences();
    preferences.appSettings.installUpdatesAutomatically = false;
    preferences.appSettings.checkForUpdatesOnStartup = false;
    fs.writeFileSync(preferencesPath, JSON.stringify(preferences, null, 2), 'utf8');

    const inspectPort = await getFreePort();
    session = await launch({ inspectPort }); // still through the old path, now a symlink
    await openSettingsAndLocateUpdater(session.cdp);
    await assertVersion(session, newMeta.version);
    const appImageEnv = await readMainEnv(inspectPort, 'APPIMAGE');
    console.log(`  started through ${oldPath}; APPIMAGE=${appImageEnv}`);
    if (!appImageEnv || !fs.existsSync(appImageEnv)) {
      throw new Error(`The running app has no usable APPIMAGE: ${appImageEnv}`);
    }
    if (fs.lstatSync(appImageEnv).isSymbolicLink()) {
      throw new Error(
        `APPIMAGE is the symlink ${appImageEnv}, not the real file. Update staging refuses a symlink, so later automatic updates would never install.`,
      );
    }
    if (fs.realpathSync(appImageEnv) !== fs.realpathSync(newPath)) {
      throw new Error(`APPIMAGE points to ${appImageEnv}, expected ${newPath}`);
    }

    const expected = [path.basename(oldPath), newName].sort().join(', ');
    const listing = () => fs.readdirSync(scenario.appDir).sort().join(', ');
    const cleanupDeadline = Date.now() + 15000;
    while (listing() !== expected && Date.now() < cleanupDeadline) await sleep(250);
    if (listing() !== expected) {
      throw new Error(`Staged or backup files remain after the next start: ${listing()}`);
    }

    // APPIMAGE now names the new file, so that is what identifies the processes.
    familyPids = new Set([session.proc.pid, ...alive().map((m) => m.pid)]);
    await quitByClosingWindow(session, activePids, 'final quit');
    await assertNoRelaunch(alive, familyPids, activePids);
    assertSymlinkTo(oldPath, newPath);
    assertSnapshotEqual(vaultBefore, snapshotDirectory(scenario.vaultDir), 'auto-on-quit');
    console.log(
      `PASS automatic update on quit (${opts.oldVersion} -> ${newMeta.version}, no clicks, no relaunch, symlink kept, leftovers cleaned, vault unchanged)`,
    );
  } finally {
    await stopAppSession(session, oldPath, activePids);
    await stopAppSession(null, newPath, activePids);
    await feed.close();
    activeServers.delete(feed);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tmpRoot = fs.mkdtempSync(path.join('/tmp', 'teka-verify-update-'));
  const activePids = new Set();
  const activeServers = new Set();
  let xvfb = null;
  let exitCode = 0;

  const cleanup = async () => {
    for (const pid of Array.from(activePids)) {
      await stopPid(pid);
      activePids.delete(pid);
    }
    for (const s of Array.from(activeServers)) {
      try {
        await s.close();
      } catch {
        // ignore server close error
      }
      activeServers.delete(s);
    }
    if (xvfb?.proc?.pid) {
      await stopPid(xvfb.proc.pid);
      xvfb = null;
    }
    if (!opts.keep) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } else {
      console.log(`Kept temp directory (--keep): ${tmpRoot}`);
    }
  };

  const onSignal = (sig) => {
    console.error(`Received ${sig}; cleaning up...`);
    cleanup().finally(() => process.exit(130));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    const newMeta = parseLatestLinuxYml(fs.readFileSync(opts.latestYml, 'utf8'));
    if (opts.oldVersion) {
      if (compareSemver(opts.oldVersion, newMeta.version) >= 0) {
        throw new Error(
          `--old-version ${opts.oldVersion} must be older than new version ${newMeta.version}`,
        );
      }
    } else {
      opts.oldVersion = compareSemver(newMeta.version, '0.1.99') > 0 ? '0.1.99' : '0.0.1';
    }
    const newDigest = await fileDigest(opts.newAppImage);
    const expectedNewName = appImageName(newMeta.version);
    if (path.basename(opts.newAppImage) !== expectedNewName) {
      throw new Error(`NEW AppImage must be named ${expectedNewName}, got ${path.basename(opts.newAppImage)}`);
    }
    if (newMeta.path !== expectedNewName || newMeta.url !== expectedNewName) {
      throw new Error(
        `latest-linux.yml must name ${expectedNewName}, got path=${newMeta.path} url=${newMeta.url}`,
      );
    }
    if (newMeta.sha512 !== newDigest.sha512) {
      throw new Error(
        `NEW AppImage sha512 mismatch against ${opts.latestYml}: file=${newDigest.sha512} yml=${newMeta.sha512}`,
      );
    }
    if (newMeta.size && newMeta.size !== newDigest.size) {
      throw new Error(
        `NEW AppImage size mismatch against ${opts.latestYml}: file=${newDigest.size} yml=${newMeta.size}`,
      );
    }

    const oldSourcePath = opts.skipOldBuild
      ? opts.oldAppImage
      : await buildOldAppImage({ tmpRoot, oldVersion: opts.oldVersion, port: opts.port });
    const oldDigest = await fileDigest(oldSourcePath);

    console.log(`Old AppImage (${opts.oldVersion}): size=${oldDigest.size} sha512=${oldDigest.sha512.slice(0, 16)}...`);
    console.log(`New AppImage (${newMeta.version}): size=${newDigest.size} sha512=${newDigest.sha512.slice(0, 16)}...`);

    const validServedYml = formatLatestLinuxYml({
      version: newMeta.version,
      sha512: newDigest.sha512,
      size: newDigest.size,
      releaseDate: newMeta.releaseDate,
    });

    xvfb = await startXvfb();
    console.log(`Started Xvfb on ${xvfb.display} (pid=${xvfb.proc.pid})`);

    // --- Positive case: full self-update, relaunch survival, and restarted version check ---
    {
      const scenario = createScenarioEnv(tmpRoot, 'positive', oldSourcePath, opts.oldVersion);
      const vaultBefore = snapshotDirectory(scenario.vaultDir);
      const feed = await startFeedServer({
        port: opts.port,
        ymlContent: validServedYml,
        binaryPath: opts.newAppImage,
      });
      activeServers.add(feed);

      let session = null;
      let relaunchedPids = [];
      try {
        console.log('Scenario 1/5:positive self-update');
        session = await launchAppImage(scenario, xvfb.display, activePids);
        await openSettingsAndLocateUpdater(session.cdp);

        const initial = await readUpdateState(session.cdp);
        if (!initial.versionText.includes(opts.oldVersion)) {
          throw new Error(`Expected update-version to contain "${opts.oldVersion}", got "${initial.versionText}"`);
        }

        await triggerManualCheck(session.cdp);
        await waitForCondition(
          session.cdp,
          (s) => s.hasDownload && !s.downloadDisabled,
          { timeoutMs: 30000, label: `update available (${newMeta.version})`, logChanges: true },
        );
        await clickTestId(session.cdp, 'update-download');
        await waitForCondition(
          session.cdp,
          (s) => s.hasRestart && !s.restartDisabled,
          { timeoutMs: 120000, label: 'update downloaded / ready to restart', logChanges: true },
        );
        const oldPid = session.proc.pid;
        const oldFamilyPids = new Set([
          oldPid,
          ...findProcessesWithAppImage(scenario.appImagePath).map((m) => m.pid),
        ]);
        await clickTestId(session.cdp, 'update-restart');

        await sleep(300);
        let afterRestartClick = null;
        try {
          afterRestartClick = await readUpdateState(session.cdp);
        } catch {
          // The app may begin quitting as soon as the restart button is pressed.
        }
        if (afterRestartClick?.hasRestartConfirm && !afterRestartClick.restartConfirmDisabled) {
          try {
            await clickTestId(session.cdp, 'update-restart-confirm');
          } catch {
            // A CDP disconnect here means the app started restarting; exit is awaited below.
          }
        }

        let exitTimer;
        await Promise.race([
          session.exited,
          new Promise((_, rej) => {
            exitTimer = setTimeout(
              () => rej(new Error(`Old AppImage (pid=${oldPid}) did not exit within 120s`)),
              120000,
            );
          }),
        ]);
        clearTimeout(exitTimer);
        activePids.delete(oldPid);
        session.cdp.close();

        // A versioned update moves the app to TEKA-<newVersion>-x86_64.AppImage; the old path is removed.
        const newAppImagePath = path.join(scenario.appDir, expectedNewName);
        let replacedDigest = null;
        const replaceDeadline = Date.now() + 10000;
        while (Date.now() < replaceDeadline) {
          try {
            replacedDigest = await fileDigest(newAppImagePath);
            if (replacedDigest.size === newDigest.size && replacedDigest.sha512 === newDigest.sha512) {
              break;
            }
          } catch {
            // Electron-updater may temporarily rename the AppImage while replacing it.
          }
          await sleep(250);
        }
        if (
          !replacedDigest ||
          replacedDigest.size !== newDigest.size ||
          replacedDigest.sha512 !== newDigest.sha512 ||
          fs.existsSync(scenario.appImagePath)
        ) {
          throw new Error(
            `AppImage at ${newAppImagePath} was not replaced with NEW bytes (old path exists=${fs.existsSync(scenario.appImagePath)}). got=${JSON.stringify(replacedDigest)} expected=${JSON.stringify(newDigest)}`,
          );
        }
        scenario.appImagePath = newAppImagePath;

        // Wait for relaunched process with APPIMAGE=<newAppImagePath> and verify >=10s survival.
        const relaunchDeadline = Date.now() + 30000;
        let rootMatch = null;
        while (Date.now() < relaunchDeadline) {
          const matches = findProcessesWithAppImage(scenario.appImagePath, oldFamilyPids);
          if (matches.length > 0) {
            rootMatch = pickRootProcess(matches);
            relaunchedPids = matches.map((m) => m.pid);
            for (const pid of relaunchedPids) activePids.add(pid);
            break;
          }
          await sleep(300);
        }
        if (!rootMatch) {
          throw new Error(`Did not find relaunched process with APPIMAGE=${scenario.appImagePath}`);
        }
        console.log(`  Relaunched process detected (root pid=${rootMatch.pid}); checking 10s survival...`);
        for (let i = 0; i < 10; i += 1) {
          await sleep(1000);
          if (!isPidAlive(rootMatch.pid)) {
            throw new Error(`Relaunched process pid=${rootMatch.pid} exited before 10s survival window.`);
          }
        }

        // Stop relaunched instance cleanly, then start NEW AppImage with CDP to assert version & no false error.
        for (const pid of relaunchedPids) {
          await stopPid(pid);
          activePids.delete(pid);
        }
        for (const m of findProcessesWithAppImage(scenario.appImagePath)) {
          await stopPid(m.pid);
          activePids.delete(m.pid);
        }
        await sleep(1000);

        session = await launchAppImage(scenario, xvfb.display, activePids);
        await openSettingsAndLocateUpdater(session.cdp);
        const restartedState = await readUpdateState(session.cdp);
        if (!restartedState.versionText.includes(newMeta.version)) {
          throw new Error(
            `Expected restarted update-version to contain "${newMeta.version}", got "${restartedState.versionText}"`,
          );
        }
        if (isErrorState(restartedState)) {
          throw new Error(`Restarted NEW AppImage reported an error: ${JSON.stringify(restartedState)}`);
        }

        const leftoverEntries = fs
          .readdirSync(scenario.appDir)
          .filter((entry) => entry !== expectedNewName);
        if (leftoverEntries.length > 0) {
          throw new Error(`Unexpected leftover backup files after relaunch: ${leftoverEntries.join(', ')}`);
        }

        const vaultAfter = snapshotDirectory(scenario.vaultDir);
        assertSnapshotEqual(vaultBefore, vaultAfter, 'positive');
        console.log(`PASS positive self-update (${opts.oldVersion} -> ${newMeta.version}, relaunch survived >=10s, backup clean, vault unchanged)`);
      } finally {
        await stopAppSession(session, scenario.appImagePath, activePids);
        for (const pid of relaunchedPids) {
          await stopPid(pid);
          activePids.delete(pid);
        }
        await feed.close();
        activeServers.delete(feed);
      }
    }

    // --- Negative case (a): wrong sha512 ---
    {
      const scenario = createScenarioEnv(tmpRoot, 'neg-bad-sha512', oldSourcePath, opts.oldVersion);
      const vaultBefore = snapshotDirectory(scenario.vaultDir);
      const badSha = Buffer.alloc(64, 0xaa).toString('base64');
      const feed = await startFeedServer({
        port: opts.port,
        ymlContent: formatLatestLinuxYml({
          version: newMeta.version,
          sha512: badSha,
          size: newDigest.size,
          releaseDate: newMeta.releaseDate,
        }),
        binaryPath: opts.newAppImage,
      });
      activeServers.add(feed);

      let session = null;
      try {
        console.log('Scenario 2/5:negative (wrong sha512)');
        session = await launchAppImage(scenario, xvfb.display, activePids);
        await openSettingsAndLocateUpdater(session.cdp);
        await triggerManualCheck(session.cdp);
        const stateAfterCheck = await waitForCondition(
          session.cdp,
          (s) => (s.hasDownload && !s.downloadDisabled) || isErrorState(s),
          { timeoutMs: 30000, label: 'bad-sha512 check result', logChanges: true },
        );
        if (!isErrorState(stateAfterCheck)) {
          await clickTestId(session.cdp, 'update-download');
          await waitForCondition(session.cdp, isErrorState, {
            timeoutMs: 120000,
            label: 'bad-sha512 error state',
            logChanges: true,
          });
        }
        const afterDigest = await fileDigest(scenario.appImagePath);
        if (afterDigest.sha512 !== oldDigest.sha512 || afterDigest.size !== oldDigest.size) {
          throw new Error('bad-sha512 mutated the AppImage on disk.');
        }
        assertSnapshotEqual(vaultBefore, snapshotDirectory(scenario.vaultDir), 'neg-bad-sha512');
        console.log('PASS negative wrong-sha512 (error surfaced, AppImage & vault unchanged)');
      } finally {
        await stopAppSession(session, scenario.appImagePath, activePids);
        await feed.close();
        activeServers.delete(feed);
      }
    }

    // --- Negative case (b): HTTP 404 feed ---
    {
      const scenario = createScenarioEnv(tmpRoot, 'neg-404', oldSourcePath, opts.oldVersion);
      const vaultBefore = snapshotDirectory(scenario.vaultDir);
      const feed = await startFeedServer({
        port: opts.port,
        ymlContent: validServedYml,
        binaryPath: opts.newAppImage,
        mode: '404',
      });
      activeServers.add(feed);

      let session = null;
      try {
        console.log('Scenario 3/5:negative (feed 404)');
        session = await launchAppImage(scenario, xvfb.display, activePids);
        await openSettingsAndLocateUpdater(session.cdp);
        await triggerManualCheck(session.cdp);
        await waitForCondition(session.cdp, isErrorState, {
          timeoutMs: 30000,
          label: 'feed-404 error state',
          logChanges: true,
        });
        const afterDigest = await fileDigest(scenario.appImagePath);
        if (afterDigest.sha512 !== oldDigest.sha512 || afterDigest.size !== oldDigest.size) {
          throw new Error('feed-404 mutated the AppImage on disk.');
        }
        assertSnapshotEqual(vaultBefore, snapshotDirectory(scenario.vaultDir), 'neg-404');
        console.log('PASS negative feed-404 (error surfaced, AppImage & vault unchanged)');
      } finally {
        await stopAppSession(session, scenario.appImagePath, activePids);
        await feed.close();
        activeServers.delete(feed);
      }
    }

    // --- Negative case (c): server down after check ---
    {
      const scenario = createScenarioEnv(tmpRoot, 'neg-server-down', oldSourcePath, opts.oldVersion);
      const vaultBefore = snapshotDirectory(scenario.vaultDir);
      const feed = await startFeedServer({
        port: opts.port,
        ymlContent: validServedYml,
        binaryPath: opts.newAppImage,
      });
      activeServers.add(feed);

      let session = null;
      try {
        console.log('Scenario 4/5:negative (server down after check)');
        session = await launchAppImage(scenario, xvfb.display, activePids);
        await openSettingsAndLocateUpdater(session.cdp);
        await triggerManualCheck(session.cdp);
        await waitForCondition(
          session.cdp,
          (s) => s.hasDownload && !s.downloadDisabled,
          { timeoutMs: 30000, label: 'update available before shutdown', logChanges: true },
        );
        await feed.close();
        activeServers.delete(feed);

        await clickTestId(session.cdp, 'update-download');
        await waitForCondition(session.cdp, isErrorState, {
          timeoutMs: 30000,
          label: 'server-down error state',
          logChanges: true,
        });
        const afterDigest = await fileDigest(scenario.appImagePath);
        if (afterDigest.sha512 !== oldDigest.sha512 || afterDigest.size !== oldDigest.size) {
          throw new Error('server-down mutated the AppImage on disk.');
        }
        assertSnapshotEqual(vaultBefore, snapshotDirectory(scenario.vaultDir), 'neg-server-down');
        console.log('PASS negative server-down-after-check (error surfaced, AppImage & vault unchanged)');
      } finally {
        await stopAppSession(session, scenario.appImagePath, activePids);
        if (activeServers.has(feed)) {
          await feed.close();
          activeServers.delete(feed);
        }
      }
    }

    await runAutoInstallScenario({
      tmpRoot,
      opts,
      newMeta,
      newDigest,
      oldDigest,
      oldSourcePath,
      validServedYml,
      display: xvfb.display,
      activePids,
      activeServers,
    });

    console.log('SUMMARY: 5/5 self-update e2e scenarios PASSED.');
  } catch (err) {
    exitCode = 1;
    console.error('verify:update FAILED:', err instanceof Error ? err.message : err);
    try {
      for (const entry of fs.readdirSync(tmpRoot)) {
        if (!entry.startsWith('scenario-')) continue;
        const logFile = path.join(tmpRoot, entry, 'app.log');
        if (fs.existsSync(logFile)) {
          const tail = fs.readFileSync(logFile, 'utf8').slice(-2000).trim();
          if (tail) console.error(`--- ${entry}/app.log (tail) ---\n${tail}`);
        }
      }
    } catch {
      // ignore log dump error
    }
  } finally {
    await cleanup();
  }

  process.exit(exitCode);
}

await main();
