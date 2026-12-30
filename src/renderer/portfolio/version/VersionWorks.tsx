import React, { useState } from 'react';
import type { PortfolioMaster, PortfolioSnapshotWork, PortfolioVersion } from '../../../shared/ipc';
import { ImageThumb } from '../../components/ImageThumb';
import { imageSrc, mergeOrder, moveItem } from '../shell/model';
import { isIncluded, versionOrder, withFollow, withWorkIncluded } from './model';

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
  const byId = new Map(works.map((w) => [w.id, w]));
  const ordered = versionOrder(masterOrder, version.order).flatMap((id) => byId.get(id) ?? []);
  const ids = ordered.map((w) => w.id);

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
            change((v) => withFollow(v, follow, ids));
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
      ) : (
        <ol className="flex flex-col">
          {ordered.map((work, index) => {
            const title = work.title || 'Untitled';
            const included = isIncluded(version, work.id);
            return (
              <li key={work.id} data-version-work-id={work.id} className="py-0.5">
                <div className="flex items-center gap-1 text-[12px]">
                  <input
                    type="checkbox"
                    aria-label={`Include ${title}`}
                    data-testid={`portfolio-version-include-${work.id}`}
                    disabled={readOnly}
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
                  {([-1, 1] as const).map((step) => (
                    <button
                      key={step}
                      type="button"
                      data-testid={`portfolio-version-${step < 0 ? 'up' : 'down'}-${work.id}`}
                      aria-label={`Move ${title} ${step < 0 ? 'up' : 'down'}`}
                      title={
                        readOnly
                          ? 'Read-only'
                          : index + step < 0
                            ? 'Already first'
                            : index + step >= ids.length
                              ? 'Already last'
                              : `Move ${title} ${step < 0 ? 'up' : 'down'}`
                      }
                      className={action}
                      disabled={readOnly || index + step < 0 || index + step >= ids.length}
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
                        const excluded = master.excludedShots.includes(shot.id);
                        return (
                          <li key={shot.id} className="w-20">
                            <ImageThumb
                              src={imageSrc(shot.imageKey)}
                              alt={`${title}, photo ${n + 1}`}
                              size="sm"
                            />
                            <label
                              className="flex items-center gap-1 text-[11px] pt-1"
                              title={
                                excluded
                                  ? 'This photo is excluded on Master. Turn it on in Master first.'
                                  : undefined
                              }
                            >
                              <input
                                type="checkbox"
                                aria-label={
                                  excluded
                                    ? `${title}, photo ${n + 1} (excluded on Master)`
                                    : `Show ${title}, photo ${n + 1}`
                                }
                                data-testid={`portfolio-version-photo-${shot.id}`}
                                disabled={readOnly || excluded}
                                checked={!excluded && !version.hiddenShots.includes(shot.id)}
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
      )}
    </section>
  );
};
