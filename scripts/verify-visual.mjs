import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactsDir = path.join(rootDir, 'artifacts');
const builtEntry = path.join(rootDir, 'out', 'main', 'index.js');

if (!fs.existsSync(builtEntry)) {
  console.error('Built app not found at out/main/index.js. Run `npm run build` first.');
  process.exit(1);
}

fs.mkdirSync(artifactsDir, { recursive: true });

async function buildFixtureArchive(archiveDir) {
  const mkImg = (r, g, b) =>
    sharp({ create: { width: 480, height: 360, channels: 3, background: { r, g, b } } })
      .jpeg({ quality: 90 })
      .toBuffer();

  // 1. Artwork 2026 with TIFF + JPEG + _RAW + _wall + conflict copy
  const workDir = path.join(archiveDir, '2026', '26_swiatlo-nad-woda_100x120cm');
  const rawDir = path.join(workDir, '_RAW');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.writeFileSync(
    path.join(workDir, '26_swiatlo-nad-woda_100x120cm_crop.jpg'),
    await mkImg(188, 72, 54),
  );
  fs.writeFileSync(
    path.join(workDir, '26_swiatlo-nad-woda_100x120cm_crop.tif'),
    await sharp({ create: { width: 480, height: 360, channels: 3, background: { r: 188, g: 72, b: 54 } } })
      .tiff()
      .toBuffer(),
  );
  fs.writeFileSync(path.join(rawDir, '26_swiatlo-nad-woda_100x120cm_crop.cr3'), Buffer.from('mock-cr3'));
  fs.writeFileSync(
    path.join(workDir, '26_swiatlo-nad-woda_100x120cm_wall.jpg'),
    await mkImg(74, 108, 128),
  );
  fs.writeFileSync(
    path.join(workDir, '26_swiatlo-nad-woda_100x120cm_crop (1).jpg'),
    await mkImg(188, 72, 54),
  );

  // 2–4. Additional artworks across 2026 and 2025 for multi-year Artworks grid verification
  const work2 = path.join(archiveDir, '2026', '26_brzask_80x100cm');
  fs.mkdirSync(work2, { recursive: true });
  fs.writeFileSync(path.join(work2, '26_brzask_80x100cm_crop.jpg'), await mkImg(142, 118, 86));

  const work3 = path.join(archiveDir, '2025', '25_noc-nad-wisla_90x120cm');
  fs.mkdirSync(work3, { recursive: true });
  fs.writeFileSync(path.join(work3, '25_noc-nad-wisla_90x120cm_wall.jpg'), await mkImg(62, 78, 104));

  const work4 = path.join(archiveDir, '2025', '25_poranek_60x80cm');
  fs.mkdirSync(work4, { recursive: true });
  fs.writeFileSync(path.join(work4, '25_poranek_60x80cm_crop.jpg'), await mkImg(176, 154, 128));

  // 5. Event folder with install view + texts
  const exhibDir = path.join(archiveDir, '2026', '26_repassage_ciche-ogrody');
  const textsDir = path.join(exhibDir, 'texts');
  fs.mkdirSync(textsDir, { recursive: true });
  fs.writeFileSync(
    path.join(exhibDir, '26_ciche-ogrody_install_01.jpg'),
    await mkImg(212, 208, 198),
  );
  fs.writeFileSync(
    path.join(textsDir, 'nota-prasowa.txt'),
    'Ciche ogrody — Galerie Repassage, Warszawa 2026.\n',
    'utf8',
  );
  fs.writeFileSync(path.join(textsDir, 'tekst-kuratorski.docx'), Buffer.from('PK\x03\x04mock', 'latin1'));

  const miscDir = path.join(archiveDir, '2026', 'unsorted');
  fs.mkdirSync(miscDir, { recursive: true });
  fs.writeFileSync(path.join(miscDir, 'IMG_4821.jpg'), await mkImg(96, 122, 86));
}

async function waitForCdpTarget(port, timeoutMs = 20000) {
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
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Timed out waiting for Electron CDP target');
}

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();

    ws.addEventListener('open', () => {
      resolve({
        send(method, params = {}) {
          const id = nextId++;
          return new Promise((res, rej) => {
            pending.set(id, { res, rej });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        close() {
          ws.close();
        },
      });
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

    ws.addEventListener('error', (err) => reject(err));
  });
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-verify-visual-'));
const fixtureArchive = path.join(tmpDir, 'archive');
const cacheDir = path.join(tmpDir, 'cache');
const configDir = path.join(tmpDir, 'config');
const dataDir = path.join(tmpDir, 'data'); // keeps the per-vault index out of the real app-data home
const userDataDir = path.join(tmpDir, 'user-data');
const tekaConfigDir = path.join(configDir, 'teka');

const home = os.homedir();
const realAppDirs = [
  ...(process.platform === 'darwin'
    ? [
        path.join(home, 'Library', 'Application Support', 'teka'),
        path.join(home, 'Library', 'Caches', 'teka'),
      ]
    : [
        path.join(home, '.config', 'teka'),
        path.join(home, '.local', 'share', 'teka'),
        path.join(home, '.cache', 'teka'),
      ]),
  ...(process.env.XDG_CONFIG_HOME?.trim() ? [path.join(process.env.XDG_CONFIG_HOME.trim(), 'teka')] : []),
  ...(process.env.XDG_DATA_HOME?.trim() ? [path.join(process.env.XDG_DATA_HOME.trim(), 'teka')] : []),
  ...(process.env.XDG_CACHE_HOME?.trim() ? [path.join(process.env.XDG_CACHE_HOME.trim(), 'teka')] : []),
].map((dir) => path.resolve(dir));

function isSameOrInside(candidate, protectedDir) {
  const rel = path.relative(protectedDir, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

const isolatedDirs = [
  tekaConfigDir,
  path.join(dataDir, 'teka'),
  path.join(cacheDir, 'teka'),
  userDataDir,
].map((dir) => path.resolve(dir));

for (const candidate of isolatedDirs) {
  const hit = realAppDirs.find((realDir) => isSameOrInside(candidate, realDir));
  if (hit) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    console.error(
      `verify:visual REFUSED: isolated path "${candidate}" overlaps real application directory "${hit}".`,
    );
    process.exit(1);
  }
}

fs.mkdirSync(fixtureArchive, { recursive: true });
fs.mkdirSync(cacheDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(tekaConfigDir, { recursive: true });

const EXPECTED_DISPLAY_NAME = 'Katarzyna Kobro';
const EXPECTED_VAULT_LABEL = 'Warsaw Studio';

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
          id: 'v_fixture_studio',
          path: fixtureArchive,
          label: EXPECTED_VAULT_LABEL,
          artistName: null,
        },
      ],
      activeVaultId: 'v_fixture_studio',
    },
    null,
    2,
  ),
  'utf8',
);

await buildFixtureArchive(fixtureArchive);

const cdpPort = 9235;
const electronBin = path.join(rootDir, 'node_modules', '.bin', 'electron');
const useXvfb = process.platform === 'linux';
const cmd = useXvfb ? 'xvfb-run' : electronBin;
const args = useXvfb
  ? [
      '-a',
      '--server-args=-screen 0 1440x920x24',
      electronBin,
      '.',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      '--no-sandbox',
      '--disable-gpu',
    ]
  : [
      '.',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      '--no-sandbox',
      '--disable-gpu',
    ];

const child = spawn(cmd, args, {
  cwd: rootDir,
  detached: true,
  env: {
    ...process.env,
    SHARP_IGNORE_GLOBAL_LIBVIPS: '1',
    XDG_CACHE_HOME: cacheDir,
    XDG_CONFIG_HOME: configDir,
    XDG_DATA_HOME: dataDir,
    TEKA_INITIAL_ARCHIVE: fixtureArchive,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

const outputLines = [];
child.stderr.on('data', (chunk) => outputLines.push(String(chunk)));
child.stdout.on('data', (chunk) => outputLines.push(String(chunk)));

let exitCode = 0;

try {
  const wsUrl = await waitForCdpTarget(cdpPort, 25000);
  const cdp = await createCdpClient(wsUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  const start = Date.now();
  let state = {
    cards: 0,
    imgs: 0,
    decoded: 0,
    yearHeaders: 0,
    wordmark: '',
    vaultLabel: '',
    sample: [],
  };
  while (Date.now() - start < 20000) {
    const evalRes = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const cards = document.querySelectorAll('[data-testid="artwork-card"]');
        const imgs = Array.from(document.querySelectorAll('img'));
        const decoded = imgs.filter(i => i.complete && i.naturalWidth > 0).length;
        const yearHeaders = document.querySelectorAll('[data-testid="year-group-header"]').length;
        const wordmark = (document.querySelector('[data-testid="topbar-wordmark"]')?.textContent || '').trim();
        const vaultLabel = (document.querySelector('[data-testid="vault-switcher-label"]')?.textContent || '').trim();
        const sample = imgs.slice(0, 3).map(i => ({ src: i.src, complete: i.complete, w: i.naturalWidth }));
        return { cards: cards.length, imgs: imgs.length, decoded, yearHeaders, wordmark, vaultLabel, sample };
      })()`,
      returnByValue: true,
    });
    state = evalRes.result.value;
    if (
      state.cards >= 4 &&
      state.decoded >= 4 &&
      state.wordmark === EXPECTED_DISPLAY_NAME &&
      state.vaultLabel === EXPECTED_VAULT_LABEL
    ) {
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  const shotPath = path.join(artifactsDir, 'visual-grid.png');
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));

  // Open an artwork card -> select one of its stack cards -> verify DetailsPanel resolves its folder
  let selectionCheck = { detailsFolder: '' };
  if (state.cards >= 1) {
    await cdp.send('Runtime.evaluate', {
      expression: `document.querySelector('[data-testid="artwork-card"]')?.click()`,
    });
    await new Promise((r) => setTimeout(r, 300));
    await cdp.send('Runtime.evaluate', {
      expression: `document.querySelector('[data-testid="stack-card"]')?.click()`,
    });
    await new Promise((r) => setTimeout(r, 250));
    const selRes = await cdp.send('Runtime.evaluate', {
      expression: `(() => ({
        detailsFolder: (document.querySelector('[data-testid="details-folder-link"]')?.textContent || '').trim(),
      }))()`,
      returnByValue: true,
    });
    selectionCheck = selRes.result.value;
    await cdp.send('Runtime.evaluate', {
      expression: `document.querySelector('[data-testid="artwork-detail-back"]')?.click()`,
    });
    await new Promise((r) => setTimeout(r, 250));
  }

  let densityReport = null;
  if (state.cards >= 4 && state.decoded >= 4 && process.argv.includes('--capture-density')) {
    const clickAndMeasure = async (selector, clicks, outName) => {
      for (let i = 0; i < clicks; i++) {
        await cdp.send('Runtime.evaluate', {
          expression: `document.querySelector(${JSON.stringify(selector)})?.click()`,
        });
        await new Promise((r) => setTimeout(r, 120));
      }
      await new Promise((r) => setTimeout(r, 300));
      const metricsRes = await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const card = document.querySelector('[data-testid="artwork-card"]');
          const dec = document.querySelector('[data-testid="grid-density-decrease"]');
          return {
            cardWidthPx: card ? Math.round(card.getBoundingClientRect().width * 10) / 10 : 0,
            title: dec ? dec.getAttribute('title') : '',
          };
        })()`,
        returnByValue: true,
      });
      const outPath = path.join(artifactsDir, outName);
      const densityShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(outPath, Buffer.from(densityShot.data, 'base64'));
      return {
        ...metricsRes.result.value,
        screenshot: path.relative(rootDir, outPath),
      };
    };

    const density3 = await clickAndMeasure('[data-testid="grid-density-decrease"]', 1, 'density-3.png');
    const density6 = await clickAndMeasure('[data-testid="grid-density-increase"]', 3, 'density-6.png');
    densityReport = { density3, density6 };
  }

  cdp.close();

  const profileOk = state.wordmark === EXPECTED_DISPLAY_NAME;
  const vaultOk = state.vaultLabel === EXPECTED_VAULT_LABEL;
  const yearGroupOk = state.yearHeaders >= 1;
  const folderResolveOk = selectionCheck.detailsFolder.length > 0;

  if (state.cards < 4 || state.decoded < 4 || !profileOk || !vaultOk || !yearGroupOk || !folderResolveOk) {
    console.error(
      `verify:visual FAILED: expected >= 4 cards/decoded imgs, wordmark="${EXPECTED_DISPLAY_NAME}", vaultLabel="${EXPECTED_VAULT_LABEL}", yearHeaders>=1, detailsFolder non-empty; got ${JSON.stringify({ ...state, ...selectionCheck })}`,
    );
    if (outputLines.length > 0) {
      console.error('Electron output:\n' + outputLines.join(''));
    }
    exitCode = 1;
  } else {
    console.log(
      JSON.stringify({
        ok: true,
        cardsRendered: state.cards,
        totalImgs: state.imgs,
        decodedImgs: state.decoded,
        yearHeaders: state.yearHeaders,
        topbarWordmark: state.wordmark,
        activeVaultLabel: state.vaultLabel,
        resolvedDetailsFolder: selectionCheck.detailsFolder,
        screenshot: path.relative(rootDir, shotPath),
        ...(densityReport ? { density: densityReport } : {}),
      }),
    );
  }
} catch (err) {
  console.error('verify:visual ERROR:', err instanceof Error ? err.message : err);
  if (outputLines.length > 0) {
    console.error('Electron output:\n' + outputLines.join(''));
  }
  exitCode = 1;
} finally {
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

process.exit(exitCode);
