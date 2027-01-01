import { useEffect, useState } from 'react';
import type {
  BatchIngestDefaults,
  IngestCard,
  IngestCardFile,
  IngestClassification,
} from '../../../shared/types';
import {
  canEditShot,
  isAutoJudged,
  remainingToClassify,
  type CardDraft,
} from '../../../shared/ingest-draft';
import {
  archivedFileCount,
  autoJudgedHelp,
  cardFlagWords,
  cardMasterCandidates,
  cardPrimaryFileName,
  cardState,
  fileVerdictWords,
  largestCardImage,
} from '../../../shared/ingest-cards';
import type { ImportShotSuggestion } from '../../../shared/import-session';
import { formatPixelDimensions } from '../../../shared/media-format';
import { IN_VAULT_LABEL, REJECT_HELP, SHOT_IN_VAULT_NOTICE } from '../../../shared/plain-words';
import { useResizablePanelWidth } from '../../hooks/useResizablePanelWidth';
import { ZoomableImageViewer, incomingPreviewUrl } from '../ZoomableImageViewer';

export const CLASSIFY_RAIL_DEFAULT_WIDTH = 512;
export const CLASSIFY_RAIL_MIN_WIDTH = 220;

export interface ClassifyStageProps {
  cards: readonly IngestCard[];
  drafts: Record<string, CardDraft>;
  activeCardIdx: number;
  captureType: BatchIngestDefaults['captureType'];
  /** The last master swap, named in words; null before the first `M`. */
  masterNotice: string | null;
  /** What TEKA saw on the shots it pre-selected, by card id; shown in the tooltip. */
  suggestions?: Readonly<Record<string, ImportShotSuggestion>>;
  /** How many shots the last "All remaining" classified, while it can still be taken back. */
  bulkCount?: number | null;
  onClassifyRemaining?: () => void;
  onUndoBulk?: () => void;
  /** Split mode is open: the file list shows a checkbox per file plus confirm/cancel. */
  splitOpen: boolean;
  onSelect: (idx: number) => void;
  onClassify: (cardId: string, classification: IngestClassification) => void;
  onPickMaster: (cardId: string, fsPath: string) => void;
  onShowShortcuts?: () => void;
  onToggleSplit: () => void;
  onCloseSplit: () => void;
  onSplit: (cardId: string, fsPaths: string[]) => void | Promise<void>;
}

const STATE_DOT: Record<string, string> = {
  undecided: '○',
  decided: '●',
  flagged: '◐',
};

const STATE_TITLE: Record<string, string> = {
  undecided: 'Not classified yet',
  decided: 'Classified',
  flagged: 'Needs a look',
};

function classificationOf(draft: CardDraft | undefined): IngestClassification {
  return draft?.classification ?? 'unassigned';
}

function fileBadges(file: IngestCardFile): string[] {
  const badges: string[] = [];
  if (file.imageRole === 'master') badges.push('master');
  if (file.imageRole === 'web') badges.push('web');
  if (file.variantLabel) badges.push('re-edit');
  const verdict = fileVerdictWords(file);
  if (verdict) badges.push(verdict);
  if (file.flags.length > 0) badges.push('needs a look');
  return badges;
}

function railLabel(card: IngestCard): string {
  return card.seq === null ? '—' : String(card.seq);
}

const ClassifyRail: React.FC<{
  cards: readonly IngestCard[];
  drafts: Record<string, CardDraft>;
  activeCardIdx: number;
  suggestions: ClassifyStageProps['suggestions'];
  onSelect: (idx: number) => void;
}> = ({ cards, drafts, activeCardIdx, suggestions, onSelect }) => {
  const { width, isDragging, handleProps } = useResizablePanelWidth({
    defaultWidth: CLASSIFY_RAIL_DEFAULT_WIDTH,
    minWidth: CLASSIFY_RAIL_MIN_WIDTH,
    ariaLabel: 'Resize shots rail',
  });

  return (
    <aside
      data-testid="classify-rail"
      className="relative shrink-0 border-r flex flex-col min-h-0 select-none"
      style={{
        width: `${width}px`,
        backgroundColor: 'var(--surface-app)',
        borderColor: 'var(--border-hairline)',
      }}
    >
      <div
        {...handleProps}
        data-testid="classify-rail-resize-handle"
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
        <span className="tabular-nums">{cards.length}</span>
      </div>
      <div className="flex-1 overflow-y-auto flex flex-col gap-0.5 pb-2">
        {cards.map((card, idx) => {
          const draft = drafts[card.cardId];
          const isArchived = !canEditShot(draft);
          const classification = classificationOf(draft);
          const autoJudged = isAutoJudged(draft);
          const state = cardState(card, classification);
          const flags = cardFlagWords(card);
          const isSelected = idx === activeCardIdx;
          const fullFileName = cardPrimaryFileName(card);
          return (
            <button
              key={card.cardId}
              type="button"
              data-testid="classify-card"
              data-card-id={card.cardId}
              data-active={isSelected ? 'true' : 'false'}
              data-state={state}
              data-archived={isArchived ? 'true' : undefined}
              data-candidate-masters={cardMasterCandidates(card).length}
              aria-selected={isSelected}
              title={fullFileName}
              onClick={() => onSelect(idx)}
              className={`text-left mx-1.5 px-2.5 py-2 rounded-[5px] border-0 flex items-start gap-2 cursor-pointer transition-colors hover:bg-[var(--state-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--text-primary)]${isArchived ? ' opacity-60' : ''}`}
              style={{
                backgroundColor: isSelected ? 'var(--state-selected)' : 'transparent',
              }}
            >
              <span
                className="text-[11px] tabular-nums w-8 shrink-0"
                style={{ color: 'var(--text-muted)' }}
              >
                {railLabel(card)}
              </span>
              <span
                className="text-[12px] shrink-0"
                aria-hidden="true"
                title={STATE_TITLE[state]}
              >
                {STATE_DOT[state]}
              </span>
              <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                <span className="flex items-center justify-between gap-2 min-w-0">
                  <span
                    data-testid="classify-card-filename"
                    title={fullFileName}
                    className="text-[12px] font-medium truncate"
                    style={{ color: isArchived ? 'var(--text-muted)' : 'var(--text-primary)' }}
                  >
                    {fullFileName}
                  </span>
                  {isArchived ? (
                    <span
                      data-testid="classify-card-archived-badge"
                      className="text-[10px] shrink-0"
                      style={{
                        color: 'var(--text-muted)',
                      }}
                    >
                      {IN_VAULT_LABEL}
                    </span>
                  ) : (
                    <span
                      data-testid="classify-card-label"
                      data-auto-judged={autoJudged ? 'true' : undefined}
                      title={
                        autoJudged
                          ? autoJudgedHelp(suggestions?.[card.cardId], classification)
                          : undefined
                      }
                      className="text-[10px] shrink-0"
                      style={{
                        color: autoJudged ? 'var(--text-auto-judged)' : 'var(--text-muted)',
                      }}
                    >
                      {classification === 'unassigned'
                        ? 'not classified'
                        : classification === 'exclude'
                          ? 'rejected'
                          : classification}
                    </span>
                  )}
                </span>
                {flags.length > 0 && (
                  <span
                    className="text-[10px] leading-snug"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {flags.join(' · ')}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </aside>
  );
};

/**
 * Pass 1 of import (spec §7.1–§7.3): the shot large, its files under it, one decision each.
 *
 * The rail is navigation only; the photograph is the content. Decisions and the master swap call
 * engine verbs through the wizard, so nothing on this screen is a UI-only capability.
 */
export const ClassifyStage: React.FC<ClassifyStageProps> = ({
  cards,
  drafts,
  activeCardIdx,
  captureType,
  masterNotice,
  suggestions,
  bulkCount = null,
  onClassifyRemaining,
  onUndoBulk,
  splitOpen,
  onSelect,
  onClassify,
  onPickMaster,
  onShowShortcuts,
  onToggleSplit,
  onCloseSplit,
  onSplit,
}) => {
  const [splitSelection, setSplitSelection] = useState<string[]>([]);
  // A split round-trip is in flight: the confirm button must not record a second override.
  const [splitting, setSplitting] = useState(false);

  const activeCard = cards[activeCardIdx] ?? null;
  const activeCardId = activeCard?.cardId ?? null;

  // A split selection belongs to one card and to one open panel; leaving either starts over.
  useEffect(() => {
    setSplitSelection([]);
    setSplitting(false);
  }, [activeCardId, splitOpen]);

  const activeDraft = activeCard ? drafts[activeCard.cardId] : undefined;
  const isArchived = Boolean(activeCard) && !canEditShot(activeDraft);
  const classification = classificationOf(activeDraft);
  const isStudio = captureType === 'studio';
  const autoJudged =
    activeCard && !isArchived && isAutoJudged(activeDraft)
      ? autoJudgedHelp(suggestions?.[activeCard.cardId], classification)
      : undefined;
  const selectedColour = autoJudged ? 'var(--text-auto-judged)' : 'var(--text-primary)';

  const classified = cards.filter(
    (card) => classificationOf(drafts[card.cardId]) !== 'unassigned',
  ).length;
  const remaining = remainingToClassify(cards, drafts).length;
  const rejected = cards.filter(
    (card) => classificationOf(drafts[card.cardId]) === 'exclude',
  ).length;
  const needLook = cards.filter((card) => cardFlagWords(card).length > 0).length;

  const image = activeCard ? largestCardImage(activeCard) : null;
  const dims = image ? formatPixelDimensions(image.pixelWidth, image.pixelHeight) : null;
  const master = activeCard?.files.find((file) => file.imageRole === 'master') ?? null;
  const candidates = activeCard ? cardMasterCandidates(activeCard) : [];
  const vaultFileCount = activeCard ? archivedFileCount(activeCard) : 0;

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <div className="flex-1 flex min-h-0">
        <ClassifyRail
          cards={cards}
          drafts={drafts}
          activeCardIdx={activeCardIdx}
          suggestions={suggestions}
          onSelect={onSelect}
        />

        <div className="flex-1 min-w-0 flex flex-col min-h-0">
          <div
            className="px-4 py-2 flex items-center justify-between shrink-0 text-[11px]"
            style={{ color: 'var(--text-muted)' }}
          >
            <span className="tabular-nums">
              {activeCardIdx + 1} of {cards.length}
            </span>
            <span className="tabular-nums">
              {activeCard?.files.length ?? 0} images
            </span>
          </div>

          <div
            className="flex-1 min-h-0 flex items-center justify-center overflow-hidden"
            style={{ backgroundColor: 'var(--surface-image)' }}
          >
            {image ? (
              <ZoomableImageViewer
                fitSrc={incomingPreviewUrl(image.rawFsPath, 'large')}
                viewSrc={incomingPreviewUrl(image.rawFsPath, 'view')}
                alt={activeCard?.baseName ?? image.fileNameNfc}
                naturalWidth={image.pixelWidth}
                naturalHeight={image.pixelHeight}
                resetKey={`${activeCardId ?? ''}::${image.rawFsPath}`}
                imageTestId="classify-photo"
                onPrevShot={() => {
                  if (activeCardIdx > 0) onSelect(activeCardIdx - 1);
                }}
                prevShotDisabled={activeCardIdx <= 0}
                onNextShot={() => {
                  if (activeCardIdx < cards.length - 1) onSelect(activeCardIdx + 1);
                }}
                nextShotDisabled={activeCardIdx >= cards.length - 1}
              />
            ) : (
              <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                No previewable image on this shot.
              </span>
            )}
          </div>

          {activeCard && (
            <div
              data-testid="classify-files"
              className="shrink-0 max-h-48 overflow-y-auto border-t"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              {activeCard.files.length > 1 && (
                <div
                  data-testid="classify-split-strip"
                  className="px-4 py-1.5 flex items-center gap-2 text-[11px]"
                >
                  {splitOpen ? (
                    <>
                      <button
                        type="button"
                        data-testid="classify-split-confirm"
                        disabled={isArchived || splitSelection.length === 0 || splitting}
                        onClick={() => {
                          if (isArchived) return;
                          setSplitting(true);
                          void Promise.resolve(onSplit(activeCard.cardId, splitSelection)).finally(
                            () => setSplitting(false),
                          );
                        }}
                        className="h-6 px-2 text-[10px] font-medium border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
                        style={{
                          color: 'var(--text-primary)',
                        }}
                      >
                        Split selected
                      </button>
                      <button
                        type="button"
                        data-testid="classify-split-cancel"
                        onClick={() => {
                          setSplitSelection([]);
                          onCloseSplit();
                        }}
                        className="h-6 px-2 text-[10px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                        style={{
                          color: 'var(--text-secondary)',
                        }}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      data-testid="classify-split-toggle"
                      aria-pressed={splitOpen}
                      disabled={isArchived}
                      onClick={() => {
                        if (!isArchived) onToggleSplit();
                      }}
                      className="h-6 px-2 -ml-2 text-[10px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
                      style={{
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <span className="tabular-nums mr-1.5">S</span>Split
                    </button>
                  )}
                </div>
              )}
              {activeCard.files.map((file) => {
                const fileDims = formatPixelDimensions(file.pixelWidth, file.pixelHeight);
                const badges = fileBadges(file);
                return (
                  <div
                    key={file.rawFsPath}
                    data-testid="classify-file-row"
                    data-role={file.imageRole}
                    className="px-4 py-1.5 flex items-center gap-3 text-[11px]"
                  >
                    {splitOpen && activeCard.files.length > 1 && (
                      <input
                        type="checkbox"
                        data-testid="classify-split-check"
                        data-fs-path={file.rawFsPath}
                        aria-label={file.fileNameNfc}
                        checked={splitSelection.includes(file.rawFsPath)}
                        disabled={isArchived}
                        onChange={() => {
                          if (isArchived) return;
                          setSplitSelection((prev) =>
                            prev.includes(file.rawFsPath)
                              ? prev.filter((fsPath) => fsPath !== file.rawFsPath)
                              : [...prev, file.rawFsPath],
                          );
                        }}
                        className={`shrink-0 ${isArchived ? 'cursor-default opacity-40' : 'cursor-pointer'}`}
                        style={{ accentColor: 'var(--text-primary)' }}
                      />
                    )}
                    <span
                      title={file.fileNameNfc}
                      className="flex-1 min-w-0 truncate font-mono"
                    >
                      {file.fileNameNfc}
                    </span>
                    <span
                      className="tabular-nums shrink-0"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {fileDims ?? '—'}
                    </span>
                    {badges.length > 0 && (
                      <span
                        className="text-[10px] shrink-0"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {badges.join(' · ')}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <aside
          data-testid="classify-state"
          className="w-52 shrink-0 border-l px-4 py-3 flex flex-col gap-2 text-[11px]"
          style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
        >
          {isArchived && (
            <div
              data-testid="classify-shot-archived-notice"
              className="py-1 text-[11px]"
              style={{
                color: 'var(--text-muted)',
              }}
            >
              {SHOT_IN_VAULT_NOTICE}
            </div>
          )}
          <div className="tabular-nums">
            {classified} of {cards.length} shots classified
          </div>
          <div className="tabular-nums">{activeCard?.files.length ?? 0} images</div>
          {dims && <div className="tabular-nums">{dims}</div>}
          <div className="flex flex-col gap-0.5">
            <span style={{ color: 'var(--text-muted)' }}>Master</span>
            <span data-testid="classify-master-name" className="font-mono break-all">
              {master?.fileNameNfc ?? '—'}
            </span>
            <span data-testid="classify-archived-count" className="tabular-nums">
              {vaultFileCount} {vaultFileCount === 1 ? 'image' : 'images'} for the vault
            </span>
            {candidates.length > 1 && (
              <span style={{ color: 'var(--text-muted)' }}>
                {candidates.length} images could be the master · press M to swap
              </span>
            )}
          </div>
          {masterNotice && (
            <div data-testid="classify-master-notice" style={{ color: 'var(--text-primary)' }}>
              {masterNotice}
            </div>
          )}
          {activeCard && cardFlagWords(activeCard).length > 0 && (
            <div data-testid="classify-flags" className="flex flex-col gap-0.5">
              <span style={{ color: 'var(--text-muted)' }}>Needs a look</span>
              <span>{cardFlagWords(activeCard).join(' · ')}</span>
            </div>
          )}
          {onShowShortcuts && (
            <button
              type="button"
              data-testid="classify-shortcuts-btn"
              onClick={onShowShortcuts}
              className="mt-auto self-start h-6 px-2 -ml-2 text-[10px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
              style={{ color: 'var(--text-muted)' }}
            >
              ? keys
            </button>
          )}
        </aside>
      </div>

      {bulkCount !== null && (
        <div
          data-testid="classify-bulk-notice"
          role="status"
          className="px-4 py-1.5 text-[11px] flex items-center gap-3 shrink-0"
        >
          <span>
            {bulkCount === 1 ? '1 shot is now Artwork.' : `${bulkCount} shots are now Artwork.`}
          </span>
          <button
            type="button"
            data-testid="classify-bulk-undo"
            title="Undo (Ctrl+Z)"
            onClick={onUndoBulk}
            className="h-6 px-2 border-0 rounded-[5px] bg-transparent font-medium cursor-pointer transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
            style={{ color: 'var(--text-primary)' }}
          >
            Undo
          </button>
        </div>
      )}

      <div
        className="px-4 pt-2 pb-1 border-t flex flex-wrap items-center gap-1.5 shrink-0"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <button
          type="button"
          data-testid="classify-artwork"
          aria-pressed={classification === 'artwork'}
          data-auto-judged={classification === 'artwork' && autoJudged ? 'true' : undefined}
          title={classification === 'artwork' ? autoJudged : undefined}
          disabled={!activeCard || isArchived}
          onClick={() => activeCard && !isArchived && onClassify(activeCard.cardId, 'artwork')}
          className={`h-8 px-3 text-[12px] border-0 rounded-[5px] cursor-pointer transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent ${
            classification === 'artwork' ? 'font-medium' : 'bg-transparent hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]'
          }`}
          style={{
            backgroundColor: classification === 'artwork' ? 'var(--state-selected)' : 'transparent',
            color: classification === 'artwork' ? selectedColour : 'var(--text-secondary)',
          }}
        >
          <span className="tabular-nums mr-1.5">1</span>Artwork
        </button>
        {!isStudio && (
          <button
            type="button"
            data-testid="classify-view"
            aria-pressed={classification === 'view'}
            data-auto-judged={classification === 'view' && autoJudged ? 'true' : undefined}
            title={classification === 'view' ? autoJudged : undefined}
            disabled={!activeCard || isArchived}
            onClick={() => activeCard && !isArchived && onClassify(activeCard.cardId, 'view')}
            className={`h-8 px-3 text-[12px] border-0 rounded-[5px] cursor-pointer transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent ${
              classification === 'view' ? 'font-medium' : 'bg-transparent hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]'
            }`}
            style={{
              backgroundColor: classification === 'view' ? 'var(--state-selected)' : 'transparent',
              color: classification === 'view' ? selectedColour : 'var(--text-secondary)',
            }}
          >
            <span className="tabular-nums mr-1.5">2</span>View
          </button>
        )}
        <button
          type="button"
          data-testid="classify-other"
          aria-pressed={classification === 'other'}
          disabled={!activeCard || isArchived}
          onClick={() => activeCard && !isArchived && onClassify(activeCard.cardId, 'other')}
          className={`h-8 px-3 text-[12px] border-0 rounded-[5px] cursor-pointer transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent ${
            classification === 'other' ? 'font-medium' : 'bg-transparent hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]'
          }`}
          style={{
            backgroundColor: classification === 'other' ? 'var(--state-selected)' : 'transparent',
            color: classification === 'other' ? 'var(--text-primary)' : 'var(--text-secondary)',
          }}
        >
          <span className="tabular-nums mr-1.5">3</span>Other
        </button>
        <button
          type="button"
          data-testid="classify-exclude"
          aria-pressed={classification === 'exclude'}
          disabled={!activeCard || isArchived}
          title={REJECT_HELP}
          onClick={() => activeCard && !isArchived && onClassify(activeCard.cardId, 'exclude')}
          className={`h-8 px-3 text-[12px] border-0 rounded-[5px] cursor-pointer transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent ${
            classification === 'exclude' ? 'font-medium' : 'bg-transparent hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]'
          }`}
          style={{
            backgroundColor: classification === 'exclude' ? 'var(--state-selected)' : 'transparent',
            color: classification === 'exclude' ? 'var(--text-primary)' : 'var(--text-secondary)',
          }}
        >
          <span className="tabular-nums mr-1.5">X</span>Reject
        </button>

        {candidates.length > 1 && activeCard && (
          <button
            type="button"
            data-testid="classify-next-master"
            disabled={isArchived}
            onClick={() => {
              if (isArchived) return;
              const current = candidates.findIndex((file) => file.imageRole === 'master');
              const next = candidates[(current + 1) % candidates.length];
              if (next) onPickMaster(activeCard.cardId, next.rawFsPath);
            }}
            className="h-8 px-3 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
            style={{ color: 'var(--text-secondary)' }}
          >
            <span className="tabular-nums mr-1.5">M</span>Swap master
          </button>
        )}

        {onClassifyRemaining && remaining > 0 && (
          <button
            type="button"
            data-testid="classify-all-remaining"
            onClick={onClassifyRemaining}
            className="h-8 px-3 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <span className="tabular-nums mr-1.5">A</span>All remaining are Artwork ({remaining})
          </button>
        )}

        <span className="ml-auto text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {isStudio
            ? 'Studio import — every shot is an artwork, other, or rejected; there are no views.'
            : null}
        </span>
      </div>

      <div
        data-testid="classify-progress"
        className="px-4 pt-0.5 pb-2 text-[11px] tabular-nums shrink-0"
        style={{ color: 'var(--text-muted)' }}
      >
        {classified} of {cards.length} shots classified · {rejected} rejected · {needLook}{' '}
        {needLook === 1 ? 'needs' : 'need'} a look
      </div>
    </div>
  );
};
