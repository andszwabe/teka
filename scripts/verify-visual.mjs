import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import crypto from 'node:crypto';
import { syntheticPicturePdf } from '../tests/helpers/synthetic-picture-pdf.ts';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactsDir = path.join(rootDir, 'artifacts');
const builtEntry = path.join(rootDir, 'out', 'main', 'index.js');

if (!fs.existsSync(builtEntry)) {
  console.error('Built app not found at out/main/index.js. Run `npm run build` first.');
  process.exit(1);
}

fs.mkdirSync(artifactsDir, { recursive: true });

// Demo images are original abstract placeholders generated here, never reproductions of any artwork.
const ART_WIDTH = 720;
const ART_HEIGHT = 540;

const PALETTES = {
  tealOchre: ['#1f5c63', '#3f8a86', '#d29a3a', '#ead7a8', '#173a44'],
  rustCream: ['#8f3b25', '#c2603a', '#f0e4cc', '#d9a27a', '#4e261d'],
  blueSand: ['#14284b', '#2e5689', '#d8c29a', '#8ea9c1', '#0c1730'],
  greenRose: ['#2f5a41', '#6f9468', '#d98f92', '#efd9d0', '#1d3428'],
};

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function grainLayer(random) {
  const data = Buffer.alloc(ART_WIDTH * ART_HEIGHT * 4);
  for (let i = 0; i < data.length; i += 4) {
    data.fill(96 + Math.floor(random() * 64), i, i + 3);
    data[i + 3] = 150;
  }
  return { input: data, raw: { width: ART_WIDTH, height: ART_HEIGHT, channels: 4 }, blend: 'soft-light' };
}

/** Four distinct hard-edged abstract compositions; `random` only jitters positions. */
const COMPOSITIONS = {
  geometry([base, mid, accent, light, dark], random) {
    const jitter = () => Math.round(random() * 30 - 15);
    const split = 300 + jitter();
    const horizon = 320 + jitter();
    return `
      <rect width="720" height="540" fill="${light}"/>
      <rect x="48" y="48" width="${split}" height="${horizon}" fill="${base}"/>
      <rect x="${48 + split}" y="48" width="${624 - split}" height="${190 + jitter()}" fill="${accent}"/>
      <rect x="48" y="${48 + horizon}" width="${190 + jitter()}" height="${444 - horizon}" fill="${dark}"/>
      <polygon points="${split - 30},492 672,${210 + jitter()} 672,492" fill="${mid}"/>
      <circle cx="${split + 70}" cy="${horizon - 20}" r="${88 + jitter()}" fill="${light}"/>
      <path d="M 90 ${horizon} L ${split} 90" stroke="${accent}" stroke-width="5"/>`;
  },
  arches([base, mid, accent, light, dark], random) {
    const cx = Math.round(330 + random() * 60);
    const arch = (r, fill) =>
      `<path d="M ${cx - r} 540 V 300 A ${r} ${r} 0 0 1 ${cx + r} 300 V 540 Z" fill="${fill}"/>`;
    return `
      <rect width="720" height="540" fill="${light}"/>
      ${arch(252, base)}${arch(194, accent)}${arch(136, light)}${arch(78, mid)}
      <path d="M -20 430 C 160 330, 300 520, 470 400 S 650 330, 740 370" stroke="${dark}" stroke-width="34" fill="none"/>
      <path d="M -20 468 C 160 368, 300 558, 470 438 S 650 368, 740 408" stroke="${accent}" stroke-width="10" fill="none"/>`;
  },
  bands([base, mid, accent, light, dark], random) {
    let top = 0;
    const bands = [
      [light, 118],
      [mid, 54],
      [base, 132],
      [accent, 30],
      [light, 46],
      [dark, 72],
      [mid, 88],
    ]
      .map(([fill, height]) => {
        const tilt = Math.round(random() * 22 - 11);
        const band = `<polygon points="0,${top} 720,${top + tilt} 720,540 0,540" fill="${fill}"/>`;
        top += height;
        return band;
      })
      .join('');
    return `${bands}<rect x="${Math.round(430 + random() * 80)}" y="64" width="112" height="112" fill="${accent}"/>`;
  },
  layers([base, mid, accent, light, dark], random) {
    const jitter = () => Math.round(random() * 40 - 20);
    return `
      <rect width="720" height="540" fill="${light}"/>
      <circle cx="${270 + jitter()}" cy="${235 + jitter()}" r="180" fill="${mid}" opacity="0.85"/>
      <polygon points="${250 + jitter()},480 ${455 + jitter()},55 ${665 + jitter()},440" fill="${accent}" opacity="0.75"/>
      <rect x="${95 + jitter()}" y="${280 + jitter()}" width="400" height="180" transform="rotate(-9 295 370)" fill="${base}" opacity="0.7"/>
      <path d="M 70 ${120 + jitter()} Q 250 40 420 ${130 + jitter()}" stroke="${dark}" stroke-width="14" stroke-linecap="round" fill="none"/>
      <path d="M ${520 + jitter()} 80 L ${610 + jitter()} 250 M ${565 + jitter()} 70 L ${650 + jitter()} 225" stroke="${dark}" stroke-width="7" stroke-linecap="round"/>`;
  },
};

async function renderSvg(body, random) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ART_WIDTH}" height="${ART_HEIGHT}">
    <defs>
      <filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="34"/></filter>
      <filter id="edge" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="5"/></filter>
      <radialGradient id="vignette" cx="0.5" cy="0.45" r="0.75">
        <stop offset="0.55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.14"/>
      </radialGradient>
    </defs>
    ${body}
    <rect width="720" height="540" fill="url(#vignette)"/>
  </svg>`;
  return sharp(Buffer.from(svg))
    .composite([grainLayer(random)])
    .removeAlpha()
    .jpeg({ quality: 90 })
    .toBuffer();
}

function mkPainting(composition, palette, seed) {
  const random = seededRandom(seed);
  return renderSvg(COMPOSITIONS[composition](palette, random), random);
}

/** A generic gallery room: lit wall, floor and abstract canvases. `hang` lists [x, y, width, palette, composition]. */
function mkRoomView(hang, seed) {
  const random = seededRandom(seed);
  const canvases = hang
    .map(([x, y, width, palette, composition]) => {
      const height = width * 0.75;
      return (
        `<rect x="${x + 10}" y="${y + 14}" width="${width}" height="${height}" fill="#000" opacity="0.28" filter="url(#edge)"/>` +
        `<svg x="${x}" y="${y}" width="${width}" height="${height}" viewBox="0 0 720 540">${COMPOSITIONS[composition](palette, random)}</svg>`
      );
    })
    .join('');
  return renderSvg(
    `<rect width="720" height="540" fill="#e4e0d8"/>
     <ellipse cx="360" cy="110" rx="380" ry="190" fill="#fbf9f4" opacity="0.8" filter="url(#soft)"/>
     <rect y="412" width="720" height="128" fill="#9b8a75"/>
     <path d="M0 412 H720 M150 412 L60 540 M360 412 V540 M570 412 L660 540" stroke="#6f604f" stroke-width="2" opacity="0.45"/>
     ${canvases}`,
    random,
  );
}

function writeFixtureFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

// Titles, years and exhibitions are real (Marcel Broodthaers); dimensions are deliberately omitted.
async function buildFixtureArchive(archiveDir) {
  const at = (...segments) => path.join(archiveDir, ...segments);

  // 1–4. Two artworks in each of two years, one web image per work
  const works = [
    ['1968', '68_Académie-I', 'geometry', PALETTES.tealOchre],
    ['1968', '68_Truly', 'arches', PALETTES.rustCream],
    ['1975', '75_La-Salle-Blanche', 'bands', PALETTES.blueSand],
    ['1975', '75_Décor-A-Conquest', 'layers', PALETTES.greenRose],
  ];
  for (const [index, [year, slug, composition, palette]] of works.entries()) {
    writeFixtureFile(at(year, slug, `${slug}_crop.jpg`), await mkPainting(composition, palette, index + 1));
  }

  // 5. Exhibition folders with install view + texts
  const moma = at('2016', '16_moma_marcel-broodthaers-a-retrospective');
  writeFixtureFile(
    path.join(moma, '16_marcel-broodthaers-a-retrospective_install_01.jpg'),
    await mkRoomView(
      [
        [60, 150, 180, PALETTES.blueSand, 'bands'],
        [270, 130, 220, PALETTES.rustCream, 'arches'],
        [520, 160, 150, PALETTES.tealOchre, 'geometry'],
      ],
      2016,
    ),
  );
  writeFixtureFile(
    path.join(moma, 'texts', 'nota-prasowa.txt'),
    'Marcel Broodthaers: A Retrospective — The Museum of Modern Art, New York, 2016.\n',
  );
  writeFixtureFile(
    path.join(moma, 'texts', 'tekst-kuratorski.docx'),
    Buffer.from('PK\x03\x04mock', 'latin1'),
  );

  const documenta = at('1972', '72_neue-galerie_documenta-5');
  writeFixtureFile(
    path.join(documenta, '72_documenta-5_install_01.jpg'),
    await mkRoomView(
      [
        [90, 120, 250, PALETTES.greenRose, 'layers'],
        [390, 150, 230, PALETTES.rustCream, 'arches'],
      ],
      1972,
    ),
  );
  writeFixtureFile(
    path.join(documenta, 'texts', 'nota-prasowa.txt'),
    'documenta 5 — Neue Galerie, Kassel, 1972. Marcel Broodthaers: Section Publicité.\n',
  );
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

/** Opens the PDF list, views the file, zooms and turns a page; reads back what was actually drawn. */
async function checkPdfViewer(cdp) {
  const run = async (expression) =>
    (await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))
      .result.value;
  const until = async (expression) => {
    const start = Date.now();
    while (Date.now() - start < 10000) {
      if (await run(expression)) return true;
      // PDF.js draws on animation frames, which the virtual display only makes when one is asked for.
      await cdp.send('Page.captureScreenshot', { format: 'png' });
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  };
  const click = async (selector) => {
    await until(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
    await run(`document.querySelector(${JSON.stringify(selector)})?.click()`);
  };
  const press = (label) =>
    run(`[...document.querySelectorAll('[data-testid="pdf-viewer"] button, [data-testid="document-row"] button')]
      .find((b) => b.textContent.trim() === ${JSON.stringify(label)})?.click()`);
  const drawn = (page, width) =>
    until(`(() => { const c = document.querySelector('[data-testid="pdf-canvas"]');
      return c?.dataset.renderedPage === '${page}' && c.style.width === '${width}px'; })()`);

  await click('[data-testid="vault-switcher-trigger"]');
  await click('[data-testid="archive-switcher-documents"]');
  await until(`Boolean(document.querySelector('[data-testid="document-row"]'))`);
  await press('View');
  const first = await drawn(1, 200);
  await press('Zoom in');
  const zoomed = await drawn(1, 250);
  await press('Next page');
  const second = await drawn(2, 250);
  // The synthetic page has a grey box, so a canvas that was really drawn holds mid-grey pixels.
  const inked = await run(`(() => { const c = document.querySelector('[data-testid="pdf-canvas"]');
    if (!c) return false;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] === 255 && d[i] > 100 && d[i] < 160) return true;
    return false; })()`);
  const remote = await run(
    `performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /^(https?|wss?):/.test(n))`,
  );
  const remoteRefused = await run(`fetch('https://example.com/x.pdf').then(() => false, () => true)`);
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(artifactsDir, 'visual-pdf.png'), Buffer.from(shot.data, 'base64'));
  // PDF.js falls back to the window's own thread, leaving this behind, when its worker cannot start.
  const ownThread = await run(`typeof globalThis.pdfjsWorker === 'undefined'`);
  // Click the picture on the zoomed second page, then save it: this runs the packed reading worker.
  const count = `document.querySelector('[data-testid="pdf-selection-count"]')?.textContent`;
  await until(`Boolean(document.querySelector('[data-testid="pdf-picture"]'))`);
  await run(`(() => { const box = document.querySelector('[data-testid="pdf-picture"]').getBoundingClientRect();
    document.querySelector('[data-testid="pdf-picture-overlay"]').dispatchEvent(new MouseEvent('click', {
      bubbles: true, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 })); })()`);
  const chosen = await until(`${count} === '1 picture chosen'`);
  const pickShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(
    path.join(artifactsDir, 'visual-pdf-pick.png'),
    Buffer.from(pickShot.data, 'base64'),
  );
  await press('Save to vault');
  const saved = await until(
    `Boolean(document.querySelector('[data-testid="pdf-viewer"] [role="status"]')?.textContent.startsWith('1 picture saved'))`,
  );
  const ok =
    first &&
    zoomed &&
    second &&
    inked &&
    ownThread &&
    remoteRefused &&
    remote.length === 0 &&
    chosen &&
    saved;
  return { ok, first, zoomed, second, inked, ownThread, remoteRefused, remote, chosen, saved };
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

const EXPECTED_DISPLAY_NAME = 'Marcel Broodthaers';
const EXPECTED_VAULT_LABEL = 'Marcel Broodthaers_teka';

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

/** `--curator-start` captures a curator's start view instead of running the artist checks. */
const curatorStart = process.argv.includes('--curator-start');

if (curatorStart) {
  const preferencesPath = path.join(tekaConfigDir, 'preferences.json');
  const preferences = JSON.parse(fs.readFileSync(preferencesPath, 'utf8'));
  preferences.userProfile.role = 'curator';
  fs.writeFileSync(preferencesPath, JSON.stringify(preferences, null, 2), 'utf8');
  writeFixtureFile(
    path.join(fixtureArchive, '.teka', 'archives', `${crypto.randomUUID()}.json`),
    JSON.stringify({
      name: 'Marcel Broodthaers',
      vault: { vaultId: crypto.randomUUID(), path: path.join(tmpDir, 'artist-archive') },
    }),
  );
}

// One linked artist with one synthetic PDF, to drive the viewer in the built app (file://, real CSP).
function writeFixtureDocument(root) {
  const artistVaultId = crypto.randomUUID();
  // One mid-grey picture on each of two pages.
  const page = { place: [{ picture: 0, matrix: [120, 0, 0, 80, 40, 60] }] };
  const bytes = syntheticPicturePdf(
    [{ width: 120, height: 80, data: Buffer.alloc(120 * 80 * 3, 128) }],
    [page, page],
    { openScript: 'app.alert(1)' },
  );
  const record = (folder, value) =>
    writeFixtureFile(
      path.join(root, '.teka', folder, `${crypto.randomUUID()}.json`),
      JSON.stringify(value),
    );
  writeFixtureFile(path.join(root, '_documents', 'catalogue.pdf'), bytes);
  record('archives', {
    name: 'Example Gallery',
    vault: { vaultId: artistVaultId, path: path.join(tmpDir, 'artist') },
  });
  record('documents', {
    artistVaultId,
    path: '_documents/catalogue.pdf',
    originalName: 'catalogue.pdf',
    title: 'Synthetic catalogue',
    pageCount: 2,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
  });
}
if (!curatorStart) writeFixtureDocument(fixtureArchive);

/** Returns an exit code. The exhibitions are made through the app's own calls. */
async function captureCuratorStart(cdp) {
  const evaluate = async (expression) =>
    (await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))
      .result.value;
  const waitFor = async (expression) => {
    const start = Date.now();
    while (Date.now() - start < 20000) {
      if (await evaluate(expression)) return true;
      await new Promise((r) => setTimeout(r, 200));
    }
    return false;
  };
  const click = (testId) => evaluate(`document.querySelector('[data-testid="${testId}"]')?.click()`);
  const capture = async (name) => {
    await new Promise((r) => setTimeout(r, 1500));
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(artifactsDir, name), Buffer.from(shot.data, 'base64'));
  };
  const fail = async (step) => {
    const text = await evaluate(`document.body.innerText.slice(0, 600)`);
    console.error(`verify:visual FAILED (curator start): ${step}. The window shows:\n${text}`);
    return 1;
  };

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  if (!(await waitFor(`!!document.querySelector('[data-testid="curator-start-view"]')`))) {
    return fail('the start view did not open');
  }
  // The hidden display does not advance transitions, so they are switched off for these shots.
  await evaluate(
    `document.head.insertAdjacentHTML('beforeend', '<style>*, *::before, *::after { transition: none !important; }</style>')`,
  );
  for (const [title, startDate] of [
    ['The Eagle from the Oligocene to the Present', '1972-05-16'],
    ['Décor', '1975-06-11'],
  ]) {
    const details = JSON.stringify({
      title,
      status: 'past',
      startDate,
      endDate: '',
      venue: 'Example Gallery',
      city: '',
      coCurators: [],
      text: '',
      artists: [],
      attachments: [],
    });
    const made = await evaluate(
      `window.teka.createExhibition(${details}, null).then((r) => r.ok || r.message)`,
    );
    if (made !== true) return fail(`an exhibition was not saved: ${made}`);
  }
  // Home reads the list again.
  await click('topbar-wordmark');
  if (
    !(await waitFor(
      `document.querySelectorAll('[data-testid="curator-start-exhibition"]').length === 2 &&
       !!document.querySelector('[data-testid="curator-start-archive"]')`,
    ))
  ) {
    return fail('the archive and exhibitions were not listed');
  }
  await capture('curator-start.png');
  await click('topbar-theme-btn');
  if (!(await waitFor(`document.documentElement.dataset.theme === 'dark'`))) {
    return fail('the dark theme did not apply');
  }
  await capture('curator-start-dark.png');
  console.log(
    JSON.stringify({
      ok: true,
      screenshot: 'artifacts/curator-start.png',
      screenshotDark: 'artifacts/curator-start-dark.png',
    }),
  );
  return 0;
}

const cdpPort = 9235;
// `--packaged <binary>` runs the same checks against a packed app instead of the built folder.
const packagedAt = process.argv.indexOf('--packaged');
const packaged = packagedAt === -1 ? null : path.resolve(process.argv[packagedAt + 1]);
const electronBin = packaged ?? path.join(rootDir, 'node_modules', '.bin', 'electron');
const appArgs = packaged ? [] : ['.'];
const useXvfb = process.platform === 'linux';
const cmd = useXvfb ? 'xvfb-run' : electronBin;
const args = useXvfb
  ? [
      '-a',
      '--server-args=-screen 0 1440x920x24',
      electronBin,
      ...appArgs,
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      '--no-sandbox',
      '--disable-gpu',
    ]
  : [
      ...appArgs,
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

run: try {
  const wsUrl = await waitForCdpTarget(cdpPort, 25000);
  const cdp = await createCdpClient(wsUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  if (curatorStart) {
    exitCode = await captureCuratorStart(cdp);
    cdp.close();
    break run;
  }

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

  // 16:10 hero view at default density, sized for both year groups.
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await new Promise((r) => setTimeout(r, 600));
  const shotPath = path.join(artifactsDir, 'visual-grid.png');
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));

  // Capture dark-theme grid screenshot, then restore light theme.
  await cdp.send('Runtime.evaluate', {
    expression: `document.querySelector('[data-testid="topbar-theme-btn"]')?.click()`,
  });
  const darkStart = Date.now();
  while (Date.now() - darkStart < 3000) {
    const themeRes = await cdp.send('Runtime.evaluate', {
      expression: `document.documentElement.dataset.theme`,
      returnByValue: true,
    });
    if (themeRes.result.value === 'dark') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await new Promise((r) => setTimeout(r, 250));
  const darkShotPath = path.join(artifactsDir, 'visual-grid-dark.png');
  const darkShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(darkShotPath, Buffer.from(darkShot.data, 'base64'));

  await cdp.send('Runtime.evaluate', {
    expression: `document.querySelector('[data-testid="topbar-theme-btn"]')?.click()`,
  });
  const lightStart = Date.now();
  while (Date.now() - lightStart < 3000) {
    const themeRes = await cdp.send('Runtime.evaluate', {
      expression: `document.documentElement.dataset.theme`,
      returnByValue: true,
    });
    if (themeRes.result.value !== 'dark') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await new Promise((r) => setTimeout(r, 150));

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

  // Screenshots of the accent colour: Settings and the app in both themes, then the setup page.
  if (process.argv.includes('--capture-accent')) {
    const run = async (expression) => {
      await cdp.send('Runtime.evaluate', { expression, awaitPromise: true });
      await new Promise((r) => setTimeout(r, 500));
    };
    const click = (testId) => run(`document.querySelector('[data-testid="${testId}"]')?.click()`);
    const snap = async (name) => {
      // Let colour transitions and the setup page's fade finish.
      await new Promise((r) => setTimeout(r, 2000));
      const png = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(artifactsDir, `${name}.png`), Buffer.from(png.data, 'base64'));
    };
    const fill = (testId, value) =>
      run(`(() => {
        const input = document.querySelector('[data-testid="${testId}"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${value}');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);

    // The hidden display does not advance transitions, so they are switched off for these shots.
    await run(
      `document.head.insertAdjacentHTML('beforeend', '<style>*, *::before, *::after { transition: none !important; }</style>')`,
    );
    await run(`window.teka.saveVaultAccent('#2456c8')`);
    await click('topbar-settings-btn');
    await click('settings-tab-display');
    await run(`document.querySelector('[data-testid="accent-picker"]')?.scrollIntoView()`);
    await snap('accent-settings-light');
    await click('topbar-theme-btn');
    await snap('accent-settings-dark');
    await click('settings-modal-close');
    await click('artwork-card');
    await snap('accent-app-dark');
    await click('topbar-theme-btn');
    await snap('accent-app-light');

    await click('topbar-settings-btn');
    await click('settings-tab-vault');
    await click('settings-create-vault');
    await new Promise((r) => setTimeout(r, 2000));
    await fill('onboarding-first-name', 'Marcel');
    await fill('onboarding-surname', 'Broodthaers');
    await click('onboarding-next');
    await new Promise((r) => setTimeout(r, 2000));
    await click('onboarding-skip-birth-date');
    await new Promise((r) => setTimeout(r, 2000));
    await click('onboarding-role-curator');
    await new Promise((r) => setTimeout(r, 2000));
    await click('accent-blue');
    await snap('accent-setup');
  }

  const pdfCheck = await checkPdfViewer(cdp);

  cdp.close();

  const profileOk = state.wordmark === EXPECTED_DISPLAY_NAME;
  const vaultOk = state.vaultLabel === EXPECTED_VAULT_LABEL;
  const yearGroupOk = state.yearHeaders >= 1;
  const folderResolveOk = selectionCheck.detailsFolder.length > 0;

  if (state.cards < 4 || state.decoded < 4 || !profileOk || !vaultOk || !yearGroupOk || !folderResolveOk || !pdfCheck.ok) {
    console.error(
      `verify:visual FAILED: expected >= 4 cards/decoded imgs, wordmark="${EXPECTED_DISPLAY_NAME}", vaultLabel="${EXPECTED_VAULT_LABEL}", yearHeaders>=1, detailsFolder non-empty; got ${JSON.stringify({ ...state, ...selectionCheck, pdf: pdfCheck })}`,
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
        screenshotDark: path.relative(rootDir, darkShotPath),
        pdf: pdfCheck,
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
