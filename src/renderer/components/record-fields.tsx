/** The fields the venue and person record forms share. */
import React from 'react';
import type { StoredPerson } from '../../shared/entities';

export const inputClass =
  'w-full h-7 px-2 text-[12px] border rounded-[5px] bg-transparent text-[var(--text-primary)] border-[var(--border-strong)]';
export const areaClass =
  'w-full px-2 py-1.5 text-[12px] border rounded-[5px] bg-transparent text-[var(--text-primary)] border-[var(--border-strong)]';
export const buttonClass =
  'h-7 px-2.5 text-[12px] border rounded-[5px] bg-transparent text-[var(--text-primary)] border-[var(--border-strong)] cursor-pointer hover:bg-[var(--state-hover)] disabled:opacity-40 disabled:cursor-default';

export const Field: React.FC<{ label: string; children: React.ReactNode }> = ({
  label,
  children,
}) => (
  <label className="flex flex-col gap-1 text-[11px] text-[var(--text-muted)]">
    {label}
    {children}
  </label>
);

/** Rows of text fields, such as links or contacts. */
export function Rows<T extends object>({
  title,
  addLabel,
  columns,
  rows,
  blank,
  onChange,
}: {
  title: string;
  addLabel: string;
  columns: ReadonlyArray<[keyof T & string, string]>;
  rows: T[];
  blank: T;
  onChange: (rows: T[]) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="text-[11px] text-[var(--text-muted)]">{title}</div>
      {rows.map((row, index) => (
        <div key={index} className="flex gap-1">
          {columns.map(([key, label]) => (
            <input
              key={key}
              aria-label={label}
              placeholder={label}
              className={inputClass}
              value={String(row[key] ?? '')}
              onChange={(e) =>
                onChange(rows.map((r, i) => (i === index ? { ...r, [key]: e.target.value } : r)))
              }
            />
          ))}
          <button
            type="button"
            className={buttonClass}
            onClick={() => onChange(rows.filter((_, i) => i !== index))}
          >
            Remove
          </button>
        </div>
      ))}
      <button
        type="button"
        className={`${buttonClass} self-start`}
        onClick={() => onChange([...rows, blank])}
      >
        {addLabel}
      </button>
    </div>
  );
}

/** A name for each person record, with enough added to tell two with one name apart. */
export function personLabels(people: readonly StoredPerson[]): Map<string, string> {
  const used = new Map<string, number>();
  return new Map(
    people.map(({ record }) => {
      const label = [record.public.name, record.public.professions.join(', ')]
        .filter(Boolean)
        .join(' · ');
      const count = (used.get(label) ?? 0) + 1;
      used.set(label, count);
      return [record.id, count > 1 ? `${label} (${count})` : label];
    }),
  );
}
