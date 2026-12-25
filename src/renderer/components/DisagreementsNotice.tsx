import React from 'react';
import type {
  ArtworkSummary,
  DisagreementField,
  ImageStack,
  RecordDisagreement,
} from '../../shared/types';

export const DISAGREEMENT_FIELD_LABELS: Record<DisagreementField, string> = {
  title: 'Title',
  creators: 'Creators',
  year: 'Year',
  medium: 'Medium',
  dimensions: 'Dimensions',
  curator: 'Curator',
  openingDate: 'Opening date',
  closingDate: 'Closing date',
  venue: 'Venue',
};

export function disagreementsForStack(
  disagreements: readonly RecordDisagreement[],
  stack: ImageStack,
  allArtworks: readonly ArtworkSummary[],
): RecordDisagreement[] {
  if (disagreements.length === 0 || stack.assetRole === 'sync_conflict') return [];
  const isView = stack.assetRole === 'exhibition_view';
  const invNo = isView
    ? null
    : (stack.metadata?.artworks?.[0]?.invNo?.trim() ||
        (stack.assetRole === 'work_stack'
          ? allArtworks.find((a) => a.folderPathNfc === stack.logicalParentDirNfc)?.artworkInvNo
          : undefined) ||
        null);
  const eventId = stack.metadata?.eventId?.trim() || null;
  const fileNames = new Set(stack.files.map((f) => f.fileNameNfc));

  return disagreements.filter((item) => {
    const matchesFile = item.values.some((entry) => entry.files.some((f) => fileNames.has(f)));
    if (item.entityType === 'artwork') {
      if (invNo && item.entityId === invNo) return true;
      return !isView && matchesFile;
    }
    if (eventId && item.entityId === eventId) return true;
    return matchesFile;
  });
}

interface DisagreementsNoticeProps {
  disagreements: readonly RecordDisagreement[];
}

export const DisagreementsNotice: React.FC<DisagreementsNoticeProps> = ({ disagreements }) => {
  if (disagreements.length === 0) return null;

  return (
    <section
      data-testid="disagreements-notice"
      role="status"
      aria-label="Photos disagree"
      className="border p-3 flex flex-col gap-2"
      style={{
        borderColor: 'var(--border-strong)',
        backgroundColor: 'var(--surface-app)',
        color: 'var(--text-primary)',
      }}
    >
      <div className="text-[11px] font-medium uppercase tracking-[0.06em]">
        Photos disagree
      </div>
      <div className="flex flex-col gap-2">
        {disagreements.map((item) => (
          <div
            key={`${item.entityType}:${item.entityId}:${item.field}`}
            data-testid="disagreement-item"
            data-field={item.field}
            className="flex flex-col gap-1 text-[11px]"
          >
            <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
              {DISAGREEMENT_FIELD_LABELS[item.field]}
            </div>
            <ul className="m-0 pl-3 flex flex-col gap-0.5 list-disc">
              {item.values.map((entry) => (
                <li key={entry.value} className="leading-snug">
                  <span style={{ color: 'var(--text-primary)' }}>{entry.value}</span>
                  <span style={{ color: 'var(--text-muted)' }}>
                    {' '}
                    ({entry.files.join(', ')})
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
};
