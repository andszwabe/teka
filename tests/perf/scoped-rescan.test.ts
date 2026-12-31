import { afterAll, describe, expect, it } from 'vitest';
import {
  formatScopedRescanMarkdown,
  measureScopedRescan,
  median,
  type ScopedRescanReport,
} from './scoped-rescan';

describe('D2 path-scoped rescan against a full one', () => {
  const reports: ScopedRescanReport[] = [];

  afterAll(() => {
    if (reports.length > 0) console.info(`\n${formatScopedRescanMarkdown(reports)}`);
  });

  it.each([1_000, 10_000])(
    'gives the same index in less time on %i synthetic files',
    async (fileCount) => {
      const report = await measureScopedRescan(fileCount, 3);
      reports.push(report);
      for (const result of report.cases) {
        expect(result, result.name).toMatchObject({ sameResult: true, fellBack: 0 });
        expect(median(result.scopedMs), result.name).toBeLessThan(median(result.fullMs));
      }
    },
    180_000,
  );
});
