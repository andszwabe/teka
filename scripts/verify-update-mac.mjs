#!/usr/bin/env node
// Real macOS self-update e2e verifier (electron-updater + Squirrel.Mac), with no test hooks.
//
// Builds an older and a current TEKA.app against a loopback feed, signs them with throwaway
// self-signed certificates (never trusted) through scripts/macos/sign-app.sh, and drives the
// real Settings UI over CDP:
//   1. A -> A            download, "Restart to update", Squirrel installs and relaunches.
//   2. A -> B (spare)    download, ordinary quit, Squirrel installs on quit.
//   3. A -> X (unknown)  rejected; old app intact.
//   4. A -> tampered     rejected although the feed hash matches; old app intact.
//   5. wrong sha512      rejected by electron-updater; old app intact.
//   6. A -> A automatic  "Install updates automatically" is ticked and saved in Settings, the next
//                        start downloads by itself (no clicks), an ordinary quit installs.
//
// Usage (macOS arm64, GUI session, `npm ci` done):
//   node scripts/verify-update-mac.mjs [--old-version 0.1.99] [--port <n>] [--keep]
//     [--allow-user-state]
//
// On other platforms it prints "macOS only" and exits 0.
//
// What it touches outside its temp directory:
//   * the user keychain search list (three ephemeral keychains, restored on exit);
//   * ~/Library/Caches/io.github.andszwabe.teka.ShipIt (Squirrel ignores $HOME);
//   * the app Squirrel relaunches gets no arguments or environment from here, so it uses the
//     real ~/Library. Therefore outside CI you must pass --allow-user-state.
// Directories that did not exist before the run are removed afterwards.
//
// The apps are installed in the temp directory, never in /Applications. If Squirrel turns out
// to refuse installing from there, that needs a decision (a dedicated throwaway Mac or account
// with an /Applications install); this script does not fall back to it by itself.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const macScripts = path.join(rootDir, 'scripts', 'macos');
const APP_ID = 'io.github.andszwabe.teka';
const DISPLAY_NAME = 'Marcel Broodthaers';
const VAULT_LABEL = 'Example Gallery';
const OVERALL_TIMEOUT_MS = 35 * 60_000;

const USAGE = [
  'Usage: node scripts/verify-update-mac.mjs [--old-version <x.y.z>] [--port <n>] [--keep]',
  '  [--allow-user-state]',
  'macOS arm64 only. --allow-user-state is required outside CI: the app that Squirrel',
  'relaunches uses the real ~/Library.',
].join('\n');

/** Process groups and servers to tear down, whatever happens. */
const activePids = new Set();
const activeServers = new Set();

function parseArgs(argv) {
  const opts = { oldVersion: '0.1.99', port: 0, keep: false, allowUserState: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--old-version') opts.oldVersion = argv[++i] ?? '';
    else if (arg === '--port') opts.port = Number(argv[++i]);
    else if (arg === '--keep') opts.keep = true;
    else if (arg === '--allow-user-state') opts.allowUserState = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else throw new Error(`Unknown argument: ${arg}\n${USAGE}`);
  }
  if (!/^\d+\.\d+\.\d+$/.test(opts.oldVersion)) throw new Error('Invalid --old-version.');
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
    throw new Error('Invalid --port.');
  }
  return opts;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(label, timeoutMs, probe, intervalMs = 300) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(intervalMs);
  }
  const detail = last instanceof Error ? `: ${last.message}` : '';
  throw new Error(`Timed out waiting for ${label}${detail}`);
}

/** Runs a tool to completion. Arguments are never echoed: some carry the p12 password. */
function run(label, command, args, { env, timeoutMs = 120_000, allowFailure = false } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, {
      cwd: rootDir,
      env: env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    activePids.add(proc.pid);
    let stdout = '';
    let output = '';
    proc.stdout.on('data', (chunk) => {
      stdout += String(chunk);
      output += String(chunk);
    });
    proc.stderr.on('data', (chunk) => {
      output += String(chunk);
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      signalGroup(proc.pid, 'SIGKILL');
    }, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      activePids.delete(proc.pid);
    };
    proc.on('error', (error) => {
      done();
      reject(new Error(`${label}: ${error.message}`));
    });
    proc.on('close', (code) => {
      done();
      if (!timedOut && (code === 0 || allowFailure)) resolve({ code, stdout, output });
      else {
        const why = timedOut ? `timed out after ${timeoutMs} ms` : `exited with ${code}`;
        reject(new Error(`${label} ${why}:\n${output.slice(-4000)}`));
      }
    });
  });
}

function signalGroup(pid, signal) {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // already exited
    }
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function listProcesses() {
  const { stdout } = await run('ps', '/bin/ps', ['-axww', '-o', 'pid=,command=']);
  return stdout
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map((match) => ({ pid: Number(match[1]), command: match[2] }))
    .filter((entry) => entry.pid !== process.pid);
}

function mainExecutable(appPath) {
  return path.join(appPath, 'Contents', 'MacOS', 'TEKA');
}

async function mainProcesses(appPath) {
  const exe = mainExecutable(appPath);
  return (await listProcesses()).filter(
    (p) => p.command === exe || p.command.startsWith(`${exe} `),
  );
}

/** Kills everything started from inside `dir`, including apps Squirrel launched. */
async function killUnder(dir) {
  const find = async () => (await listProcesses()).filter((p) => p.command.startsWith(`${dir}/`));
  for (const p of await find()) signalGroup(p.pid, 'SIGTERM');
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && (await find()).length > 0) await sleep(200);
  for (const p of await find()) {
    try {
      process.kill(p.pid, 'SIGKILL');
    } catch {
      // already exited
    }
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function startFeed({ port, ymlPath, zipPath }) {
  const zipName = path.basename(zipPath);
  return new Promise((resolve, reject) => {
    const served = { yml: 0, zip: 0 };
    let available = true;
    const server = http.createServer((req, res) => {
      const { pathname } = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      const file =
        pathname === '/latest-mac.yml' ? ymlPath : pathname === `/${zipName}` ? zipPath : null;
      if (!file || !available) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': file === ymlPath ? 'text/yaml' : 'application/zip',
        'Content-Length': fs.statSync(file).size,
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      res.on('finish', () => {
        served[file === ymlPath ? 'yml' : 'zip'] += 1;
      });
      fs.createReadStream(file).pipe(res);
    });
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const feed = {
        served,
        setAvailable: (value) => {
          available = value;
        },
        close: () =>
          new Promise((done) => {
            activeServers.delete(feed);
            server.closeAllConnections();
            server.close(() => done());
          }),
      };
      activeServers.add(feed);
      resolve(feed);
    });
  });
}

// --- CDP -------------------------------------------------------------------------------------

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    const openTimer = setTimeout(() => {
      ws.close();
      reject(new Error('Timed out opening the CDP connection'));
    }, 10_000);
    const failAll = () => {
      for (const { rej } of pending.values()) rej(new Error('CDP connection closed'));
      pending.clear();
      reject(new Error('CDP connection closed'));
    };
    ws.addEventListener('close', failAll);
    ws.addEventListener('error', failAll);
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.error) entry.rej(new Error(msg.error.message));
      else entry.res(msg.result);
    });
    ws.addEventListener('open', () => {
      clearTimeout(openTimer);
      resolve({
        send(method, params = {}) {
          if (ws.readyState !== WebSocket.OPEN) {
            return Promise.reject(new Error('CDP connection closed'));
          }
          const id = nextId++;
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`CDP ${method} timed out`));
            }, 15_000);
            pending.set(id, {
              res: (value) => {
                clearTimeout(timer);
                res(value);
              },
              rej: (error) => {
                clearTimeout(timer);
                rej(error);
              },
            });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        close: () => ws.close(),
      });
    });
  });
}

async function evalValue(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) throw new Error(`Renderer eval failed: ${res.exceptionDetails.text}`);
  return res.result?.value;
}

function readUpdateState(cdp) {
  return evalValue(
    cdp,
    `(() => {
      const q = (id) => document.querySelector('[data-testid="' + id + '"]');
      const enabled = (id) => Boolean(q(id) && !q(id).disabled);
      return {
        version: (q('update-version')?.textContent || '').trim(),
        status: (q('update-status')?.textContent || '').trim(),
        phase: q('update-status')?.getAttribute('data-phase') || '',
        error: (q('update-error')?.textContent || '').trim(),
        canCheck: enabled('update-check'),
        canDownload: enabled('update-download'),
        canRestart: enabled('update-restart'),
        canConfirm: enabled('update-restart-confirm'),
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
  if (!ok) throw new Error(`Could not click [data-testid="${id}"] (missing or disabled).`);
}

async function openUpdateSettings(cdp) {
  await waitFor('Settings > Updates', 40_000, () =>
    evalValue(
      cdp,
      `(() => {
        if (document.querySelector('[data-testid="update-version"]')) return true;
        if (!document.querySelector('[data-testid="settings-modal"]')) {
          const btn = document.querySelector('[data-testid="topbar-settings-btn"]');
          if (btn && !btn.disabled) btn.click();
          return false;
        }
        const tabs = Array.from(document.querySelectorAll('[data-testid^="settings-tab-"]'));
        tabs.find((tab) => tab.getAttribute('aria-selected') !== 'true')?.click();
        return false;
      })()`,
    ),
  );
}

async function waitForState(cdp, label, timeoutMs, predicate) {
  let last = null;
  let printed = '';
  try {
    return await waitFor(label, timeoutMs, async () => {
      last = await readUpdateState(cdp);
      if (last.status !== printed) {
        printed = last.status;
        console.log(`  status: ${printed}`);
      }
      return predicate(last) ? last : null;
    });
  } catch (error) {
    throw new Error(`${error.message}. Last state: ${JSON.stringify(last)}`, { cause: error });
  }
}

const isError = (state) => state.phase === 'error' || Boolean(state.error);

// --- App sessions ----------------------------------------------------------------------------

async function launchApp(scenario) {
  const cdpPort = await getFreePort();
  const env = {
    ...process.env,
    HOME: scenario.homeDir,
    XDG_CONFIG_HOME: scenario.configDir,
    TEKA_INITIAL_ARCHIVE: scenario.vaultDir,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.MAC_P12_PASSWORD;

  const log = fs.openSync(scenario.logPath, 'a');
  const proc = spawn(
    mainExecutable(scenario.appPath),
    [
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${scenario.userDataDir}`,
      '--use-mock-keychain',
      '--no-sandbox',
      '--disable-gpu',
    ],
    { env, stdio: ['ignore', log, log], detached: true },
  );
  fs.closeSync(log);
  activePids.add(proc.pid);
  let exit = null;
  proc.on('exit', (code, signal) => {
    exit = { code, signal };
    activePids.delete(proc.pid);
  });
  proc.on('error', (error) => {
    exit = { code: null, signal: error.message };
    activePids.delete(proc.pid);
  });

  let wsUrl;
  try {
    wsUrl = await waitFor('the CDP page target', 45_000, async () => {
      if (exit) return 'exited';
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`, {
        signal: AbortSignal.timeout(2000),
      });
      const list = await res.json();
      return list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl;
    });
  } catch (error) {
    throw new Error(
      `${error.message}. TEKA opened no window; a logged-in GUI session (WindowServer) is required.`,
      { cause: error },
    );
  }
  if (exit) throw new Error(`TEKA exited during startup: ${JSON.stringify(exit)}`);
  const cdp = await createCdpClient(wsUrl);
  await cdp.send('Runtime.enable');
  return { proc, cdp, hasExited: () => exit !== null };
}

/** An ordinary quit, as a user would do it. Never SIGKILL: Squirrel installs after a clean exit. */
async function quitApp(session, appPath) {
  if (session.hasExited()) return;
  const script = `tell application "${appPath}" to quit`;
  await run('osascript quit', '/usr/bin/osascript', ['-e', script], {
    timeoutMs: 15_000,
  }).catch(() => undefined);
  try {
    await waitFor('exit after AppleScript quit', 15_000, () => session.hasExited());
  } catch {
    console.log('  AppleScript quit had no effect; sending SIGTERM (also a graceful quit).');
    session.proc.kill('SIGTERM');
    await waitFor('TEKA to quit', 30_000, () => session.hasExited());
  }
  session.cdp.close();
}

// --- Bundles ---------------------------------------------------------------------------------

async function bundleVersion(appPath) {
  const plist = path.join(appPath, 'Contents', 'Info.plist');
  const { stdout } = await run('plutil', '/usr/bin/plutil', [
    '-extract',
    'CFBundleShortVersionString',
    'raw',
    plist,
  ]);
  return stdout.trim();
}

function snapshotTree(dir) {
  const hash = crypto.createHash('sha256');
  const walk = (current) => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.teka') continue;
      const full = path.join(current, entry.name);
      hash.update(`${path.relative(dir, full)}\0`);
      if (entry.isSymbolicLink()) hash.update(`link:${fs.readlinkSync(full)}`);
      else if (entry.isDirectory()) walk(full);
      else hash.update(crypto.createHash('sha256').update(fs.readFileSync(full)).digest());
    }
  };
  walk(dir);
  return hash.digest('hex');
}

async function satisfies(appPath, requirement) {
  const { code } = await run(
    'codesign verify',
    '/usr/bin/codesign',
    ['--verify', '--deep', '--strict', '-R', `=${requirement}`, appPath],
    { allowFailure: true },
  );
  return code === 0;
}

async function buildApp({ tmpRoot, label, version, port }) {
  const { default: yaml } = await import('js-yaml');
  const base = yaml.load(fs.readFileSync(path.join(rootDir, 'electron-builder.yml'), 'utf8'));
  const output = path.join(tmpRoot, `build-${label}`);
  const config = {
    ...base,
    directories: { ...base.directories, output },
    extraMetadata: { ...base.extraMetadata, version },
    publish: { provider: 'generic', url: `http://127.0.0.1:${port}` },
    // Signing happens afterwards, through scripts/macos/sign-app.sh.
    mac: { ...base.mac, identity: null, target: [{ target: 'zip', arch: ['arm64'] }] },
  };
  const configPath = path.join(tmpRoot, `electron-builder.${label}.json`);
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));

  console.log(`Building ${label} app (${version})...`);
  await run(
    `electron-builder (${label})`,
    path.join(rootDir, 'node_modules', '.bin', 'electron-builder'),
    ['--mac', 'zip', '--arm64', '--config', configPath, '--publish', 'never'],
    {
      env: {
        ...process.env,
        SHARP_IGNORE_GLOBAL_LIBVIPS: '1',
        CSC_IDENTITY_AUTO_DISCOVERY: 'false',
      },
      timeoutMs: 15 * 60_000,
    },
  );
  const app = path.join(output, 'mac-arm64', 'TEKA.app');
  if (!fs.existsSync(path.join(app, 'Contents', 'Resources', 'app-update.yml'))) {
    throw new Error(`Built app lacks Contents/Resources/app-update.yml: ${app}`);
  }
  return app;
}

// --- Certificates and keychains --------------------------------------------------------------

/**
 * new-signing-cert.sh calls `realpath -m`, which the macOS realpath does not have. Returns a
 * PATH that provides it through a small shim in the temp directory.
 */
async function pathWithRealpath(tmpRoot) {
  const probe = await run('realpath probe', '/usr/bin/env', ['realpath', '-m', '--', tmpRoot], {
    allowFailure: true,
  });
  if (probe.code === 0) return process.env.PATH;
  const bin = path.join(tmpRoot, 'shim-bin');
  fs.mkdirSync(bin, { recursive: true });
  const shim = path.join(bin, 'realpath');
  fs.writeFileSync(
    shim,
    `#!/bin/sh\nfor last; do :; done\nexec "${process.execPath}" -e 'console.log(require("node:path").resolve(process.argv[1]))' "$last"\n`,
    { mode: 0o755 },
  );
  return `${bin}:${process.env.PATH}`;
}

async function createIdentity({ tmpRoot, name, slot, password, searchPath, keychains }) {
  const dir = path.join(tmpRoot, `cert-${name}`);
  const env = { ...process.env, PATH: searchPath, MAC_P12_PASSWORD: password };
  const brewOpenssl = '/opt/homebrew/opt/openssl@3/bin/openssl';
  if (fs.existsSync(brewOpenssl)) env.OPENSSL_BIN = brewOpenssl;
  const { stdout } = await run(
    `new-signing-cert (${name})`,
    'bash',
    [path.join(macScripts, 'new-signing-cert.sh'), slot, dir],
    { env },
  );
  const sha1 = /^SHA-1: ([0-9A-Fa-f]{40})$/m.exec(stdout)?.[1];
  if (!sha1) throw new Error(`No SHA-1 printed for certificate ${name}`);

  const keychain = path.join(tmpRoot, `${name}.keychain-db`);
  keychains.push(keychain);
  await run(`ci-keychain (${name})`, 'bash', [
    path.join(macScripts, 'ci-keychain.sh'),
    path.join(dir, `${slot}.p12`),
    keychain,
    password,
  ]);
  return { sha1, keychain };
}

async function assertUntrusted(identities) {
  const all = await run('find-identity', '/usr/bin/security', [
    'find-identity',
    '-v',
    '-p',
    'codesigning',
  ]);
  for (const [name, { sha1, keychain }] of Object.entries(identities)) {
    const own = await run(`find-identity (${name})`, '/usr/bin/security', [
      'find-identity',
      '-v',
      '-p',
      'codesigning',
      keychain,
    ]);
    if (!/\b0 valid identities found/.test(own.output)) {
      throw new Error(`Keychain ${name} holds a valid (trusted) identity; expected none.`);
    }
    if (all.output.toUpperCase().includes(sha1.toUpperCase())) {
      throw new Error(`Throwaway certificate ${name} is listed as a valid identity.`);
    }
  }
}

async function signApp({ source, dest, identity, spare }) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await run('ditto', '/usr/bin/ditto', [source, dest]);
  const pins = spare ? `${identity.sha1},${spare.sha1}` : identity.sha1;
  await run(
    'sign-app',
    'bash',
    [path.join(macScripts, 'sign-app.sh'), dest, pins, identity.keychain],
    { env: { ...process.env, TEKA_MAC_UPDATES_ENABLED: '1' }, timeoutMs: 10 * 60_000 },
  );
  return dest;
}

async function packageFeed({ tmpRoot, name, app, version }) {
  const dir = path.join(tmpRoot, `feed-${name}`);
  fs.mkdirSync(dir, { recursive: true });
  const zipName = `TEKA-${version}-arm64.zip`;
  const zipPath = path.join(dir, zipName);
  const ymlPath = path.join(dir, 'latest-mac.yml');
  await run(
    'ditto zip',
    '/usr/bin/ditto',
    ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zipPath],
    { timeoutMs: 5 * 60_000 },
  );
  await run('write-latest-mac', process.execPath, [
    path.join(macScripts, 'write-latest-mac.mjs'),
    version,
    zipPath,
    ymlPath,
  ]);
  return { zipPath, ymlPath };
}

// --- Scenarios -------------------------------------------------------------------------------

async function createScenario(tmpRoot, name, oldApp) {
  const dir = path.join(tmpRoot, `scenario-${name}`);
  const scenario = {
    dir,
    appPath: path.join(dir, 'app', 'TEKA.app'),
    homeDir: path.join(dir, 'home'),
    configDir: path.join(dir, 'config'),
    userDataDir: path.join(dir, 'user-data'),
    vaultDir: path.join(dir, 'vault'),
    logPath: path.join(dir, 'app.log'),
  };
  const tekaConfig = path.join(scenario.configDir, 'teka');
  const sample = path.join(scenario.vaultDir, '2026', '26_sample_10x10cm');
  for (const d of [
    path.dirname(scenario.appPath),
    path.join(scenario.homeDir, 'Library', 'Caches'),
    tekaConfig,
    scenario.userDataDir,
    sample,
  ]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.writeFileSync(path.join(sample, 'note.txt'), `${DISPLAY_NAME} — ${VAULT_LABEL}\n`);
  fs.writeFileSync(
    path.join(tekaConfig, 'preferences.json'),
    JSON.stringify(
      {
        userProfile: { displayName: DISPLAY_NAME, role: 'artist' },
        vaults: [
          { id: 'v_verify_update', path: scenario.vaultDir, label: VAULT_LABEL, artistName: null },
        ],
        activeVaultId: 'v_verify_update',
      },
      null,
      2,
    ),
  );
  await run('ditto', '/usr/bin/ditto', [oldApp, scenario.appPath]);
  return scenario;
}

async function startUpdate(ctx, scenario) {
  const session = await launchApp(scenario);
  await openUpdateSettings(session.cdp);
  const initial = await readUpdateState(session.cdp);
  if (!initial.version.endsWith(ctx.oldVersion)) {
    throw new Error(`Expected version ${ctx.oldVersion}, got "${initial.version}"`);
  }
  // The startup check may already be running or done, so only click while it can be clicked.
  const offered = await waitForState(session.cdp, 'the update to be offered', 60_000, (s) => {
    if (s.canDownload || isError(s)) return true;
    if (s.canCheck) void clickTestId(session.cdp, 'update-check').catch(() => {});
    return false;
  });
  if (!offered.canDownload) throw new Error(`Update check failed: ${JSON.stringify(offered)}`);
  await clickTestId(session.cdp, 'update-download');
  return session;
}

async function downloadToReady(ctx, scenario) {
  const session = await startUpdate(ctx, scenario);
  const state = await waitForState(
    session.cdp,
    'ready to install',
    240_000,
    (s) => s.canRestart || isError(s),
  );
  if (isError(state)) throw new Error(`Update failed: ${JSON.stringify(state)}`);
  if (!state.status.includes('when you quit')) {
    throw new Error(`Ready status lacks the install-on-quit text: "${state.status}"`);
  }
  return session;
}

async function waitForInstall(ctx, scenario) {
  await waitFor(
    `version ${ctx.newVersion} at ${scenario.appPath}`,
    180_000,
    async () => (await bundleVersion(scenario.appPath)) === ctx.newVersion,
    1000,
  );
  await waitFor(
    'ShipIt to finish',
    60_000,
    async () => !(await listProcesses()).some((p) => /\/ShipIt( |$)/.test(p.command)),
    1000,
  );
}

async function verifyInstalled(ctx, scenario, signer) {
  const requirement = `identifier "${APP_ID}" and certificate leaf = H"${signer.sha1}"`;
  if (!(await satisfies(scenario.appPath, requirement))) {
    throw new Error('The installed app is not validly signed by the expected certificate.');
  }
  await killUnder(scenario.dir);
  const session = await launchApp(scenario);
  await openUpdateSettings(session.cdp);
  const state = await readUpdateState(session.cdp);
  if (!state.version.endsWith(ctx.newVersion) || isError(state)) {
    throw new Error(`Updated app is unhealthy: ${JSON.stringify(state)}`);
  }
  await quitApp(session, scenario.appPath);
}

function assertVaultUnchanged(scenario, before) {
  if (snapshotTree(scenario.vaultDir) !== before) throw new Error('The vault changed.');
}

async function restartScenario(ctx, scenario) {
  const session = await downloadToReady(ctx, scenario);
  const [old] = await mainProcesses(scenario.appPath);
  if (!old) throw new Error('Cannot find the running app process.');
  await clickTestId(session.cdp, 'update-restart');
  await waitFor('the confirm button', 10_000, async () => (await readUpdateState(session.cdp)).canConfirm);
  // The connection may drop as the app quits, before the click is answered.
  await clickTestId(session.cdp, 'update-restart-confirm').catch((error) => {
    if (!/CDP/.test(error.message)) throw error;
  });
  await waitFor('the old process to exit', 120_000, () => !isAlive(old.pid));
  session.cdp.close();
  await waitForInstall(ctx, scenario);
  const relaunched = await waitFor('Squirrel to relaunch the app', 90_000, async () => {
    return (await mainProcesses(scenario.appPath)).find((p) => p.pid !== old.pid);
  });
  for (let i = 0; i < 10; i += 1) {
    await sleep(1000);
    if (!isAlive(relaunched.pid)) throw new Error('The relaunched app exited within 10 s.');
  }
  await verifyInstalled(ctx, scenario, ctx.identities.A);
}

async function quitScenario(ctx, scenario) {
  const session = await downloadToReady(ctx, scenario);
  await quitApp(session, scenario.appPath);
  await waitForInstall(ctx, scenario);
  await sleep(5000);
  const relaunched = (await mainProcesses(scenario.appPath)).length > 0;
  console.log(`  Squirrel relaunched the app after an ordinary quit: ${relaunched ? 'yes' : 'no'}`);
  await verifyInstalled(ctx, scenario, ctx.identities.B);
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
  await waitFor('Settings to be saved', 20_000, () =>
    evalValue(
      cdp,
      `document.querySelector('[data-testid="settings-save-status"]')?.getAttribute('data-save-status') === 'saved'`,
    ),
  );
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

async function autoScenario(ctx, scenario, feed) {
  // No feed while the setting is being saved: otherwise a slow run could find the update at
  // startup, and saving would download it for Squirrel to install on this first quit.
  feed.setAvailable(false);
  let session = await launchApp(scenario);
  await openUpdateSettings(session.cdp);
  const initial = await readUpdateState(session.cdp);
  if (!initial.version.endsWith(ctx.oldVersion)) {
    throw new Error(`Expected version ${ctx.oldVersion}, got "${initial.version}"`);
  }
  await enableAutoInstall(session.cdp);
  await quitApp(session, scenario.appPath);
  if ((await bundleVersion(scenario.appPath)) !== ctx.oldVersion) {
    throw new Error('The app changed although no update was offered.');
  }

  feed.setAvailable(true);
  session = await launchApp(scenario);
  await watchManualUpdateClicks(session.cdp);
  let printed = '';
  let failed = false;
  // Startup delay (10 s), download and Squirrel's validation.
  await waitFor('the "Update will install on restart" notice', 240_000, async () => {
    const text = await evalValue(
      session.cdp,
      `(document.querySelector('[data-testid="update-notice-action"], [data-testid="update-notice-text"]')?.textContent || '').trim()`,
    );
    if (text !== printed) {
      printed = text;
      console.log(`  notice: ${text || '(none)'}`);
    }
    failed = text === 'Update failed';
    return failed || text === 'Update will install on restart';
  });
  if (failed) throw new Error('The sidebar notice shows "Update failed".');
  const clicks = await evalValue(session.cdp, 'window.__manualUpdateClicks');
  if (clicks.length > 0) throw new Error(`Manual update controls were clicked: ${clicks.join(', ')}`);
  await openUpdateSettings(session.cdp);
  const ready = await readUpdateState(session.cdp);
  if (ready.phase !== 'ready' || !ready.status.includes('when you quit')) {
    throw new Error(`Settings do not report install on quit: ${JSON.stringify(ready)}`);
  }
  if (feed.served.zip < 1) throw new Error('The update was reported ready without a download.');

  await quitApp(session, scenario.appPath);
  await waitForInstall(ctx, scenario);
  await sleep(5000);
  const relaunched = (await mainProcesses(scenario.appPath)).length > 0;
  console.log(`  Squirrel relaunched the app after an ordinary quit: ${relaunched ? 'yes' : 'no'}`);
  await verifyInstalled(ctx, scenario, ctx.identities.A);
}

async function rejectionScenario(ctx, scenario, feed) {
  const before = snapshotTree(scenario.appPath);
  const session = await startUpdate(ctx, scenario);
  const state = await waitForState(
    session.cdp,
    'the update to be rejected',
    240_000,
    (s) => isError(s) || s.canRestart,
  );
  if (state.canRestart || !isError(state)) {
    throw new Error(`A bad update was accepted: ${JSON.stringify(state)}`);
  }
  // Otherwise a feed or network fault could pass for a rejection.
  if (feed.served.zip < 1) throw new Error('The error came before the zip was downloaded.');
  await quitApp(session, scenario.appPath);
  await sleep(10_000);
  await killUnder(scenario.dir);
  if ((await bundleVersion(scenario.appPath)) !== ctx.oldVersion) {
    throw new Error('The old app was replaced.');
  }
  if (snapshotTree(scenario.appPath) !== before) throw new Error('The old app bundle changed.');
}

// --- Main ------------------------------------------------------------------------------------

/** Paths under the real home that the run may create. */
function userStatePaths() {
  const library = path.join(os.userInfo().homedir, 'Library');
  return {
    shipIt: path.join(library, 'Caches', `${APP_ID}.ShipIt`),
    other: [
      path.join(library, 'Application Support', 'TEKA'),
      path.join(library, 'Application Support', 'teka'),
      path.join(library, 'Caches', 'teka'),
      path.join(library, 'Caches', APP_ID),
      path.join(library, 'Preferences', `${APP_ID}.plist`),
      path.join(library, 'Saved Application State', `${APP_ID}.savedState`),
    ],
  };
}

async function resetShipIt(shipIt) {
  await run('launchctl remove', '/bin/launchctl', ['remove', `${APP_ID}.ShipIt`], {
    allowFailure: true,
  });
  fs.rmSync(shipIt, { recursive: true, force: true });
}

function dumpLogs(files) {
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    const tail = fs.readFileSync(file, 'utf8').slice(-3000).trim();
    if (tail) console.error(`--- ${file} (tail) ---\n${tail}`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  if (process.platform !== 'darwin') {
    console.log('verify-update-mac: macOS only; nothing was verified on this platform.');
    return;
  }
  if (process.arch !== 'arm64') throw new Error('In-place updates need an arm64 Node on arm64 macOS.');
  if (!opts.allowUserState && !process.env.CI) {
    throw new Error('Outside CI pass --allow-user-state: the relaunched app uses the real ~/Library.');
  }
  const newVersion = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'),
  ).version;
  const parts = (v) => v.split('.').map((n) => n.padStart(8, '0')).join('.');
  if (parts(opts.oldVersion) >= parts(newVersion)) {
    throw new Error(`--old-version ${opts.oldVersion} must be older than ${newVersion}.`);
  }
  if ((await listProcesses()).some((p) => p.command.includes('/TEKA.app/Contents/MacOS/TEKA'))) {
    throw new Error('TEKA is running. Quit it first.');
  }
  const userState = userStatePaths();
  if (fs.existsSync(userState.shipIt)) {
    throw new Error(`${userState.shipIt} exists (a real or pending update). Remove it first.`);
  }
  const createdPaths = userState.other.filter((p) => !fs.existsSync(p));

  const tmpRoot = fs.realpathSync(
    fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || '/tmp', 'teka-verify-update-mac-')),
  );
  const keychains = [];
  const originalKeychains = (
    await run('list-keychains', '/usr/bin/security', ['list-keychains', '-d', 'user'])
  ).stdout
    .split('\n')
    .map((line) => line.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);

  let cleaning = null;
  const cleanup = () => {
    cleaning ??= (async () => {
      const step = async (label, fn) => {
        try {
          await fn();
        } catch (error) {
          console.error(`Cleanup (${label}): ${error.message}`);
        }
      };
      for (const pid of activePids) signalGroup(pid, 'SIGKILL');
      await step('processes', () => killUnder(tmpRoot));
      for (const feed of [...activeServers]) await step('feed', () => feed.close());
      await step('ShipIt', () => resetShipIt(userState.shipIt));
      for (const keychain of keychains) {
        await step('keychain', () =>
          run('delete-keychain', '/usr/bin/security', ['delete-keychain', keychain], {
            allowFailure: true,
          }),
        );
      }
      if (originalKeychains.length > 0) {
        await step('search list', () =>
          run('restore search list', '/usr/bin/security', [
            'list-keychains',
            '-d',
            'user',
            '-s',
            ...originalKeychains,
          ]),
        );
      }
      for (const p of createdPaths) {
        await step('user state', () => fs.rmSync(p, { recursive: true, force: true }));
      }
      if (opts.keep) console.log(`Kept temp directory (--keep): ${tmpRoot}`);
      else await step('temp', () => fs.rmSync(tmpRoot, { recursive: true, force: true }));
    })();
    return cleaning;
  };
  const abort = (reason, code) => {
    console.error(`${reason}; cleaning up...`);
    cleanup().finally(() => process.exit(code));
  };
  process.once('SIGINT', () => abort('Received SIGINT', 130));
  process.once('SIGTERM', () => abort('Received SIGTERM', 143));
  const watchdog = setTimeout(() => abort('Overall timeout', 1), OVERALL_TIMEOUT_MS);

  let failed = 0;
  try {
    const port = opts.port || (await getFreePort());
    if (!fs.existsSync(path.join(rootDir, 'out', 'main', 'index.js'))) {
      console.log('out/ is missing; running npm run build...');
      await run('npm run build', 'npm', ['run', 'build'], { timeoutMs: 10 * 60_000 });
    }
    const oldUnsigned = await buildApp({ tmpRoot, label: 'old', version: opts.oldVersion, port });
    const newUnsigned = await buildApp({ tmpRoot, label: 'new', version: newVersion, port });

    const password = crypto.randomBytes(24).toString('hex');
    const searchPath = await pathWithRealpath(tmpRoot);
    const identities = {};
    for (const [name, slot] of [['A', 'A'], ['B', 'B'], ['X', 'A']]) {
      identities[name] = await createIdentity({
        tmpRoot,
        name,
        slot,
        password,
        searchPath,
        keychains,
      });
    }
    await assertUntrusted(identities);
    const { A, B, X } = identities;

    const signed = (name) => path.join(tmpRoot, `signed-${name}`, 'TEKA.app');
    const oldApp = await signApp({ source: oldUnsigned, dest: signed('old'), identity: A, spare: B });
    const newA = await signApp({ source: newUnsigned, dest: signed('new-a'), identity: A, spare: B });
    const newB = await signApp({ source: newUnsigned, dest: signed('new-b'), identity: B, spare: A });
    const newX = await signApp({ source: newUnsigned, dest: signed('new-x'), identity: X });
    const tampered = signed('tampered');
    fs.mkdirSync(path.dirname(tampered), { recursive: true });
    await run('ditto', '/usr/bin/ditto', [newA, tampered]);
    fs.appendFileSync(path.join(tampered, 'Contents', 'Resources', 'app-update.yml'), '# tampered\n');
    await assertUntrusted(identities);

    // The old app's requirement must accept exactly what the scenarios expect it to accept.
    const pinned = `identifier "${APP_ID}" and (certificate leaf = H"${A.sha1}" or certificate leaf = H"${B.sha1}")`;
    for (const [app, expected] of [[newA, true], [newB, true], [newX, false], [tampered, false]]) {
      if ((await satisfies(app, pinned)) !== expected) {
        throw new Error(`Fixture check failed for ${app}: expected satisfies=${expected}`);
      }
    }

    const feeds = {};
    for (const [name, app] of [['a', newA], ['b', newB], ['x', newX], ['tampered', tampered]]) {
      feeds[name] = await packageFeed({ tmpRoot, name, app, version: newVersion });
    }
    const badYml = path.join(tmpRoot, 'feed-a', 'latest-mac.bad.yml');
    const badHash = Buffer.alloc(64, 0xaa).toString('base64');
    fs.writeFileSync(
      badYml,
      fs.readFileSync(feeds.a.ymlPath, 'utf8').replace(/(sha512: ).+$/gm, `$1${badHash}`),
    );
    feeds.badHash = { zipPath: feeds.a.zipPath, ymlPath: badYml };

    const ctx = { oldVersion: opts.oldVersion, newVersion, identities };
    const scenarios = [
      ['A-to-A', 'A -> A, restart to update', feeds.a, restartScenario],
      ['A-to-B', 'A -> B spare, install on quit', feeds.b, quitScenario],
      ['A-to-X', 'A -> X unknown signer rejected', feeds.x, rejectionScenario],
      ['tampered', 'A -> tampered bundle rejected', feeds.tampered, rejectionScenario],
      ['bad-sha512', 'wrong sha512 rejected', feeds.badHash, rejectionScenario],
      ['auto', 'A -> A automatic download, install on quit', feeds.a, autoScenario],
    ];
    for (const [id, title, files, body] of scenarios) {
      console.log(`Scenario: ${title}`);
      let scenario;
      let feed;
      try {
        scenario = await createScenario(tmpRoot, id, oldApp);
        const vault = snapshotTree(scenario.vaultDir);
        feed = await startFeed({ port, ...files });
        await body(ctx, scenario, feed);
        assertVaultUnchanged(scenario, vault);
        console.log(`PASS ${title}`);
      } catch (error) {
        failed += 1;
        console.error(`FAIL ${title}: ${error.message}`);
        dumpLogs([
          path.join(tmpRoot, `scenario-${id}`, 'app.log'),
          path.join(userState.shipIt, 'ShipIt_stderr.log'),
        ]);
      } finally {
        await feed?.close();
        if (scenario) await killUnder(scenario.dir);
        await resetShipIt(userState.shipIt);
      }
    }
    await assertUntrusted(identities);

    if (failed === 0) console.log(`All ${scenarios.length} scenarios passed`);
    else console.error(`${failed} of ${scenarios.length} scenarios FAILED`);
  } catch (error) {
    failed += 1;
    console.error(`verify-update-mac FAILED: ${error.message}`);
  } finally {
    clearTimeout(watchdog);
    await cleanup();
  }
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(`verify-update-mac: ${error.message}`);
  process.exitCode = 1;
});
