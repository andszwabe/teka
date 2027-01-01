# TEKA — Workspace Instructions

For AI coding agents and human contributors.

## 1. Product & Project Stage

TEKA is a lightweight, folder-first desktop media browser, organizer, and guided ingest tool for visual artists and small
contemporary art galleries. It replaces ad-hoc manual renaming and heavy asset-management tools with a fast,
monochromatic workspace over plain folders.

**Project Stage: PRE-1.0 — architecture freedom (owner rule, 2026-12-27).** TEKA is below `1.0.0` until the owner
explicitly releases `1.0.0` or higher. Until then, **anything may change**: architecture, schema, XMP properties,
database columns and tables, naming, UI, storage, IPC, update mechanics, workflows — and a ground-up rebuild is fine
when it materially improves the long-term foundation. Nobody outside the owner's small test circle relies on TEKA for
real work yet. Never carry a compromise to protect throwaway data or pre-1.0 compatibility; warn testers and keep
backups before a destructive change, but do not let old test builds dictate the design.

**`1.0.0` starts stability commitments.** Reaching `1.0.0` (or higher) means people outside the owner's small test
circle have started using TEKA for real work. Before any `1.0.0` work, rewrite this paragraph first. From `1.0.0` on,
existing users come first: compatible incremental upgrades, tested migrations and backups, stable on-disk/schema/update
contracts, reliable withdrawal/rollback, and no ground-up replacements or breaking changes without an explicit owner
decision and a communicated migration plan.

## 2. How to Work — Sessions, Slices & Gates

- **Scoped work:** read the files your task names, plus any `.agents/rules/*.md` or document in section 6 that covers the
  subsystem you touch.
- **Architecture work:** read `docs/00_INDEX.md`, `docs/67_PHILOSOPHY-AND-PITFALLS.md`, `docs/66_OBJECT-MODEL.md`, and
  `docs/DECISIONS.md` first.
- **Slice sizing (`src/` only):** target **≤800–1,000 changed lines in `src/`** (≤5–6 source files) per slice; split
  larger work at natural seams. **Tests are never line-capped.**
- **Fast lane mid-slice:** iterate with `npm run typecheck`, `npm run lint`, and path-scoped
  `SHARP_IGNORE_GLOBAL_LIBVIPS=1 npx vitest run <touched tests>`. Do not run the full suite repeatedly mid-slice.
- **One slice = one commit = one green full gate:** before committing, run the full gate once
  (`npm run typecheck && npm run lint && npm test`, or `bash scripts/gate-ui.sh` for UI slices). Capture vitest output to
  a temp file (never `| tail`) and verify **both** exit `0` **and** zero `Errors N` lines — a run that exits `0` while
  printing `Errors N` is not green.
- **Safe writes:** follow `.agents/rules/`. Never run `exiftool -overwrite_original` inside user archive folders.
- **Versioning:** TEKA versions are `n.n.NN`. "Cut the next sub-version" means increase the last number by one: 0.2.2 → 0.2.3;
  0.2.9 → 0.2.10. The capitals mark which number changes, not two digits: never write 0.2.03 (semver forbids leading zeros
  and the updater rejects it). Change the first or second number only when the owner explicitly asks.
- **Release-only builds:** (D-161, D-171) release only on the owner's call; no updates-off build or test channel. One
  exception: local Linux test builds labelled `X.Y.Z-dev.N`, for the owner's own machine only, never tagged, uploaded or
  given to a tester. A quick Linux check is `npm run pack:linux` (no tag, no release); anything a tester installs, and
  any update test, is a real signed release. Never build per slice or push; batch, keep one release in progress, and release
  when it is worth a tester's time, with local checks in between.
  - One version sequence; a release is `linux`, `mac` or `both`, and an OS may skip versions. Only `both` gets GitHub's
    "latest" badge and the README download links; platform-only releases publish with `--latest=false`.
  - Tags `vX.Y.Z` are immutable (ruleset `Protect release tags`): never move or delete one. A tag push starts nothing;
    dispatch `release-linux.yml --ref vX.Y.Z -f platforms=both|linux` or
    `release-macos.yml --ref vX.Y.Z -f platforms=mac`. Linux `both` starts the Mac run, which publishes; Linux-only and
    Mac-only publish themselves.
  - Withdraw a bad release per platform with `withdraw-release.yml` (manifest rename), then fix forward in the next
    version; no auto-downgrade. A capacity miss reruns the same tag; a real code failure takes the next patch.
- **Pre-1.0 freedom; 1.0.0 stability switch (D-162):** below `1.0.0`, change anything — including schema, storage,
  architecture, or a ground-up rebuild — whenever it materially improves the future foundation; pre-1.0 test versions are
  not a compatibility contract. At `1.0.0` or higher, stability for existing users comes first: compatible upgrades,
  tested migrations, backups, and no replacement-level rewrites. Switch project stage before any `1.0.0` work.

## 3. Non-Negotiable Principles

- **"The files are all yours, all the time."** Plain files in ordinary folders; zero proprietary library lock-in.
- **Google Drive Survival:** every file, folder, and embedded metadata block must survive Google Drive upload and Google
  Drive for Desktop sync (both Mirror and Stream files modes).
- **Files change outside TEKA:** the user is not technical and syncs the vault with Google Drive or similar; treat
  renames, moves, copies, sync restores, offline edits and unplugged drives made outside TEKA as normal. Explain a
  missing path in plain words and change nothing until the user answers; safety beats speed on anything that writes,
  undoes or deletes. Full rule: `docs/67_PHILOSOPHY-AND-PITFALLS.md` §6.
- **Speak plainly:** every sentence TEKA shows is written for a non-technical artist — no codes, no developer words; an
  error says what happened, what TEKA did and what to do next. Full rule: `docs/67_PHILOSOPHY-AND-PITFALLS.md` §8.
- **Zero Sidecars on Finished Media:** never create `.xmp` sidecars for finished masters (`.tif`, `.png`, etc.) or web
  JPEGs. Sidecars are tolerated strictly for pre-edit proprietary camera RAW files.
- **Never Touch Original Pixels on Tagging:** embedding metadata must leave image pixel data byte-for-byte identical.
  Never silently shift painting colors.
- **Never Auto-Delete Input Folders:** ingest copies or moves into the target archive safely; source photographer folders
  are never automatically deleted.
- **No Media Files in the Repository.** Never commit photographs, RAW files, video or any delivery corpus: the repository
  holds code, tests, docs and app assets. Delivery corpora are read-only, kept outside the repo and resolved by
  `tests/import/real-delivery.test.ts` through `TEKA_DELIVERIES_ROOT`. `.gitignore` blocks media extensions; only the
  app icon is committed. Fixtures must be synthetic or public-domain/CC, with the source recorded.
- **Agent-First Rule (D-128):** TEKA must be operable end-to-end by coding and assistant agents. Every function must be
  performable without the UI: core logic stays engine-reachable, and the plan/confirm/commit flow must be callable
  headlessly. Two hard guards: (1) no UI-only logic in the renderer — any action possible in the window must be possible
  from the engine; (2) wizard or session state must never be the only place a flow exists — engine stages are callable
  without the wizard. A command-line interface over the service layer is the preferred exposure.
- **Strict Terminology Rule:** the app name is TEKA. Do not invent branded feature names or marketing jargon; use plain,
  neutral English UI labels or established gallery and museum terminology.
- **Example text names nobody real.** Placeholders, hints, seed data and sample values use a long-dead artist
  (`Marcel Broodthaers`) and a generic venue (`Example Gallery`) — never a living artist, a working gallery, or any real
  business. Historical art may inform the *data*; it may not become the *hint copy*.

## 4. Core Rules (True Everywhere)

1. **Identity is content; the path is a location.** A file's identity is what is in it (`ImageDataHash`, PDQ, and artwork
   id `AOSourceInvNo`), never where it sits or what it is called. Renaming and moving are location changes and must never
   change identity. No code may derive what a file is from its name or folder.
2. **Names are labels.** A name may change at any time, during import or years later, and everything derived from it
   changes with it. Changing a label is a normal operation, not a repair.
3. **Derive, don't store.** Before adding a metadata field, ask what it can be computed from. Files stay light: they carry
   identity and what another program or human needs; everything else is derived and cached in the disposable index. Two
   sources of truth for one fact is a bug waiting to happen.
4. **No downstream deduplication.** Unique names are made where names are made. A later stage that invents `_01` suffixes
   is hiding an upstream defect — it must assert instead.
5. **RAW is never written and never renamed.** The archive copies and exports; it does not edit the artist's originals,
   and assumes nothing about sidecars or catalogs other tools keep next to them. One write exception: DNG accepts
   embedded metadata (`.agents/rules/metadata-and-naming.md`); it is still never renamed as a camera original.
6. **Every file inside an artwork folder is `<artwork-base>_<tier>[_variant][_NN].<ext>`** (`buildArtworkFilename`).
   Nothing else belongs there; a file that does not match is a defect to surface, not a name to invent. The archive tiers
   are **`master`** (edited, colour-corrected, highest resolution) and **`web`** (compressed, the file that is sent) —
   lowercase, never localised. Camera originals stay in the import session's `raw/` folder (D-94).
7. **Nothing visible may be stale.** Derived values are computed by strategy, not by habit: covers and flags on write,
   counts and "needs a web file" on read, thumbnails and hashes eventually. Events mark dirty and one coalescing scheduler
   drains — never a full recheck per click, never a timer deciding what the user sees. See `docs/68_CHECK-PASS.md`.
8. **Graceful, hierarchy-based fallback.** When something is missing, TEKA uses the next best choice from one fixed,
   tested order, shows what it chose and lets the person change it, but never guesses identity, names, private details
   or where to write. One resolver per concept; no duplicate "next best" logic. Full rule:
   `docs/67_PHILOSOPHY-AND-PITFALLS.md` §10.

Full model: `docs/66_OBJECT-MODEL.md`. Rules and pitfalls in depth: `docs/67_PHILOSOPHY-AND-PITFALLS.md`.

## 5. Whole-App Pitfalls

- **"CV" is ambiguous: computer vision or curriculum vitae.** Both are plausible in an art tool. Decide from context; when
  context does not settle it, **ask**. In written docs, spell out "computer vision".
- **Path-as-identity is the default trap.** Ids derived from paths look free and break on the first rename. Any new table
  storing a path must also store the content key it can be re-linked by.
- **Content-derived identity has a cost.** Reading metadata and hashing is not free. Derive through the index and its
  `(size, mtime)` fast path — never hash a whole archive to answer one question.
- **Filename-as-identity is the same trap wearing a friendlier face.** `DSC01234`, `IMG_0001`, and `master.jpg` are
  delivery artefacts, not identities; camera counters repeat across bodies and cards.
- **A sidecar is somebody else's data.** Never assume its absence, never create one for finished media, never break one by
  renaming what it points at.

## 6. Where the Contract Lives

A later, more specific document overrides an earlier one. Settled decisions are not re-opened unless the maintainer asks.
Where documents conflict, `docs/DECISIONS.md` (latest decision) wins; note the conflict in your summary.

| document | what it covers |
| :--- | :--- |
| `.agents/rules/` | safety rules for filesystem and sync, metadata and naming, color and imaging, UI |
| `docs/00_INDEX.md` | entry point and module map |
| `docs/DECISIONS.md` | design decisions and their reasons |
| `docs/66_OBJECT-MODEL.md` | shot, image, artwork, session |
| `docs/67_PHILOSOPHY-AND-PITFALLS.md` | rules the app obeys and the traps behind them |
| `docs/71_STORAGE-CONTRACT.md` | where every kind of TEKA data lives |
| `docs/59_IMPORT-SESSIONS-AND-RAW-PROVENANCE.md`, `docs/69_IMPORT-PREPROCESS.md` | import sessions and RAW handling |
| `docs/60_XMP-NAMESPACE-ARCHITECTURE.md`, `docs/61_WRITE-SAFETY.md` | `teka:` namespace and in-place writes |
| `docs/63_SYNC-CLIENT-CONSTRAINTS.md` | sync client behaviour |
| `docs/64_PROVENANCE-ARCHITECTURE.md`, `docs/65_CALIBRATION-EXPERIMENTS.md` | provenance and its measurements |
| `docs/68_CHECK-PASS.md` | keeping derived state current |
| `docs/56_FIELD-MODEL-AND-KEYWORDS.md`, `docs/57_METADATA-CONFORMANCE.md` | historical background on fields and standards |

## 7. Architecture & Repository Layout

- **Shell & targets:** Electron + electron-vite + React + TypeScript + Tailwind CSS (npm). Targets: macOS and Linux.
- **Tauri portability constraint:** keep **all** core business logic inside Electron-agnostic `src/core/` (and pure
  `src/shared/`) with **zero imports from `electron`**. Keep `src/electron/` a thin IPC adapter so the shell can migrate
  to Tauri v2 (Rust) without rewriting core logic.
- **Core native engines:**
  - `better-sqlite3` (WAL mode) for the disposable local index and the transaction journal (stored strictly outside
    Google Drive).
  - `ExifTool` (≥ 13.64, persistent `-stay_open` worker, relocatable Perl) for dual-layer IPTC/XMP metadata.
  - `sharp` (≥ 0.35.5, bundling libvips ≥ 8.18.3) for color-managed derivatives and thumbnails.
  - Embedded JPEG previews for pre-edit RAW files.
  - Optional macOS N-API addon (`native/macos/`) for `SF_DATALESS`, `setiopolicy_np`, and `NSFileCoordinator`.
- **Layers:** `src/core/` (domain logic), `src/shared/` (types and pure helpers), `src/electron/` (main process,
  `thumb://` protocol, preload IPC), `src/renderer/` (React monochromatic 3-pane UI), `native/macos/`, `tests/`,
  `scripts/`, `.github/workflows/`. See `docs/00_INDEX.md` for the module map.
- **UI and color reference:** [storytold/lightcraft](https://github.com/storytold/lightcraft) (photo workflow UX) and
  [storytold/photocraft](https://github.com/storytold/photocraft) (color-managed display rendering). Do not copy
  incompatible code or reverse-engineer commercial apps.
