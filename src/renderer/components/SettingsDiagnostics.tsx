import React, { useEffect, useState } from 'react';
import {
  isImportRefusal,
  type PastImport,
  type PastImportReport,
} from '../../shared/import-session';
import {
  formatIsoDate,
  formatIsoDateTime,
  getActiveSystemLocale,
  resolveFormattingLocale,
} from '../../shared/date-format';
import type { SystemDateInputs } from '../../shared/types';
import { useDateFormat } from './DateField';

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** The detected region format and the raw OS inputs behind it, for checking on the user's machine. */
const DateFormatLine: React.FC<{ inputs?: SystemDateInputs }> = ({ inputs }) => {
  const format = useDateFormat('system');
  const locale = resolveFormattingLocale(getActiveSystemLocale());
  const shown = (value: string | null | undefined) => value || '—';
  return (
    <div
      data-testid="diagnostics-date-format"
      className="text-[11px] break-all select-text"
      style={{ color: 'var(--text-secondary)' }}
    >
      {[
        `Dates: locale ${shown(locale)}, format ${format}`,
        `system locale ${shown(inputs?.systemLocale)}`,
        `custom format ${shown(inputs?.customFormat)}`,
        `LC_ALL=${shown(inputs?.env.LC_ALL)}`,
        `LC_TIME=${shown(inputs?.env.LC_TIME)}`,
        `LANG=${shown(inputs?.env.LANG)}`,
      ].join(' · ')}
    </div>
  );
};

const ReportDetail: React.FC<{ report: PastImportReport }> = ({ report }) => {
  const dateFormat = useDateFormat();
  return (
    <div data-testid="past-import-report" className="flex flex-col gap-1 text-[11px]">
      <div className="tabular-nums" style={{ color: 'var(--text-secondary)' }}>
        {[
          formatIsoDateTime(report.generatedAt, dateFormat) || report.generatedAt,
          plural(report.filesWritten, 'file'),
          report.partial ? `partial, ${plural(report.remainingShots, 'shot')} left` : '',
        ]
          .filter(Boolean)
          .join(' · ')}
      </div>
      {report.stoppedReason && <div>Stopped: {report.stoppedReason}</div>}
      {report.failedCards.map((card) => (
        <div key={card.cardId}>
          Not imported: {card.baseName || card.cardId} — {card.reason}
        </div>
      ))}
      {report.warnings.map((warning, index) => (
        <div key={`${index}-${warning}`} style={{ color: 'var(--text-secondary)' }}>
          {warning}
        </div>
      ))}
    </div>
  );
};

export const PastImportRow: React.FC<{ entry: PastImport }> = ({ entry }) => {
  const latest = entry.reports[0];
  const dateFormat = useDateFormat();
  const importedAt = latest?.generatedAt || entry.createdAt;
  const filesWritten = entry.reports.reduce((sum, report) => sum + report.filesWritten, 0);
  const warnings = entry.reports.reduce((sum, report) => sum + report.warnings.length, 0);
  const failed = latest?.failedCards.length ?? 0;
  return (
    <details
      data-testid="past-import-row"
      className="px-3 py-2.5"
      style={{ borderColor: 'var(--border-hairline)' }}
    >
      <summary className="cursor-pointer text-[12px]">
        <span className="font-mono tabular-nums text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {formatIsoDate(importedAt, dateFormat) || importedAt}
        </span>{' '}
        <span className="font-medium break-all">{entry.folderName}</span>
        <span className="block text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
          {[
            plural(filesWritten, 'file'),
            plural(entry.archivedShots, 'shot'),
            latest?.partial ? 'Partial' : '',
            failed > 0 ? `${failed} failed` : '',
            warnings > 0 ? plural(warnings, 'warning') : '',
            entry.unreadableReports.length > 0
              ? plural(entry.unreadableReports.length, 'unreadable report')
              : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </summary>
      <div className="flex flex-col gap-3 pt-2">
        {entry.reports.map((report) => (
          <ReportDetail key={report.fileName} report={report} />
        ))}
        {entry.unreadableReports.map((fileName) => (
          <div key={fileName} className="text-[11px]" style={{ color: 'var(--alert-error)' }}>
            {fileName} could not be read. It is damaged, or it is only in Google Drive.
          </div>
        ))}
      </div>
    </details>
  );
};

/** Past imports of the open vault, from the reports in `imports/<folder>/`. Read-only. */
export const SettingsDiagnostics: React.FC<{
  vaultPath: string;
  systemDate?: SystemDateInputs;
}> = ({ vaultPath, systemDate }) => {
  const [pastImports, setPastImports] = useState<PastImport[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const vault = vaultPath.trim();

  useEffect(() => {
    setPastImports(null);
    setError(null);
    if (!vault || typeof window.teka?.listPastImports !== 'function') return;
    let cancelled = false;
    void window.teka
      .listPastImports(`${vault}/imports`)
      .then((reply) => {
        if (cancelled) return;
        if (isImportRefusal(reply)) setError(reply.message);
        else setPastImports(reply.data);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not list past imports.');
      });
    return () => {
      cancelled = true;
    };
  }, [vault]);

  return (
    <div data-testid="settings-diagnostics" className="flex flex-col gap-3">
      <DateFormatLine inputs={systemDate} />
      {error && (
        <div
          data-testid="past-imports-error"
          className="p-2.5 border text-[12px]"
          style={{
            color: 'var(--alert-error)',
            borderColor: 'var(--alert-error)',
            backgroundColor: 'var(--surface-panel)',
          }}
        >
          {error}
        </div>
      )}
      {!vault && (
        <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
          Open a vault to see its past imports.
        </div>
      )}
      {pastImports?.length === 0 && (
        <div data-testid="past-imports-empty" className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
          No imports in this vault yet. Each import leaves its report here.
        </div>
      )}
      {pastImports && pastImports.length > 0 && (
        <div className="border divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
          {pastImports.map((entry) => (
            <PastImportRow key={entry.id} entry={entry} />
          ))}
        </div>
      )}
    </div>
  );
};
