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

/** One worker a job, stopped when it takes too long. */
const runInWorker = <Result>(job: PdfPictureJob | PdfLayoutJob): Promise<Result> =>
  new Promise<Result>((resolve, reject) => {
    const worker = createWorker({ workerData: { ...job, assetsDir: assetsDir() } });
    const finish = (settle: () => void): void => {
      clearTimeout(timer);
      settle();
      void worker.terminate();
    };
    const timer = setTimeout(() => finish(() => reject(new Error(UNREADABLE))), TIME_LIMIT_MS);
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

export const runPdfPicturesInWorker: PdfPictureRunner = (job) =>
  runInWorker<PdfPictureResult>(job);

/** The layout reading. No screen asks for it yet. */
export const runPdfLayoutInWorker = (data: Uint8Array): Promise<PdfLayoutResult> =>
  runInWorker<PdfLayoutResult>({ kind: 'layout', data });
