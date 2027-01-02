/**
 * Draws a page's own lettering from the letter shapes held in the PDF, so a page whose text cannot be
 * used (a broken font map) can still be read from how it looks. Only lettering is drawn, as black
 * shapes in an SVG: no canvas, no window and no second PDF program. No Electron.
 */
import { multiply, type Matrix, type PageOperators } from '../../../shared/pdf-pictures';

/** Where PDF.js keeps the fonts and letter shapes it has loaded for a page. */
export interface FontStore {
  has(id: string): boolean;
  get(id: string): unknown;
}

interface Font {
  loadedName: string;
  fontMatrix?: number[];
  vertical?: boolean;
  isType3Font?: boolean;
}

interface Glyph {
  fontChar: string;
  width: number;
  isSpace?: boolean;
  /** False for a character the font holds no shape for, which draws as an empty box. */
  isInFont?: boolean;
}

/** PDF.js's numbers for the parts of a letter shape, with how many numbers follow each. */
const SEGMENTS = [
  ['M', 2],
  ['L', 2],
  ['C', 6],
  ['Q', 4],
  ['Z', 0],
] as const;

const MOST_LETTERS = 50_000;
/** Text that is there to be found, not seen. */
const UNSEEN = [3, 7];

function outline(data: ArrayLike<number>): string {
  let path = '';
  for (let i = 0; i < data.length; ) {
    const segment = SEGMENTS[data[i]];
    if (!segment) break;
    const [letter, count] = segment;
    i += 1;
    path += letter;
    for (let n = 0; n < count; n += 1, i += 1) path += `${n ? ' ' : ''}${+data[i].toFixed(4)}`;
  }
  return path;
}

const initialText = () => ({
  matrix: [1, 0, 0, 1, 0, 0] as Matrix,
  x: 0,
  y: 0,
  lineX: 0,
  lineY: 0,
});

const initialState = () => ({
  ctm: [1, 0, 0, 1, 0, 0] as Matrix,
  font: null as Font | null,
  size: 0,
  direction: 1,
  charSpacing: 0,
  wordSpacing: 0,
  hScale: 1,
  leading: 0,
  rise: 0,
  mode: 0,
});

/**
 * The page's visible lettering as an SVG picture of `width` by `height` points, drawn at `scale`
 * pixels a point, or null when the file holds no letter shapes to draw.
 */
export function letteringSvg(
  operators: PageOperators,
  ops: Record<string, number>,
  fonts: FontStore,
  page: { width: number; height: number; viewport: Matrix; scale: number },
): string | null {
  const shapes = new Map<string, number>();
  const definitions: string[] = [];
  const uses: string[] = [];
  let state = initialState();
  let text = initialText();
  const saved: (typeof state)[] = [];
  const save = (): void => void saved.push({ ...state });
  const restore = (): void => {
    state = saved.pop() ?? initialState();
  };
  const setFont = (id: string, size: number): void => {
    state.font = fonts.has(id) ? (fonts.get(id) as Font) : null;
    state.size = Math.abs(size);
    state.direction = size < 0 ? -1 : 1;
  };
  const moveText = (x: number, y: number): void => {
    text.x = text.lineX += x;
    text.y = text.lineY += y;
  };
  let inAnnotation = false;

  const shapeOf = (font: Font, character: string): number | null => {
    const id = `${font.loadedName}_path_${character}`;
    let found = shapes.get(id);
    if (found === undefined) {
      const held = fonts.has(id) ? (fonts.get(id) as { path?: ArrayLike<number> }) : null;
      const path = held?.path ? outline(held.path) : '';
      found = path ? definitions.push(`<path id="g${definitions.length}" d="${path}"/>`) - 1 : -1;
      shapes.set(id, found);
    }
    return found < 0 ? null : found;
  };

  const show = (glyphs: readonly (Glyph | number)[]): void => {
    const { font, size, direction } = state;
    // Letters set top to bottom, and letters that are little drawings of their own, are left out.
    if (!font || !size || font.vertical || font.isType3Font) return;
    const advance = size * (font.fontMatrix?.[0] ?? 0.001);
    const across = state.hScale * direction;
    const visible = !inAnnotation && !UNSEEN.includes(state.mode);
    const placed = multiply(multiply(page.viewport, state.ctm), text.matrix);
    let x = 0;
    for (const glyph of glyphs) {
      if (typeof glyph === 'number') {
        x -= (glyph * size) / 1000;
        continue;
      }
      const drawn = visible && glyph.isInFont !== false && uses.length < MOST_LETTERS;
      const shape = drawn ? shapeOf(font, glyph.fontChar) : null;
      if (shape !== null) {
        const at = multiply(placed, [
          across * size,
          0,
          0,
          size,
          text.x + across * x,
          text.y + state.rise,
        ]);
        uses.push(
          `<use xlink:href="#g${shape}" transform="matrix(${at.map((v) => +v.toFixed(4)).join(' ')})"/>`,
        );
      }
      const spacing = (glyph.isSpace ? state.wordSpacing : 0) + state.charSpacing;
      x += glyph.width * advance + spacing * direction;
    }
    text.x += x * across;
  };

  const handlers: Record<string, (args: never[]) => void> = {
    save,
    restore,
    transform: (args) => {
      state.ctm = multiply(state.ctm, args as unknown as Matrix);
    },
    paintFormXObjectBegin: ([matrix]) => {
      save();
      if (matrix) state.ctm = multiply(state.ctm, matrix as Matrix);
    },
    paintFormXObjectEnd: restore,
    beginAnnotation: () => {
      inAnnotation = true;
    },
    endAnnotation: () => {
      inAnnotation = false;
    },
    beginText: () => {
      text = initialText();
    },
    setTextMatrix: ([matrix]) => {
      text = { ...initialText(), matrix: matrix as Matrix };
    },
    moveText: ([x, y]) => moveText(x, y),
    setLeadingMoveText: ([x, y]: number[]) => {
      state.leading = y;
      moveText(x, y);
    },
    // PDF.js keeps the leading as the step down the page, so it is negative.
    setLeading: ([leading]: number[]) => {
      state.leading = -leading;
    },
    nextLine: () => moveText(0, state.leading),
    setFont: ([id, size]) => setFont(id, size),
    setGState: ([entries]) => {
      for (const [key, value] of entries as [string, unknown][]) {
        if (key === 'Font') setFont(...(value as [string, number]));
      }
    },
    setCharSpacing: ([value]: number[]) => {
      state.charSpacing = value;
    },
    setWordSpacing: ([value]: number[]) => {
      state.wordSpacing = value;
    },
    setHScale: ([value]: number[]) => {
      state.hScale = value / 100;
    },
    setTextRise: ([value]: number[]) => {
      state.rise = value;
    },
    setTextRenderingMode: ([value]: number[]) => {
      state.mode = value;
    },
    showText: ([glyphs]) => show(glyphs),
  };
  const byNumber = new Map(Object.entries(handlers).map(([name, run]) => [ops[name], run]));
  for (let i = 0; i < operators.fnArray.length; i += 1) {
    byNumber.get(operators.fnArray[i])?.((operators.argsArray[i] ?? []) as never[]);
  }

  if (uses.length === 0) return null;
  const pixels = (points: number): number => Math.max(1, Math.round(points * page.scale));
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
    `width="${pixels(page.width)}" height="${pixels(page.height)}" viewBox="0 0 ${page.width} ${page.height}">` +
    `<defs>${definitions.join('')}</defs>${uses.join('')}</svg>`
  );
}
