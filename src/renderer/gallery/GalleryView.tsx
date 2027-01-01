import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { emptyVenueDetails, type StoredPerson, type StoredVenue } from '../../shared/entities';
import type { ExhibitionView } from '../../shared/exhibitions';
import type { GalleristDocument, GalleristInfo } from '../../shared/gallerist';
import { buttonClass, Field, inputClass, personLabels } from '../components/record-fields';
import { VenueRecords, type VenueDraft } from '../components/VenueRecords';
import type { DraftStore } from '../lib/draft-store';
import type { ModeRenderContext } from '../modes';

type GalleryViewProps = ModeRenderContext & {
  /** The app's venue drafts, so unsaved typing is noticed like any other. */
  drafts: DraftStore<VenueDraft>;
  /** A position typed and not saved yet, by vault; held by the app so it outlasts this screen. */
  positionDrafts: DraftStore<string>;
};

const noteClass = 'm-0 text-[11px] text-[var(--text-muted)]';

const Area: React.FC<{ title: string; testId: string; children: React.ReactNode }> = ({
  title,
  testId,
  children,
}) => (
  <section
    data-testid={testId}
    className="flex flex-col gap-2 min-w-0 p-4 border border-[var(--border-hairline)] rounded-[5px]"
  >
    <h2 className="font-editorial text-[17px] font-normal m-0">{title}</h2>
    {children}
  </section>
);

/**
 * A gallerist's start view: the gallery, the artists it represents, their archives and the
 * gallerist's exhibitions, with the gallery's own record below.
 */
export const GalleryView: React.FC<GalleryViewProps> = ({
  drafts,
  positionDrafts,
  activeVaultId,
  activeVaultRawPath,
  dataRevision,
  setMode,
  openArtistVault,
}) => {
  const [doc, setDoc] = useState<GalleristDocument | null>(null);
  const [venues, setVenues] = useState<StoredVenue[]>([]);
  const [people, setPeople] = useState<StoredPerson[]>([]);
  const [exhibitions, setExhibitions] = useState<ExhibitionView[] | null>(null);
  const [newName, setNewName] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const positionKey = activeVaultId ?? '';
  const typedPosition = useSyncExternalStore(positionDrafts.subscribe, () =>
    positionDrafts.get(positionKey),
  );
  /** Rises with every read and save, so a slow read never replaces something newer. */
  const docSeq = useRef(0);

  const reload = useCallback(async () => {
    const seq = ++docSeq.current;
    const [gallerist, listed, persons, shows] = await Promise.all([
      window.teka.getGalleristInfo(),
      window.teka.listVenueRecords(),
      window.teka.listPersonRecords(),
      window.teka.listExhibitions(),
    ]);
    if (listed.ok) setVenues(listed.value.venues);
    if (persons.ok) setPeople(persons.value.people);
    if (shows.ok) setExhibitions(shows.value.exhibitions);
    if (!gallerist.ok) setMessage(gallerist.message);
    else if (seq === docSeq.current) setDoc(gallerist.value);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, dataRevision]);

  const save = async (patch: Partial<GalleristInfo>) => {
    if (!doc) return;
    setBusy(true);
    setMessage(null);
    try {
      const reply = await window.teka.saveGalleristInfo({ ...doc.info, ...patch }, doc.revision);
      if (!reply.ok) {
        setMessage(reply.message);
        return;
      }
      docSeq.current += 1;
      setDoc(reply.value);
      // Only what was sent is saved; anything typed since stays.
      if (patch.position !== undefined && positionDrafts.get(positionKey) === patch.position) {
        positionDrafts.delete(positionKey);
      }
    } finally {
      setBusy(false);
    }
  };

  const createGallery = async () => {
    if (busy || !newName.trim()) return;
    setBusy(true);
    setMessage(null);
    const details = emptyVenueDetails();
    details.public.type = 'gallery';
    details.public.name = newName.trim();
    const reply = await window.teka.createVenueRecord(details);
    setBusy(false);
    if (!reply.ok) {
      setMessage(reply.message);
      return;
    }
    setNewName('');
    await save({ galleryId: reply.value.record.id });
    await reload();
  };

  const info = doc?.info;
  const galleries = venues.filter((v) => v.record.public.type === 'gallery');
  const workplace = venues.find((v) => v.record.id === info?.galleryId);
  const labels = personLabels(people);
  const representations = workplace?.record.representations ?? [];
  // An ended representation is history: no longer listed, but its archive link stays reachable.
  const represented = [...new Set(representations.filter((r) => !r.to).map((r) => r.personId))];
  const artists = [
    ...new Set([
      ...representations.map((r) => r.personId),
      ...(info?.artistVaults.map((link) => link.personId) ?? []),
    ]),
  ];
  const personName = (personId: string) =>
    labels.get(personId) ?? 'A person whose record is not here';

  return (
    <main data-testid="gallery-view" className="flex-1 min-w-0 overflow-y-auto px-6 py-4">
      <div className="max-w-[880px] flex flex-col gap-4 text-[12px]">
        {message && (
          <p role="alert" data-testid="gallery-message" className="m-0">
            {message}
          </p>
        )}
        {info && !info.galleryId && (
          <p data-testid="gallery-first-step" className="m-0 text-[13px]">
            Start here: add the gallery you work for, or choose it if it is already listed.
          </p>
        )}
        <div className="grid gap-3 md:grid-cols-2 items-start">
          <Area title="Gallery" testId="gallery-area">
            {info && (
              <>
                <Field label="The gallery you work for">
                  <select
                    data-testid="gallery-workplace"
                    className={inputClass}
                    disabled={busy}
                    value={info.galleryId ?? ''}
                    onChange={(e) => void save({ galleryId: e.target.value || null })}
                  >
                    <option value="">Not chosen</option>
                    {info.galleryId && !galleries.some((v) => v.record.id === info.galleryId) && (
                      <option value={info.galleryId}>A gallery whose record is not here</option>
                    )}
                    {galleries.map((v) => (
                      <option key={v.record.id} value={v.record.id}>
                        {v.record.public.name}
                      </option>
                    ))}
                  </select>
                </Field>
                {!info.galleryId && (
                  <div className="flex gap-1">
                    <input
                      aria-label="Name of your gallery"
                      data-testid="gallery-new-name"
                      className={inputClass}
                      placeholder="Example Gallery"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                    />
                    <button
                      type="button"
                      data-testid="gallery-create"
                      className={`${buttonClass} shrink-0`}
                      disabled={busy || !newName.trim()}
                      onClick={() => void createGallery()}
                    >
                      Add gallery
                    </button>
                  </div>
                )}
                <Field label="Your position there">
                  <input
                    data-testid="gallery-position"
                    className={inputClass}
                    value={typedPosition ?? info.position}
                    onChange={(e) => {
                      if (e.target.value === info.position) positionDrafts.delete(positionKey);
                      else positionDrafts.set(positionKey, e.target.value);
                    }}
                    onBlur={() => {
                      if (typedPosition === undefined) return;
                      if (typedPosition.trim() === info.position) positionDrafts.delete(positionKey);
                      else void save({ position: typedPosition });
                    }}
                  />
                </Field>
              </>
            )}
          </Area>

          <Area title="Represented artists" testId="gallery-represented">
            {represented.length > 0 ? (
              <ul className="m-0 p-0 list-none flex flex-col gap-1">
                {represented.map((personId) => (
                  <li key={personId} className="break-words">
                    {personName(personId)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className={noteClass}>
                {workplace
                  ? 'No artists yet. Add them under “Gallery details and represented artists” below.'
                  : 'The artists your gallery represents will be listed here.'}
              </p>
            )}
          </Area>

          <Area title="Artist archives" testId="gallery-artist-vaults">
            {doc && artists.length > 0 ? (
              <>
                <p className={noteClass}>
                  Say which vault holds each artist’s works. To link another archive, use the vault
                  menu at the top left. This list is only for you.
                </p>
                {artists.map((personId) => {
                  const current =
                    doc.info.artistVaults.find((l) => l.personId === personId)?.vaultId ?? '';
                  const connected = doc.vaultChoices.some((c) => c.vaultId === current);
                  return (
                    <div key={personId} className="flex items-end gap-1">
                      <div className="flex-1 min-w-0">
                        <Field label={personName(personId)}>
                          <select
                            data-testid="gallery-artist-vault"
                            className={inputClass}
                            disabled={busy}
                            value={current}
                            onChange={(e) =>
                              void save({
                                artistVaults: [
                                  ...doc.info.artistVaults.filter((l) => l.personId !== personId),
                                  ...(e.target.value
                                    ? [{ personId, vaultId: e.target.value }]
                                    : []),
                                ],
                              })
                            }
                          >
                            <option value="">No vault</option>
                            {current && !connected && (
                              <option value={current}>A vault that is not in your list now</option>
                            )}
                            {doc.vaultChoices.map((choice) => (
                              <option key={choice.vaultId} value={choice.vaultId}>
                                {choice.name} —{' '}
                                {choice.kind === 'own'
                                  ? 'your vault'
                                  : 'archive you can only look at'}
                              </option>
                            ))}
                          </select>
                        </Field>
                      </div>
                      {connected && openArtistVault && (
                        <button
                          type="button"
                          data-testid="gallery-open-archive"
                          aria-label={`Open archive of ${personName(personId)}`}
                          className={`${buttonClass} shrink-0`}
                          onClick={() => openArtistVault(current)}
                        >
                          Open archive
                        </button>
                      )}
                    </div>
                  );
                })}
              </>
            ) : (
              <p className={noteClass}>
                When your gallery represents an artist, you can connect their archive here and open
                it.
              </p>
            )}
          </Area>

          <Area title="My exhibitions" testId="gallery-exhibitions">
            {exhibitions && exhibitions.length > 0 ? (
              <ul className="m-0 p-0 list-none flex flex-col gap-1">
                {exhibitions.slice(0, 5).map((e) => (
                  <li key={e.record.eventId} className="break-words">
                    {e.record.title || 'Untitled exhibition'}
                  </li>
                ))}
              </ul>
            ) : (
              exhibitions && <p className={noteClass}>No exhibitions yet.</p>
            )}
            <button
              type="button"
              data-testid="gallery-open-exhibitions"
              className={`${buttonClass} self-start`}
              onClick={() => setMode('exhibitions')}
            >
              Open My exhibitions
            </button>
          </Area>
        </div>

        {workplace && (
          <div className="max-w-[640px]">
            <VenueRecords
              key={workplace.record.id}
              onlyId={workplace.record.id}
              drafts={drafts}
              draftKey={`gallery:${activeVaultRawPath}:${workplace.record.id}`}
              readOnly={false}
              refreshKey={dataRevision}
              onSaved={() => void reload()}
              onOpenEvent={() => setMode('browse')}
            />
          </div>
        )}
      </div>
    </main>
  );
};
