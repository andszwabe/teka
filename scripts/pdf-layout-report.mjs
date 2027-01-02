/**
 * Read-only layout report. It reads PDFs and writes only into the report folder.
 *
 *   npm run report:pdf-layout -- [--pdfs <folder>] [--out <folder>] [--fixtures-only]
 *
 * The generated catalogues are always scored. PDFs in `--pdfs` (by default ~/teka-ref/pdfs, when it
 * is there) are described too. The report holds text from those PDFs, so keep it out of the repo.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const assets = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const ref = path.join(os.homedir(), 'teka-ref');
const { values } = parseArgs({
  options: {
    pdfs: { type: 'string' },
    out: { type: 'string', default: path.join(ref, 'report', 'pdf-layout') },
    'fixtures-only': { type: 'boolean', default: false },
  },
});
const out = path.resolve(values.out);
const inside = path.relative(root, out);
// Notes are ignored by git; anywhere else in the repository a report could be committed.
if (!inside.startsWith('..') && !path.isAbsolute(inside) && !inside.startsWith('teka-notes')) {
  console.error('Choose a report folder outside the repository.');
  process.exit(1);
}

// Vite reads the TypeScript. It stays open to the end: PDF.js is loaded only when first needed.
const vite = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const load = (file) => vite.ssrLoadModule(`/${file}`);
const { analyzePdf } = await load('src/core/documents/pdf-layout/analyze.ts');
const { LAYOUT_FIXTURES, fixturePdf, scoreFixture, emptyScore } = await load(
  'tests/helpers/layout-fixtures.ts',
);

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
const table = (head, rows) =>
  [head, head.map(() => '---'), ...rows].map((row) => `| ${row.map(cell).join(' | ')} |`).join('\n');
const percent = (part, whole) => (whole ? `${((100 * part) / whole).toFixed(1)}%` : 'n/a');

function describe(name, report) {
  const text = new Map(report.pages.flatMap((p) => p.blocks.map((b) => [b.id, b.text])));
  const first = (id) => text.get(id)?.split('\n')[0] ?? id;
  const suggestions = [
    ...report.exhibition.map((s) => ['exhibition', s]),
    ...report.works.flatMap((w) => w.fields.map((s) => [first(w.captionId), s])),
  ];
  return [
    `## ${name}`,
    `${report.pagesRead} of ${report.pageCount} pages read. Usual caption place: ${report.captionPlacement ?? 'not clear'}.`,
    table(
      ['Page', 'Type', 'Pictures', 'Blocks', 'Removed as running text'],
      report.pages.map((p) => [
        p.page,
        p.type,
        p.pictures.length,
        p.blocks.map((b) => b.role).join(', '),
        p.furniture.map((b) => b.text).join(' · '),
      ]),
    ),
    '### Caption pairs',
    table(
      ['Caption (first line)', 'Pictures (page:number)', 'How'],
      report.pairs.map((p) => [
        first(p.captionId),
        p.pictures.map((i) => `${i.page}:${i.index + 1}`).join(', '),
        p.method,
      ]),
    ),
    '### Suggestions',
    table(
      ['For', 'Field', 'Value', 'Source text', 'Page', 'Box', 'Alternatives'],
      suggestions.map(([owner, s]) => [
        owner,
        s.field,
        s.value,
        s.sourceText,
        s.page,
        s.box.map(Math.round).join(' '),
        s.alternatives.join('; '),
      ]),
    ),
  ].join('\n\n');
}

const summary = [];
const details = [];
const groups = [
  [undefined, 'Main set (the rules were tuned against it)'],
  ['hard', 'Hard cases'],
  ['held-out', 'Held out (written after the rules, never tuned against)'],
];
for (const [group, title] of groups) {
  const score = emptyScore();
  for (const fixture of LAYOUT_FIXTURES.filter((f) => f.group === group)) {
    const report = await analyzePdf(fixturePdf(fixture), assets);
    scoreFixture(fixture, report, score);
    details.push(describe(`Generated: ${fixture.name}`, report));
  }
  const { correct, suggested, truth } = score.pairs;
  summary.push(
    `## ${title}`,
    `Caption pairs: **precision ${percent(correct, suggested)}** (${correct} of ${suggested} suggested), **recall ${percent(correct, truth)}** (${correct} of ${truth} real).`,
    table(
      ['Field', 'Right', 'In truth', 'Accuracy', 'Suggested but not there'],
      Object.entries(score.fields).map(([field, f]) => [
        field,
        f.right,
        f.truth,
        percent(f.right, f.truth),
        f.extra,
      ]),
    ),
    score.misses.length ? score.misses.map((m) => `- ${cell(m)}`).join('\n') : 'No differences.',
  );
}

const folder = values.pdfs ?? path.join(ref, 'pdfs');
if (!values['fixtures-only'] && fs.existsSync(folder)) {
  const files = fs.readdirSync(folder).filter((f) => /\.pdf$/i.test(f)).sort();
  for (const file of files) {
    try {
      const data = fs.readFileSync(path.join(folder, file));
      details.push(describe(file, await analyzePdf(data, assets)));
    } catch (err) {
      details.push(`## ${cell(file)}\n\n${err.message}`);
    }
  }
  summary.push(`${files.length} PDFs of your own are described below. They have no known truth, so no scores.`);
}

await vite.close();
fs.mkdirSync(out, { recursive: true });
const report = [
  '# PDF layout report',
  'Scores come from small generated catalogues with known truth. They are simpler than real books and say nothing certain about real PDFs.',
  'Limits: no OCR; text set at an angle is read but not paired; clipping is followed as a box; captions and media are recognised by English, Polish, German and French words.',
  ...summary,
  '# Details',
  ...details,
].join('\n\n');
fs.writeFileSync(path.join(out, 'report.md'), `${report}\n`);
console.log([...summary, `Report written to ${path.join(out, 'report.md')}`].join('\n\n'));
