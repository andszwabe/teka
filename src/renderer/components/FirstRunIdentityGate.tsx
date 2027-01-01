import React, { useCallback, useRef, useState } from 'react';
import { AccentPicker } from './AccentPicker';
import { DEFAULT_CREDIT_TEMPLATE } from '../../shared/credit';
import {
  isKnownMediumPart,
  mediumPartLabel,
  mediumPartSuggestionValues,
  mergeMediumParts,
  parseMediumInput,
  parseMediumParts,
  renderMediumParts,
  type MediumPart,
} from '../../shared/medium-parts';
import {
  ALLOWED_PROFILE_ROLES,
  DEFAULT_USER_DISPLAY_NAME,
  PROFILE_ROLE_LABELS,
  isDefaultUserDisplayName,
  normalizeProfileRole,
  normalizeRepresentedGalleries,
  validateFirstRunIdentity,
} from '../../shared/profile';
import {
  DEFAULT_MAIN_LANGUAGE,
  LANGUAGE_OPTIONS,
  normalizeMainLanguage,
  normalizeSecondLanguage,
} from '../../shared/title-languages';
import {
  ARTWORK_TYPE_SEEDS,
  formatArtworkTypeLabel,
  normalizeArtworkTypeValue,
  parseMultiValueString,
} from '../../shared/vocabularies';
import type { CompleteFirstRunIdentityInput } from '../../shared/ipc';
import type { ArtistProfile, CitySuggestion, UserProfile, UserRole } from '../../shared/types';
import { SmartCombobox, type ComboboxOption } from './SmartCombobox';

export interface FirstRunFormValues {
  role: UserRole;
  mainLanguage: string;
  secondLanguage: string;
  artistName: string;
  defaultTypeText: string;
  mediumParts: readonly MediumPart[];
  mediumDraft?: string;
  defaultCity: string;
  defaultCountry: string;
  defaultCopyright: string;
  defaultCreditLine: string;
  representedGalleries: readonly string[];
  galleryDraft?: string;
  /** Left out when the person did not touch the choice. */
  accent?: string | null;
}

export function buildFirstRunSubmitPayload(
  values: FirstRunFormValues,
): { ok: true; input: CompleteFirstRunIdentityInput } | { ok: false; error: string } {
  const res = validateFirstRunIdentity({ role: values.role });
  if (!res.ok) return res;

  const input: CompleteFirstRunIdentityInput = {
    ...res.profile,
    displayName: DEFAULT_USER_DISPLAY_NAME,
    mainLanguage: values.mainLanguage,
    secondLanguage: values.secondLanguage || null,
    ...(values.accent !== undefined ? { accent: values.accent } : {}),
  };

  const cleanArtist = values.artistName.normalize('NFC').trim();
  // An artist name is never optional (owner, session 6, note 6.1).
  if (values.role === 'artist' && (!cleanArtist || isDefaultUserDisplayName(cleanArtist))) {
    return { ok: false, error: 'Enter your artist name.' };
  }
  if (cleanArtist && !isDefaultUserDisplayName(cleanArtist)) {
    input.artistName = cleanArtist;
  }

  const firstType = parseMultiValueString(values.defaultTypeText)[0];
  const normType = firstType ? normalizeArtworkTypeValue(firstType) : '';
  if (normType) {
    input.defaultTypes = [normType];
  }

  const pendingMediumParts = values.mediumDraft?.trim()
    ? parseMediumInput(values.mediumDraft)
    : [];
  const mergedMediumParts = mergeMediumParts([...values.mediumParts, ...pendingMediumParts]);
  const renderedMedium = renderMediumParts(mergedMediumParts);
  if (renderedMedium) {
    input.defaultMedium = renderedMedium;
    input.defaultMedia = [renderedMedium];
  }

  const cleanCity = values.defaultCity.normalize('NFC').trim();
  if (cleanCity) {
    input.defaultCity = cleanCity;
  }

  const cleanCountry = values.defaultCountry.normalize('NFC').trim();
  if (cleanCountry) {
    input.defaultCountry = cleanCountry;
  }

  const cleanCopyright = values.defaultCopyright.normalize('NFC').trim();
  if (cleanCopyright) {
    input.defaultCopyright = cleanCopyright;
  }

  const cleanCreditLine = values.defaultCreditLine.normalize('NFC').trim();
  if (cleanCreditLine) {
    input.defaultCreditLine = cleanCreditLine;
  }

  const galleries = normalizeRepresentedGalleries([
    ...values.representedGalleries,
    ...(values.galleryDraft?.trim() ? [values.galleryDraft] : []),
  ]);
  if (galleries.length > 0) {
    input.representedGalleries = galleries;
  }

  return { ok: true, input };
}

interface FirstRunIdentityGateProps {
  vaultLabel: string;
  initialProfile?: UserProfile;
  initialArtistProfile?: Partial<ArtistProfile>;
  initialMainLanguage?: string;
  initialSecondLanguage?: string | null;
  onComplete: (input: CompleteFirstRunIdentityInput) => Promise<void> | void;
  /** The colour the vault already has. */
  initialAccent?: string | null;
  /** Shows a picked colour at once; it is saved with the rest of the form. */
  onAccentPreview?: (accent: string | null) => void;
}

export const FirstRunIdentityGate: React.FC<FirstRunIdentityGateProps> = ({
  vaultLabel,
  initialProfile,
  initialArtistProfile,
  initialMainLanguage,
  initialSecondLanguage,
  onComplete,
  initialAccent = null,
  onAccentPreview,
}) => {
  const [accent, setAccent] = useState<string | null | undefined>(undefined);
  const changeAccent = useCallback(
    (next: string | null) => {
      setAccent(next);
      onAccentPreview?.(next);
    },
    [onAccentPreview],
  );
  const [role, setRole] = useState<UserRole>(normalizeProfileRole(initialProfile?.role));
  const [mainLanguage, setMainLanguage] = useState<string>(
    normalizeMainLanguage(initialMainLanguage ?? DEFAULT_MAIN_LANGUAGE),
  );
  const [secondLanguage, setSecondLanguage] = useState<string>(
    normalizeSecondLanguage(initialSecondLanguage) ?? '',
  );
  const [artistName, setArtistName] = useState<string>(() => {
    const raw =
      typeof initialArtistProfile?.artistName === 'string'
        ? initialArtistProfile.artistName.trim()
        : '';
    return raw && !isDefaultUserDisplayName(raw) ? raw : '';
  });
  const [defaultTypeText, setDefaultTypeText] = useState<string>(() => {
    const first = initialArtistProfile?.defaultTypes?.[0];
    const norm = first ? normalizeArtworkTypeValue(first) : '';
    return norm ? formatArtworkTypeLabel(norm) : '';
  });
  const [mediumParts, setMediumParts] = useState<MediumPart[]>(() =>
    initialArtistProfile?.defaultMediumParts?.length
      ? [...initialArtistProfile.defaultMediumParts]
      : parseMediumParts(
          (initialArtistProfile?.defaultMedia?.length
            ? initialArtistProfile.defaultMedia
            : parseMultiValueString(initialArtistProfile?.defaultMedium)
          ).join('; '),
        ),
  );
  const [mediumDraft, setMediumDraft] = useState('');
  const [defaultCity, setDefaultCity] = useState<string>(initialArtistProfile?.defaultCity ?? '');
  const [defaultCountry, setDefaultCountry] = useState<string>(
    initialArtistProfile?.defaultCountry ?? '',
  );
  const [defaultCopyright, setDefaultCopyright] = useState<string>(
    initialArtistProfile?.defaultCopyright ?? '',
  );
  const [defaultCreditLine, setDefaultCreditLine] = useState<string>(
    initialArtistProfile?.defaultCreditLine ?? initialArtistProfile?.defaultCreditTemplate ?? '',
  );
  const [representedGalleries, setRepresentedGalleries] = useState<string[]>(() =>
    normalizeRepresentedGalleries(initialArtistProfile?.representedGalleries),
  );
  const [galleryDraft, setGalleryDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const cityLookupSeqRef = useRef(0);
  const countryDirtyRef = useRef(false);
  const [countryAutofilled, setCountryAutofilled] = useState(false);
  const [countryAmbiguous, setCountryAmbiguous] = useState(false);

  const loadCityOptions = async (query: string): Promise<ComboboxOption[]> => {
    if (typeof window === 'undefined' || typeof window.teka?.searchCities !== 'function') {
      return [];
    }
    const hits = await window.teka.searchCities(query, 8);
    return hits.map((hit) => ({
      key: `${hit.city}-${hit.countryCode}-${hit.source}`,
      value: hit.city,
      label: hit.city,
      detail: hit.countryName || hit.countryCode || undefined,
      badge: hit.source === 'archive' ? 'Vault' : undefined,
      payload: hit,
    }));
  };

  const applyCityCountry = async (city: string, seq: number): Promise<void> => {
    if (typeof window === 'undefined' || typeof window.teka?.deriveCountryForCity !== 'function') {
      setCountryAutofilled(false);
      return;
    }
    const derived = await window.teka.deriveCountryForCity(city);
    if (cityLookupSeqRef.current !== seq || countryDirtyRef.current) return;
    setDefaultCountry(derived.countryName ?? '');
    setCountryAutofilled(Boolean(derived.countryName));
    setCountryAmbiguous(Boolean(derived.ambiguous && !derived.countryName));
  };

  const handleCityInput = (next: string): void => {
    const seq = ++cityLookupSeqRef.current;
    setDefaultCity(next);
    setCountryAmbiguous(false);
    if (countryDirtyRef.current) return;
    const trimmed = next.trim();
    if (!trimmed) {
      if (countryAutofilled) {
        setDefaultCountry('');
        setCountryAutofilled(false);
      }
      return;
    }
    void applyCityCountry(trimmed, seq);
  };

  const handleCitySuggestion = (item: CitySuggestion): void => {
    const seq = ++cityLookupSeqRef.current;
    setDefaultCity(item.city);
    setCountryAmbiguous(false);
    if (countryDirtyRef.current) return;
    if (item.countryName) {
      setDefaultCountry(item.countryName);
      setCountryAutofilled(true);
      return;
    }
    void applyCityCountry(item.city, seq);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = buildFirstRunSubmitPayload({
      role,
      mainLanguage,
      secondLanguage,
      artistName,
      defaultTypeText,
      mediumParts,
      mediumDraft,
      defaultCity,
      defaultCountry,
      defaultCopyright,
      defaultCreditLine,
      representedGalleries,
      galleryDraft,
      accent,
    });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await onComplete(res.input);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save identity.');
    } finally {
      setSubmitting(false);
    }
  };

  const addGalleryDraft = () => {
    if (!galleryDraft.trim()) return;
    setRepresentedGalleries((prev) => normalizeRepresentedGalleries([...prev, galleryDraft]));
    setGalleryDraft('');
  };

  const copyrightExample = `© ${artistName.trim() || 'Anna Kowalska'}, ${new Date().getFullYear()}`;
  const inputClass =
    'w-full h-9 px-2.5 text-[12px] border outline-none bg-[var(--surface-app)] border-[var(--border-hairline)] text-[var(--text-primary)]';

  return (
    <main data-testid="first-run-identity-gate" className="flex-1 flex items-start justify-center p-8 overflow-y-auto">
      <form onSubmit={(e) => void handleSubmit(e)} className="my-auto max-w-xl w-full py-4 flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <h2 className="font-editorial text-[24px] font-normal m-0">Set Up Vault Identity</h2>
          <p className="text-[12px] m-0 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            Choose your role for <strong>{vaultLabel}</strong>. This profile is saved inside this vault and travels with it.
          </p>
        </div>
        <div className="flex flex-col gap-1.5 text-[11px]">
          <span style={{ color: 'var(--text-muted)' }}>Role</span>
          <div className="grid grid-cols-3 gap-1">
            {ALLOWED_PROFILE_ROLES.map((r) => {
              const active = role === r;
              return (
                <button
                  key={r}
                  type="button"
                  data-testid={`first-run-role-${r}`}
                  aria-pressed={active}
                  onClick={() => setRole(r)}
                  className={`h-9 text-[12px] border-0 rounded-[5px] cursor-pointer transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${
                    active ? 'font-medium' : 'bg-transparent hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]'
                  }`}
                  style={{
                    backgroundColor: active ? 'var(--state-selected)' : 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }}
                >
                  {PROFILE_ROLE_LABELS[r]}
                </button>
              );
            })}
          </div>
        </div>
        <label className="flex flex-col gap-1 text-[11px]">
          <span style={{ color: 'var(--text-muted)' }}>Language of titles</span>
          <select
            data-testid="first-run-main-language"
            value={mainLanguage}
            onChange={(e) => {
              const next = e.target.value;
              setMainLanguage(next);
              if (secondLanguage === next) setSecondLanguage('');
            }}
            className="w-full h-9 px-2.5 text-[12px] border outline-none bg-[var(--surface-app)] border-[var(--border-hairline)] text-[var(--text-primary)]"
          >
            {LANGUAGE_OPTIONS.map((option) => (
              <option key={option.code} value={option.code}>
                {option.label}
              </option>
            ))}
          </select>
          <span data-testid="first-run-language-note" style={{ color: 'var(--text-muted)' }}>
            This language decides titles and file names.
          </span>
        </label>
        <label className="flex flex-col gap-1 text-[11px]">
          <span style={{ color: 'var(--text-muted)' }}>Second language (optional)</span>
          <select
            data-testid="first-run-second-language"
            value={secondLanguage}
            onChange={(e) => setSecondLanguage(e.target.value)}
            className="w-full h-9 px-2.5 text-[12px] border outline-none bg-[var(--surface-app)] border-[var(--border-hairline)] text-[var(--text-primary)]"
          >
            <option value="">None</option>
            {LANGUAGE_OPTIONS.filter((option) => option.code !== mainLanguage).map((option) => (
              <option key={option.code} value={option.code}>
                {option.label}
              </option>
            ))}
          </select>
          <span style={{ color: 'var(--text-muted)' }}>
            A second title is stored with the work and never used in file names.
          </span>
        </label>
        <label className="flex flex-col gap-1 text-[11px]">
          <span style={{ color: 'var(--text-muted)' }}>Artist / Studio name (optional)</span>
          <input
            data-testid="first-run-artist-name"
            value={artistName}
            onChange={(e) => setArtistName(e.target.value)}
            placeholder="e.g. Marcel Broodthaers"
            className={inputClass}
          />
        </label>
        <section className="flex flex-col gap-3 pt-2">
          <div className="text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
            Filled in for you on new imports (optional)
          </div>
          <div className="flex flex-col gap-1 text-[11px]">
            <span style={{ color: 'var(--text-muted)' }}>Default Artwork Type</span>
            <SmartCombobox
              mode="single"
              inputTestId="first-run-default-type"
              value={defaultTypeText}
              options={ARTWORK_TYPE_SEEDS.map((d) => ({
                key: d.slug,
                value: d.label,
                label: d.label,
              }))}
              showOnEmptyQuery
              placeholder="e.g. Painting"
              onChange={(next) => setDefaultTypeText(next)}
              onSelectOption={(opt) => setDefaultTypeText(opt.label ?? opt.value)}
            />
          </div>
          <div className="flex flex-col gap-1 text-[11px]">
            <span style={{ color: 'var(--text-muted)' }}>Default Medium</span>
            <SmartCombobox
              mode="chips"
              wrapperTestId="first-run-default-media"
              inputTestId="first-run-default-media-input"
              chipTestId="first-run-default-media-chip"
              value={mediumDraft}
              onChange={(next) => setMediumDraft(next)}
              chips={mediumParts.map((part) => ({
                label: mediumPartLabel(part),
                value: mediumPartLabel(part),
                isExtension: !isKnownMediumPart(part.text),
              }))}
              options={mediumPartSuggestionValues().map((m) => ({ value: m }))}
              showOnEmptyQuery
              placeholder="oil, charcoal, on canvas…"
              onAddChip={(val) => {
                setMediumParts((prev) => mergeMediumParts([...prev, ...parseMediumInput(val)]));
                setMediumDraft('');
              }}
              onRemoveChip={(idx) =>
                setMediumParts((prev) => prev.filter((_, i) => i !== idx))
              }
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1 text-[11px]">
              <span style={{ color: 'var(--text-muted)' }}>Default City</span>
              <SmartCombobox
                mode="single"
                inputTestId="first-run-default-city"
                listTestId="first-run-city-suggestions-list"
                itemTestId="first-run-city-suggestion-item"
                value={defaultCity}
                showOnEmptyQuery
                emptyMessage="No matching city — press Enter to keep"
                placeholder="e.g. Warsaw"
                className={inputClass}
                loadOptions={loadCityOptions}
                onChange={(next, meta) => {
                  if (meta?.fromSuggestion) return;
                  handleCityInput(next);
                }}
                onSelectOption={(opt) => {
                  if (opt.payload) {
                    handleCitySuggestion(opt.payload as CitySuggestion);
                  }
                }}
              />
            </div>
            <label className="flex flex-col gap-1 text-[11px]">
              <span style={{ color: 'var(--text-muted)' }}>Default Country</span>
              <input
                data-testid="first-run-default-country"
                data-autofilled={countryAutofilled && defaultCountry ? 'true' : undefined}
                value={defaultCountry}
                onChange={(e) => {
                  countryDirtyRef.current = true;
                  setDefaultCountry(e.target.value);
                  setCountryAutofilled(false);
                  setCountryAmbiguous(false);
                }}
                placeholder="e.g. Poland"
                className={inputClass}
                style={
                  countryAutofilled && defaultCountry
                    ? { color: 'var(--text-autofill)' }
                    : undefined
                }
              />
              {countryAmbiguous && !defaultCountry.trim() && defaultCity.trim() && (
                <span
                  data-testid="first-run-country-ambiguous"
                  className="text-[10px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Multiple countries match — enter Country
                </span>
              )}
            </label>
          </div>
          <label className="flex flex-col gap-1 text-[11px]">
            <span style={{ color: 'var(--text-muted)' }}>Default Copyright</span>
            <input
              data-testid="first-run-default-copyright"
              value={defaultCopyright}
              onChange={(e) => setDefaultCopyright(e.target.value)}
              placeholder={copyrightExample}
              className={inputClass}
            />
            <span style={{ color: 'var(--text-muted)' }}>
              Leave blank to omit. Example: {copyrightExample}
            </span>
          </label>
          <label className="flex flex-col gap-1 text-[11px]">
            <span style={{ color: 'var(--text-muted)' }}>Credit line (as published)</span>
            <input
              data-testid="first-run-default-credit-line"
              value={defaultCreditLine}
              onChange={(e) => setDefaultCreditLine(e.target.value)}
              placeholder={DEFAULT_CREDIT_TEMPLATE}
              className={inputClass}
            />
            <span style={{ color: 'var(--text-muted)' }}>
              TEKA fills in {'{artist}, {photographer}, {venue}, {gallery} and {year}'} for you.
            </span>
          </label>
          <div data-testid="first-run-represented-galleries" className="flex flex-col gap-1.5 text-[11px]">
            <span style={{ color: 'var(--text-muted)' }}>Galleries that represent the artist (optional)</span>
            <div className="flex items-center gap-2">
              <input
                data-testid="first-run-represented-galleries-input"
                value={galleryDraft}
                onChange={(e) => setGalleryDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    addGalleryDraft();
                  }
                }}
                placeholder="e.g. Example Gallery"
                className={inputClass}
              />
              <button
                type="button"
                data-testid="first-run-add-gallery"
                disabled={!galleryDraft.trim()}
                onClick={addGalleryDraft}
                className="h-9 px-3 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
                style={{
                  color: 'var(--text-secondary)',
                }}
              >
                Add
              </button>
            </div>
            {representedGalleries.length > 0 && (
              <div
                data-testid="first-run-represented-galleries-list"
                className="flex flex-wrap gap-x-3 gap-y-1"
              >
                {representedGalleries.map((gallery, idx) => (
                  <span
                    key={gallery}
                    data-testid="first-run-represented-gallery-chip"
                    className="inline-flex items-center gap-1 text-[11px]"
                    style={{
                      color: 'var(--text-primary)',
                    }}
                  >
                    <span>{gallery}</span>
                    <button
                      type="button"
                      data-testid={`first-run-remove-gallery-${idx}`}
                      aria-label={`Remove ${gallery}`}
                      onClick={() =>
                        setRepresentedGalleries((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="cursor-pointer border-0 bg-transparent leading-none px-0.5 hover:opacity-100 opacity-70"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
            <span style={{ color: 'var(--text-muted)' }}>
              Kept with this vault only; never written into your images.
            </span>
          </div>
        </section>
        <AccentPicker value={accent === undefined ? initialAccent : accent} onChange={changeAccent} />
        {error && <p data-testid="first-run-error" className="text-[11px] m-0" style={{ color: 'var(--alert-error)' }}>{error}</p>}
        <button type="submit" disabled={submitting} data-testid="first-run-submit" className="h-9 px-4 text-[13px] font-medium border-0 rounded-[5px] cursor-pointer mt-1 transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default" style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-fg)' }}>
          Continue to Browse
        </button>
      </form>
    </main>
  );
};
