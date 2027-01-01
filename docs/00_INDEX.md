# 00 — Index: where the truth lives in this repository

**Purpose.** This is the entry point for a reviewer — human or agent — arriving with no history. It says what each document
is for, which ones are *normative* (they decide how the app must behave) and which are *historical* (they record what
happened and may describe a model that no longer exists). Reading the wrong one is the fastest way to "discover" a bug that
is actually a superseded decision.

**Read in this order:** this file → `67_PHILOSOPHY-AND-PITFALLS.md` → `66_OBJECT-MODEL.md` → `DECISIONS.md` →
[`../AGENTS.md`](../AGENTS.md). That is the minimum needed to critique the code fairly.

---

## 1. Normative documents — these decide behaviour

| doc | what it settles | read it when |
|---|---|---|
| `66_OBJECT-MODEL.md` | Shot, image, artwork, session. Names are labels; identity is metadata. | any question about "what is this thing" |
| `67_PHILOSOPHY-AND-PITFALLS.md` | The rules the whole app obeys, and the traps that produced them | before proposing any change |
| `59_IMPORT-SESSIONS-AND-RAW-PROVENANCE.md` | Sessions, RAW isolation, metadata-only provenance | import or session work |
| `60_XMP-NAMESPACE-ARCHITECTURE.md` | The `teka:` namespace: URI, properties, proof of round-trip | adding a custom property |
| `61_WRITE-SAFETY.md` | The verified in-place write pipeline | any write to an original |
| `64_PROVENANCE-ARCHITECTURE.md` | How provenance is derived and what it rests on | identity, renames, dedupe |
| `68_CHECK-PASS.md` | Keeping derived state current (scan, cache, covers) | cache/index questions |
| `69_IMPORT-PREPROCESS.md` | Camera originals first, exports second; the D-98 notification | import flow |
| `71_STORAGE-CONTRACT.md` | Where every kind of TEKA data lives: photos, `.teka/` files, index, recovery record | storing anything new |
| `DECISIONS.md` | The decision log (D-72 onward), each with its reason and what it superseded | every design question |
| `../AGENTS.md` | Project stage (**PRE-1.0**, D-162), gates, and what must never be done | before committing anything |

**Rule that overrides everything else:** where a document and the code disagree, the code is what a user experiences, but the
*decision* is usually right and the code is the defect. Say which one you think is wrong and why.

## 2. Background and evidence — context, not law

`56_FIELD-MODEL-AND-KEYWORDS.md`, `57_METADATA-CONFORMANCE.md`, `63_SYNC-CLIENT-CONSTRAINTS.md` and
`65_CALIBRATION-EXPERIMENTS.md` record specifications, audits and measurements. Use them to check a factual claim rather
than a design one.

Some of them describe models that were deliberately replaced during November 2026: `_S` / `_UExp` / `_URaw` tier tokens,
RAW files inside the archive, `imports-<slug>` siblings of the vault, `StackCard`/`stackKey`/`mediaTier`. If you meet those
words in code, it is a regression — `tests/audit/vocabulary-guard.test.ts` exists to catch exactly that.

## 3. The architecture in one page

**Shape.** Electron app, three processes, no server: `src/shared` (types + pure helpers, used by everything), `src/core`
(all behaviour, Node-side), `src/electron` (main process + IPC), `src/renderer` (React UI).

**Two storage worlds, and mixing them is the classic bug:**

1. **The archive** — plain files on disk, the only durable truth. Names carry a tier token (`_master`, `_web`; `_master`
   lives in `<work>_master/`), and metadata carries identity (inventory number, `xmpMM:OriginalDocumentID`, content hashes).
   What belongs to the vault but not in a photo (shot covers, shot order, vocabulary) is readable JSON in `.teka/`
   (`71_STORAGE-CONTRACT.md`).
2. **The cache** — SQLite (better-sqlite3), fully disposable during the pre-1.0 stage (D-87, D-162): it is rebuilt by scanning. Never reason
   from the cache as if it were durable.

**The two flows that matter:**

- *Browse*: `scanner` walks the archive → `stacker` groups files into shots → `ImageStack` list → `db` indexes → renderer.
- *Ingest*: card/import folder → `ingest` plans and stages → `transactions` journal → archive; the same pass writes
  metadata through `metadata/` (dual-layer XMP + IPTC plan) and records provenance in `provenance/`.

**Sessions.** `<vault>/imports/<session>/` with exactly `raw/` and `edited/`, plus `session.json` and `import-report.json`.
`import-session/` owns the whole flow: it writes `import.json`, copies the delivery in and verifies it by sha256, plans,
and commits; the describe stage reads the context back, so the shoot is described once (D-96…D-99). A cloud-only file is
refused before it is read (`FILE_CLOUD_ONLY`), so an import never triggers a Google Drive download.

**Invariants a reviewer can test against:** a camera original never enters the archive; nothing is ever written into a
camera original other than DNG (DNG stays writable); no sidecars in the archive; identity is content, path is only a
location; unresolved is never guessed; no legacy compatibility shims (a superseded token must fail loudly, not be
tolerated).

## 4. Module map (`src/`)

| area | what it does |
|---|---|
| `core/archive-service.ts` | the largest module: scan, index, open archive, ingest execution, sessions, renames, propagation. Splitting it is the largest open architectural question. |
| `core/ingest/` | card grouping, plan/execute, HEIC conversion, `import.json` detection |
| `core/metadata/` | ExifTool adapter, dual-layer write plan, readers, verification |
| `core/db/` | schema, queries, recovery record, paths |
| `core/provenance/` | content identity, PDQ, link derivation |
| `core/imaging/` | sharp pipeline, thumbnails, colour, raw preview |
| `core/import-session/` | the import: session record, copy, cards, plan, commit, reports, past imports, headless commands |
| `core/sessions/` | per-session provenance cache |
| `core/scanner/` | classify, stack, walk |
| `core/naming/` | tier tokens, filename/folder builders, patterns |
| `core/transactions/` | WAL journal: stage → back up → commit; file-oriented, not directory-oriented |
| `core/vocab/`, `core/export/`, `core/geo/`, `core/artworks/`, `core/watcher/`, `core/platform/` | keyword vocabulary, zip export, GPS→city, artwork rename plan, fs watcher, OS adaptation |
| `renderer/components/` | React UI |

## 5. Tests

| family | protects |
|---|---|
| `tests/m1…m4` | milestone acceptance: stacking, thumbnails, ingest, export |
| `tests/core`, `tests/scanner`, `tests/naming` | pure logic: tiers, patterns, stacking, untitled naming |
| `tests/ingest` | plan/execute, pre-process, hydration, capture dates, no-raw guard |
| `tests/import` | import sessions: copy, plan, commit, resume, reports, cloud-only refusals |
| `tests/sessions` | a damaged preferences file is never overwritten |
| `tests/provenance`, `tests/metadata`, `tests/db` | identity, dual-layer writes, cache correctness |
| `tests/audit` | invariants: no writes to originals, vocab guard, tx safety |
| `tests/coherence` | the layers still agree with each other |
| `tests/artworks` | rename planning, execution, title propagation, recovery |

Commands: `npm run typecheck`, `npm run lint`, `SHARP_IGNORE_GLOBAL_LIBVIPS=1 npx vitest run`, and for anything touching the
UI `npm run build` + `npm run verify:stages` (drives Electron over CDP and prints a report that must be identical for
behaviour-neutral work).

## 6. Where to write findings

Design-changing findings and new decisions → `DECISIONS.md` (continue the numbering). Bugs and open work → the
repository's issue tracker.
