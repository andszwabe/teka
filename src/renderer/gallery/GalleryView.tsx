import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { emptyVenueDetails, type StoredPerson, type StoredVenue } from '../../shared/entities';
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

/** A gallerist's workplace: the gallery, the artists it represents and whose vault is whose. */
export const GalleryView: React.FC<GalleryViewProps> = ({
  drafts,
  positionDrafts,
  activeVaultId,
  activeVaultRawPath,
  dataRevision,
  setMode,
}) => {
  const [doc, setDoc] = useState<GalleristDocument | null>(null);
  const [venues, setVenues] = useState<StoredVenue[]>([]);
  const [people, setPeople] = useState<StoredPerson[]>([]);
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
    const [gallerist, listed, persons] = await Promise.all([
      window.teka.getGalleristInfo(),
      window.teka.listVenueRecords(),
      window.teka.listPersonRecords(),
    ]);
    if (listed.ok) setVenues(listed.value.venues);
    if (persons.ok) setPeople(persons.value.people);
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
  const artists = [
    ...new Set([
      ...(workplace?.record.representations ?? []).map((r) => r.personId),
      ...(info?.artistVaults.map((link) => link.personId) ?? []),
    ]),
  ];

  return (
    <main data-testid="gallery-view" className="flex-1 min-w-0 overflow-y-auto px-6 py-4">
      <div className="max-w-[640px] flex flex-col gap-4 text-[12px]">
        <h1 className="font-editorial text-[22px] m-0">Gallery</h1>
        {message && (
          <p role="alert" data-testid="gallery-message" className="m-0">
            {message}
          </p>
        )}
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

        {workplace && (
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
        )}

        {info && artists.length > 0 && (
          <section data-testid="gallery-artist-vaults" className="flex flex-col gap-2">
            <h2 className="text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)] m-0">
              Artist archives
            </h2>
            <p className="m-0 text-[11px] text-[var(--text-muted)]">
              Say which vault holds each artist’s works. Open a vault, read its PDFs or copy works
              from the vault menu at the top left. This list is only for you.
            </p>
            {artists.map((personId) => {
              const current = info.artistVaults.find((l) => l.personId === personId)?.vaultId ?? '';
              const name = labels.get(personId) ?? 'A person whose record is not here';
              return (
                <Field key={personId} label={name}>
                  <select
                    data-testid="gallery-artist-vault"
                    className={inputClass}
                    disabled={busy}
                    value={current}
                    onChange={(e) =>
                      void save({
                        artistVaults: [
                          ...info.artistVaults.filter((l) => l.personId !== personId),
                          ...(e.target.value ? [{ personId, vaultId: e.target.value }] : []),
                        ],
                      })
                    }
                  >
                    <option value="">No vault</option>
                    {current && !doc.vaultChoices.some((c) => c.vaultId === current) && (
                      <option value={current}>A vault that is not in your list now</option>
                    )}
                    {doc.vaultChoices.map((choice) => (
                      <option key={choice.vaultId} value={choice.vaultId}>
                        {choice.name} —{' '}
                        {choice.kind === 'own' ? 'your vault' : 'archive you can only look at'}
                      </option>
                    ))}
                  </select>
                </Field>
              );
            })}
          </section>
        )}
      </div>
    </main>
  );
};
