import React, { useRef, useState } from 'react';
import type { PortfolioSnapshotWork } from '../../../shared/ipc';
import { ImageThumb } from '../../components/ImageThumb';
import { coverShot, imageSrc, moveItem } from '../shell/model';
import type { PortfolioController } from '../shell/usePortfolio';

const action =
  'px-1.5 py-0.5 rounded-[5px] text-[12px] hover:bg-[var(--state-hover)] disabled:opacity-45';

interface Props {
  portfolio: PortfolioController;
  openArtwork: (invNo: string) => void;
}

export const WorksList: React.FC<Props> = ({ portfolio, openArtwork }) => {
  const { data, order, pendingRemoval } = portfolio;
  const [openPhotos, setOpenPhotos] = useState<string | null>(null);
  const draggedRef = useRef<string | null>(null);
  if (!data) return null;

  const master = data.master.data;
  const readOnly = data.master.readOnly;
  const byId = new Map(data.snapshot.works.map((w) => [w.id, w]));
  const works = order.flatMap((id) => byId.get(id) ?? []);
  const ids = works.map((w) => w.id);

  const move = (from: number, to: number) => {
    if (readOnly || from === to || from < 0 || to < 0 || to >= ids.length) return;
    void portfolio.reorder(moveItem(ids, from, to));
  };

  const togglePhoto = (shotId: string, show: boolean) =>
    void portfolio.saveMaster((m) => ({
      ...m,
      excludedShots: show
        ? m.excludedShots.filter((id) => id !== shotId)
        : [...m.excludedShots.filter((id) => id !== shotId), shotId],
    }));

  const photoLabel = (work: PortfolioSnapshotWork) => {
    const total = work.shots.length;
    const shown = work.shots.filter((s) => !master.excludedShots.includes(s.id)).length;
    const noun = total === 1 ? 'photo' : 'photos';
    return shown === total ? `${total} ${noun}` : `${shown} of ${total} ${noun}`;
  };

  return (
    <section aria-label="Works">
      <h2 className="text-[15px] font-medium mb-2">Works</h2>
      <ol className="flex flex-col">
        {works.map((work, index) => {
          const cover = coverShot(work, master);
          const meta = [work.creators.join(', '), work.year].filter(Boolean).join(' · ');
          const title = work.title || 'Untitled';
          const shared = pendingRemoval?.workId === work.id ? pendingRemoval.alsoRemoved : null;
          return (
            <li
              key={work.id}
              data-testid={`portfolio-work-${work.id}`}
              data-work-id={work.id}
              draggable={!readOnly}
              onDragStart={(e) => {
                draggedRef.current = work.id;
                e.dataTransfer?.setData('text/plain', work.id);
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const from = ids.indexOf(draggedRef.current ?? '');
                draggedRef.current = null;
                move(from, index);
              }}
              className="py-1.5"
            >
              <div className="flex items-center gap-3">
                <div className="w-16 shrink-0">
                  <ImageThumb src={cover ? imageSrc(cover.imageKey) : null} alt={title} size="sm" />
                </div>
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    className="block max-w-full truncate text-[13px] text-left"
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
                    aria-label={`${photoLabel(work)} for ${title}`}
                    aria-expanded={openPhotos === work.id}
                    className="text-[11px]"
                    style={{ color: 'var(--text-muted)' }}
                    onClick={() => setOpenPhotos(openPhotos === work.id ? null : work.id)}
                  >
                    {photoLabel(work)}
                  </button>
                </div>
                <button
                  type="button"
                  data-testid={`portfolio-up-${work.id}`}
                  aria-label={`Move ${title} up`}
                  title={readOnly ? 'Read-only' : index === 0 ? 'Already first' : `Move ${title} up`}
                  className={action}
                  disabled={readOnly || index === 0}
                  onClick={() => move(index, index - 1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  data-testid={`portfolio-down-${work.id}`}
                  aria-label={`Move ${title} down`}
                  title={readOnly ? 'Read-only' : index === works.length - 1 ? 'Already last' : `Move ${title} down`}
                  className={action}
                  disabled={readOnly || index === works.length - 1}
                  onClick={() => move(index, index + 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  data-testid={`portfolio-remove-${work.id}`}
                  aria-label={`Remove ${title} from portfolio`}
                  className={action}
                  disabled={readOnly || portfolio.saving}
                  onClick={() => void portfolio.removeWork(work.id)}
                >
                  Remove
                </button>
              </div>
              {shared && (
                <p className="text-[12px] pl-[76px] pt-1" data-testid="portfolio-remove-confirm">
                  This work shares its Portfolio photo with{' '}
                  {shared.map((id) => byId.get(id)?.title || 'another work').join(', ')}. Removing it
                  takes them out too.{' '}
                  <button
                    type="button"
                    data-testid="portfolio-remove-all"
                    className={action}
                    onClick={() => void portfolio.removeWork(work.id, true)}
                  >
                    Remove all
                  </button>
                  <button type="button" className={action} onClick={portfolio.cancelRemoval}>
                    Cancel
                  </button>
                </p>
              )}
              {openPhotos === work.id &&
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
                        <ImageThumb src={imageSrc(shot.imageKey)} alt={`${title}, photo ${n + 1}`} size="sm" />
                        <label className="flex items-center gap-1 text-[11px] pt-1">
                          <input
                            type="checkbox"
                            aria-label={`Include ${title}, photo ${n + 1}`}
                            data-testid={`portfolio-photo-${shot.id}`}
                            checked={!master.excludedShots.includes(shot.id)}
                            disabled={readOnly}
                            onChange={(e) => togglePhoto(shot.id, e.target.checked)}
                          />
                          Include
                        </label>
                      </li>
                    ))}
                  </ul>
                ))}
            </li>
          );
        })}
      </ol>
    </section>
  );
};
