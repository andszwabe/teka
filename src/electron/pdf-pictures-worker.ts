/** Runs one PDF job off the main thread, so a heavy PDF never freezes the window. */
import { parentPort, workerData } from 'node:worker_threads';
import { analyzePdf, type PdfLayoutJob } from '../core/documents/pdf-layout/analyze';
import { runPdfPictureJob, type PdfPictureJob } from '../core/documents/pictures';

async function run(job: PdfPictureJob | PdfLayoutJob) {
  return job.kind === 'layout'
    ? {
        kind: job.kind,
        report: await analyzePdf(job.data, job.assetsDir, job.scans, job.pictureReadings),
      }
    : runPdfPictureJob(job);
}

run(workerData as PdfPictureJob | PdfLayoutJob).then(
  (result) => parentPort?.postMessage({ result }),
  (err: unknown) => parentPort?.postMessage({ problem: (err as Error).message }),
);
