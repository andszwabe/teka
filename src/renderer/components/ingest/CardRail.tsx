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
          className="px-3 py-2 border-b text-[11px] flex items-center justify-between shrink-0"
          style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}
        >
          <span className="uppercase tracking-[0.06em]">Shots</span>
          <span data-testid="ingest-rail-count" className="tabular-nums">
            {remainingCount}
          </span>
        </div>
        <div
          className="flex-1 overflow-y-auto flex flex-col divide-y"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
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
                    className="px-3 py-1 text-[10px] uppercase tracking-[0.08em] flex items-center justify-between"
                    style={{
                      color: 'var(--text-muted)',
                      backgroundColor: 'var(--surface-app)',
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
                className={`p-2.5 flex items-start gap-2.5 cursor-pointer outline-none border-b ${
                  isArchived ? 'opacity-60' : ''
                }`}
                style={{
                  backgroundColor: isSelected ? 'var(--surface-panel)' : 'transparent',
                  borderColor: 'var(--border-hairline)',
                  boxShadow: isSelected ? 'inset 2px 0 0 var(--text-primary)' : 'none',
                }}
              >
                <div
                  data-testid="ingest-card-thumb"
                  title={fullFileName}
                  className="w-11 h-11 shrink-0 border flex items-center justify-center overflow-hidden"
                  style={{
                    backgroundColor: 'var(--surface-image)',
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  {card.previewFsPath ? (
                    <img
                      src={`thumb://incoming?path=${encodeURIComponent(card.previewFsPath)}`}
                      alt={fullFileName}
                      title={fullFileName}
                      className="w-full h-full object-contain"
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
                        className="text-[9px] uppercase tracking-[0.06em] px-1 py-0 border shrink-0"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-muted)',
                          backgroundColor: 'var(--surface-subtle)',
                        }}
                      >
                        {IN_VAULT_LABEL}
                      </span>
                    ) : (
                      <span
                        className="text-[9px] uppercase tracking-[0.06em] px-1 py-0 border shrink-0"
                        style={{
                          borderColor:
                            d?.classification === 'exclude'
                              ? 'var(--border-hairline)'
                              : 'var(--border-strong)',
                          color:
                            d?.classification === 'exclude'
                              ? 'var(--text-muted)'
                              : 'var(--text-primary)',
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
                      className="mt-1 inline-flex self-start"
                      data-testid="card-branch-toggle"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {(['exhibition', 'studio'] as CardCaptureBranch[]).map((cb, bIdx) => {
                        const active = d.cardBranch === cb;
                        return (
                          <button
                            key={cb}
                            type="button"
                            disabled={isArchived}
                            onClick={() => {
                              if (isArchived) return;
                              onBranchChange(card.cardId, cb);
                            }}
                            className={`h-5 px-1.5 text-[10px] border ${
                              isArchived ? 'cursor-default opacity-40' : 'cursor-pointer'
                            } ${bIdx > 0 ? '-ml-px' : ''}`}
                            style={{
                              backgroundColor: active
                                ? 'var(--accent-bg)'
                                : 'var(--surface-panel)',
                              color: active ? 'var(--accent-fg)' : 'var(--text-secondary)',
                              borderColor: active
                                ? 'var(--accent-bg)'
                                : 'var(--border-hairline)',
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
