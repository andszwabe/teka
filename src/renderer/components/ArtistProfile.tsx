import React, { useCallback, useEffect, useState } from 'react';
import {
  ARTIST_LINK_KINDS,
  ARTIST_LINK_KIND_LABELS,
  orderedGalleries,
  type ArtistGallery,
  type ArtistInfo,
  type ArtistInfoDocument,
  type ArtistLink,
  type LocalizedText,
} from '../../shared/artist-info';
import { DateField } from './DateField';
import type { DraftStore } from '../lib/draft-store';
import { profileContent, type ProfileDraft } from '../lib/profile-draft';
import { useStoredDraft } from '../lib/use-stored-draft';

const LANGUAGE_NAMES: Record<string, string> = { en: 'English', pl: 'Polish' };
const languageName = (tag: string): string => LANGUAGE_NAMES[tag] ?? tag;

const TEXT_FIELDS = [
  { key: 'shortBio', label: 'Short bio', rows: 3 },
  { key: 'longBio', label: 'Long bio', rows: 7 },
  { key: 'statement', label: 'Artist statement', rows: 5 },
] as const;

const inputClass =
  'w-full px-2 py-1.5 text-[12px] rounded-[5px] border outline-none bg-[var(--surface-panel)] border-[var(--border-hairline)] text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--text-primary)]';
const buttonClass =
  'h-7 px-2.5 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors text-[var(--text-secondary)] hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default';

function newId(): string {
  return globalThis.crypto.randomUUID();
}

function plainError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

const Heading: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <h2 className="m-0 text-[10px] font-normal uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
    {children}
  </h2>
);

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <label className="flex flex-col gap-1 text-[11px]">
    <span style={{ color: 'var(--text-muted)' }}>{label}</span>
    {children}
  </label>
);

const Fact: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="grid grid-cols-[9rem_minmax(0,1fr)] gap-3 text-[12px]">
    <span style={{ color: 'var(--text-muted)' }}>{label}</span>
    <span className="break-words whitespace-pre-wrap" style={{ color: 'var(--text-primary)' }}>
      {value}
    </span>
  </div>
);

const Empty: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="m-0 text-[12px]" style={{ color: 'var(--text-muted)' }}>
    {children}
  </p>
);

interface PortraitSectionProps {
  doc: ArtistInfoDocument;
  busy: boolean;
  onChoose: () => void;
  onRemove: () => void;
}

const ArtistPortraitSection: React.FC<PortraitSectionProps> = ({ doc, busy, onChoose, onRemove }) => {
  const portrait = doc.info.portrait;
  const available = Boolean(portrait && doc.portraitAvailable !== false);
  const src = available
    ? `thumb://image/artist/portrait.jpg?v=${encodeURIComponent(portrait!.imageDataHash || doc.revision || '1')}`
    : null;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const showMissing = Boolean(portrait && (!available || failed));

  return (
    <section
      data-testid="me-portrait-section"
      aria-label="Portrait"
      className="flex flex-col gap-2"
    >
      <Heading>Portrait</Heading>
      <div className="flex items-center gap-4">
        <div
          className="w-[72px] h-[72px] shrink-0 overflow-hidden rounded-[5px] border flex items-center justify-center"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--surface-panel)',
          }}
        >
          {src && !failed ? (
            <img
              data-testid="me-portrait-img"
              src={src}
              alt={doc.info.name ? `Portrait of ${doc.info.name}` : 'Artist portrait'}
              decoding="async"
              onError={() => setFailed(true)}
              className="w-full h-full object-cover block"
            />
          ) : (
            <svg
              data-testid="me-portrait-placeholder"
              width={28}
              height={28}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              className="opacity-40"
              style={{ color: 'var(--text-muted)' }}
              aria-hidden="true"
            >
              <circle cx="12" cy="8" r="4" />
              <path d="M5 20c0-3.5 3.1-6 7-6s7 2.5 7 6" />
            </svg>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5 -ml-2.5">
            <button
              type="button"
              data-testid="me-choose-portrait"
              className={buttonClass}
              disabled={busy}
              onClick={onChoose}
            >
              Choose portrait…
            </button>
            {portrait && (
              <button
                type="button"
                data-testid="me-remove-portrait"
                className={buttonClass}
                disabled={busy}
                aria-label="Remove portrait"
                onClick={onRemove}
              >
                Remove
              </button>
            )}
          </div>
          {showMissing && (
            <p
              data-testid="me-portrait-missing"
              className="m-0 text-[11px]"
              style={{ color: 'var(--text-muted)' }}
            >
              Portrait file is missing. Wait for sync to finish, or choose a new picture.
            </p>
          )}
        </div>
      </div>
    </section>
  );
};

/** What is filled in, without repeating the name shown above it. */
export const ArtistProfileSummary: React.FC<{ doc: ArtistInfoDocument }> = ({ doc }) => {
  const { info } = doc;
  const birthDate = doc.vaultBirthDate ?? info.private.birthDate;
  const texts = TEXT_FIELDS.flatMap(({ key, label }) =>
    Object.entries(info[key]).map(([tag, value]) => ({
      id: `${key}-${tag}`,
      label: `${label}, ${languageName(tag)}`,
      value,
    })),
  );
  const galleries = orderedGalleries(info);
  return (
    <div className="flex flex-col gap-5 max-w-[46rem]">
      <section className="flex flex-col gap-1.5">
        <Heading>About</Heading>
        {info.city && <Fact label="City" value={info.city} />}
        {texts.map((t) => (
          <Fact key={t.id} label={t.label} value={t.value} />
        ))}
        {birthDate && <Fact label="Birth date (private)" value={birthDate} />}
        {info.private.phone && <Fact label="Phone (private)" value={info.private.phone} />}
        {!info.city && texts.length === 0 && !birthDate && !info.private.phone && (
          <Empty>No bio yet.</Empty>
        )}
      </section>
      <section className="flex flex-col gap-1.5">
        <Heading>Represented by</Heading>
        {galleries.map((g) => (
          <Fact
            key={g.id}
            label={g.id === info.primaryGalleryId ? 'Represents me' : 'Gallery'}
            value={[g.name, g.website, g.instagram, g.email].filter(Boolean).join('\n')}
          />
        ))}
        {galleries.length === 0 && <Empty>No gallery added.</Empty>}
      </section>
      <section className="flex flex-col gap-1.5">
        <Heading>Links and contact</Heading>
        {info.links.map((l) => (
          <Fact
            key={l.id}
            label={l.label || ARTIST_LINK_KIND_LABELS[l.kind as keyof typeof ARTIST_LINK_KIND_LABELS] || 'Other'}
            value={l.value}
          />
        ))}
        {info.links.length === 0 && <Empty>No links yet.</Empty>}
      </section>
    </div>
  );
};

interface FormProps {
  doc: ArtistInfoDocument;
  info: ArtistInfo;
  onChange: (next: ArtistInfo) => void;
  birthDateText?: string;
  onBirthDateTextChange?: (text: string) => void;
}

export const ArtistProfileForm: React.FC<FormProps> = ({
  doc,
  info,
  onChange,
  birthDateText,
  onBirthDateTextChange,
}) => {
  const set = (patch: Partial<ArtistInfo>) => onChange({ ...info, ...patch });
  const setText = (key: 'shortBio' | 'longBio' | 'statement', tag: string, value: string) => {
    const next: LocalizedText = { ...info[key], [tag]: value };
    set({ [key]: next });
  };
  const setGallery = (id: string, patch: Partial<ArtistGallery>) =>
    set({ galleries: info.galleries.map((g) => (g.id === id ? { ...g, ...patch } : g)) });
  const setLink = (id: string, patch: Partial<ArtistLink>) =>
    set({ links: info.links.map((l) => (l.id === id ? { ...l, ...patch } : l)) });
  const moveLink = (index: number, by: -1 | 1) => {
    const links = [...info.links];
    [links[index], links[index + by]] = [links[index + by], links[index]];
    set({ links });
  };

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3">
        <Heading>About</Heading>
        <Field label="Artist name">
          <input data-testid="me-name" className={inputClass} value={info.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="City">
          <input data-testid="me-city" className={inputClass} value={info.city} onChange={(e) => set({ city: e.target.value })} />
        </Field>
        {TEXT_FIELDS.map(({ key, label, rows }) =>
          doc.languages.map((tag) => (
            <Field key={`${key}-${tag}`} label={`${label}, ${languageName(tag)}`}>
              <textarea
                data-testid={`me-${key}-${tag}`}
                className={`${inputClass} resize-y`}
                rows={rows}
                value={info[key][tag] ?? ''}
                onChange={(e) => setText(key, tag, e.target.value)}
              />
            </Field>
          )),
        )}
        <Empty>Birth date and phone are private: TEKA never publishes them on its own.</Empty>
        {doc.vaultBirthDate ? (
          <Fact label="Birth date (private)" value={doc.vaultBirthDate} />
        ) : (
          <div className="flex flex-col gap-1 text-[11px]">
            <span style={{ color: 'var(--text-muted)' }}>Birth date (private)</span>
            <DateField
              data-testid="me-birth-date"
              aria-label="Birth date (private)"
              className={inputClass}
              value={info.private.birthDate}
              onChange={(birthDate) => set({ private: { ...info.private, birthDate } })}
              invalidText={birthDateText}
              onInvalidTextChange={onBirthDateTextChange}
            />
          </div>
        )}
        <Field label="Phone (private)">
          <input
            data-testid="me-phone"
            className={inputClass}
            value={info.private.phone}
            onChange={(e) => set({ private: { ...info.private, phone: e.target.value } })}
          />
        </Field>
      </section>

      <section className="flex flex-col gap-3">
        <Heading>Represented by</Heading>
        {info.galleries.map((g) => (
          <fieldset key={g.id} data-testid="me-gallery" className="m-0 p-0 border-0 flex flex-col gap-2">
            <legend className="sr-only">{g.name || 'New gallery'}</legend>
            <div className="grid grid-cols-2 gap-2">
              {(['name', 'website', 'instagram', 'email'] as const).map((key) => (
                <Field key={key} label={{ name: 'Gallery or venue', website: 'Website', instagram: 'Instagram', email: 'Email' }[key]}>
                  <input
                    data-testid={`me-gallery-${key}`}
                    className={inputClass}
                    placeholder={key === 'name' ? 'e.g. Example Gallery' : undefined}
                    value={g[key]}
                    onChange={(e) => setGallery(g.id, { [key]: e.target.value })}
                  />
                </Field>
              ))}
            </div>
            <div className="flex items-center gap-3 text-[11px]">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="me-primary-gallery"
                  data-testid="me-gallery-primary"
                  checked={info.primaryGalleryId === g.id}
                  onChange={() => set({ primaryGalleryId: g.id })}
                />
                Represents me
              </label>
              <button
                type="button"
                className={buttonClass}
                aria-label={`Remove ${g.name || 'this gallery'}`}
                onClick={() =>
                  set({
                    galleries: info.galleries.filter((x) => x.id !== g.id),
                    primaryGalleryId: info.primaryGalleryId === g.id ? null : info.primaryGalleryId,
                  })
                }
              >
                Remove
              </button>
            </div>
          </fieldset>
        ))}
        <button
          type="button"
          data-testid="me-add-gallery"
          className={`${buttonClass} self-start -ml-2.5`}
          onClick={() =>
            set({ galleries: [...info.galleries, { id: newId(), name: '', website: '', instagram: '', email: '' }] })
          }
        >
          Add gallery
        </button>
      </section>

      <section className="flex flex-col gap-3">
        <Heading>Links and contact</Heading>
        {info.links.map((l, index) => (
          <div key={l.id} data-testid="me-link" className="flex flex-wrap items-end gap-2">
            <div className="w-32">
              <Field label="Kind">
                <select
                  data-testid="me-link-kind"
                  className={inputClass}
                  value={l.kind}
                  onChange={(e) => setLink(l.id, { kind: e.target.value })}
                >
                  {ARTIST_LINK_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {ARTIST_LINK_KIND_LABELS[kind]}
                    </option>
                  ))}
                  {!(ARTIST_LINK_KINDS as readonly string[]).includes(l.kind) && (
                    <option value={l.kind}>Other</option>
                  )}
                </select>
              </Field>
            </div>
            <div className="w-36">
              <Field label="Label (optional)">
                <input className={inputClass} value={l.label} onChange={(e) => setLink(l.id, { label: e.target.value })} />
              </Field>
            </div>
            <div className="flex-1 min-w-[12rem]">
              <Field label="Address">
                <input data-testid="me-link-value" className={inputClass} value={l.value} onChange={(e) => setLink(l.id, { value: e.target.value })} />
              </Field>
            </div>
            <button type="button" className={buttonClass} aria-label={`Move link ${index + 1} up`} disabled={index === 0} onClick={() => moveLink(index, -1)}>
              ↑
            </button>
            <button type="button" className={buttonClass} aria-label={`Move link ${index + 1} down`} disabled={index === info.links.length - 1} onClick={() => moveLink(index, 1)}>
              ↓
            </button>
            <button type="button" className={buttonClass} aria-label={`Remove link ${index + 1}`} onClick={() => set({ links: info.links.filter((x) => x.id !== l.id) })}>
              Remove
            </button>
          </div>
        ))}
        <button
          type="button"
          data-testid="me-add-link"
          className={`${buttonClass} self-start -ml-2.5`}
          onClick={() => set({ links: [...info.links, { id: newId(), kind: 'website', label: '', value: '' }] })}
        >
          Add link
        </button>
      </section>
    </div>
  );
};

interface ArtistProfileProps {
  /** Held by the app, so typing outlasts this screen. */
  drafts: DraftStore<ProfileDraft>;
  draftKey: string;
  vaultId?: string | null;
  onSaved?: () => void;
}

export const ArtistProfile: React.FC<ArtistProfileProps> = ({
  drafts,
  draftKey,
  vaultId,
  onSaved,
}) => {
  const [doc, setDoc] = useState<ArtistInfoDocument | null>(null);
  const [draft, setDraft] = useStoredDraft(drafts, draftKey);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [portraitBusy, setPortraitBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setDoc(await window.teka.getArtistInfo());
    } catch (err) {
      setError(plainError(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!doc) {
    return (
      <div data-testid="artist-profile">
        {error ? <p role="alert" className="m-0 text-[12px]">{error}</p> : <Empty>Opening your profile…</Empty>}
      </div>
    );
  }

  const applyPortraitResult = (saved: ArtistInfoDocument) => {
    setDoc(saved);
    // From the stored draft, so text typed while the picture was being chosen stays.
    setDraft(
      (current) =>
        current && {
          ...current,
          info: { ...current.info, portrait: saved.info.portrait },
          revision: saved.revision,
        },
    );
    setError('');
    onSaved?.();
  };

  const choosePortrait = async () => {
    setPortraitBusy(true);
    setError('');
    try {
      const activeRevision = draft ? draft.revision : doc.revision;
      const res = await window.teka.pickArtistPortraitFromDisk(activeRevision, vaultId ?? undefined);
      if (res.ok) {
        applyPortraitResult(res.doc);
      } else if (!res.canceled) {
        setError(res.message || 'TEKA could not update your portrait picture. Try again.');
      }
    } catch (err) {
      setError(plainError(err));
    } finally {
      setPortraitBusy(false);
    }
  };

  const removePortrait = async () => {
    setPortraitBusy(true);
    setError('');
    try {
      const activeRevision = draft ? draft.revision : doc.revision;
      const res = await window.teka.removeArtistPortrait(activeRevision, vaultId ?? undefined);
      if (res.ok) {
        applyPortraitResult(res.doc);
      } else if (!res.canceled) {
        setError(res.message || 'TEKA could not remove your portrait picture. Try again.');
      }
    } catch (err) {
      setError(plainError(err));
    } finally {
      setPortraitBusy(false);
    }
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    setSaving(true);
    setError('');
    try {
      const saved = await window.teka.saveArtistInfo(draft.info, draft.revision, vaultId ?? undefined);
      setDoc(saved);
      setDraft(null);
      onSaved?.();
    } catch (err) {
      setError(plainError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-testid="artist-profile" className="flex flex-col gap-4">
      <ArtistPortraitSection
        doc={doc}
        busy={saving || portraitBusy}
        onChoose={() => void choosePortrait()}
        onRemove={() => void removePortrait()}
      />
      {draft ? (
        <form onSubmit={(e) => void save(e)} className="flex flex-col gap-5 max-w-[46rem]">
          <ArtistProfileForm
            doc={doc}
            info={draft.info}
            onChange={(info) => setDraft((current) => current && { ...current, info })}
            birthDateText={draft.birthDateText}
            onBirthDateTextChange={(birthDateText) =>
              setDraft((current) => current && { ...current, birthDateText })
            }
          />
          {error && <p role="alert" className="m-0 text-[12px]">{error}</p>}
          <div className="flex items-center gap-2">
            <button type="submit" data-testid="me-save" className={buttonClass} disabled={saving || portraitBusy}>
              Save
            </button>
            <button
              type="button"
              data-testid="me-cancel"
              className={buttonClass}
              disabled={saving || portraitBusy}
              onClick={() => {
                setDraft(null);
                setError('');
                void load();
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <button
            type="button"
            data-testid="me-edit"
            className={`${buttonClass} self-start -ml-2.5`}
            disabled={portraitBusy}
            onClick={() => {
              setError('');
              setDraft({
                info: doc.info,
                revision: doc.revision,
                opened: profileContent(doc.info),
                birthDateText: '',
              });
            }}
          >
            Edit profile
          </button>
          {error && <p role="alert" className="m-0 text-[12px]">{error}</p>}
          <ArtistProfileSummary doc={doc} />
        </>
      )}
    </div>
  );
};
