/** Runs one PDF picture job off the main thread, so a heavy PDF never freezes the window. */
import { parentPort, workerData } from 'node:worker_threads';
import { runPdfPictureJob, type PdfPictureJob } from '../core/documents/pictures';

runPdfPictureJob(workerData as PdfPictureJob).then(
  (result) => parentPort?.postMessage({ result }),
  (err: unknown) => parentPort?.postMessage({ problem: (err as Error).message }),
);
