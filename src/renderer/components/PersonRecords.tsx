import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  emptyPersonDetails,
  type PersonDetails,
  type PersonPrivate,
  type PersonPublic,
  type PersonRecordList,
  type StoredPerson,
} from '../../shared/entities';
import { areaClass, buttonClass, Field, inputClass, personLabels, Rows } from './record-fields';
import type { DraftStore } from '../lib/draft-store';
import { useStoredDraft } from '../lib/use-stored-draft';

export interface PersonDraft {
  /** Null while the person has not been saved for the first time. */
  id: string | null;
  token: string;
  readOnly: boolean;
  details: PersonDetails;
  /** As typed, one profession per line. */
  professions: string;
  /** What the form held when it was opened, to tell whether anything was typed. */
  opened: string;
  /** A save or delete is on its way, even if the screen was left and opened again. */
  saving?: boolean;
}

type FormContent = Omit<PersonDraft, 'opened' | 'saving'>;

const contentOf = ({ details, professions }: FormContent): string =>
  JSON.stringify([details, professions]);

const opening = (form: FormContent): PersonDraft => ({ ...form, opened: contentOf(form) });

export const isPersonDraftUnsaved = (draft: PersonDraft): boolean =>
  contentOf(draft) !== draft.opened;

interface PersonRecordsProps {
  /** Held by the app, so typing outlasts this screen. */
  drafts: DraftStore<PersonDraft>;
  /** The vault and archive the typing belongs to. */
  draftKey: string;
  /** A linked archive is only looked at. */
  readOnly: boolean;
  /** Reads the list again when this changes. */
  refreshKey?: unknown;
}

function draftOf({ record, token, readOnly }: StoredPerson): PersonDraft {
  return opening({
    id: record.id,
    token,
    readOnly,
    // The objects are passed on whole, so keys this version does not know go back with them.
    details: { public: record.public, private: record.private },
    professions: record.public.professions.join('\n'),
  });
}

export const PersonRecords: React.FC<PersonRecordsProps> = ({
  drafts,
  draftKey,
  readOnly,
  refreshKey,
}) => {
  const [list, setList] = useState<PersonRecordList | null>(null);
  const [draft, setDraft] = useStoredDraft(drafts, draftKey);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const busyRef = useRef(false);
  const available = typeof window.teka?.listPersonRecords === 'function';

  const reload = useCallback(async () => {
    if (!available) return;
    const reply = await window.teka.listPersonRecords();
    if (reply.ok) setList(reply.value);
    else setMessage(reply.message);
  }, [available]);

  useEffect(() => {
    void reload();
  }, [reload, refreshKey]);

  if (!available) return null;

  const open = (next: PersonDraft | null) => {
    setMessage(null);
    setConfirmDelete(false);
    setDraft(next);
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

  const whileSaving = async (work: () => Promise<void>) => {
    setDraft((d) => (d ? { ...d, saving: true } : d));
    try {
      await work();
    } finally {
      setDraft((d) => (d?.saving ? { ...d, saving: false } : d));
    }
  };

  const save = () =>
    run(async () => {
      if (!draft) return;
      const details: PersonDetails = {
        ...draft.details,
        public: {
          ...draft.details.public,
          professions: draft.professions
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean),
        },
      };
      await whileSaving(async () => {
        const reply = draft.id
          ? await window.teka.savePersonRecord(draft.id, details, draft.token)
          : await window.teka.createPersonRecord(details);
        // The draft stays on a refusal, so nothing typed is lost.
        if (!reply.ok) {
          setMessage(reply.message);
          return;
        }
        setDraft(null);
        await reload();
      });
    });

  const remove = () =>
    run(async () => {
      if (!draft?.id) return;
      if (!confirmDelete) {
        setConfirmDelete(true);
        return;
      }
      const { id, token } = draft;
      await whileSaving(async () => {
        const reply = await window.teka.deletePersonRecord(id, token);
        setConfirmDelete(false);
        if (!reply.ok) {
          setMessage(reply.message);
          return;
        }
        setDraft(null);
        await reload();
      });
    });

  const changePublic = (patch: Partial<PersonPublic>) =>
    setDraft((d) =>
      d
        ? { ...d, details: { ...d.details, public: { ...d.details.public, ...patch } } }
        : d,
    );
  const changePrivate = (patch: Partial<PersonPrivate>) =>
    setDraft((d) =>
      d
        ? { ...d, details: { ...d.details, private: { ...d.details.private, ...patch } } }
        : d,
    );

  const labels = personLabels(list?.people ?? []);
  const pub = draft?.details.public;
  const priv = draft?.details.private;
  const locked = readOnly || Boolean(draft?.readOnly);
  const saving = busy || Boolean(draft?.saving);

  return (
    <section data-testid="person-records" className="flex flex-col gap-2 pb-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)] m-0">
          Person records
        </h2>
        {!readOnly && !draft && (
          <button
            type="button"
            data-testid="person-record-new"
            className={buttonClass}
            onClick={() =>
              open(
                opening({
                  id: null,
                  token: '',
                  readOnly: false,
                  details: emptyPersonDetails(),
                  professions: '',
                }),
              )
            }
          >
            New person
          </button>
        )}
      </div>

      {message && (
        <p role="alert" data-testid="person-record-message" className="m-0 text-[12px]">
          {message}
        </p>
      )}
      {list?.problems.map((problem) => (
        <p key={problem} className="m-0 text-[11px] text-[var(--text-secondary)]">
          {problem}
        </p>
      ))}

      {!draft && list?.people.length === 0 && (
        <p className="m-0 text-[12px] text-[var(--text-muted)]">No person records yet.</p>
      )}
      {!draft &&
        list?.people.map((entry) => (
          <button
            key={entry.record.id}
            type="button"
            data-testid="person-record-row"
            className="text-left px-3 py-1.5 border-0 rounded-[5px] bg-transparent cursor-pointer font-editorial text-[16px] break-words text-[var(--text-primary)] hover:bg-[var(--state-hover)]"
            onClick={() => open(draftOf(entry))}
          >
            {labels.get(entry.record.id)}
          </button>
        ))}

      {draft && pub && priv && (
        <form
          data-testid="person-record-form"
          className="max-w-[640px] flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {draft.readOnly && (
            <p className="m-0 text-[12px]">
              A newer TEKA saved this person, so you can only look at them here.
            </p>
          )}
          <fieldset disabled={locked || saving} className="contents">
            <Field label="Name">
              <input
                data-testid="person-record-name"
                className={inputClass}
                placeholder="Marcel Broodthaers"
                value={pub.name}
                onChange={(e) => changePublic({ name: e.target.value })}
              />
            </Field>
            <Field label="Professions, one per line">
              <textarea
                className={areaClass}
                rows={2}
                value={draft.professions}
                onChange={(e) => setDraft({ ...draft, professions: e.target.value })}
              />
            </Field>
            <Rows
              title="Links"
              addLabel="Add link"
              columns={[
                ['label', 'Label'],
                ['url', 'Web address'],
              ]}
              rows={pub.links}
              blank={{ label: '', url: '' }}
              onChange={(links) => changePublic({ links })}
            />
            <Field label="Biography">
              <textarea
                className={areaClass}
                rows={4}
                value={pub.bio}
                onChange={(e) => changePublic({ bio: e.target.value })}
              />
            </Field>

            <h3 className="text-[12px] font-medium m-0">Private — only for you</h3>
            <Rows
              title="Contacts"
              addLabel="Add contact"
              columns={[
                ['name', 'Name'],
                ['role', 'Role'],
                ['email', 'Email'],
                ['phone', 'Phone'],
              ]}
              rows={priv.contacts}
              blank={{ name: '', role: '', email: '', phone: '' }}
              onChange={(contacts) => changePrivate({ contacts })}
            />
            <Field label="Notes">
              <textarea
                className={areaClass}
                rows={3}
                value={priv.notes}
                onChange={(e) => changePrivate({ notes: e.target.value })}
              />
            </Field>
          </fieldset>
          <div className="flex flex-wrap gap-2">
            {!locked && (
              <button
                type="submit"
                data-testid="person-record-save"
                className={buttonClass}
                disabled={saving}
              >
                Save
              </button>
            )}
            <button type="button" className={buttonClass} onClick={() => open(null)}>
              {locked ? 'Close' : 'Cancel'}
            </button>
            {!locked && draft.id && (
              <button
                type="button"
                data-testid="person-record-delete"
                className={buttonClass}
                disabled={saving}
                onClick={() => void remove()}
              >
                {confirmDelete ? 'Delete this person and their details' : 'Delete person'}
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
};
