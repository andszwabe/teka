import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  formatCopyButtonLabel,
  formatCountsLine,
  willAddSentence,
} from '../../src/shared/import-wizard-rules';

/**
 * The import surfaces speak one vocabulary (spec §11 cross-cutting; Note 5).
 *
 * What the scan reads: JSX text nodes, the values of visible attributes (`title`, `aria-label`,
 * `placeholder`, `alt`, `label`) and every string/template literal. Comments and module specifiers
 * are removed first, so a comment can say "Ingest" without failing the build.
 *
 * What is exempt, and why — the list is deliberately short:
 * - **Identifiers** are never candidates: `IngestWizard`, `IngestCard`, `getIngestDefaults` and
 *   `work_stack` are code names, and the word-boundary test below cannot match inside camelCase or
 *   snake_case. This is by design, not an accident.
 * - **Non-visible attribute/property values** are skipped: `data-testid`, `data-stage`, `id`, `key`,
 *   `className`, `style`, `value`, `type`, `role`, `name`, `htmlFor`. That covers the AppStage id
 *   `'ingest'`, the `stage-tab-ingest` hook (built from that id) and every other test hook. A hook
 *   also stays exempt when it is quoted inside a CSS attribute selector — the wizard's Ctrl+Enter
 *   primary-button strings (`'[data-testid="ingest-classify-continue-btn"]'`) name a hook, not copy.
 *   The plan keeps the id `ingest` while the visible label becomes `Import`.
 * - **Module specifiers** (`./import/…`, `../../shared/import-session`) are import paths; they are
 *   removed with the import statements and never reach the artist.
 */

interface SourceFile {
  file: string;
  text: string;
}

interface Candidate {
  line: number;
  text: string;
}

export interface TerminologyHit {
  file: string;
  line: number;
  word: 'Ingest' | 'stack';
  text: string;
}

const NON_VISIBLE_KEYS = new Set([
  'data-testid',
  'data-stage',
  'id',
  'key',
  'className',
  'style',
  'value',
  'type',
  'role',
  'name',
  'htmlFor',
]);

function lineAt(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

/** Replace comments with spaces, preserving newlines and leaving string contents untouched. */
function stripComments(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        out += text[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < text.length) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < text.length) {
        const c = text[i];
        out += c;
        i += 1;
        if (c === '\\') {
          if (i < text.length) {
            out += text[i];
            i += 1;
          }
          continue;
        }
        if (c === quote) break;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Remove import/require statements so module paths and imported type names never count. */
function stripImports(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (!skipping && /^\s*import\b/.test(line)) skipping = true;
    if (skipping) {
      out.push('');
      if (/\bfrom\s+['"][^'"]+['"]\s*;?\s*$/.test(line) || /^\s*import\s+['"][^'"]+['"]\s*;?\s*$/.test(line)) {
        skipping = false;
      }
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

/**
 * Blank the value of an instrumentation attribute wherever it appears, including inside a CSS
 * selector string (`'[data-testid="ingest-classify-continue-btn"]'`). Such a string is a test hook,
 * not copy, but the literal pass would otherwise read it as visible text. Lengths are preserved so
 * reported line numbers stay true.
 */
function blankTestHooks(text: string): string {
  return text.replace(
    /\b(data-testid|data-stage)\s*=\s*(["'])([^"'\n]*)\2/g,
    (_match, name: string, quote: string, value: string) =>
      `${name}=${quote}${' '.repeat(value.length)}${quote}`,
  );
}

function extractCandidates(raw: string): Candidate[] {
  const candidates: Candidate[] = [];

  // Values of non-visible keys are collected first: they are instrumentation, not copy. This reads
  // the unblanked source so a plain `'ingest'` id stays exempt when it is also a test hook.
  const nonVisible = new Set<string>();
  const nonVisibleRe =
    /(?:\b([A-Za-z][\w-]*)\s*(?:=|:)\s*)(?:"([^"\n]*)"|'([^'\n]*)')/g;
  for (const match of raw.matchAll(nonVisibleRe)) {
    if (NON_VISIBLE_KEYS.has(match[1])) {
      nonVisible.add(match[2] ?? match[3]);
    }
  }

  // The blanked copy keeps every offset, so reported lines still point at the original source.
  const text = blankTestHooks(raw);

  const push = (value: string | undefined, index: number | undefined) => {
    if (!value || index === undefined) return;
    const trimmed = value.trim();
    if (!trimmed || nonVisible.has(value) || nonVisible.has(trimmed)) return;
    candidates.push({ line: lineAt(text, index), text: trimmed });
  };

  // JSX text nodes. `>` … `<` with no expression braces in between.
  for (const match of text.matchAll(/>([^<>{}]+)</g)) {
    push(match[1], match.index === undefined ? undefined : match.index + 1);
  }

  // Visible attribute and object-property values.
  const visibleRe =
    /\b(label|title|aria-label|placeholder|alt)\s*(?:=|:)\s*(?:"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`)/g;
  for (const match of text.matchAll(visibleRe)) {
    push(match[2] ?? match[3] ?? match[4], match.index);
  }

  // Every string and template literal, including ones rendered from ternaries and variables.
  const literalRe = /'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"|`((?:\\.|[^`\\])*)`/g;
  for (const match of text.matchAll(literalRe)) {
    push(match[1] ?? match[2] ?? match[3], match.index);
  }

  // One hit per position+text; the visible-key pass and the literal pass overlap by design.
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = `${candidate.line}:${candidate.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function findTerminologyHits(files: SourceFile[]): TerminologyHit[] {
  const hits: TerminologyHit[] = [];
  for (const { file, text } of files) {
    const clean = stripImports(stripComments(text));
    for (const candidate of extractCandidates(clean)) {
      if (/\bingest\b/i.test(candidate.text)) {
        hits.push({ file, line: candidate.line, word: 'Ingest', text: candidate.text });
      }
      if (/\bstacks?\b/i.test(candidate.text)) {
        hits.push({ file, line: candidate.line, word: 'stack', text: candidate.text });
      }
    }
  }
  return hits;
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function collectSourceFiles(target: string, acc: string[] = []): string[] {
  if (!fs.existsSync(target)) return acc;
  const stat = fs.statSync(target);
  if (stat.isFile()) {
    if (/\.(ts|tsx)$/.test(target)) acc.push(target);
    return acc;
  }
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    collectSourceFiles(path.join(target, entry.name), acc);
  }
  return acc;
}

const SCAN_TARGETS = [
  path.join(REPO_ROOT, 'src', 'renderer', 'components', 'import'),
  path.join(REPO_ROOT, 'src', 'renderer', 'components', 'TopBar.tsx'),
  path.join(REPO_ROOT, 'src', 'renderer', 'components', 'IngestWizard.tsx'),
  path.join(REPO_ROOT, 'src', 'shared', 'import-wizard-rules.ts'),
];

function scannedFiles(): SourceFile[] {
  const paths = SCAN_TARGETS.flatMap((target) => collectSourceFiles(target));
  expect(paths.length).toBeGreaterThan(5);
  return paths.map((file) => ({
    file: path.relative(REPO_ROOT, file),
    text: fs.readFileSync(file, 'utf8'),
  }));
}

function formatHits(hits: TerminologyHit[]): string {
  return hits
    .map((hit) => `${hit.file}:${hit.line} — "${hit.word}" in "${hit.text}"`)
    .join('\n');
}

describe('the import surfaces say Import, images and shots', () => {
  it('never shows the word "Ingest" to the artist', () => {
    const hits = findTerminologyHits(scannedFiles()).filter((hit) => hit.word === 'Ingest');
    expect(formatHits(hits)).toBe('');
  });

  it('never calls a shot a "stack"', () => {
    const hits = findTerminologyHits(scannedFiles()).filter((hit) => hit.word === 'stack');
    expect(formatHits(hits)).toBe('');
  });

  it('builds its counts from images and shots, and has no stacks template', () => {
    const sources = scannedFiles()
      .map(({ text }) => stripImports(stripComments(text)))
      .join('\n');

    // The strings this test exists to protect: classify progress and the summary's two counts.
    expect(sources).toContain('shots classified');
    expect(sources).toContain('images stay in the import');

    // The shared builders that render the counts on the copy and review screens.
    expect(formatCountsLine(8, 4)).toBe('8 images · 4 shots');
    expect(formatCopyButtonLabel(8)).toBe('Copy 8 images and continue');
    expect(willAddSentence(8, '/vault')).toBe('8 image files will be added to your vault: /vault');

    const countTemplates = [
      ...sources.matchAll(/\$\{[^}]+\}[^'"`]{0,80}(?:classified|will be written|stay)/g),
    ].map((match) => match[0]);
    expect(countTemplates.length).toBeGreaterThanOrEqual(1);
    // The unit-less `… of … classified` progress label is allowed; a count noun is not, unless it is
    // image(s) or shot(s).
    expect(countTemplates.some((template) => /shots?/.test(template))).toBe(true);
    for (const template of countTemplates) {
      // Only the literal words the artist reads count: `${cards.length}` is an expression, not copy.
      const visible = template.replace(/\$\{[^}]*\}/g, ' ');
      const units = [...visible.matchAll(/\b(images?|shots?|stacks?|files?|items?|cards?)\b/gi)].map(
        (match) => match[0].toLowerCase(),
      );
      for (const unit of units) {
        expect(['image', 'images', 'shot', 'shots']).toContain(unit);
      }
    }
  });

  it('fails on a planted visible word, so a green run means something', () => {
    const hits = findTerminologyHits([
      {
        file: 'planted.tsx',
        text: [
          '<h2>Guided Ingest</h2>',
          '<div title="Stacks: 3 shots">{`Continue (2 stacks classified)`}</div>',
          '<span>images stay in the import</span>',
        ].join('\n'),
      },
    ]);
    expect(hits.map((hit) => hit.word).sort()).toEqual(['Ingest', 'stack', 'stack']);
  });

  it('ignores a test hook even when it is quoted inside a selector string', () => {
    const hits = findTerminologyHits([
      {
        file: 'planted.tsx',
        text: [
          'const classify = \'[data-testid="ingest-classify-continue-btn"]\';',
          'const describe = "[data-testid=\'ingest-review-summary-btn\']";',
          '<button data-testid="ingest-commit-btn">Continue</button>',
        ].join('\n'),
      },
    ]);
    expect(hits).toEqual([]);
  });
});
