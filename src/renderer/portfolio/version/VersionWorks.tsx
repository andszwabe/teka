import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PortfolioMaster, PortfolioSnapshotWork, PortfolioVersion } from '../../../shared/ipc';
import { ImageThumb } from '../../components/ImageThumb';
import { computeListWindow } from '../master/model';
import { useOpenRowExtra } from '../master/useOpenRowExtra';
import { imageSrc, mergeOrder, moveItem } from '../shell/model';
import { versionOrder, withFollow, withWorkIncluded } from './model';

const VERSION_WORKS_VIRTUALIZE_THRESHOLD = 50;
const VERSION_WORKS_ROW_HEIGHT = 28;
const VERSION_WORKS_OVERSCAN = 8;
const VERSION_WORKS_DEFAULT_VIEWPORT = 360;

const action =
  'px-1 rounded-[5px] text-[12px] hover:bg-[var(--state-hover)] disabled:opacity-45';
const link = 'text-[11px] underline-offset-2 hover:underline';

interface Props {
  works: PortfolioSnapshotWork[];
  /** Master's order, as shown on the Master tab. */
  masterOrder: string[];
  master: PortfolioMaster;
  version: PortfolioVersion;
  readOnly: boolean;
  change: (edit: (version: PortfolioVersion) => PortfolioVersion) => void;
}

/** Moves a work to another work's place, in the version only. */
export function withWorkMoved(
  version: PortfolioVersion,
  masterOrder: readonly string[],
  workId: string,
  targetId: string,
): PortfolioVersion {
  const current = versionOrder(masterOrder, version.order);
  const from = current.indexOf(workId);
  const to = current.indexOf(targetId);
  if (from < 0 || to < 0 || from === to) return version;
  return { ...version, order: mergeOrder(version.order ?? [], moveItem(current, from, to)) };
}

export const VersionWorks: React.FC<Props> = ({
  works,
  masterOrder,
  master,
  version,
  readOnly,
  change,
}) => {
  const [openPhotos, setOpenPhotos] = useState<string | null>(null);
  const openRow = useOpenRowExtra(openPhotos, VERSION_WORKS_ROW_HEIGHT);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(VERSION_WORKS_DEFAULT_VIEWPORT);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const excludedWorksSet = useMemo(
    () => new Set(master.excludedWorks ?? []),
    [master.excludedWorks],
  );
  const excludedShotsSet = useMemo(() => new Set(master.excludedShots), [master.excludedShots]);
  const selectedSet = useMemo(() => new Set(version.selection.ids), [version.selection.ids]);
  const hiddenShotsSet = useMemo(() => new Set(version.hiddenShots), [version.hiddenShots]);

  const ordered = useMemo(() => {
    const byId = new Map(works.map((w) => [w.id, w]));
    return versionOrder(masterOrder, version.order).flatMap((id) => byId.get(id) ?? []);
  }, [works, masterOrder, version.order]);
  const ids = useMemo(() => ordered.map((w) => w.id), [ordered]);
  const activeIds = useMemo(
    () => ids.filter((id) => !excludedWorksSet.has(id)),
    [ids, excludedWorksSet],
  );

  const virtualized = ordered.length > VERSION_WORKS_VIRTUALIZE_THRESHOLD;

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

  const win = computeListWindow({
    total: ordered.length,
    scrollTop,
    viewportHeight,
    rowHeight: VERSION_WORKS_ROW_HEIGHT,
    overscan: VERSION_WORKS_OVERSCAN,
    threshold: VERSION_WORKS_VIRTUALIZE_THRESHOLD,
    defaultViewport: VERSION_WORKS_DEFAULT_VIEWPORT,
    openRow: { index: ids.indexOf(openPhotos ?? ''), extra: openRow.extra },
  });
  const rendered = ordered.slice(win.start, win.end);

  const list = (
    <ol
      className="flex flex-col"
      style={win.virtualized ? { paddingTop: win.padTop, paddingBottom: win.padBottom } : undefined}
    >
      {rendered.map((work, offset) => {
        const index = win.start + offset;
        const title = work.title || 'Untitled';
        const offInMaster = excludedWorksSet.has(work.id);
        const listed = selectedSet.has(work.id);
        const included = !offInMaster && (version.selection.mode === 'follow' ? !listed : listed);
        return (
          <li
            key={work.id}
            ref={openPhotos === work.id ? openRow.rowRef : undefined}
            data-version-work-id={work.id}
            data-off-in-master={offInMaster ? 'true' : undefined}
            aria-posinset={index + 1}
            aria-setsize={ordered.length}
            className="py-0.5"
          >
            <div className="flex items-center gap-1 text-[12px]">
              <input
                type="checkbox"
                aria-label={offInMaster ? `${title} (off in Master)` : `Include ${title}`}
                title={
                  offInMaster
                    ? 'This work is left out in Master. Include it in Master first.'
                    : undefined
                }
                data-testid={`portfolio-version-include-${work.id}`}
                disabled={readOnly || offInMaster}
                checked={included}
                onChange={(e) => {
                  const include = e.target.checked;
                  change((v) => withWorkIncluded(v, work.id, include));
                }}
              />
              <button
                type="button"
                data-testid={`portfolio-version-photos-${work.id}`}
                aria-expanded={openPhotos === work.id}
                title={`Choose photos of ${title}`}
                className="min-w-0 flex-1 truncate text-left"
                style={included ? undefined : { color: 'var(--text-muted)' }}
                onClick={() => setOpenPhotos(openPhotos === work.id ? null : work.id)}
              >
                {title}
              </button>
              {offInMaster && (
                <span
                  data-testid={`portfolio-version-off-${work.id}`}
                  className="shrink-0 text-[11px]"
                  style={{ color: 'var(--text-muted)' }}
                  title="This work is left out in Master. Include it in Master first."
                >
                  Off in Master
                </span>
              )}
              {([-1, 1] as const).map((step) => (
                <button
                  key={step}
                  type="button"
                  data-testid={`portfolio-version-${step < 0 ? 'up' : 'down'}-${work.id}`}
                  aria-label={`Move ${title} ${step < 0 ? 'up' : 'down'}`}
                  title={
                    readOnly
                      ? 'Read-only'
                      : offInMaster
                        ? 'This work is left out in Master. Include it in Master first.'
                        : index + step < 0
                          ? 'Already first'
                          : index + step >= ids.length
                            ? 'Already last'
                            : `Move ${title} ${step < 0 ? 'up' : 'down'}`
                  }
                  className={action}
                  disabled={
                    readOnly || offInMaster || index + step < 0 || index + step >= ids.length
                  }
                  onClick={() =>
                    change((v) => withWorkMoved(v, masterOrder, work.id, ids[index + step]))
                  }
                >
                  {step < 0 ? '↑' : '↓'}
                </button>
              ))}
            </div>
            {openPhotos === work.id &&
              (work.shots.length === 0 ? (
                <p
                  data-testid={`portfolio-version-no-photos-${work.id}`}
                  className="text-[11px] pl-5 pt-1"
                  style={{ color: 'var(--text-muted)' }}
                >
                  No photos for this work.
                </p>
              ) : (
                <ul className="flex flex-wrap gap-2 pl-5 pt-1">
                  {work.shots.map((shot, n) => {
                    const excluded = offInMaster || excludedShotsSet.has(shot.id);
                    const disabledTitle = offInMaster
                      ? 'This work is left out in Master. Include it in Master first.'
                      : excluded
                        ? 'This photo is excluded on Master. Turn it on in Master first.'
                        : undefined;
                    return (
                      <li key={shot.id} className="w-20">
                        <ImageThumb
                          src={imageSrc(shot.imageKey)}
                          alt={`${title}, photo ${n + 1}`}
                          size="sm"
                        />
                        <label className="flex items-center gap-1 text-[11px] pt-1" title={disabledTitle}>
                          <input
                            type="checkbox"
                            aria-label={
                              excluded
                                ? `${title}, photo ${n + 1} (excluded on Master)`
                                : `Show ${title}, photo ${n + 1}`
                            }
                            data-testid={`portfolio-version-photo-${shot.id}`}
                            disabled={readOnly || excluded}
                            checked={!excluded && !hiddenShotsSet.has(shot.id)}
                            onChange={(e) => {
                              const show = e.target.checked;
                              change((v) => ({
                                ...v,
                                hiddenShots: [
                                  ...v.hiddenShots.filter((id) => id !== shot.id),
                                  ...(show ? [] : [shot.id]),
                                ],
                              }));
                            }}
                          />
                          {excluded ? 'Off in Master' : 'Show'}
                        </label>
                      </li>
                    );
                  })}
                </ul>
              ))}
          </li>
        );
      })}
    </ol>
  );

  return (
    <section aria-label="Works in this version" className="flex flex-col gap-1">
      <h3 className="text-[13px] font-medium">Works</h3>
      <label className="flex items-center gap-2 text-[12px]">
        <input
          type="checkbox"
          data-testid="portfolio-version-follow"
          disabled={readOnly}
          checked={version.selection.mode === 'follow'}
          onChange={(e) => {
            const follow = e.target.checked;
            change((v) => withFollow(v, follow, activeIds));
          }}
        />
        Add new works from Master automatically
      </label>
      <div className="flex items-baseline justify-between gap-2 text-[11px]">
        <span style={{ color: 'var(--text-muted)' }}>
          {version.order ? 'Own order' : 'Order from Master'}
        </span>
        {version.order && (
          <button
            type="button"
            data-testid="portfolio-version-reset-order"
            aria-label="Reset order"
            className={link}
            disabled={readOnly}
            onClick={() =>
              change((v) => {
                const next = { ...v };
                delete next.order;
                return next;
              })
            }
          >
            • Reset
          </button>
        )}
      </div>
      {ordered.length === 0 ? (
        <p
          data-testid="portfolio-version-no-works"
          className="text-[12px]"
          style={{ color: 'var(--text-muted)' }}
        >
          No works in Master yet.
        </p>
      ) : win.virtualized ? (
        <div
          ref={scrollRef}
          data-testid="portfolio-version-works-scroll"
          className="max-h-[360px] overflow-y-auto"
        >
          {list}
        </div>
      ) : (
        list
      )}
    </section>
  );
};
