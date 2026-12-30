import { Fragment } from 'react';
import type {
  BatchIngestDefaults,
  CardCaptureBranch,
  IngestCard,
  IngestClassification,
} from '../../../shared/types';
import { cardPrimaryFileName } from '../../../shared/ingest-cards';
import {
  canEditShot,
  describeGroupLabel,
  type CardDraft,
} from '../../../shared/ingest-draft';
import { IN_VAULT_LABEL } from '../../../shared/plain-words';
import { useResizablePanelWidth } from '../../hooks/useResizablePanelWidth';

export const CARD_RAIL_DEFAULT_WIDTH = 576;
export const CARD_RAIL_MIN_WIDTH = 240;

function classificationBadgeLabel(cls: IngestClassification): string {
  switch (cls) {
    case 'artwork':
      return 'Artwork';
    case 'view':
      return 'View';
    case 'other':
      return 'Other';
    case 'exclude':
      return 'Rejected';
    default:
      return 'Not classified';
  }
}

export interface CardRailProps {
  cards: readonly IngestCard[];
  drafts: Record<string, CardDraft>;
  /** Card indices in describe order (artworks, then views, then rejects). */
  order: readonly number[];
  activeCardIdx: number;
  captureType: BatchIngestDefaults['captureType'];
  onSelect: (idx: number) => void;
  onBranchChange: (cardId: string, branch: CardCaptureBranch) => void;
}

/** The incoming-cards rail, grouped so works come before the views that reference them. */
export const CardRail: React.FC<CardRailProps> = ({
  cards,
  drafts,
  order,
  activeCardIdx,
  captureType,
  onSelect,
  onBranchChange,
}) => {
    const remainingCount = cards.filter((card) => {
      const draft = drafts[card.cardId];
      return canEditShot(draft) && draft?.classification !== 'exclude';
    }).length;
    const { width, isDragging, handleProps } = useResizablePanelWidth({
      defaultWidth: CARD_RAIL_DEFAULT_WIDTH,
      minWidth: CARD_RAIL_MIN_WIDTH,
      ariaLabel: 'Resize shots rail',
    });
    return (
      <aside
        data-testid="ingest-card-list"
        className="relative shrink-0 border-r flex flex-col min-h-0 select-none"
        style={{
          width: `${width}px`,
          backgroundColor: 'var(--surface-app)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div
          {...handleProps}
          data-testid="ingest-rail-resize-handle"
          title="Drag to resize · Double-click to reset"
          className={`absolute top-0 right-0 bottom-0 w-1 cursor-col-resize z-10 transition-colors outline-none hover:bg-[var(--border-strong)] focus:bg-[var(--border-strong)] focus-visible:bg-[var(--border-strong)] ${
            isDragging ? 'bg-[var(--border-strong)]' : ''
          }`}
          style={{ cursor: 'col-resize' }}
        />
        <div
          className="px-3 py-2 text-[11px] flex items-center justify-between shrink-0"
          style={{ color: 'var(--text-muted)' }}
        >
          <span className="uppercase tracking-[0.06em]">Shots</span>
          <span data-testid="ingest-rail-count" className="tabular-nums">
            {remainingCount}
          </span>
        </div>
        <div className="flex-1 overflow-y-auto flex flex-col gap-0.5 pb-2">
          {order.map((idx, position) => {
            const card = cards[idx];
            if (!card) return null;
            const d = drafts[card.cardId];
            const isArchived = !canEditShot(d);
            const isSelected = idx === activeCardIdx;
            const cardTitle = d?.workTitle.trim();
            const fullFileName = cardPrimaryFileName(card);
            const showMixedToggle = captureType === 'mixed';
            const groupLabel = describeGroupLabel(d?.classification ?? 'unassigned');
            const previousDraft = position > 0 ? drafts[cards[order[position - 1]]?.cardId] : undefined;
            const previousLabel =
              position > 0
                ? describeGroupLabel(previousDraft?.classification ?? 'unassigned')
                : null;
            const startsGroup = Boolean(groupLabel) && groupLabel !== previousLabel;
            const groupCount = groupLabel
              ? order.filter(
                  (cardIdx) =>
                    describeGroupLabel(
                      drafts[cards[cardIdx]?.cardId]?.classification ?? 'unassigned',
                    ) === groupLabel,
                ).length
              : 0;
            return (
              <Fragment key={card.cardId}>
                {startsGroup && (
                  <div
                    data-testid="ingest-card-group"
                    className="px-3 pt-2.5 pb-1 text-[10px] uppercase tracking-[0.08em] flex items-center justify-between"
                    style={{
                      color: 'var(--text-muted)',
                    }}
                  >
                    <span>{groupLabel}</span>
                    <span className="tabular-nums">{groupCount}</span>
                  </div>
                )}
              <div
                role="button"
                tabIndex={0}
                data-testid="ingest-card-row"
                data-card-id={card.cardId}
                data-archived={isArchived ? 'true' : undefined}
                aria-selected={isSelected}
                title={fullFileName}
                onClick={() => onSelect(idx)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect(idx);
                  }
                }}
                className={`mx-1.5 px-2 py-2 rounded-[5px] flex items-start gap-2.5 cursor-pointer outline-none transition-colors hover:bg-[var(--state-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--text-primary)] ${
                  isArchived ? 'opacity-60' : ''
                }`}
                style={{
                  backgroundColor: isSelected ? 'var(--state-selected)' : 'transparent',
                }}
              >
                <div
                  data-testid="ingest-card-thumb"
                  title={fullFileName}
                  className="w-11 h-11 shrink-0 flex items-center justify-center"
                >
                  {card.previewFsPath ? (
                    <img
                      src={`thumb://incoming?path=${encodeURIComponent(card.previewFsPath)}`}
                      alt={fullFileName}
                      title={fullFileName}
                      className="max-w-full max-h-full object-contain"
                      style={{
                        borderRadius: 'var(--thumb-radius)',
                        boxShadow: 'var(--thumb-shadow)',
                      }}
                    />
                  ) : (
                    <span
                      title={fullFileName}
                      className="text-[9px]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {card.files[0]?.extension.replace(/^\./, '').toUpperCase() || 'IMG'}
                    </span>
                  )}
                </div>

                <div className="flex-1 min-w-0 flex flex-col gap-0.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <span
                      data-testid="ingest-card-filename"
                      title={fullFileName}
                      className="text-[12px] font-medium truncate"
                      style={isArchived ? { color: 'var(--text-muted)' } : undefined}
                    >
                      {fullFileName}
                    </span>
                    {isArchived ? (
                      <span
                        data-testid="ingest-card-archived-badge"
                        className="text-[10px] shrink-0"
                        style={{
                          color: 'var(--text-muted)',
                        }}
                      >
                        {IN_VAULT_LABEL}
                      </span>
                    ) : (
                      <span
                        className="text-[10px] shrink-0"
                        style={{
                          color:
                            d?.classification === 'exclude'
                              ? 'var(--text-muted)'
                              : 'var(--text-secondary)',
                        }}
                      >
                        {classificationBadgeLabel(d?.classification ?? 'artwork')}
                      </span>
                    )}
                  </div>
                  {cardTitle && (
                    <div
                      className="text-[11px] truncate"
                      style={{ color: isArchived ? 'var(--text-muted)' : 'var(--text-secondary)' }}
                    >
                      {cardTitle}
                    </div>
                  )}
                  {showMixedToggle && d && (
                    <div
                      className="mt-1 inline-flex self-start gap-0.5"
                      data-testid="card-branch-toggle"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {(['exhibition', 'studio'] as CardCaptureBranch[]).map((cb) => {
                        const active = d.cardBranch === cb;
                        return (
                          <button
                            key={cb}
                            type="button"
                            aria-pressed={active}
                            disabled={isArchived}
                            onClick={() => {
                              if (isArchived) return;
                              onBranchChange(card.cardId, cb);
                            }}
                            className={`h-5 px-1.5 text-[10px] border-0 rounded-[4px] transition-colors ${
                              isArchived ? 'cursor-default opacity-40' : 'cursor-pointer'
                            } ${active ? 'font-medium' : 'bg-transparent hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]'}`}
                            style={{
                              backgroundColor: active
                                ? 'var(--state-selected)'
                                : 'transparent',
                              color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                            }}
                          >
                            {cb === 'exhibition' ? 'Event' : 'Studio'}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
              </Fragment>
            );
          })}
        </div>
      </aside>
    );
};
