import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { ExifTool } from 'exiftool-vendored';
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

  const workDir = path.join(archiveDir, '2026', '26_swiatlo-nad-woda_100x120cm');
  fs.mkdirSync(workDir, { recursive: true });
  const cropPath = path.join(workDir, '26_swiatlo-nad-woda_100x120cm_crop.jpg');
  const wallPath = path.join(workDir, '26_swiatlo-nad-woda_100x120cm_wall.jpg');
  fs.writeFileSync(cropPath, await mkImg(188, 72, 54));
  fs.writeFileSync(wallPath, await mkImg(74, 108, 128));

  const work2Dir = path.join(archiveDir, '2026', '26_brzask_80x100cm');
  fs.mkdirSync(work2Dir, { recursive: true });
  const work2Path = path.join(work2Dir, '26_brzask_80x100cm_crop.jpg');
  fs.writeFileSync(work2Path, await mkImg(140, 118, 92));

  const exhibDir = path.join(archiveDir, '2026', '26_repassage_ciche-ogrody');
  fs.mkdirSync(exhibDir, { recursive: true });
  const view1Path = path.join(exhibDir, '26_ciche-ogrody_install_01.jpg');
  const view2Path = path.join(exhibDir, '26_ciche-ogrody_install_02.jpg');
  fs.writeFileSync(view1Path, await mkImg(212, 208, 198));
  fs.writeFileSync(view2Path, await mkImg(196, 192, 184));
  fs.writeFileSync(
    path.join(exhibDir, 'press-note.txt'),
    'Ciche ogrody explores nocturnal light and quiet interiors.\nCurated at Galerie Repassage.',
  );
  fs.writeFileSync(
    path.join(exhibDir, 'statement.md'),
    '# Artist Statement\nOil on linen works painted between 2025 and 2026.',
  );

  const miscDir = path.join(archiveDir, '2026', 'unsorted');
  fs.mkdirSync(miscDir, { recursive: true });
  fs.writeFileSync(path.join(miscDir, 'IMG_4821.jpg'), await mkImg(96, 122, 86));

  const et = new ExifTool({ taskTimeoutMillis: 15000 });
  try {
    const work1Struct = {
      AOSourceInvNo: 'TK-26-STG01',
      AOTitle: 'Światło nad wodą',
      AOCreator: ['Katarzyna Kobro'],
      AODateCreated: '2026',
      AOPhysicalDescription: 'Olej na płótnie, 100 × 120 cm',
    };
    const work2Struct = {
      AOSourceInvNo: 'TK-26-STG02',
      AOTitle: 'Brzask',
      AOCreator: ['Katarzyna Kobro'],
      AODateCreated: '2026',
      AOPhysicalDescription: 'Akryl na płótnie, 80 × 100 cm',
    };
    const loc = [{ Sublocation: 'Galerie Repassage', City: 'Warszawa', CountryName: 'Polska' }];

    await et.write(
      cropPath,
      {
        'XMP-iptcExt:ArtworkOrObject': [work1Struct],
        'XMP-iptcExt:Event': 'Ciche ogrody',
        'XMP-iptcExt:LocationShown': loc,
        'XMP-dc:Subject': ['type:artwork', 'shot:crop', 'event:gallery', 'show:solo', 'event-year:2026'],
      },
      ['-overwrite_original', '-codedcharacterset=utf8'],
    );
    await et.write(
      wallPath,
      {
        'XMP-iptcExt:ArtworkOrObject': [work1Struct],
        'XMP-iptcExt:Event': 'Ciche ogrody',
        'XMP-iptcExt:LocationShown': loc,
        'XMP-dc:Subject': ['type:artwork', 'shot:wall', 'event:gallery', 'show:solo', 'event-year:2026'],
      },
      ['-overwrite_original', '-codedcharacterset=utf8'],
    );
    await et.write(
      work2Path,
      {
        'XMP-iptcExt:ArtworkOrObject': [work2Struct],
        'XMP-iptcExt:Event': 'Ciche ogrody',
        'XMP-iptcExt:LocationShown': loc,
        'XMP-dc:Subject': ['type:artwork', 'shot:crop', 'event:gallery', 'show:solo', 'event-year:2026'],
      },
      ['-overwrite_original', '-codedcharacterset=utf8'],
    );
    for (const vp of [view1Path, view2Path]) {
      await et.write(
        vp,
        {
          'XMP-iptcExt:ArtworkOrObject': [work1Struct, work2Struct],
          'XMP-iptcExt:Event': 'Ciche ogrody',
          'XMP-iptcExt:LocationShown': loc,
          'XMP-dc:Subject': ['type:view', 'shot:install', 'event:gallery', 'show:solo', 'event-year:2026'],
        },
        ['-overwrite_original', '-codedcharacterset=utf8'],
      );
    }
  } finally {
    await et.end();
  }
}

async function make16BitTiff(width, height, r, g, b) {
  const pixelCount = width * height;
  const raw16 = new Uint16Array(pixelCount * 3);
  const r16 = Math.round((r / 255) * 65535);
  const g16 = Math.round((g / 255) * 65535);
  const b16 = Math.round((b / 255) * 65535);
  for (let i = 0; i < pixelCount; i += 1) {
    raw16[i * 3] = r16;
    raw16[i * 3 + 1] = g16;
    raw16[i * 3 + 2] = b16;
  }
  return sharp(raw16, { raw: { width, height, channels: 3 } })
    .toColorspace('rgb16')
    .tiff({ compression: 'none' })
    .toBuffer();
}

async function sha256DecodedPixels(filePath) {
  const raw = await sharp(filePath).raw().toBuffer();
  return crypto.createHash('sha256').update(raw).digest('hex');
}

async function buildSecondVaultArchive(archiveDir) {
  const mkImg = (r, g, b) =>
    sharp({ create: { width: 96, height: 72, channels: 3, background: { r, g, b } } })
      .jpeg({ quality: 90 })
      .toBuffer();

  const workDir = path.join(archiveDir, '2026', '26_nocny-pejzaz_60x80cm');
  fs.mkdirSync(workDir, { recursive: true });
  const tifPath = path.join(workDir, '26_nocny-pejzaz_60x80cm_master_crop.tif');
  const jpgPath = path.join(workDir, '26_nocny-pejzaz_60x80cm_web_crop.jpg');
  fs.writeFileSync(tifPath, await make16BitTiff(96, 72, 34, 48, 72));
  fs.writeFileSync(jpgPath, await mkImg(34, 48, 72));

  const work2Dir = path.join(archiveDir, '2026', '26_cisza_50x70cm');
  fs.mkdirSync(work2Dir, { recursive: true });
  const work2JpgPath = path.join(work2Dir, '26_cisza_50x70cm_web_crop.jpg');
  fs.writeFileSync(work2JpgPath, await mkImg(88, 96, 110));

  const exhibDir = path.join(archiveDir, '2026', '26_galeria_nocne-pokazy');
  fs.mkdirSync(exhibDir, { recursive: true });
  const viewPath = path.join(exhibDir, '26_nocne-pokazy_install_01.jpg');
  fs.writeFileSync(viewPath, await mkImg(52, 56, 68));

  const et = new ExifTool({ taskTimeoutMillis: 15000 });
  try {
    const workStruct = {
      AOSourceInvNo: 'TK-26-NV02',
      AOTitle: 'Nocny pejzaż',
      AOCreator: ['Katarzyna Kobro'],
      AODateCreated: '2026',
      AOPhysicalDescription: 'Olej na płótnie, 60 × 80 cm',
    };
    const work2Struct = {
      AOSourceInvNo: 'TK-26-NV03',
      AOTitle: 'Cisza',
      AOCreator: ['Katarzyna Kobro'],
      AODateCreated: '2026',
      AOPhysicalDescription: 'Akryl na płótnie, 50 × 70 cm',
    };
    const loc = [{ Sublocation: 'Galeria Nocna', City: 'Warszawa', CountryName: 'Polska' }];

    await et.write(
      tifPath,
      {
        'XMP-xmpMM:DocumentID': 'xmp.did:nv02-tif',
        'XMP-xmpMM:InstanceID': 'xmp.iid:nv02-tif-0',
        'XMP-dc:Title': 'Nocny pejzaż',
        'XMP-xmp:Rating': 5,
        'XMP-iptcExt:ArtworkOrObject': [workStruct],
        'XMP-iptcExt:Event': 'Nocne pokazy',
        'XMP-iptcExt:LocationShown': loc,
        'XMP-dc:Subject': ['type:artwork', 'shot:crop', 'event:gallery', 'show:solo', 'event-year:2026'],
      },
      ['-overwrite_original', '-codedcharacterset=utf8'],
    );
    await et.write(
      jpgPath,
      {
        'XMP-xmpMM:DocumentID': 'xmp.did:nv02-jpg',
        'XMP-xmpMM:InstanceID': 'xmp.iid:nv02-jpg-0',
        'XMP-dc:Title': 'Nocny pejzaż',
        'XMP-xmp:Rating': 5,
        'XMP-iptcExt:ArtworkOrObject': [workStruct],
        'XMP-iptcExt:Event': 'Nocne pokazy',
        'XMP-iptcExt:LocationShown': loc,
        'XMP-dc:Subject': ['type:artwork', 'shot:crop', 'event:gallery', 'show:solo', 'event-year:2026'],
      },
      ['-overwrite_original', '-codedcharacterset=utf8'],
    );
    await et.write(
      work2JpgPath,
      {
        'XMP-xmpMM:DocumentID': 'xmp.did:nv03-jpg',
        'XMP-xmpMM:InstanceID': 'xmp.iid:nv03-jpg-0',
        'XMP-dc:Title': 'Cisza',
        'XMP-iptcExt:ArtworkOrObject': [work2Struct],
        'XMP-iptcExt:Event': 'Nocne pokazy',
        'XMP-iptcExt:LocationShown': loc,
        'XMP-dc:Subject': ['type:artwork', 'shot:crop', 'event:gallery', 'show:solo', 'event-year:2026'],
      },
      ['-overwrite_original', '-codedcharacterset=utf8'],
    );
    await et.write(
      viewPath,
      {
        'XMP-xmpMM:DocumentID': 'xmp.did:nv02-view',
        'XMP-xmpMM:InstanceID': 'xmp.iid:nv02-view-0',
        'XMP-dc:Title': 'Nocne pokazy',
        'XMP-iptcExt:ArtworkOrObject': [workStruct, work2Struct],
        'XMP-iptcExt:Event': 'Nocne pokazy',
        'XMP-iptcExt:LocationShown': loc,
        'XMP-dc:Subject': ['type:view', 'shot:install', 'event:gallery', 'show:solo', 'event-year:2026'],
      },
      ['-overwrite_original', '-codedcharacterset=utf8'],
    );
  } finally {
    await et.end();
  }

  return {
    tifPath,
    jpgPath,
    work2JpgPath,
    viewPath,
    tifPixelsBefore: await sha256DecodedPixels(tifPath),
    jpgPixelsBefore: await sha256DecodedPixels(jpgPath),
  };
}

/**
 * A deterministic textured frame. Flat synthetic colours have a degenerate PDQ quality, so the
 * content verifier calls every non-primary copy `uncertain`; overlapping soft discs give a real
 * hash at both sizes, which is what the classify gestures need.
 */
function splatTexture(width, height, seed) {
  const raw = Buffer.alloc(width * height * 3, 128);
  let state = seed;
  const next = () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
  for (let k = 0; k < 40; k += 1) {
    const cx = next() * width;
    const cy = next() * height;
    const radius = 20 + next() * 120;
    for (let y = Math.max(0, Math.floor(cy - radius)); y < Math.min(height, cy + radius); y += 1) {
      for (let x = Math.max(0, Math.floor(cx - radius)); x < Math.min(width, cx + radius); x += 1) {
        if ((x - cx) ** 2 + (y - cy) ** 2 > radius * radius) continue;
        const index = (y * width + x) * 3;
        raw[index] = (x / width) * 255;
        raw[index + 1] = (y / height) * 255;
        raw[index + 2] = (k * 37) % 255;
      }
    }
  }
  return raw;
}

async function buildFixtureDelivery(deliveryDir) {
  const dir4k = path.join(deliveryDir, 'JPEG 4000px sRGB');
  const dirFull = path.join(deliveryDir, 'JPEG FULL sRGB');
  fs.mkdirSync(dir4k, { recursive: true });
  fs.mkdirSync(dirFull, { recursive: true });

  // The numeric token must be bare (`ABC_1581`) for the tier pass to read `fixed shadow` as a
  // re-edit label; `ABC1581` would be one word and the re-edit would become its own card.
  const stems = ['ABC_1581.jpg', 'ABC_1582.jpg', 'ABC_1583.jpg', 'ABC_1584.jpg'];

  const et = new ExifTool({ taskTimeoutMillis: 15000 });
  try {
    for (const [index, name] of stems.entries()) {
      const texture = splatTexture(800, 600, 1000 + index * 17);
      const encoded = (width, height) =>
        sharp(texture, { raw: { width: 800, height: 600, channels: 3 } })
          .resize(width, height, { fit: 'fill' })
          .jpeg({ quality: 75 })
          .toBuffer();
      const buf4k = await encoded(4000, 3000);
      const bufFull = await encoded(8000, 6000);

      const fullPath = path.join(dirFull, name);
      fs.writeFileSync(path.join(dir4k, name), buf4k);
      fs.writeFileSync(fullPath, bufFull);

      // One card carries a preferred re-edit: two verified master candidates, so the M gesture has
      // a second file to swap to. It is still one shot and one card.
      if (name === 'ABC_1581.jpg') {
        fs.writeFileSync(path.join(dirFull, 'ABC_1581 fixed shadow.jpg'), bufFull);
      }

      await et.write(
        fullPath,
        {
          'EXIF:DateTimeOriginal': '2025:09:22 14:30:00',
          'EXIF:GPSLatitude': 52.23,
          'EXIF:GPSLatitudeRef': 'N',
          'EXIF:GPSLongitude': 21.01,
          'EXIF:GPSLongitudeRef': 'E',
        },
        ['-overwrite_original', '-codedcharacterset=utf8'],
      );
    }
  } finally {
    await et.end();
  }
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

async function evalJs(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    const ex = res.exceptionDetails;
    const detail =
      ex.exception?.description ||
      ex.exception?.value ||
      (ex.text && ex.text !== 'Uncaught' ? ex.text : JSON.stringify(ex));
    throw new Error(`CDP evaluation error: ${detail} :: ${expression.slice(0, 160)}`);
  }
  return res.result?.value;
}

async function waitUntil(cdp, predicateExpr, timeoutMs = 15000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await evalJs(cdp, predicateExpr);
    if (val) return val;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function setReactInputValue(cdp, selector, value, focusFirst = false) {
  await evalJs(
    cdp,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Missing element: ' + ${JSON.stringify(selector)});
      if (${JSON.stringify(focusFirst)}) el.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`,
  );
}

async function dispatchKey(cdp, key, code, keyCode, modifiers = 0) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    modifiers,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    modifiers,
  });
}

function isGreenRgb(rgbStr) {
  const m = String(rgbStr || '').match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (!m) return false;
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  return g > r && g > b;
}

function isRedRgb(rgbStr) {
  const m = String(rgbStr || '').match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (!m) return false;
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  return r > g && r > b;
}

function countFilesRecursive(dir) {
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) count += countFilesRecursive(full);
    else if (entry.isFile()) count += 1;
  }
  return count;
}

function readSessionRecord(sessionDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(sessionDir, 'session.json'), 'utf8'));
  } catch {
    return {};
  }
}

/** The renderer writes through IPC; the script reads the same `session.json` the artist's app does. */
async function waitForSessionRecord(sessionDir, predicate, label, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const record = readSessionRecord(sessionDir);
    if (predicate(record)) return record;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for the session record: ${label}`);
}

function activeClassifyCardExpr() {
  return `document.querySelector('[data-testid="classify-card"][data-active="true"]')?.getAttribute('data-card-id') || ''`;
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-verify-stages-'));
const fixtureArchive = path.join(tmpDir, 'archive');
const fixtureArchive2 = path.join(tmpDir, 'archive2');
const fixtureDelivery = path.join(tmpDir, 'delivery');
const cacheDir = path.join(tmpDir, 'cache');
const configDir = path.join(tmpDir, 'config');
const dataDir = path.join(tmpDir, 'data'); // keeps the per-vault index out of the real app-data home
const tekaConfigDir = path.join(configDir, 'teka');
fs.mkdirSync(fixtureArchive, { recursive: true });
fs.mkdirSync(fixtureArchive2, { recursive: true });
fs.mkdirSync(fixtureDelivery, { recursive: true });
fs.mkdirSync(cacheDir, { recursive: true });
fs.mkdirSync(tekaConfigDir, { recursive: true });

fs.writeFileSync(
  path.join(tekaConfigDir, 'preferences.json'),
  JSON.stringify(
    {
      userProfile: { displayName: 'Katarzyna Kobro', role: 'artist' },
      vaults: [
        { id: 'v_stages', path: fixtureArchive, label: 'Warsaw Studio', artistName: null },
        { id: 'v_second', path: fixtureArchive2, label: 'Second Studio', artistName: null },
      ],
      activeVaultId: 'v_stages',
    },
    null,
    2,
  ),
  'utf8',
);

await buildFixtureArchive(fixtureArchive);
const secondVaultInfo = await buildSecondVaultArchive(fixtureArchive2);

// The second-vault artwork fixture is renamed on disk the moment its title is saved (the artwork
// folder follows the title), so its files are resolved at read time instead of captured at build.
function findSecondVaultArtworkFiles() {
  const stack = [fixtureArchive2];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const tif = entries.find((e) => e.isFile() && e.name.endsWith('_master_crop.tif'));
    if (tif) {
      const jpg = entries.find((e) => e.isFile() && e.name.endsWith('_web_crop.jpg'));
      return {
        tifPath: path.join(dir, tif.name),
        jpgPath: jpg ? path.join(dir, jpg.name) : null,
      };
    }
    for (const entry of entries) {
      if (entry.isDirectory()) stack.push(path.join(dir, entry.name));
    }
  }
  return null;
}

const capturedSecondVaultFiles = { tifPath: secondVaultInfo.tifPath, jpgPath: secondVaultInfo.jpgPath };

function secondVaultTifPath() {
  return findSecondVaultArtworkFiles()?.tifPath ?? capturedSecondVaultFiles.tifPath;
}

function secondVaultJpgPath() {
  return findSecondVaultArtworkFiles()?.jpgPath ?? capturedSecondVaultFiles.jpgPath;
}
await buildFixtureDelivery(fixtureDelivery);

function resolveVaultOpsDbPath(vaultRoot) {
  const vaultJsonPath = path.join(vaultRoot, '.teka', 'vault.json');
  if (!fs.existsSync(vaultJsonPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(vaultJsonPath, 'utf8'));
    if (typeof parsed?.vaultId !== 'string' || !parsed.vaultId) return null;
    return path.join(dataDir, 'teka', 'archives', parsed.vaultId, 'ops.sqlite');
  } catch {
    return null;
  }
}

function queryOpsJournalEntries(vaultRoot) {
  const opsPath = resolveVaultOpsDbPath(vaultRoot);
  if (!opsPath || !fs.existsSync(opsPath)) return [];
  const db = new DatabaseSync(opsPath, { readOnly: true });
  try {
    return db
      .prepare('SELECT record_type, payload_json FROM journal_entries ORDER BY seq ASC')
      .all();
  } finally {
    db.close();
  }
}

async function clickVaultSwitcherItem(cdp, label) {
  const clicked = await evalJs(
    cdp,
    `(() => {
      const items = Array.from(document.querySelectorAll('[data-testid="vault-switcher-item"]'));
      const hit = items.find((el) => (el.textContent || '').includes(${JSON.stringify(label)}));
      if (!hit) return false;
      hit.click();
      return true;
    })()`,
  );
  if (!clicked) throw new Error(`Missing vault switcher item: ${label}`);
}

const electronBin = path.join(rootDir, 'node_modules', '.bin', 'electron');
const useXvfb = process.platform === 'linux';
const outputLines = [];

async function launchElectronCdp({ port, initialArchive }) {
  const cmd = useXvfb ? 'xvfb-run' : electronBin;
  const args = useXvfb
    ? [
        '-a',
        '--server-args=-screen 0 1440x920x24',
        electronBin,
        '.',
        `--remote-debugging-port=${port}`,
        '--no-sandbox',
        '--disable-gpu',
      ]
    : ['.', `--remote-debugging-port=${port}`, '--no-sandbox', '--disable-gpu'];

  const env = {
    ...process.env,
    SHARP_IGNORE_GLOBAL_LIBVIPS: '1',
    XDG_CACHE_HOME: cacheDir,
    XDG_CONFIG_HOME: configDir,
    XDG_DATA_HOME: dataDir,
    TEKA_TEST_HARNESS: '1',
    TEKA_TEST_APPROVED_IMPORT_SOURCES: fixtureDelivery,
  };
  if (initialArchive) {
    env.TEKA_INITIAL_ARCHIVE = initialArchive;
  } else {
    delete env.TEKA_INITIAL_ARCHIVE;
  }

  const childProc = spawn(cmd, args, {
    cwd: rootDir,
    detached: true,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  childProc.stderr.on('data', (chunk) => outputLines.push(String(chunk)));
  childProc.stdout.on('data', (chunk) => outputLines.push(String(chunk)));

  try {
    const wsUrl = await waitForCdpTarget(port, 25000);
    const cdpClient = await createCdpClient(wsUrl);
    await cdpClient.send('Page.enable');
    await cdpClient.send('Runtime.enable');
    return { childProc, cdpClient };
  } catch (err) {
    try {
      process.kill(-childProc.pid, 'SIGKILL');
    } catch {
      childProc.kill('SIGKILL');
    }
    throw err;
  }
}

let exitCode = 0;
let activeChild = null;
let activeCdp = null;

try {
  const { childProc: child, cdpClient: cdp } = await launchElectronCdp({
    port: 9236,
    initialArchive: fixtureArchive,
  });
  activeChild = child;
  activeCdp = cdp;

  // 1. Wait for Browse stage (Artworks view) & decoded thumbnails
  await waitUntil(
    cdp,
    `(() => {
      const cards = document.querySelectorAll('[data-testid="artwork-card"]');
      const imgs = Array.from(document.querySelectorAll('img'));
      const decoded = imgs.filter(i => i.complete && i.naturalWidth > 0).length;
      return cards.length >= 2 && decoded >= 2;
    })()`,
    20000,
    'Browse Artworks render',
  );

  const navInitialCheck = await evalJs(
    cdp,
    `(() => ({
      backDisabled: Boolean(document.querySelector('[data-testid="nav-back-btn"]')?.disabled),
      forwardDisabled: Boolean(document.querySelector('[data-testid="nav-forward-btn"]')?.disabled),
      noticeAbsent: document.querySelector('[data-testid="vault-switch-history-notice"]') === null,
    }))()`,
  );

  const stageInfo = await evalJs(
    cdp,
    `(() => ({
      hasStageSwitcher: Boolean(document.querySelector('[data-testid="stage-switcher"]')),
      hasImportButton: Boolean(document.querySelector('[data-testid="topbar-mode-ingest"]')),
      launchedInBrowse: Boolean(document.querySelector('[data-testid="artworks-browse-view"]')),
      browseTabs: Array.from(document.querySelectorAll('[role="tablist"][aria-label="Categories"] [role="tab"]'))
        .map(el => (el.textContent || '').trim()),
      hasProjectsTab: Boolean(document.querySelector('[data-testid="view-tab-projects"]')),
      hasProjectsText: /virtual projects/i.test(document.body.innerText || ''),
    }))()`,
  );

  const browseShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(artifactsDir, 'stage-browse.png'), Buffer.from(browseShot.data, 'base64'));

  // 1b. Switch to Events view -> verify columns -> click event -> verify Installation views & Works in this show + expand
  await evalJs(cdp, `document.querySelector('[data-testid="view-tab-events"]')?.click()`);
  await waitUntil(
    cdp,
    `document.querySelectorAll('[data-testid="event-row"]').length >= 1`,
    10000,
    'Events list render',
  );

  const eventsListCheck = await evalJs(
    cdp,
    `(() => {
      const rowText = document.querySelector('[data-testid="event-row"]')?.textContent || '';
      return {
        hasKind: /gallery/i.test(rowText),
        hasYear: /2026/.test(rowText),
        hasVenue: /Galerie Repassage/i.test(rowText),
      };
    })()`,
  );

  await evalJs(cdp, `document.querySelector('[data-testid="event-row"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(
      document.querySelector('[data-testid="event-detail-view"]') &&
      document.querySelector('[data-testid="event-installation-views"]') &&
      document.querySelector('[data-testid="event-works-in-show"]')
    )`,
    10000,
    'Event detail render',
  );

  // Capture installation views & works in this show before clicking a work tile,
  // because clicking a work tile opens artwork-detail-view in place (post-cccc99c).
  const eventDetailCounts = await evalJs(
    cdp,
    `(() => ({
      installViewCount: document.querySelectorAll('[data-testid="event-installation-views"] [data-testid="stack-card"]').length,
      worksCount: document.querySelectorAll('[data-testid="event-works-in-show"] [data-testid="event-work-item"]').length,
    }))()`,
  );

  // A work in "Works in this show" is a tile that opens that artwork; there is no inline expander since cccc99c.
  await evalJs(cdp, `document.querySelector('[data-testid="event-works-in-show"] [data-testid="event-work-item"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="artwork-detail-view"]')) && document.querySelectorAll('[data-testid="stack-card"]').length >= 1`,
    8000,
    'Work shots opened from the event',
  );

  const openedShotCount = await evalJs(
    cdp,
    `document.querySelectorAll('[data-testid="stack-card"]').length`,
  );
  const eventDetailCheck = {
    ...eventDetailCounts,
    openedShotCount,
  };

  // Closing the detail is not optional: a work tile now opens the artwork in place, and while
  // the detail is mounted the Ingest stage never renders its entry screen (E-9).
  await evalJs(
    cdp,
    `(document.querySelector('[data-testid="artwork-detail-back"]') || document.querySelector('[data-testid="event-detail-back"]'))?.click()`,
  );
  await waitUntil(
    cdp,
    `!document.querySelector('[data-testid="artwork-detail-view"]') && !document.querySelector('[data-testid="event-detail-view"]')`,
    8000,
    'Event/artwork detail closed',
  );

  // Switch back to Artworks view before continuing stage tests
  await evalJs(cdp, `document.querySelector('[data-testid="view-tab-artworks"]')?.click()`);

  // 2. Import flow: entry → context → source → summary → copy, then the classify pass
  await evalJs(cdp, `document.querySelector('[data-testid="topbar-mode-ingest"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="ingest-stage"]') && document.querySelector('[data-testid="import-entry"]'))`,
    10000,
    'Import entry screen',
  );

  const importsRoot = path.join(fixtureArchive, 'imports');
  const sessionDirsBefore = fs.existsSync(importsRoot)
    ? fs.readdirSync(importsRoot).filter((name) =>
        fs.existsSync(path.join(importsRoot, name, 'import.json')),
      )
    : [];

  const entryCheck = await evalJs(
    cdp,
    `(() => ({
      ingestHasDialog: document.querySelectorAll('[role="dialog"], [aria-modal="true"]').length > 0,
      hasEntry: Boolean(document.querySelector('[data-testid="import-entry"]')),
      hasEventChoice: Boolean(document.querySelector('[data-testid="import-type-event"]')),
      hasStudioChoice: Boolean(document.querySelector('[data-testid="import-type-studio"]')),
      noSoloDuoGroupButtons: document.querySelector('[aria-label="Show Composition"]') === null,
      watchNoticeAbsent: document.querySelector('[data-testid="watch-degraded-notice"]') === null,
    }))()`,
  );

  // Screen 1 is a choice only; nothing is on disk until screen 2 commits.
  if (sessionDirsBefore.length !== 0) {
    throw new Error(`A session folder exists before screen 2: ${sessionDirsBefore.join(', ')}`);
  }

  await evalJs(cdp, `document.querySelector('[data-testid="import-type-event"]')?.click()`);
  await evalJs(cdp, `document.querySelector('[data-testid="import-type-next"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="import-kind-select"]') && document.querySelector('[data-testid="import-title-input"]'))`,
    10000,
    'Import context screen',
  );

  // The title starts empty: required-and-empty feedback must be visible before anything is typed.
  const titleEmptyCheck = await evalJs(
    cdp,
    `(() => {
      const el = document.querySelector('[data-testid="import-title-input"]');
      const cs = el ? getComputedStyle(el) : null;
      return {
        requiredEmpty: el?.getAttribute('data-required-empty') === 'true',
        borderColor: cs?.borderBottomColor || cs?.borderColor || '',
        nextDisabled: Boolean(document.querySelector('[data-testid="import-next"]')?.disabled),
      };
    })()`,
  );

  await setReactInputValue(cdp, '[data-testid="import-venue-input"]', 'Galerie Repassage');
  await setReactInputValue(cdp, '[data-testid="import-photographer-input"]', 'Jan Kowalski', true);
  await dispatchKey(cdp, 'Enter', 'Enter', 13);
  await waitUntil(
    cdp,
    `Array.from(document.querySelectorAll('[data-testid="import-photographer-chip"]')).some((el) => (el.textContent || '').includes('Jan Kowalski'))`,
    5000,
    'Photographer chip committed',
  );
  await waitUntil(
    cdp,
    `document.querySelector('[data-testid="import-credit-input"]')?.value === '© Katarzyna Kobro, courtesy of Galerie Repassage'`,
    8000,
    'Venue-aware credit prefill',
  );

  const creditPrefillCheck = await evalJs(
    cdp,
    `(() => {
      const creditEl = document.querySelector('[data-testid="import-credit-input"]');
      const cs = creditEl ? getComputedStyle(creditEl) : null;
      const yearEl = document.querySelector('[data-testid="import-year-chip"]');
      return {
        creditValue: creditEl?.value || '',
        creditAutofilled: creditEl?.getAttribute('data-autofilled') === 'true',
        creditColor: cs?.color || '',
        yearChipValue: (yearEl?.textContent || '').trim(),
        yearChipReadOnly: yearEl?.getAttribute('data-readonly') === 'true',
      };
    })()`,
  );

  await setReactInputValue(cdp, '[data-testid="import-title-input"]', 'Repassage');
  await waitUntil(
    cdp,
    `!document.querySelector('[data-testid="import-next"]')?.disabled`,
    5000,
    'Context Next enabled',
  );

  const contextShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(
    path.join(artifactsDir, 'stage-import-context.png'),
    Buffer.from(contextShot.data, 'base64'),
  );

  await evalJs(cdp, `document.querySelector('[data-testid="import-next"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="import-choose-folder"]') && document.querySelector('[data-testid="import-choose-zip"]'))`,
    10000,
    'Import source screen',
  );

  const sessionName = fs.existsSync(importsRoot)
    ? fs.readdirSync(importsRoot).find((name) =>
        fs.existsSync(path.join(importsRoot, name, 'import.json')),
      )
    : undefined;
  const sessionDir = sessionName ? path.join(importsRoot, sessionName) : '';
  const contextFiles = {
    hasSessionFolder: Boolean(sessionDir),
    hasImportJson: Boolean(sessionDir) && fs.existsSync(path.join(sessionDir, 'import.json')),
    hasSessionJson: Boolean(sessionDir) && fs.existsSync(path.join(sessionDir, 'session.json')),
    hasRawDir: Boolean(sessionDir) && fs.existsSync(path.join(sessionDir, 'raw')),
    hasEditedDir: Boolean(sessionDir) && fs.existsSync(path.join(sessionDir, 'edited')),
  };

  const sourceCollapsedCheck = await evalJs(
    cdp,
    `(() => ({
      chooseFolderButtons: document.querySelectorAll('[data-testid="import-choose-folder"]').length,
      chooseZipButtons: document.querySelectorAll('[data-testid="import-choose-zip"]').length,
      dropZonePresent: Boolean(document.querySelector('[data-testid="import-source-dropzone"]')),
      pasteInputVisible: Boolean(document.querySelector('[data-testid="import-source-path-input"]')),
    }))()`,
  );

  await evalJs(cdp, `document.querySelector('[data-testid="import-paste-path-toggle"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="import-source-path-input"]'))`,
    5000,
    'Paste-path input revealed',
  );
  await setReactInputValue(cdp, '[data-testid="import-source-path-input"]', fixtureDelivery);
  await evalJs(cdp, `document.querySelector('[data-testid="import-read-source"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="import-counts"]'))`,
    20000,
    'Source probe counts',
  );

  const sourceCheck = await evalJs(
    cdp,
    `(() => ({
      counts: (document.querySelector('[data-testid="import-counts"]')?.textContent || '').trim(),
      rawsLineVisible: Boolean(document.querySelector('[data-testid="import-raws-line"]')),
      outliersVisible: Boolean(document.querySelector('[data-testid="import-outliers"]')),
      nextEnabled: Boolean(document.querySelector('[data-testid="import-next"]') && !document.querySelector('[data-testid="import-next"]').disabled),
    }))()`,
  );

  await evalJs(cdp, `document.querySelector('[data-testid="import-next"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="import-summary"]'))`,
    10000,
    'Import summary screen',
  );

  const summaryCheck = await evalJs(
    cdp,
    `(() => ({
      text: (document.querySelector('[data-testid="import-summary"]')?.textContent || ''),
      confirmLabel: (document.querySelector('[data-testid="import-confirm"]')?.textContent || '').trim(),
    }))()`,
  );

  await evalJs(cdp, `document.querySelector('[data-testid="import-confirm"]')?.click()`);
  await waitUntil(
    cdp,
    `document.querySelectorAll('[data-testid="classify-card"]').length === 4`,
    60000,
    'Classify pass after copy',
  );

  const sessionOnDisk =
    sessionDir && fs.existsSync(path.join(sessionDir, 'session.json'))
      ? JSON.parse(fs.readFileSync(path.join(sessionDir, 'session.json'), 'utf8'))
      : {};
  const copyCheck = {
    editedFileCount: sessionDir ? countFilesRecursive(path.join(sessionDir, 'edited')) : 0,
    stage: sessionOnDisk.stage ?? null,
    sourcePath: sessionOnDisk.sourcePath ?? null,
  };

  // 3a. Classify pass: keyboard-first, one decision each, and the gate closed until the last one
  const classifyRows = await evalJs(
    cdp,
    `document.querySelectorAll('[data-testid="classify-card"]').length`,
  );
  const classifyGate = await evalJs(
    cdp,
    `(() => {
      const btn = document.querySelector('[data-testid="ingest-classify-continue-btn"]');
      return { disabled: btn ? btn.disabled : null, label: (btn?.textContent || '').trim() };
    })()`,
  );

  // `1` decides the first card and advances to the next undecided one.
  const firstCardId = await evalJs(cdp, activeClassifyCardExpr());
  await dispatchKey(cdp, '1', 'Digit1', 49);
  await waitUntil(
    cdp,
    `${activeClassifyCardExpr()} !== ${JSON.stringify(firstCardId)}`,
    8000,
    'Classify advance after 1',
  );
  const secondCardId = await evalJs(cdp, activeClassifyCardExpr());
  const recordAfterOne = await waitForSessionRecord(
    sessionDir,
    (record) => record.shots?.[firstCardId]?.classification === 'artwork',
    'Artwork decision persisted after 1',
  );

  // `2` is a View (event imports only).
  await dispatchKey(cdp, '2', 'Digit2', 50);
  await waitUntil(
    cdp,
    `${activeClassifyCardExpr()} !== ${JSON.stringify(secondCardId)}`,
    8000,
    'Classify advance after 2',
  );
  const thirdCardId = await evalJs(cdp, activeClassifyCardExpr());
  const recordAfterTwo = await waitForSessionRecord(
    sessionDir,
    (record) => record.shots?.[secondCardId]?.classification === 'view',
    'View decision persisted after 2',
  );

  // `X` rejects and advances.
  await dispatchKey(cdp, 'x', 'KeyX', 88);
  await waitUntil(
    cdp,
    `${activeClassifyCardExpr()} !== ${JSON.stringify(thirdCardId)}`,
    8000,
    'Classify advance after X',
  );
  const recordAfterReject = await waitForSessionRecord(
    sessionDir,
    (record) => record.shots?.[thirdCardId]?.classification === 'reject',
    'Reject decision persisted after X',
  );

  // `M` on the card with two candidate masters: the archived name changes, the count does not.
  const masterCardId = await evalJs(
    cdp,
    `(() => {
      const hit = Array.from(document.querySelectorAll('[data-testid="classify-card"]'))
        .find((row) => row.getAttribute('data-candidate-masters') === '2');
      if (!hit) return null;
      hit.click();
      return hit.getAttribute('data-card-id');
    })()`,
  );
  if (!masterCardId) throw new Error('No classify card with two candidate masters');
  await waitUntil(
    cdp,
    `${activeClassifyCardExpr()} === ${JSON.stringify(masterCardId)}`,
    8000,
    'Card with two candidate masters is active',
  );
  const masterBefore = (
    await evalJs(cdp, `document.querySelector('[data-testid="classify-master-name"]')?.textContent || ''`)
  ).trim();
  const archivedBefore = (
    await evalJs(cdp, `document.querySelector('[data-testid="classify-archived-count"]')?.textContent || ''`)
  ).trim();
  await dispatchKey(cdp, 'm', 'KeyM', 77);
  await waitUntil(
    cdp,
    `(document.querySelector('[data-testid="classify-master-name"]')?.textContent || '').trim() !== ${JSON.stringify(masterBefore)}`,
    8000,
    'Master name changes after M',
  );
  const masterAfter = (
    await evalJs(cdp, `document.querySelector('[data-testid="classify-master-name"]')?.textContent || ''`)
  ).trim();
  const archivedAfter = (
    await evalJs(cdp, `document.querySelector('[data-testid="classify-archived-count"]')?.textContent || ''`)
  ).trim();
  const recordAfterMaster = await waitForSessionRecord(
    sessionDir,
    (record) => Boolean(record.shots?.[masterCardId]?.masterPickFsPath),
    'Master pick persisted after M',
  );

  // `S` splits a card: the file list turns into checkboxes, confirm moves the checked files into a
  // new card right after the original. That card takes focus with an `unassigned` draft, so the
  // classify gate stays closed until the artist decides what was moved (P2-SPLIT-CARD).
  const preSplitIds = await evalJs(
    cdp,
    `Array.from(document.querySelectorAll('[data-testid="classify-card"]')).map(r => r.getAttribute('data-card-id'))`,
  );
  const splitSourceId = await evalJs(
    cdp,
    `(() => {
      const rows = document.querySelectorAll('[data-testid="classify-card"]');
      const last = rows[rows.length - 1];
      if (!last) return null;
      last.click();
      return last.getAttribute('data-card-id');
    })()`,
  );
  if (!splitSourceId) throw new Error('No classify card to split');
  await waitUntil(
    cdp,
    `${activeClassifyCardExpr()} === ${JSON.stringify(splitSourceId)}`,
    8000,
    'Card with two files is active',
  );
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="classify-split-strip"]'))`,
    5000,
    'Split strip on the multi-file card',
  );
  // Keyboard-first: `S` opens split mode without a modal, exactly like `M` and `?`.
  await dispatchKey(cdp, 's', 'KeyS', 83);
  await waitUntil(
    cdp,
    `document.querySelectorAll('[data-testid="classify-split-check"]').length === 2`,
    5000,
    'Split checkboxes on both files',
  );

  const splitShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(
    path.join(artifactsDir, 'stage-classify-split.png'),
    Buffer.from(splitShot.data, 'base64'),
  );

  // Check the 4000px file. A real `.click()` is enough for React's checkbox `onChange`; the enabled
  // confirm button is the proof the click reached state rather than only the DOM node.
  const splitChecked = await evalJs(
    cdp,
    `(() => {
      const input = Array.from(document.querySelectorAll('[data-testid="classify-split-check"]'))
        .find((el) => {
          const fsPath = el.getAttribute('data-fs-path') || '';
          return fsPath.includes('JPEG 4000px sRGB') && fsPath.endsWith('ABC_1584.jpg');
        });
      if (!input) return false;
      input.click();
      return true;
    })()`,
  );
  if (!splitChecked) throw new Error('No 4000px checkbox for ABC_1584 in split mode');
  await waitUntil(
    cdp,
    `(() => {
      const btn = document.querySelector('[data-testid="classify-split-confirm"]');
      return Boolean(btn && !btn.disabled);
    })()`,
    5000,
    'Split confirm enabled after checking a file',
  );
  await evalJs(cdp, `document.querySelector('[data-testid="classify-split-confirm"]')?.click()`);
  await waitUntil(
    cdp,
    `document.querySelectorAll('[data-testid="classify-card"]').length === 5`,
    15000,
    'Split creates a fifth card',
  );

  const splitCardId = await evalJs(cdp, activeClassifyCardExpr());
  const splitTookFocus = splitCardId !== '' && !preSplitIds.includes(splitCardId);
  const splitUndecided = await evalJs(
    cdp,
    `(() => {
      const row = document.querySelector('[data-testid="classify-card"][data-card-id=${JSON.stringify(splitCardId)}]');
      return Boolean(row) && row.getAttribute('data-state') === 'undecided';
    })()`,
  );
  const splitGateBlocked = await evalJs(
    cdp,
    `(() => {
      const btn = document.querySelector('[data-testid="ingest-classify-continue-btn"]');
      return Boolean(btn && btn.disabled) && /of 5 classified/.test(btn ? btn.textContent || '' : '');
    })()`,
  );
  // The record on disk is what a relaunch re-reads: the split override must already be there.
  const recordAfterSplit = await waitForSessionRecord(
    sessionDir,
    (record) => (record.splits?.length ?? 0) === 1,
    'Split override persisted on disk after S',
  );
  const splitOnDisk = (recordAfterSplit.splits?.length ?? 0) === 1;

  // Decide the card the split just focused as rejected: the walk already covers artwork and view,
  // and a rejected split card proves the gate opens only once the artist decides it.
  await dispatchKey(cdp, 'x', 'KeyX', 88);
  await waitForSessionRecord(
    sessionDir,
    (record) => record.shots?.[splitCardId]?.classification === 'reject',
    'Split card rejected',
  );

  // Restore the four original cards to artwork so the later describe assertions keep their card
  // order. The split card stays rejected: flipping it would move the view off describe row [3]
  // (orderCardsForDescribe ranks artworks, then views, then rejects).
  const classifyCardIds = await evalJs(
    cdp,
    `Array.from(document.querySelectorAll('[data-testid="classify-card"]')).map((row) => row.getAttribute('data-card-id'))`,
  );
  const restoredCardIds = classifyCardIds.filter((cardId) => cardId !== splitCardId);
  for (const cardId of restoredCardIds) {
    await evalJs(
      cdp,
      `document.querySelector('[data-testid="classify-card"][data-card-id=${JSON.stringify(cardId)}]')?.click()`,
    );
    await evalJs(cdp, `document.querySelector('[data-testid="classify-artwork"]')?.click()`);
    await new Promise((r) => setTimeout(r, 80));
  }
  const finalClassifyRecord = await waitForSessionRecord(
    sessionDir,
    (record) =>
      restoredCardIds.every(
        (cardId) => record.shots?.[cardId]?.classification === 'artwork',
      ) && record.shots?.[splitCardId]?.classification === 'reject',
    'All four original cards decided as artwork, the split card still rejected',
  );
  const classifyDone = {
    disabled: await evalJs(
      cdp,
      `(() => {
        const btn = document.querySelector('[data-testid="ingest-classify-continue-btn"]');
        return btn ? btn.disabled : null;
      })()`,
    ),
    decided: restoredCardIds.map(
      (cardId) => finalClassifyRecord.shots?.[cardId]?.classification ?? null,
    ),
  };

  const classifyGestures = {
    advancedAfterOne: secondCardId !== firstCardId,
    artworkPersisted: recordAfterOne.shots?.[firstCardId]?.classification === 'artwork',
    viewPersisted: recordAfterTwo.shots?.[secondCardId]?.classification === 'view',
    rejectPersisted: recordAfterReject.shots?.[thirdCardId]?.classification === 'reject',
    masterCardId,
    masterBefore,
    masterAfter,
    masterNameChanged: masterBefore !== masterAfter,
    archivedBefore,
    archivedAfter,
    archivedCountUnchanged: archivedBefore === archivedAfter,
    masterPickPersisted: Boolean(recordAfterMaster.shots?.[masterCardId]?.masterPickFsPath),
    splitCardId,
    splitTookFocus,
    splitUndecided,
    splitGateBlocked,
    splitOnDisk,
  };

  // Classification now lives only on the classify pass: set card 2 to View before leaving the
  // sweep, so the describe pass still exercises the view-kind and visible-works controls.
  await evalJs(
    cdp,
    `document.querySelectorAll('[data-testid="classify-card"]')[2]?.click()`,
  );
  await dispatchKey(cdp, '2', 'Digit2', 50);
  await waitForSessionRecord(
    sessionDir,
    (record) => record.shots?.[classifyCardIds[2]]?.classification === 'view',
    'Third card is a view for the describe pass',
  );

  // 3b. Describe pass: card switching, field retention & live title suggestions
  await evalJs(cdp, `document.querySelector('[data-testid="ingest-classify-continue-btn"]')?.click()`);
  // Five rows now: the split card is rejected and listed last. Checked against
  // `orderCardsForDescribe` (src/shared/ingest-draft.ts): a stable sort by classification rank —
  // artwork 0, view 1, exclude 2 — so with c0/c1/c3 artworks, c2 a view and the split card
  // rejected, describe order is [c0, c1, c3, c2 (view), split] and the [0], [1], [3] clicks below
  // still land on the same cards they did before the split.
  await waitUntil(
    cdp,
    `(() => {
      const rows = document.querySelectorAll('[data-testid="ingest-card-row"]');
      const previewImg = document.querySelector('[data-testid="ingest-preview-pane"] img');
      return rows.length === 5 && previewImg && previewImg.complete && previewImg.naturalWidth > 0;
    })()`,
    15000,
    'Ingest describe screen',
  );

  const cardsListed = await evalJs(
    cdp,
    `document.querySelectorAll('[data-testid="ingest-card-row"]').length`,
  );

  // Verify the 6 shot variants in exact order, the Back label for the `verso` slug, and red border on empty required field
  // Since S4-11 the variant is an ARIA combobox, not a <select>: focus it and wait for React to mount the listbox.
  await evalJs(cdp, `document.querySelector('[data-testid="ingest-variant-select"]')?.focus(); true;`);
  await waitUntil(
    cdp,
    `document.querySelectorAll('[data-testid^="ingest-variant-select-option-"]').length >= 6`,
    5000,
    'Variant combobox listbox opened',
  );
  const variantAndEmptyCheck = await evalJs(
    cdp,
    `(() => {
      const options = Array.from(
        document.querySelectorAll('[data-testid^="ingest-variant-select-option-"]'),
      ).map((o) => ({
        value: (o.getAttribute('data-testid') || '').replace('ingest-variant-select-option-', ''),
        label: (o.querySelector('span')?.textContent || o.textContent || '').trim(),
      }));
      const titleInput = document.querySelector('[data-testid="ingest-title-input"]');
      const titleCs = titleInput ? getComputedStyle(titleInput) : null;
      const summaryBtn = document.querySelector('[data-testid="ingest-review-summary-btn"]');
      return {
        optionValues: options.map((o) => o.value),
        versoLabel: options.find((o) => o.value === 'verso')?.label || '',
        emptyTitleRed: titleInput?.getAttribute('data-required-empty') === 'true',
        emptyTitleBorderColor: titleCs?.borderBottomColor || titleCs?.borderColor || '',
        summaryEnabled: Boolean(summaryBtn && !summaryBtn.disabled),
      };
    })()`,
  );

  // Select 'view' variant on Card 0 so persistence across card switching can be verified
  await evalJs(
    cdp,
    `(() => {
      const input = document.querySelector('[data-testid="ingest-variant-select"]');
      if (!input) throw new Error('Missing ingest-variant-select');
      input.focus();
      const option = document.querySelector('[data-testid="ingest-variant-select-option-view"]');
      if (!option) throw new Error('The variant listbox did not open');
      option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      return input.value;
    })()`,
  );

  // Medium renders as separate material/support chips. The import context now carries the profile's
  // default medium ("oil on canvas"); drop the material chip so this step still exercises a fresh
  // material against the inherited support, as the old pre-stage clear did.
  await evalJs(
    cdp,
    `(() => {
      const chip = Array.from(document.querySelectorAll('[data-testid="ingest-medium-chip"]'))
        .find((el) => (el.textContent || '').trim().startsWith('oil'));
      chip?.querySelector('button')?.click();
      return true;
    })()`,
  );
  await waitUntil(
    cdp,
    `(() => {
      const chips = Array.from(document.querySelectorAll('[data-testid="ingest-medium-chip"]'))
        .map((el) => (el.textContent || '').trim().replace(/×$/, ''));
      return chips.length === 1 && chips[0] === 'on canvas';
    })()`,
    5000,
    'Inherited support-only medium',
  );
  await evalJs(cdp, `document.querySelector('[data-testid="ingest-medium-chips"]')?.click()`);
  await setReactInputValue(cdp, '[data-testid="ingest-medium-input"]', 'charcoal', true);
  await waitUntil(
    cdp,
    `document.querySelector('[data-testid="ingest-medium-suggestions"]') !== null`,
    5000,
    'Medium suggestion list opens',
  );
  await dispatchKey(cdp, 'Enter', 'Enter', 13);
  await waitUntil(
    cdp,
    `document.querySelectorAll('[data-testid="ingest-medium-chip"]').length >= 1`,
    5000,
    'First medium chip',
  );
  const mediumChip1Check = await evalJs(
    cdp,
    `(() => {
      const chip = document.querySelector('[data-testid="ingest-medium-chip"]');
      const cs = chip ? getComputedStyle(chip) : null;
      return {
        text: (chip?.textContent || '').trim(),
        kind: chip?.getAttribute('data-chip-kind') || '',
        autofilled: chip?.getAttribute('data-autofilled') === 'true',
        color: cs?.color || '',
      };
    })()`,
  );
  const mediumPairCheck = await evalJs(
    cdp,
    `(() => {
      const chips = Array.from(document.querySelectorAll('[data-testid="ingest-medium-chip"]')).map((el) =>
        (el.textContent || '').trim().replace(/×$/, ''),
      );
      return {
        chips,
        hasSupport: chips.some((c) => c.toLowerCase().startsWith('on ')),
        hasMaterial: chips.some((c) => !c.toLowerCase().startsWith('on ')),
      };
    })()`,
  );

  // Leaving a chip field commits what was typed — no Enter, and the value survives a card switch.
  // Move focus to another field rather than calling input.blur(), which SmartCombobox intercepts
  // via useCancelOnBlurCall as an Escape-cancel.
  await evalJs(cdp, `document.querySelector('[data-testid="ingest-medium-input"]')?.focus()`);
  await setReactInputValue(cdp, '[data-testid="ingest-medium-input"]', 'linen', true);
  await evalJs(
    cdp,
    `(() => {
      const nextField = document.querySelector('[data-testid="ingest-title-input"]');
      if (!nextField) throw new Error('Missing ingest-title-input');
      nextField.focus();
      return true;
    })()`,
  );
  await waitUntil(
    cdp,
    `document.querySelectorAll('[data-testid="ingest-medium-chip"]').length === 3`,
    5000,
    'chip committed on blur',
  );
  const chipBlurCommit = await evalJs(
    cdp,
    `Array.from(document.querySelectorAll('[data-testid="ingest-medium-chip"]')).map((el) =>
      (el.textContent || '').trim().replace(/×$/, ''),
    )`,
  );
  // Remove it again so the later assertions see the same two chips as before.
  await evalJs(
    cdp,
    `(() => {
      const chips = Array.from(document.querySelectorAll('[data-testid="ingest-medium-chip"]'));
      const added = chips.find((el) => (el.textContent || '').includes('linen'));
      added?.querySelector('button')?.click();
      return true;
    })()`,
  );
  await waitUntil(
    cdp,
    `document.querySelectorAll('[data-testid="ingest-medium-chip"]').length === 2`,
    5000,
    'chip removed again',
  );

  const cardsShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(
    path.join(artifactsDir, 'stage-ingest-cards.png'),
    Buffer.from(cardsShot.data, 'base64'),
  );

  await setReactInputValue(cdp, '[data-testid="ingest-title-input"]', 'Ciche ogrody I', true);
  await setReactInputValue(cdp, '[data-testid="ingest-height-input"]', '100');
  // Depth stays visible on a flat work: optional hint, never hidden, and it persists when typed.
  const depthFieldCheck = await evalJs(
    cdp,
    `(() => {
      const el = document.querySelector('[data-testid="ingest-depth-input"]');
      if (!el) return { visible: false };
      return {
        visible: true,
        optional: el.getAttribute('data-optional') === 'true',
        placeholder: el.getAttribute('placeholder') || '',
        requiredEmpty: el.getAttribute('data-required-empty') === 'true',
      };
    })()`,
  );
  await setReactInputValue(cdp, '[data-testid="ingest-depth-input"]', '5');

  await evalJs(cdp, `document.querySelectorAll('[data-testid="ingest-card-row"]')[1]?.click()`);
  await new Promise((r) => setTimeout(r, 150));
  const card1Initial = await evalJs(
    cdp,
    `({
      title: document.querySelector('[data-testid="ingest-title-input"]')?.value || '',
      height: document.querySelector('[data-testid="ingest-height-input"]')?.value || '',
    })`,
  );

  await setReactInputValue(cdp, '[data-testid="ingest-title-input"]', 'swiatlo', true);
  const suggestionCount = await waitUntil(
    cdp,
    `(() => {
      const items = document.querySelectorAll('[data-testid="title-suggestions-list"] [data-testid="title-suggestion-item"]');
      return items.length > 0 ? items.length : 0;
    })()`,
    5000,
    'title suggestions',
  );
  const titleSuggestionsAppear = suggestionCount > 0;

  await evalJs(cdp, `document.querySelectorAll('[data-testid="ingest-card-row"]')[0]?.click()`);
  await new Promise((r) => setTimeout(r, 150));
  const card0AfterReturn = await evalJs(
    cdp,
    `({
      title: document.querySelector('[data-testid="ingest-title-input"]')?.value || '',
      height: document.querySelector('[data-testid="ingest-height-input"]')?.value || '',
      variant: document.querySelector('[data-testid="ingest-variant-select"]')?.value || '',
      mediumCount: document.querySelectorAll('[data-testid="ingest-medium-chip"]').length,
    })`,
  );

  const switchingCardUpdatesFields =
    card1Initial.title === '' &&
    card1Initial.height === '' &&
    card0AfterReturn.title === 'Ciche ogrody I' &&
    card0AfterReturn.height === '100' &&
    card0AfterReturn.variant === 'view' &&
    card0AfterReturn.mediumCount === 2;

  // The view is last in describe order (artworks first): select it and check View Kind.
  await evalJs(cdp, `document.querySelectorAll('[data-testid="ingest-card-row"]')[3]?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="ingest-view-kind-input"]'))`,
    5000,
    'View Kind combobox',
  );
  await setReactInputValue(cdp, '[data-testid="ingest-view-kind-input"]', '', true);
  await waitUntil(
    cdp,
    `Array.from(document.querySelectorAll('[data-testid="ingest-view-kind-suggestions"] [data-testid="ingest-view-kind-item"]')).some((el) => (el.textContent || '').includes('Installation view'))`,
    5000,
    'View Kind suggestions including Installation view',
  );
  const viewKindCheck = await evalJs(
    cdp,
    `(() => {
      const items = Array.from(document.querySelectorAll('[data-testid="ingest-view-kind-suggestions"] [data-testid="ingest-view-kind-item"]'));
      const hit = items.find((el) => (el.textContent || '').includes('Installation view'));
      const hasInstall = Boolean(hit);
      if (hit) hit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      return { hasInstall };
    })()`,
  );

  await evalJs(cdp, `document.querySelector('[data-testid="ingest-works-visible-chips"]')?.click()`);
  await setReactInputValue(cdp, '[data-testid="ingest-works-visible-input"]', 'Nowy obraz', true);
  await dispatchKey(cdp, 'Enter', 'Enter', 13);
  await waitUntil(
    cdp,
    `Array.from(document.querySelectorAll('[data-testid="ingest-works-visible-chip"]')).some((el) => (el.textContent || '').includes('Nowy obraz'))`,
    5000,
    'Works Visible created chip Nowy obraz',
  );
  const worksVisibleCreated = await evalJs(
    cdp,
    `Array.from(document.querySelectorAll('[data-testid="ingest-works-visible-chip"]')).some((el) => (el.textContent || '').includes('Nowy obraz'))`,
  );

  // Leave Card 3 with empty required fields, build the review plan, then commit -> verify <vault>/.teka/vocabulary.json exists
  await evalJs(cdp, `document.querySelector('[data-testid="ingest-review-summary-btn"]')?.click()`);
  await waitUntil(
    cdp,
    `(() => {
      const btn = document.querySelector('[data-testid="import-commit"]');
      return Boolean(btn && !btn.disabled);
    })()`,
    30000,
    'Import review Commit button',
  );
  const reviewCheck = await evalJs(
    cdp,
    `(() => {
      const text = (document.querySelector('[data-testid="import-review"]')?.textContent || '');
      const kept = Array.from(document.querySelectorAll('[data-testid="import-kept-line"]'))
        .map((el) => (el.textContent || '').trim());
      return {
        hasReview: Boolean(document.querySelector('[data-testid="import-review"]')),
        counts: (document.querySelector('[data-testid="import-review-counts"]')?.textContent || '').trim(),
        willWrite: (document.querySelector('[data-testid="import-review-will-write"]')?.textContent || '').trim(),
        keptLines: kept,
        commitLabel: (document.querySelector('[data-testid="import-commit"]')?.textContent || '').trim(),
        hasOneTwoX: /1\\s*Artwork|2\\s*View|X\\s*Exclude/.test(text),
      };
    })()`,
  );
  await evalJs(cdp, `document.querySelector('[data-testid="import-commit"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="import-committed"]'))`,
    90000,
    'Post-commit keep/delete prompt',
  );
  await evalJs(cdp, `document.querySelector('[data-testid="import-keep-copies"]')?.click()`);
  await waitUntil(
    cdp,
    `document.querySelector('[data-testid="ingest-stage"]') === null`,
    30000,
    'Ingest commit completion returning to Browse',
  );

  // Exactly the synced state inside <vault>/.teka: `vault.json` and `profile.json` (P5-2),
  // with no `journal/` dir (D-148 moved metadata journals to local `ops.sqlite`) and no legacy
  // `vocabulary.json`.
  const tekaDir = path.join(fixtureArchive, '.teka');
  const vaultStatePath = path.join(tekaDir, 'vault.json');
  let vaultStateCheck = {
    exists: false,
    onlyStateFile: false,
    schemaVersion: 0,
    hasMedium: false,
    hasSupport: false,
    hasViewKind: false,
    hasPhotographer: false,
    hasDefaults: false,
    hasRecent: false,
  };
  const vocabDeadline = Date.now() + 8000;
  while (Date.now() < vocabDeadline) {
    if (fs.existsSync(vaultStatePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(vaultStatePath, 'utf8'));
        const med = (parsed?.vocabulary?.medium || []).map((e) => e.value);
        const vk = (parsed?.vocabulary?.view_kind || []).map((e) => e.value);
        const ph = (parsed?.vocabulary?.photographer || []).map((e) => e.value);
        vaultStateCheck = {
          exists: true,
          onlyStateFile:
            JSON.stringify(fs.readdirSync(tekaDir).slice().sort()) ===
            JSON.stringify(['profile.json', 'vault.json']),
          stateEntries: fs.readdirSync(tekaDir).slice().sort(),
          schemaVersion: parsed?.schemaVersion ?? 0,
          hasMedium: med.includes('charcoal'),
          hasSupport: med.includes('on canvas'),
          hasViewKind: vk.includes('Installation view'),
          hasPhotographer: ph.includes('Jan Kowalski'),
          hasDefaults:
            Boolean(parsed?.defaults) &&
            Array.isArray(parsed.defaults.defaultMedia) &&
            Array.isArray(parsed.defaults.defaultTypes) &&
            typeof parsed.defaults.creditTemplate === 'string' &&
            Array.isArray(parsed.defaults.requiredFields) &&
            Array.isArray(parsed.defaults.viewKinds),
          hasRecent: Boolean(parsed?.recent && typeof parsed.recent === 'object'),
        };
        if (vaultStateCheck.hasMedium && vaultStateCheck.hasViewKind && vaultStateCheck.hasPhotographer) {
          break;
        }
      } catch {
        // retry until valid JSON settles
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  const legacyVocabGone = !fs.existsSync(path.join(tekaDir, 'vocabulary.json'));

  // 4. Edit inside Browse: opening an artwork shows its first photo's fields, opening an event shows its fields
  await evalJs(cdp, `document.querySelector('[data-testid="view-tab-artworks"]')?.click()`);
  await waitUntil(
    cdp,
    `Array.from(document.querySelectorAll('[data-testid="artwork-card"]'))
      .some((c) => (c.textContent || '').includes('Ciche ogrody'))`,
    15000,
    'Committed artwork card in Browse',
  );
  await evalJs(
    cdp,
    `Array.from(document.querySelectorAll('[data-testid="artwork-card"]'))
      .find((c) => (c.textContent || '').includes('Ciche ogrody'))?.click()`,
  );
  await waitUntil(
    cdp,
    `(() => {
      const view = document.querySelector('[data-testid="artwork-detail-view"]');
      const form = document.querySelector('[data-testid="details-panel"] form');
      const title = document.querySelector('[data-testid="details-title-input"]')?.value || '';
      return Boolean(view && form && title.includes('Ciche ogrody'));
    })()`,
    15000,
    'Artwork opens ready to edit',
  );
  const artworkPanelReady = true;

  // The committed work keeps its two medium chips and the depth typed during ingest.
  await new Promise((r) => setTimeout(r, 250));
  const artworkMediumDepth = await evalJs(
    cdp,
    `(() => {
      const chips = Array.from(document.querySelectorAll('[data-testid="details-medium-chip"]')).map((el) =>
        (el.textContent || '').trim().replace(/×$/, ''),
      );
      const depthEl = document.querySelector('[data-testid="details-depth-input"]');
      return {
        chips,
        hasCanvas: chips.includes('on canvas'),
        hasCharcoal: chips.includes('charcoal'),
        depthValue: depthEl?.value || '',
        depthOptional: depthEl?.getAttribute('data-optional') === 'true',
        depthVisible: Boolean(depthEl),
      };
    })()`,
  );
  await new Promise((r) => setTimeout(r, 250));

  const artworkEditShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(
    path.join(artifactsDir, 'stage-artwork-edit.png'),
    Buffer.from(artworkEditShot.data, 'base64'),
  );

  await evalJs(cdp, `document.querySelector('[data-testid="view-tab-events"]')?.click()`);
  await waitUntil(
    cdp,
    `document.querySelectorAll('[data-testid="event-row"]').length >= 1 ||
      Boolean(document.querySelector('[data-testid="event-detail-view"]'))`,
    10000,
    'Events view for event editing',
  );
  await evalJs(cdp, `document.querySelector('[data-testid="event-row"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(
      document.querySelector('[data-testid="event-detail-view"]') &&
      document.querySelector('[data-testid="event-panel"] [data-testid="event-panel-save-btn"]')
    )`,
    10000,
    'Event opens with its fields in the panel',
  );
  const eventPanelReady = true;
  await new Promise((r) => setTimeout(r, 250));
  const eventEditShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(
    path.join(artifactsDir, 'stage-event-edit.png'),
    Buffer.from(eventEditShot.data, 'base64'),
  );
  await evalJs(cdp, `document.querySelector('[data-testid="nav-back-btn"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="events-browse-view"]'))`,
    5000,
    'Back to the events list after editing',
  );

  // 5. Navigation history walk (Back/Forward, Alt+Left/Right, Loupe, Search coalescing, Modal/Input guards, Stage switch, Vault switch)
  const journalCountBeforeNav = queryOpsJournalEntries(fixtureArchive).length;

  await evalJs(cdp, `document.querySelector('[data-testid="view-tab-artworks"]')?.click()`);
  // The artworks tab may return to the artwork opened above; step back to the grid if so.
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 200));
    const atGrid = await evalJs(cdp, `Boolean(document.querySelector('[data-testid="artworks-browse-view"]'))`);
    if (atGrid) break;
    await evalJs(cdp, `document.querySelector('[data-testid="nav-back-btn"]')?.click()`);
  }
  await waitUntil(
    cdp,
    `document.querySelectorAll('[data-testid="artwork-card"]').length >= 2`,
    10000,
    'Browse artworks after editing',
  );

  await evalJs(cdp, `document.querySelector('[data-testid="artwork-card"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="artwork-detail-view"]') && document.querySelector('[data-testid="stack-card"]'))`,
    10000,
    'Artwork detail view with stack card',
  );

  // The detail's cards select through their own checkbox; the card body opens the loupe.
  await evalJs(
    cdp,
    `(document.querySelector('[data-testid="stack-checkbox"]') || document.querySelector('[data-testid="stack-card"]'))?.click()`,
  );
  await waitUntil(
    cdp,
    `Boolean(
      document.querySelector('[data-testid="stack-checkbox"][data-checked="true"]') ||
      document.querySelector('[data-testid="stack-card"][data-selected="true"]')
    )`,
    5000,
    'First stack card selected',
  );

  await evalJs(
    cdp,
    `document.querySelector('[data-testid="stack-card"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`,
  );
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="loupe-overlay"]'))`,
    5000,
    'Loupe overlay opened',
  );

  await dispatchKey(cdp, 'ArrowLeft', 'ArrowLeft', 37, 1);
  await waitUntil(
    cdp,
    `document.querySelector('[data-testid="loupe-overlay"]') === null`,
    5000,
    'Loupe closed via Alt+ArrowLeft',
  );
  const loupeAltBackCheck = await evalJs(
    cdp,
    `(() => ({
      loupeAltBackPreservedSelection: Boolean(document.querySelector('[data-testid="stack-checkbox"][data-checked="true"]')),
      loupeAltBackForwardEnabled: !document.querySelector('[data-testid="nav-forward-btn"]')?.disabled,
    }))()`,
  );

  await dispatchKey(cdp, 'ArrowRight', 'ArrowRight', 39, 1);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="loupe-overlay"]'))`,
    5000,
    'Loupe reopened via Alt+ArrowRight',
  );
  const loupeAltForwardReopened = await evalJs(
    cdp,
    `Boolean(document.querySelector('[data-testid="loupe-overlay"]'))`,
  );

  await dispatchKey(cdp, 'Escape', 'Escape', 27);
  await waitUntil(
    cdp,
    `document.querySelector('[data-testid="loupe-overlay"]') === null`,
    5000,
    'Loupe closed via Escape',
  );
  await evalJs(cdp, `document.querySelector('[data-testid="nav-back-btn"]')?.click()`);
  await new Promise((r) => setTimeout(r, 250));
  const loupeEscapeReplacedNotPushed = await evalJs(
    cdp,
    `document.querySelector('[data-testid="loupe-overlay"]') === null`,
  );

  for (let i = 0; i < 6; i += 1) {
    const atGrid = await evalJs(cdp, `Boolean(document.querySelector('[data-testid="artworks-browse-view"]'))`);
    if (atGrid) break;
    const canBack = await evalJs(cdp, `!document.querySelector('[data-testid="nav-back-btn"]')?.disabled`);
    if (!canBack) break;
    await evalJs(cdp, `document.querySelector('[data-testid="nav-back-btn"]')?.click()`);
    await new Promise((r) => setTimeout(r, 200));
  }
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="artworks-browse-view"]'))`,
    5000,
    'Back to artworks browse grid',
  );
  const backToArtworksGrid = await evalJs(
    cdp,
    `Boolean(document.querySelector('[data-testid="artworks-browse-view"]'))`,
  );

  await setReactInputValue(cdp, '[data-testid="topbar-search-input"]', 'Ś', true);
  await setReactInputValue(cdp, '[data-testid="topbar-search-input"]', 'Św', false);
  await setReactInputValue(cdp, '[data-testid="topbar-search-input"]', 'Świ', false);
  await dispatchKey(cdp, 'ArrowLeft', 'ArrowLeft', 37, 1);
  await new Promise((r) => setTimeout(r, 150));
  const altIgnoredInEditableSearch = await evalJs(
    cdp,
    `Boolean(
      document.querySelector('[data-testid="topbar-search-input"]')?.value === 'Świ' &&
      document.querySelector('[data-testid="artworks-browse-view"]')
    )`,
  );

  await evalJs(cdp, `document.querySelector('[data-testid="topbar-search-input"]')?.blur()`);
  await new Promise((r) => setTimeout(r, 100));
  await evalJs(cdp, `document.querySelector('[data-testid="view-tab-events"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="events-browse-view"]'))`,
    10000,
    'Events view after search',
  );

  await evalJs(cdp, `document.querySelector('[data-testid="nav-back-btn"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="artworks-browse-view"]'))`,
    5000,
    'Back to Artworks view from Events',
  );
  const searchBackCheck = await evalJs(
    cdp,
    `(() => ({
      searchCoalescedRestored: document.querySelector('[data-testid="topbar-search-input"]')?.value === 'Świ',
      forwardEnabledAfterSearchBack: !document.querySelector('[data-testid="nav-forward-btn"]')?.disabled,
    }))()`,
  );

  await evalJs(cdp, `document.querySelector('[data-testid="view-tab-venues"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="venues-browse-view"]'))`,
    5000,
    'Venues browse view',
  );
  const forwardClearedOnNewView = await evalJs(
    cdp,
    `Boolean(document.querySelector('[data-testid="nav-forward-btn"]')?.disabled === true)`,
  );

  await evalJs(cdp, `document.querySelector('[data-testid="topbar-settings-btn"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="settings-profile-section"]'))`,
    5000,
    'Settings drawer opened',
  );
  const navBackEnabledBeforeSettingsAlt = await evalJs(
    cdp,
    `!document.querySelector('[data-testid="nav-back-btn"]')?.disabled`,
  );
  await dispatchKey(cdp, 'ArrowLeft', 'ArrowLeft', 37, 1);
  await new Promise((r) => setTimeout(r, 150));
  await dispatchKey(cdp, 'Escape', 'Escape', 27);
  await waitUntil(
    cdp,
    `document.querySelector('[data-testid="settings-profile-section"]') === null`,
    5000,
    'Settings drawer closed via Escape',
  );
  const altIgnoredWhenModalOpen = await evalJs(
    cdp,
    `Boolean(${JSON.stringify(navBackEnabledBeforeSettingsAlt)} && document.querySelector('[data-testid="venues-browse-view"]'))`,
  );

  await evalJs(cdp, `document.querySelector('[data-testid="topbar-mode-ingest"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="ingest-stage"]'))`,
    5000,
    'Ingest stage opened',
  );
  await evalJs(cdp, `document.querySelector('[data-testid="nav-back-btn"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="venues-browse-view"]'))`,
    5000,
    'Back from Import stage to Venues',
  );
  const importStageBackWorks = await evalJs(
    cdp,
    `Boolean(document.querySelector('[data-testid="venues-browse-view"]'))`,
  );
  await evalJs(cdp, `document.querySelector('[data-testid="nav-forward-btn"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="ingest-stage"]'))`,
    5000,
    'Forward back to Import stage',
  );
  const importStageForwardWorks = await evalJs(
    cdp,
    `Boolean(document.querySelector('[data-testid="ingest-stage"]'))`,
  );
  await evalJs(cdp, `document.querySelector('[data-testid="ingest-back-to-browse-btn"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="venues-browse-view"]'))`,
    5000,
    'Browse stage restored from Import',
  );

  const journalCountAfterNav = queryOpsJournalEntries(fixtureArchive).length;
  const zeroMetadataTxDuringNav =
    journalCountAfterNav === journalCountBeforeNav &&
    !fs.existsSync(path.join(fixtureArchive, '.teka', 'journal'));

  const canBackBeforeVaultSwitch = await evalJs(
    cdp,
    `!document.querySelector('[data-testid="nav-back-btn"]')?.disabled`,
  );

  await evalJs(cdp, `document.querySelector('[data-testid="vault-switcher-trigger"]')?.click()`);
  await waitUntil(
    cdp,
    `Boolean(document.querySelector('[data-testid="vault-switcher-popover"]'))`,
    5000,
    'Vault switcher popover',
  );
  await clickVaultSwitcherItem(cdp, 'Second Studio');
  await waitUntil(
    cdp,
    `(() => {
      const label = (document.querySelector('[data-testid="vault-switcher-label"]')?.textContent || '').trim();
      const cards = Array.from(document.querySelectorAll('[data-testid="artwork-card"]'));
      const hasSecondWork = cards.some((c) => (c.textContent || '').includes('Nocny pejzaż'));
      return label === 'Second Studio' && hasSecondWork;
    })()`,
    15000,
    'Second Studio vault switch',
  );
  const vaultSwitchNavCheck = await evalJs(
    cdp,
    `(() => {
      const notice = document.querySelector('[data-testid="vault-switch-history-notice"]');
      const noticeSpan = notice?.querySelector('span');
      const noticeText = (noticeSpan ? noticeSpan.textContent : notice?.textContent || '').trim();
      return {
        backDisabled: Boolean(document.querySelector('[data-testid="nav-back-btn"]')?.disabled),
        forwardDisabled: Boolean(document.querySelector('[data-testid="nav-forward-btn"]')?.disabled),
        noticeVisible: noticeText === 'History cleared for this vault switch.',
      };
    })()`,
  );

  const navWalkCheck = {
    ...loupeAltBackCheck,
    loupeAltForwardReopened,
    loupeEscapeReplacedNotPushed,
    backToArtworksGrid,
    altIgnoredInEditableSearch,
    ...searchBackCheck,
    forwardClearedOnNewView,
    altIgnoredWhenModalOpen,
    importStageBackWorks,
    importStageForwardWorks,
    zeroMetadataTxDuringNav,
    canBackBeforeVaultSwitch,
    vaultSwitchNavCheck,
  };

  // 6. P4-H6b: Metadata undo/redo, A6 labels, shortcuts, dirty-draft guard, batch undo, relaunch, conflict retirement, vault-switch clear
  const et6 = new ExifTool({ taskTimeoutMillis: 15000 });
  const readExifTags = (filePath) =>
    et6.read(filePath, ['-G1', '-struct', '-charset', 'utf8', '-charset', 'filename=utf8', '-charset', 'iptc=UTF8']);
  const firstAoTitle = (tags) => {
    const ao = tags['XMP-iptcExt:ArtworkOrObject'];
    const list = Array.isArray(ao) ? ao : ao ? [ao] : [];
    return list[0]?.AOTitle ?? null;
  };
  const secondAoTitle = (tags) => {
    const ao = tags['XMP-iptcExt:ArtworkOrObject'];
    const list = Array.isArray(ao) ? ao : ao ? [ao] : [];
    return list[1]?.AOTitle ?? null;
  };

  // Undo/Redo live in the right panel, which the Artworks grid does not show.
  const openArtworkCard = async (title, label) => {
    const findCard = `Array.from(document.querySelectorAll('[data-testid="artwork-card"]')).find((c) => (c.textContent || '').includes(${JSON.stringify(title)}))`;
    await waitUntil(activeCdp, `Boolean(${findCard})`, 10000, `${label} artwork card`);
    await evalJs(activeCdp, `${findCard}?.click()`);
    await waitUntil(
      activeCdp,
      `Boolean(document.querySelector('[data-testid="artwork-detail-view"]') && document.querySelector('[data-testid="stack-card"]'))`,
      10000,
      `${label} artwork detail view & stack card`,
    );
  };

  let historyWalkCheck;
  let browseClarityCheck;
  let stackOrderDragCheck;
  try {
    // 6a: Clean state after vault switch
    await openArtworkCard('Nocny pejzaż', '6a');
    await waitUntil(
      activeCdp,
      `Boolean(document.querySelector('[data-testid="metadata-undo-btn"]') && document.querySelector('[data-testid="metadata-redo-btn"]'))`,
      10000,
      '6a metadata history buttons',
    );
    const s6aCleanOnSwitch = await evalJs(
      activeCdp,
      `(() => {
        const undoBtn = document.querySelector('[data-testid="metadata-undo-btn"]');
        const redoBtn = document.querySelector('[data-testid="metadata-redo-btn"]');
        const undoText = (undoBtn?.textContent || '').trim();
        const redoText = (redoBtn?.textContent || '').trim();
        const undoTitle = undoBtn?.getAttribute('title') || '';
        const redoTitle = redoBtn?.getAttribute('title') || '';
        return {
          undoDisabled: Boolean(undoBtn?.disabled),
          redoDisabled: Boolean(redoBtn?.disabled),
          undoPlainLabel: undoText === 'Undo' && !undoText.includes('Metadata'),
          redoPlainLabel: redoText === 'Redo' && !redoText.includes('Metadata'),
          undoTitleHasMetadata: undoTitle.includes('Metadata'),
          redoTitleHasMetadata: redoTitle.includes('Metadata'),
        };
      })()`,
    );

    // 6b: Single save + propagation = 1 step, A6 label, Ctrl+Z / Ctrl+Shift+Z, real ExifTool readback
    await evalJs(activeCdp, `document.querySelector('[data-testid="stack-card"]')?.click()`);
    await waitUntil(
      activeCdp,
      `document.querySelector('[data-testid="details-title-input"]')?.value === 'Nocny pejzaż'`,
      10000,
      '6b details title input loaded',
    );

    const expectedTitleNew = 'Nocny pejzaż — Żółć';
    const expectedUndoLabel6b = `Undo: Save '${expectedTitleNew}' + artwork '${expectedTitleNew}'`;
    const expectedRedoLabel6b = `Redo: Save '${expectedTitleNew}' + artwork '${expectedTitleNew}'`;

    await setReactInputValue(activeCdp, '[data-testid="details-title-input"]', expectedTitleNew, true);
    await waitUntil(
      activeCdp,
      `document.querySelector('[data-testid="details-title-input"]')?.value === ${JSON.stringify(expectedTitleNew)}`,
      5000,
      '6b details title input updated',
    );
    await evalJs(activeCdp, `document.querySelector('[data-testid="details-save-btn"]')?.click()`);
    await waitUntil(
      activeCdp,
      `Boolean(document.querySelector('[data-testid="propagation-preview-prompt"]'))`,
      10000,
      '6b propagation preview prompt',
    );
    await evalJs(activeCdp, `document.querySelector('[data-testid="propagation-confirm-all-btn"]')?.click()`);
    await waitUntil(
      activeCdp,
      `Boolean(document.querySelector('[data-testid="save-rename-confirm-sheet"]'))`,
      10000,
      '6b rename confirmation sheet',
    );
    await evalJs(activeCdp, `document.querySelector('[data-testid="save-rename-confirm"]')?.click()`);
    try {
      await waitUntil(
        activeCdp,
        `(() => {
          const btn = document.querySelector('[data-testid="metadata-undo-btn"]');
          return Boolean(btn && !btn.disabled && (btn.textContent || '').trim() === ${JSON.stringify(expectedUndoLabel6b)});
        })()`,
        30000,
        '6b undo button updated after save + propagation',
      );
    } catch (err) {
      const diag = await evalJs(
        activeCdp,
        `(() => ({
          undoText: (document.querySelector('[data-testid="metadata-undo-btn"]')?.textContent || '').trim(),
          undoDisabled: Boolean(document.querySelector('[data-testid="metadata-undo-btn"]')?.disabled),
          refusal: (document.querySelector('[data-testid="metadata-history-refusal"]')?.textContent || '').trim(),
          statusNote: (document.querySelector('[data-testid="details-status-note"]')?.textContent || '').trim(),
          promptVisible: Boolean(document.querySelector('[data-testid="propagation-preview-prompt"]')),
          renameSheetVisible: Boolean(document.querySelector('[data-testid="save-rename-confirm-sheet"]')),
        }))()`,
      );
      throw new Error(
        `${err instanceof Error ? err.message : String(err)} :: diag=${JSON.stringify(diag)}`,
        { cause: err },
      );
    }

    const tifSaved = await readExifTags(secondVaultTifPath());
    const jpgSaved = await readExifTags(secondVaultJpgPath());
    const viewSaved = await readExifTags(secondVaultInfo.viewPath);

    await evalJs(activeCdp, `document.activeElement?.blur?.(); true;`);
    await dispatchKey(activeCdp, 'z', 'KeyZ', 90, 2);
    await waitUntil(
      activeCdp,
      `(() => {
        const redoBtn = document.querySelector('[data-testid="metadata-redo-btn"]');
        const titleInput = document.querySelector('[data-testid="details-title-input"]');
        return Boolean(redoBtn && !redoBtn.disabled && titleInput?.value === 'Nocny pejzaż');
      })()`,
      30000,
      '6b Ctrl+Z undo completed',
    );
    const redoLabelAfterUndo6b = await evalJs(
      activeCdp,
      `(document.querySelector('[data-testid="metadata-redo-btn"]')?.textContent || '').trim()`,
    );
    const tifUndone = await readExifTags(secondVaultTifPath());
    const jpgUndone = await readExifTags(secondVaultJpgPath());
    const viewUndone = await readExifTags(secondVaultInfo.viewPath);

    // The redo chord is a global shortcut and must not be swallowed by the focused title input,
    // which regains focus after the undo re-render.
    await evalJs(activeCdp, `document.activeElement?.blur?.(); true;`);
    await dispatchKey(activeCdp, 'z', 'KeyZ', 90, 10);
    // Redo renames the artwork folder again and the details panel drops its selection on the way,
    // so wait until redo actually finishes (not merely while historyBusy disables the button),
    // then re-select the renamed stack card and verify the redone title.
    await waitUntil(
      activeCdp,
      `(() => {
        const undoBtn = document.querySelector('[data-testid="metadata-undo-btn"]');
        const redoBtn = document.querySelector('[data-testid="metadata-redo-btn"]');
        return Boolean(
          undoBtn &&
            !undoBtn.disabled &&
            (undoBtn.textContent || '').trim() === ${JSON.stringify(expectedUndoLabel6b)} &&
            redoBtn &&
            redoBtn.disabled &&
            (redoBtn.textContent || '').trim() === 'Redo',
        );
      })()`,
      30000,
      '6b Ctrl+Shift+Z redo finished',
    );
    const reselect6b = await evalJs(
      activeCdp,
      `(() => {
        if (document.querySelector('[data-testid="details-title-input"]')) return 'kept';
        const stack = document.querySelector('[data-testid="artwork-detail-shots"] [data-testid="stack-card"]')
          || document.querySelector('[data-testid="stack-card"]');
        if (stack) { stack.click(); return 'stack'; }
        const card = Array.from(document.querySelectorAll('[data-testid="artwork-card"]'))
          .find((c) => (c.textContent || '').includes('Żółć'));
        if (card) { card.click(); return 'grid'; }
        return 'none';
      })()`,
    );
    try {
      await waitUntil(
        activeCdp,
        `document.querySelector('[data-testid="details-title-input"]')?.value === ${JSON.stringify(expectedTitleNew)}`,
        15000,
        '6b Ctrl+Shift+Z redo completed',
      );
    } catch (err) {
      const diag = await evalJs(
        activeCdp,
        `(() => ({
          cards: Array.from(document.querySelectorAll('[data-testid="artwork-card"]')).map((c) => (c.textContent || '').trim().slice(0, 40)),
          detailsTitle: document.querySelector('[data-testid="details-title-input"]')?.value || null,
          detailOpen: Boolean(document.querySelector('[data-testid="artwork-detail-view"]')),
          stackCards: document.querySelectorAll('[data-testid="stack-card"]').length,
          reselect: ${JSON.stringify(reselect6b)},
          undo: (document.querySelector('[data-testid="metadata-undo-btn"]')?.textContent || '').trim(),
          redo: (document.querySelector('[data-testid="metadata-redo-btn"]')?.textContent || '').trim(),
        }))()`,
      );
      throw new Error(`${err instanceof Error ? err.message : String(err)} :: diag=${JSON.stringify(diag)}`, { cause: err });
    }
    const tifRedone = await readExifTags(secondVaultTifPath());
    const jpgRedone = await readExifTags(secondVaultJpgPath());
    const viewRedone = await readExifTags(secondVaultInfo.viewPath);

    const s6bSingleSaveAndPropagate = {
      undoLabelExact: true,
      tifSavedTitle: tifSaved['XMP-dc:Title'] === expectedTitleNew && firstAoTitle(tifSaved) === expectedTitleNew,
      jpgSavedTitle: jpgSaved['XMP-dc:Title'] === expectedTitleNew && firstAoTitle(jpgSaved) === expectedTitleNew,
      viewSavedTitleAndPreservedOther:
        firstAoTitle(viewSaved) === expectedTitleNew && secondAoTitle(viewSaved) === 'Cisza',
      tifKeptRating5: tifSaved['XMP-xmp:Rating'] === 5,
      undoRevertedInputAndLabel: redoLabelAfterUndo6b === expectedRedoLabel6b,
      undoRevertedExifOnAll3:
        tifUndone['XMP-dc:Title'] === 'Nocny pejzaż' &&
        firstAoTitle(tifUndone) === 'Nocny pejzaż' &&
        jpgUndone['XMP-dc:Title'] === 'Nocny pejzaż' &&
        firstAoTitle(jpgUndone) === 'Nocny pejzaż' &&
        firstAoTitle(viewUndone) === 'Nocny pejzaż' &&
        secondAoTitle(viewUndone) === 'Cisza',
      redoRestoredInputAndDisabledRedo: true,
      redoRestoredExifOnAll3:
        tifRedone['XMP-dc:Title'] === expectedTitleNew &&
        firstAoTitle(tifRedone) === expectedTitleNew &&
        jpgRedone['XMP-dc:Title'] === expectedTitleNew &&
        firstAoTitle(jpgRedone) === expectedTitleNew &&
        firstAoTitle(viewRedone) === expectedTitleNew &&
        secondAoTitle(viewRedone) === 'Cisza',
    };

    // 6c: Editable target + dirty-draft guard + discard
    const draftTitle = 'Nocny pejzaż — Brudnopis';
    await setReactInputValue(activeCdp, '[data-testid="details-title-input"]', draftTitle, true);
    await dispatchKey(activeCdp, 'z', 'KeyZ', 90, 2);
    await new Promise((r) => setTimeout(r, 150));
    const ctrlZFocusedState = await evalJs(
      activeCdp,
      `({
        redoDisabled: Boolean(document.querySelector('[data-testid="metadata-redo-btn"]')?.disabled),
        noticeAbsent: document.querySelector('[data-testid="metadata-dirty-draft-notice"]') === null,
      })`,
    );

    await evalJs(activeCdp, `document.querySelector('[data-testid="details-title-input"]')?.blur(); true;`);
    await dispatchKey(activeCdp, 'z', 'KeyZ', 90, 2);
    await waitUntil(
      activeCdp,
      `(document.querySelector('[data-testid="metadata-dirty-draft-notice"]')?.textContent || '').includes('Save or discard your changes before undoing.')`,
      8000,
      '6c dirty draft undo refusal notice',
    );
    const ctrlZBlurredState = await evalJs(
      activeCdp,
      `({
        inputStillDraft: document.querySelector('[data-testid="details-title-input"]')?.value === ${JSON.stringify(draftTitle)},
        redoStillDisabled: Boolean(document.querySelector('[data-testid="metadata-redo-btn"]')?.disabled),
      })`,
    );

    await evalJs(activeCdp, `document.querySelector('[data-testid="nav-back-btn"]')?.click()`);
    await waitUntil(
      activeCdp,
      `(document.querySelector('[data-testid="metadata-dirty-draft-notice"]')?.textContent || '').includes('Save or discard your changes before going back.')`,
      8000,
      '6c dirty draft back refusal notice',
    );
    const backRefusedState = await evalJs(
      activeCdp,
      `({
        stillInArtworkDetail: Boolean(document.querySelector('[data-testid="artwork-detail-view"]')),
        inputStillDraft: document.querySelector('[data-testid="details-title-input"]')?.value === ${JSON.stringify(draftTitle)},
      })`,
    );

    await evalJs(activeCdp, `document.querySelector('[data-testid="details-discard-draft-btn"]')?.click()`);
    await waitUntil(
      activeCdp,
      `document.querySelector('[data-testid="details-title-input"]')?.value === ${JSON.stringify(expectedTitleNew)} && document.querySelector('[data-testid="metadata-dirty-draft-notice"]') === null`,
      8000,
      '6c discard draft restored saved title',
    );

    const s6cEditableAndDirtyGuard = {
      ctrlZIgnoredWhileInputFocused: ctrlZFocusedState.redoDisabled && ctrlZFocusedState.noticeAbsent,
      ctrlZRefusedWhenBlurred: ctrlZBlurredState.inputStillDraft && ctrlZBlurredState.redoStillDisabled,
      backRefusedWithDirtyDraft: backRefusedState.stillInArtworkDetail && backRefusedState.inputStillDraft,
      discardRestoredSavedTitle: true,
    };

    // 6d: Multi-select batch save = 1 undo step
    await evalJs(activeCdp, `document.querySelector('[data-testid="topbar-details-missing-btn"]')?.click()`);
    await waitUntil(
      activeCdp,
      `document.querySelectorAll('[data-testid="stack-card"]').length >= 2`,
      10000,
      '6d details-missing stack cards',
    );
    await evalJs(
      activeCdp,
      `document.querySelector('[data-testid="stack-checkbox"][data-checked="false"]')?.click()`,
    );
    await waitUntil(
      activeCdp,
      `document.querySelectorAll('[data-testid="stack-checkbox"][data-checked="true"]').length === 1`,
      5000,
      '6d first stack checkbox checked',
    );
    await evalJs(
      activeCdp,
      `document.querySelector('[data-testid="stack-checkbox"][data-checked="false"]')?.click()`,
    );
    await waitUntil(
      activeCdp,
      `(() => {
        const note = document.querySelector('[data-testid="batch-event-note"]');
        const form = document.querySelector('[data-testid="details-panel"] form');
        const labels = form ? Array.from(form.querySelectorAll('label')) : [];
        const hasPhotographer = labels.some(
          (l) => (l.textContent || '').includes('Photographer') && l.querySelector('input'),
        );
        return Boolean(note && hasPhotographer);
      })()`,
      8000,
      '6d batch form with event note and Photographer input',
    );
    const batchVenueAbsent = await evalJs(
      activeCdp,
      `document.querySelector('[data-testid="batch-venue-input"]') === null`,
    );
    if (!batchVenueAbsent) {
      throw new Error('Expected batch-venue-input to be absent after event facts moved to the event');
    }
    await evalJs(
      activeCdp,
      `(() => {
        const form = document.querySelector('[data-testid="details-panel"] form');
        const label = form
          ? Array.from(form.querySelectorAll('label')).find((l) =>
              (l.textContent || '').includes('Photographer'),
            )
          : null;
        const input = label?.querySelector('input');
        if (!input) throw new Error('Missing batch Photographer input');
        input.focus();
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'Jan Batch');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`,
    );
    await evalJs(activeCdp, `document.querySelector('[data-testid="batch-apply-btn"]')?.click()`);
    await waitUntil(
      activeCdp,
      `(document.querySelector('[data-testid="metadata-undo-btn"]')?.textContent || '').trim() === 'Undo: Save 2 shots'`,
      30000,
      '6d batch undo button label',
    );
    await evalJs(activeCdp, `document.querySelector('[data-testid="metadata-undo-btn"]')?.click()`);
    await waitUntil(
      activeCdp,
      `(() => {
        const undoText = (document.querySelector('[data-testid="metadata-undo-btn"]')?.textContent || '').trim();
        const redoText = (document.querySelector('[data-testid="metadata-redo-btn"]')?.textContent || '').trim();
        return redoText === 'Redo: Save 2 shots' && undoText === ${JSON.stringify(expectedUndoLabel6b)};
      })()`,
      30000,
      '6d batch undo reverted to previous single save',
    );

    const s6dMultiSelectBatchUndo = {
      batchUndoLabel: true,
      batchUndoRevertedToSingleSave: true,
    };

    // 6e: Abrupt SIGKILL relaunch survival
    try {
      activeCdp.close();
    } catch {
      // ignore close errors
    }
    activeCdp = null;
    try {
      process.kill(-activeChild.pid, 'SIGKILL');
    } catch {
      try {
        activeChild.kill('SIGKILL');
      } catch {
        // already dead
      }
    }
    activeChild = null;
    await new Promise((r) => setTimeout(r, 600));

    const relaunched = await launchElectronCdp({ port: 9237, initialArchive: undefined });
    activeChild = relaunched.childProc;
    activeCdp = relaunched.cdpClient;

    await waitUntil(
      activeCdp,
      `(() => {
        const label = (document.querySelector('[data-testid="vault-switcher-label"]')?.textContent || '').trim();
        const cards = Array.from(document.querySelectorAll('[data-testid="artwork-card"]'));
        return label === 'Second Studio' && cards.some((c) => (c.textContent || '').includes('Nocny pejzaż'));
      })()`,
      20000,
      '6e relaunched Second Studio archive',
    );
    const navClearedAfterRelaunch = await evalJs(
      activeCdp,
      `Boolean(document.querySelector('[data-testid="nav-back-btn"]')?.disabled) && Boolean(document.querySelector('[data-testid="nav-forward-btn"]')?.disabled)`,
    );
    await openArtworkCard('Nocny pejzaż', '6e');
    await waitUntil(
      activeCdp,
      `Boolean(document.querySelector('[data-testid="metadata-undo-btn"]') && document.querySelector('[data-testid="metadata-redo-btn"]'))`,
      10000,
      '6e relaunched metadata history controls',
    );
    const s6eRelaunchSurvival = await evalJs(
      activeCdp,
      `(() => {
        const undoBtn = document.querySelector('[data-testid="metadata-undo-btn"]');
        const redoBtn = document.querySelector('[data-testid="metadata-redo-btn"]');
        const undoText = (undoBtn?.textContent || '').trim();
        const redoText = (redoBtn?.textContent || '').trim();
        return {
          navClearedAfterRelaunch: ${JSON.stringify(navClearedAfterRelaunch)},
          undoSurvivedRelaunch: Boolean(undoBtn && !undoBtn.disabled && undoText === ${JSON.stringify(expectedUndoLabel6b)}),
          redoSurvivedRelaunch: Boolean(redoBtn && !redoBtn.disabled && redoText === 'Redo: Save 2 shots'),
        };
      })()`,
    );

    // 6f: External edit -> HISTORY_CONFLICT -> A2 explicit retirement + pixel immutability
    const expectedConflictTifName6f = path.basename(secondVaultTifPath());
    await et6.write(
      secondVaultTifPath(),
      { 'XMP-dc:Title': 'Zewnętrzna edycja' },
      ['-overwrite_original', '-codedcharacterset=utf8'],
    );
    const tifBytesBeforeConflict = fs.readFileSync(secondVaultTifPath());

    await evalJs(activeCdp, `document.querySelector('[data-testid="metadata-undo-btn"]')?.click()`);
    await waitUntil(
      activeCdp,
      `Boolean(document.querySelector('[data-testid="metadata-history-refusal"]'))`,
      30000,
      '6f metadata history refusal',
    );
    const conflictUiState = await evalJs(
      activeCdp,
      `(() => {
        const refusal = document.querySelector('[data-testid="metadata-history-refusal"]');
        const refusalText = (refusal?.textContent || '').trim();
        const undoBtn = document.querySelector('[data-testid="metadata-undo-btn"]');
        const undoText = (undoBtn?.textContent || '').trim();
        const retireBtn = document.querySelector('[data-testid="metadata-retire-conflict-btn"]');
        return {
          hasPlainConflictMessage:
            /cannot undo/i.test(refusalText) &&
            /changed/i.test(refusalText) &&
            !refusalText.includes('HISTORY_CONFLICT'),
          hasTifFilename: refusalText.includes(${JSON.stringify(expectedConflictTifName6f)}),
          undoStillEnabledSameLabel: Boolean(undoBtn && !undoBtn.disabled && undoText === ${JSON.stringify(expectedUndoLabel6b)}),
          retireButtonPresent: Boolean(retireBtn) && (retireBtn.textContent || '').trim() === 'Skip this change',
        };
      })()`,
    );
    const tifBytesUntouchedOnConflict = fs.readFileSync(secondVaultTifPath()).equals(tifBytesBeforeConflict);

    await evalJs(activeCdp, `document.querySelector('[data-testid="metadata-retire-conflict-btn"]')?.click()`);
    await waitUntil(
      activeCdp,
      `document.querySelector('[data-testid="metadata-history-refusal"]') === null && Boolean(document.querySelector('[data-testid="metadata-undo-btn"]')?.disabled)`,
      30000,
      '6f conflict retired and undo disabled',
    );
    const tifBytesUntouchedAfterRetire = fs.readFileSync(secondVaultTifPath()).equals(tifBytesBeforeConflict);
    const retirementRows = queryOpsJournalEntries(fixtureArchive2).filter(
      (row) => row.record_type === 'retirement',
    );
    const journalRecordedRetirement =
      !fs.existsSync(path.join(fixtureArchive2, '.teka', 'journal')) &&
      retirementRows.some((row) => {
        try {
          const payload = JSON.parse(row.payload_json);
          return payload.recordType === 'retirement' && payload.reason === 'HISTORY_CONFLICT';
        } catch {
          return false;
        }
      });
    const tifPixelsAfter = await sha256DecodedPixels(secondVaultTifPath());
    const jpgPixelsAfter = await sha256DecodedPixels(secondVaultJpgPath());

    const s6fConflictAndRetirement = {
      conflictRefusalShown: conflictUiState.hasPlainConflictMessage && conflictUiState.hasTifFilename,
      undoStillEnabledWithSameLabel: conflictUiState.undoStillEnabledSameLabel,
      retireButtonPresent: conflictUiState.retireButtonPresent,
      tifBytesUntouchedOnConflict,
      retireClearedRefusalAndDisabledUndo: true,
      tifBytesUntouchedAfterRetire,
      journalRecordedRetirement,
      pixelsImmutable:
        tifPixelsAfter === secondVaultInfo.tifPixelsBefore &&
        jpgPixelsAfter === secondVaultInfo.jpgPixelsBefore,
    };

    // 6g: Vault switch clears metadata undo/redo too
    const redoWasEnabledBeforeSwitch = await evalJs(
      activeCdp,
      `(() => {
        const redoBtn = document.querySelector('[data-testid="metadata-redo-btn"]');
        return Boolean(redoBtn && !redoBtn.disabled && (redoBtn.textContent || '').trim() === 'Redo: Save 2 shots');
      })()`,
    );
    await evalJs(activeCdp, `document.querySelector('[data-testid="vault-switcher-trigger"]')?.click()`);
    await waitUntil(
      activeCdp,
      `Boolean(document.querySelector('[data-testid="vault-switcher-popover"]'))`,
      5000,
      '6g vault switcher popover',
    );
    await clickVaultSwitcherItem(activeCdp, 'Warsaw Studio');
    await waitUntil(
      activeCdp,
      `(document.querySelector('[data-testid="vault-switcher-label"]')?.textContent || '').trim() === 'Warsaw Studio'`,
      15000,
      '6g switched back to Warsaw Studio',
    );
    const switchState6g = await evalJs(
      activeCdp,
      `(() => {
        const label = (document.querySelector('[data-testid="vault-switcher-label"]')?.textContent || '').trim();
        const notice = document.querySelector('[data-testid="vault-switch-history-notice"]');
        const noticeSpan = notice?.querySelector('span');
        const noticeText = (noticeSpan ? noticeSpan.textContent : notice?.textContent || '').trim();
        return { label, noticeText };
      })()`,
    );
    await openArtworkCard('Światło nad wodą', '6g');
    await waitUntil(
      activeCdp,
      `Boolean(document.querySelector('[data-testid="metadata-undo-btn"]') && document.querySelector('[data-testid="metadata-redo-btn"]'))`,
      10000,
      '6g Warsaw Studio metadata history buttons',
    );
    const s6gVaultSwitchClearsHistory = await evalJs(
      activeCdp,
      `(() => {
        const undoDisabled = Boolean(document.querySelector('[data-testid="metadata-undo-btn"]')?.disabled);
        const redoDisabled = Boolean(document.querySelector('[data-testid="metadata-redo-btn"]')?.disabled);
        return {
          redoWasEnabledBeforeSwitch: ${JSON.stringify(redoWasEnabledBeforeSwitch)},
          vaultSwitchedToWarsaw: ${JSON.stringify(switchState6g.label === 'Warsaw Studio')},
          noticeExact: ${JSON.stringify(switchState6g.noticeText === 'History cleared for this vault switch.')},
          bothUndoRedoDisabled: undoDisabled && redoDisabled,
        };
      })()`,
    );

    // 7a (N-14): Artwork detail unified Images section (no Thumbnail / Artwork shots)
    await evalJs(activeCdp, `document.querySelector('[data-testid="nav-back-btn"]')?.click()`);
    await waitUntil(
      activeCdp,
      `document.querySelectorAll('[data-testid="artwork-card"]').length >= 1`,
      10000,
      '7a artwork cards visible',
    );
    await evalJs(
      activeCdp,
      `Array.from(document.querySelectorAll('[data-testid="artwork-card"]')).find((c) => (c.textContent || '').includes('Światło nad wodą'))?.click()`,
    );
    await waitUntil(
      activeCdp,
      `Boolean(document.querySelector('[data-testid="artwork-detail-view"]') && document.querySelector('[data-testid="artwork-detail-shots"] [data-testid="stack-card"]'))`,
      10000,
      '7a artwork detail view loaded',
    );
    const s7aArtworkDetail = await evalJs(
      activeCdp,
      `(() => {
        const noThumbnailSection = !document.querySelector('[data-testid="artwork-detail-thumbnail"]');
        const noLegacyHeadings = !Array.from(
          document.querySelectorAll('[data-testid="artwork-detail-view"] h2'),
        ).some((h) => {
          const t = (h.textContent || '').trim();
          return t === 'Thumbnail' || t === 'Artwork shots';
        });
        const unifiedHeading =
          (document.querySelector('[data-testid="artwork-detail-shots"] h2')?.textContent || '').trim() === 'Images';
        const shotCount = document.querySelectorAll(
          '[data-testid="artwork-detail-shots"] [data-testid="stack-card"]',
        ).length;
        return { noThumbnailSection, noLegacyHeadings, unifiedHeading, shotCount };
      })()`,
    );

    // 7b (N-17): People roles are plain text labels, not buttons
    await evalJs(activeCdp, `document.querySelector('[data-testid="view-tab-people"]')?.click()`);
    await waitUntil(
      activeCdp,
      `document.querySelectorAll('[data-testid="person-row"]').length >= 1`,
      10000,
      '7b people rows loaded',
    );
    const s7bPeopleRoles = await evalJs(
      activeCdp,
      `(() => {
        const rolesHasNoButtons = document.querySelectorAll('[data-testid="person-roles"] button').length === 0;
        const el = Array.from(document.querySelectorAll('[data-testid="person-role-label"]')).find((node) =>
          (node.textContent || '').includes('Artist'),
        );
        const style = el ? getComputedStyle(el) : null;
        const roleLabelPlain = Boolean(
          el && style && style.borderTopWidth === '0px' && style.textTransform === 'none',
        );
        return { rolesHasNoButtons, roleLabelPlain };
      })()`,
    );

    // 7c (N-16): People role filter resets on tab leave & TopBar select syncs panel
    // The top-bar select is the only role filter; "Clear" renders only while a role is applied.
    const selectCuratorRole = `(() => {
      const sel = document.querySelector('select[aria-label="Filter people by role"]');
      if (!sel) return false;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'curator');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`;
    const curatorApplied = `(() => {
      const rows = Array.from(document.querySelectorAll('[data-testid="person-row"]'));
      return document.querySelector('select[aria-label="Filter people by role"]')?.value === 'curator' &&
        Boolean(document.querySelector('[data-testid="clear-people-filters"]')) &&
        rows.every((r) => (r.querySelector('[data-testid="person-roles"]')?.textContent || '').includes('Curator'));
    })()`;
    await evalJs(activeCdp, selectCuratorRole);
    await waitUntil(
      activeCdp,
      curatorApplied,
      10000,
      '7c curator filter applied',
    );
    await evalJs(activeCdp, `document.querySelector('[data-testid="view-tab-artworks"]')?.click()`);
    await waitUntil(
      activeCdp,
      `Boolean(document.querySelector('[data-testid="artworks-browse-view"]'))`,
      10000,
      '7c switched to artworks tab',
    );
    await evalJs(activeCdp, `document.querySelector('[data-testid="view-tab-people"]')?.click()`);
    await waitUntil(
      activeCdp,
      `document.querySelectorAll('[data-testid="person-row"]').length >= 1`,
      10000,
      '7c switched back to people tab',
    );
    const filterClearedOnLeave = await evalJs(
      activeCdp,
      `document.querySelector('select[aria-label="Filter people by role"]')?.value === '' && document.querySelector('[data-testid="clear-people-filters"]') === null && document.querySelectorAll('[data-testid="person-row"]').length >= 1`,
    );
    await evalJs(
      activeCdp,
      `Array.from(document.querySelectorAll('aside button')).find((b) => (b.textContent || '').includes('Katarzyna Kobro'))?.click()`,
    );
    await waitUntil(
      activeCdp,
      `Boolean(document.querySelector('[data-testid="person-detail-back"]'))`,
      10000,
      '7c person detail opened',
    );
    await evalJs(activeCdp, selectCuratorRole);
    const syncedPanel = `!document.querySelector('[data-testid="person-detail-back"]') && ${curatorApplied}`;
    await waitUntil(activeCdp, syncedPanel, 10000, '7c top select synced panel');
    const topSelectSyncedPanel = await evalJs(activeCdp, syncedPanel);
    await evalJs(activeCdp, `document.querySelector('[data-testid="clear-people-filters"]')?.click()`);
    await waitUntil(
      activeCdp,
      `document.querySelectorAll('[data-testid="person-row"]').length >= 1`,
      10000,
      '7c cleared people filters',
    );

    // 7d (N-19): Event detail displays accompanying text previews
    await evalJs(activeCdp, `document.querySelector('[data-testid="view-tab-events"]')?.click()`);
    // Rows sort newest year first, so pick the fixture event by title, not position.
    const cicheOgrodyRow = `Array.from(document.querySelectorAll('[data-testid="event-row"]')).find((row) => row.querySelector('.font-editorial')?.textContent === 'Ciche ogrody')`;
    await waitUntil(
      activeCdp,
      `Boolean(${cicheOgrodyRow})`,
      10000,
      '7d events rows loaded',
    );
    await evalJs(activeCdp, `${cicheOgrodyRow}?.click()`);
    await waitUntil(
      activeCdp,
      `document.querySelectorAll('[data-testid="event-detail-view"] [data-testid="stack-text-preview"]').length >= 2`,
      10000,
      '7d event detail text previews loaded',
    );
    const textPreviews = await evalJs(
      activeCdp,
      `(() => {
        const nodes = Array.from(
          document.querySelectorAll('[data-testid="event-detail-view"] [data-testid="stack-text-preview"]'),
        );
        const joined = nodes.map((n) => n.textContent || '').join('\\n');
        return {
          count: nodes.length,
          hasPressNote: joined.includes('Ciche ogrody explores nocturnal light'),
          hasStatement: joined.includes('Artist Statement'),
        };
      })()`,
    );

    // 7e (N-15): Artwork detail stack order drag-and-drop, persistence in .teka/presentation.json, and vault reopen survival
    await evalJs(activeCdp, `document.querySelector('[data-testid="view-tab-artworks"]')?.click()`);
    await waitUntil(
      activeCdp,
      `document.querySelectorAll('[data-testid="artwork-card"]').length >= 1`,
      10000,
      '7e artworks list visible',
    );
    await evalJs(
      activeCdp,
      `Array.from(document.querySelectorAll('[data-testid="artwork-card"]')).find((c) => (c.textContent || '').includes('Światło nad wodą'))?.click()`,
    );
    await waitUntil(
      activeCdp,
      `document.querySelectorAll('[data-testid="artwork-detail-shots"] [data-testid="stack-card"]').length === 2`,
      10000,
      '7e artwork detail shots loaded',
    );
    const initialDragState = await evalJs(
      activeCdp,
      `(() => {
        const cards = Array.from(document.querySelectorAll('[data-testid="artwork-detail-shots"] [data-testid="stack-card"]'));
        return {
          initialKeys: cards.map((c) => c.getAttribute('data-shot-key')),
          allDraggable: cards.length === 2 && cards.every((c) => c.getAttribute('draggable') === 'true'),
        };
      })()`,
    );
    await evalJs(
      activeCdp,
      `(() => {
        const cards = Array.from(document.querySelectorAll('[data-testid="artwork-detail-shots"] [data-testid="stack-card"]'));
        if (cards.length < 2) return false;
        const src = cards[1];
        const dst = cards[0];
        const dt = new DataTransfer();
        src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
        return true;
      })()`,
    );
    await waitUntil(
      activeCdp,
      `(() => {
        const cards = Array.from(document.querySelectorAll('[data-testid="artwork-detail-shots"] [data-testid="stack-card"]'));
        return (
          cards.length === 2 &&
          cards[0].getAttribute('data-shot-key') === ${JSON.stringify(initialDragState.initialKeys[1])} &&
          cards[1].getAttribute('data-shot-key') === ${JSON.stringify(initialDragState.initialKeys[0])} &&
          cards[0].getAttribute('data-stack-order') === '1' &&
          cards[1].getAttribute('data-stack-order') === '2'
        );
      })()`,
      20000,
      '7e stack order updated after drag-and-drop',
    );
    const workDir = path.join(fixtureArchive, '2026', '26_swiatlo-nad-woda_100x120cm');
    const wallAfterDrag = await readExifTags(path.join(workDir, '26_swiatlo-nad-woda_100x120cm_wall.jpg'));
    const cropAfterDrag = await readExifTags(path.join(workDir, '26_swiatlo-nad-woda_100x120cm_crop.jpg'));
    // Order is saved in the vault's own file; the photos stay untagged (docs/71).
    const photosUntagged = [wallAfterDrag, cropAfterDrag].every(
      (tags) => (tags['XMP-teka:StackOrder'] ?? tags['StackOrder']) === undefined,
    );
    const presentation = JSON.parse(
      fs.readFileSync(path.join(fixtureArchive, '.teka', 'presentation.json'), 'utf8'),
    );
    const savedOrder = (suffix) =>
      presentation.photos.find((photo) => photo.file.endsWith(`26_swiatlo-nad-woda_100x120cm_${suffix}.jpg`))
        ?.order;
    const savedOrderMatches = savedOrder('wall') === 1 && savedOrder('crop') === 2;

    await evalJs(activeCdp, `document.querySelector('[data-testid="vault-switcher-trigger"]')?.click()`);
    await waitUntil(
      activeCdp,
      `Boolean(document.querySelector('[data-testid="vault-switcher-popover"]'))`,
      5000,
      '7e vault switcher popover (to Second Studio)',
    );
    await clickVaultSwitcherItem(activeCdp, 'Second Studio');
    await waitUntil(
      activeCdp,
      `(document.querySelector('[data-testid="vault-switcher-label"]')?.textContent || '').trim() === 'Second Studio'`,
      15000,
      '7e switched to Second Studio',
    );
    await evalJs(activeCdp, `document.querySelector('[data-testid="vault-switcher-trigger"]')?.click()`);
    await waitUntil(
      activeCdp,
      `Boolean(document.querySelector('[data-testid="vault-switcher-popover"]'))`,
      5000,
      '7e vault switcher popover (back to Warsaw Studio)',
    );
    await clickVaultSwitcherItem(activeCdp, 'Warsaw Studio');
    await waitUntil(
      activeCdp,
      `(document.querySelector('[data-testid="vault-switcher-label"]')?.textContent || '').trim() === 'Warsaw Studio' && document.querySelectorAll('[data-testid="artwork-card"]').length >= 1`,
      15000,
      '7e switched back to Warsaw Studio with artworks loaded',
    );
    await evalJs(
      activeCdp,
      `Array.from(document.querySelectorAll('[data-testid="artwork-card"]')).find((c) => (c.textContent || '').includes('Światło nad wodą'))?.click()`,
    );
    await waitUntil(
      activeCdp,
      `document.querySelectorAll('[data-testid="artwork-detail-shots"] [data-testid="stack-card"]').length === 2`,
      10000,
      '7e artwork detail shots reloaded after vault reopen',
    );
    const orderSurvivedReopen = await evalJs(
      activeCdp,
      `(() => {
        const cards = Array.from(document.querySelectorAll('[data-testid="artwork-detail-shots"] [data-testid="stack-card"]'));
        return (
          cards.length === 2 &&
          cards[0].getAttribute('data-shot-key') === ${JSON.stringify(initialDragState.initialKeys[1])} &&
          cards[1].getAttribute('data-shot-key') === ${JSON.stringify(initialDragState.initialKeys[0])} &&
          cards[0].getAttribute('data-stack-order') === '1' &&
          cards[1].getAttribute('data-stack-order') === '2'
        );
      })()`,
    );
    stackOrderDragCheck = {
      allDraggable: initialDragState.allDraggable,
      orderChangedAfterDrop: true,
      photosUntagged,
      savedOrderMatches,
      orderSurvivedReopen,
    };

    browseClarityCheck = {
      ...s7aArtworkDetail,
      ...s7bPeopleRoles,
      filterClearedOnLeave,
      topSelectSyncedPanel,
      textPreviews,
    };

    historyWalkCheck = {
      s6aCleanOnSwitch,
      s6bSingleSaveAndPropagate,
      s6cEditableAndDirtyGuard,
      s6dMultiSelectBatchUndo,
      s6eRelaunchSurvival,
      s6fConflictAndRetirement,
      s6gVaultSwitchClearsHistory,
    };
  } finally {
    await et6.end();
  }

  activeCdp.close();
  activeCdp = null;

  const report = {
    hasStageSwitcher: stageInfo.hasStageSwitcher,
    hasImportButton: stageInfo.hasImportButton,
    launchedInBrowse: stageInfo.launchedInBrowse,
    browseTabs: stageInfo.browseTabs,
    hasProjectsTab: stageInfo.hasProjectsTab,
    hasProjectsText: stageInfo.hasProjectsText,
    navInitialCheck,
    eventsListCheck,
    eventDetailCheck,
    ingestHasDialog: entryCheck.ingestHasDialog,
    noSoloDuoGroupButtons: entryCheck.noSoloDuoGroupButtons,
    watchNoticeAbsent: entryCheck.watchNoticeAbsent,
    entryCheck,
    titleEmptyCheck: {
      ...titleEmptyCheck,
      borderIsRed: isRedRgb(titleEmptyCheck.borderColor),
    },
    creditPrefillCheck: {
      ...creditPrefillCheck,
      creditColorIsGreen: isGreenRgb(creditPrefillCheck.creditColor),
    },
    contextFiles,
    sourceCollapsedCheck,
    sourceCheck,
    summaryCheck: {
      ...summaryCheck,
      hasSourcePath: summaryCheck.text.includes(fixtureDelivery),
      hasNeverModified: /never modified/.test(summaryCheck.text),
      hasCounts: summaryCheck.text.includes('9 images'),
      confirmNamesAct: summaryCheck.confirmLabel.startsWith('Copy 9 images'),
    },
    reviewCheck,
    copyCheck: {
      ...copyCheck,
      sourcePathMatches: copyCheck.sourcePath === path.resolve(fixtureDelivery),
    },
    classifyRows,
    classifyGate,
    classifyDone,
    classifyGestures,
    cardsListed,
    variantAndEmptyCheck: {
      ...variantAndEmptyCheck,
      emptyTitleBorderIsRed: isRedRgb(variantAndEmptyCheck.emptyTitleBorderColor),
    },
    mediumChip1Check: {
      ...mediumChip1Check,
      chipColorIsGreen: isGreenRgb(mediumChip1Check.color),
    },
    chipBlurCommit,
    mediumPairCheck,
    depthFieldCheck,
    artworkMediumDepth,
    vaultStateCheck: { ...vaultStateCheck, legacyVocabGone },
    switchingCardUpdatesFields,
    titleSuggestionsAppear,
    viewKindHasInstall: viewKindCheck.hasInstall,
    worksVisibleCreated,
    artworkPanelReady,
    eventPanelReady,
    navWalkCheck,
    historyWalkCheck,
    browseClarityCheck,
    stackOrderDragCheck,
  };

  const ok =
    report.hasStageSwitcher === false &&
    report.hasImportButton === true &&
    report.launchedInBrowse === true &&
    JSON.stringify(report.browseTabs) ===
      JSON.stringify(['Artworks', 'Events', 'Venues', 'People']) &&
    report.hasProjectsTab === false &&
    report.hasProjectsText === false &&
    report.eventsListCheck.hasKind === true &&
    report.eventsListCheck.hasYear === true &&
    report.eventsListCheck.hasVenue === true &&
    report.eventDetailCheck.installViewCount === 2 &&
    report.eventDetailCheck.worksCount === 2 &&
    report.eventDetailCheck.openedShotCount >= 2 &&
    report.ingestHasDialog === false &&
    report.noSoloDuoGroupButtons === true &&
    report.watchNoticeAbsent === true &&
    report.entryCheck.hasEntry === true &&
    report.entryCheck.hasEventChoice === true &&
    report.entryCheck.hasStudioChoice === true &&
    report.titleEmptyCheck.requiredEmpty === true &&
    report.titleEmptyCheck.borderIsRed === true &&
    report.titleEmptyCheck.nextDisabled === true &&
    report.creditPrefillCheck.creditValue ===
      '© Katarzyna Kobro, courtesy of Galerie Repassage' &&
    report.creditPrefillCheck.creditAutofilled === true &&
    report.creditPrefillCheck.creditColorIsGreen === true &&
    report.creditPrefillCheck.yearChipValue === '—' &&
    report.creditPrefillCheck.yearChipReadOnly === true &&
    report.contextFiles.hasImportJson === true &&
    report.contextFiles.hasSessionJson === true &&
    report.contextFiles.hasRawDir === false &&
    report.contextFiles.hasEditedDir === false &&
    report.sourceCollapsedCheck.chooseFolderButtons === 1 &&
    report.sourceCollapsedCheck.chooseZipButtons === 1 &&
    report.sourceCollapsedCheck.dropZonePresent === true &&
    report.sourceCollapsedCheck.pasteInputVisible === false &&
    report.sourceCheck.counts === '9 images · 4 shots' &&
    report.sourceCheck.rawsLineVisible === false &&
    report.sourceCheck.nextEnabled === true &&
    report.summaryCheck.hasSourcePath === true &&
    report.summaryCheck.hasNeverModified === true &&
    report.summaryCheck.hasCounts === true &&
    report.summaryCheck.confirmNamesAct === true &&
    report.reviewCheck.hasReview === true &&
    report.reviewCheck.counts.includes('3 artworks') &&
    report.reviewCheck.counts.includes('1 view') &&
    // The split card is rejected and counted; it archives nothing.
    report.reviewCheck.counts.includes('1 rejected') &&
    // Still 8: the rejected card's 4000px web file is not written, but the original card keeps only
    // its master, so `planMissingDerivativeIfNeeded` adds a generated web file for it (the count is
    // unchanged because a generated derivative replaces the held-back copy).
    /^8 image files will be added to your vault/.test(report.reviewCheck.willWrite) &&
    // Kept lines name non-archivable rasters on a card; a rejected card's archivable file is not
    // one, so the re-edit line stays the only one.
    report.reviewCheck.keptLines.length === 1 &&
    report.reviewCheck.keptLines[0].includes('a re-edit is added instead') &&
    report.reviewCheck.commitLabel === 'Add to vault' &&
    report.reviewCheck.hasOneTwoX === false &&
    report.copyCheck.editedFileCount === 9 &&
    report.copyCheck.stage === 'classify' &&
    report.copyCheck.sourcePathMatches === true &&
    report.classifyRows === 4 &&
    report.classifyGate.disabled === true &&
    report.classifyGate.label.includes('0 of 4') &&
    report.classifyGestures.advancedAfterOne === true &&
    report.classifyGestures.artworkPersisted === true &&
    report.classifyGestures.viewPersisted === true &&
    report.classifyGestures.rejectPersisted === true &&
    report.classifyGestures.masterNameChanged === true &&
    report.classifyGestures.archivedCountUnchanged === true &&
    report.classifyGestures.masterPickPersisted === true &&
    report.classifyGestures.splitTookFocus === true &&
    report.classifyGestures.splitUndecided === true &&
    report.classifyGestures.splitGateBlocked === true &&
    report.classifyGestures.splitOnDisk === true &&
    report.classifyDone.disabled === false &&
    report.classifyDone.decided.every((d) => d === 'artwork') &&
    report.cardsListed === 5 &&
    JSON.stringify(report.variantAndEmptyCheck.optionValues) ===
      JSON.stringify(['crop', 'wall', 'view', 'detail', 'angle', 'verso']) &&
    report.variantAndEmptyCheck.versoLabel === 'Back' &&
    report.variantAndEmptyCheck.emptyTitleRed === true &&
    report.variantAndEmptyCheck.emptyTitleBorderIsRed === true &&
    report.variantAndEmptyCheck.summaryEnabled === true &&
    report.mediumChip1Check.kind === 'vocab' &&
    report.mediumChip1Check.autofilled === true &&
    report.mediumChip1Check.chipColorIsGreen === true &&
    report.switchingCardUpdatesFields === true &&
    report.titleSuggestionsAppear === true &&
    report.viewKindHasInstall === true &&
    report.worksVisibleCreated === true &&
    report.mediumPairCheck.hasSupport === true &&
    report.mediumPairCheck.hasMaterial === true &&
    JSON.stringify(report.chipBlurCommit) ===
      // `linen` is an unknown material, so the chip renders with the support preposition.
      JSON.stringify(['charcoal', 'on canvas', 'on linen']) &&
    report.depthFieldCheck.visible === true &&
    report.depthFieldCheck.optional === true &&
    report.depthFieldCheck.placeholder === 'optional' &&
    report.artworkMediumDepth.hasCanvas === true &&
    report.artworkMediumDepth.hasCharcoal === true &&
    // Depth is proven persisted on the card path (depthFieldCheck); here we only require the field to exist and be
    // marked optional in the Browse details panel.
    report.artworkMediumDepth.depthVisible === true &&
    report.artworkMediumDepth.depthOptional === true &&
    // The session commit learns the confirmed vocabulary into `<vault>/.teka/vault.json`
    // (medium parts, support, view kind, photographer, schemaVersion 1) exactly as the retired
    // ArchiveService path did, and `.teka/` holds only `profile.json` and `vault.json`
    // (metadata journals moved to local `ops.sqlite` under D-148).
    report.vaultStateCheck.exists === true &&
    report.vaultStateCheck.onlyStateFile === true &&
    report.vaultStateCheck.legacyVocabGone === true &&
    report.vaultStateCheck.hasMedium === true &&
    report.vaultStateCheck.hasSupport === true &&
    report.vaultStateCheck.hasViewKind === true &&
    report.vaultStateCheck.hasPhotographer === true &&
    report.artworkPanelReady === true &&
    report.eventPanelReady === true &&
    report.navInitialCheck.backDisabled === true &&
    report.navInitialCheck.forwardDisabled === true &&
    report.navInitialCheck.noticeAbsent === true &&
    report.navWalkCheck.loupeAltBackPreservedSelection === true &&
    report.navWalkCheck.loupeAltBackForwardEnabled === true &&
    report.navWalkCheck.loupeAltForwardReopened === true &&
    report.navWalkCheck.loupeEscapeReplacedNotPushed === true &&
    report.navWalkCheck.backToArtworksGrid === true &&
    report.navWalkCheck.altIgnoredInEditableSearch === true &&
    report.navWalkCheck.searchCoalescedRestored === true &&
    report.navWalkCheck.forwardEnabledAfterSearchBack === true &&
    report.navWalkCheck.forwardClearedOnNewView === true &&
    report.navWalkCheck.altIgnoredWhenModalOpen === true &&
    report.navWalkCheck.importStageBackWorks === true &&
    report.navWalkCheck.importStageForwardWorks === true &&
    report.navWalkCheck.zeroMetadataTxDuringNav === true &&
    report.navWalkCheck.canBackBeforeVaultSwitch === true &&
    report.navWalkCheck.vaultSwitchNavCheck.backDisabled === true &&
    report.navWalkCheck.vaultSwitchNavCheck.forwardDisabled === true &&
    report.navWalkCheck.vaultSwitchNavCheck.noticeVisible === true &&
    report.historyWalkCheck.s6aCleanOnSwitch.undoDisabled === true &&
    report.historyWalkCheck.s6aCleanOnSwitch.redoDisabled === true &&
    report.historyWalkCheck.s6aCleanOnSwitch.undoPlainLabel === true &&
    report.historyWalkCheck.s6aCleanOnSwitch.redoPlainLabel === true &&
    report.historyWalkCheck.s6aCleanOnSwitch.undoTitleHasMetadata === true &&
    report.historyWalkCheck.s6aCleanOnSwitch.redoTitleHasMetadata === true &&
    report.historyWalkCheck.s6bSingleSaveAndPropagate.undoLabelExact === true &&
    report.historyWalkCheck.s6bSingleSaveAndPropagate.tifSavedTitle === true &&
    report.historyWalkCheck.s6bSingleSaveAndPropagate.jpgSavedTitle === true &&
    report.historyWalkCheck.s6bSingleSaveAndPropagate.viewSavedTitleAndPreservedOther === true &&
    report.historyWalkCheck.s6bSingleSaveAndPropagate.tifKeptRating5 === true &&
    report.historyWalkCheck.s6bSingleSaveAndPropagate.undoRevertedInputAndLabel === true &&
    report.historyWalkCheck.s6bSingleSaveAndPropagate.undoRevertedExifOnAll3 === true &&
    report.historyWalkCheck.s6bSingleSaveAndPropagate.redoRestoredInputAndDisabledRedo === true &&
    report.historyWalkCheck.s6bSingleSaveAndPropagate.redoRestoredExifOnAll3 === true &&
    report.historyWalkCheck.s6cEditableAndDirtyGuard.ctrlZIgnoredWhileInputFocused === true &&
    report.historyWalkCheck.s6cEditableAndDirtyGuard.ctrlZRefusedWhenBlurred === true &&
    report.historyWalkCheck.s6cEditableAndDirtyGuard.backRefusedWithDirtyDraft === true &&
    report.historyWalkCheck.s6cEditableAndDirtyGuard.discardRestoredSavedTitle === true &&
    report.historyWalkCheck.s6dMultiSelectBatchUndo.batchUndoLabel === true &&
    report.historyWalkCheck.s6dMultiSelectBatchUndo.batchUndoRevertedToSingleSave === true &&
    report.historyWalkCheck.s6eRelaunchSurvival.navClearedAfterRelaunch === true &&
    report.historyWalkCheck.s6eRelaunchSurvival.undoSurvivedRelaunch === true &&
    report.historyWalkCheck.s6eRelaunchSurvival.redoSurvivedRelaunch === true &&
    report.historyWalkCheck.s6fConflictAndRetirement.conflictRefusalShown === true &&
    report.historyWalkCheck.s6fConflictAndRetirement.undoStillEnabledWithSameLabel === true &&
    report.historyWalkCheck.s6fConflictAndRetirement.retireButtonPresent === true &&
    report.historyWalkCheck.s6fConflictAndRetirement.tifBytesUntouchedOnConflict === true &&
    report.historyWalkCheck.s6fConflictAndRetirement.retireClearedRefusalAndDisabledUndo === true &&
    report.historyWalkCheck.s6fConflictAndRetirement.tifBytesUntouchedAfterRetire === true &&
    report.historyWalkCheck.s6fConflictAndRetirement.journalRecordedRetirement === true &&
    report.historyWalkCheck.s6fConflictAndRetirement.pixelsImmutable === true &&
    report.historyWalkCheck.s6gVaultSwitchClearsHistory.redoWasEnabledBeforeSwitch === true &&
    report.historyWalkCheck.s6gVaultSwitchClearsHistory.vaultSwitchedToWarsaw === true &&
    report.historyWalkCheck.s6gVaultSwitchClearsHistory.noticeExact === true &&
    report.historyWalkCheck.s6gVaultSwitchClearsHistory.bothUndoRedoDisabled === true &&
    report.browseClarityCheck.noThumbnailSection === true &&
    report.browseClarityCheck.noLegacyHeadings === true &&
    report.browseClarityCheck.unifiedHeading === true &&
    report.browseClarityCheck.shotCount === 2 &&
    report.browseClarityCheck.rolesHasNoButtons === true &&
    report.browseClarityCheck.roleLabelPlain === true &&
    report.browseClarityCheck.filterClearedOnLeave === true &&
    report.browseClarityCheck.topSelectSyncedPanel === true &&
    report.browseClarityCheck.textPreviews.count >= 2 &&
    report.browseClarityCheck.textPreviews.hasPressNote === true &&
    report.browseClarityCheck.textPreviews.hasStatement === true &&
    report.stackOrderDragCheck.allDraggable === true &&
    report.stackOrderDragCheck.orderChangedAfterDrop === true &&
    report.stackOrderDragCheck.photosUntagged === true &&
    report.stackOrderDragCheck.savedOrderMatches === true &&
    report.stackOrderDragCheck.orderSurvivedReopen === true;

  if (!ok) {
    console.error('verify:stages FAILED:', JSON.stringify(report));
    exitCode = 1;
  } else {
    console.log(JSON.stringify(report));
  }
} catch (err) {
  // The run report keeps only the end of the log, so the error is printed last. A piped stderr is
  // asynchronous on Linux; block so that process.exit below cannot cut off that last line.
  process.stderr._handle?.setBlocking?.(true);
  if (outputLines.length > 0) {
    const noise = /^(\([^)]*\): )?GLib-GObject-.*assertion 'G_IS_OBJECT \(object\)' failed\r?$/;
    const lines = outputLines.join('').split('\n');
    const kept = lines.filter((line) => !noise.test(line));
    console.error('Electron output:\n' + kept.join('\n'));
    const omitted = lines.length - kept.length;
    if (omitted > 0) {
      console.error(`GLib-GObject G_IS_OBJECT assertion lines replaced by this count: ${omitted}`);
    }
  }
  console.error('verify:stages ERROR:', err instanceof Error ? err.message : err);
  exitCode = 1;
} finally {
  if (activeCdp) {
    try {
      activeCdp.close();
    } catch {
      // ignore close errors
    }
  }
  if (activeChild) {
    try {
      process.kill(-activeChild.pid, 'SIGKILL');
    } catch {
      try {
        activeChild.kill('SIGKILL');
      } catch {
        // already dead
      }
    }
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

process.exit(exitCode);
