# TEKA — Workspace Instructions

For AI coding agents and human contributors. Setup and pull requests: `CONTRIBUTING.md`. Keep section and rule numbers
(code and docs cite them) and the wording that `tests/architecture/update-release-config.test.ts` checks.

## 1. Product & Project Stage

TEKA is a lightweight, folder-first desktop media browser, organizer and guided ingest tool for visual artists and small
contemporary art galleries. It replaces manual renaming and heavy asset-management tools with a fast, monochromatic
workspace over plain folders.

**Project Stage: PRE-1.0 — architecture freedom (owner rule, 2026-12-27; D-162)** until the owner explicitly releases `1.0.0` or higher.
- **Anything may change:** architecture, schema, XMP properties, database columns and tables, naming, UI, storage, IPC,
  update mechanics, workflows. A ground-up rebuild is fine when it materially improves the long-term foundation.
- Nobody outside the owner's small test circle relies on TEKA for real work yet. Never carry a compromise to
  protect throwaway data or pre-1.0 compatibility; still warn testers and keep backups before a destructive change.

**`1.0.0` starts stability commitments:** people outside the test circle have started using TEKA for real work.
- Before any `1.0.0` work, switch the project stage: rewrite this section first and revisit D-162.
- From then on existing users come first: compatible incremental upgrades, tested migrations and backups, stable
  on-disk/schema/update contracts, reliable withdrawal/rollback. No ground-up replacement or breaking change without an
  explicit owner decision and a communicated migration plan.

## 2. How to Work — Slices, Gates & Releases

- **Scoped work:** read the files your task names, plus the rules and documents in section 6 for the subsystem you touch.
- **Architecture work:** first read `docs/00_INDEX.md`, `docs/67_PHILOSOPHY-AND-PITFALLS.md`, `docs/66_OBJECT-MODEL.md`
  and `docs/DECISIONS.md`.
- **One slice = one commit = one green full gate.** Run the full gate once, before committing, not repeatedly mid-slice.
- **Slice size (`src/` only):** target ≤800–1,000 changed lines in ≤5–6 source files. Split larger work at natural seams.
  **Tests are never line-capped.**
- **Green means both** exit code `0` **and** zero `Errors N` lines; a run that exits `0` but prints `Errors N` is not
  green. Capture vitest output to a temp file, never `| tail`.

```bash
# Mid-slice: fast checks
npm run typecheck && npm run lint
SHARP_IGNORE_GLOBAL_LIBVIPS=1 npx vitest run <touched tests>
# Before the commit: full gate
npm run typecheck && npm run lint && npm test
# Before the commit, UI slices: this gate instead (also builds; stops any running TEKA Electron process)
bash scripts/gate-ui.sh
```

### Versioning and releases (D-158, D-161, D-171)

- **Versioning:** versions are `n.n.NN`; the capitals mark which number changes, not two digits. "Cut the next
  sub-version" means add one to the last number: 0.2.2 → 0.2.3; 0.2.9 → 0.2.10. Never write 0.2.03 (semver forbids
  leading zeros and the updater rejects it). Change the first or second number only when the owner explicitly asks.
- **Release-only builds:** release only on the owner's call; no updates-off build or test channel. Anything a tester
  installs, and any update test, is a real signed release.
- **One exception:** local Linux test builds labelled `X.Y.Z-dev.N`, for the owner's own machine only, never tagged,
  uploaded or given to a tester. Quick Linux check: `npm run pack:linux` (no tag, no release).
- **Cadence:** never build a release per slice or push. Batch, check locally in between, keep one release in progress, and
  release when it is worth a tester's time.
- **Platforms:** one version sequence; a release is `linux`, `mac` or `both`, and an OS may skip versions. Only `both` gets
  GitHub's "latest" badge and the README download links; platform-only releases publish with `--latest=false`.
- **Tags:** `vX.Y.Z` are immutable (ruleset `Protect release tags`): never move or delete one.
- **Dispatch:** a tag push starts nothing; start the workflow on the tag. Linux-only and Mac-only publish themselves.
  - `release-linux.yml --ref vX.Y.Z -f platforms=both|linux` (`both` starts the Mac run, which publishes)
  - `release-macos.yml --ref vX.Y.Z -f platforms=mac`
- **Recovery:** a capacity miss reruns the same tag; a real code failure takes the next patch. Withdraw a bad release per
  platform with `withdraw-release.yml` (manifest rename), then fix forward in the next version; no auto-downgrade.

## 3. Non-Negotiable Principles

- **"The files are all yours, all the time."** Plain files in ordinary folders; zero proprietary library lock-in.
- **Google Drive survival:** every file, folder and embedded metadata block must survive Google Drive upload and Google
  Drive for Desktop sync (both Mirror and Stream files modes).
- **Files change outside TEKA:** the user is not technical and syncs the vault with Google Drive or similar. Treat
  renames, moves, copies, sync restores, offline edits and unplugged drives as normal. Explain a missing path in plain
  words and change nothing until the user answers. Full rule: `docs/67_PHILOSOPHY-AND-PITFALLS.md` §6.
- **Safety beats speed** on anything that writes, undoes or deletes.
- **Safe writes:** follow `.agents/rules/`. Never run `exiftool -overwrite_original` inside user archive folders.
- **Tagging never touches pixels:** embedding metadata must leave image pixel data byte-for-byte identical. Never silently
  shift painting colors.
- **No sidecars on finished media:** never create `.xmp` sidecars for finished masters (`.tif`, `.png`, etc.) or web JPEGs.
  Sidecars are tolerated only for pre-edit proprietary camera RAW files.
- **Never auto-delete input folders:** ingest copies or moves into the target archive safely; the photographer's source
  folders are never deleted automatically.
- **Speak plainly:** every sentence is written for a non-technical artist: no codes, no developer words. An error says what
  happened, what TEKA did and what to do next. Full rule: `docs/67_PHILOSOPHY-AND-PITFALLS.md` §8.
- **Terminology:** the app name is TEKA. Do not invent branded feature names or marketing jargon; use plain, neutral
  English UI labels or established gallery and museum terminology.
- **Example text names nobody real:** placeholders, hints, seed data and sample values use a long-dead artist
  (`Marcel Broodthaers`) and a generic venue (`Example Gallery`), never a living artist, a working gallery or any real
  business. Historical art may inform the *data*; it may not become the *hint copy*.
- **Agent-first (D-128):** coding and assistant agents must be able to operate TEKA end-to-end without the UI, including
  plan/confirm/commit. Preferred exposure: a command-line interface over the service layer. Two hard guards:
  - No UI-only logic in the renderer: any action possible in the window must be possible from the engine.
  - Wizard or session state is never the only place a flow exists: engine stages are callable without the wizard.
- **No media files in the repository:** it holds code, tests, docs and app assets. Never commit photographs, RAW files,
  video or any delivery corpus. `.gitignore` blocks media extensions; only the app icon is committed. Fixtures must be
  synthetic or public-domain/CC, with the source recorded. Delivery corpora are read-only, kept outside the repo and
  resolved by `tests/import/real-delivery.test.ts` through `TEKA_DELIVERIES_ROOT`.

## 4. Core Rules (True Everywhere)

Full model: `docs/66_OBJECT-MODEL.md`. Rules in depth: `docs/67_PHILOSOPHY-AND-PITFALLS.md`.

1. **Identity is content; the path is a location.** A file's identity is what is in it (`ImageDataHash`, PDQ, and artwork
   id `AOSourceInvNo`), never where it sits or what it is called. Renaming and moving must never change identity. No code
   may derive what a file is from its name or folder. One exception: an `other/` folder (`<year>/other/`, `<event>/other/`)
   or a TEKA Other filename (`…_other_NN`) marks a file as Other when its embedded metadata names no work and does not
   mark it as an exhibition view. Embedded works or a view tag always win.
2. **Names are labels.** A name may change at any time, during import or years later, and everything derived from it
   changes with it. That is a normal operation, not a repair.
3. **Derive, don't store.** Before adding a metadata field, ask what it can be computed from. Files stay light: they carry
   identity and what another program or human needs; everything else is derived and cached in the disposable index. Two
   sources of truth for one fact is a bug waiting to happen.
4. **No downstream deduplication.** Unique names are made where names are made. A later stage that invents `_01` suffixes
   hides an upstream defect; it must assert instead.
5. **RAW is never written and never renamed.** The archive copies and exports; it does not edit the artist's originals,
   and assumes nothing about sidecars or catalogs other tools keep next to them. One write exception: DNG accepts
   embedded metadata (`.agents/rules/metadata-and-naming.md`); it is still never renamed as a camera original.
6. **Every file inside an artwork folder is `<artwork-base>_<tier>[_<variant>][_<imageVariant>][_<NN>].<ext>`** (`buildArtworkFilename`).
   Nothing else belongs there; a file that does not match is a defect to surface, not a name to invent. The archive tiers
   are **`master`** (edited, colour-corrected, highest resolution) and **`web`** (compressed, the file that is sent),
   lowercase, never localised. Camera originals stay in the import session's `raw/` folder (D-94).
7. **Nothing visible may be stale.** Each derived value has a strategy: covers and flags on write; counts and "needs a web
   file" on read; thumbnails and hashes eventually. Events mark dirty and one coalescing scheduler drains. Never a full
   recheck per click, never a timer deciding what the user sees. See `docs/68_CHECK-PASS.md`.
8. **Graceful, hierarchy-based fallback.** When something is missing, TEKA uses the next best choice from one fixed,
   tested order, shows it and lets the person change it, but never guesses identity, names, private details or where to
   write. One resolver per concept; no duplicate "next best" logic. Full rule: `docs/67_PHILOSOPHY-AND-PITFALLS.md` §10.

## 5. Whole-App Pitfalls

- **"CV" is ambiguous:** computer vision or curriculum vitae. Decide from context; when context does not settle it,
  **ask**. In written docs, spell out "computer vision".
- **Path as identity:** ids derived from paths look free and break on the first rename. Any new table storing a path must
  also store the content key it can be re-linked by.
- **Filename as identity:** `DSC01234`, `IMG_0001`, `master.jpg` are delivery artefacts; counters repeat across cameras and cards.
- **Cost of content identity:** reading metadata and hashing is not free. Derive through the index and its `(size, mtime)`
  fast path; never hash a whole archive to answer one question.
- **A sidecar is somebody else's data:** never assume its absence, and never break one by renaming what it points at.

## 6. Where the Contract Lives

When two documents disagree, the newest entry in `docs/DECISIONS.md` wins. Where `docs/DECISIONS.md` is silent, the
specific rule in `.agents/rules/` beats general docs. Note any conflict in your summary. Settled decisions are not
re-opened unless the owner asks.

| topic | read |
| :--- | :--- |
| entry point and module map | `docs/00_INDEX.md` |
| design decisions and their reasons | `docs/DECISIONS.md` |
| shot, image, artwork, session | `docs/66_OBJECT-MODEL.md` |
| app-wide rules and the traps behind them | `docs/67_PHILOSOPHY-AND-PITFALLS.md` |
| filesystem, sync clients, in-place writes | `.agents/rules/filesystem-and-sync-safety.md`, `docs/63_SYNC-CLIENT-CONSTRAINTS.md`, `docs/61_WRITE-SAFETY.md` |
| metadata, naming, `teka:` namespace | `.agents/rules/metadata-and-naming.md`, `docs/60_XMP-NAMESPACE-ARCHITECTURE.md` |
| color, derivatives, thumbnails | `.agents/rules/color-and-imaging.md` |
| UI | `.agents/rules/ui-and-design-system.md` |
| where every kind of TEKA data lives | `docs/71_STORAGE-CONTRACT.md` |
| import sessions and RAW handling | `docs/59_IMPORT-SESSIONS-AND-RAW-PROVENANCE.md`, `docs/69_IMPORT-PREPROCESS.md` |
| provenance and its measurements | `docs/64_PROVENANCE-ARCHITECTURE.md`, `docs/65_CALIBRATION-EXPERIMENTS.md` |
| keeping derived state current | `docs/68_CHECK-PASS.md` |
| fields and standards (historical background) | `docs/56_FIELD-MODEL-AND-KEYWORDS.md`, `docs/57_METADATA-CONFORMANCE.md` |

## 7. Architecture & Repository Layout

- **Stack:** Electron + electron-vite + React + TypeScript + Tailwind CSS (npm). Targets: macOS and Linux.
- **Tauri portability:** **all** core business logic stays in `src/core/` and `src/shared/` with **zero imports from
  `electron`**, so the shell can migrate to Tauri v2 (Rust) without rewriting it.
- **UI and color reference:** [storytold/lightcraft](https://github.com/storytold/lightcraft) (photo workflow UX) and
  [storytold/photocraft](https://github.com/storytold/photocraft) (color-managed display rendering). Do not copy
  incompatible code or reverse-engineer commercial apps.

| path or engine | role and constraints |
| :--- | :--- |
| `src/core/`, `src/shared/` | domain logic (Electron-agnostic); types and pure helpers |
| `src/electron/` | thin IPC adapter: main process, `thumb://` protocol, preload IPC |
| `src/renderer/` | React monochromatic 3-pane UI |
| `native/macos/` | optional N-API addon for `SF_DATALESS`, `setiopolicy_np` and `NSFileCoordinator` |
| `tests/`, `scripts/`, `.github/workflows/` | tests, tooling, CI and release workflows |
| `better-sqlite3` | WAL mode; disposable local index and transaction journal, stored strictly outside Google Drive |
| `ExifTool` ≥ 13.64 | persistent `-stay_open` worker, relocatable Perl; dual-layer IPTC/XMP metadata |
| `sharp` ≥ 0.35.5 (bundles libvips ≥ 8.18.3) | color-managed derivatives and thumbnails; pre-edit RAW files use their embedded JPEG previews |
