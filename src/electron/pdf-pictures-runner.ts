/// <reference types="electron-vite/node" />
import path from 'node:path';
import { app } from 'electron';
import type { PdfLayoutJob, PdfLayoutResult } from '../core/documents/pdf-layout/analyze';
import type { PdfPictureJob, PdfPictureResult, PdfPictureRunner } from '../core/documents/pictures';
import createWorker from './pdf-pictures-worker?nodeWorker';

const TIME_LIMIT_MS = 60_000;

const UNREADABLE = 'TEKA could not read this PDF in time, so it stopped. Nothing was changed.';

/** PDF.js's fonts, character maps and decoders: packed beside the app, or in the installed package. */
const assetsDir = (): string =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'pdfjs')
    : path.dirname(require.resolve('pdfjs-dist/package.json'));

/** One worker a job, stopped when it takes too long or is no longer wanted. */
const runInWorker = <Result>(
  job: PdfPictureJob | PdfLayoutJob,
  signal?: AbortSignal,
): Promise<Result> =>
  new Promise<Result>((resolve, reject) => {
    const worker = createWorker({ workerData: { ...job, assetsDir: assetsDir() } });
    const finish = (settle: () => void): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      settle();
      void worker.terminate();
    };
    const stop = (): void => finish(() => reject(new Error(UNREADABLE)));
    const timer = setTimeout(stop, TIME_LIMIT_MS);
    signal?.addEventListener('abort', stop);
    if (signal?.aborted) stop();
    worker.once('message', (reply: { result?: Result; problem?: string }) =>
      finish(() =>
        reply.result ? resolve(reply.result) : reject(new Error(reply.problem ?? UNREADABLE)),
      ),
    );
    worker.once('error', (err) => {
      console.warn('[TEKA] Reading a PDF stopped:', err);
      finish(() => reject(new Error(UNREADABLE)));
    });
    worker.once('exit', () => finish(() => reject(new Error(UNREADABLE))));
  });

export const runPdfPicturesInWorker: PdfPictureRunner = (job, signal) =>
  runInWorker<PdfPictureResult>(job, signal);

/** The layout reading, for the PDF review. */
export const runPdfLayoutInWorker = (
  data: Uint8Array,
  scans?: PdfLayoutJob['scans'],
  pictureReadings?: PdfLayoutJob['pictureReadings'],
): Promise<PdfLayoutResult> =>
  runInWorker<PdfLayoutResult>({ kind: 'layout', data, scans, pictureReadings });
