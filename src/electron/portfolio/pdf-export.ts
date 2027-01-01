import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, session, type PrintToPDFOptions, type Session } from 'electron';
import type { RenderFont } from '../../core/fonts/font-store';
import type { LoadedLayout } from '../../core/layouts/types';
import { isValidVersionId } from '../../core/portfolio/ids';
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
import { ensureDirInVault, VaultLinkError } from '../../core/vault/root-guard';
import {
  FIT_CHECK_GEOMETRY_SCRIPT,
  evaluateDeckGeometry,
  parseSlideGeometrySnapshots,
  runFitCheck,
  type SlideFitMeasurement,
} from './fit-check';
import {
  PORTFOLIO_SCHEME,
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

/** The export folder cannot be used safely; nothing was written. The message is shown as it is. */
export class PortfolioExportRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PortfolioExportRefusedError';
  }
}

/** `<vault>/_exports/portfolio/<version id>/<version id>.pdf`: the only place a portfolio PDF goes. */
export function resolvePortfolioExportPath(vaultRoot: string, versionId: VersionId): string {
  if (!isValidVersionId(versionId)) {
    throw new PortfolioExportRefusedError(
      'TEKA could not name the PDF for this version, so nothing was saved. Duplicate the version and export the copy.',
    );
  }
  return path.join(
    path.resolve(vaultRoot),
    '_exports',
    'portfolio',
    versionId,
    `${versionId}.pdf`,
  );
}

/**
 * Refuses a vault that cannot be written, and a link or stray file standing where an export
 * folder belongs, so a PDF can never land outside the vault. Folders not there yet are fine.
 */
export function assertPortfolioExportFolderSafe(vaultRoot: string, outputPath: string): void {
  const root = path.resolve(vaultRoot);
  const assertCanWrite = (dir: string): void => {
    try {
      fs.accessSync(dir, fs.constants.W_OK);
    } catch {
      throw new PortfolioExportRefusedError(
        'TEKA cannot save into your vault folder, so the PDF was not created. Check that the folder is available and allows changes, then try again.',
      );
    }
  };

  assertCanWrite(root);
  let current = root;
  for (const part of path.relative(root, path.dirname(outputPath)).split(path.sep)) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    const shown = path.relative(root, current);
    if (stat.isSymbolicLink()) {
      throw new PortfolioExportRefusedError(
        `“${shown}” in your vault is a link to another place, so TEKA did not save the PDF. Replace it with an ordinary folder, then try again.`,
      );
    }
    if (!stat.isDirectory()) {
      throw new PortfolioExportRefusedError(
        `“${shown}” in your vault is a file where a folder belongs, so TEKA did not save the PDF. Move that file, then try again.`,
      );
    }
    assertCanWrite(current);
  }
}

/**
 * Writes PDF bytes to a hidden temporary file in the destination folder, fsyncs, and
 * atomically renames into place. On any error, deletes the temp file and leaves any
 * existing file at `outputPath` untouched. The folder must already exist: creating it here
 * could bring back a vault the user has just moved away.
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
  addedFonts?: readonly RenderFont[];
  tekaAccent?: string | null;
  imageRegistry: PortfolioImageRegistry;
  rendererFactory?: () => PortfolioElectronRenderer;
  /** Throws unless the open vault may be written; asked again just before the PDF is saved. */
  assertVaultWritable?: () => Promise<void>;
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
 *   1. Checks that `_exports/portfolio/<id>/<id>.pdf` can be written inside the vault.
 *   2. Prepares metadata-free cached web images (2400px max edge).
 *   3. Runs hidden Chromium fit-check (up to 2 passes) with all network requests blocked.
 *   4. Prints via `webContents.printToPDF` with exact A4 landscape or 16:9 size.
 *   5. Atomically swaps the completed PDF into place, preserving any prior export on failure.
 */
export async function exportPortfolioDeckToPdf(
  params: ExportPortfolioDeckToPdfParams,
): Promise<ExportPortfolioDeckToPdfResult> {
  const refused = (err: PortfolioExportRefusedError): ExportPortfolioDeckToPdfResult => ({
    ok: false,
    code: 'INVALID_PATH',
    message: err.message,
    previousExportPreserved: false,
    blockedRequests: [],
  });

  let outputPath: string;
  try {
    outputPath = resolvePortfolioExportPath(params.vaultRoot, params.version.id);
    assertPortfolioExportFolderSafe(params.vaultRoot, outputPath);
  } catch (err) {
    if (err instanceof PortfolioExportRefusedError) return refused(err);
    throw err;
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
      addedFonts: params.addedFonts,
      tekaAccent: params.tekaAccent,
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
    // Rendering takes a while; the vault may have changed under it.
    await params.assertVaultWritable?.();
    assertPortfolioExportFolderSafe(params.vaultRoot, outputPath);
    ensureDirInVault(params.vaultRoot, path.dirname(outputPath));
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
    if (err instanceof VaultLinkError) throw err;
    if (err instanceof PortfolioExportRefusedError) return refused(err);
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
