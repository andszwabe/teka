import React, { useEffect, useMemo, useRef, useState } from 'react';
import { resolveCreators } from '../../shared/creators';
import { clampGridColumns } from '../../shared/grid-density';
import { ONLY_IN_DRIVE_HELP, ONLY_IN_DRIVE_LABEL } from '../../shared/plain-words';
import type {
  ArtworkDetail,
  ArtworkSummary,
  ImageStack as ImageStackModel,
  RecordDisagreement,
} from '../../shared/types';
import {
  formatArtworkTypeLabel,
  joinMultiValues,
  resolveEntryMedia,
  resolveEntryTypes,
} from '../../shared/vocabularies';
import { DisagreementsNotice } from './DisagreementsNotice';
import { EmptyVault } from './EmptyVault';
import { GridDensityControls } from './GridDensityControls';
import { ImageStack } from './ImageStack';
import { ARROW_CARD_FOCUS_CLASS, useArrowCards } from '../lib/arrow-cards';

const MIN_CARD_WIDTH_PX = 64;

export function computeReorderedShotKeys(
  currentKeys: readonly string[],
  sourceKey: string,
  targetKey: string,
): string[] | null {
  const fromIndex = currentKeys.indexOf(sourceKey);
  const toIndex = currentKeys.indexOf(targetKey);
  if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) return null;
  const next = [...currentKeys];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function applyShotOrder(
  stacks: readonly ImageStackModel[],
  orderedKeys: readonly string[] | null,
): ImageStackModel[] {
  if (!orderedKeys) return [...stacks];
  const byKey = new Map<string, ImageStackModel>();
  for (const stack of stacks) {
    byKey.set(stack.shotKey, stack);
  }
  const result: ImageStackModel[] = [];
  const seen = new Set<string>();
  for (const key of orderedKeys) {
    if (seen.has(key)) continue;
    const match = byKey.get(key);
    if (!match) continue;
    seen.add(key);
    result.push(match);
  }
  for (const stack of stacks) {
    if (!seen.has(stack.shotKey)) {
      result.push(stack);
    }
  }
  return result;
}

interface ArtworksViewProps {
  artworks: ArtworkSummary[];
  /** The vault holds no photos at all; an empty list then leads to Import. */
  vaultEmpty?: boolean;
  filtered?: boolean;
  onImport?: () => void;
  detail: ArtworkDetail | null;
  disagreements?: readonly RecordDisagreement[];
  focusedShotKey?: string | null;
  selectedShotKeys: string[];
  onSelectArtwork: (invNo: string | null) => void;
  onOpenEvent: (eventId: string) => void;
  onSelectStack: (shotKey: string) => void;
  /** An arrow key reached this shot. Unlike a click it never changes the selection. */
  onFocusStack?: (shotKey: string) => void;
  onToggleSelectStack?: (shotKey: string) => void;
  onOpenLoupe: (shotKey: string) => void;
  onReorderShots?: (orderedShotKeys: string[]) => Promise<void>;
  gridColumns: number;
  onAdjustGridColumns: (delta: number) => void;
  showStackIndicators?: boolean;
  headingTitle: string;
  headingSubtitle: string;
}

export const ArtworksView: React.FC<ArtworksViewProps> = ({
  artworks,
  vaultEmpty = false,
  filtered = false,
  onImport,
  detail,
  disagreements: disagreementsProp,
  focusedShotKey = null,
  selectedShotKeys,
  onSelectArtwork,
  onOpenEvent,
  onSelectStack,
  onFocusStack,
  onToggleSelectStack,
  onOpenLoupe,
  onReorderShots,
  gridColumns,
  onAdjustGridColumns,
  showStackIndicators = false,
  headingTitle,
  headingSubtitle,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(900);
  const selectedSet = useMemo(() => new Set(selectedShotKeys), [selectedShotKeys]);
  const selectionMode = selectedShotKeys.length > 0;

  const [draggedShotKey, setDraggedShotKey] = useState<string | null>(null);
  const [dropTargetShotKey, setDropTargetShotKey] = useState<string | null>(null);
  const [optimisticOrder, setOptimisticOrder] = useState<string[] | null>(null);
  const [isReordering, setIsReordering] = useState(false);
  const [reorderError, setReorderError] = useState<string | null>(null);
  const draggedShotKeyRef = useRef<string | null>(null);
  /** The order being saved now; `queued` is the order to save after it. */
  const orderSaveRef = useRef<{ queued: string[] | null } | null>(null);
  const activeArtworkInvNo = detail?.artwork.artworkInvNo ?? null;
  const [fetchedDisagreements, setFetchedDisagreements] = useState<RecordDisagreement[]>([]);

  useEffect(() => {
    if (disagreementsProp !== undefined || !activeArtworkInvNo) {
      setFetchedDisagreements([]);
      return;
    }
    if (typeof window === 'undefined' || typeof window.teka?.listDisagreements !== 'function') {
      setFetchedDisagreements([]);
      return;
    }
    let active = true;
    void window.teka
      .listDisagreements({ entityType: 'artwork', entityId: activeArtworkInvNo })
      .then((list) => {
        if (active) setFetchedDisagreements(list);
      })
      .catch(() => {
        if (active) setFetchedDisagreements([]);
      });
    return () => {
      active = false;
    };
  }, [disagreementsProp, activeArtworkInvNo]);

  const artworkDisagreements = useMemo(() => {
    if (!activeArtworkInvNo) return [];
    return (disagreementsProp ?? fetchedDisagreements).filter(
      (item) => item.entityType === 'artwork' && item.entityId === activeArtworkInvNo,
    );
  }, [disagreementsProp, fetchedDisagreements, activeArtworkInvNo]);

  useEffect(() => {
    draggedShotKeyRef.current = null;
    setDraggedShotKey(null);
    setDropTargetShotKey(null);
    setOptimisticOrder(null);
    setIsReordering(false);
    setReorderError(null);
    orderSaveRef.current = null;
  }, [activeArtworkInvNo]);

  const orderedArtworkShots = useMemo(
    () => (detail ? applyShotOrder(detail.artworkShots, optimisticOrder) : []),
    [detail, optimisticOrder],
  );

  /** Puts one image at the place of another, by drag or by keys. Keys may move on while a save runs. */
  const moveShot = (sourceKey: string, targetKey: string) => {
    if (!onReorderShots) return;
    const nextKeys = computeReorderedShotKeys(
      orderedArtworkShots.map((s) => s.shotKey),
      sourceKey,
      targetKey,
    );
    if (!nextKeys) return;
    setOptimisticOrder(nextKeys);
    setReorderError(null);
    if (orderSaveRef.current) {
      orderSaveRef.current.queued = nextKeys;
      return;
    }
    const save: { queued: string[] | null } = { queued: nextKeys };
    orderSaveRef.current = save;
    setIsReordering(true);
    const run = async () => {
      let failure: string | null = null;
      try {
        // Several quick moves are saved as one: only the order they ended in.
        while (save.queued) {
          const order = save.queued;
          save.queued = null;
          await onReorderShots(order);
        }
      } catch (err) {
        failure = err instanceof Error ? err.message : 'Failed to save image order.';
      }
      // Another artwork is open by now, and its order is its own.
      if (orderSaveRef.current !== save) return;
      orderSaveRef.current = null;
      setOptimisticOrder(null);
      setReorderError(failure);
      setIsReordering(false);
    };
    void run();
  };

  useArrowCards({
    containerRef: scrollRef,
    focusedShotKey,
    onFocusShot: onFocusStack,
    onOpenLoupe,
    onMoveShot: moveShot,
  });

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    setContainerWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const targetColumns = clampGridColumns(gridColumns);

  const { columns, gap } = useMemo(() => {
    const usable = Math.max(240, containerWidth - 32);
    const provisionalGap = targetColumns >= 6 ? 8 : 16;
    const maxFitting = Math.max(
      1,
      Math.floor((usable + provisionalGap) / (MIN_CARD_WIDTH_PX + provisionalGap)),
    );
    const effective = Math.min(targetColumns, maxFitting);
    return {
      columns: effective,
      gap: effective >= 6 ? 8 : 16,
    };
  }, [containerWidth, targetColumns]);

  const groupedByYear = useMemo(() => {
    const byYear = new Map<string, ArtworkSummary[]>();
    for (const art of artworks) {
      const yr = art.year && art.year.trim() ? art.year.trim() : 'Undated';
      const bucket = byYear.get(yr);
      if (bucket) bucket.push(art);
      else byYear.set(yr, [art]);
    }
    return Array.from(byYear.entries()).sort(([a], [b]) => {
      if (a === 'Undated') return 1;
      if (b === 'Undated') return -1;
      return b.localeCompare(a);
    });
  }, [artworks]);

  if (detail) {
    const { artwork, eventImages, events, hasNoEvents } = detail;
    const canReorderArtworkShots = Boolean(onReorderShots && orderedArtworkShots.length > 1);
    const creatorsLabel = resolveCreators(artwork).join(', ');
    const mediaLabel = joinMultiValues(resolveEntryMedia(artwork));
    const typesLabel = resolveEntryTypes(artwork).map(formatArtworkTypeLabel).join('; ');
    const metaLine = [
      creatorsLabel || null,
      artwork.year,
      artwork.dimensionsRaw,
      mediaLabel || null,
      typesLabel || null,
    ]
      .filter(Boolean)
      .join(' · ');

    const renderSection = (
      testId: string,
      label: string,
      items: ImageStackModel[],
      emptyText?: string,
      reorderable = false,
    ) => {
      if (items.length === 0 && !emptyText) return null;
      return (
        <section key={testId} data-testid={testId} className="flex flex-col gap-3">
          <div
            className="flex items-baseline justify-between border-b pb-1.5"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <h2 className="font-editorial text-[18px] font-normal m-0">{label}</h2>
            <div className="flex items-center gap-3">
              {reorderable && (
                <span
                  data-testid="artwork-reorder-hint"
                  className="text-[11px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {isReordering ? 'Saving order…' : 'Drag to reorder, or Shift + arrow keys'}
                </span>
              )}
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {items.length}
              </span>
            </div>
          </div>
          {reorderable && reorderError && (
            <div
              data-testid="artwork-reorder-error"
              role="alert"
              className="text-[11px] px-2.5 py-1.5 border"
              style={{
                borderColor: 'var(--border-strong)',
                backgroundColor: 'var(--surface-panel)',
                color: 'var(--text-primary)',
              }}
            >
              {reorderError}
            </div>
          )}
          {items.length === 0 ? (
            <div className="text-[12px] py-2" style={{ color: 'var(--text-muted)' }}>
              {emptyText}
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: `repeat(${Math.min(columns, 5)}, minmax(0, 1fr))`,
                gap: `${gap}px`,
              }}
            >
              {items.map((stack) => (
                <ImageStack
                  key={stack.shotKey}
                  stack={stack}
                  arrowCard
                  focused={focusedShotKey === stack.shotKey}
                  selected={selectedSet.has(stack.shotKey)}
                  selectionMode={selectionMode}
                  compact={columns >= 6}
                  showStackIndicators={showStackIndicators}
                  onSelect={() => onSelectStack(stack.shotKey)}
                  onToggleSelect={
                    onToggleSelectStack ? () => onToggleSelectStack(stack.shotKey) : undefined
                  }
                  onOpenLoupe={() => onOpenLoupe(stack.shotKey)}
                  draggable={reorderable ? !isReordering : undefined}
                  isDragging={reorderable ? draggedShotKey === stack.shotKey : undefined}
                  isDropTarget={
                    reorderable
                      ? dropTargetShotKey === stack.shotKey && draggedShotKey !== stack.shotKey
                      : undefined
                  }
                  onDragStart={
                    reorderable
                      ? (e) => {
                          if (isReordering) {
                            e.preventDefault();
                            return;
                          }
                          draggedShotKeyRef.current = stack.shotKey;
                          setDraggedShotKey(stack.shotKey);
                          setReorderError(null);
                          if (e.dataTransfer) {
                            e.dataTransfer.effectAllowed = 'move';
                            e.dataTransfer.setData('application/x-teka-shot-key', stack.shotKey);
                            e.dataTransfer.setData('text/plain', stack.shotKey);
                          }
                        }
                      : undefined
                  }
                  onDragOver={
                    reorderable
                      ? (e) => {
                          e.preventDefault();
                          if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                          const source = draggedShotKeyRef.current;
                          if (source && source !== stack.shotKey) setDropTargetShotKey(stack.shotKey);
                        }
                      : undefined
                  }
                  onDragLeave={
                    reorderable
                      ? (e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                            setDropTargetShotKey((prev) => (prev === stack.shotKey ? null : prev));
                          }
                        }
                      : undefined
                  }
                  onDrop={
                    reorderable
                      ? (e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          const source =
                            draggedShotKeyRef.current ||
                            e.dataTransfer?.getData('application/x-teka-shot-key') ||
                            e.dataTransfer?.getData('text/plain') ||
                            null;
                          draggedShotKeyRef.current = null;
                          setDraggedShotKey(null);
                          setDropTargetShotKey(null);
                          if (!source || isReordering) return;
                          moveShot(source, stack.shotKey);
                        }
                      : undefined
                  }
                  onDragEnd={
                    reorderable
                      ? () => {
                          draggedShotKeyRef.current = null;
                          setDraggedShotKey(null);
                          setDropTargetShotKey(null);
                        }
                      : undefined
                  }
                />
              ))}
            </div>
          )}
        </section>
      );
    };

    return (
      <main data-testid="artwork-detail-view" className="flex-1 flex flex-col min-w-0 min-h-0">
        <div
          className="px-6 py-4 border-b flex items-center justify-between gap-4 shrink-0"
          style={{
            backgroundColor: 'var(--surface-app)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="min-w-0 flex flex-col gap-1">
            <button
              type="button"
              data-testid="artwork-detail-back"
              onClick={() => onSelectArtwork(null)}
              className="self-start text-[11px] px-2 py-0.5 border cursor-pointer mb-1"
              style={{
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-secondary)',
                backgroundColor: 'var(--surface-panel)',
              }}
            >
              ← All Artworks
            </button>
            <h1 className="font-editorial text-[26px] font-normal leading-tight truncate m-0">
              {artwork.title}
            </h1>
            {metaLine && (
              <p className="text-[12px] m-0 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                {metaLine}
              </p>
            )}
          </div>
          <div className="text-[12px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
            {artwork.stackSummary?.totalStacks ?? artwork.stackCount}{' '}
            {(artwork.stackSummary?.totalStacks ?? artwork.stackCount) === 1 ? 'shot' : 'shots'}
          </div>
        </div>

        <div ref={scrollRef} className="flex-1 overflow-y-auto px-6 py-5 flex flex-col gap-6">
          <DisagreementsNotice disagreements={artworkDisagreements} />
          {/* Unified artwork image section (N-14): no separate Thumbnail + Artwork shots */}
          {renderSection(
            'artwork-detail-shots',
            'Images',
            orderedArtworkShots,
            'No images for this artwork',
            canReorderArtworkShots,
          )}

          {/* (c) Event images visibly containing this artwork */}
          {renderSection(
            'artwork-detail-event-images',
            'Event images',
            eventImages,
          )}

          {/* Appears in (Events) */}
          <section
            data-testid="artwork-appears-in"
            className="border p-4 flex flex-col gap-2"
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <div
              className="text-[10px] uppercase tracking-[0.08em]"
              style={{ color: 'var(--text-muted)' }}
            >
              Appears in
            </div>
            {hasNoEvents ? (
              <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                Not in any event
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {events.map((ev) => (
                  <button
                    key={ev.eventId}
                    type="button"
                    data-testid="artwork-event-link"
                    onClick={() => onOpenEvent(ev.eventId)}
                    className="px-3 py-1.5 border text-left cursor-pointer flex items-center gap-2 transition-colors hover:bg-[var(--surface-subtle)]"
                    style={{
                      backgroundColor: 'var(--surface-app)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <span className="font-editorial text-[14px]">{ev.title}</span>
                    {(ev.year || ev.venue || ev.kind) && (
                      <span
                        className="text-[11px] tabular-nums"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {[ev.kind, ev.year, ev.venue].filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      </main>
    );
  }

  return (
    <main data-testid="artworks-browse-view" className="flex-1 flex flex-col min-w-0 min-h-0">
      {/* Section Header */}
      <div
        className="px-6 py-4 border-b flex items-baseline justify-between gap-4 shrink-0"
        style={{
          backgroundColor: 'var(--surface-app)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="min-w-0">
          <h1 className="font-editorial text-[24px] font-normal leading-tight truncate m-0">
            {headingTitle}
          </h1>
          <p className="text-[12px] mt-0.5 mb-0 truncate" style={{ color: 'var(--text-secondary)' }}>
            {headingSubtitle}
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <GridDensityControls
            gridColumns={gridColumns}
            onAdjustGridColumns={onAdjustGridColumns}
          />
          <div className="text-[12px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {artworks.length} {artworks.length === 1 ? 'artwork' : 'artworks'}
          </div>
        </div>
      </div>

      {/* Artworks Grid */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4">
        {artworks.length === 0 ? (
          <EmptyVault
            vaultEmpty={vaultEmpty}
            what="artworks"
            filtered={filtered}
            onImport={onImport}
          />
        ) : (
          <div className="flex flex-col gap-6">
            {groupedByYear.map(([yr, group]) => (
              <section key={yr} className="flex flex-col gap-3">
                <div
                  data-testid="year-group-header"
                  data-year={yr}
                  className="flex items-baseline justify-between border-b pb-1.5"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <h2 className="font-editorial text-[19px] font-normal leading-none m-0">{yr}</h2>
                  <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {group.length} {group.length === 1 ? 'artwork' : 'artworks'}
                  </span>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                    gap: `${gap}px`,
                  }}
                >
                  {group.map((art) => {
                    const thumb = art.thumbnailFile ?? null;
                    const isCloud = Boolean(thumb?.isDataless);
                    const thumbUrl =
                      thumb && !isCloud
                        ? `thumb://asset/${encodeURIComponent(thumb.fileId)}?size=grid`
                        : null;
                    const compact = columns >= 6;
                    const eventCount = art.events?.length ?? 0;

                    return (
                      <button
                        key={art.artworkInvNo}
                        type="button"
                        data-testid="artwork-card"
                        data-artwork-inv-no={art.artworkInvNo}
                        data-arrow-card="true"
                        onClick={() => onSelectArtwork(art.artworkInvNo)}
                        className={`text-left flex flex-col border cursor-pointer select-none ${ARROW_CARD_FOCUS_CLASS} transition-colors min-w-0 overflow-hidden p-0`}
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      >
                        <div
                          className="relative w-full aspect-square flex items-center justify-center overflow-hidden border-b"
                          style={{
                            backgroundColor: 'transparent',
                            borderColor: 'var(--border-hairline)',
                          }}
                        >
                          {isCloud ? (
                            <span
                              title={ONLY_IN_DRIVE_HELP}
                              className="text-[10px] uppercase tracking-[0.06em] px-2 text-center"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {ONLY_IN_DRIVE_LABEL}
                            </span>
                          ) : thumbUrl ? (
                            <img
                              src={thumbUrl}
                              alt={art.title}
                              decoding="async"
                              className={`w-full h-full object-contain ${compact ? 'p-1' : 'p-2'}`}
                            />
                          ) : (
                            <span
                              className="text-[10px] uppercase tracking-[0.06em] px-2 text-center"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              No display shot
                            </span>
                          )}

                          {art.missingDisplayShot && (
                            <span
                              data-testid="missing-display-shot-badge"
                              className="absolute top-2 left-2 px-1.5 py-0.5 text-[9px] uppercase tracking-[0.06em] border"
                              style={{
                                backgroundColor: 'var(--surface-panel)',
                                borderColor: 'var(--border-strong)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              Missing display shot
                            </span>
                          )}
                        </div>

                        <div
                          className={`${compact ? 'px-2 py-1.5' : 'px-2.5 py-2'} flex flex-col gap-0.5 min-w-0`}
                        >
                          <div
                            className={`${compact ? 'text-[11px]' : 'text-[13px]'} font-medium truncate`}
                            title={art.title}
                          >
                            {art.title}
                          </div>
                          <div
                            className={`${compact ? 'text-[10px]' : 'text-[11px]'} truncate tabular-nums`}
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            {[
                              art.year,
                              art.dimensionsRaw,
                              joinMultiValues(resolveEntryMedia(art)) || null,
                            ]
                              .filter(Boolean)
                              .join(' · ') || 'Artwork'}
                          </div>
                          {!compact && (
                            <div
                              className="text-[10px] truncate tabular-nums"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {art.stackSummary?.totalStacks ?? art.stackCount}{' '}
                              {(art.stackSummary?.totalStacks ?? art.stackCount) === 1
                                ? 'shot'
                                : 'shots'}
                              {eventCount > 0
                                ? ` · ${eventCount} ${eventCount === 1 ? 'event' : 'events'}`
                                : ''}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </main>
  );
};
