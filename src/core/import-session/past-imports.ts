import fs from 'node:fs';
import path from 'node:path';
import type { PastImport, PastImportReport } from '../../shared/import-session';
import { createDefaultPlatformAdapter, type PlatformAdapter } from '../platform';
import { isCloudOnly } from './cloud-only';
import { IMPORT_REPORT_FILE, readReport, type ReportFile } from './commit';
import { listSessions } from './service';

/** The newest report, then the ones a later pass rotated aside (`import-report.previous-NN.json`). */
const REPORT_FILE_RE = /^import-report(?:\.previous-\d+)?\.json$/;

function reportFileNames(sessionDir: string): string[] {
  try {
    return fs.readdirSync(sessionDir).filter((name) => REPORT_FILE_RE.test(name));
  } catch {
    return [];
  }
}

/** Reports written before partial commits existed carry no shot counts. */
function toPastReport(fileName: string, report: Partial<ReportFile>): PastImportReport {
  return {
    fileName,
    generatedAt: report.generatedAt ?? '',
    filesWritten: report.filesWritten ?? 0,
    committedShots: report.committedShots ?? 0,
    remainingShots: report.remainingShots ?? 0,
    partial: report.partial === true,
    ...(report.stoppedReason ? { stoppedReason: report.stoppedReason } : {}),
    failedCards: report.failedCards ?? [],
    warnings: report.warnings ?? [],
  };
}

function newestFirst(a: PastImportReport, b: PastImportReport): number {
  if (a.generatedAt !== b.generatedAt) return a.generatedAt < b.generatedAt ? 1 : -1;
  return a.fileName === IMPORT_REPORT_FILE ? -1 : 1;
}

/**
 * Every import of this vault that wrote at least one report, latest first: read from
 * `imports/<folder>/session.json` and the reports beside it, and never written to. A report that
 * cannot be read is named instead of dropped.
 */
export async function listPastImports(
  importsRoot: string,
  platform: PlatformAdapter = createDefaultPlatformAdapter(),
): Promise<PastImport[]> {
  const pastImports: PastImport[] = [];
  for (const record of listSessions(importsRoot)) {
    const sessionDir = path.join(importsRoot, record.folderName);
    const reports: PastImportReport[] = [];
    const unreadableReports: string[] = [];
    for (const fileName of reportFileNames(sessionDir)) {
      const filePath = path.join(sessionDir, fileName);
      try {
        const report = (await isCloudOnly(platform, filePath)) ? null : readReport(filePath);
        if (report) reports.push(toPastReport(fileName, report));
        else unreadableReports.push(fileName);
      } catch {
        unreadableReports.push(fileName);
      }
    }
    if (reports.length === 0 && unreadableReports.length === 0) continue;
    pastImports.push({
      id: record.id,
      folderName: record.folderName,
      branch: record.branch,
      stage: record.stage,
      createdAt: record.createdAt,
      archivedShots: Object.values(record.shots ?? {}).filter((shot) => shot.committedAt).length,
      reports: reports.sort(newestFirst),
      unreadableReports: unreadableReports.sort(),
    });
  }
  const importedAt = (entry: PastImport): string => entry.reports[0]?.generatedAt || entry.createdAt;
  return pastImports.sort((a, b) => importedAt(b).localeCompare(importedAt(a)));
}
