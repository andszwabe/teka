import React, { useEffect, useMemo, useRef, useState } from 'react';
import { resolveCreators } from '../../shared/creators';
import {
  TITLE_VALIDATION_MESSAGES,
  validateTitleInput,
  type TitleValidation,
} from '../../shared/name-key';
import {
  findExactTitleMatch,
  matchTitleCandidates,
  resolveTitleSubmission,
  type TitleCandidate,
} from '../../shared/title-matcher';
import { FieldPill, SmartCombobox, type ComboboxOption } from './SmartCombobox';

export function formatTitleCandidateDetail(candidate: TitleCandidate): string | undefined {
  const creators = resolveCreators(candidate);
  const metaParts = [
    creators.length > 0 ? creators.join(', ') : null,
    candidate.year,
    candidate.dimensionsRaw,
    candidate.medium,
  ].filter(Boolean);
  return metaParts.length > 0 ? metaParts.join(' · ') : undefined;
}

interface ArtworkTitleFieldProps {
  value: string;
  candidates: readonly TitleCandidate[];
  onChange: (nextValue: string, meta?: { fromSuggestion?: boolean }) => void;
  onAcceptCandidate: (candidate: TitleCandidate) => void;
  onCreateWork: (cleanTitle: string) => void;
  placeholder?: string;
  inputTestId?: string;
  pillTestId?: string;
  className?: string;
  autofilled?: boolean;
  requiredEmpty?: boolean;
  /** A new object opens the field again with the typed text; Escape then puts `previous` back. */
  editRequest?: { previous: string } | null;
}

export const ArtworkTitleField: React.FC<ArtworkTitleFieldProps> = ({
  value,
  candidates,
  onChange,
  onAcceptCandidate,
  onCreateWork,
  placeholder = 'Work title — type to match or press Enter to create…',
  inputTestId = 'ingest-title-input',
  pillTestId = 'ingest-title-pill',
  className,
  autofilled = false,
  requiredEmpty = false,
  editRequest = null,
}) => {
  const suggestions = useMemo(() => matchTitleCandidates(value, candidates, 6), [value, candidates]);
  const exactMatch = useMemo(() => findExactTitleMatch(value, candidates), [value, candidates]);
  const cleanTrimmed = value.normalize('NFC').replace(/\s+/g, ' ').trim();
  // An empty field is the untitled case, not a typo: only a typed value is validated here.
  const validation: TitleValidation = value.trim() ? validateTitleInput(value) : { ok: true };
  const validationMessage =
    !validation.ok && validation.reason ? TITLE_VALIDATION_MESSAGES[validation.reason] : null;
  const showCreateAction = cleanTrimmed.length > 0 && !exactMatch && validation.ok;

  // The field starts open. Enter (or blur) commits the typed title to the pill; clicking the
  // pill reopens it, and Escape puts the previously committed value back.
  const [editing, setEditing] = useState(true);
  const committedValueRef = useRef(value);
  const focusAfterEditRef = useRef(false);
  const fieldRef = useRef<HTMLDivElement | null>(null);
  // Typed text not yet matched or created, and whether Escape discarded the edit.
  const typedRef = useRef(false);
  const cancelledRef = useRef(false);

  useEffect(() => {
    if (!editing) committedValueRef.current = value;
  }, [editing, value]);

  useEffect(() => {
    if (!editing || !focusAfterEditRef.current) return;
    focusAfterEditRef.current = false;
    const input = fieldRef.current?.querySelector('input');
    input?.focus();
    input?.select();
  }, [editing]);

  const seenRequestRef = useRef<{ previous: string } | null>(null);
  useEffect(() => {
    if (!editRequest || seenRequestRef.current === editRequest) return;
    seenRequestRef.current = editRequest;
    committedValueRef.current = editRequest.previous;
    // The typed title still has no answer, so leaving the field asks again.
    typedRef.current = true;
    cancelledRef.current = false;
    const input = fieldRef.current?.querySelector('input');
    if (input) {
      input.focus();
      input.select();
      return;
    }
    focusAfterEditRef.current = true;
    setEditing(true);
  }, [editRequest]);

  const beginEdit = () => {
    focusAfterEditRef.current = true;
    setEditing(true);
  };

  const commitEdit = () => {
    if (!validation.ok) return;
    if (!value.trim()) return;
    setEditing(false);
  };

  const cancelEdit = () => {
    cancelledRef.current = true;
    typedRef.current = false;
    const previous = committedValueRef.current;
    if (previous !== value) onChange(previous, { fromSuggestion: false });
    setEditing(previous.trim().length === 0);
  };

  const options: ComboboxOption[] = useMemo(() => {
    let similarSeparatorShown = false;
    return suggestions.map((c) => {
      const similar = c.tier === 'similar';
      const separatorBefore = similar && !similarSeparatorShown ? 'Similar existing work' : undefined;
      if (similar) similarSeparatorShown = true;
      return {
        key: `${c.source}-${c.invNo}-${c.title}`,
        value: c.title,
        label: c.title,
        detail: formatTitleCandidateDetail(c),
        badge: c.source === 'session' ? 'This import' : 'Vault',
        payload: c,
        separatorBefore,
        autoAccept: !similar,
      };
    });
  }, [suggestions]);

  const commitCreateOrMatch = () => {
    if (!validation.ok) return;
    typedRef.current = false;
    const res = resolveTitleSubmission(value, candidates, (cleanTitle) => ({
      invNo: '',
      title: cleanTitle,
      creator: null,
      creators: [],
      year: null,
      medium: null,
      heightCm: null,
      widthCm: null,
      depthCm: null,
      dimensionsRaw: null,
      copyright: null,
    }));
    if (res.kind === 'existing') {
      onAcceptCandidate(res.candidate);
    } else if (res.kind === 'created') {
      onCreateWork(res.artwork.title);
    }
  };

  if (!editing && value.trim().length > 0) {
    return (
      <button
        type="button"
        data-testid={pillTestId}
        aria-label={`Edit title ${value}`}
        onClick={beginEdit}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          beginEdit();
        }}
        className="p-0 m-0 border-0 bg-transparent text-left cursor-pointer max-w-full"
      >
        <FieldPill label={value} autofilled={autofilled} />
      </button>
    );
  }

  return (
    <div
      ref={fieldRef}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commitEdit();
          return;
        }
        if (e.key === 'Escape') {
          cancelEdit();
        }
      }}
      onFocus={() => {
        cancelledRef.current = false;
      }}
      onBlur={(e) => {
        const next = e.relatedTarget as Node | null;
        if (next && e.currentTarget.contains(next)) return;
        if (cancelledRef.current) return;
        // Same create-or-link step as Enter, but never a partial suggestion.
        if (typedRef.current && value.trim()) commitCreateOrMatch();
        commitEdit();
      }}
    >
      <SmartCombobox
        mode="single"
        value={value}
        onChange={(next, meta) => {
          typedRef.current = !meta?.fromSuggestion;
          cancelledRef.current = false;
          onChange(next, meta);
        }}
        onCancel={cancelEdit}
        options={options}
        skipLocalFilter
        limit={6}
        onSelectOption={(opt) => {
          if (opt.payload) {
            onAcceptCandidate(opt.payload as TitleCandidate);
          }
          setEditing(false);
        }}
        createAction={{
          show: showCreateAction,
          label: `Create work “${cleanTrimmed}”`,
          onCreate: () => {
            commitCreateOrMatch();
            setEditing(false);
          },
          testId: 'title-create-option',
        }}
        placeholder={placeholder}
        inputTestId={inputTestId}
        listTestId="title-suggestions-list"
        itemTestId="title-suggestion-item"
        className={className}
        autofilled={autofilled}
        requiredEmpty={requiredEmpty}
      />
      {validationMessage && (
        <span
          data-testid="title-validation-notice"
          role="alert"
          className="block mt-1 text-[10px]"
          style={{ color: 'var(--alert-error)' }}
        >
          {validationMessage}
        </span>
      )}
    </div>
  );
};
