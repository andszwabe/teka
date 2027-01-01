import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  emptyExhibitionDetails,
  type ExhibitionAttachment,
  type ExhibitionChoices,
  type ExhibitionDetails,
  type ExhibitionList,
  type ExhibitionView,
} from '../../shared/exhibitions';
import { formatIsoDate } from '../../shared/date-format';
import { DateField, INCOMPLETE_DATE_SAVE_MESSAGE, useDateFormat } from '../components/DateField';
import { VenueLinkField } from '../components/VenueLinkField';
import type { DraftStore } from '../lib/draft-store';
import { useStoredDraft } from '../lib/use-stored-draft';
import type { ModeRenderContext } from '../modes';

export interface ExhibitionDraft {
  /** One per opening, so a late save or delete only touches the draft it was started from. */
  session: number;
  /** Null while the exhibition has not been saved for the first time. */
  eventId: string | null;
  revision: string | null;
  details: ExhibitionDetails;
  /** As typed, one name per line. */
  coCurators: string;
  fromEventId: string;
  /** Typed text that is not a date yet; empty once it is one. */
  startDateText: string;
  endDateText: string;
  dirty: boolean;
}

type Draft = Omit<ExhibitionDraft, 'session'>;

let sessions = 0;
const begin = (draft: Draft): ExhibitionDraft => ({ ...draft, session: ++sessions });

const NEW_DRAFT: Draft = {
  eventId: null,
  revision: null,
  details: emptyExhibitionDetails(),
  coCurators: '',
  fromEventId: '',
  startDateText: '',
  endDateText: '',
  dirty: false,
};

function draftOf(view: ExhibitionView): Draft {
  // The store writes `schemaVersion` and `eventId` itself, whatever the details carry.
  const details: ExhibitionDetails = view.record;
  return {
    eventId: view.record.eventId,
    revision: view.revision,
    details,
    coCurators: details.coCurators.join('\n'),
    fromEventId: '',
    startDateText: '',
    endDateText: '',
    dirty: false,
  };
}

/**
 * Puts one exhibition, or a new one when `target` is null, in the store before the view opens.
 * Unsaved typing for this vault is kept instead.
 */
export function openExhibitionDraft(
  drafts: DraftStore<ExhibitionDraft>,
  key: string,
  target: ExhibitionView | null,
): void {
  if (drafts.get(key)?.dirty) return;
  drafts.set(key, begin(target ? draftOf(target) : NEW_DRAFT));
}

function attachmentLabel(attachment: ExhibitionAttachment): string {
  switch (attachment.kind) {
    case 'shot':
      return `Shot: ${attachment.label}`;
    case 'work':
      return `Artwork: ${attachment.title}`;
    case 'pdfPage':
      return `PDF page ${attachment.page}: ${attachment.file}`;
    default:
      return 'Other attachment';
  }
}

const inputClass =
  'w-full h-7 px-2 text-[12px] border rounded-[5px] bg-transparent text-[var(--text-primary)] border-[var(--border-strong)]';
const areaClass =
  'w-full px-2 py-1.5 text-[12px] border rounded-[5px] bg-transparent text-[var(--text-primary)] border-[var(--border-strong)]';
const buttonClass =
  'h-7 px-2.5 text-[12px] border rounded-[5px] bg-transparent text-[var(--text-primary)] border-[var(--border-strong)] cursor-pointer hover:bg-[var(--state-hover)] disabled:opacity-40 disabled:cursor-default';

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <label className="flex flex-col gap-1 text-[11px] text-[var(--text-muted)]">
    {label}
    {children}
  </label>
);

const Thumb: React.FC<{ fileId: string; label: string }> = ({ fileId, label }) => (
  <img
    src={`thumb://asset/${encodeURIComponent(fileId)}?size=grid`}
    alt={label}
    className="w-14 h-14 object-contain shrink-0"
  />
);

interface ExhibitionsViewProps extends ModeRenderContext {
  /** Held by the app, so typing outlasts this screen and a visit to another vault. */
  drafts: DraftStore<ExhibitionDraft>;
}

/** The app remounts this for another vault, so nothing read or typed is carried over. */
export const ExhibitionsView: React.FC<ExhibitionsViewProps> = ({
  activeVaultId,
  dataRevision,
  drafts,
}) => {
  const [list, setList] = useState<ExhibitionList | null>(null);
  const [choices, setChoices] = useState<ExhibitionChoices | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pending, setPending] = useState<ExhibitionDraft | null>(null);
  const [shotQuery, setShotQuery] = useState('');
  const [artistName, setArtistName] = useState('');
  const [pdfPage, setPdfPage] = useState('1');
  const busyRef = useRef(false);
  const dateFormat = useDateFormat();

  const draftKey = activeVaultId ?? '';
  const [draft, setDraft] = useStoredDraft(drafts, draftKey);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const reload = useCallback(async (): Promise<ExhibitionList | null> => {
    const [listed, offered] = await Promise.all([
      window.teka.listExhibitions(),
      window.teka.listExhibitionChoices(),
    ]);
    if (offered.ok) setChoices(offered.value);
    if (!listed.ok) {
      setMessage(listed.message);
      return null;
    }
    setList(listed.value);
    return listed.value;
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, dataRevision]);

  // An untouched draft follows the stored record; typing is never replaced.
  useEffect(() => {
    const held = drafts.get(draftKey);
    if (!held?.eventId || held.dirty) return;
    const entry = list?.exhibitions.find((e) => e.record.eventId === held.eventId);
    if (entry) drafts.set(draftKey, { ...draftOf(entry), session: held.session });
  }, [list, drafts, draftKey]);

  // From the latest draft: a date field reports its text and its date in the same tick.
  const update = (patch: (current: Draft) => Partial<Draft>) => {
    setDraft((current) => (current ? { ...current, ...patch(current), dirty: true } : current));
  };
  const change = (patch: Partial<ExhibitionDetails>) =>
    update((current) => ({ details: { ...current.details, ...patch } }));

  const open = (next: Draft) => {
    setMessage(null);
    setConfirmDelete(false);
    if (draft?.dirty) {
      setPending(begin(next));
      return;
    }
    setPending(null);
    setDraft(begin(next));
  };

  const run = async (work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setMessage(null);
    try {
      await work();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const openSaved = async (eventId: string) => {
    const fresh = await reload();
    // After leaving the view the list just read may belong to another vault.
    if (!mountedRef.current) return;
    const saved = fresh?.exhibitions.find((e) => e.record.eventId === eventId);
    setDraft(saved ? begin(draftOf(saved)) : null);
  };

  const save = () =>
    run(async () => {
      const sent = drafts.get(draftKey);
      if (!sent) return;
      if (sent.startDateText || sent.endDateText) {
        setMessage(INCOMPLETE_DATE_SAVE_MESSAGE);
        return;
      }
      const details: ExhibitionDetails = {
        ...sent.details,
        coCurators: sent.coCurators
          .split('\n')
          .map((name) => name.trim())
          .filter(Boolean),
      };
      const reply =
        sent.eventId && sent.revision
          ? await window.teka.saveExhibition(sent.eventId, details, sent.revision)
          : await window.teka.createExhibition(details, sent.fromEventId || null);
      if (!reply.ok) {
        setMessage(reply.message);
        return;
      }
      // Marked from the reply, not from a fresh list: the open vault may have changed meanwhile.
      const held = drafts.get(draftKey);
      if (held?.session === sent.session) {
        const { eventId, revision } = reply.value;
        drafts.set(draftKey, {
          ...held,
          eventId,
          revision,
          fromEventId: '',
          dirty: held !== sent,
        });
      }
      await reload();
    });

  const remove = () =>
    run(async () => {
      if (!draft?.eventId || !draft.revision) return;
      if (!confirmDelete) {
        setConfirmDelete(true);
        return;
      }
      const { session } = draft;
      const reply = await window.teka.deleteExhibition(draft.eventId, draft.revision);
      setConfirmDelete(false);
      if (!reply.ok) {
        setMessage(reply.message);
        return;
      }
      if (drafts.get(draftKey)?.session === session) setDraft(null);
      await reload();
    });

  const attach = (attachment: ExhibitionAttachment) => {
    if (!draft) return;
    const key = JSON.stringify(attachment);
    if (draft.details.attachments.some((a) => JSON.stringify(a) === key)) return;
    change({ attachments: [...draft.details.attachments, attachment] });
  };

  const attachPdfPage = () =>
    run(async () => {
      const reply = await window.teka.pickExhibitionPdfPage(Number(pdfPage));
      if (!reply.ok) setMessage(reply.message);
      else if (reply.value) attach(reply.value);
    });

  const addArtist = () => {
    const name = artistName.trim();
    if (!draft || !name || draft.details.artists.some((a) => a.name === name)) return;
    const known = choices?.artists.find((a) => a.name === name);
    change({ artists: [...draft.details.artists, known ?? { name }] });
    setArtistName('');
  };

  const current = list?.exhibitions.find((e) => e.record.eventId === draft?.eventId) ?? null;
  const readOnly = current?.readOnly ?? false;
  /** States belong to the saved record; an attachment added since has none yet. */
  const stateOf = (attachment: ExhibitionAttachment) => {
    const key = JSON.stringify(attachment);
    const index = current?.record.attachments.findIndex((a) => JSON.stringify(a) === key) ?? -1;
    return index >= 0 ? current!.attachmentStates[index] : null;
  };
  const usedIds = new Set(list?.exhibitions.map((e) => e.record.eventId));
  const freeEvents = choices?.events.filter((e) => !usedIds.has(e.eventId)) ?? [];
  const query = shotQuery.trim().toLocaleLowerCase();
  const shotMatches = query
    ? (choices?.shots.filter((s) => s.label.toLocaleLowerCase().includes(query)) ?? [])
    : [];

  return (
    <div data-testid="exhibitions-view" className="flex-1 flex min-h-0 min-w-0">
      <aside className="w-64 shrink-0 border-r border-[var(--border-hairline)] overflow-y-auto p-2 flex flex-col gap-1">
        <button
          type="button"
          data-testid="exhibition-new"
          className={buttonClass}
          onClick={() => open(NEW_DRAFT)}
        >
          New exhibition
        </button>
        {list?.exhibitions.length === 0 && (
          <p className="px-2 py-3 text-[12px] text-[var(--text-muted)]">No exhibitions yet.</p>
        )}
        {list?.exhibitions.map((entry) => (
          <button
            key={entry.record.eventId}
            type="button"
            data-testid="exhibition-row"
            onClick={() => open(draftOf(entry))}
            className={`text-left px-2 py-1.5 border-0 rounded-[5px] cursor-pointer text-[var(--text-primary)] ${
              draft?.eventId === entry.record.eventId
                ? 'bg-[var(--state-selected)]'
                : 'bg-transparent hover:bg-[var(--state-hover)]'
            }`}
          >
            <div className="font-editorial text-[15px] truncate">{entry.record.title}</div>
            <div className="text-[11px] text-[var(--text-muted)] truncate">
              {[
                entry.record.status === 'past' ? 'Past' : 'Planned',
                formatIsoDate(entry.record.startDate, dateFormat),
                entry.record.venue,
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </button>
        ))}
        {list?.problems.map((problem) => (
          <p key={problem} className="px-2 py-1 text-[11px] text-[var(--text-secondary)]">
            {problem}
          </p>
        ))}
      </aside>

      <div className="flex-1 min-w-0 overflow-y-auto p-6">
        {pending && (
          <div role="alert" className="mb-3 flex items-center gap-2 text-[12px]">
            <span>You have changes that are not saved.</span>
            <button
              type="button"
              data-testid="exhibition-discard"
              className={buttonClass}
              onClick={() => {
                setDraft(pending);
                setPending(null);
              }}
            >
              Discard them
            </button>
            <button type="button" className={buttonClass} onClick={() => setPending(null)}>
              Keep editing
            </button>
          </div>
        )}
        {message && (
          <p role="alert" data-testid="exhibition-message" className="mb-3 text-[12px]">
            {message}
          </p>
        )}

        {!draft ? (
          <p className="text-[12px] text-[var(--text-muted)]">
            Choose an exhibition, or start a new one.
          </p>
        ) : (
          <form
            className="max-w-[640px] flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {readOnly && (
              <p className="text-[12px]">
                A newer TEKA saved this exhibition, so you can only look at it here.
              </p>
            )}
            <fieldset disabled={readOnly || busy} className="contents">
              <Field label="Title">
                <input
                  data-testid="exhibition-title"
                  className={inputClass}
                  value={draft.details.title}
                  onChange={(e) => change({ title: e.target.value })}
                />
              </Field>
              {!draft.eventId && freeEvents.length > 0 && (
                <Field label="Installation photos from an event in this vault">
                  <select
                    data-testid="exhibition-from-event"
                    className={inputClass}
                    value={draft.fromEventId}
                    onChange={(e) => update(() => ({ fromEventId: e.target.value }))}
                  >
                    <option value="">None</option>
                    {freeEvents.map((event) => (
                      <option key={event.eventId} value={event.eventId}>
                        {[event.title, event.year, event.venue].filter(Boolean).join(' · ')}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              <div className="grid grid-cols-3 gap-2">
                <Field label="Status">
                  <select
                    className={inputClass}
                    value={draft.details.status}
                    onChange={(e) =>
                      change({ status: e.target.value === 'past' ? 'past' : 'planned' })
                    }
                  >
                    <option value="planned">Planned</option>
                    <option value="past">Past</option>
                  </select>
                </Field>
                <Field label="Opens">
                  <DateField
                    data-testid="exhibition-opens"
                    className={inputClass}
                    value={draft.details.startDate}
                    invalidText={draft.startDateText}
                    onInvalidTextChange={(text) => update(() => ({ startDateText: text }))}
                    onChange={(startDate) => change({ startDate })}
                  />
                </Field>
                <Field label="Closes">
                  <DateField
                    data-testid="exhibition-closes"
                    className={inputClass}
                    value={draft.details.endDate}
                    invalidText={draft.endDateText}
                    onInvalidTextChange={(text) => update(() => ({ endDateText: text }))}
                    onChange={(endDate) => change({ endDate })}
                  />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Venue">
                  <input
                    className={inputClass}
                    placeholder="Example Gallery"
                    value={draft.details.venue}
                    onChange={(e) => change({ venue: e.target.value })}
                  />
                </Field>
                <Field label="City">
                  <input
                    className={inputClass}
                    value={draft.details.city}
                    onChange={(e) => change({ city: e.target.value })}
                  />
                </Field>
              </div>
              <VenueLinkField
                eventId={draft.eventId}
                venueName={draft.details.venue}
                saveFirst="Save the exhibition first, then you can link it to a venue."
              />
              <Field label="Co-curators (one name on each line)">
                <textarea
                  rows={2}
                  className={areaClass}
                  value={draft.coCurators}
                  onChange={(e) => update(() => ({ coCurators: e.target.value }))}
                />
              </Field>
              <Field label="Text">
                <textarea
                  rows={6}
                  className={areaClass}
                  value={draft.details.text}
                  onChange={(e) => change({ text: e.target.value })}
                />
              </Field>

              <section className="flex flex-col gap-1.5">
                <h3 className="text-[12px] font-medium m-0">Artists</h3>
                {draft.details.artists.map((artist, index) => (
                  <div key={`${artist.name}-${index}`} className="flex items-center gap-2">
                    <span className="flex-1 text-[12px]">{artist.name}</span>
                    <button
                      type="button"
                      className={buttonClass}
                      onClick={() =>
                        change({ artists: draft.details.artists.filter((_, i) => i !== index) })
                      }
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <div className="flex gap-2">
                  <input
                    data-testid="exhibition-artist-name"
                    className={inputClass}
                    list="exhibition-artists"
                    placeholder="Marcel Broodthaers"
                    aria-label="Artist name"
                    value={artistName}
                    onChange={(e) => setArtistName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return;
                      e.preventDefault();
                      addArtist();
                    }}
                  />
                  <datalist id="exhibition-artists">
                    {choices?.artists.map((a) => <option key={a.name} value={a.name} />)}
                  </datalist>
                  <button type="button" className={buttonClass} onClick={addArtist}>
                    Add
                  </button>
                </div>
              </section>

              <section className="flex flex-col gap-1.5">
                <h3 className="text-[12px] font-medium m-0">Attachments</h3>
                {draft.details.attachments.map((attachment, index) => {
                  const state = stateOf(attachment);
                  return (
                    <div
                      key={index}
                      data-testid="exhibition-attachment"
                      className="flex items-center gap-2"
                    >
                      {state?.fileId && (
                        <Thumb fileId={state.fileId} label={attachmentLabel(attachment)} />
                      )}
                      <span className="flex-1 min-w-0 text-[12px] break-words">
                        {attachmentLabel(attachment)}
                        {state?.note && (
                          <span className="block text-[11px] text-[var(--text-muted)]">
                            {state.note}
                          </span>
                        )}
                      </span>
                      <button
                        type="button"
                        className={buttonClass}
                        onClick={() =>
                          change({
                            attachments: draft.details.attachments.filter((_, i) => i !== index),
                          })
                        }
                      >
                        Remove
                      </button>
                    </div>
                  );
                })}

                <input
                  data-testid="exhibition-shot-search"
                  className={inputClass}
                  placeholder="Search shots to attach"
                  aria-label="Search shots to attach"
                  value={shotQuery}
                  onChange={(e) => setShotQuery(e.target.value)}
                />
                {shotMatches.slice(0, 20).map((shot, index) => (
                  <div key={index} className="flex items-center gap-2">
                    {shot.fileId && <Thumb fileId={shot.fileId} label={shot.label} />}
                    <span className="flex-1 min-w-0 text-[12px] truncate">{shot.label}</span>
                    <button
                      type="button"
                      data-testid="exhibition-attach-shot"
                      className={buttonClass}
                      onClick={() =>
                        attach({ kind: 'shot', label: shot.label, photos: shot.photos })
                      }
                    >
                      Attach
                    </button>
                  </div>
                ))}
                {shotMatches.length > 20 && (
                  <p className="m-0 text-[11px] text-[var(--text-muted)]">
                    More shots match. Type more of the name to narrow the list.
                  </p>
                )}

                <select
                  className={inputClass}
                  aria-label="Attach an artwork"
                  value=""
                  onChange={(e) => {
                    const work = choices?.works.find((w) => w.artworkInvNo === e.target.value);
                    if (work) attach({ kind: 'work', ...work });
                  }}
                >
                  <option value="">Attach an artwork…</option>
                  {choices?.works.map((work) => (
                    <option key={work.artworkInvNo} value={work.artworkInvNo}>
                      {work.title}
                    </option>
                  ))}
                </select>

                <div className="flex items-end gap-2">
                  <div className="w-24">
                    <Field label="Page">
                      <input
                        type="number"
                        min={1}
                        className={inputClass}
                        value={pdfPage}
                        onChange={(e) => setPdfPage(e.target.value)}
                      />
                    </Field>
                  </div>
                  <button type="button" className={buttonClass} onClick={() => void attachPdfPage()}>
                    Attach a PDF page…
                  </button>
                </div>
              </section>

              {current && current.installationPhotos.length > 0 && (
                <section className="flex flex-col gap-1.5">
                  <h3 className="text-[12px] font-medium m-0">Installation photos</h3>
                  <div className="flex flex-wrap gap-2">
                    {current.installationPhotos.map((photo) => (
                      <Thumb key={photo.fileId} fileId={photo.fileId} label={photo.label} />
                    ))}
                  </div>
                </section>
              )}

              <div className="flex gap-2 pt-2">
                <button type="submit" data-testid="exhibition-save" className={buttonClass}>
                  Save
                </button>
                {draft.eventId && (
                  <button
                    type="button"
                    data-testid="exhibition-delete"
                    className={buttonClass}
                    onClick={() => void remove()}
                  >
                    {confirmDelete ? 'Delete this record? Files are kept' : 'Delete'}
                  </button>
                )}
              </div>
            </fieldset>
            {draft.eventId && message?.includes('changed somewhere else') && (
              <button
                type="button"
                data-testid="exhibition-reopen"
                className={`${buttonClass} self-start`}
                onClick={() => {
                  const eventId = draft.eventId!;
                  void run(() => openSaved(eventId));
                }}
              >
                Discard my changes and open it again
              </button>
            )}
          </form>
        )}
      </div>
    </div>
  );
};
