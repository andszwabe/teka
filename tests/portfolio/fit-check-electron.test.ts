import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import type { FileRecord } from '../../src/shared/types';
import {
  createPortfolioFixtureSnapshot,
  createPortfolioFixtureState,
} from '../fixtures/portfolio';

const REPO_ROOT = process.cwd();
const ELECTRON_BIN = path.join(REPO_ROOT, 'node_modules', '.bin', 'electron');

interface SyntheticResult {
  textImageOverlap: Array<{ kind: string; subject: string; target?: string }>;
  textOverlap: Array<{ kind: string; subject: string; target?: string }>;
  captionWidth: Array<{ kind: string; subject: string; target?: string }>;
  captionMisplaced: Array<{ kind: string; subject: string; target?: string }>;
  captionOverflow: Array<{ kind: string; subject: string; target?: string }>;
  captionValid: Array<{ kind: string; subject: string; target?: string }>;
  imageClippedPage: Array<{ kind: string; subject: string; target?: string }>;
  imageClippedFrame: Array<{ kind: string; subject: string; target?: string }>;
  pageOverflow16x9: Array<{ kind: string; subject: string; target?: string }>;
  pageOverflowA4: Array<{ kind: string; subject: string; target?: string }>;
}

interface RealDeckCheckResult {
  passes: number;
  bodySizePx: number;
  remainingViolations: number;
  warnings: string[];
}

interface RunnerOutput {
  synthetic: SyntheticResult;
  fixture16x9: Array<{ slideId: string; violations: Array<{ kind: string; subject: string; target?: string }> }>;
  fixtureA4: Array<{ slideId: string; violations: Array<{ kind: string; subject: string; target?: string }> }>;
  shrink16x9: RealDeckCheckResult;
  shrinkA4: RealDeckCheckResult;
  floor16x9: RealDeckCheckResult;
  blockedRequests: string[];
}

describe('W3 offscreen Chromium geometry fit-check integration', () => {
  it(
    'detects collisions, caption rules, image clipping, and page overflow, shrinks to floors, and preserves network blocking in 16:9 and A4',
    async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-w3-electron-'));
      try {
        const vaultRoot = path.join(tmpDir, 'vault');
        const cacheDir = path.join(tmpDir, 'cache');
        const mediaDir = path.join(vaultRoot, '2025');
        fs.mkdirSync(mediaDir, { recursive: true });
        fs.mkdirSync(cacheDir, { recursive: true });

        const snapshot = createPortfolioFixtureSnapshot();
        const state = createPortfolioFixtureState();

        // Generate synthetic images for every shot in the fixture snapshot.
        const registeredImages: Array<{ key: string; file: FileRecord }> = [];
        const seenKeys = new Set<string>();
        let idx = 0;
        for (const work of snapshot.works) {
          for (const shot of work.shots) {
            if (seenKeys.has(shot.imageKey)) continue;
            seenKeys.add(shot.imageKey);

            const scale = Math.min(1, 800 / Math.max(shot.width || 800, shot.height || 600));
            const width = Math.max(160, Math.round((shot.width || 800) * scale));
            const height = Math.max(160, Math.round((shot.height || 600) * scale));
            const imgPath = path.join(mediaDir, `w3_${idx}_${shot.imageKey}.jpg`);

            await sharp({
              create: { width, height, channels: 3, background: { r: 60 + ((idx * 25) % 140), g: 80, b: 100 } },
            })
              .jpeg({ quality: 82 })
              .toFile(imgPath);
            const stat = fs.statSync(imgPath);

            registeredImages.push({
              key: shot.imageKey,
              file: {
                fileId: `w3-${idx}`,
                shotKey: `shot-${idx}`,
                rawFsPath: imgPath,
                canonicalNfcPath: imgPath,
                relativeNfcPath: `2025/${path.basename(imgPath)}`,
                parentDirNfc: mediaDir,
                logicalParentDirNfc: mediaDir,
                fileNameNfc: path.basename(imgPath),
                extension: '.jpg',
                assetRole: 'work_stack',
                imageRole: 'web',
                mediaFamily: 'raster',
                pixelWidth: width,
                pixelHeight: height,
                stDev: 1,
                stIno: 1,
                stSize: stat.size,
                stMtimeMs: stat.mtimeMs,
                isDataless: false,
                imageDataHash: `w3-hash-${idx}`,
                pdq: null,
                headTailHash: null,
                xmpDocId: `xmp.did:w3-${idx}`,
                xmpInstanceId: null,
                stackOrder: null,
                metadataJson: null,
                indexedAt: 1_700_000_000_000,
              },
            });
            idx += 1;
          }
        }

        const smallPng = await sharp({
          create: { width: 400, height: 300, channels: 3, background: { r: 80, g: 110, b: 130 } },
        })
          .png()
          .toBuffer();
        const smallPngDataUri = `data:image/png;base64,${smallPng.toString('base64')}`;

        const payloadPath = path.join(tmpDir, 'payload.json');
        const resultPath = path.join(tmpDir, 'result.json');
        fs.writeFileSync(
          payloadPath,
          JSON.stringify({
            layoutsDir: path.join(REPO_ROOT, 'resources', 'layouts'),
            snapshot,
            master: state.master,
            version: state.versions[0],
            registeredImages,
            smallPngDataUri,
          }),
          'utf8',
        );

        const runnerTsPath = path.join(tmpDir, 'electron-runner.ts');
        const bundleDir = path.join(tmpDir, 'bundle');
        fs.writeFileSync(
          runnerTsPath,
          `
import fs from 'node:fs';
import path from 'node:path';
import { app, protocol } from 'electron';
import {
  PORTFOLIO_SCHEME,
  PortfolioImageRegistry,
  createElectronPortfolioRenderer,
  runFitCheck,
} from ${JSON.stringify(path.join(REPO_ROOT, 'src', 'electron', 'portfolio', 'index.ts'))};
import { renderDeck } from ${JSON.stringify(path.join(REPO_ROOT, 'src', 'core', 'layouts', 'renderer.ts'))};
import { composeDeck } from ${JSON.stringify(path.join(REPO_ROOT, 'src', 'core', 'portfolio', 'compose.ts'))};

const [payloadPath, resultPath] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const payload = JSON.parse(fs.readFileSync(payloadPath, 'utf8'));

process.on('uncaughtException', (err) => {
  console.error(err);
  app.exit(1);
});

protocol.registerSchemesAsPrivileged([
  {
    scheme: PORTFOLIO_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('log-level', '3');
app.on('window-all-closed', () => {});

const wrapHtml = (body, width, height) =>
  '<!doctype html><html><head><meta charset="utf-8"><style>' +
  '*, *::before, *::after { box-sizing: border-box; }' +
  'html, body { margin: 0; padding: 0; font-family: sans-serif; }' +
  '.teka-slide { position: relative; width: ' + width + 'px; height: ' + height + 'px; overflow: hidden; }' +
  '</style></head><body>' + body + '</body></html>';

app.whenReady().then(async () => {
  const registry = new PortfolioImageRegistry();
  for (const item of payload.registeredImages) {
    registry.registerImageFile(item.key, item.file, path.dirname(item.file.rawFsPath));
  }
  const renderer = createElectronPortfolioRenderer(registry);
  const imgSrc = payload.smallPngDataUri;

  try {
    const measureSynthetic = async (body, format = '16:9', w = 1280, h = 720) => {
      const res = await renderer.measureFit!(wrapHtml(body, w, h), format);
      return res[0]?.violations ?? [];
    };

    const synthetic = {
      textImageOverlap: await measureSynthetic(
        '<section class="teka-slide" data-slide-id="sl_ti" data-format="16:9">' +
          '<img src="' + imgSrc + '" style="position:absolute;left:400px;top:100px;width:400px;height:300px">' +
          '<p style="position:absolute;left:100px;top:150px;width:360px;height:80px;margin:0">Overlapping body text.</p>' +
        '</section>',
      ),
      textOverlap: await measureSynthetic(
        '<section class="teka-slide" data-slide-id="sl_tt" data-format="16:9">' +
          '<div class="teka-opener__body" style="position:absolute;left:40px;top:100px;width:400px;height:150px;margin:0">Body text overlapping contact.</div>' +
          '<p class="teka-opener__contact" style="position:absolute;left:40px;top:210px;width:400px;height:40px;margin:0">studio@example.invalid</p>' +
        '</section>',
      ),
      captionWidth: await measureSynthetic(
        '<section class="teka-slide" data-slide-id="sl_cw" data-format="16:9">' +
          '<figure style="position:absolute;left:600px;top:100px;margin:0;width:400px">' +
            '<img src="' + imgSrc + '" style="display:block;width:300px;height:225px">' +
            '<figcaption style="width:400px;font-size:10px;line-height:13px;margin-top:9px">Caption wider than its photo.</figcaption>' +
          '</figure>' +
        '</section>',
      ),
      captionMisplaced: await measureSynthetic(
        '<section class="teka-slide" data-slide-id="sl_cm" data-format="16:9">' +
          '<figure style="position:absolute;left:600px;top:100px;margin:0;width:300px">' +
            '<img src="' + imgSrc + '" style="display:block;width:300px;height:225px">' +
            '<figcaption style="position:absolute;left:0;top:300px;width:300px;font-size:10px;line-height:13px">Caption far below photo.</figcaption>' +
          '</figure>' +
        '</section>',
      ),
      captionOverflow: await measureSynthetic(
        '<section class="teka-slide" data-slide-id="sl_co" data-format="16:9">' +
          '<figure style="position:absolute;left:600px;top:100px;margin:0;width:300px">' +
            '<img src="' + imgSrc + '" style="display:block;width:300px;height:225px">' +
            '<figcaption style="width:300px;margin-top:9px;max-height:39px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;font-size:10px;line-height:13px">' +
              'Line one<br>Line two<br>Line three<br>Line four overflows.' +
            '</figcaption>' +
          '</figure>' +
        '</section>',
      ),
      captionValid: await measureSynthetic(
        '<section class="teka-slide" data-slide-id="sl_cv" data-format="16:9">' +
          '<figure style="position:absolute;left:600px;top:100px;margin:0;width:300px">' +
            '<img src="' + imgSrc + '" style="display:block;width:300px;height:225px">' +
            '<figcaption style="width:300px;margin-top:9px;max-height:39px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;font-size:10px;line-height:13px">' +
              'Line one<br>Line two<br>Line three' +
            '</figcaption>' +
          '</figure>' +
        '</section>',
      ),
      imageClippedPage: await measureSynthetic(
        '<section class="teka-slide" data-slide-id="sl_icp" data-format="16:9">' +
          '<img src="' + imgSrc + '" style="position:absolute;left:1100px;top:100px;width:300px;height:225px">' +
        '</section>',
      ),
      imageClippedFrame: await measureSynthetic(
        '<section class="teka-slide" data-slide-id="sl_icf" data-format="16:9">' +
          '<div style="position:absolute;left:100px;top:100px;width:200px;height:200px;overflow:hidden">' +
            '<img src="' + imgSrc + '" style="display:block;width:320px;height:200px">' +
          '</div>' +
        '</section>',
      ),
      pageOverflow16x9: await measureSynthetic(
        '<section class="teka-slide" data-slide-id="sl_po16" data-format="16:9" style="width:1300px;height:720px">' +
          '<p style="margin:20px">Too wide.</p>' +
        '</section>',
        '16:9',
        1300,
        720,
      ),
      pageOverflowA4: await measureSynthetic(
        '<section class="teka-slide" data-slide-id="sl_poa4" data-format="a4-landscape" style="width:1122px;height:820px">' +
          '<p style="margin:20px">Too tall.</p>' +
        '</section>',
        'a4-landscape',
        1122,
        820,
      ),
    };

    // Baseline check on real W1/W2 fixture deck in 16:9 and A4.
    const measureFixture = async (format) => {
      const version = {
        ...payload.version,
        settings: { ...payload.version.settings, pageFormat: format },
      };
      const deck = composeDeck({
        snapshot: payload.snapshot,
        master: payload.master,
        version,
      });
      const resolved = await registry.resolveDeckImageSources(deck, 'preview');
      const rendered = renderDeck(resolved.deck, {
        mode: 'export',
        fontMode: 'inline',
        builtInDir: payload.layoutsDir,
      });
      const measurements = await renderer.measureFit!(rendered.html, format);
      return measurements.filter((m) => m.violations.length > 0);
    };

    const fixture16x9 = await measureFixture('16:9');
    const fixtureA4 = await measureFixture('a4-landscape');

    // Real work deck that overflows at base size and passes once shrunk to 12px.
    const work = payload.snapshot.works.find((w) => w.shots.some((s) => s.orientation === 'vertical')) || payload.snapshot.works[0];
    const singleShot = work.shots.find((s) => s.orientation === 'vertical') || work.shots[0];

    // Keep text under composer pre-split limit (2100 chars) by using short lines (newlines)
    // so rendered height overflows while char count stays < 2100.
    const makeLineOverflowCase = async (format, lines) => {
      const desc = Array.from({ length: lines }, (_, i) => 'Line ' + (i + 1) + ' study.').join('\\n\\n');
      const snap = {
        schema: 1,
        artist: payload.snapshot.artist,
        projects: [],
        works: [{ ...work, description: desc, shots: [singleShot] }],
      };
      const master = { ...payload.master, order: [work.id], intro: { heading: '', body: '', contact: '' } };
      const version = {
        ...payload.version,
        selection: { mode: 'chosen', ids: [work.id] },
        settings: { pageFormat: format },
      };
      const res = await runFitCheck({
        snapshot: snap,
        master,
        version,
        builtInDir: payload.layoutsDir,
        mode: 'export',
        fontMode: 'inline',
        resolveImages: (d) => registry.resolveDeckImageSources(d, 'preview'),
        measureFit: (html, d) => renderer.measureFit!(html, d.format),
      });
      return {
        passes: res.passes,
        // Page 1 is always the name slide; the work under test follows it.
        bodySizePx: res.rendered.slides[1]?.bodySizePx ?? 0,
        remainingViolations: res.violations.length,
        warnings: res.rendered.warnings.map((w) => w.message),
      };
    };

    // At 14px (line-height 1.4 = 19.6px + 11.9px margin = 31.5px per line), ~500px holds ~15 lines.
    // At 12px (16.8px + 10.2px = 27px per line), ~500px holds ~18 lines.
    const shrink16x9 = await makeLineOverflowCase('16:9', 17);
    // On A4 (~595px body area at 13px ~29.25px/line = 20 lines; at 12px ~27px/line = 22 lines).
    const shrinkA4 = await makeLineOverflowCase('a4-landscape', 21);

    // 80 lines still overflow both split pages even at the 12px floor.
    const floor16x9 = await makeLineOverflowCase('16:9', 80);

    // Network blocking check.
    const blockedHtml =
      '<!doctype html><html><body><img src="https://example.invalid/canary.png" alt="x"></body></html>';
    await renderer.measureFit!(blockedHtml, '16:9');
    const blockedRequests = renderer.getBlockedRequests();

    fs.writeFileSync(
      resultPath,
      JSON.stringify({ synthetic, fixture16x9, fixtureA4, shrink16x9, shrinkA4, floor16x9, blockedRequests }),
      'utf8',
    );
    app.exit(0);
  } catch (err) {
    console.error(err);
    app.exit(1);
  } finally {
    await renderer.dispose();
  }
});
`,
          'utf8',
        );

        const rolldownBin = path.join(REPO_ROOT, 'node_modules', '.bin', 'rolldown');
        execFileSync(
          rolldownBin,
          [
            runnerTsPath,
            '--dir',
            bundleDir,
            '--platform',
            'node',
            '--format',
            'cjs',
            '--external',
            'electron',
            '--external',
            'sharp',
            '--external',
            'better-sqlite3',
            '--external',
            'exiftool-vendored',
            '--external',
            'liquidjs',
            '--external',
            'heic-decode',
          ],
          { cwd: REPO_ROOT, stdio: 'pipe', timeout: 30_000 },
        );
        const emittedEntry = fs
          .readdirSync(bundleDir)
          .find((f) => f.startsWith('electron-runner.') && (f.endsWith('.cjs') || f.endsWith('.js')));
        if (!emittedEntry) {
          throw new Error(`No runner entry emitted in ${bundleDir}`);
        }
        const runnerCjsPath = path.join(bundleDir, emittedEntry);
        fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(bundleDir, 'node_modules'), 'dir');

        const useXvfb = process.platform === 'linux';
        const cmd = useXvfb ? 'xvfb-run' : ELECTRON_BIN;
        const args = useXvfb
          ? [
              '-a',
              '--server-args=-screen 0 1440x920x24',
              ELECTRON_BIN,
              runnerCjsPath,
              payloadPath,
              resultPath,
              '--no-sandbox',
              '--disable-gpu',
            ]
          : [runnerCjsPath, payloadPath, resultPath, '--no-sandbox', '--disable-gpu'];

        try {
          execFileSync(cmd, args, {
            cwd: REPO_ROOT,
            env: {
              ...process.env,
              SHARP_IGNORE_GLOBAL_LIBVIPS: '1',
              NODE_PATH: path.join(REPO_ROOT, 'node_modules'),
            },
            stdio: 'pipe',
            timeout: 45_000,
          });
        } catch (err) {
          const e = err as { status?: number; stdout?: Buffer; stderr?: Buffer };
          throw new Error(
            `Electron fit-check runner failed (status=${e.status}):\nSTDOUT:\n${(e.stdout?.toString('utf8') ?? '').slice(-2000)}\nSTDERR:\n${e.stderr?.toString('utf8') ?? ''}`,
            { cause: err },
          );
        }

        const out = JSON.parse(fs.readFileSync(resultPath, 'utf8')) as RunnerOutput;

        // 1. Synthetic DOM violation assertions.
        expect(out.synthetic.textImageOverlap).toContainEqual(
          expect.objectContaining({ kind: 'text-image-overlap', target: 'the photo' }),
        );
        expect(out.synthetic.textOverlap).toContainEqual(
          expect.objectContaining({ kind: 'text-overlap', subject: 'body text', target: 'contact text' }),
        );
        expect(out.synthetic.captionWidth).toContainEqual(
          expect.objectContaining({ kind: 'caption-width', subject: 'the photo caption', target: 'the photo' }),
        );
        expect(out.synthetic.captionMisplaced).toContainEqual(
          expect.objectContaining({ kind: 'caption-misplaced', subject: 'the photo caption', target: 'the photo' }),
        );
        expect(out.synthetic.captionOverflow).toContainEqual(
          expect.objectContaining({ kind: 'caption-overflow', subject: 'the photo caption' }),
        );
        expect(out.synthetic.captionValid).toEqual([]);
        expect(out.synthetic.imageClippedPage).toContainEqual(
          expect.objectContaining({ kind: 'image-clipped', subject: 'the photo', target: 'the page' }),
        );
        expect(out.synthetic.imageClippedFrame).toContainEqual(
          expect.objectContaining({ kind: 'image-clipped', subject: 'the photo', target: 'its frame' }),
        );
        expect(out.synthetic.pageOverflow16x9).toContainEqual(
          expect.objectContaining({ kind: 'page-overflow', subject: 'the page' }),
        );
        expect(out.synthetic.pageOverflowA4).toContainEqual(
          expect.objectContaining({ kind: 'page-overflow', subject: 'the page' }),
        );

        // 2. Real fixture deck cleanliness in both 16:9 and A4.
        expect(out.fixture16x9).toEqual([]);
        expect(out.fixtureA4).toEqual([]);

        // 3. Shrink-to-fit passes at 12px floor on both 16:9 and A4.
        expect(out.shrink16x9.bodySizePx).toBe(12);
        expect(out.shrink16x9.passes).toBe(1);
        expect(out.shrink16x9.remainingViolations).toBe(0);

        expect(out.shrinkA4.bodySizePx).toBe(12);
        expect(out.shrinkA4.passes).toBe(1);
        expect(out.shrinkA4.remainingViolations).toBe(0);

        // 4. Floor reached emits plain-English warning naming page and conflict without crashing.
        expect(out.floor16x9.bodySizePx).toBe(12);
        expect(out.floor16x9.remainingViolations).toBeGreaterThan(0);
        expect(out.floor16x9.warnings.some((m) => m.includes('Page 2') && m.includes('12px'))).toBe(true);

        // 5. Network blocking intact.
        expect(out.blockedRequests).toContain('https://example.invalid/canary.png');
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    90_000,
  );
});
