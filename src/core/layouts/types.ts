import type {
  Deck,
  DeckImage,
  DeckSlide,
  DeckText,
  DeckTheme,
  DeckWarning,
  LayoutId,
  LayoutManifest,
  LayoutRole,
  PageFormat,
  TextTier,
} from '../portfolio/types';
import type { RenderFont } from '../fonts/font-store';

export type {
  Deck,
  DeckImage,
  DeckSlide,
  DeckText,
  DeckTheme,
  DeckWarning,
  LayoutId,
  LayoutManifest,
  LayoutRole,
  PageFormat,
  TextTier,
};

export interface LayoutValidationIssue {
  area: 'manifest' | 'template' | 'style' | 'render' | 'files';
  message: string;
}

export interface LayoutValidationResult {
  valid: boolean;
  issues: LayoutValidationIssue[];
  summary: string;
}

export interface LoadedLayout {
  id: LayoutId;
  dirPath: string;
  builtIn: boolean;
  manifest: LayoutManifest;
  template: string;
  style: string;
  readme: string | null;
}

export interface LoadLayoutResult {
  layout: LoadedLayout | null;
  validation: LayoutValidationResult;
}

export interface CustomLayoutEntry {
  id: LayoutId;
  dirPath: string;
  layout: LoadedLayout | null;
  validation: LayoutValidationResult;
}

export type RenderMode = 'export' | 'sheet';
export type FontMode = 'inline' | 'none';

export interface RenderSlideOptions {
  builtInLayouts?: Readonly<Record<LayoutRole, LoadedLayout>>;
  customLayouts?: readonly LoadedLayout[];
  builtInDir?: string;
  /** This computer's added fonts, for decks that use one. */
  addedFonts?: readonly RenderFont[];
  /** Optional fit-check body font size drop step (each step lowers body text by 2px, min 12px). */
  fontSizeStep?: number;
  /** Force computed auto foreground colour even if `slide.theme.foreground` is supplied. */
  forceAutoForeground?: boolean;
}

export interface RenderedSlide {
  slideId: string;
  html: string;
  layoutId: LayoutId;
  role: LayoutRole;
  variant: string;
  tier: TextTier;
  background: string;
  foreground: string;
  bodySizePx: number;
  fallbackUsed: boolean;
  usedLayout: LoadedLayout;
  warnings: DeckWarning[];
}

export interface RenderDeckOptions extends RenderSlideOptions {
  mode?: RenderMode;
  fontMode?: FontMode;
  /** Which faces of each font to embed when `fontMode === 'inline'`. Defaults to `'used'`. */
  fontFaces?: 'used' | 'all';
  /** Optional per-slide fit-check font size steps keyed by `SlideId`. */
  fontSizeSteps?: Readonly<Record<string, number>>;
}

export interface RenderedDeck {
  html: string;
  slides: RenderedSlide[];
  warnings: DeckWarning[];
  format: PageFormat;
}

export class LayoutSecurityError extends Error {
  readonly issues: LayoutValidationIssue[];

  constructor(message: string, issues: LayoutValidationIssue[] = []) {
    super(message);
    this.name = 'LayoutSecurityError';
    this.issues = issues;
  }
}
