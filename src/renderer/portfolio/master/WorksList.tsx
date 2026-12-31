import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PortfolioMaster, PortfolioSnapshotWork } from '../../../shared/ipc';
import { ImageThumb } from '../../components/ImageThumb';
import { coverShot, imageSrc, moveItem, withWorksExcluded } from '../shell/model';
import type { PortfolioController } from '../shell/usePortfolio';
import { computeListWindow, filterWorks, type WorksFilter } from './model';
import { useKeepWorksFocus } from './useKeepWorksFocus';
import { useOpenRowExtra } from './useOpenRowExtra';

export const WORKS_VIRTUALIZE_THRESHOLD = 40;
export const WORKS_ROW_HEIGHT = 76;
export const WORKS_OVERSCAN = 6;
export const WORKS_DEFAULT_VIEWPORT = 520;

const action =
  'px-1.5 py-0.5 rounded-[5px] text-[12px] hover:bg-[var(--state-hover)] disabled:opacity-45';

interface WorkRowProps {
  work: PortfolioSnapshotWork;
  index: number;
  total: number;
  excluded: boolean;
  isFiltered: boolean;
  readOnly: boolean;
  master: PortfolioMaster;
  excludedShotsSet: ReadonlySet<string>;
  photosOpen: boolean;
  onTogglePhotos: (workId: string) => void;
  onTogglePhoto: (shotId: string, show: boolean) => void;
  onToggleExcluded: (workId: string, exclude: boolean) => void;
  onMove: (from: number, to: number) => void;
  onDragStartWork: (workId: string) => void;
  onDropOnIndex: (index: number) => void;
  openArtwork: (invNo: string) => void;
  rowRef?: React.Ref<HTMLLIElement>;
}

const WorkRow: React.FC<WorkRowProps> = React.memo(
  ({
    work,
    index,
    total,
    excluded,
    isFiltered,
    readOnly,
    master,
    excludedShotsSet,
    photosOpen,
    onTogglePhotos,
    onTogglePhoto,
    onToggleExcluded,
    onMove,
    onDragStartWork,
    onDropOnIndex,
    openArtwork,
    rowRef,
  }) => {
    const cover = coverShot(work, master, excludedShotsSet);
    const meta = [work.creators.join(', '), work.year].filter(Boolean).join(' · ');
    const title = work.title || 'Untitled';
    const shotCount = work.shots.length;
    const shownCount = work.shots.reduce((n, s) => n + (excludedShotsSet.has(s.id) ? 0 : 1), 0);
    const noun = shotCount === 1 ? 'photo' : 'photos';
    const photoLabel =
      shownCount === shotCount ? `${shotCount} ${noun}` : `${shownCount} of ${shotCount} ${noun}`;
    const reorderDisabled = readOnly || isFiltered;

    return (
      <li
        ref={rowRef}
        data-testid={`portfolio-work-${work.id}`}
        data-work-id={work.id}
        data-excluded={excluded ? 'true' : 'false'}
        aria-posinset={index + 1}
        aria-setsize={total}
        draggable={!reorderDisabled}
        onDragStart={(e) => {
          onDragStartWork(work.id);
          e.dataTransfer?.setData('text/plain', work.id);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          onDropOnIndex(index);
        }}
        className="py-1.5"
      >
        <div className="flex items-center gap-3">
          <div className={`w-16 shrink-0${excluded ? ' opacity-60' : ''}`}>
            <ImageThumb src={cover ? imageSrc(cover.imageKey) : null} alt={title} size="sm" />
          </div>
          <div className="min-w-0 flex-1">
            <button
              type="button"
              className="block max-w-full truncate text-[13px] text-left"
              style={excluded ? { color: 'var(--text-muted)' } : undefined}
              title={`Open ${title} in Browse`}
              onClick={() => openArtwork(work.id)}
            >
              {title}
            </button>
            <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
              {meta}
            </div>
            <button
              type="button"
              data-testid={`portfolio-photos-${work.id}`}
              aria-label={`${photoLabel} for ${title}`}
              aria-expanded={photosOpen}
              className="text-[11px]"
              style={{ color: 'var(--text-muted)' }}
              onClick={() => onTogglePhotos(work.id)}
            >
              {photoLabel}
            </button>
          </div>
          {excluded && (
            <span
              data-testid={`portfolio-work-status-${work.id}`}
              className="text-[11px] shrink-0"
              style={{ color: 'var(--text-muted)' }}
            >
              Left out
            </span>
          )}
          <button
            type="button"
            data-testid={`portfolio-up-${work.id}`}
            aria-label={`Move ${title} up`}
            title={
              readOnly
                ? 'Read-only'
                : isFiltered
                  ? 'Show all works to change order'
                  : index === 0
                    ? 'Already first'
                    : `Move ${title} up`
            }
            className={action}
            disabled={reorderDisabled || index === 0}
            onClick={() => onMove(index, index - 1)}
          >
            ↑
          </button>
          <button
            type="button"
            data-testid={`portfolio-down-${work.id}`}
            aria-label={`Move ${title} down`}
            title={
              readOnly
                ? 'Read-only'
                : isFiltered
                  ? 'Show all works to change order'
                  : index === total - 1
                    ? 'Already last'
                    : `Move ${title} down`
            }
            className={action}
            disabled={reorderDisabled || index === total - 1}
            onClick={() => onMove(index, index + 1)}
          >
            ↓
          </button>
          <button
            type="button"
            data-testid={`portfolio-work-toggle-${work.id}`}
            aria-label={excluded ? `Include ${title}` : `Leave ${title} out`}
            className={`${action} shrink-0 whitespace-nowrap`}
            disabled={readOnly}
            onClick={() => onToggleExcluded(work.id, !excluded)}
          >
            {excluded ? 'Include' : 'Leave out'}
          </button>
        </div>
        {photosOpen &&
          (work.shots.length === 0 ? (
            <p
              data-testid={`portfolio-work-no-photos-${work.id}`}
              className="text-[11px] pl-[76px] pt-1"
              style={{ color: 'var(--text-muted)' }}
            >
              No photos for this work.
            </p>
          ) : (
            <ul className="flex flex-wrap gap-3 pl-[76px] pt-2">
              {work.shots.map((shot, n) => (
                <li key={shot.id} className="w-20">
                  <ImageThumb
                    src={imageSrc(shot.imageKey)}
                    alt={`${title}, photo ${n + 1}`}
                    size="sm"
                  />
                  <label className="flex items-center gap-1 text-[11px] pt-1">
                    <input
                      type="checkbox"
                      aria-label={`Include ${title}, photo ${n + 1}`}
                      data-testid={`portfolio-photo-${shot.id}`}
                      checked={!excludedShotsSet.has(shot.id)}
                      disabled={readOnly}
                      onChange={(e) => onTogglePhoto(shot.id, e.target.checked)}
                    />
                    Include
                  </label>
                </li>
              ))}
            </ul>
          ))}
      </li>
    );
  },
);

interface Props {
  portfolio: PortfolioController;
  openArtwork: (invNo: string) => void;
}

export const WorksList: React.FC<Props> = ({ portfolio, openArtwork }) => {
  const { data, order } = portfolio;
  const [openPhotos, setOpenPhotos] = useState<string | null>(null);
  const openRow = useOpenRowExtra(openPhotos, WORKS_ROW_HEIGHT);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<WorksFilter>('all');
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(WORKS_DEFAULT_VIEWPORT);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const draggedRef = useRef<string | null>(null);

  const master = data?.master.data;
  const readOnly = data?.master.readOnly ?? true;
  const snapshotWorks = data?.snapshot.works;

  const excludedSet = useMemo(() => new Set(master?.excludedWorks ?? []), [master?.excludedWorks]);
  const excludedShotsSet = useMemo(
    () => new Set(master?.excludedShots ?? []),
    [master?.excludedShots],
  );
  const allWorks = useMemo(() => {
    if (!snapshotWorks) return [];
    const byId = new Map(snapshotWorks.map((w) => [w.id, w]));
    return order.flatMap((id) => byId.get(id) ?? []);
  }, [snapshotWorks, order]);
  const allIds = useMemo(() => allWorks.map((w) => w.id), [allWorks]);

  const { shown, counts } = useMemo(
    () => filterWorks(allWorks, excludedSet, query, filter),
    [allWorks, excludedSet, query, filter],
  );
  const isFiltered = query.trim() !== '' || filter !== 'all';
  const shownIds = useMemo(() => shown.map((w) => w.id), [shown]);
  const includedShownCount = useMemo(
    () => shown.reduce((n, w) => n + (excludedSet.has(w.id) ? 0 : 1), 0),
    [shown, excludedSet],
  );
  const excludedShownCount = shown.length - includedShownCount;

  const virtualized = shown.length > WORKS_VIRTUALIZE_THRESHOLD;

  useEffect(() => {
    setScrollTop(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [query, filter]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!virtualized || !container) return undefined;
    if (container.clientHeight > 0) {
      setViewportHeight(container.clientHeight);
    }
    const onScroll = () => setScrollTop(container.scrollTop);
    container.addEventListener('scroll', onScroll, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(([entry]) => {
        if (entry.contentRect.height > 0) {
          setViewportHeight(entry.contentRect.height);
        }
      });
      observer.observe(container);
    }
    return () => {
      container.removeEventListener('scroll', onScroll);
      observer?.disconnect();
    };
  }, [virtualized]);

  const allIdsRef = useRef(allIds);
  allIdsRef.current = allIds;

  const move = useCallback(
    (from: number, to: number) => {
      const ids = allIdsRef.current;
      if (readOnly || from === to || from < 0 || to < 0 || to >= ids.length) return;
      void portfolio.reorder(moveItem(ids, from, to));
    },
    [readOnly, portfolio.reorder],
  );

  const togglePhoto = useCallback(
    (shotId: string, show: boolean) =>
      void portfolio.saveMaster((m) => ({
        ...m,
        excludedShots: show
          ? m.excludedShots.filter((id) => id !== shotId)
          : [...m.excludedShots.filter((id) => id !== shotId), shotId],
      })),
    [portfolio.saveMaster],
  );

  const toggleExcluded = useCallback(
    (workId: string, exclude: boolean) =>
      void portfolio.saveMaster((m) => withWorksExcluded(m, [workId], exclude)),
    [portfolio.saveMaster],
  );

  const togglePhotos = useCallback(
    (workId: string) => setOpenPhotos((prev) => (prev === workId ? null : workId)),
    [],
  );

  const onDragStartWork = useCallback((workId: string) => {
    draggedRef.current = workId;
  }, []);

  const onDropOnIndex = useCallback(
    (targetIndex: number) => {
      const from = allIdsRef.current.indexOf(draggedRef.current ?? '');
      draggedRef.current = null;
      move(from, targetIndex);
    },
    [move],
  );

  const scrollToRow = (index: number) => {
    const openIndex = shownIds.indexOf(openPhotos ?? '');
    const top =
      index * WORKS_ROW_HEIGHT + (openIndex >= 0 && openIndex < index ? openRow.extra : 0);
    if (scrollRef.current) scrollRef.current.scrollTop = top;
    setScrollTop(top);
  };
  const focusProps = useKeepWorksFocus({ shownIds, filter, scrollToRow });

  if (!data || !master) return null;

  const win = computeListWindow({
    total: shown.length,
    scrollTop,
    viewportHeight,
    rowHeight: WORKS_ROW_HEIGHT,
    overscan: WORKS_OVERSCAN,
    threshold: WORKS_VIRTUALIZE_THRESHOLD,
    defaultViewport: WORKS_DEFAULT_VIEWPORT,
    openRow: { index: shown.findIndex((w) => w.id === openPhotos), extra: openRow.extra },
  });
  const renderedWorks = shown.slice(win.start, win.end);

  const filterOptions: ReadonlyArray<readonly [WorksFilter, string, number]> = [
    ['all', 'All', counts.all],
    ['included', 'Included', counts.included],
    ['left-out', 'Left out', counts.leftOut],
  ];

  const list = (
    <ol
      className="flex flex-col"
      style={win.virtualized ? { paddingTop: win.padTop, paddingBottom: win.padBottom } : undefined}
    >
      {renderedWorks.map((work, offset) => {
        const index = win.start + offset;
        return (
          <WorkRow
            key={work.id}
            work={work}
            index={index}
            total={shown.length}
            excluded={excludedSet.has(work.id)}
            isFiltered={isFiltered}
            readOnly={readOnly}
            master={master}
            excludedShotsSet={excludedShotsSet}
            photosOpen={openPhotos === work.id}
            onTogglePhotos={togglePhotos}
            onTogglePhoto={togglePhoto}
            onToggleExcluded={toggleExcluded}
            onMove={move}
            onDragStartWork={onDragStartWork}
            onDropOnIndex={onDropOnIndex}
            openArtwork={openArtwork}
            rowRef={openPhotos === work.id ? openRow.rowRef : undefined}
          />
        );
      })}
    </ol>
  );

  return (
    <section aria-label="Works" className="flex flex-col gap-2" {...focusProps}>
      <h2 className="text-[15px] font-medium">Works</h2>
      <div className="flex items-center gap-2">
        <input
          type="text"
          data-testid="portfolio-works-search"
          aria-label="Search works by title"
          placeholder="Search by title"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query) {
              e.preventDefault();
              e.stopPropagation();
              setQuery('');
            }
          }}
          className="min-w-0 flex-1 max-w-xs bg-transparent text-[13px] py-1 border-b border-[var(--border-hairline)] outline-none focus:border-[var(--border-strong)]"
        />
        {query && (
          <button
            type="button"
            data-testid="portfolio-works-search-clear"
            aria-label="Clear search"
            className={action}
            onClick={() => setQuery('')}
          >
            Clear
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Filter works" className="flex flex-wrap items-center gap-1">
          {filterOptions.map(([key, label, count]) => {
            const active = filter === key;
            return (
              <button
                key={key}
                type="button"
                data-testid={`portfolio-works-filter-${key}`}
                aria-pressed={active}
                onClick={() => setFilter(key)}
                className={`px-2 py-0.5 rounded-[5px] text-[12px] tabular-nums ${
                  active
                    ? 'bg-[var(--state-selected)] font-medium'
                    : 'hover:bg-[var(--state-hover)]'
                }`}
                style={active ? undefined : { color: 'var(--text-secondary)' }}
              >
                {label} ({count})
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="portfolio-works-bulk-exclude"
            aria-label={
              includedShownCount === 1
                ? 'Leave out 1 shown work'
                : `Leave out ${includedShownCount} shown works`
            }
            className={action}
            disabled={readOnly || includedShownCount === 0}
            onClick={() => void portfolio.saveMaster((m) => withWorksExcluded(m, shownIds, true))}
          >
            Leave out shown
          </button>
          <button
            type="button"
            data-testid="portfolio-works-bulk-include"
            aria-label={
              excludedShownCount === 1
                ? 'Include 1 shown work'
                : `Include ${excludedShownCount} shown works`
            }
            className={action}
            disabled={readOnly || excludedShownCount === 0}
            onClick={() => void portfolio.saveMaster((m) => withWorksExcluded(m, shownIds, false))}
          >
            Include shown
          </button>
        </div>
      </div>
      {shown.length === 0 ? (
        <p
          data-testid="portfolio-works-empty"
          className="py-4 text-[12px]"
          style={{ color: 'var(--text-muted)' }}
        >
          {query.trim()
            ? 'No works match your search.'
            : filter === 'left-out'
              ? 'No works are left out.'
              : 'No works are included.'}
        </p>
      ) : win.virtualized ? (
        <div
          ref={scrollRef}
          data-testid="portfolio-works-scroll"
          className="max-h-[540px] overflow-y-auto"
        >
          {list}
        </div>
      ) : (
        list
      )}
    </section>
  );
};
