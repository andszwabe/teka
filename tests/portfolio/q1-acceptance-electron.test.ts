import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { classifyRatio, composeDeck } from '../../src/core/portfolio/compose';
import { buildPortfolioSnapshot } from '../../src/core/portfolio/snapshot';
import {
  createVersion,
  loadPortfolio,
  saveMaster,
  saveVersion,
} from '../../src/core/portfolio/store';
import type { Snapshot } from '../../src/core/portfolio/types';
import type { FileRecord } from '../../src/shared/types';
import {
  PORTFOLIO_FIXTURE_CANARY_VALUES,
  createPortfolioFixtureCatalogue,
} from '../fixtures/portfolio';

const REPO_ROOT = process.cwd();
const ELECTRON_BIN = path.join(REPO_ROOT, 'node_modules', '.bin', 'electron');

interface WidthCheckResult {
  width: number;
  height: number;
  format: '16:9' | 'a4-landscape';
  theme: 'light' | 'dark';
  scrollWidth: number;
  innerWidth: number;
  actionsRight: number;
  frameW: number;
  frameH: number;
  stageW: number;
  stageH: number;
}

interface RunnerResult {
  pdfV1Path: string;
  pdfV1RepeatPath: string;
  pdfV2Path: string;
  pageCountV1: number;
  pageCountV2: number;
  missingImagesV1: number;
  missingImagesV2: number;
  blockedRequestsV1: string[];
  blockedRequestsV2: string[];
  deckBytesMatchAfterRestart: boolean;
  htmlBytesMatchAfterRestart: boolean;
  pinnedSurvived: boolean;
  addedShotPresent: boolean;
  overriddenPhotoSuppressed: boolean;
  targetDescriptionSnippet: string;
  otherDescriptionSnippet: string;
  cspConsoleErrors: Array<{ level: number; message: string }>;
  stripImgLoaded: boolean;
  iframeImgRequested: boolean;
  widthChecks: WidthCheckResult[];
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

function rasterizePdfPage(pdfPath: string, pageNum: number, outPrefix: string): string {
  execFileSync('pdftoppm', ['-png', '-r', '72', '-f', String(pageNum), '-l', String(pageNum), pdfPath, outPrefix], {
    stdio: 'pipe',
  });
  const dir = path.dirname(outPrefix);
  const base = path.basename(outPrefix);
  const match = fs.readdirSync(dir).find((f) => f.startsWith(base) && f.endsWith('.png'));
  if (!match) {
    throw new Error(`pdftoppm did not produce a PNG for ${outPrefix} page ${pageNum}`);
  }
  return path.join(dir, match);
}

async function makeSyntheticFile(
  mediaDir: string,
  idx: number,
  key: string,
  rawW: number,
  rawH: number,
  withCanaryExif: boolean,
): Promise<FileRecord> {
  const scale = Math.min(1, 900 / Math.max(rawW || 900, rawH || 600));
  const width = Math.max(200, Math.round((rawW || 800) * scale));
  const height = Math.max(200, Math.round((rawH || 600) * scale));
  const imgPath = path.join(mediaDir, `q1_${idx}_${key}.jpg`);
  const palettes: Array<[number, number, number]> = [
    [31, 92, 99],
    [143, 59, 37],
    [46, 86, 137],
    [47, 90, 65],
    [180, 146, 98],
    [72, 74, 82],
  ];
  const [r, g, b] = palettes[idx % palettes.length];
  let pipe = sharp({ create: { width, height, channels: 3, background: { r, g, b } } });
  if (withCanaryExif) {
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
  return {
    fileId: `q1-${idx}`,
    shotKey: `shot-q1-${idx}`,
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
    imageDataHash: `q1-hash-${idx}`,
    pdq: null,
    headTailHash: null,
    xmpDocId: `xmp.did:q1-${idx}`,
    xmpInstanceId: null,
    stackOrder: null,
    metadataJson: null,
    indexedAt: 1_700_000_000_000,
  };
}

describe('Q1 real Electron acceptance export, visual PDF check, and CSP/responsive UI check', () => {
  it(
    'runs the full acceptance scenario with restart, exports both PDFs deterministically, verifies Polish text and luminance, and checks CSP/layout at 800/1280/1920',
    async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-q1-electron-'));
      try {
        const vaultRoot = path.join(tmpDir, 'vault');
        const cacheDir = path.join(tmpDir, 'cache');
        const mediaDir = path.join(vaultRoot, '2025');
        fs.mkdirSync(mediaDir, { recursive: true });
        fs.mkdirSync(cacheDir, { recursive: true });

        const baseCatalogue = createPortfolioFixtureCatalogue();
        const baseSnapshot = buildPortfolioSnapshot(baseCatalogue);

        // Set up Master + Version 1 (Full portfolio: 16:9, #FFFFFF) + Version 2 (Gallery Dark: a4-landscape, #111111, descriptions off).
        const loaded = loadPortfolio(vaultRoot, { createIfMissing: true });
        saveMaster(vaultRoot, {
          ...loaded.master.data,
          order: baseSnapshot.works.map((w) => w.id),
          intro: {
            heading: 'Marcel Broodthaers',
            body: 'Portfolio 2022–2025. ą ć ę ł ń ó ś ź ż',
            contact: 'studio@example.invalid',
          },
        });
        const v2Created = createVersion(vaultRoot, {
          id: 'gallery-dark',
          name: 'Gallery Dark',
          selection: { mode: 'follow', ids: ['INV-2025-002'] },
          settings: {
            pageFormat: 'a4-landscape',
            background: '#111111',
            showDescription: false,
          },
        });

        // Pick a multi-photo work slide with a description in Version 2.
        const initialMaster = loadPortfolio(vaultRoot).master.data;
        const initialDeckV2 = composeDeck({
          snapshot: baseSnapshot,
          master: initialMaster,
          version: v2Created.data,
        });
        const targetSlide = initialDeckV2.slides.find((s) => {
          if (s.kind !== 'work' || s.images.length < 2) return false;
          const work = baseSnapshot.works.find((w) => w.id === s.sourceId);
          return Boolean(work?.description?.trim());
        });
        if (!targetSlide) {
          throw new Error('Expected a multi-photo work slide with a description in Version 2');
        }
        const targetWork = baseSnapshot.works.find((w) => w.id === targetSlide.sourceId)!;
        const suppressedShotId = targetSlide.images[0].shotId;
        const survivingShotId = targetSlide.images[1].shotId;
        const otherWork = baseSnapshot.works.find(
          (w) =>
            w.id !== targetWork.id &&
            w.id !== 'INV-2025-002' &&
            Boolean(w.description?.trim()) &&
            w.description!.trim().length > 40 &&
            w.shots.some((s) => s.id) &&
            w.shots.every((s) => !s.description?.trim()),
        )!;
        const targetDescriptionSnippet = targetWork.description!.trim().slice(0, 32);
        const otherDescriptionSnippet = otherWork.description!.trim().slice(0, 32);

        // Apply slide override (showDescription: true, pinned) and photo override (showDescription: false).
        saveVersion(
          vaultRoot,
          {
            ...v2Created.data,
            slides: {
              [targetSlide.id]: {
                shots: targetSlide.images.map((i) => i.shotId),
                settings: { showDescription: true },
              },
            },
            shots: {
              [suppressedShotId]: { showDescription: false },
            },
          },
          { expectedRevision: v2Created.revision },
        );

        // Add a new synthetic photo to the target work.
        const addedImageKey = 'img_000000000000a1b2';
        const snapshotWithAdded: Snapshot = {
          ...baseSnapshot,
          works: baseSnapshot.works.map((w) =>
            w.id === targetWork.id
              ? {
                  ...w,
                  shots: [
                    ...w.shots,
                    {
                      id: 'sh_added_q1',
                      order: 99,
                      isCover: false,
                      width: 900,
                      height: 1200,
                      ratio: 0.75,
                      orientation: classifyRatio(0.75),
                      variant: 'detail',
                      title: 'Dodane zdjęcie Q1',
                      description: null,
                      caption: '2025, detail',
                      imageKey: addedImageKey,
                    },
                  ],
                }
              : w,
          ),
        };

        // Generate synthetic raster images for every shot including sh_added_q1.
        const registeredImages: Array<{ key: string; file: FileRecord }> = [];
        const seenKeys = new Set<string>();
        let idx = 0;
        for (const work of snapshotWithAdded.works) {
          for (const shot of work.shots) {
            if (seenKeys.has(shot.imageKey)) continue;
            seenKeys.add(shot.imageKey);
            const file = await makeSyntheticFile(
              mediaDir,
              idx,
              shot.imageKey,
              shot.width || 800,
              shot.height || 600,
              idx === 0,
            );
            registeredImages.push({ key: shot.imageKey, file });
            idx += 1;
          }
        }

        const indexHtml = fs.readFileSync(path.join(REPO_ROOT, 'src/renderer/index.html'), 'utf8');
        const parentCsp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(indexHtml)?.[1];
        if (!parentCsp) throw new Error('Could not extract CSP from src/renderer/index.html');

        const cssBundle = ['tokens.css', 'category-tabs.css', 'topbar.css', 'portfolio.css']
          .map((name) => fs.readFileSync(path.join(REPO_ROOT, 'src/renderer/styles', name), 'utf8'))
          .join('\n');

        const harnessHtmlPath = path.join(tmpDir, 'portfolio-harness.html');
        fs.writeFileSync(
          harnessHtmlPath,
          `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${parentCsp}" />
    <style>
      *, *::before, *::after { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; font-family: sans-serif; }
      ${cssBundle}
      .shell { display: flex; flex-direction: column; width: 100vw; height: 100vh; min-width: 0; min-height: 0; }
      .flex-1 { flex: 1 1 0; }
      .min-w-0 { min-width: 0; }
      .min-h-0 { min-height: 0; }
      .w-full { width: 100%; }
      .h-full { height: 100%; }
      .flex { display: flex; }
      .items-center { align-items: center; }
      .justify-center { justify-content: center; }
      .overflow-hidden { overflow: hidden; }
    </style>
  </head>
  <body>
    <div class="shell teka-portfolio" data-testid="portfolio-shell">
      <div class="teka-portfolio-tabbar">
        <div class="teka-portfolio-tabs-group">
          <div class="category-folder-tabs teka-portfolio-tablist" role="tablist">
            <button type="button" class="category-tab-btn teka-portfolio-tab">Master</button>
            <button type="button" class="category-tab-btn teka-portfolio-tab active">Full portfolio</button>
            <button type="button" class="category-tab-btn teka-portfolio-tab">A very long portfolio version name for truncation checking</button>
          </div>
          <button type="button">+</button>
        </div>
        <div class="teka-portfolio-tabbar-actions" id="tabbar-actions">
          <button type="button">Layouts</button>
          <button type="button" id="export-btn">Export PDF</button>
        </div>
      </div>
      <div class="teka-portfolio-workspace">
        <div class="teka-portfolio-strip">
          <img id="strip-img" src="teka-portfolio://img/${registeredImages[0].key}?size=preview&from=strip" alt="" style="width:100%;height:auto;display:block;border:1px solid var(--border-hairline)" />
        </div>
        <div class="teka-portfolio-stage">
          <div id="preview-stage" class="flex-1 min-w-0 w-full flex items-center justify-center">
            <div id="preview-box" class="overflow-hidden teka-portfolio-slide-frame">
              <iframe id="preview-frame" sandbox="" tabindex="-1" style="border:0;transform-origin:top left;pointer-events:none"></iframe>
            </div>
          </div>
        </div>
        <aside class="teka-portfolio-settings">
          <div>Version</div>
          <div class="flex items-center gap-2">
            <button type="button" class="teka-portfolio-swatch" aria-pressed="true" style="width:20px;height:20px;border-radius:9999px;background:#FFFFFF;border:1px solid var(--border-strong)"></button>
          </div>
        </aside>
      </div>
    </div>
  </body>
</html>`,
          'utf8',
        );

        const payloadPath = path.join(tmpDir, 'payload.json');
        const resultPath = path.join(tmpDir, 'result.json');
        fs.writeFileSync(
          payloadPath,
          JSON.stringify({
            vaultRoot,
            cacheDir,
            layoutsDir: path.join(REPO_ROOT, 'resources', 'layouts'),
            snapshot: snapshotWithAdded,
            registeredImages,
            targetSlideId: targetSlide.id,
            suppressedShotId,
            survivingShotId,
            targetDescriptionSnippet,
            otherDescriptionSnippet,
            harnessHtmlPath,
          }),
          'utf8',
        );

        const runnerTsPath = path.join(tmpDir, 'q1-electron-runner.ts');
        const bundleDir = path.join(tmpDir, 'bundle');
        fs.writeFileSync(
          runnerTsPath,
          `
import fs from 'node:fs';
import { BrowserWindow, app, protocol } from 'electron';
import { composeDeck } from ${JSON.stringify(path.join(REPO_ROOT, 'src', 'core', 'portfolio', 'compose.ts'))};
import { renderDeck } from ${JSON.stringify(path.join(REPO_ROOT, 'src', 'core', 'layouts', 'renderer.ts'))};
import { loadPortfolio } from ${JSON.stringify(path.join(REPO_ROOT, 'src', 'core', 'portfolio', 'store.ts'))};
import {
  PORTFOLIO_SCHEME,
  PortfolioImageRegistry,
  exportPortfolioDeckToPdf,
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

    // Register scheme on default session for the real UI harness CSP check.
    const requestedUrls: string[] = [];
    protocol.handle(PORTFOLIO_SCHEME, (request) => {
      requestedUrls.push(request.url);
      return registry.handleProtocolRequest(request);
    });

    // Reload from disk ("restart") twice and verify byte-identical Deck and HTML.
    const stateA = loadPortfolio(payload.vaultRoot);
    const v1A = stateA.versions.find((v: any) => v.data.id === 'full-portfolio')!.data;
    const v2A = stateA.versions.find((v: any) => v.data.id === 'gallery-dark')!.data;
    const deckV1A = composeDeck({ snapshot: payload.snapshot, master: stateA.master.data, version: v1A });
    const deckV2A = composeDeck({ snapshot: payload.snapshot, master: stateA.master.data, version: v2A });
    const htmlV1A = renderDeck(deckV1A, { mode: 'export', fontMode: 'inline', builtInDir: payload.layoutsDir }).html;

    const stateB = loadPortfolio(payload.vaultRoot);
    const v1B = stateB.versions.find((v: any) => v.data.id === 'full-portfolio')!.data;
    const deckV1B = composeDeck({ snapshot: payload.snapshot, master: stateB.master.data, version: v1B });
    const htmlV1B = renderDeck(deckV1B, { mode: 'export', fontMode: 'inline', builtInDir: payload.layoutsDir }).html;

    const deckBytesMatchAfterRestart =
      Buffer.from(JSON.stringify(deckV1A), 'utf8').equals(Buffer.from(JSON.stringify(deckV1B), 'utf8'));
    const htmlBytesMatchAfterRestart =
      Buffer.from(htmlV1A, 'utf8').equals(Buffer.from(htmlV1B, 'utf8'));

    const pinned = deckV2A.slides.find((s: any) => s.id === payload.targetSlideId);
    const pinnedSurvived = Boolean(pinned && pinned.pinned && pinned.theme.background === '#111111');
    const allShotsV2 = deckV2A.slides.flatMap((s: any) => s.images.map((i: any) => i.shotId));
    const addedShotPresent = allShotsV2.includes('sh_added_q1');
    const suppressedImg = pinned?.images.find((i: any) => i.shotId === payload.suppressedShotId);
    const survivingImg = pinned?.images.find((i: any) => i.shotId === payload.survivingShotId);
    const overriddenPhotoSuppressed =
      suppressedImg?.showDescription === false &&
      suppressedImg?.description === undefined &&
      survivingImg?.showDescription === true;

    // Export V1, repeat V1, and export V2 through real Electron printToPDF.
    const resV1 = await exportPortfolioDeckToPdf({
      vaultRoot: payload.vaultRoot,
      snapshot: payload.snapshot,
      master: stateA.master.data,
      version: v1A,
      builtInDir: payload.layoutsDir,
      imageRegistry: registry,
    });
    if (!resV1.ok) throw new Error('V1 export failed: ' + JSON.stringify(resV1));
    // The repeat replaces the same file, so the first result is set aside to compare them.
    const firstV1Path = resV1.outputPath + '.first.pdf';
    fs.copyFileSync(resV1.outputPath, firstV1Path);

    const resV1Repeat = await exportPortfolioDeckToPdf({
      vaultRoot: payload.vaultRoot,
      snapshot: payload.snapshot,
      master: stateA.master.data,
      version: v1A,
      builtInDir: payload.layoutsDir,
      imageRegistry: registry,
    });
    if (!resV1Repeat.ok) throw new Error('V1 repeat export failed: ' + JSON.stringify(resV1Repeat));

    const resV2 = await exportPortfolioDeckToPdf({
      vaultRoot: payload.vaultRoot,
      snapshot: payload.snapshot,
      master: stateA.master.data,
      version: v2A,
      builtInDir: payload.layoutsDir,
      imageRegistry: registry,
    });
    if (!resV2.ok) throw new Error('V2 export failed: ' + JSON.stringify(resV2));

    // Real Electron BrowserWindow CSP + sandboxed srcdoc preview + 800/1280/1920 geometry check.
    const firstSlide = deckV1A.slides[0];
    const resolvedPreviewDeck = registry.resolveDeckImageSources(deckV1A, 'preview').deck;
    const previewHtml = renderDeck(resolvedPreviewDeck, {
      mode: 'export',
      fontMode: 'inline',
      builtInDir: payload.layoutsDir,
    }).html;
    const singleSlideStyle =
      '<style>.teka-slide:not([data-slide-id=' + JSON.stringify(firstSlide.id) + ']){display:none!important}body{overflow:hidden}</style>';
    const srcdoc = previewHtml.replace('</head>', () => singleSlideStyle + '</head>');

    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 800,
      useContentSize: true,
      enableLargerThanScreen: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const cspConsoleErrors: Array<{ level: number; message: string }> = [];
    win.webContents.on('console-message', (ev: any) => {
      if (ev.level === 'error' || ev.level >= 2) {
        cspConsoleErrors.push({ level: ev.level, message: String(ev.message) });
      }
    });
    await win.loadFile(payload.harnessHtmlPath);
    await win.webContents.executeJavaScript(
      'document.getElementById("preview-frame").srcdoc = ' + JSON.stringify(srcdoc) + '; true;',
    );
    await new Promise((r) => setTimeout(r, 700));

    const stripImgLoaded = await win.webContents.executeJavaScript(
      '(() => { const s = document.getElementById("strip-img"); return Boolean(s && s.complete && s.naturalWidth > 0); })()',
    );

    const viewports = [
      { width: 800, height: 600 },
      { width: 1280, height: 800 },
      { width: 1920, height: 1080 },
    ];
    const widthChecks: any[] = [];
    for (const vp of viewports) {
      win.setContentSize(vp.width, vp.height);
      for (const theme of ['light', 'dark']) {
        for (const format of ['16:9', 'a4-landscape']) {
          const pageW = format === 'a4-landscape' ? 1122 : 1280;
          const pageH = format === 'a4-landscape' ? 793 : 720;
          const metrics = await win.webContents.executeJavaScript(\`
            (async () => {
              document.documentElement.dataset.theme = \${JSON.stringify(theme)};
              void document.body.offsetHeight;
              await new Promise((r) => setTimeout(r, 30));
              const stage = document.getElementById('preview-stage');
              const box = document.getElementById('preview-box');
              const frame = document.getElementById('preview-frame');
              const actions = document.getElementById('tabbar-actions');
              const stageRect = stage.getBoundingClientRect();
              const scaleW = stageRect.width / \${pageW};
              const scale = stageRect.height > 0 ? Math.min(scaleW, stageRect.height / \${pageH}) : scaleW;
              const bw = Math.floor(\${pageW} * scale);
              const bh = Math.floor(\${pageH} * scale);
              box.style.width = bw + 'px';
              box.style.height = bh + 'px';
              frame.style.width = \${pageW} + 'px';
              frame.style.height = \${pageH} + 'px';
              frame.style.transform = 'scale(' + scale + ')';
              void document.body.offsetHeight;
              const boxRect = box.getBoundingClientRect();
              const actionsRect = actions.getBoundingClientRect();
              return {
                width: \${vp.width},
                height: \${vp.height},
                format: \${JSON.stringify(format)},
                theme: \${JSON.stringify(theme)},
                scrollWidth: document.documentElement.scrollWidth,
                innerWidth: window.innerWidth,
                actionsRight: Math.round(actionsRect.right * 10) / 10,
                frameW: Math.round(boxRect.width * 10) / 10,
                frameH: Math.round(boxRect.height * 10) / 10,
                stageW: Math.round(stageRect.width * 10) / 10,
                stageH: Math.round(stageRect.height * 10) / 10,
              };
            })()
          \`);
          widthChecks.push(metrics);
        }
      }
    }
    win.destroy();

    const iframeImgRequested = requestedUrls.some((u) => !u.includes('from=strip') && u.includes('/img/'));

    fs.writeFileSync(
      resultPath,
      JSON.stringify({
        pdfV1Path: firstV1Path,
        pdfV1RepeatPath: resV1Repeat.outputPath,
        pdfV2Path: resV2.outputPath,
        pageCountV1: resV1.pageCount,
        pageCountV2: resV2.pageCount,
        missingImagesV1: resV1.missingImages.length,
        missingImagesV2: resV2.missingImages.length,
        blockedRequestsV1: resV1.blockedRequests,
        blockedRequestsV2: resV2.blockedRequests,
        deckBytesMatchAfterRestart,
        htmlBytesMatchAfterRestart,
        pinnedSurvived,
        addedShotPresent,
        overriddenPhotoSuppressed,
        targetDescriptionSnippet: payload.targetDescriptionSnippet,
        otherDescriptionSnippet: payload.otherDescriptionSnippet,
        cspConsoleErrors,
        stripImgLoaded,
        iframeImgRequested,
        widthChecks,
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
          { cwd: REPO_ROOT, stdio: 'pipe', timeout: 30_000 },
        );
        const emittedEntry = fs
          .readdirSync(bundleDir)
          .find((f) => f.startsWith('q1-electron-runner.') && (f.endsWith('.cjs') || f.endsWith('.js')));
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
              '--server-args=-screen 0 1920x1080x24',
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
            timeout: 60_000,
          });
        } catch (err) {
          const e = err as { status?: number; stdout?: Buffer; stderr?: Buffer };
          throw new Error(
            `Q1 Electron runner failed (status=${e.status}):\nSTDOUT:\n${(e.stdout?.toString('utf8') ?? '').slice(-2000)}\nSTDERR:\n${e.stderr?.toString('utf8') ?? ''}`,
            { cause: err },
          );
        }

        const result = JSON.parse(fs.readFileSync(resultPath, 'utf8')) as RunnerResult;

        expect(result.deckBytesMatchAfterRestart).toBe(true);
        expect(result.htmlBytesMatchAfterRestart).toBe(true);
        expect(result.pinnedSurvived).toBe(true);
        expect(result.addedShotPresent).toBe(true);
        expect(result.overriddenPhotoSuppressed).toBe(true);
        expect(result.missingImagesV1).toBe(0);
        expect(result.missingImagesV2).toBe(0);
        expect(result.blockedRequestsV1).toEqual([]);
        expect(result.blockedRequestsV2).toEqual([]);

        // Verify V1 (16:9, #FFFFFF) PDF dimensions, page count, Polish text, and zero canaries.
        const infoV1 = parsePdfInfo(result.pdfV1Path);
        expect(infoV1.pages).toBe(result.pageCountV1);
        expect(Math.abs(infoV1.widthPt - 960)).toBeLessThanOrEqual(1);
        expect(Math.abs(infoV1.heightPt - 540)).toBeLessThanOrEqual(1);

        const textV1 = extractPdfText(result.pdfV1Path);
        for (const ch of ['ą', 'ć', 'ę', 'ł', 'ń', 'ó', 'ś', 'ź', 'ż', 'Ą', 'Ć', 'Ę', 'Ł', 'Ń', 'Ó', 'Ś', 'Ź', 'Ż']) {
          expect(textV1, `V1 PDF missing Polish glyph "${ch}"`).toContain(ch);
        }
        expect(textV1).toContain(result.otherDescriptionSnippet);
        for (const canary of PORTFOLIO_FIXTURE_CANARY_VALUES) {
          expect(textV1).not.toContain(canary);
        }

        // Verify V2 (A4 landscape, #111111) PDF dimensions, page count, and description override semantics.
        const infoV2 = parsePdfInfo(result.pdfV2Path);
        expect(infoV2.pages).toBe(result.pageCountV2);
        expect(Math.abs(infoV2.widthPt - 841.89)).toBeLessThanOrEqual(1.5);
        expect(Math.abs(infoV2.heightPt - 595.28)).toBeLessThanOrEqual(1.5);

        const textV2 = extractPdfText(result.pdfV2Path);
        expect(textV2).not.toContain(result.otherDescriptionSnippet);
        for (const canary of PORTFOLIO_FIXTURE_CANARY_VALUES) {
          expect(textV2).not.toContain(canary);
        }

        // Visual comparison via pdftoppm + sharp: V1 light background, V2 dark background, V1 repeat pixel-identical.
        const imgV1 = rasterizePdfPage(result.pdfV1Path, 1, path.join(tmpDir, 'v1-p1'));
        const imgV1Repeat = rasterizePdfPage(result.pdfV1RepeatPath, 1, path.join(tmpDir, 'v1r-p1'));
        const imgV2 = rasterizePdfPage(result.pdfV2Path, 1, path.join(tmpDir, 'v2-p1'));

        const statsV1 = await sharp(imgV1).stats();
        const statsV2 = await sharp(imgV2).stats();
        const meanV1 = (statsV1.channels[0].mean + statsV1.channels[1].mean + statsV1.channels[2].mean) / 3;
        const meanV2 = (statsV2.channels[0].mean + statsV2.channels[1].mean + statsV2.channels[2].mean) / 3;
        expect(meanV1, 'Version 1 (#FFFFFF) should render light').toBeGreaterThan(220);
        expect(meanV2, 'Version 2 (#111111) should render dark').toBeLessThan(45);

        const rawV1 = await sharp(imgV1).raw().toBuffer();
        const rawV1Repeat = await sharp(imgV1Repeat).raw().toBuffer();
        expect(rawV1.length).toBe(rawV1Repeat.length);
        let maxPixelDiff = 0;
        for (let i = 0; i < rawV1.length; i += 1) {
          const diff = Math.abs(rawV1[i] - rawV1Repeat[i]);
          if (diff > maxPixelDiff) maxPixelDiff = diff;
        }
        expect(maxPixelDiff, 'Repeated export of identical input must render identically').toBe(0);

        // Verify real Electron CSP, strip/iframe teka-portfolio:// image loading, and 800/1280/1920 layouts.
        expect(result.cspConsoleErrors).toEqual([]);
        expect(result.stripImgLoaded).toBe(true);
        expect(result.iframeImgRequested).toBe(true);
        expect(result.widthChecks).toHaveLength(12);
        for (const check of result.widthChecks) {
          const label = `${check.width}x${check.height} ${check.format} ${check.theme}`;
          expect(check.scrollWidth, `${label} horizontal overflow`).toBeLessThanOrEqual(check.innerWidth);
          expect(check.actionsRight, `${label} tabbar actions clipped`).toBeLessThanOrEqual(check.innerWidth);
          expect(check.frameW, `${label} preview frame width`).toBeLessThanOrEqual(check.stageW + 1);
          expect(check.frameH, `${label} preview frame height`).toBeLessThanOrEqual(check.stageH + 1);
        }
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});
