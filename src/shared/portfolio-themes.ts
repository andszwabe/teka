/**
 * Portfolio Themes and fonts. A Theme is the look of the whole portfolio (title font, body font,
 * page background); a Layout is the arrangement of one slide.
 *
 * Every font here is bundled and open licensed (SIL OFL 1.1) with Latin and Latin-Ext coverage.
 */

export type BundledFontId = 'inter' | 'newsreader' | 'source-serif-4' | 'work-sans';
export const ADDED_FONT_PREFIX = 'added-';
/** A font added on this computer. Portfolios store only this id, never the file. */
export type AddedFontId = `added-${string}`;
export type PortfolioFontId = BundledFontId | AddedFontId;
export type PortfolioThemeId = 'classic' | 'gallery' | 'catalogue' | 'studio';

export interface PortfolioFont {
  id: PortfolioFontId;
  /** Plain name shown to people; bundled fonts also use it as the CSS family. */
  name: string;
  /** CSS family when it differs from `name` (added fonts). */
  family?: string;
  generic: 'serif' | 'sans-serif';
  /** Without a real italic, titles are set upright rather than slanted by the computer. */
  italic: boolean;
}

export interface AddedFont extends PortfolioFont {
  id: AddedFontId;
  /** A file TEKA copied is no longer there. */
  missing: boolean;
}

export interface AddFontsResult {
  added: string[];
  already: string[];
  /** One plain sentence for each file that was not added. */
  problems: string[];
}

export interface PortfolioTheme {
  id: PortfolioThemeId;
  name: string;
  titleFont: BundledFontId;
  bodyFont: BundledFontId;
  /** Used only while no background colour has been chosen. */
  background: string;
}

export const PORTFOLIO_FONTS: readonly (PortfolioFont & { id: BundledFontId })[] = [
  { id: 'inter', name: 'Inter', generic: 'sans-serif', italic: true },
  { id: 'newsreader', name: 'Newsreader', generic: 'serif', italic: true },
  { id: 'source-serif-4', name: 'Source Serif 4', generic: 'serif', italic: false },
  { id: 'work-sans', name: 'Work Sans', generic: 'sans-serif', italic: false },
];

export const PORTFOLIO_THEMES: readonly PortfolioTheme[] = [
  { id: 'classic', name: 'Classic', titleFont: 'inter', bodyFont: 'inter', background: '#FFFFFF' },
  { id: 'gallery', name: 'Gallery', titleFont: 'newsreader', bodyFont: 'inter', background: '#FFFFFF' },
  { id: 'catalogue', name: 'Catalogue', titleFont: 'source-serif-4', bodyFont: 'source-serif-4', background: '#F7F6F3' },
  { id: 'studio', name: 'Studio', titleFont: 'work-sans', bodyFont: 'work-sans', background: '#FFFFFF' },
];

/** Portfolios saved before Themes existed have no choice stored and keep this look. */
export const FALLBACK_THEME_ID: PortfolioThemeId = 'classic';
/** What a new portfolio starts with. */
export const NEW_PORTFOLIO_THEME_ID: PortfolioThemeId = 'gallery';
export const FALLBACK_FONT_ID: BundledFontId = 'inter';

/** A bundled font, or one of the given added fonts whose files are in place. */
export function findPortfolioFont(
  id: string | undefined,
  added: readonly PortfolioFont[] = [],
): PortfolioFont | undefined {
  return (
    PORTFOLIO_FONTS.find((font) => font.id === id) ??
    added.find((font) => font.id === id && !(font as AddedFont).missing)
  );
}

export function findPortfolioTheme(id: string | undefined): PortfolioTheme | undefined {
  return PORTFOLIO_THEMES.find((theme) => theme.id === id);
}

export interface ThemeChoiceSettings {
  theme?: string;
  titleFont?: string;
  bodyFont?: string;
}

export interface ResolvedThemeChoice {
  theme: PortfolioTheme;
  titleFont: PortfolioFontId;
  bodyFont: PortfolioFontId;
  /** Plain sentences about choices TEKA could not honour. */
  problems: string[];
}

/**
 * The one place a portfolio's look is decided. A version's own Theme replaces Master's Theme and
 * Master's font choices; a version's own font replaces either. Unknown names fall back to the
 * Theme's font, and an unknown Theme to Classic. `added` holds this computer's added fonts.
 */
export function resolveThemeChoice(
  master: ThemeChoiceSettings = {},
  version: ThemeChoiceSettings = {},
  added: readonly PortfolioFont[] = [],
): ResolvedThemeChoice {
  const problems: string[] = [];
  const themeId = version.theme ?? master.theme ?? FALLBACK_THEME_ID;
  let theme = findPortfolioTheme(themeId);
  if (!theme) {
    theme = findPortfolioTheme(FALLBACK_THEME_ID)!;
    problems.push(`The chosen theme is not available, so TEKA used ${theme.name}. Pick a theme to change it.`);
  }

  const font = (key: 'titleFont' | 'bodyFont'): PortfolioFontId => {
    const chosen = version[key] ?? (version.theme === undefined ? master[key] : undefined);
    if (chosen === undefined) return theme[key];
    const found = findPortfolioFont(chosen, added);
    if (found) return found.id;
    const used = findPortfolioFont(theme[key])!;
    const role = key === 'titleFont' ? 'title' : 'body';
    if (chosen.startsWith(ADDED_FONT_PREFIX)) {
      const name =
        added.find((f) => f.id === chosen)?.name ??
        // Only the id travels with a portfolio, so the name is read back from it.
        chosen
          .slice(ADDED_FONT_PREFIX.length)
          .split('-')
          .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
          .join(' ');
      problems.push(
        `The ${role} font “${name}” is not on this computer, so TEKA used ${used.name}. Add the font again to use it.`,
      );
    } else {
      problems.push(`The chosen ${role} font is not available, so TEKA used ${used.name}.`);
    }
    return used.id;
  };

  return { theme, titleFont: font('titleFont'), bodyFont: font('bodyFont'), problems };
}
