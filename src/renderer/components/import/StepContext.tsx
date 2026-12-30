import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_CREDIT_TEMPLATE, resolveCredit } from '../../../shared/credit';
import type { ImportContext } from '../../../shared/import-context';
import type { DateFormatPreference } from '../../../shared/date-format';
import type { ImportBranchName } from '../../../shared/import-session';
import type { ArchiveFieldSuggestions, CitySuggestion, EventKind, EventSummary } from '../../../shared/types';
import { matchPeopleByRegex } from '../../../shared/event-participants';
import { personNames } from '../../../shared/person-names';
import { resolveCreditArtistName } from '../../../shared/profile';
import { TITLE_VALIDATION_MESSAGES, validateTitleInput, type TitleValidation } from '../../../shared/name-key';
import { matchEventCandidates, normalizeTitleQuery } from '../../../shared/title-matcher';
import { DEFAULT_REQUIRED_FIELDS, normalizeRequiredFields } from '../../../shared/required-fields';
import { CURATOR_SEEDS, PERSON_SEEDS, deduplicateMultiValues } from '../../../shared/vocabularies';
import { useCancelOnBlurCall } from '../../lib/use-cancel-on-blur';
import { DateField } from '../DateField';
import { FieldLabel } from '../FieldLabel';
import { SmartCombobox, type ComboboxOption } from '../SmartCombobox';
import {
  addHostGallery,
  applyCitySuggestion,
  applyDerivedCountry,
  applyEventSelection,
  canAdvanceEvent,
  canAdvanceStudio,
  deriveYear,
  editCity,
  editCountry,
  editEventName,
  fairEventName,
  formatEventCandidateDetail,
  hostGalleriesVisible,
  removeHostGallery,
  setEventKind,
  setOpeningDate,
  setVenue,
  type EventAutofillField,
  type EventAutofillMap,
  type EventDraft,
} from './wizard-rules';

export interface ContextProfileDefaults {
  artistName: string;
  displayName: string;
  city: string;
  country: string;
  creditTemplate: string;
  untitledWord: string;
  defaultMedium: string;
  defaultCopyright: string;
}

/** Everything typed on this screen, so Back and Next never lose it. */
export interface StepContextDraft {
  studioName: string;
  form: EventDraft;
  creditTouched: boolean;
  hostInput: string;
  countryDirty: boolean;
  selectedEventId: string | null;
  autofilledFields: EventAutofillMap;
  manualFields: EventAutofillMap;
  eventFilledFields: EventAutofillMap;
  /** Typed text that is not a date yet. */
  invalidOpeningDate?: string;
  invalidClosingDate?: string;
}

export interface StepContextProps {
  branch: ImportBranchName;
  initialName: string;
  initialContext: ImportContext | null;
  defaults: ContextProfileDefaults;
  onNext: (payload: { context: ImportContext; studioName: string }) => void;
  /** What was typed here before the artist left this screen; wins over `initialContext`. */
  initialDraft?: StepContextDraft | null;
  /** Receives the draft whenever this screen is left, by Back or by Next. */
  onDraft?: (draft: StepContextDraft) => void;
  onBack?: () => void;
  busy: boolean;
  error: string | null;
  /** Overrides the Settings date format; dates are always handed on as ISO. */
  dateFormat?: DateFormatPreference;
  /** The Required Fields setting; a field it names loses its "(optional)" suffix. */
  requiredFields?: readonly string[];
}

export const inputClass =
  'w-full h-8 px-2.5 text-[12px] border outline-none bg-[var(--surface-app)] border-[var(--border-hairline)] text-[var(--text-primary)]';

export const EVENT_KIND_OPTIONS:Array<{ value: EventKind; label: string }> = [
  { value: 'gallery', label: 'Gallery exhibition' },
  { value: 'museum', label: 'Museum exhibition' },
  { value: 'fair', label: 'Fair' },
  { value: 'biennial', label: 'Biennial' },
  { value: 'auction', label: 'Auction' },
  { value: 'other', label: 'Other' },
];

function initialEventDraft(
  context: ImportContext | null,
  defaults: ContextProfileDefaults,
): EventDraft {
  const kind = context?.eventKind ?? 'gallery';
  const openingDate = context?.openingDate ?? '';
  const venue = context?.venue ?? '';
  const eventName =
    context?.eventName ||
    (kind === 'fair' ? fairEventName(venue, deriveYear(openingDate)) : '');
  return {
    kind,
    eventName,
    eventNameDirty: Boolean(context?.eventName),
    openingDate,
    closingDate: context?.closingDate ?? '',
    venue,
    hostGalleries: context?.hostGalleries ?? [],
    curator: personNames(context?.curator),
    exhibitionTextAuthor: personNames(context?.exhibitionTextAuthor),
    photographer: context?.photographer ?? '',
    city: context?.city || defaults.city,
    country: context?.country || defaults.country,
    countryDirty: false,
    credit: context?.credit ?? '',
  };
}

function studioContext(defaults: ContextProfileDefaults): ImportContext {
  return {
    captureType: 'studio',
    photographer: '',
    eventName: '',
    credit: '',
    year: String(new Date().getFullYear()),
    venue: '',
    city: '',
    country: '',
    curator: [],
    untitledWord: defaults.untitledWord || 'untitled',
    withArtists: [],
    artistName: defaults.artistName,
    defaultMedium: defaults.defaultMedium,
    defaultCopyright: defaults.defaultCopyright,
  };
}

/** Screen 2 (spec §3.3): one field for Studio, the event table for Event. Typing only; Next commits. */
export function StepContext({
  branch,
  initialName,
  initialContext,
  defaults,
  onNext,
  initialDraft,
  onDraft,
  onBack,
  busy,
  error,
  dateFormat,
  requiredFields = DEFAULT_REQUIRED_FIELDS,
}: StepContextProps) {
  const [studioName, setStudioName] = useState(initialDraft?.studioName ?? initialName);
  const [form, setForm] = useState<EventDraft>(
    () => initialDraft?.form ?? initialEventDraft(initialContext, defaults),
  );
  const [invalidOpeningDate, setInvalidOpeningDate] = useState(
    initialDraft?.invalidOpeningDate ?? '',
  );
  const [invalidClosingDate, setInvalidClosingDate] = useState(
    initialDraft?.invalidClosingDate ?? '',
  );
  const [creditTouched, setCreditTouched] = useState(
    initialDraft?.creditTouched ?? Boolean(initialContext?.credit),
  );
  const [hostInput, setHostInput] = useState(initialDraft?.hostInput ?? '');
  const formRef = useRef<HTMLDivElement | null>(null);
  const hostInputRef = useRef<HTMLInputElement | null>(null);
  const hostCancelledRef = useRef(false);
  const cityLookupSeqRef = useRef(0);
  const countryDirtyRef = useRef(initialDraft?.countryDirty ?? false);
  const [archiveEvents, setArchiveEvents] = useState<EventSummary[]>([]);
  const [archiveSuggestions, setArchiveSuggestions] = useState<ArchiveFieldSuggestions>({
    people: [],
    venues: [],
    cities: [],
    countries: [],
    curators: [],
    photographers: [],
    credits: [],
    eventNames: [],
    mediums: [],
  });
  const [selectedEventId, setSelectedEventId] = useState<string | null>(
    initialDraft?.selectedEventId ?? null,
  );
  const [autofilledFields, setAutofilledFields] = useState<EventAutofillMap>(
    initialDraft?.autofilledFields ?? {},
  );
  const manualFieldsRef = useRef<EventAutofillMap>(initialDraft?.manualFields ?? {});
  const eventFilledFieldsRef = useRef<EventAutofillMap>(initialDraft?.eventFilledFields ?? {});
  const [countryAmbiguous, setCountryAmbiguous] = useState(false);

  const commitHost = (): void => {
    if (!hostInput.trim()) return;
    setForm((prev) => addHostGallery(prev, hostInput));
    setHostInput('');
  };

  const cancelHost = (): void => {
    hostCancelledRef.current = true;
    setHostInput('');
  };

  useCancelOnBlurCall(hostInputRef, cancelHost);

  const markManual = (field: EventAutofillField): void => {
    manualFieldsRef.current = { ...manualFieldsRef.current, [field]: true };
  };

  const clearAutofilled = (field: EventAutofillField): void => {
    setAutofilledFields((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const setCountryAutofilled = (autofilled: boolean): void => {
    setAutofilledFields((prev) => {
      if (Boolean(prev.country) === autofilled) return prev;
      const next = { ...prev };
      if (autofilled) next.country = true;
      else delete next.country;
      return next;
    });
  };

  useEffect(() => {
    if (branch !== 'event') return;
    if (typeof window === 'undefined' || typeof window.teka?.listEvents !== 'function') {
      return;
    }
    let cancelled = false;
    void window.teka
      .listEvents()
      .then((events) => {
        if (!cancelled && Array.isArray(events)) {
          setArchiveEvents(events);
        }
      })
      .catch(() => {});
    if (typeof window.teka?.getArchiveFieldSuggestions === 'function') {
      void window.teka
        .getArchiveFieldSuggestions()
        .then((suggestions) => {
          if (!cancelled && suggestions) {
            setArchiveSuggestions(suggestions);
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [branch]);

  useEffect(() => {
    if (branch !== 'event') return;
    const initialCity = form.city.trim();
    if (!initialCity || form.country.trim() || countryDirtyRef.current) return;
    if (typeof window === 'undefined' || typeof window.teka?.deriveCountryForCity !== 'function') {
      return;
    }
    const seq = ++cityLookupSeqRef.current;
    void window.teka.deriveCountryForCity(initialCity).then((derived) => {
      if (cityLookupSeqRef.current !== seq || countryDirtyRef.current) return;
      setForm((prev) => applyDerivedCountry(prev, initialCity, derived.countryName));
      setCountryAutofilled(Boolean(derived.countryName));
      setCountryAmbiguous(derived.ambiguous && !derived.countryName);
    });
    // Run once on mount to backfill Country if defaults/context provided City without Country.
  }, []);

  const handleCityChange = async (rawCity: string): Promise<void> => {
    const seq = ++cityLookupSeqRef.current;
    markManual('city');
    clearAutofilled('city');
    setForm((prev) => editCity(prev, rawCity));
    setCountryAmbiguous(false);
    const trimmed = rawCity.trim();
    if (!trimmed) {
      if (!countryDirtyRef.current) {
        setCountryAutofilled(false);
      }
      return;
    }
    if (countryDirtyRef.current) return;
    if (typeof window === 'undefined' || typeof window.teka?.deriveCountryForCity !== 'function') {
      return;
    }
    const derived = await window.teka.deriveCountryForCity(trimmed);
    if (cityLookupSeqRef.current !== seq || countryDirtyRef.current) return;
    setForm((prev) => applyDerivedCountry(prev, trimmed, derived.countryName));
    setCountryAutofilled(Boolean(derived.countryName));
    setCountryAmbiguous(derived.ambiguous && !derived.countryName);
  };

  const handleCitySuggestionSelect = async (item: CitySuggestion): Promise<void> => {
    const seq = ++cityLookupSeqRef.current;
    markManual('city');
    clearAutofilled('city');
    setForm((prev) => applyCitySuggestion(prev, item.city, item.countryName || null));
    if (countryDirtyRef.current) return;
    if (item.countryName) {
      setCountryAutofilled(true);
      setCountryAmbiguous(false);
      return;
    }
    if (typeof window === 'undefined' || typeof window.teka?.deriveCountryForCity !== 'function') {
      return;
    }
    const derived = await window.teka.deriveCountryForCity(item.city);
    if (cityLookupSeqRef.current !== seq || countryDirtyRef.current) return;
    setForm((prev) => applyDerivedCountry(prev, item.city, derived.countryName));
    setCountryAutofilled(Boolean(derived.countryName));
    setCountryAmbiguous(derived.ambiguous && !derived.countryName);
  };

  const eventOptions = useMemo<ComboboxOption[]>(
    () =>
      matchEventCandidates(form.eventName, archiveEvents, 8).map((ev) => ({
        key: ev.eventId,
        value: ev.title,
        label: ev.title,
        detail: formatEventCandidateDetail(ev),
        payload: ev,
      })),
    [form.eventName, archiveEvents],
  );

  const curatorOptions = useMemo<ComboboxOption[]>(
    () =>
      deduplicateMultiValues([
        ...(archiveSuggestions.curators ?? []),
        ...(archiveSuggestions.people ?? []),
        ...CURATOR_SEEDS,
      ]).map((v) => ({ key: `curator-${v}`, value: v, label: v })),
    [archiveSuggestions.curators, archiveSuggestions.people],
  );

  const textAuthorOptions = useMemo<ComboboxOption[]>(
    () =>
      deduplicateMultiValues([
        ...(archiveSuggestions.people ?? []),
        ...(archiveSuggestions.curators ?? []),
        ...PERSON_SEEDS,
      ]).map((v) => ({ key: `text-by-${v}`, value: v, label: v })),
    [archiveSuggestions.people, archiveSuggestions.curators],
  );

  const loadPeopleFieldOptions = async (
    field: 'curator' | 'person',
    query: string,
    fallback: readonly ComboboxOption[],
  ): Promise<ComboboxOption[]> => {
    const merged: ComboboxOption[] = [];
    const seen = new Set<string>();
    const push = (opt: ComboboxOption) => {
      const key = normalizeTitleQuery(opt.value);
      if (!key || seen.has(key)) return;
      seen.add(key);
      merged.push(opt);
    };

    if (typeof window !== 'undefined' && typeof window.teka?.suggestField === 'function') {
      try {
        const hits = await window.teka.suggestField(field, query, 12);
        for (const h of hits ?? []) {
          push({
            key: `${h.source}-${h.value}`,
            value: h.value,
            label: h.label ?? h.value,
            badge:
              h.source === 'session'
                ? 'Recent'
                : h.source === 'vault' || h.source === 'archive'
                  ? 'Vault'
                  : undefined,
          });
        }
      } catch {
        // Fall back to local options
      }
    }

    const qNorm = normalizeTitleQuery(query);
    for (const opt of fallback) {
      if (qNorm && !normalizeTitleQuery(opt.label ?? opt.value).includes(qNorm)) continue;
      push(opt);
    }
    return merged.slice(0, 12);
  };

  const loadPhotographerOptions = async (query: string): Promise<ComboboxOption[]> => {
    const pool: string[] = [
      ...(archiveSuggestions.photographers ?? []),
      ...(archiveSuggestions.people ?? []),
    ];
    if (typeof window !== 'undefined' && typeof window.teka?.searchPeople === 'function') {
      try {
        const hits = await window.teka.searchPeople(query, 12);
        if (Array.isArray(hits)) pool.push(...hits);
      } catch {
        // Fall back to local pool
      }
    }
    return matchPeopleByRegex(query, pool, 12).map((name) => ({
      key: `photographer-${name}`,
      value: name,
      label: name,
    }));
  };

  const handleEventNameEdit = (val: string): void => {
    setForm((prev) => editEventName(prev, val));
    if (selectedEventId !== null) {
      setSelectedEventId(null);
      setAutofilledFields({});
    } else {
      clearAutofilled('eventName');
    }
  };

  const handleEventSelect = (event: EventSummary): void => {
    cityLookupSeqRef.current += 1;
    const result = applyEventSelection({
      draft: form,
      event,
      manualFields: manualFieldsRef.current,
      autofilledFields,
      eventFilledFields: eventFilledFieldsRef.current,
    });
    if (result.autofilledFields.country) {
      countryDirtyRef.current = false;
    }
    eventFilledFieldsRef.current = { ...result.autofilledFields };
    setSelectedEventId(event.eventId);
    setCountryAmbiguous(false);
    setForm(result.draft);
    // A date the event filled in replaces unfinished text in that field.
    if (result.draft.openingDate !== form.openingDate) setInvalidOpeningDate('');
    if (result.draft.closingDate !== form.closingDate) setInvalidClosingDate('');
    setAutofilledFields(result.autofilledFields);
  };

  const derivedCredit = useMemo(
    () =>
      resolveCredit({
        template: defaults.creditTemplate || DEFAULT_CREDIT_TEMPLATE,
        artistName: resolveCreditArtistName({
          artistName: defaults.artistName,
          displayName: defaults.displayName,
        }),
        photographer: form.photographer,
        venue: form.venue,
        year: deriveYear(form.openingDate),
      }),
    [defaults, form.photographer, form.venue, form.openingDate],
  );
  const creditValue = creditTouched ? form.credit : derivedCredit;
  const year = deriveYear(form.openingDate);

  // An empty field is the untitled/not-yet-typed case; only a typed name is validated. The Next gate
  // already refuses empty names, so the notice never fires on a pristine form.
  const studioValidation: TitleValidation = studioName.trim()
    ? validateTitleInput(studioName)
    : { ok: true };
  const eventValidation: TitleValidation = form.eventName.trim()
    ? validateTitleInput(form.eventName)
    : { ok: true };
  const studioValidationMessage =
    !studioValidation.ok && studioValidation.reason
      ? TITLE_VALIDATION_MESSAGES[studioValidation.reason]
      : null;
  const eventValidationMessage =
    !eventValidation.ok && eventValidation.reason
      ? TITLE_VALIDATION_MESSAGES[eventValidation.reason]
      : null;

  const keepDraft = (): void =>
    onDraft?.({
      studioName,
      form,
      creditTouched,
      hostInput,
      countryDirty: countryDirtyRef.current,
      selectedEventId,
      autofilledFields,
      manualFields: manualFieldsRef.current,
      eventFilledFields: eventFilledFieldsRef.current,
      invalidOpeningDate,
      invalidClosingDate,
    });

  const backButton = onBack ? (
    <button
      type="button"
      data-testid="import-back"
      disabled={busy}
      onClick={() => {
        keepDraft();
        onBack();
      }}
      className="h-9 px-4 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
      style={{ color: 'var(--text-secondary)' }}
    >
      Back
    </button>
  ) : null;

  const submit = (): void => {
    // A date the field could not read is still on screen with its message; going on would drop it.
    if (formRef.current?.querySelector('[aria-invalid="true"]')) return;
    if (branch === 'studio') {
      if (!studioValidation.ok || !canAdvanceStudio(studioName)) return;
      keepDraft();
      onNext({ context: studioContext(defaults), studioName: studioName.trim() });
      return;
    }
    if (!eventValidation.ok || !canAdvanceEvent(form)) return;
    keepDraft();
    onNext({
      context: {
        captureType: 'exhibition',
        photographer: form.photographer.trim(),
        eventName: form.eventName.trim(),
        credit: creditValue.trim(),
        year,
        venue: form.venue.trim(),
        city: form.city.trim(),
        country: form.country.trim(),
        curator: personNames(form.curator),
        ...(form.exhibitionTextAuthor.length > 0
          ? { exhibitionTextAuthor: form.exhibitionTextAuthor }
          : {}),
        untitledWord: defaults.untitledWord || 'untitled',
        withArtists: [],
        eventKind: form.kind,
        openingDate: form.openingDate,
        ...(form.closingDate ? { closingDate: form.closingDate } : {}),
        hostGalleries: form.hostGalleries,
        artistName: defaults.artistName,
        defaultMedium: defaults.defaultMedium,
        defaultCopyright: defaults.defaultCopyright,
      },
      studioName: '',
    });
  };

  if (branch === 'studio') {
    return (
      <div className="flex flex-col gap-5 max-w-xl">
        <div>
          <div
            className="text-[10px] uppercase tracking-[0.08em]"
            style={{ color: 'var(--text-muted)' }}
          >
            Studio capture
          </div>
          <h3 className="font-editorial text-[22px] font-normal m-0 mt-1">Name the import</h3>
        </div>

        <label className="flex flex-col gap-1.5 text-[11px]">
          <FieldLabel label="Import name" required />
          <input
            data-testid="import-studio-name"
            value={studioName}
            onChange={(event) => setStudioName(event.target.value)}
            className={inputClass}
          />
          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
            You can rename artworks later; this name only labels the import.
          </span>
          {studioValidationMessage && (
            <span
              data-testid="title-validation-notice"
              role="alert"
              className="text-[10px]"
              style={{ color: 'var(--alert-error)' }}
            >
              {studioValidationMessage}
            </span>
          )}
        </label>

        {error && (
          <div
            className="text-[12px]"
            style={{
              color: 'var(--alert-error)',
            }}
          >
            {error}
          </div>
        )}

        <div className={`flex ${backButton ? 'justify-between' : 'justify-end'}`}>
          {backButton}
          <button
            type="button"
            data-testid="import-next"
            disabled={busy || !canAdvanceStudio(studioName) || !studioValidation.ok}
            onClick={submit}
            className="h-9 px-5 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default"
            style={{
              backgroundColor: 'var(--accent-bg)',
              color: 'var(--accent-fg)',
            }}
          >
            Next
          </button>
        </div>
      </div>
    );
  }

  const required = new Set(normalizeRequiredFields(requiredFields));
  const titleEmpty =form.kind !== 'fair' && form.eventName.trim().length === 0;
  const venueEmpty = form.kind === 'fair' && form.venue.trim().length === 0;

  return (
    <div ref={formRef} className="flex flex-col gap-5 max-w-3xl">
      <div>
        <div
          className="text-[10px] uppercase tracking-[0.08em]"
          style={{ color: 'var(--text-muted)' }}
        >
          Event
        </div>
        <h3 className="font-editorial text-[22px] font-normal m-0 mt-1">Name and details</h3>
      </div>

      <section className="flex flex-col gap-3">
        <div
          className="text-[10px] uppercase tracking-[0.08em]"
          style={{ color: 'var(--text-muted)' }}
        >
          The event
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-[11px]">
            <FieldLabel label="Kind" required />
            <select
              data-testid="import-kind-select"
              data-autofilled={autofilledFields.kind ? 'true' : undefined}
              value={form.kind}
              onChange={(event) => {
                markManual('kind');
                clearAutofilled('kind');
                setForm((prev) => setEventKind(prev, event.target.value as EventKind));
              }}
              className={inputClass}
              style={autofilledFields.kind ? { color: 'var(--text-autofill)' } : undefined}
            >
              {EVENT_KIND_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-col gap-1 text-[11px]">
            <FieldLabel label="Event name" required={form.kind !== 'fair' || required.has('title')} />
            <SmartCombobox
              mode="single"
              inputTestId="import-title-input"
              dataPrestageField="eventName"
              listTestId="event-suggestions-list"
              itemTestId="event-suggestion-item"
              value={form.eventName}
              options={eventOptions}
              skipLocalFilter
              limit={8}
              autofilled={Boolean(autofilledFields.eventName && form.eventName)}
              requiredEmpty={titleEmpty}
              className={inputClass}
              onChange={(val, meta) => {
                if (meta?.fromSuggestion) return;
                handleEventNameEdit(val);
              }}
              onSelectOption={(opt) => {
                if (opt.payload) {
                  handleEventSelect(opt.payload as EventSummary);
                }
              }}
            />
            {form.kind === 'fair' && venueEmpty && (
              <span className="text-[10px]" style={{ color: 'var(--alert-error)' }}>
                A fair has no title of its own; the venue name is used.
              </span>
            )}
            {eventValidationMessage && (
              <span
                data-testid="title-validation-notice"
                role="alert"
                className="text-[10px]"
                style={{ color: 'var(--alert-error)' }}
              >
                {eventValidationMessage}
              </span>
            )}
          </div>

          <label className="flex flex-col gap-1 text-[11px]">
            <FieldLabel label="Opening date" />
            <div className="flex items-center gap-2">
              <DateField
                data-testid="import-opening-date"
                dateFormat={dateFormat}
                value={form.openingDate}
                invalidText={invalidOpeningDate}
                onInvalidTextChange={setInvalidOpeningDate}
                autofilled={Boolean(autofilledFields.openingDate && form.openingDate)}
                onChange={(iso) => {
                  markManual('openingDate');
                  clearAutofilled('openingDate');
                  setForm((prev) => setOpeningDate(prev, iso));
                }}
                className={`${inputClass} tabular-nums`}
              />
              <span
                data-testid="import-year-chip"
                data-readonly="true"
                className="text-[12px] tabular-nums shrink-0"
                style={{
                  color: 'var(--text-secondary)',
                }}
                title="Derived from the opening date; change the date to change the year"
              >
                {year || '—'}
              </span>
            </div>
            {!form.openingDate && (
              <span
                data-testid="import-opening-date-hint"
                className="text-[10px]"
                style={{ color: 'var(--text-muted)' }}
              >
                Leave empty if unknown.
              </span>
            )}
          </label>

          <label className="flex flex-col gap-1 text-[11px]">
            <FieldLabel label="End date" />
            <DateField
              data-testid="import-closing-date"
              dateFormat={dateFormat}
              value={form.closingDate}
              invalidText={invalidClosingDate}
              onInvalidTextChange={setInvalidClosingDate}
              autofilled={Boolean(autofilledFields.closingDate && form.closingDate)}
              onChange={(iso) => {
                markManual('closingDate');
                clearAutofilled('closingDate');
                setForm((prev) => ({ ...prev, closingDate: iso }));
              }}
              className={`${inputClass} tabular-nums`}
            />
          </label>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <div
          className="text-[10px] uppercase tracking-[0.08em]"
          style={{ color: 'var(--text-muted)' }}
        >
          Who and where
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-[11px]">
            <FieldLabel label="Venue" required={form.kind === 'fair' || required.has('venue')} />
            <input
              data-testid="import-venue-input"
              data-prestage-field="venue"
              data-autofilled={autofilledFields.venue && form.venue ? 'true' : undefined}
              data-required-empty={venueEmpty ? 'true' : undefined}
              value={form.venue}
              onChange={(event) => {
                markManual('venue');
                clearAutofilled('venue');
                setForm((prev) => setVenue(prev, event.target.value));
              }}
              className={inputClass}
              style={
                (autofilledFields.venue && form.venue) || venueEmpty
                  ? {
                      ...(autofilledFields.venue && form.venue
                        ? { color: 'var(--text-autofill)' }
                        : {}),
                      ...(venueEmpty ? { borderColor: 'var(--alert-error)' } : {}),
                    }
                  : undefined
              }
            />
          </label>

          {hostGalleriesVisible(form.kind) && (
            <div className="flex flex-col gap-1 text-[11px]" data-testid="import-host-galleries">
              <FieldLabel label="Host galleries" />
              <div className="flex gap-2">
                <input
                  ref={hostInputRef}
                  data-testid="import-host-input"
                  value={hostInput}
                  onChange={(event) => {
                    hostCancelledRef.current = false;
                    setHostInput(event.target.value);
                  }}
                  onBlur={() => {
                    if (!hostCancelledRef.current) commitHost();
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      cancelHost();
                      return;
                    }
                    if (event.key !== 'Enter' || event.ctrlKey || event.metaKey) return;
                    event.preventDefault();
                    commitHost();
                  }}
                  placeholder="Add a gallery…"
                  className={inputClass}
                />
                <button
                  type="button"
                  onClick={commitHost}
                  className="h-8 px-3 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                  style={{
                    color: 'var(--text-secondary)',
                  }}
                >
                  Add
                </button>
              </div>
              {form.hostGalleries.length > 0 && (
                <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1">
                  {form.hostGalleries.map((host, index) => (
                    <span
                      key={`${host}-${index}`}
                      data-testid="import-host-chip"
                      className="inline-flex items-center gap-1 text-[11px]"
                      style={{
                        color: 'var(--text-primary)',
                      }}
                    >
                      {host}
                      <button
                        type="button"
                        onClick={() => setForm((prev) => removeHostGallery(prev, index))}
                        className="bg-transparent border-0 px-0.5 leading-none cursor-pointer text-[11px] opacity-70 hover:opacity-100"
                        style={{ color: 'var(--text-muted)' }}
                        aria-label={`Remove ${host}`}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-col gap-1 text-[11px]">
            <FieldLabel label="City" />
            <SmartCombobox
              mode="single"
              inputTestId="import-city-input"
              dataPrestageField="city"
              listTestId="city-suggestions-list"
              itemTestId="city-suggestion-item"
              value={form.city}
              autofilled={Boolean(autofilledFields.city && form.city)}
              showOnEmptyQuery
              emptyMessage="No matching city — press Enter to keep"
              className={inputClass}
              loadOptions={async (query): Promise<ComboboxOption[]> => {
                if (
                  typeof window === 'undefined' ||
                  typeof window.teka?.searchCities !== 'function'
                ) {
                  return [];
                }
                const hits = await window.teka.searchCities(query, 8);
                return hits.map((h) => ({
                  key: `${h.city}-${h.countryCode}-${h.source}`,
                  value: h.city,
                  label: h.city,
                  detail: h.countryName || h.countryCode || undefined,
                  badge: h.source === 'archive' ? 'Vault' : undefined,
                  payload: h,
                }));
              }}
              onChange={(val, meta) => {
                if (meta?.fromSuggestion) return;
                void handleCityChange(val);
              }}
              onSelectOption={(opt) => {
                if (opt.payload) {
                  void handleCitySuggestionSelect(opt.payload as CitySuggestion);
                }
              }}
            />
          </div>

          <label className="flex flex-col gap-1 text-[11px]">
            <FieldLabel label="Country" />
            <input
              data-testid="import-country-input"
              data-prestage-field="country"
              data-autofilled={autofilledFields.country && form.country ? 'true' : undefined}
              value={form.country}
              onChange={(event) => {
                const next = event.target.value;
                markManual('country');
                countryDirtyRef.current = next.trim().length > 0;
                clearAutofilled('country');
                setCountryAmbiguous(false);
                setForm((prev) => editCountry(prev, next));
              }}
              className={inputClass}
              style={
                autofilledFields.country && form.country
                  ? { color: 'var(--text-autofill)' }
                  : undefined
              }
            />
            {countryAmbiguous && !form.country.trim() && form.city.trim() && (
              <span
                data-testid="import-country-ambiguous"
                className="text-[10px]"
                style={{ color: 'var(--text-muted)' }}
              >
                Multiple countries match — enter Country
              </span>
            )}
          </label>

          <div className="flex flex-col gap-1 text-[11px]">
            <FieldLabel label="Curator" />
            <SmartCombobox
              mode="chips"
              chipCommitPolicy="exact-only"
              wrapperTestId="import-curator-chips"
              inputTestId="import-curator-input"
              chipTestId="import-curator-chip"
              listTestId="curator-suggestions-list"
              itemTestId="curator-suggestion-item"
              dataPrestageField="curator"
              chips={form.curator.map((name) => ({
                key: name,
                label: name,
                value: name,
                autofilled: Boolean(autofilledFields.curator),
              }))}
              options={curatorOptions}
              loadOptions={(q) => loadPeopleFieldOptions('curator', q, curatorOptions)}
              showOnEmptyQuery
              limit={12}
              placeholder="Add curator…"
              onAddChip={(val) => {
                markManual('curator');
                clearAutofilled('curator');
                setForm((prev) => ({
                  ...prev,
                  curator: personNames([...prev.curator, val]),
                }));
              }}
              onRemoveChip={(idx) => {
                markManual('curator');
                clearAutofilled('curator');
                setForm((prev) => ({
                  ...prev,
                  curator: prev.curator.filter((_, i) => i !== idx),
                }));
              }}
            />
          </div>

          <div className="flex flex-col gap-1 text-[11px]">
            <FieldLabel label="Text by" />
            <SmartCombobox
              mode="chips"
              chipCommitPolicy="exact-only"
              wrapperTestId="import-text-by-chips"
              inputTestId="import-text-by-input"
              chipTestId="import-text-by-chip"
              listTestId="text-by-suggestions-list"
              itemTestId="text-by-suggestion-item"
              dataPrestageField="exhibitionTextAuthor"
              chips={form.exhibitionTextAuthor.map((name) => ({
                key: name,
                label: name,
                value: name,
              }))}
              options={textAuthorOptions}
              loadOptions={(q) => loadPeopleFieldOptions('person', q, textAuthorOptions)}
              showOnEmptyQuery
              limit={12}
              placeholder="Add author…"
              onAddChip={(val) => {
                setForm((prev) => ({
                  ...prev,
                  exhibitionTextAuthor: personNames([...prev.exhibitionTextAuthor, val]),
                }));
              }}
              onRemoveChip={(idx) => {
                setForm((prev) => ({
                  ...prev,
                  exhibitionTextAuthor: prev.exhibitionTextAuthor.filter((_, i) => i !== idx),
                }));
              }}
            />
          </div>

          <div className="flex flex-col gap-1 text-[11px]">
            <FieldLabel label="Photographer" required={required.has('photographer')} />
            <SmartCombobox
              mode="chips"
              chipCommitPolicy="free-unless-partial"
              wrapperTestId="import-photographer-chips"
              inputTestId="import-photographer-input"
              chipTestId="import-photographer-chip"
              listTestId="photographer-suggestions-list"
              itemTestId="photographer-suggestion-item"
              dataPrestageField="photographer"
              chips={
                form.photographer.trim()
                  ? [
                      {
                        key: form.photographer,
                        label: form.photographer,
                        value: form.photographer,
                      },
                    ]
                  : []
              }
              loadOptions={loadPhotographerOptions}
              showOnEmptyQuery
              limit={12}
              placeholder="Search or add photographer…"
              onAddChip={(val) => {
                const clean = val.normalize('NFC').replace(/\s+/g, ' ').trim();
                if (!clean) return;
                setForm((prev) => ({ ...prev, photographer: clean }));
              }}
              onRemoveChip={() => {
                setForm((prev) => ({ ...prev, photographer: '' }));
              }}
            />
          </div>

          <label className="flex flex-col gap-1 text-[11px] md:col-span-2">
            <FieldLabel label="Credit line" required={required.has('credit')} />
            <input
              data-testid="import-credit-input"
              data-prestage-field="credit"
              data-autofilled={!creditTouched && creditValue ? 'true' : undefined}
              value={creditValue}
              onChange={(event) => {
                setCreditTouched(true);
                setForm((prev) => ({ ...prev, credit: event.target.value }));
              }}
              className={inputClass}
              style={!creditTouched && creditValue ? { color: 'var(--text-autofill)' } : undefined}
            />
            <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
              The credit line to print when the photo is published.
            </span>
          </label>
        </div>
      </section>

      {form.kind === 'fair' && (
        <p className="m-0 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
          An opening date can be corrected later; the folder keeps its year.
        </p>
      )}

      {error && (
        <div
          className="text-[12px]"
          style={{
            color: 'var(--alert-error)',
          }}
        >
          {error}
        </div>
      )}

      <div className={`flex ${backButton ? 'justify-between' : 'justify-end'}`}>
        {backButton}
        <button
          type="button"
          data-testid="import-next"
          disabled={busy || !canAdvanceEvent(form) || !eventValidation.ok}
          onClick={submit}
          className="h-9 px-5 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default"
          style={{
            backgroundColor: 'var(--accent-bg)',
            color: 'var(--accent-fg)',
          }}
        >
          Next
        </button>
      </div>
    </div>
  );
}
