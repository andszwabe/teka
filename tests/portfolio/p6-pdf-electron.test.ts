import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  PORTFOLIO_FIXTURE_CANARY_VALUES,
  createPortfolioFixtureSnapshot,
  createPortfolioFixtureState,
} from '../fixtures/portfolio';
import type { FileRecord } from '../../src/shared/types';

const REPO_ROOT = process.cwd();
const ELECTRON_BIN = path.join(REPO_ROOT, 'node_modules', '.bin', 'electron');
const ARTIFACTS_DIR = path.join(REPO_ROOT, 'artifacts');
const FIXTURE_PDF_16X9_ARTIFACT = path.join(ARTIFACTS_DIR, 'portfolio-fixture-16x9.pdf');

interface RunnerResult {
  pdf16x9Path: string;
  pdfA4Path: string;
  pageCount16x9: number;
  pageCountA4: number;
  blockedRequests: string[];
  missingImages16x9: number;
  fitCheckDetectedOverflow: boolean;
  fitCheckPasses: number;
  preservedPreviousPdf: boolean;
  cachedImageHasNoExif: boolean;
  cachedImageMaxEdge: number;
  warnings16x9: string[];
}

function parsePdfInfo(pdfPath: string): { pages: number; widthPt: number; heightPt: number } {
  const out = execFileSync('pdfinfo', [pdfPath], { encoding: 'utf8' });
  const pagesMatch = /^Pages:\s+(\d+)/m.exec(out);
  const sizeMatch = /^Page size:\s+([\d.]+)\s+x\s+([\d.]+)\s+pts/m.exec(out);
  if (!pagesMatch || !sizeMatch) {
    throw new Error(`Could not parse pdfinfo output:\n${out}`);
  }
  return {
    pages: Number.parseInt(pagesMatch[1], 10),
    widthPt: Number.parseFloat(sizeMatch[1]),
    heightPt: Number.parseFloat(sizeMatch[2]),
  };
}

function extractPdfText(pdfPath: string): string {
  return execFileSync('pdftotext', ['-enc', 'UTF-8', pdfPath, '-'], { encoding: 'utf8' });
}

describe('P6 real Electron printToPDF end-to-end fixture export', () => {
  it(
    'exports 16:9 and A4 landscape fixture PDFs with selectable Polish text, strips metadata, blocks network, and preserves prior export on failure',
    async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-p6-electron-'));
      try {
        const vaultRoot = path.join(tmpDir, 'vault');
        const cacheDir = path.join(tmpDir, 'cache');
        const mediaDir = path.join(vaultRoot, '2025');
        fs.mkdirSync(mediaDir, { recursive: true });
        fs.mkdirSync(cacheDir, { recursive: true });

        const snapshot = createPortfolioFixtureSnapshot();
        const state = createPortfolioFixtureState();

        // Generate synthetic raster images matching every shot's imageKey and aspect ratio.
        // Plant EXIF/GPS metadata in the very first image to verify stripping end-to-end.
        const registeredImages: Array<{ key: string; file: FileRecord }> = [];
        const seenKeys = new Set<string>();
        const palettes: Array<[number, number, number]> = [
          [31, 92, 99],
          [143, 59, 37],
          [46, 86, 137],
          [47, 90, 65],
          [180, 146, 98],
          [72, 74, 82],
        ];
        let idx = 0;
        for (const work of snapshot.works) {
          for (const shot of work.shots) {
            if (seenKeys.has(shot.imageKey)) continue;
            seenKeys.add(shot.imageKey);

            const isFirst = idx === 0;
            const scale = isFirst ? 1 : Math.min(1, 900 / Math.max(shot.width || 900, shot.height || 600));
            const width = isFirst ? 2800 : Math.max(200, Math.round((shot.width || 800) * scale));
            const height = isFirst ? 2100 : Math.max(200, Math.round((shot.height || 600) * scale));
            const [r, g, b] = palettes[idx % palettes.length];
            const imgPath = path.join(mediaDir, `fixture_${idx}_${shot.imageKey}.jpg`);

            let pipe = sharp({
              create: { width, height, channels: 3, background: { r, g, b } },
            });
            if (isFirst) {
              pipe = pipe.withExif({
                IFD0: { Artist: 'CANARY_PRIVATE_EXIF_ARTIST' },
                IFD3: {
                  GPSLatitudeRef: 'N',
                  GPSLatitude: '51/1 45/1 33/1',
                  GPSLongitudeRef: 'E',
                  GPSLongitude: '19/1 27/1 21/1',
                },
              });
            }
            await pipe.jpeg({ quality: 88 }).toFile(imgPath);
            const stat = fs.statSync(imgPath);

            registeredImages.push({
              key: shot.imageKey,
              file: {
                fileId: `fix-${idx}`,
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
                imageDataHash: `fixture-hash-${idx}`,
                pdq: null,
                headTailHash: null,
                xmpDocId: `xmp.did:fixture-${idx}`,
                xmpInstanceId: null,
                stackOrder: null,
                metadataJson: null,
                indexedAt: 1_700_000_000_000,
              },
            });
            idx += 1;
          }
        }

        const payloadPath = path.join(tmpDir, 'payload.json');
        const resultPath = path.join(tmpDir, 'result.json');
        fs.writeFileSync(
          payloadPath,
          JSON.stringify({
            vaultRoot,
            cacheDir,
            layoutsDir: path.join(REPO_ROOT, 'resources', 'layouts'),
            snapshot,
            master: state.master,
            version16x9: {
              ...state.versions[0],
              id: 'fixture-16x9',
              name: 'Fixture Portfolio 16:9',
              settings: { pageFormat: '16:9', background: '#FFFFFF' },
            },
            versionA4: {
              ...state.versions[0],
              id: 'fixture-a4',
              name: 'Fixture Portfolio A4',
              settings: { pageFormat: 'a4-landscape', background: '#F7F6F3' },
            },
            registeredImages,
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
import sharpMod from 'sharp';
import { app, protocol } from 'electron';
import {
  PORTFOLIO_SCHEME,
  PortfolioImageRegistry,
  createElectronPortfolioRenderer,
  exportPortfolioDeckToPdf,
  writePdfAtomic,
} from ${JSON.stringify(path.join(REPO_ROOT, 'src', 'electron', 'portfolio', 'index.ts'))};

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

app.whenReady().then(async () => {
  try {
    const registry = new PortfolioImageRegistry();
    for (const item of payload.registeredImages) {
      registry.registerImageFile(item.key, item.file, payload.cacheDir);
    }

    const res16 = await exportPortfolioDeckToPdf({
      vaultRoot: payload.vaultRoot,
      snapshot: payload.snapshot,
      master: payload.master,
      version: payload.version16x9,
      builtInDir: payload.layoutsDir,
      imageRegistry: registry,
      exportName: 'fixture-16x9',
    });
    if (!res16.ok) throw new Error('16:9 export failed: ' + JSON.stringify(res16));

    const resA4 = await exportPortfolioDeckToPdf({
      vaultRoot: payload.vaultRoot,
      snapshot: payload.snapshot,
      master: payload.master,
      version: payload.versionA4,
      builtInDir: payload.layoutsDir,
      imageRegistry: registry,
      exportName: 'fixture-a4',
    });
    if (!resA4.ok) throw new Error('A4 export failed: ' + JSON.stringify(resA4));

    // Verify network blocking explicitly with a remote image canary.
    const netRenderer = createElectronPortfolioRenderer(registry);
    let blockedRequests: string[] = [];
    try {
      const blockedHtml =
        '<!doctype html><html><body><img src="https://example.invalid/canary.png" alt="x"></body></html>';
      await netRenderer.measureOverflow(blockedHtml, '16:9');
      blockedRequests = netRenderer.getBlockedRequests();
    } finally {
      await netRenderer.dispose();
    }

    // Verify real Chromium DOM fit-check detects an intentionally overflowing slide.
    const overflowRenderer = createElectronPortfolioRenderer(registry);
    let fitCheckDetectedOverflow = false;
    try {
      const overflowHtml = \`<!doctype html><html><head><style>
        .teka-slide { width: 1280px; height: 720px; overflow: hidden; }
        .teka-opener__body { height: 60px; overflow: hidden; font-size: 20px; }
      </style></head><body><section class="teka-slide" data-slide-id="sl_overflow">
        <div class="teka-opener__body">\${'Zażółć gęślą jaźń. '.repeat(60)}</div>
      </section></body></html>\`;
      const ids = await overflowRenderer.measureOverflow(overflowHtml, '16:9');
      fitCheckDetectedOverflow = ids.includes('sl_overflow');
    } finally {
      await overflowRenderer.dispose();
    }

    // Verify failed export preserves prior PDF bytes.
    const sentinelPath = path.join(payload.vaultRoot, '_exports', 'portfolio', 'preserve-test', 'preserve-test.pdf');
    const sentinel = Buffer.from('%PDF-1.7\\nsentinel-preserve\\n%%EOF\\n', 'ascii');
    await writePdfAtomic(sentinelPath, sentinel);
    const failedRes = await exportPortfolioDeckToPdf({
      vaultRoot: payload.vaultRoot,
      snapshot: payload.snapshot,
      master: payload.master,
      version: payload.version16x9,
      builtInDir: payload.layoutsDir,
      imageRegistry: registry,
      outputPath: sentinelPath,
      rendererFactory: () => ({
        measureOverflow: async () => [],
        renderPdf: async () => { throw new Error('boom'); },
        getBlockedRequests: () => [],
        dispose: async () => undefined,
      }),
    });
    const preservedPreviousPdf =
      !failedRes.ok && failedRes.previousExportPreserved && fs.readFileSync(sentinelPath).equals(sentinel);

    // Inspect cached image generated from the first 2800x2100 image with planted EXIF/GPS.
    const cachedFiles = fs.readdirSync(payload.cacheDir).filter((f) => f.endsWith('.jpg'));
    const firstKey = payload.registeredImages[0].key;
    const firstCachedName = cachedFiles.find((f) => f.startsWith(firstKey + '_2400_'));
    if (!firstCachedName) {
      throw new Error('Missing cached 2400px image for ' + firstKey + ' in ' + cachedFiles.join(', '));
    }
    const firstMeta = await sharpMod(path.join(payload.cacheDir, firstCachedName)).metadata();
    const rawFirst = fs.readFileSync(path.join(payload.cacheDir, firstCachedName));
    const cachedImageHasNoExif =
      !firstMeta.exif && !firstMeta.xmp && !rawFirst.includes(Buffer.from('CANARY_PRIVATE_EXIF_ARTIST'));
    const cachedImageMaxEdge = Math.max(firstMeta.width ?? 0, firstMeta.height ?? 0);

    fs.writeFileSync(
      resultPath,
      JSON.stringify({
        pdf16x9Path: res16.outputPath,
        pdfA4Path: resA4.outputPath,
        pageCount16x9: res16.pageCount,
        pageCountA4: resA4.pageCount,
        blockedRequests,
        missingImages16x9: res16.missingImages.length,
        fitCheckDetectedOverflow,
        fitCheckPasses: res16.passes,
        preservedPreviousPdf,
        cachedImageHasNoExif,
        cachedImageMaxEdge,
        warnings16x9: res16.warnings.map((w) => w.kind + ': ' + w.message),
      }),
      'utf8',
    );
    app.exit(0);
  } catch (err) {
    console.error(err);
    app.exit(1);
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
          {
            cwd: REPO_ROOT,
            stdio: 'pipe',
            timeout: 30_000,
          },
        );
        const emittedEntry = fs
          .readdirSync(bundleDir)
          .find((f) => f.startsWith('electron-runner.') && (f.endsWith('.cjs') || f.endsWith('.js')));
        if (!emittedEntry) {
          throw new Error(`No runner entry emitted in ${bundleDir}: ${fs.readdirSync(bundleDir).join(', ')}`);
        }
        const runnerCjsPath = path.join(bundleDir, emittedEntry);
        fs.symlinkSync(
          path.join(REPO_ROOT, 'node_modules'),
          path.join(bundleDir, 'node_modules'),
          'dir',
        );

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
          const e = err as { status?: number; stdout?: Buffer; stderr?: Buffer; message: string };
          throw new Error(
            `Electron runner failed (status=${e.status}):\nSTDOUT (tail):\n${(e.stdout?.toString('utf8') ?? '').slice(-2000)}\nSTDERR:\n${e.stderr?.toString('utf8') ?? ''}`,
            { cause: err },
          );
        }

        const result = JSON.parse(fs.readFileSync(resultPath, 'utf8')) as RunnerResult;

        expect(result.missingImages16x9).toBe(0);
        expect(result.cachedImageHasNoExif).toBe(true);
        expect(result.cachedImageMaxEdge).toBe(2400);
        expect(result.fitCheckDetectedOverflow).toBe(true);
        expect(result.preservedPreviousPdf).toBe(true);
        expect(result.blockedRequests).toContain('https://example.invalid/canary.png');

        // Verify 16:9 PDF page count, exact dimensions (960x540 pt), and selectable Polish text.
        const info16 = parsePdfInfo(result.pdf16x9Path);
        expect(info16.pages).toBe(result.pageCount16x9);
        expect(info16.pages).toBeGreaterThanOrEqual(6);
        expect(Math.abs(info16.widthPt - 960)).toBeLessThanOrEqual(1);
        expect(Math.abs(info16.heightPt - 540)).toBeLessThanOrEqual(1);

        const text16 = extractPdfText(result.pdf16x9Path);
        for (const ch of ['ą', 'ć', 'ę', 'ł', 'ń', 'ó', 'ś', 'ź', 'ż', 'Ą', 'Ć', 'Ę', 'Ł', 'Ń', 'Ó', 'Ś', 'Ź', 'Ż']) {
          expect(text16, `16:9 PDF missing Polish glyph "${ch}"`).toContain(ch);
        }
        expect(text16).toContain('Marcel Broodthaers');
        for (const canary of PORTFOLIO_FIXTURE_CANARY_VALUES) {
          expect(text16).not.toContain(canary);
        }

        // Verify A4 landscape PDF page count and exact dimensions (~841.89 x 595.28 pt).
        const infoA4 = parsePdfInfo(result.pdfA4Path);
        expect(infoA4.pages).toBe(result.pageCountA4);
        expect(Math.abs(infoA4.widthPt - 841.89)).toBeLessThanOrEqual(1.5);
        expect(Math.abs(infoA4.heightPt - 595.28)).toBeLessThanOrEqual(1.5);

        // Save 16:9 fixture PDF into gitignored artifacts/ for owner inspection.
        fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
        fs.copyFileSync(result.pdf16x9Path, FIXTURE_PDF_16X9_ARTIFACT);
        expect(fs.existsSync(FIXTURE_PDF_16X9_ARTIFACT)).toBe(true);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    90_000,
  );
});
