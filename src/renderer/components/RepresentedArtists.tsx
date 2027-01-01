import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  emptyPersonDetails,
  type Representation,
  type StoredPerson,
} from '../../shared/entities';
import { buttonClass, Field, inputClass, personLabels } from './record-fields';

interface RepresentedArtistsProps {
  entries: Representation[];
  /** Only a gallery that can be changed takes new artists. */
  canAdd: boolean;
  onChange: (entries: Representation[]) => void;
  /** The typed name of a new person; kept with the gallery's draft. */
  newName: string;
  onNewNameChange: (name: string) => void;
}

const newEntry = (personId: string): Representation => ({
  id: '',
  personId,
  from: '',
  to: '',
  public: false,
});

/** The artists a gallery represents. The list is saved with the gallery; a new person is saved at once. */
export const RepresentedArtists: React.FC<RepresentedArtistsProps> = ({
  entries,
  canAdd,
  onChange,
  newName: name,
  onNewNameChange: setName,
}) => {
  const [people, setPeople] = useState<StoredPerson[] | null>(null);
  const [chosen, setChosen] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const creating = useRef(false);
  // The latest list, for a person who is saved while the dates are being typed.
  const latest = useRef(entries);
  latest.current = entries;

  const reload = useCallback(async () => {
    const reply = await window.teka.listPersonRecords();
    if (reply.ok) setPeople(reply.value.people);
    else setMessage(reply.message);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const labels = personLabels(people ?? []);
  const listed = new Set(entries.filter((e) => !e.to).map((e) => e.personId));

  const change = (index: number, patch: Partial<Representation>) =>
    onChange(entries.map((e, i) => (i === index ? { ...e, ...patch } : e)));

  const createAndAdd = async () => {
    if (creating.current || !name.trim()) return;
    creating.current = true;
    setMessage(null);
    const details = emptyPersonDetails();
    details.public.name = name;
    try {
      const reply = await window.teka.createPersonRecord(details);
      if (!reply.ok) {
        setMessage(reply.message);
        return;
      }
      setName('');
      await reload();
      onChange([...latest.current, newEntry(reply.value.record.id)]);
    } finally {
      creating.current = false;
    }
  };

  return (
    <div data-testid="represented-artists" className="flex flex-col gap-2">
      <h3 className="text-[12px] font-medium m-0">Represented artists</h3>
      <p className="m-0 text-[11px] text-[var(--text-muted)]">
        Only for you unless you mark it public. To end one, fill in Until and it stays as history.
        Remove is for an entry made by mistake. Dates can be a year, or like 1968-09.
      </p>
      {message && (
        <p role="alert" className="m-0 text-[12px]">
          {message}
        </p>
      )}
      {entries.map((entry, index) => (
        <div
          key={entry.id || `new-${index}`}
          data-testid="representation-row"
          className="flex flex-wrap items-end gap-2 text-[12px]"
        >
          <div className="min-w-[160px] flex-1 self-center break-words">
            {labels.get(entry.personId) ?? (people ? 'A person whose record is not here' : '…')}
          </div>
          {(['from', 'to'] as const).map((key) => (
            <div key={key} className="w-[110px]">
              <Field label={key === 'from' ? 'From' : 'Until'}>
                <input
                  className={inputClass}
                  value={entry[key]}
                  onChange={(e) => change(index, { [key]: e.target.value })}
                />
              </Field>
            </div>
          ))}
          <label className="flex items-center gap-1 h-7">
            <input
              type="checkbox"
              checked={entry.public}
              onChange={(e) => change(index, { public: e.target.checked })}
            />
            Public
          </label>
          <button
            type="button"
            className={buttonClass}
            onClick={() => onChange(entries.filter((_, i) => i !== index))}
          >
            Remove
          </button>
        </div>
      ))}
      {canAdd && (
        <>
          <div className="flex gap-1">
            <select
              aria-label="Person to add"
              data-testid="representation-person"
              className={inputClass}
              value={chosen}
              onChange={(e) => setChosen(e.target.value)}
            >
              <option value="">Choose a person</option>
              {people
                ?.filter((p) => !listed.has(p.record.id))
                .map((p) => (
                  <option key={p.record.id} value={p.record.id}>
                    {labels.get(p.record.id)}
                  </option>
                ))}
            </select>
            <button
              type="button"
              data-testid="representation-add"
              className={`${buttonClass} shrink-0`}
              disabled={!chosen}
              onClick={() => {
                onChange([...entries, newEntry(chosen)]);
                setChosen('');
              }}
            >
              Add artist
            </button>
          </div>
          <div className="flex gap-1">
            <input
              aria-label="Name of a new person"
              placeholder="Marcel Broodthaers"
              data-testid="representation-new-name"
              className={inputClass}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                // Enter here adds the person; it does not save the gallery.
                if (e.key !== 'Enter') return;
                e.preventDefault();
                void createAndAdd();
              }}
            />
            <button
              type="button"
              data-testid="representation-create"
              className={`${buttonClass} shrink-0`}
              disabled={!name.trim()}
              onClick={() => void createAndAdd()}
            >
              Create person and add
            </button>
          </div>
        </>
      )}
    </div>
  );
};
