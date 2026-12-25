/**
 * D-143 — standard BCP-47 language codes for the two-title model.
 *
 * `mainLanguage` drives the work's titles and its folder/file names. `secondLanguage` is display
 * only: the second title is written as its own XMP `dc:Title-<language>` member and never reaches a
 * filename. Validation is `Intl.getCanonicalLocales()`: an invalid code is refused at the profile
 * boundary, never stored and never silently normalised to a default.
 */

export const DEFAULT_MAIN_LANGUAGE = 'en';

export interface LanguageOption {
  /** Canonical BCP-47 tag, e.g. `en`, `pl`, `en-GB`, `zh-Hant`. */
  readonly code: string;
  readonly label: string;
}

/** The two language facts a vault profile carries (D-143). */
export interface VaultLanguages {
  readonly mainLanguage: string;
  readonly secondLanguage: string | null;
}

/** Curated art-world list for the Settings/Import dropdown (D-143: never free text). */
export const LANGUAGE_OPTIONS: readonly LanguageOption[] = Object.freeze([
  { code: 'en', label: 'English' },
  { code: 'pl', label: 'Polski' },
  { code: 'de', label: 'Deutsch' },
  { code: 'fr', label: 'Français' },
  { code: 'es', label: 'Español' },
  { code: 'it', label: 'Italiano' },
  { code: 'pt', label: 'Português' },
  { code: 'nl', label: 'Nederlands' },
  { code: 'sv', label: 'Svenska' },
  { code: 'no', label: 'Norsk' },
  { code: 'da', label: 'Dansk' },
  { code: 'fi', label: 'Suomi' },
  { code: 'cs', label: 'Čeština' },
  { code: 'sk', label: 'Slovenčina' },
  { code: 'hu', label: 'Magyar' },
  { code: 'ro', label: 'Română' },
  { code: 'uk', label: 'Українська' },
  { code: 'ru', label: 'Русский' },
  { code: 'tr', label: 'Türkçe' },
  { code: 'ar', label: 'العربية' },
  { code: 'he', label: 'עברית' },
  { code: 'ja', label: '日本語' },
  { code: 'ko', label: '한국어' },
  { code: 'zh-Hans', label: '中文（简体）' },
  { code: 'zh-Hant', label: '中文（繁體）' },
]);

/** The dropdown label for a language code, falling back to the code itself. */
export function languageOptionLabel(code: string): string {
  return LANGUAGE_OPTIONS.find((option) => option.code === code)?.label ?? code;
}

/**
 * The English name of a language (`pl` → `Polish`), used in field labels such as
 * "Title in Polish" where the native name would read like a second value.
 */
export function languageEnglishName(code: string): string {
  const canonical = canonicalLanguageTag(code);
  if (canonical === null) return code;
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(canonical);
    if (name && name !== canonical) return name;
  } catch {
    // Older runtimes without Intl.DisplayNames fall through to the curated label.
  }
  return languageOptionLabel(canonical);
}

/** The canonical form of a language tag, or `null` when `Intl` refuses it. */
export function canonicalLanguageTag(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  try {
    const canonical = Intl.getCanonicalLocales(trimmed);
    return canonical.length === 1 ? canonical[0] : null;
  } catch {
    return null;
  }
}

/**
 * The exact tag used for the XMP member (`dc:Title-<tag>`). `Intl` canonical casing is what
 * ExifTool accepts (`pl`, `en-GB`); a single-subtag code is already lower-case.
 */
export function normalizeLanguageTagForXmp(value: unknown): string | null {
  return canonicalLanguageTag(value);
}

/** Profile validation: refuse an invalid code instead of storing it. */
export function requireLanguageTag(value: unknown, field: string): string {
  const canonical = canonicalLanguageTag(value);
  if (canonical === null) {
    throw new RangeError(
      `${field} must be a valid BCP-47 language code (for example "en", "pl" or "en-GB").`,
    );
  }
  return canonical;
}

/** `mainLanguage` defaults to English; a missing/invalid stored value falls back to the default. */
export function normalizeMainLanguage(value: unknown): string {
  return canonicalLanguageTag(value) ?? DEFAULT_MAIN_LANGUAGE;
}

/** `secondLanguage` is optional; anything absent or invalid reads back as `null`. */
export function normalizeSecondLanguage(value: unknown): string | null {
  return canonicalLanguageTag(value);
}

export interface TitleEntry {
  /** `x-default` for the primary title, otherwise the canonical BCP-47 tag. */
  readonly language: string;
  readonly text: string;
  /** True only for the entry that drives the work (its primary title). */
  readonly isDefault: boolean;
}

export interface TitleEntryInput {
  /** The primary title; empty/absent means untitled. */
  readonly title?: string | null;
  /** The display-only second title; ignored when the work is untitled. */
  readonly secondaryTitle?: string | null;
  /** The vault's second language; no entry is produced when absent. */
  readonly secondLanguage?: string | null;
}

/**
 * The title language entries one work owns. The primary title is always `x-default`; the second
 * title is added only when both the text and a valid `secondLanguage` exist. An untitled work
 * produces no entries at all (P-6 / R-14 — no empty language member either).
 */
export function titleEntriesFor(input: TitleEntryInput): TitleEntry[] {
  const primary = input.title?.trim() ?? '';
  if (primary.length === 0) return [];

  const entries: TitleEntry[] = [{ language: 'x-default', text: primary, isDefault: true }];
  const secondary = input.secondaryTitle?.trim() ?? '';
  const secondLanguage = normalizeLanguageTagForXmp(input.secondLanguage);
  if (secondary.length > 0 && secondLanguage !== null) {
    entries.push({ language: secondLanguage, text: secondary, isDefault: false });
  }
  return entries;
}

/**
 * ExifTool's JSON import treats a bare lang-alt family key (`XMP-dc:Title`) as the whole family:
 * writing it deletes every other language member. The alias (`XMP-dc:Title-x-default`) writes only
 * the default item, leaving foreign languages untouched. Plans keep the bare key for their readers;
 * this is the narrow translation applied at the actual import boundary.
 */
export function canonicalizeTitleImportPayload(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (!Object.prototype.hasOwnProperty.call(payload, 'XMP-dc:Title')) return payload;
  const out = { ...payload };
  const primary = out['XMP-dc:Title'];
  delete out['XMP-dc:Title'];
  if (!Object.prototype.hasOwnProperty.call(out, 'XMP-dc:Title-x-default')) {
    out['XMP-dc:Title-x-default'] = primary;
  }
  return out;
}
