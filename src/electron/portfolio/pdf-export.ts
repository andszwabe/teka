import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, session, type PrintToPDFOptions, type Session } from 'electron';
import type { LoadedLayout } from '../../core/layouts/types';
import { slugifyVersionId } from '../../core/portfolio/ids';
import type {
  Deck,
  DeckWarning,
  FitCheckHint,
  LayoutRole,
  Master,
  PageFormat,
  SlideId,
  Snapshot,
  Version,
  VersionId,
} from '../../core/portfolio/types';
import {
  FIT_CHECK_GEOMETRY_SCRIPT,
  evaluateDeckGeometry,
  parseSlideGeometrySnapshots,
  runFitCheck,
  type SlideFitMeasurement,
} from './fit-check';
import {
  PORTFOLIO_SCHEME,
  isPathStrictlyInside,
  type PortfolioImageRegistry,
  type PortfolioMissingImageWarning,
} from './images';

const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');
export const FAILED_EXPORT_MESSAGE = "Couldn't create the PDF. Your previous export is unchanged.";

export function pageDimensionsCssPx(format: PageFormat): { width: number; height: number } {
  if (format === 'a4-landscape') {
    return { width: 1122, height: 793 };
  }
  return { width: 1280, height: 720 };
}

/**
 * Builds Chromium `printToPDF` options for landscape portfolio pages.
 * Uses `landscape: false` with explicit landscape `pageSize` (width > height in inches)
 * and `preferCSSPageSize: true` so Chromium preserves landscape dimensions instead of flipping.
 */
export function buildPrintToPdfOptions(format: PageFormat): PrintToPDFOptions {
  const pageSize =
    format === 'a4-landscape'
      ? { width: 297 / 25.4, height: 210 / 25.4 }
      : { width: 1280 / 96, height: 720 / 96 };

  return {
    landscape: false,
    printBackground: true,
    displayHeaderFooter: false,
    preferCSSPageSize: true,
    pageSize,
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
  };
}

export interface ResolveExportPathOptions {
  exportName?: string;
  outputPath?: string;
}

/**
 * Resolves and validates the PDF export destination inside `<vault>/_exports/portfolio/<slug>/<slug>.pdf`.
 * Rejects traversal, null bytes, non-`.pdf` files, and any explicit path inside the vault outside `_exports/`.
 */
export function resolvePortfolioExportPath(
  vaultRoot: string,
  versionId: VersionId,
  options: ResolveExportPathOptions = {},
): string {
  const resolvedVault = path.resolve(vaultRoot);
  const exportsRoot = path.join(resolvedVault, '_exports');
  const portfolioExportsRoot = path.join(exportsRoot, 'portfolio');

  if (options.outputPath !== undefined) {
    const raw = options.outputPath;
    if (typeof raw !== 'string' || raw.trim().length === 0 || raw.includes('\0')) {
      throw new Error('The chosen PDF destination path is not valid.');
    }
    const candidate = path.resolve(raw);
    if (path.extname(candidate).toLowerCase() !== '.pdf') {
      throw new Error('Portfolio exports must be saved as a .pdf file.');
    }
    const insideVault =
      candidate === resolvedVault || isPathStrictlyInside(resolvedVault, candidate);
    if (insideVault && !isPathStrictlyInside(exportsRoot, candidate)) {
      throw new Error(
        'To protect your originals and vault data, portfolio PDFs inside a vault must be saved under _exports/.',
      );
    }
    return candidate;
  }

  const rawName = options.exportName?.trim() || versionId;
  if (rawName.includes('\0')) {
    throw new Error('The export name is not valid.');
  }
  const slug = slugifyVersionId(rawName);
  const target = path.join(portfolioExportsRoot, slug, `${slug}.pdf`);
  if (!isPathStrictlyInside(portfolioExportsRoot, target)) {
    throw new Error('The export path escapes the portfolio exports folder.');
  }
  return target;
}

/**
 * Writes PDF bytes to a hidden temporary file in the destination folder, fsyncs, and
 * atomically renames into place. On any error, deletes the temp file and leaves any
 * existing file at `outputPath` untouched.
 */
export async function writePdfAtomic(outputPath: string, pdfBytes: Buffer): Promise<void> {
  if (!Buffer.isBuffer(pdfBytes) || pdfBytes.byteLength < PDF_MAGIC.byteLength) {
    throw new Error('Generated PDF data is empty or incomplete.');
  }
  if (!pdfBytes.subarray(0, PDF_MAGIC.byteLength).equals(PDF_MAGIC)) {
    throw new Error('Generated output is not a valid PDF file.');
  }

  const resolvedPath = path.resolve(outputPath);
  const dir = path.dirname(resolvedPath);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(resolvedPath)}.${process.pid}.${crypto.randomUUID()}.tmp`,
  );

  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(tmpPath, 'w');
    await handle.writeFile(pdfBytes);
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.promises.rename(tmpPath, resolvedPath);
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => undefined);
    }
    await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export interface PortfolioElectronRenderer {
  measureOverflow(html: string, format: PageFormat): Promise<SlideId[]>;
  measureFit?(html: string, format: PageFormat): Promise<SlideFitMeasurement[]>;
  renderPdf(html: string, format: PageFormat): Promise<Buffer>;
  getBlockedRequests(): string[];
  dispose(): Promise<void>;
}

function isAllowedRenderUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return lower.startsWith(`${PORTFOLIO_SCHEME}://`) || lower.startsWith('data:');
}

const WAIT_READY_SCRIPT = `
(async () => {
  try {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
  } catch {}
  const imgs = Array.from(document.querySelectorAll('img'));
  await Promise.all(
    imgs.map(async (img) => {
      if (!img.complete) {
        await new Promise((resolve) => {
          const done = () => resolve();
          img.addEventListener('load', done, { once: true });
          img.addEventListener('error', done, { once: true });
          setTimeout(done, 8000);
        });
      }
      if (typeof img.decode === 'function') {
        await img.decode().catch(() => {});
      }
    }),
  );
  // Hidden (unmapped) Chromium windows may not tick requestAnimationFrame; flush layout and settle.
  void document.body?.offsetHeight;
  await new Promise((r) => setTimeout(r, 25));
  return true;
})()
`;

const PORTFOLIO_RENDER_PARTITION = 'teka-portfolio-render';

let sharedRenderSession: Session | null = null;
let activeRegistry: PortfolioImageRegistry | null = null;
let activeBlockedRequests: string[] | null = null;

function ensureSharedRenderSession(
  registry: PortfolioImageRegistry,
  blockedRequests: string[],
): Session {
  activeRegistry = registry;
  activeBlockedRequests = blockedRequests;

  if (sharedRenderSession) return sharedRenderSession;
  const ses = session.fromPartition(PORTFOLIO_RENDER_PARTITION, { cache: false });

  ses.protocol.handle(PORTFOLIO_SCHEME, (request) => {
    if (!activeRegistry) {
      return new Response('Portfolio renderer not active', { status: 404 });
    }
    return activeRegistry.handleProtocolRequest(request);
  });

  ses.webRequest.onBeforeRequest((details, callback) => {
    if (isAllowedRenderUrl(details.url)) {
      callback({ cancel: false });
      return;
    }
    activeBlockedRequests?.push(details.url);
    callback({ cancel: true });
  });

  ses.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  ses.setPermissionCheckHandler(() => false);

  sharedRenderSession = ses;
  return ses;
}

/**
 * Creates an isolated, network-blocked hidden Chromium renderer for Portfolio fit-checking
 * and PDF printing. Allows only `teka-portfolio://` and `data:` URLs.
 * Reuses one ephemeral in-memory partition so repeated exports never leak Chromium sessions.
 */
export function createElectronPortfolioRenderer(
  registry: PortfolioImageRegistry,
): PortfolioElectronRenderer {
  const blockedRequests: string[] = [];
  let win: BrowserWindow | null = null;
  let currentToken: string | null = null;
  let currentHtml: string | null = null;
  let currentFormat: PageFormat | null = null;
  let disposed = false;

  const ensureWindow = (format: PageFormat): BrowserWindow => {
    const dims = pageDimensionsCssPx(format);
    if (win && !win.isDestroyed()) {
      if (currentFormat !== format) {
        win.setContentSize(dims.width, dims.height);
        currentFormat = format;
      }
      return win;
    }

    const ses = ensureSharedRenderSession(registry, blockedRequests);
    const created = new BrowserWindow({
      show: false,
      width: dims.width,
      height: dims.height,
      useContentSize: true,
      enableLargerThanScreen: true,
      backgroundColor: '#FFFFFF',
      webPreferences: {
        session: ses,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });

    created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    created.webContents.on('will-navigate', (event, targetUrl) => {
      if (!targetUrl.startsWith(`${PORTFOLIO_SCHEME}://doc/`)) {
        event.preventDefault();
        blockedRequests.push(targetUrl);
      }
    });

    win = created;
    currentFormat = format;
    return created;
  };

  const loadHtml = async (html: string, format: PageFormat): Promise<BrowserWindow> => {
    if (disposed) {
      throw new Error('Portfolio renderer has already been disposed.');
    }
    const browserWin = ensureWindow(format);
    if (currentHtml === html && currentToken !== null) {
      return browserWin;
    }

    const prevToken = currentToken;
    const token = registry.registerHtmlDocument(html);
    currentToken = token;
    currentHtml = html;
    if (prevToken) {
      registry.unregisterHtmlDocument(prevToken);
    }

    const url = registry.buildDocumentUrl(token);
    await browserWin.loadURL(url);
    await browserWin.webContents.executeJavaScript(WAIT_READY_SCRIPT, true);
    return browserWin;
  };

  const measureFit = async (html: string, format: PageFormat): Promise<SlideFitMeasurement[]> => {
    const browserWin = await loadHtml(html, format);
    const result: unknown = await browserWin.webContents.executeJavaScript(
      FIT_CHECK_GEOMETRY_SCRIPT,
      true,
    );
    return evaluateDeckGeometry(parseSlideGeometrySnapshots(result), format);
  };

  return {
    measureFit,

    async measureOverflow(html: string, format: PageFormat): Promise<SlideId[]> {
      const measurements = await measureFit(html, format);
      return measurements.filter((m) => m.violations.length > 0).map((m) => m.slideId);
    },

    async renderPdf(html: string, format: PageFormat): Promise<Buffer> {
      const browserWin = await loadHtml(html, format);
      await browserWin.webContents.executeJavaScript(WAIT_READY_SCRIPT, true);
      const pdfBytes = await browserWin.webContents.printToPDF(buildPrintToPdfOptions(format));
      return Buffer.from(pdfBytes);
    },

    getBlockedRequests(): string[] {
      return [...blockedRequests];
    },

    async dispose(): Promise<void> {
      disposed = true;
      if (currentToken) {
        registry.unregisterHtmlDocument(currentToken);
        currentToken = null;
      }
      currentHtml = null;
      if (win && !win.isDestroyed()) {
        win.destroy();
      }
      win = null;
      if (activeBlockedRequests === blockedRequests) {
        activeBlockedRequests = null;
      }
    },
  };
}

export interface ExportPortfolioDeckToPdfParams {
  vaultRoot: string;
  snapshot: Snapshot;
  master: Master;
  version: Version;
  builtInLayouts?: Readonly<Record<LayoutRole, LoadedLayout>>;
  customLayouts?: readonly LoadedLayout[];
  builtInDir?: string;
  imageRegistry: PortfolioImageRegistry;
  rendererFactory?: () => PortfolioElectronRenderer;
  exportName?: string;
  outputPath?: string;
  initialFitHints?: readonly FitCheckHint[];
}

export type ExportPortfolioDeckToPdfResult =
  | {
      ok: true;
      outputPath: string;
      pageCount: number;
      format: PageFormat;
      warnings: DeckWarning[];
      missingImages: PortfolioMissingImageWarning[];
      fitHints: FitCheckHint[];
      passes: number;
      blockedRequests: string[];
    }
  | {
      ok: false;
      code: 'EXPORT_FAILED' | 'INVALID_PATH';
      message: string;
      detail?: string;
      previousExportPreserved: boolean;
      blockedRequests: string[];
    };

/**
 * Full end-to-end PDF export pipeline:
 *   1. Validates export destination inside `_exports/portfolio/<slug>/<slug>.pdf`.
 *   2. Prepares metadata-free cached web images (2400px max edge).
 *   3. Runs hidden Chromium fit-check (up to 2 passes) with all network requests blocked.
 *   4. Prints via `webContents.printToPDF` with exact A4 landscape or 16:9 size.
 *   5. Atomically swaps the completed PDF into place, preserving any prior export on failure.
 */
export async function exportPortfolioDeckToPdf(
  params: ExportPortfolioDeckToPdfParams,
): Promise<ExportPortfolioDeckToPdfResult> {
  let outputPath: string;
  try {
    outputPath = resolvePortfolioExportPath(params.vaultRoot, params.version.id, {
      exportName: params.exportName,
      outputPath: params.outputPath,
    });
  } catch (err) {
    return {
      ok: false,
      code: 'INVALID_PATH',
      message: err instanceof Error ? err.message : 'The PDF destination path is not valid.',
      previousExportPreserved: false,
      blockedRequests: [],
    };
  }

  const hadPrevious = fs.existsSync(outputPath);
  const renderer = params.rendererFactory
    ? params.rendererFactory()
    : createElectronPortfolioRenderer(params.imageRegistry);

  try {
    const fitResult = await runFitCheck({
      snapshot: params.snapshot,
      master: params.master,
      version: params.version,
      builtInLayouts: params.builtInLayouts,
      customLayouts: params.customLayouts,
      builtInDir: params.builtInDir,
      mode: 'export',
      fontMode: 'inline',
      initialFitHints: params.initialFitHints,
      resolveImages: (deck) => params.imageRegistry.prepareDeckImages(deck, 'export'),
      measureOverflow: (html, deck) => renderer.measureOverflow(html, deck.format),
      ...(renderer.measureFit
        ? { measureFit: (html: string, deck: Deck) => renderer.measureFit!(html, deck.format) }
        : {}),
    });

    const pdfBytes = await renderer.renderPdf(fitResult.rendered.html, fitResult.deck.format);
    await writePdfAtomic(outputPath, pdfBytes);

    return {
      ok: true,
      outputPath,
      pageCount: fitResult.deck.slides.length,
      format: fitResult.deck.format,
      warnings: fitResult.rendered.warnings,
      missingImages: fitResult.missingImages,
      fitHints: fitResult.fitHints,
      passes: fitResult.passes,
      blockedRequests: renderer.getBlockedRequests(),
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: 'EXPORT_FAILED',
      message: hadPrevious
        ? FAILED_EXPORT_MESSAGE
        : "Couldn't create the PDF. Check the error details and try again.",
      detail,
      previousExportPreserved: hadPrevious,
      blockedRequests: renderer.getBlockedRequests(),
    };
  } finally {
    await renderer.dispose();
  }
}
