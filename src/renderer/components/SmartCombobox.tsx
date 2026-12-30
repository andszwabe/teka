import React, { useEffect, useMemo, useRef, useState } from 'react';
import { normalizeTitleQuery } from '../../shared/title-matcher';
import { resolveChipBlurCommit } from '../../shared/chip-input';
import { useCancelOnBlurCall } from '../lib/use-cancel-on-blur';

export interface ComboboxOption {
  key?: string;
  value: string;
  label?: string;
  detail?: string;
  badge?: string;
  payload?: unknown;
  /** A non-interactive label rendered immediately above this option (e.g. a group heading). */
  separatorBefore?: string;
  /**
   * `false` keeps the option out of Enter/Tab auto-accept. An explicit highlight (arrow keys,
   * hover) can still select it, so a near-duplicate is offered without being chosen for the user.
   */
  autoAccept?: boolean;
}

export interface ComboboxChip {
  label: string;
  key?: string;
  value?: string;
  isExtension?: boolean;
  autofilled?: boolean;
}

/**
 * Shared paper-field style: quiet resting bottom hairline, soft hover fill, crisp accent focus
 * underline, and visible keyboard focus ring. Error states apply inline `borderColor` so both the
 * visual bottom rule and computed border colour reflect `--alert-error`.
 */
export const PAPER_FIELD_CLASS =
  'w-full h-7 px-1 text-[12px] border-0 border-b border-b-[var(--border-strong)] rounded-none bg-transparent text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors hover:bg-[var(--state-hover)] focus:bg-transparent focus:border-b-[var(--text-primary)] focus:shadow-[0_1px_0_var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] data-[required-empty=true]:focus:shadow-[0_1px_0_var(--alert-error)] aria-[invalid=true]:focus:shadow-[0_1px_0_var(--alert-error)] disabled:opacity-50 disabled:cursor-default disabled:hover:bg-transparent';

const DEFAULT_COMBOBOX_INPUT_CLASS = PAPER_FIELD_CLASS.replace('h-7', 'h-8');

const PAPER_FIELD_READONLY_CLASS =
  'w-full h-8 px-1 text-[12px] border-0 rounded-none bg-transparent text-[var(--text-secondary)] cursor-default focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]';

/**
 * The one committed-pill look: a quiet inline token holding a value that has been recorded.
 * Vocabulary chips use a soft fill with no box border; custom extension chips keep a dashed
 * outline so they stay visually distinct.
 */
export const FieldPill: React.FC<{
  label: string;
  testId?: string;
  autofilled?: boolean;
  isExtension?: boolean;
  onRemove?: () => void;
  removeLabel?: string;
}> = ({ label, testId, autofilled = false, isExtension = false, onRemove, removeLabel }) => (
  <span
    data-testid={testId}
    data-chip-kind={isExtension ? 'extension' : 'vocab'}
    data-autofilled={autofilled ? 'true' : undefined}
    className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] rounded-[4px] max-w-full ${
      isExtension ? 'border border-dashed' : 'border-0'
    }`}
    style={{
      backgroundColor: isExtension ? 'transparent' : 'var(--state-hover)',
      borderColor: isExtension ? 'var(--border-strong)' : undefined,
      color: autofilled ? 'var(--text-autofill)' : 'var(--text-primary)',
    }}
  >
    <span className="truncate">{label}</span>
    {isExtension && (
      <span
        className="text-[9px] uppercase tracking-[0.04em]"
        style={{ color: 'var(--text-muted)' }}
      >
        ext
      </span>
    )}
    {onRemove && (
      <button
        type="button"
        aria-label={removeLabel ?? `Remove ${label}`}
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        className="border-0 bg-transparent p-0 text-[12px] leading-none cursor-pointer rounded-[3px] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
        style={{ color: 'var(--text-muted)' }}
      >
        ×
      </button>
    )}
  </span>
);

export interface ChipUndoStackEntry {
  key?: string;
  label?: string;
  value: string;
}

export interface ChipUndoResolution {
  chipIndex: number;
  stackIndex: number;
}

function chipMatchesUndoEntry(chip: ComboboxChip, entry: ChipUndoStackEntry): boolean {
  if (chip.key && entry.key && chip.key === entry.key) return true;
  const entryLabel = normalizeTitleQuery(entry.label ?? entry.value);
  if (entryLabel && normalizeTitleQuery(chip.label) === entryLabel) return true;
  return Boolean(
    entry.value &&
      chip.value &&
      normalizeTitleQuery(chip.value) === normalizeTitleQuery(entry.value),
  );
}

/**
 * Small undo stack for chip fields: Ctrl/Cmd+Z on an empty input removes the chip this control
 * added last. Entries whose chip is already gone are skipped, so removing a chip with its × does
 * not leave Ctrl+Z pointing at a different work.
 */
export function resolveChipUndo(
  chips: readonly ComboboxChip[],
  stack: readonly ChipUndoStackEntry[],
): ChipUndoResolution | null {
  for (let stackIndex = stack.length - 1; stackIndex >= 0; stackIndex -= 1) {
    const entry = stack[stackIndex];
    if (!entry) continue;
    for (let chipIndex = chips.length - 1; chipIndex >= 0; chipIndex -= 1) {
      const chip = chips[chipIndex];
      if (chip && chipMatchesUndoEntry(chip, entry)) {
        return { chipIndex, stackIndex };
      }
    }
  }
  return null;
}

/**
 * Ctrl/Cmd+Z is ours only when the field is empty and the stack knows a chip to take back.
 * With text in the input it returns null, leaving the keystroke to the browser's native undo.
 */
export function resolveChipUndoKey(
  event: {
    key: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
  },
  textValue: string,
  chips: readonly ComboboxChip[],
  stack: readonly ChipUndoStackEntry[],
): ChipUndoResolution | null {
  if (event.key.toLowerCase() !== 'z') return null;
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return null;
  if (textValue.length > 0) return null;
  return resolveChipUndo(chips, stack);
}

export interface ShotVariantOptionLike {
  value: string;
  label: string;
  help?: string;
}

/**
 * Filters shot-variant options with the same diacritic-folding idiom as title matching.
 * Prefix matches (label or stored value) rank above substring matches; within a tier the
 * canonical input order is kept, so the six options never reshuffle for no reason.
 */
export function matchShotVariantOptions(
  options: readonly ShotVariantOptionLike[],
  query: string,
): ShotVariantOptionLike[] {
  const qNorm = normalizeTitleQuery(query);
  if (!qNorm) return options.slice();

  const scored: Array<{ opt: ShotVariantOptionLike; tier: number; index: number }> = [];
  options.forEach((opt, index) => {
    const labelNorm = normalizeTitleQuery(opt.label);
    const valueNorm = normalizeTitleQuery(opt.value);
    const startsWith = labelNorm.startsWith(qNorm) || valueNorm.startsWith(qNorm);
    const contains = labelNorm.includes(qNorm) || valueNorm.includes(qNorm);
    if (!contains) return;
    scored.push({ opt, tier: startsWith ? 0 : 1, index });
  });

  scored.sort((a, b) => (a.tier !== b.tier ? a.tier - b.tier : a.index - b.index));
  return scored.map((entry) => entry.opt);
}

/**
 * Locates the matched run in the original label so the listbox can mark it without a
 * browser-yellow `<mark>`. The six labels are ASCII, so the folded span maps 1:1.
 */
export function shotVariantLabelMatch(
  label: string,
  query: string,
): { start: number; end: number } | null {
  const foldedQuery = normalizeTitleQuery(query);
  if (!foldedQuery) return null;
  const start = normalizeTitleQuery(label).indexOf(foldedQuery);
  if (start === -1) return null;
  return { start, end: start + foldedQuery.length };
}

export function matchShotVariant(
  options: readonly ShotVariantOptionLike[],
  query: string,
): string | null {
  if (!query.trim()) return null;
  return matchShotVariantOptions(options, query)[0]?.value ?? null;
}

export function stepShotVariant(
  value: string,
  options: readonly ShotVariantOptionLike[],
  delta: number,
): string {
  if (options.length === 0) return value;
  const current = options.findIndex((opt) => opt.value === value);
  const base = current < 0 ? 0 : current;
  const next = (base + delta + options.length) % options.length;
  return options[next]?.value ?? value;
}

export function resolveShotVariantKey(input: {
  key: string;
  value: string;
  text: string;
  options: readonly ShotVariantOptionLike[];
}): { value: string; label: string; text: string } | null {
  const { key, value, text, options } = input;
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    const nextValue = stepShotVariant(value, options, key === 'ArrowDown' ? 1 : -1);
    const label = options.find((opt) => opt.value === nextValue)?.label ?? nextValue;
    return { value: nextValue, label, text: label };
  }
  if (key === 'Enter' || key === 'Escape') {
    const matched = key === 'Enter' ? matchShotVariant(options, text) : null;
    const nextValue = matched ?? value;
    const label = options.find((opt) => opt.value === nextValue)?.label ?? nextValue;
    return { value: nextValue, label, text: label };
  }
  return null;
}

/**
 * An input-backed combobox for the six shot variants. A native `<select>` is skipped by
 * Chromium's Tab order when macOS Full Keyboard Access is off; an input is a normal Tab stop and
 * keeps ↑/↓/Enter/typeahead behaviour in both Import and the Details panel. The listbox is a real
 * ARIA listbox so agents and screen readers can see the same six options a person sees on focus.
 */
export const ShotVariantCombobox: React.FC<{
  value: string;
  options: readonly ShotVariantOptionLike[];
  onChange: (value: string) => void;
  testId: string;
  className?: string;
  'aria-label'?: string;
}> = ({ value, options, onChange, testId, className, 'aria-label': ariaLabel }) => {
  const [text, setText] = useState(() => options.find((opt) => opt.value === value)?.label ?? value);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const [focused, setFocused] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const blurActionRef = useRef<'normal' | 'cancel' | 'committed'>('normal');

  const idBase = `shot-variant-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const listboxId = `${idBase}-listbox`;
  const optionId = (optionValue: string) =>
    `${idBase}-option-${optionValue.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const committedLabel = useMemo(
    () => options.find((opt) => opt.value === value)?.label ?? value,
    [options, value],
  );
  const openRef = useRef(open);
  openRef.current = open;
  const committedLabelRef = useRef(committedLabel);
  committedLabelRef.current = committedLabel;

  useEffect(() => {
    if (focused) return;
    setText(committedLabel);
  }, [value, options, focused, committedLabel]);

  const filtered = useMemo(() => matchShotVariantOptions(options, query), [options, query]);

  const openListbox = () => {
    blurActionRef.current = 'normal';
    openRef.current = true;
    setQuery('');
    setOpen(true);
    const currentIdx = options.findIndex((opt) => opt.value === value);
    setHighlighted(currentIdx >= 0 ? currentIdx : -1);
  };

  const cancelOpen = () => {
    blurActionRef.current = 'cancel';
    openRef.current = false;
    setOpen(false);
    setQuery('');
    setHighlighted(-1);
    setText(committedLabelRef.current);
  };
  const cancelOpenRef = useRef(cancelOpen);
  cancelOpenRef.current = cancelOpen;

  const commitOption = (opt: ShotVariantOptionLike) => {
    blurActionRef.current = 'committed';
    openRef.current = false;
    setText(opt.label);
    setQuery('');
    setOpen(false);
    setHighlighted(-1);
    if (opt.value !== value) onChange(opt.value);
  };

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const hadOwnBlur = Object.prototype.hasOwnProperty.call(el, 'blur');
    const originalBlur = el.blur;
    function blurWithEscapeCancel(this: HTMLInputElement) {
      if (openRef.current) {
        cancelOpenRef.current();
      }
      originalBlur.call(this);
    }
    el.blur = blurWithEscapeCancel;
    return () => {
      if (hadOwnBlur) {
        el.blur = originalBlur;
      } else {
        delete (el as { blur?: unknown }).blur;
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleDocumentMouseDown = (event: MouseEvent) => {
      if (wrapperRef.current?.contains(event.target as Node)) return;
      // Clicking away only closes the list; the blur that follows commits an exact match.
      openRef.current = false;
      setOpen(false);
      setHighlighted(-1);
    };
    document.addEventListener('mousedown', handleDocumentMouseDown);
    return () => document.removeEventListener('mousedown', handleDocumentMouseDown);
  }, [open]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      blurActionRef.current = 'normal';
      if (!open) {
        openRef.current = true;
        setOpen(true);
      }
      if (filtered.length === 0) return;
      setHighlighted((prev) => (prev < 0 ? 0 : (prev + 1) % filtered.length));
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      blurActionRef.current = 'normal';
      if (!open) {
        openRef.current = true;
        setOpen(true);
      }
      if (filtered.length === 0) return;
      setHighlighted((prev) => (prev < 0 ? filtered.length - 1 : prev <= 0 ? filtered.length - 1 : prev - 1));
      return;
    }

    if (e.key === 'Enter') {
      if (!open || filtered.length === 0) return;
      const chosen = filtered[highlighted] ?? filtered[0];
      if (!chosen) return;
      e.preventDefault();
      commitOption(chosen);
      return;
    }

    if (e.key === 'Tab') {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!e.shiftKey && open && filtered.length > 0) {
        const chosen = filtered[highlighted] ?? filtered[0];
        if (chosen) commitOption(chosen);
        return;
      }
      if (open) {
        openRef.current = false;
        setOpen(false);
        setQuery('');
        setHighlighted(-1);
      }
      return;
    }

    if (e.key === 'Escape') {
      if (!open) return;
      e.preventDefault();
      e.stopPropagation();
      cancelOpen();
    }
  };

  const handleBlur = () => {
    const action = blurActionRef.current;
    blurActionRef.current = 'normal';
    openRef.current = false;
    setFocused(false);
    setHighlighted(-1);
    setQuery('');
    setOpen(false);

    if (action === 'committed') return;
    if (action === 'cancel') {
      setText(committedLabel);
      return;
    }

    const typedNorm = normalizeTitleQuery(text);
    const exact = options.find(
      (opt) =>
        normalizeTitleQuery(opt.label) === typedNorm ||
        normalizeTitleQuery(opt.value) === typedNorm,
    );
    if (exact) {
      setText(exact.label);
      if (exact.value !== value) onChange(exact.value);
      return;
    }
    setText(committedLabel);
  };

  return (
    <div ref={wrapperRef} className="relative w-full">
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-haspopup="listbox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={
          open && highlighted >= 0 && filtered[highlighted]
            ? optionId(filtered[highlighted].value)
            : undefined
        }
        aria-label={ariaLabel}
        data-testid={testId}
        value={text}
        onChange={(e) => {
          const raw = e.target.value;
          blurActionRef.current = 'normal';
          openRef.current = true;
          setText(raw);
          setQuery(raw);
          setOpen(true);
          const nextFiltered = matchShotVariantOptions(options, raw);
          setHighlighted(nextFiltered.length > 0 ? 0 : -1);
        }}
        onFocus={(e) => {
          setFocused(true);
          openListbox();
          e.currentTarget.select();
        }}
        onClick={() => {
          if (!open) openListbox();
        }}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        className={className ?? PAPER_FIELD_CLASS}
      />

      {open && (
        <div
          role="listbox"
          id={listboxId}
          aria-label={ariaLabel ?? 'Shot variants'}
          data-testid={`${testId}-listbox`}
          className="absolute left-0 right-0 top-full mt-0.5 z-30 border rounded-[5px] max-h-60 overflow-y-auto shadow-sm"
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-strong)',
          }}
        >
          {filtered.map((opt, idx) => {
            const active = idx === highlighted;
            const match = shotVariantLabelMatch(opt.label, query);
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                id={optionId(opt.value)}
                tabIndex={-1}
                data-testid={`${testId}-option-${opt.value}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  commitOption(opt);
                }}
                onMouseEnter={() => setHighlighted(idx)}
                className="w-full px-2.5 py-1.5 text-left flex flex-col gap-0.5 border-0 cursor-pointer"
                style={{
                  backgroundColor: active ? 'var(--state-hover)' : 'transparent',
                  color: 'var(--text-primary)',
                }}
              >
                <span className="text-[12px] font-medium truncate">
                  {match ? (
                    <>
                      {opt.label.slice(0, match.start)}
                      <mark
                        data-shot-variant-match={opt.value}
                        style={{
                          backgroundColor: 'transparent',
                          color: 'inherit',
                          fontWeight: 600,
                        }}
                      >
                        {opt.label.slice(match.start, match.end)}
                      </mark>
                      {opt.label.slice(match.end)}
                    </>
                  ) : (
                    opt.label
                  )}
                </span>
                {active && opt.help && (
                  <span
                    data-testid={`${testId}-help`}
                    className="text-[10px] leading-snug"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {opt.help}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

interface SmartComboboxProps {
  mode?: 'single' | 'chips';
  value?: string;
  onChange?: (nextValue: string, meta?: { fromSuggestion?: boolean }) => void;
  chips?: ReadonlyArray<ComboboxChip>;
  onAddChip?: (value: string, option?: ComboboxOption) => void;
  onRemoveChip?: (index: number) => void;
  options?: readonly ComboboxOption[];
  loadOptions?: (query: string) => Promise<ComboboxOption[]>;
  onSelectOption?: (option: ComboboxOption) => void;
  createAction?: {
    show: boolean;
    label: string;
    onCreate: () => void;
    testId?: string;
  };
  readOnly?: boolean;
  autofilled?: boolean;
  requiredEmpty?: boolean;
  placeholder?: string;
  wrapperTestId?: string;
  inputTestId?: string;
  ariaLabel?: string;
  dataPrestageField?: string;
  listTestId?: string;
  itemTestId?: string;
  chipTestId?: string;
  className?: string;
  limit?: number;
  showOnEmptyQuery?: boolean;
  skipLocalFilter?: boolean;
  emptyMessage?: string;
  /**
   * Controls what uncommitted text in `mode="chips"` does on Enter/blur/Tab:
   * - `free` (default): commits typed text as a chip.
   * - `exact-only`: only accepts an explicit selection or exact match; anything else clears.
   * - `free-unless-partial`: commits typed text only when no suggestion partially matches;
   *   a partial match never auto-accepts and leaves the input empty.
   */
  chipCommitPolicy?: 'free' | 'exact-only' | 'free-unless-partial';
  /** Escape left the field through the global blur listener. */
  onCancel?: () => void;
}

function rankLocalOptions(
  query: string,
  options: readonly ComboboxOption[],
  limit: number,
  showOnEmptyQuery: boolean,
): ComboboxOption[] {
  const qNorm = normalizeTitleQuery(query);
  if (!qNorm) {
    if (!showOnEmptyQuery) return [];
    return options.slice(0, limit);
  }

  const scored: Array<{ opt: ComboboxOption; tier: number; idx: number }> = [];
  for (const opt of options) {
    const label = opt.label ?? opt.value;
    const norm = normalizeTitleQuery(label);
    const idx = norm.indexOf(qNorm);
    if (idx === -1) continue;
    let tier = 3;
    if (norm === qNorm) tier = 0;
    else if (norm.startsWith(qNorm)) tier = 1;
    else if (norm.split(/[\s\-_/]+/).some((w) => w.startsWith(qNorm))) tier = 2;
    scored.push({ opt, tier, idx });
  }

  scored.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.idx !== b.idx) return a.idx - b.idx;
    return (a.opt.label ?? a.opt.value).localeCompare(b.opt.label ?? b.opt.value);
  });

  return scored.slice(0, limit).map((s) => s.opt);
}

export const SmartCombobox: React.FC<SmartComboboxProps> = ({
  mode = 'single',
  value,
  onChange,
  chips = [],
  onAddChip,
  onRemoveChip,
  options = [],
  loadOptions,
  onSelectOption,
  createAction,
  readOnly = false,
  autofilled = false,
  requiredEmpty = false,
  placeholder,
  wrapperTestId,
  inputTestId,
  ariaLabel,
  dataPrestageField,
  listTestId,
  itemTestId,
  chipTestId,
  className,
  limit = 8,
  showOnEmptyQuery = false,
  skipLocalFilter = false,
  emptyMessage,
  chipCommitPolicy = 'free',
  onCancel,
}) => {
  const [internalText, setInternalText] = useState('');
  const textValue = value !== undefined ? value : internalText;

  const setText = (next: string, meta?: { fromSuggestion?: boolean }) => {
    if (value === undefined) setInternalText(next);
    onChange?.(next, meta);
  };

  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);
  const [asyncResult, setAsyncResult] = useState<{
    query: string;
    options: ComboboxOption[];
  }>({ query: '', options: [] });
  const [loadingAsync, setLoadingAsync] = useState(false);
  const reqSeqRef = useRef(0);
  const loadOptionsRef = useRef(loadOptions);
  loadOptionsRef.current = loadOptions;
  const hasLoadOptions = Boolean(loadOptions);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const chipUndoRef = useRef<ChipUndoStackEntry[]>([]);
  // True while the input holds typing that nothing has committed or cancelled yet.
  const pendingRef = useRef(false);

  const recordChipAdd = (entry: ChipUndoStackEntry) => {
    chipUndoRef.current = [...chipUndoRef.current, entry];
  };

  const chipLabels = useMemo(() => chips.map((chip) => chip.label ?? chip.value), [chips]);

  const chipNormSet = useMemo(() => {
    const s = new Set<string>();
    for (const c of chips) {
      const l = normalizeTitleQuery(c.label);
      if (l) s.add(l);
      if (c.value) {
        const v = normalizeTitleQuery(c.value);
        if (v) s.add(v);
      }
    }
    return s;
  }, [chips]);

  useEffect(() => {
    if (!hasLoadOptions || readOnly || !focused) {
      setLoadingAsync(false);
      return;
    }
    const trimmed = textValue.trim();
    if (!trimmed && !showOnEmptyQuery) {
      setAsyncResult({ query: '', options: [] });
      setLoadingAsync(false);
      return;
    }
    const loader = loadOptionsRef.current;
    if (!loader) {
      setLoadingAsync(false);
      return;
    }
    const seq = ++reqSeqRef.current;
    setLoadingAsync(true);
    void loader(trimmed)
      .then((res) => {
        if (reqSeqRef.current === seq) {
          setAsyncResult({ query: trimmed, options: res.slice(0, limit) });
          setLoadingAsync(false);
        }
      })
      .catch(() => {
        if (reqSeqRef.current === seq) {
          setAsyncResult({ query: trimmed, options: [] });
          setLoadingAsync(false);
        }
      });
  }, [hasLoadOptions, readOnly, focused, textValue, limit, showOnEmptyQuery]);

  const trimmedQuery = textValue.trim();
  const asyncMatchesCurrentQuery =
    !hasLoadOptions || (!loadingAsync && asyncResult.query === trimmedQuery);

  const suggestions = useMemo(() => {
    const base = hasLoadOptions
      ? asyncResult.options
      : skipLocalFilter
        ? options.slice(0, limit)
        : rankLocalOptions(textValue, options, limit, showOnEmptyQuery);
    if (mode === 'chips') {
      return base.filter(
        (o) =>
          !chipNormSet.has(normalizeTitleQuery(o.value)) &&
          !(o.label && chipNormSet.has(normalizeTitleQuery(o.label))),
      );
    }
    return base;
  }, [hasLoadOptions, asyncResult.options, skipLocalFilter, textValue, options, limit, showOnEmptyQuery, mode, chipNormSet]);

  // Order is untouched; this only decides what Enter/Tab may pick without an explicit highlight.
  const autoAcceptable = useMemo(
    () =>
      asyncMatchesCurrentQuery
        ? suggestions.filter((opt) => opt.autoAccept !== false)
        : [],
    [asyncMatchesCurrentQuery, suggestions],
  );

  const showEmptyMessage = Boolean(
    emptyMessage &&
      !readOnly &&
      focused &&
      !dismissed &&
      !loadingAsync &&
      textValue.trim().length > 0 &&
      suggestions.length === 0 &&
      !createAction?.show,
  );

  const isOpen =
    !readOnly &&
    focused &&
    !dismissed &&
    (suggestions.length > 0 || Boolean(createAction?.show) || showEmptyMessage);

  const acceptOption = (opt: ComboboxOption, refocus = true) => {
    pendingRef.current = false;
    if (mode === 'chips') {
      onAddChip?.(opt.value, opt);
      recordChipAdd({ key: opt.key, label: opt.label, value: opt.value });
      setText('');
      setHighlightedIdx(-1);
      setDismissed(false);
      if (refocus) inputRef.current?.focus();
    } else {
      setText(opt.value, { fromSuggestion: true });
      onSelectOption?.(opt);
      setDismissed(true);
      setHighlightedIdx(-1);
    }
  };

  const findExactOption = (clean: string): ComboboxOption | undefined => {
    const cleanNorm = normalizeTitleQuery(clean);
    if (!cleanNorm || !asyncMatchesCurrentQuery) return undefined;
    return (mode === 'chips' ? suggestions : autoAcceptable).find(
      (s) =>
        normalizeTitleQuery(s.value) === cleanNorm ||
        Boolean(s.label && normalizeTitleQuery(s.label) === cleanNorm),
    );
  };

  // Leaving by mouse or Tab keeps exactly what was typed: it may link an exact match, never a
  // partial or highlighted suggestion.
  const commitTyped = () => {
    if (readOnly || !pendingRef.current) return;
    const exact = findExactOption(textValue.trim());
    if (exact) {
      acceptOption(exact, false);
      return;
    }
    if (mode !== 'chips') return;
    pendingRef.current = false;
    const rejectUnmatched =
      chipCommitPolicy === 'exact-only' ||
      (chipCommitPolicy === 'free-unless-partial' &&
        (!asyncMatchesCurrentQuery || suggestions.length > 0));
    if (rejectUnmatched) {
      setText('');
      setHighlightedIdx(-1);
      return;
    }
    const pending = resolveChipBlurCommit(textValue, chipLabels);
    if (pending) {
      onAddChip?.(pending);
      recordChipAdd({ value: pending });
    }
    setText('');
  };

  const cancelTyped = () => {
    pendingRef.current = false;
    if (mode === 'chips') setText('');
    setDismissed(true);
    setHighlightedIdx(-1);
  };

  useCancelOnBlurCall(inputRef, () => {
    cancelTyped();
    onCancel?.();
  });

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (readOnly) return;

    if (mode === 'chips') {
      const undo = resolveChipUndoKey(e, textValue, chips, chipUndoRef.current);
      if (undo) {
        e.preventDefault();
        chipUndoRef.current = chipUndoRef.current.slice(0, undo.stackIndex);
        onRemoveChip?.(undo.chipIndex);
        return;
      }
    }

    if (e.key === 'ArrowDown') {
      if (suggestions.length > 0) {
        e.preventDefault();
        setDismissed(false);
        setHighlightedIdx((prev) => (prev + 1) % suggestions.length);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      if (suggestions.length > 0) {
        e.preventDefault();
        setDismissed(false);
        setHighlightedIdx((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
      }
      return;
    }

    if (e.key === 'Tab') {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // Only a suggestion the user moved to is taken; otherwise the typed text stands.
      if (!e.shiftKey && isOpen && highlightedIdx >= 0 && suggestions[highlightedIdx]) {
        e.preventDefault();
        acceptOption(suggestions[highlightedIdx]);
        return;
      }
      commitTyped();
      return;
    }

    if (e.key === 'Enter') {
      if (mode === 'chips') {
        e.preventDefault();
        if (isOpen && highlightedIdx >= 0 && suggestions[highlightedIdx]) {
          acceptOption(suggestions[highlightedIdx]);
          return;
        }
        const clean = textValue.normalize('NFC').replace(/\s+/g, ' ').trim();
        if (clean) {
          const exact = findExactOption(clean);
          if (exact) {
            acceptOption(exact);
          } else if (
            chipCommitPolicy === 'exact-only' ||
            (chipCommitPolicy === 'free-unless-partial' &&
              (!asyncMatchesCurrentQuery || suggestions.length > 0))
          ) {
            pendingRef.current = false;
            setText('');
            setHighlightedIdx(-1);
          } else {
            pendingRef.current = false;
            onAddChip?.(clean);
            recordChipAdd({ value: clean });
            setText('');
            setHighlightedIdx(-1);
          }
        }
        return;
      }

      if (isOpen && highlightedIdx >= 0 && suggestions[highlightedIdx]) {
        e.preventDefault();
        acceptOption(suggestions[highlightedIdx]);
        return;
      }
      if (createAction?.show) {
        e.preventDefault();
        if (isOpen && autoAcceptable[0] && highlightedIdx === -1) {
          acceptOption(autoAcceptable[0]);
          return;
        }
        pendingRef.current = false;
        createAction.onCreate();
        setDismissed(true);
        setHighlightedIdx(-1);
        return;
      }
      if (isOpen && autoAcceptable[0]) {
        e.preventDefault();
        acceptOption(autoAcceptable[0]);
      } else if (isOpen && showEmptyMessage) {
        e.preventDefault();
        setDismissed(true);
        setHighlightedIdx(-1);
      }
      return;
    }

    if (e.key === 'Escape') {
      if (isOpen) e.preventDefault();
      cancelTyped();
      return;
    }

    if (e.key === 'Backspace' && mode === 'chips' && textValue.length === 0 && chips.length > 0) {
      e.preventDefault();
      onRemoveChip?.(chips.length - 1);
    }
  };

  const singleInputClass =
    readOnly && !className
      ? PAPER_FIELD_READONLY_CLASS
      : (className ?? DEFAULT_COMBOBOX_INPUT_CLASS);

  const chipWrapperClass = readOnly
    ? 'w-full min-h-8 px-1 py-1 border-0 rounded-none bg-transparent flex flex-wrap items-center gap-1 cursor-default'
    : `w-full min-h-8 px-1 py-1 border-0 border-b rounded-none bg-transparent flex flex-wrap items-center gap-1 cursor-text transition-colors hover:bg-[var(--state-hover)] focus-within:bg-transparent focus-within:outline focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-[var(--text-primary)] ${
        focused
          ? requiredEmpty
            ? 'border-b-[var(--alert-error)] shadow-[0_1px_0_var(--alert-error)]'
            : 'border-b-[var(--text-primary)] shadow-[0_1px_0_var(--text-primary)]'
          : 'border-b-[var(--border-strong)]'
      } focus-within:border-b-[var(--text-primary)] focus-within:shadow-[0_1px_0_var(--text-primary)] data-[required-empty=true]:focus-within:shadow-[0_1px_0_var(--alert-error)]`;

  return (
    <div className="relative">
      {mode === 'chips' ? (
        <div
          data-testid={wrapperTestId}
          data-required-empty={requiredEmpty ? 'true' : undefined}
          aria-invalid={requiredEmpty ? true : undefined}
          onClick={() => inputRef.current?.focus()}
          className={chipWrapperClass}
          style={!readOnly && requiredEmpty ? { borderColor: 'var(--alert-error)' } : undefined}
        >
          {chips.map((chip, idx) => (
            <FieldPill
              key={chip.key ?? `${chip.label}-${idx}`}
              label={chip.label}
              testId={chipTestId}
              isExtension={chip.isExtension}
              autofilled={chip.autofilled}
              onRemove={() => {
                onRemoveChip?.(idx);
                inputRef.current?.focus();
              }}
              removeLabel={`Remove ${chip.label}`}
            />
          ))}
          <input
            ref={inputRef}
            type="text"
            value={textValue}
            readOnly={readOnly}
            data-testid={inputTestId}
            data-prestage-field={dataPrestageField}
            aria-autocomplete="list"
            aria-expanded={isOpen}
            placeholder={chips.length === 0 ? placeholder : undefined}
            onFocus={() => {
              pendingRef.current = false;
              setFocused(true);
              setDismissed(false);
            }}
            onBlur={() => {
              setFocused(false);
              setHighlightedIdx(-1);
              // Suggestion rows prevent default on mousedown, so a click on one never gets here.
              commitTyped();
            }}
            aria-label={ariaLabel}
            aria-invalid={requiredEmpty ? true : undefined}
            onChange={(e) => {
              pendingRef.current = true;
              setText(e.target.value, { fromSuggestion: false });
              setDismissed(false);
              setHighlightedIdx(-1);
            }}
            onKeyDown={handleKeyDown}
            className="flex-1 min-w-[72px] h-6 text-[12px] outline-none bg-transparent border-0 text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
        </div>
      ) : (
        <input
          ref={inputRef}
          type="text"
          value={textValue}
          readOnly={readOnly}
          aria-readonly={readOnly}
          data-testid={inputTestId}
          data-prestage-field={dataPrestageField}
          data-autofilled={autofilled && !readOnly ? 'true' : undefined}
          data-required-empty={requiredEmpty ? 'true' : undefined}
          aria-label={ariaLabel}
          aria-invalid={requiredEmpty ? true : undefined}
          aria-autocomplete={readOnly ? undefined : 'list'}
          aria-expanded={readOnly ? undefined : isOpen}
          placeholder={placeholder}
          onFocus={() => {
            pendingRef.current = false;
            setFocused(true);
            setDismissed(false);
          }}
          onBlur={() => {
            setFocused(false);
            setHighlightedIdx(-1);
            commitTyped();
          }}
          onChange={(e) => {
            if (readOnly) return;
            pendingRef.current = true;
            setText(e.target.value, { fromSuggestion: false });
            setDismissed(false);
            setHighlightedIdx(-1);
          }}
          onKeyDown={handleKeyDown}
          className={singleInputClass}
          style={
            readOnly
              ? {
                  color: 'var(--text-secondary)',
                  cursor: 'default',
                  backgroundColor: 'transparent',
                  borderColor: 'transparent',
                  borderBottomWidth: 0,
                  boxShadow: 'none',
                }
              : {
                  ...(autofilled ? { color: 'var(--text-autofill)' } : undefined),
                  ...(requiredEmpty ? { borderColor: 'var(--alert-error)' } : undefined),
                }
          }
          title={readOnly ? 'Derived from City — change the city to change the country' : undefined}
        />
      )}

      {isOpen && (
        <div
          role="listbox"
          data-testid={listTestId}
          className="absolute left-0 right-0 top-full mt-0.5 z-30 border rounded-[5px] max-h-60 overflow-y-auto shadow-sm"
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-strong)',
          }}
        >
          {suggestions.map((opt, idx) => {
            const active = idx === highlightedIdx;
            return (
              <React.Fragment key={opt.key ?? `${opt.value}-${idx}`}>
                {opt.separatorBefore && (
                  <div
                    role="presentation"
                    data-testid={listTestId ? `${listTestId}-separator` : undefined}
                    data-separator={opt.separatorBefore}
                    className="px-2.5 pt-2 pb-1 text-[10px] uppercase tracking-[0.06em]"
                    style={{
                      color: 'var(--text-muted)',
                    }}
                  >
                    {opt.separatorBefore}
                  </div>
                )}
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-testid={itemTestId}
                  data-candidate-tier={opt.autoAccept === false ? 'similar' : undefined}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    acceptOption(opt);
                  }}
                  onMouseEnter={() => setHighlightedIdx(idx)}
                  className="w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 border-0 cursor-pointer"
                  style={{
                    backgroundColor: active ? 'var(--state-hover)' : 'transparent',
                    color: 'var(--text-primary)',
                  }}
                >
                  <div className="min-w-0 flex flex-col">
                    <span className="text-[12px] font-medium truncate">{opt.label ?? opt.value}</span>
                    {opt.detail && (
                      <span
                        className="text-[10px] truncate tabular-nums"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {opt.detail}
                      </span>
                    )}
                  </div>
                  {opt.badge && (
                    <span
                      className="text-[10px] shrink-0"
                      style={{
                        color: 'var(--text-muted)',
                      }}
                    >
                      {opt.badge}
                    </span>
                  )}
                </button>
              </React.Fragment>
            );
          })}

          {showEmptyMessage && (
            <div
              data-testid="combobox-empty-message"
              className="px-2.5 py-1.5 text-[11px]"
              style={{
                backgroundColor: 'var(--surface-panel)',
                color: 'var(--text-muted)',
              }}
            >
              {emptyMessage}
            </div>
          )}

          {createAction?.show && (
            <button
              type="button"
              data-testid={createAction.testId}
              onMouseDown={(e) => {
                e.preventDefault();
                pendingRef.current = false;
                createAction.onCreate();
                setDismissed(true);
                setHighlightedIdx(-1);
              }}
              className="w-full px-2.5 py-1.5 text-left text-[11px] flex items-center justify-between gap-2 border-0 bg-transparent hover:bg-[var(--state-hover)] cursor-pointer"
              style={{
                color: 'var(--text-secondary)',
              }}
            >
              <span className="truncate">{createAction.label}</span>
              <span className="text-[10px] uppercase tracking-[0.06em] shrink-0">Enter</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
