/// <reference types="electron-vite/node" />
import type { PdfPictureResult, PdfPictureRunner } from '../core/documents/pictures';
import createWorker from './pdf-pictures-worker?nodeWorker';

const TIME_LIMIT_MS = 60_000;

const UNREADABLE = 'TEKA could not read this PDF in time, so it stopped. Nothing was changed.';

/** One worker a job, stopped when it takes too long. */
export const runPdfPicturesInWorker: PdfPictureRunner = (job) =>
  new Promise<PdfPictureResult>((resolve, reject) => {
    const worker = createWorker({ workerData: job });
    const finish = (settle: () => void): void => {
      clearTimeout(timer);
      settle();
      void worker.terminate();
    };
    const timer = setTimeout(() => finish(() => reject(new Error(UNREADABLE))), TIME_LIMIT_MS);
    worker.once('message', (reply: { result?: PdfPictureResult; problem?: string }) =>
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
