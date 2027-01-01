# TEKA design decisions log

Design decisions for TEKA with their reasons; a later entry overrides an earlier one. Numbering has gaps.

**D-72 — Drafts are rows in the session DB, written on every card switch, with `synchronous=FULL`.**
Evidence: benchmark — one upsert per transaction costs 1.65 ms p50 / 2.15 ms p95 at 2 000 drafts; NORMAL is faster in the
median (0.016 ms) but its tail (14.7 ms) is worse and it can lose the last commits on power loss. A JSON sidecar rewrites the
whole file per switch, so its cost grows and a crash mid-write can truncate the only copy. Consequence: `session_drafts` +
`session_ingest_state`, 300 ms debounce while typing, flush on switch, on blur and on unmount.

**D-73 — Duplicate detection at import is name-first, and the heavy pass is not built now.**
Evidence: similarity scoring was already falsified for the provenance case and cannot separate "same file, other size"
from "same artwork, other frame" without geometry, which is disabled. Consequence: `canonicalDeliveryStem()` strips
delivery prefixes (`Web_`, `HiRes_`) and size/format suffixes (`_2400px`, `-small`, `_2048`, `_web`) for incoming scans only;
sequence numbers (`Repassage_02`), shot variants (`-detail`) and copy markers are untouched. Undecidable cases go to a
review list, never to a silent merge. Applies to import grouping, **not** to provenance (names are not provenance).

**D-74 — `busy_timeout = 5000` on every connection, and `synchronous=FULL` stays.**
A second writer must wait, not fail instantly. FULL was kept deliberately after measurement (D-72), not by inertia.

**D-75 — "Portfolio" is a per-file XMP destination; order is artwork-level in the DB, never in filenames.**
`teka:Destinations` already exists as a bag; order cannot live there without a second source of truth. Consequence for a
future portfolio: content = destinations, order = DB rows, the export manifest carries the order.

*Superseded for TEKA's Portfolio mode (2026-12-31, owner ruling):* destination/flag marks no longer decide Master
membership — one marked photo must never publish all eligible photos of its work. The Master portfolio includes all
eligible works and photos automatically; the owner leaves out shots or whole works in Portfolio mode (`excludedShots`,
`excludedWorks`); versions only narrow Master; website kit publishing uses its own per-photo Website mark. XMP
destinations remain metadata only for the master.

**D-76 — Undo/redo and back/forward are two stacks with disjoint subjects.**
Undo covers data mutations (metadata, classification, rename/move) as a command log with inverses; back/forward covers view
state only (tab, filter, selection). They never share state, and they are placed differently in the UI so the distinction is
learned by looking. Undo does not cross a vault switch.

**D-77 — Gallery model: N read-only vault connections merged in the query layer; writes go only to the owning vault.**
A federated index and a merged copy both add a second source of truth. The existing vault registry already lists vaults;
what is missing is a multi-vault index, not a new storage model.

**D-78 — Artist identity is a multi-value list; "joint effort" is derived, never a type.**
`AOCreator` is written as an array and IPTC allows repeats; the app must not collapse it on read. `count(creators) > 1` is a
derived filter; person ids stay in the index only.

**D-79 — Untitled works: `<user-word>-(YYYY-MM-DD)-NN`, counter per vault, word configurable with per-work override.**
A bare `untitled` with no date or counter collides and discards the artist's own word.

**D-80 — Windows is out of scope; the app targets macOS and Linux only.**
The `win32` fallback in `platform/index.ts` is an explicit unsupported-platform path that fails safe with a clear message.
Revisit only if distribution changes to include Windows users.

---

## D-81 · Three levels — shot, image, artwork — and names are labels over a stable identity

**Shot** = one frame and all its images (RAW, master, web JPEG); **image** = one file of a shot; **artwork** = every shot of
one work, which is the archive folder. Naming happens at the artwork level only.

Identity is metadata and never moves; the label may change at any time and everything derived from it changes with it. The
stable anchors in the files are `Iptc4xmpExt:AOSourceInvNo` (artwork id, written once) and `xmpMM:OriginalDocumentID`
(UUIDv5 of the source RAW's hash), with `ImageDataHash` + PDQ identifying the pixels. The artwork **title** is the mutable
label, and renaming it must update folder, file names, XMP titles, and the index in one journaled operation — during import
and years afterwards, as a normal action rather than a repair.

*Rules out:* treating a folder name or file name as an identity; deriving what a file is from a `_raw` / `_jpeg` suffix;
making "rename the artwork later" an exception path. Full model: `docs/66_OBJECT-MODEL.md`.

## D-82 · RAW is never renamed as a pre-processing step

A "prep the card" step that renames camera originals was rejected. The app must also be **agnostic** to whatever editing
software or catalog the photographer uses. Renaming a RAW in place breaks sidecar XMP, catalogs and client references, and
sync clients see it as delete + create, producing the very conflict copies naming was meant to avoid.

Order is achieved by TEKA's own records (shot id, pixel hashes, session metadata), not by renaming originals. A staged copy
with TEKA names, if ever wanted, is a **copy** into a new staging area, never a rename of the card.

*Rules out:* any write path that renames or modifies a RAW file; a naming scheme that only works when the artist has not yet
opened the files in another tool.

## D-83 · Terminology: Shot and ArtworkStack. "Stack" means the artwork level, always

`StackCard` becomes **Shot** (one frame and all its images); the artwork level is **ArtworkStack** — the collection of shots
one artwork is visible on, which is the archive folder. "Image Stack" was rejected: it names the contents of a shot, which
would force a second "stack" word for the artwork level.

*Rules out:* "stack" ever meaning a shot; "card" as a domain noun (it is a view); two levels sharing a word.

## D-84 · Identity is content; the path is a location

Session asset ids derived from `sha256(resolved path)` meant a move renamed identity: renaming an artwork folder would orphan
every PDQ fingerprint and provenance link inside it, and any future computer vision index keyed the same way would lose what
it learned. Identity moves to the content already recorded on those rows — `image_data_hash` and PDQ — with the path demoted
to a mutable column the rename updates. Matching is by pixels (PDQ) and lineage (`xmpMM:OriginalDocumentID`), attachment is
by `AOSourceInvNo`, and no name or path is ever consulted to decide what a file is.

*Rules out:* path-derived identity anywhere in provenance or computer vision; an index keyed by filename; treating a rename
as a re-ingest.

## D-85 · No downstream deduplication: unique names are made, not repaired

Two artworks in a vault never share a name, and no stage appends `_01` to hide a duplicate. Carrying the artwork folder as
an export path segment was rejected: every file name already contains the artwork base and the tier token
(`<base>_<tier>[_variant][_NN]`), so a flat export cannot collide. The export stays flat, keeps the names the namer produced,
and `uniqueName()` becomes an assertion that throws.

*Rules out:* silent renaming during export; inventing archive structure to compensate for a defect the naming rule prevents.

## D-86 · An untitled artwork's date is frozen when the artwork is created

The date is the capture date of the earliest shot among the shots of the artwork at the moment it is created. A later import
containing an earlier-dated shot does not rename the artwork. Falls back to the import date when no shot carries a capture
date.

*Rules out:* recomputing a name from newly arrived evidence.

## D-87 · Project stage: testing — architecture beats data preservation

There are no real archives, only test deliveries and throwaway indexes. Renaming XMP properties, database columns, tables,
naming schemes or on-disk layout is allowed whenever it makes the design right: rebuild the index, rewrite the test
archives, discard what is stale.

*Rules out:* migration shims and legacy compatibility layers for data that does not matter. This ends the day real work lives
in a real archive (see `AGENTS.md`).

## D-88 · Derive, don't store

Before adding a metadata field, ask what it can be computed from. Files carry identity, what a human or another program
needs, and nothing that duplicates a derivation; everything else is derived and cached in the disposable index, in exactly
one place.

*Rules out:* metadata bloat "for convenience"; two sources of truth for one fact; storing in a file what the index can
recompute.

## D-89 · "CV" is ambiguous and must be resolved from context

"CV" means either computer vision or curriculum vitae, and both are plausible. Decide from context; **ask when context does
not settle it**. In written documentation, spell out "computer vision".

## D-90 · Tiers: `master`, `web`, `raw` — lowercase, never localised

(Superseded in part by D-94: `raw` is not an archive tier.)

`master` = edited, colour-corrected, the highest resolution TEKA stores, kept in the vault and used for prints and detail
crops; `web` = compressed, fitted for web and portfolio use, the file that is actually sent; `raw` = the untouched camera
original. Lowercase matches the photographic convention and sits beside a lowercase slug.

*Rules out:* `S`/`UExp`/`URaw`, `derivative`, `share image`, `orig`, `ARCHIVE`/`PORTFOLIO`, capitalised or localised tokens,
and any suffix invented at a stage that is not naming.

## D-91 · The cover shot of an ArtworkStack is derived, by category then order

`crop` → `wall` → `view`, never `detail` unless a detail is the only kind present; within the winning category, the first
shot in the stack's manual order. Recomputed whenever the order or the shot kinds change — including immediately after a
drag, before paint. (Amended by D-103.)

*Rules out:* a cover chosen by file time; "detail" winning automatically over a wall shot.

## D-92 · The check pass: verify the visible, drain the dirty

**After any interaction, nothing visible may be stale; everything else converges and its state is visible.** Values are
assigned a strategy — covers and flags on write, counts and "needs a `_web` file" on read, thumbnails and content hashes
eventually. Events mark dirty; a single coalescing scheduler drains, on-write and visible items first, pruning unchanged
values. Correctness against outside edits comes from a size+mtime fingerprint recorded when a value was derived, with a
content hash as the escalation, never from the watcher alone.

**UI correctness is purely event-scheduled** (no timer decides what the user sees), while **completeness may be
time-scheduled**, off-screen and surfaced as a status — otherwise silent watcher drops have no defence. Full design:
`docs/68_CHECK-PASS.md`.

*Rules out:* a full archive recheck per click; polling to refresh what is on screen; storing a derived value and syncing it
with an effect; trusting path-keyed caches after an outside rename.

## D-93 · A share export takes the `_web` file; a pack export takes the master

The share export always uses the shot's `_web` image — the master stays in the vault. The pack export ships the `_master`
file and includes `_web` alongside it when one exists.

*Rules out:* sending a 300 MB master to a curator because it happened to be the largest file in the folder.

## D-94 · A camera original never enters the archive

Copying every RAW into `<artwork>_raw/`, renamed to the artwork base, duplicated the untouched copy the import session
already keeps: one file, two names, and the second one renamed, contradicting D-82.

**The rule.** A camera original lives in exactly one place: the import session's `raw/` folder, under the name the camera
gave it, untouched. TEKA does not rename it, copy it into the archive, or write metadata into it. The artwork folder holds
what TEKA produces: `_master/` and the flat `_web` image.

- `raw` is **not a tier**. `TIER_TOKENS = { master, web }`.
- The plan filters `raw` and `sidecar` files out of every archive operation. A card with nothing else produces no
  operations and a warning: *"only camera originals, nothing to archive"*.
- The scanner no longer folds `_raw/` child folders onto their parent. A camera original that an artist drops into an
  artwork folder by hand still joins its shot by base stem.
- Provenance is unaffected: the session record carries the original's path and hash.

## D-95 · `imports/` lives inside the vault

The import root was previously beside the vault so RAW deliveries stayed out of Google Drive. It now lives inside the vault,
accepting the space cost: the originals are the only copy that exists, so they belong inside the thing that gets backed up.

One folder, `<vault>/imports/`, beside the year folders, one subfolder per import. The scanner treats `imports/` as reserved
and never polls it as archive content. The sync warning now fires only for a root moved out to some other cloud-synced
folder.

## D-96 · The import pre-process: originals first, context once

A card leaves the camera days or weeks before the edit is finished, and the shoot's context — studio or exhibition, venue,
photographer, title — is known when the card is in hand. The pre-process, offered on the same Import button and using the
same describe fields, creates `imports/import_<venue-or-studio>_<title>_<YYYY-MM-DD>/` with `raw/` and `edited/`, copies the
card's originals into `raw/` untouched, and writes the typed context to `import.json`.

When the edit is finished, the artist exports into `edited/`, clicks Import and selects that folder. TEKA finds
`import.json`, fills the describe stage from it and skips asking. Detection is by file presence, never by folder name.

`raw/` is never written to. The import folder is named once and never renamed. Nothing deletes it after ingest. Uniqueness
is settled at creation (`…_02`). Details: `docs/69_IMPORT-PREPROCESS.md`.

## D-97 · A session holds exactly `raw/` and `edited/`

```
<vault>/imports/<session>/
├── raw/        camera originals, never written to
├── edited/     the artist's exports — what ingest reads
├── session.json
└── import-report.json
```

No `work/` or `meta/` level. Session ingest staging is scratch and lives in the cache directory, not in a folder the artist
is meant to understand. `processedDir` is renamed `editedDir` everywhere.

## D-98 · The copy is announced, and the card is kept until the edit is finished

After a verified copy into `imports/<session>/raw/`, TEKA says: the copy finished, here is the path, and **keep the raw
files on the SD card until the editing process is complete**. It never says the card can be wiped: such a claim would have
to be earned on every run, including one where verification failed, while advice to keep the card fails in the safe
direction.

## D-99 · An untitled work is dated by the shutter, not by the import

The date in `untitled-(YYYY-MM-DD)-NN` is the earliest capture date among the arriving shots, falling back to the import
date only when nothing carries one. It is decided once, when the folder is created. The source scan reads
`DateTimeOriginal -> CreateDate -> MediaCreateDate` for each shot.

## D-100 · A session asset is identified by its bytes

A path-derived asset id orphaned `provenance_link` rows on rename. The id is now the first 22 hex characters of
`sha256(content)` plus a two-digit ordinal, so identical bytes arriving twice in one delivery stay two distinct assets.
Cost: one full read per placed file at import time, accepted because the file has just been copied.

## D-101 · An artwork rename is planned before it is executed

`planArtworkRename` computes every move a rename implies — the folder, its `_master` child folder, every file whose name
carries the artwork base — and refuses the whole thing on a collision. A file named after the artwork swaps its base and
keeps tier, variant, sequence and extension; a file that does not carry the base is left alone, because renaming it would be
TEKA editing something it did not create. Execution is journaled, ordered files → child folders → folder.

## D-102 · A rename rewrites the embedded title, in the work's files and in the show's views

Folder and file names carry the title, and so does `dc:Title` (with its IPTC mirror). Renaming only the names would leave
every file claiming the old title. So the rename:

1. renames the files inside their existing directories, in one journaled transaction;
2. moves the `_master` child folder and the artwork folder atomically;
3. writes the new title into every writable file of the work and into the exhibition views that reference it, in a second
   transaction addressed to the final paths.

The rewrite is keyed on the inventory number, never on the folder name. Pixels, `xmpMM:OriginalDocumentID` and the inventory
number are untouched. Renaming is an explicit action in the Details panel: a folder must not be renamed because focus left a
text field.

## D-103 · An artist's manual order beats the cover category (amends D-91)

If the artist re-orders a detail picture to be the cover, the app allows it. The category rules apply to **automatic** cover
selection only; an explicit human decision always wins. The app must never *guess* a detail cover on its own.

## D-104 · `untitled` never auto-links to an existing untitled artwork

Auto-linking happens only when the artist explicitly picked a candidate. Two untitled works stay two artworks until the
artist titles one — recoverable — whereas linking them shares one inventory number between two folders, and a later rename
retitles both. A fuller architecture for untitled works is still open.

## D-105 · No second instance of the app

The app takes Electron's `requestSingleInstanceLock`; a second launch focuses the first window and exits. Two processes
writing one archive, while racing a sync client over it, is not a supported mode.

## D-106 · `AOCreator` is plural end to end

`creators: string[]` runs through types, reader, dual-layer write plan, Details and CSV. A single-element round trip would
destroy co-author credit on save: silent, irreversible attribution loss.

## D-107 · A show folder is not an artwork

The rename action takes an artwork inventory number and refuses anything else. An exhibition or other event folder has its
own rules: a show is a composition of works, not a work.

## D-108 · The folder name is the artwork name

The folder name and the artwork name must always agree; a title field that never renames was rejected. The decision to be
served eventually is that typing a title in Details is the same act as renaming the folder. Until then the rename is an
explicit action. (See D-139.)

## D-109 · Automatic rename is accepted, sequenced last

Before building it, establish why other tools in this class do not rename a folder from a title edit, in case there is a
reason that should change the decision. (This gate was later waived by D-139.)

## D-110 · An artwork is a collection; the folder is its box

An artwork is the collection of files that show it, so it gets one folder, named after the artwork. All its files carry the
identical base name, the **archival spelling of the title plus the size**; only the suffix (`_master`, `_web`, variant,
sequence, extension) differs, marking what kind of data the file carries. A file named differently is either not part of the
work or a hand-placed original the app must not rename.

## D-111 · Rename confirmation is proportional

A small, local rename just happens and shows *Renamed — Undo*. Anything with reach — exhibition views touched, many
megabytes rewritten, a name collision, a possible cloud-only file, a very recent rename — shows the diff sheet first. A sheet
for every rename would teach the artist to click through it.

## D-112 · If a folder and its title disagree, TEKA offers to rename the folder back

When an artwork folder was renamed outside TEKA, TEKA notifies the user and offers to rename it back to match the title,
keyed on the inventory number. Embedded metadata is what makes such repairs possible without guessing.

## D-113 · No information outside the vault; no derived state inside it

- **Information** — anything unique or durable: metadata journal, session drafts, vault identity, vocabulary, the artist's
  choices — lives **inside the vault as human-readable files**.
- **Derived state** — anything rebuildable from the vault's files: index, thumbnails, caches — lives **outside**, in app
  data, keyed by the vault's ID.

Durable append-only state is one small file per subject, never a directory of segments; the index rebuild must be provable
(delete → rescan → identical conclusions). Placement of profile and app preferences is a separate question. See
`docs/71_STORAGE-CONTRACT.md`, and D-148 for an exception.

## D-120 · Default artwork type is one optional value

A single value that may be empty, including when setting up a new profile. No legacy migration.

## D-121 · Settings is a proper window panel

## D-122 · The gallery (multi-vault) variant is parked

It is not part of current development.

## D-123 · Literal-title handling for untitled works and multi-vault support are deferred

## D-124 · Artwork page layout

One canonical shot list per artwork (grouped by shot, kind badges raw/edited/delivered, identity block on top), with no
repeated sections. A two-tab Work/Files layout remains a possible later expansion.

## D-125 · Drag reorder on Artwork and Event pages; event–artwork model

Reorder exists on both pages, starting with shot order inside an artwork. The Event page shows first the gallery-space view
shots (classified as `view` at import), then an **Artworks** subsection with thumbnails of all artworks in the event. An
Event carries an explicit, visible and editable list of its artworks: those typed as visible in its `view` shots, plus any
the user adds manually. A manually added artwork that is visible on no `view` shot is marked in orange.

## D-126 · History: navigation back/forward first, undo/redo later, never combined

Both browser-like navigation history (pure UI state) and undo/redo of changes are wanted; one combined history is rejected.
The undo design must be examined together with the write-verify guarantees of the single journaled metadata write path.
Filesystem moves keep their own confirmed, verified path.

## D-127 · Splitting a card into separate shots

Planned as: a tested model, a session DB column with persistence, resume/scan wiring, a keyboard-first split button, and
verification coverage.

## D-128 · Agent-first as a general app-wide rule

The app should be easy to operate by agents: core logic is engine-reachable, UI-only logic is avoided, refusals are
machine-readable and state is inspectable. A command-line interface is preferred over MCP. Exposing this is additive, not a
rebuild. The working guards are in `AGENTS.md`.

## D-129 · Shot stacking is rebuilt, not patched

Automatic stacking is one of the most important features and has to be very stable, so it is rebuilt from the ground up
rather than fixed surgically. The acceptance dataset is a real-world delivery with `hr_`/`web_` and re-edit variants, kept
outside the repository.

## D-130 · Photographer naming conventions are learned, not hardcoded

Every photographer has their own convention, and one folder can mix several (e.g. "Repassaga" for "Repassage"). The app
needs a way to learn patterns, ideally per photographer, and **must work without AI agents**. Context the user already
provides (venue, host gallery, artist, event title) can be filtered out of filenames as known, leaving the remainder to be
analysed for tier evidence.

For fairs, the venue name is the title: when Event type = Fair, the title prefills as `<venue> <year>` (year only if not
already in the venue string). The import form has a **host gallery** field, allowing several for a fair.

## D-131 · Re-edit variants

A re-edit (for example a fixed shadow) produces a second file of the same shot that is not a quality-tier variant. It is
added as a new Shot and the artist marks the old one **retired**. Until then it is treated as a different shot; near-identical
but textually distinct files are flagged for the artist, never silently merged or split.

## D-132 · Quality measurement: pixels, then file size

After content verification confirms two files are the same image, file size is a legitimate quality signal alongside
resolution. Caveats: metadata adds weight, so size compares best on same-format pairs, and chroma subsampling (4:2:0 vs
4:4:4) can invert size at equal dimensions. Content check first, then pixels, then size breaks ties; filename hints are only
proposals.

## D-133 · Import behaviour

- A re-edit of a master wins as the archive master; a re-edit of a web file replaces only the web variant. A re-edit is
  imported as a new shot, and the artist marks the replaced one retired. Retired shots are hidden from the main grid and
  shown greyed out at the end of the shot grid.
- Image files that seem unrelated are always imported, flagged, with the reason (for example another camera, or a
  screenshot).
- Host galleries are stored as one bag property (`teka:HostGalleries`); the field is optional and shown only for fairs.
- The resume banner also appears in the Browse shell, only for `awaiting-edits` sessions.

## D-134 · Cleanup of `edited/` is an explicit prompt

After commit, a button offers to delete only the TEKA-made copies in `edited/`, never `raw/`, never the source. The default
is to keep.

## D-135 · Defaults for untitled works and credit fields

The default untitled word is "untitled" (editable in the profile). "Photographer (camera)" and "Credit line (as published)"
remain separate fields with tooltips.

## D-138 · Caption is per shot

A caption says what is visible in that frame, so it belongs to the shot — artwork shot or view — and is never multiplied
across the artworks a view shows. `Caption Note` stays on every shot in Import and is editable per shot in Details.
Artwork-level notes are a separate future feature, stored per artwork.

## D-139 · Renames are owned by the archive; external links are warned about and undoable

- `Save Metadata` renames `shotVariant` filenames immediately, and renames the artwork folder and files when title or
  dimensions change, with D-111 proportional confirmation.
- Editing an artwork's `year` moves its folder into the new `YYYY/` directory. External links are not a design constraint:
  renames are expected early, to correct mistakes.
- Any edit that would break a link the artist already made shows a plain-language notice before applying, using placed
  images in InDesign and Photoshop as the reference cases.
- Undo remains available for a renaming save. A large undo no longer asks first; it runs and says so (D-170).
- A visible change history, where clicking an entry returns the archive to that point, is desired but not scheduled.

## D-140 · `{year}` in the default copyright resolves artwork-first

Artwork creation year → event opening year for views → photo EXIF capture year → today. A 2023 painting imported in 2026
must not be stamped 2026.

## D-141 · First run asks for the Artist Name only

`Display Name` defaults to "TEKA" and stays editable in Settings. The two never collide in People or in credits.

## D-142 · People pins "Me" now; the contacts store waits for its own specification

## D-143 · Languages use standard codes; everything typed at Import is editable later

A curated BCP-47 list lets the second title write standard `XMP-dc:Title-<lang>`. That title is visible and editable in the
right panel while browsing. In general, every value entered during Import can be changed later in the right-hand panel.

## D-144 · `Rescan` leaves the top bar but stays reachable

It appears inline in the "not watching" banner and as "Rescan archive" in Settings → Diagnostics. The degraded-watcher
escape hatch is required (`docs/68_CHECK-PASS.md`).

## D-145 · Grid zoom and interface scale are separate

`Ctrl+=` / `Ctrl+-` change grid thumbnail size and `Ctrl+0` resets to 4 columns; whole-window page zoom is disabled on those
keys. A persisted **Interface scale** setting scales the whole UI.

## D-146 · Actions on leftover images in Review wait for a viewer

Deciding what to do with a leftover image needs sight of it: zoom, native resolution and file name. The actions (split into
its own shot, swap master, include in this shot, leave out) wait for the shot viewer of D-147, which should also let the
user preview the original file names before importing.

## D-147 · A shot's images open in a pop-out, from a hover button

Each shot card has a hover button with a stack-of-images icon and the tooltip *"Show all images in this Shot"*. It opens a
pop-out covering most of the screen, showing all images of the shot with an indicator on the cover image. Dragging an image
to the left makes it the cover. The line under a shot counts **images**, not shots.

## D-148 · Metadata journal and undo history live in local `ops.sqlite` (exception to D-113)

- The journal moves from `<vault>/.teka/journal/` into `<app data>/teka/archives/<vaultId>/ops.sqlite` (`journal_entries`,
  `journal_checkpoints` and `ops_meta`, beside `batch_tx` and `tx_ops`), outside the synced vault so one machine's undo
  history never syncs or collides over Google Drive.
- TEKA no longer writes journal files inside the vault.
- On first open of a vault that still has `.teka/journal/metadata-journal.jsonl` and an empty `ops.sqlite` journal, valid
  entries are imported once; the legacy file is left untouched.
- A damaged or unavailable journal must not stop transaction recovery.

## D-149 · npm overrides keep vulnerable transitive build helpers on patched majors

`electron-builder` 26 pulls vulnerable transitive `tar` 7, `minimatch` 9/10/11 and `semver` 7 through
`app-builder-lib`, `@electron/universal` and `@electron/rebuild` → `node-gyp` 12; no safe in-range update exists
(Dependabot update runs failed because the only paths downgraded or pinned older tooling). `package.json` overrides
force `tar` 8.2.1, `minimatch` 11.0.23, `semver` 7.8.6 and `node-gyp` 13.2.0 (whose own dependency is `tar` 8). The keys
are bounded (`tar@7`, `minimatch@>=9 <11`, `semver@7`, `node-gyp@12`) so they stop applying once upstream declares the
newer majors. Remove an override only when a stable `electron-builder` / `@electron/rebuild` accepts that version, and
only after a clean `npm ci`, the full gate and a package build pass — a warm cache can hide a `tar` extraction break.

## D-150 · In-app updates: Linux AppImage updates in place, unsigned macOS opens Releases

> Feed lookup and download-page behaviour are superseded by D-161: the releases list is searched per operating system
> (not `releases/latest`), and download-page mode opens the chosen DMG.

- `electron-updater` 6.8.11 is pinned and loaded only from `src/electron/appimage-updater.ts`. It uses the GitHub
  release feed in `andszwabe/teka` (`electron-builder.yml` publish config), `allowPrerelease=false`,
  `allowDowngrade=false`, `autoDownload=false`, `autoInstallOnAppQuit=false`, and differential download disabled.
- A packaged Linux AppImage updates in place: check → download (progress) → explicit restart confirmation.
  In-place mode requires the AppImage runtime's `APPIMAGE` path, `APPDIR`, and `process.execPath` inside `APPDIR`, so
  an inherited `APPIMAGE` variable from another AppImage never becomes an install target. A folder TEKA cannot write
  to is refused; the AppImage is hard-linked (or copied) to `.teka-backup` before quitting, archive handles close and
  in-flight non-update IPC drains (2 s) before install; failures restore the backup. A healthy next start removes a
  leftover backup.
- Startup checks run once 10 s after the window loads, only in supported packaged builds and when the
  `checkForUpdatesOnStartup` setting is on (default true); startup errors stay silent, manual checks show errors.
  Dev builds, debs and unpacked builds report that updates are not available.
- macOS is unsigned (no paid Developer ID): `mode=download-page` uses the GitHub latest-release API to compare
  strict `x.y.z` versions and open the Releases page; it never downloads or installs a dmg. Architecture matching
  selects an `arm64` dmg for Apple Silicon (arm64-only releases today).
- Release pipeline: release workflows build and run `scripts/verify-update.mjs` (real self-update from an older
  0.1.99 build through a local feed, plus wrong-hash, 404 and server-down negatives). On version tags, the Linux
  workflow uploads the AppImage then `latest-linux.yml` last to a **draft** GitHub Release and never publishes it
  automatically; the macOS workflow attaches its arm64 dmg to the same draft. Published releases are refused by Linux
  packaging. Asset names now include the version (D-157).

## D-151 · macOS in-app updates use project-signed Squirrel with two pinned certificates

> The release pipeline, feed selection, `enable_mac_updates` default and publish gate described here are superseded by
> D-161. The signing and runtime model still stands.

Supersedes the unsigned/manual macOS behaviour in D-150. Linux AppImage updates in D-150 are unchanged.

- **Signing model (no Apple Developer ID):** `electron-builder.yml` leaves `mac.identity: null` and
  `mac.hardenedRuntime: false`, and builds `arm64` `.dmg` and `.zip` with versioned names (D-157:
  `TEKA-<version>-arm64.dmg`, `TEKA-<version>-arm64.zip`). Release signing runs post-build via
  `scripts/macos/sign-app.sh` using self-signed 20-year
  RSA-3072 code-signing certificates generated outside the repository with `scripts/macos/new-signing-cert.sh A|B <outdir>`
  (password via `MAC_P12_PASSWORD`, output files mode `600`). There is no Apple fee and no notarisation.
- **Dual-pinned designated requirement:** `packaging/macos-signing.json` pins uppercase SHA-1 fingerprints for an
  `active` and a `spare` certificate (`A` and `B`, kept distinct). `scripts/macos/sign-app.sh` embeds a designated
  requirement of `identifier "io.github.andszwabe.teka" and (certificate leaf = H"<active>" or certificate leaf = H"<spare>")`
  and verifies both signature and embedded pins. Only the `active` certificate is used in CI; the `spare` stays offline.
- **Certificate custody and rotation:** GitHub environment `macos-signing` holds `MAC_SIGN_P12_BASE64` and
  `MAC_SIGN_P12_PASSWORD`. Losing both certificates and their backups requires users to reinstall. To rotate, generate
  `C`, update `packaging/macos-signing.json` to `active=B`, `spare=C`, replace the environment secrets with `B`, and
  ship a release signed by `B` — existing clients pinning `(A, B)` accept it and move onto `(B, C)`.
- **Security trade-off:** compromised GitHub Actions environment secrets could sign an update accepted by installed
  clients; replacing the active certificate via the rotation above is the incident response.
- **First install and migration:** because builds are not Apple-notarised, the first launch on macOS Sequoia (15) and
  later still needs **Open Anyway** (via right-click → **Open** or **System Settings → Privacy & Security**). Existing
  ad-hoc signed `v0.2.0` users need one manual install of the first project-signed build before automatic updates apply.
- **Runtime gate and Squirrel behaviour:** `Contents/Resources/mac-updates-enabled` is written only when the manual
  workflow input `enable_mac_updates` is `true`. In `src/electron/update-service.ts`, `resolveUpdateMode` enables
  `in-place` mode on macOS only for packaged `arm64` builds carrying that marker where the `.app` bundle and its parent
  directory are writable and the path is not under `/AppTranslocation/` or `/Volumes/`; otherwise it falls back to
  `download-page`. `src/electron/mac-updater.ts` configures `MacUpdater` with `autoDownload=false`,
  `autoInstallOnAppQuit=true`, `allowPrerelease=false`, `allowDowngrade=false`, and `disableDifferentialDownload=true`.
  `downloadUpdate` resolves only after Electron's native `autoUpdater` emits `update-downloaded` (proof that
  Squirrel.Mac validated the signature). Normal quit installs a downloaded update; **Restart to update** installs
  immediately; errors expose **Open Releases page**.
- **Release pipeline:** `.github/workflows/release-macos.yml` is manual (`workflow_dispatch`) and split into three
  stages:
  1. reusable `.github/workflows/build-test-mac.yml` (no secrets) is called up to three times: `build_test_1` on
     `macos-26`, `build_test_2` on `macos-15` only if the first result is `cancelled`, `build_test_3` on
     `macos-26` only if the second is also `cancelled`; real test failures stop the chain. Each attempt asserts
     `uname -m` is `arm64`, checks tag/version match, runs `typecheck`, `lint`, `test`, builds the unsigned
     `TEKA-<version>-arm64.zip`, runs CDP visual smoke (`scripts/verify-visual.mjs`) and
     `scripts/verify-update-mac.mjs` (real Squirrel self-update e2e with throwaway self-signed certs on a loopback
     feed covering A→A restart install, A→B spare quit install, unknown-cert rejection, tampered-app rejection and
     wrong-SHA-512 rejection).
  2. `sign` (`environment: macos-signing`, gated on `refs/tags/v*` in `andszwabe/teka`, needs at least one
     successful build attempt, runs on `macos-26-intel` by default): no `npm ci`, no build and never launches the
     app; imports the cert into a temporary keychain, runs `sign-app.sh`, packages `.dmg`/`.zip`, writes
     `latest-mac.yml`, and deletes the keychain and `.p12`.
  3. `upload-draft` (the only job with `contents: write`; explicit `!cancelled() && needs.sign.result == 'success'`
     plus tag/repo guard): uploads `TEKA-<version>-arm64.dmg`, `TEKA-<version>-arm64.zip`, and `latest-mac.yml` last to the draft
     release; never publishes.
- **Linux and publish gate:** `.github/workflows/release-linux.yml` is unchanged apart from updated release notes.
  `.github/workflows/publish-release.yml` (manual, `andszwabe/teka` only) confirms the release is a draft and verifies
  all five assets (`TEKA-<version>-x86_64.AppImage`, `latest-linux.yml`, `TEKA-<version>-arm64.dmg`,
  `TEKA-<version>-arm64.zip`, `latest-mac.yml`), non-empty `.dmg`, version, size and SHA-512 before running
  `gh release edit --draft=false --latest`.

## D-152 · Snapshot `ops.sqlite` before schema upgrades

- Before upgrading an existing `ops.sqlite` (D-148) from a supported older `user_version`, `src/core/db/ops-db.ts`
  takes a consistent sibling snapshot outside any transaction using SQLite `VACUUM INTO`.
- Backup naming is `ops.sqlite.pre-v<N>.bak` (then `ops.sqlite.pre-v<N>-2.bak`, `-3`, …), where `<N>` is the source
  schema version. Existing backups are never overwritten or deleted.
- If creating the snapshot fails, open/upgrade aborts with a plain error (leaving the database unmodified) rather
  than treating the failure as database corruption.
- Fresh databases (no existing schema to upgrade) skip the backup. The disposable `index.sqlite` is excluded from
  this rule because it can be rebuilt from embedded file metadata.

---
## D-153 · Use an isolated Intel runner for macOS signing by default

- Root cause of the repeated `v0.2.1` release failures: GitHub never assigned a hosted arm64 runner to the isolated `sign` job (`runner_id=0`); the job was cancelled after 15 minutes with annotation "The job was not acquired by Runner of type hosted even after multiple attempts" while `build-test` had succeeded. Re-running the workflow rejoined the same queue and produced another failed-run email.
- `.github/workflows/release-macos.yml` now accepts a constrained `sign_runner` dispatch choice (`macos-26-intel` default, `macos-15-intel` fallback). `sign` runs on `${{ inputs.sign_runner || 'macos-26-intel' }}`; `build-test` remains on an arm64 macOS runner because it compiles and launches the arm64 app. The signing job still runs no `npm ci`, build or app launch, and keeps `environment: macos-signing` with `contents: read`.
- Before signing, the signing job verifies the main executable is a thin `arm64` binary with `lipo -archs`; after signing, `sign-app.sh` verifies every architecture with `codesign --verify --deep --strict --all-architectures`. Signing an arm64 app on an Intel runner is supported by `codesign`; the app is never executed there.
- Fallback procedure: if GitHub reports the runner was not acquired, do not repeatedly re-run the same failed job; wait or dispatch once on the same tag with `sign_runner=macos-15-intel`. Intel runner images are announced to retire in 2027; revisit the runner choice before then.
- Verification: architecture tests guard the input options/default, runner expression, runner separation, secret isolation, `lipo` arm64 check, and all-architecture signature verification. A real arm64 Squirrel update using an Intel-signed app remains the acceptance test on the next release before publishing.

## D-154 · Retry cancelled arm64 macOS builds in-run on a second arm64 image

- Follow-up inspection found D-153 was incomplete: the first two `v0.2.1` failures were `build-test` queue cancellations on `macos-15` (`runner_id=0`), not `sign` failures. The build job needs arm64 because it compiles/loads the arm64 native addon, runs arm64 relocatable Perl, builds the arm64 app, and runs the CDP + Squirrel e2e against it. No other email failure is newer than 16:54 UTC; the six unread `v0.2.1` notifications are all pre-fix attempts.
- `.github/workflows/build-test-mac.yml` is now a reusable `workflow_call` workflow with all checks unchanged, an early `uname -m` arm64 assertion, no secrets, and one artifact. `.github/workflows/release-macos.yml` calls it in up to three sequential jobs: `build_test_1` on `macos-26`, `build_test_2` on `macos-15` (also arm64) only if the first result is `cancelled`, and `build_test_3` on `macos-26` only if the second is also `cancelled`. Real test failures do not fall through.
- `sign` runs only when at least one build attempt has result `success` and keeps the isolated Intel runner default; `upload-draft` still depends on `sign`. If all three arm64 attempts are queue-cancelled, nothing is signed or uploaded; rerun later with `gh run rerun <id> --failed` or dispatch again. A run can still show a cancelled attempt and send a failure email even when a later attempt published; check the release itself. Do not mute notifications. Only dedicated/paid arm64 hardware removes the GitHub capacity dependency.
- Verification: architecture tests guard the fallback conditions, arm64-only labels, no-`continue-on-error`, secret isolation and the sign-success condition. A non-publishing `dev` dispatch proves only the `macos-26` build/test path; the `macos-15` fallback requires a queue cancellation and `macos-26-intel` signing requires a tag, so verify both on the next tag run before publishing. A true queue miss cannot be forced on demand.

## D-155 · Move macOS release runners to macOS 26, keep macOS 15 only as fallback

- The owner challenged the macOS 15 default as outdated. Sonnet consult (`claude-sonnet-5-6`, 80%) agreed: macOS 15 Sequoia still gets security fixes and GitHub does not begin deprecating its image until 2027-08-02 (retirement 2027-11-29), but it is two major versions behind macOS 27 and older than GitHub's current `macos-latest` (macOS 26). macOS 26 Tahoe is the supported mainstream choice; `macos-26` is arm64 and `macos-26-intel` provides the latest Intel image. macOS 27 is available on GitHub only as the arm64-only `xcode-27` image, so it is kept out of the release path for now (no Intel variant).
- Defaults are now: `build_test_1` on `macos-26`, fallback `build_test_2` on `macos-15`, final `build_test_3` on `macos-26` (only on cancellation); signing default `macos-26-intel`, options `[macos-26-intel, macos-15-intel]` (arm64 `macos-15` removed from signing choices). Conditions, arm64 guard, secret isolation, all-architecture checks and tests are unchanged except exact-label guards.
- Verification before relying on it: a real non-publishing `dev` dispatch proves the native addon, relocatable Perl, CDP smoke and Squirrel e2e on `macos-26`; signing on `macos-26-intel`, the `macos-15` fallback and the draft upload only prove on the next tag run before publishing. Check the app/addon/Perl minimum OS (`vtool -show-build`) against the previous release. Revisit by mid-2027 when macOS 15 Intel retires; macOS 27 will need a replacement Intel signing approach or a different signing setup.

## D-156 · Explicit upload guard and cancellation-safe retries

> The `!cancelled()` retry-condition wording below is superseded by D-161: downstream retry, sign and upload jobs use
> `always()`, so a queue-capacity cancellation does not skip them. A manually cancelled run may therefore still evaluate
> the retry conditions. Real failures never retry.

- Review found an implicit `success()` on `upload-draft` would skip the draft upload when fallback build attempts were skipped (skips propagate through the needs graph); fixed with explicit `if: ${{ !cancelled() && needs.sign.result == 'success' && ... }}` and a test.
- Replaced `always()` with `!cancelled()` on `build_test_2`, `build_test_3` and `sign` so manually cancelling a run cannot start a retry or sign from an earlier success; job-level queue timeouts still count as `cancelled` (a hung 90-minute build could trigger one retry; safe, just slower).

## D-157 · Versioned release asset names

- The owner asked for release files to carry the version. Binary assets are now named
  `TEKA-<version>-arm64.dmg`, `TEKA-<version>-arm64.zip`, and `TEKA-<version>-x86_64.AppImage` through
  `electron-builder.yml` (`${version}`), `scripts/macos/package.sh` (version argument),
  `scripts/macos/write-latest-mac.mjs`, and the Linux/macOS/publish workflows. Update metadata keeps the stable
  names `latest-linux.yml` and `latest-mac.yml`, and lists the versioned file in `path`/`files[].url`.
- `scripts/verify-update.mjs` now asserts the new AppImage and metadata names, serves the versioned download in the
  local feed, and runs the positive case across the versioned rename (`TEKA-<old>-x86_64.AppImage` →
  `TEKA-<new>-x86_64.AppImage`); `scripts/verify-update-mac.mjs` builds its local zip with the versioned name.
- README download links point at the latest release page instead of `/releases/latest/download/<fixed-name>`,
  because a versioned asset name changes with every release. Architecture tests lock the versioned names, the
  publish gate and the README links.

## D-158 · Versioning: sub-version is the third number and publishing is stable-only

- TEKA versions are `n.n.NN`. "Cut the next sub-version" means increase the last number by one (`0.2.2` → `0.2.3`;
  `0.2.9` → `0.2.10`). The capitals mark which number changes, not two digits: never write `0.2.03` (semver forbids
  leading zeros and the updater rejects it). Change the first or second number only when the owner explicitly asks.
- `.github/workflows/publish-release.yml` now accepts only stable `vX.Y.Z` tags (`^v[0-9]+\.[0-9]+\.[0-9]+$`) and
  refuses pre-release suffixes such as `vX.Y.Z-exp.N`, so an experimental pre-release can never be promoted to GitHub
  `latest` by mistake. Experimental builds will use a future separate workflow.
- Locked in `tests/architecture/update-release-config.test.ts` and recorded in `AGENTS.md` §2.

## D-159 · Quiet update notice and opt-in automatic updates

Extends D-150 and D-151. The manual update flow and release/runner decisions are unchanged.

- **Quiet top-bar notice:** the full-width `UpdateBanner` is removed. `UpdateNotice` sits in the top bar between
  the search field and the utility actions (left-aligned, content-width), shown only in Browse. State map:
  - `available`: `Update to vX.Y.Z` (click downloads in place, or opens Releases in `download-page` mode).
  - `downloading`: plain text `Downloading vX.Y.Z… N%` (no button).
  - `ready` with `installsOnQuit`: `Update will install on restart` (opens Settings; never installs from the notice).
  - `ready` otherwise: `Restart to update` (opens Settings confirmation).
  - `installing`: plain text `Installing update…`.
  - `error` with a version: `Update failed` (opens Settings).
  - `unsupported`, errors without a version, and quiet phases hide the notice.
  - A polite screen-reader status region announces state changes without announcing every percentage tick.
- **Setting and startup behaviour:** `installUpdatesAutomatically` (default `false`) is added to `AppSettings` and
  normalised in archive settings. The 10 s startup check runs when either `checkForUpdatesOnStartup` or
  `installUpdatesAutomatically` is on; auto forces the check and immediately starts downloading an available
  **in-place** update. An automatic download failure dispatches `download-abandoned` back to `available` silently;
  manual failures still show the error. Saving settings notifies `UpdateService.settingsChanged(auto)` (not awaited):
  turning auto on while an update is `available` starts the download; turning it off does not cancel a running
  download.
- **macOS install on quit:** keeps `electron-updater` `autoInstallOnAppQuit=true`. Squirrel installs a downloaded
  update on ordinary quit (manual Restart is unchanged). Turning auto off cannot take back a Squirrel-staged macOS
  update.
- **Linux install on quit:** TEKA-owned. After a verified download (`electron-updater` returns the file path after its
  sha512 check), the file is copied beside the app as `<appImage>.teka-staged` (executable, `fsync`), and
  `installsOnQuit` is set only if staging succeeds; otherwise TEKA falls back to offering manual Restart. On quit, TEKA
  waits up to 2 s for idle, skipping install and quitting normally if busy; then blocks new calls, closes the archive,
  creates the existing `.teka-backup`, and swaps: for a versioned `TEKA-<old>-x86_64.AppImage`, rename the staged file
  to `TEKA-<new>-x86_64.AppImage` and atomically replace the old path with a temporary symlink to the new basename; for
  a custom name, replace it directly by atomic rename. TEKA then quits without relaunching and releases the instance
  lock. Any failure restores the backup and still quits. The next start cleans stale `.teka-staged`, `.teka-link`, and
  backup files, never removing the only usable app copy. Turning auto off while `ready` on Linux clears
  `installsOnQuit` and deletes the staged copy; turning it back on re-stages it. Manual `install()` clears staged files
  and keeps the existing restore semantics.
- **Tests:** unit tests (`update-core`, `update-service`, `update-settings`, `update-ipc`, and `install-on-quit.test.ts`)
  use real temp directories. `scripts/verify-update.mjs` scenario 5/5 ticks the setting, waits for the notice with zero
  manual clicks, closes the window without relaunching, asserts the old path becomes a symlink to the new versioned
  file, relaunches through the symlink, and asserts `APPIMAGE` resolves to the real file and leftovers are cleaned.
  `scripts/verify-update-mac.mjs` scenario 6 covers automatic download and ordinary-quit Squirrel install.

## D-160 · Experimental update channel: separate pre-release workflow, dual-feed selection

Future design, **not implemented** (no setting, no channel API, and no workflow yet). Estimated ~3 slices later, with
medium risk mostly in release workflows and two-feed selection.

- Use an `experimental` branch and tags `vX.Y.Z-exp.N` published as GitHub **pre-releases**, never "latest". A
  separate manual workflow reuses the existing build, signing, and e2e jobs; D-158's stable-only publish guard already
  prevents promoting an `-exp` tag.
- Add a Settings choice: **Stable / Experimental**. Stable clients continue using GitHub's latest stable release
  (pre-releases excluded).
- An `exp` client using `electron-updater`'s channel matching would see only `exp` tags and miss stable releases. TEKA
  must check both feeds and pick the higher version (`0.2.4` outranks `0.2.4-exp.N`). Setting `channel` silently
  enables downgrades in `electron-updater`, so reset `allowDowngrade=false` afterwards.
- Switching back to Stable keeps the current build until a newer stable release exists; automatic downgrade is unsafe
  because the database may already have been upgraded.
- No schema fields or UI are added now.

## D-161 · Release-only builds, immutable tags, and runner capacity policy

> The "no separate unsigned test build" rule is amended by D-171: the owner's own Linux machine may run local test builds.

### Releases

- **Owner rule (2026-12-27):** build or package only on the owner's call, for a real release (testing or production),
  never per slice or push. There is no separate unsigned test build, updates-off marker or test channel. The owner's
  Linux checks use a local `npm run pack:linux`; every tester install and every update test is a real signed release.
- **Batching and cadence:** one release is in progress at a time, and not every fix is released. Start at about one or
  two a week. Test updates in sequence, N → N+1: the first update is started by hand, later ones install
  automatically. The automatic-update setting stays off by default; turn it on for test devices after the manual update
  works.
- **Immutable tags:** a version is tagged once. The repository tag ruleset `Protect release tags` on `v*` is active with
  deletion, update, and non-fast-forward rules, so a tag cannot be moved or deleted.

### Platform releases

- There is one version sequence. A release is for `both`, `linux` or `mac`; an operating system may skip versions.
- Only a `both` release is marked GitHub "latest"; platform-only releases publish with `--latest=false`. The README
  download links point at "latest", so they lead to the newest `both` release, not necessarily the newest version.
- Installed clients from before the per-OS lookup still use GitHub "latest", so **the first release containing the
  per-OS lookup must be `both`** (planned: `v0.2.5` for both, then `v0.2.6` as a Linux-only test).
- Platform-only releases are signed and have updates on: Mac `enable_mac_updates` defaults to true, and the publish gate
  rejects a Mac zip without `Contents/Resources/mac-updates-enabled`.

### Release flow

- A tag push starts nothing. Dispatch on the tag:
  - `release-linux.yml --ref vX.Y.Z -f platforms=both|linux`
  - `release-macos.yml --ref vX.Y.Z -f platforms=mac`
- Linux `platforms=both` dispatches the Mac release once, only if no Mac run exists for that tag, and the Mac run
  publishes. Linux-only and Mac-only releases publish automatically.
- There is one Mac run per tag. If it failed or was capacity-cancelled, re-run it, or dispatch the Mac release with
  `platforms=both`.
- **Publish gate:** only the selected platforms are checked. Their build or sign and upload jobs must have succeeded in
  a run for this tag (`head_branch`) on its exact commit; jobs are checked, not the whole-run conclusion, because the
  dispatching run may still be running and a cancelled first attempt can leave a failed run. The draft must hold
  the chosen platforms' release files and none of the other platform's, with matching versions and checksums and, for
  Mac, the updates marker.
- **Capacity retries:** only a capacity cancellation retries. Downstream macOS retry, sign, and upload jobs use
  `always()` so a zero-step capacity cancellation does not skip them. The third macOS attempt waits 60 minutes. If all
  three are cancelled the run fails with `No Mac capacity; code not at fault; dispatch again on the same tag.` If the
  sign job gets no Intel machine, dispatch again on the same tag with `sign_runner: macos-15-intel`.
- **Failures:** after a capacity miss, use the same tag later. A real code failure takes the next patch, batched with
  other fixes. A late cosmetic fix waits; an urgent fix takes the next patch.

### Per-OS update lookup

- TEKA reads the GitHub releases list and takes the highest newer stable release that has files for the platform: Linux
  `latest-linux.yml` and AppImage; Mac in-place `latest-mac.yml` and zip; Mac download-page the DMG.
- In-place updates then read a generic feed URL for that release, and the manifest version must match the tag. There is
  no fallback to GitHub "latest". A failed check is silent at startup and reported when started by hand. Anonymous
  GitHub API use is limited to about 60 requests per hour.
- Download-page mode opens the chosen DMG, or the release page. The tests' and e2e scripts' generic feed is unchanged.

### Withdrawal and recovery

- Do not flip GitHub "latest" or pre-release flags between a good and a bad version. Run `withdraw-release.yml` with
  tag, platform, action and reason. It renames `latest-linux.yml` / `latest-mac.yml` to `withdrawn-latest-…` and appends
  a "Do not install" line to the release notes; `restore` reverses it. Tags and binaries are not touched.
- The app ignores a release carrying its platform's withdrawn marker in every mode, download-page included, so older
  installations are offered the previous good release.
- A withdrawn `both` release may keep the GitHub "latest" badge, and so the README links, until the next `both` release.
- An installation already updated stays on the bad version until a higher fix (no downgrade). An update already
  downloading or downloaded may still install.
- If the bad app will not launch: on Linux use the `.teka-backup` copy; on Mac reinstall the previous or fixed DMG. An
  older TEKA refuses a newer database; do not restore a pre-upgrade backup blindly.
- The standard remedy is to fix forward in the next version.

### Runner capacity

- **Switch triggers:** if capacity delays 2 of 5 consecutive releases by more than 24 h, or blocks an urgent fix for
  more than 24 h, try hosted third-party Mac CI first; buy a Mac mini only if the provider fails or costs more than about
  $30 a month three times. GitHub larger runners are rejected; using a collaborator's personal MacBook is rejected.
- **Record per release:** version, commit, dispatches, attempts, queue delay, failure type, and publish time.

## D-162 · Pre-1.0 architecture freedom; 1.0.0 begins stability commitments

- **Owner rule (2026-12-27):** until TEKA reaches version `1.0.0` or higher, we may change anything: architecture,
  schema, XMP/DB formats, storage, UI, IPC, update mechanics, workflows — and rebuild from the ground up if that
  materially improves the long-term foundation. Pre-1.0 test versions are not compatibility contracts; do not preserve a
  bad design for throwaway test data. Still warn testers and keep backups before destructive changes.
- **Milestone:** `1.0.0` (or higher) means people outside the owner's small test circle have started using TEKA for real
  work. Before starting any `1.0.0` work, revisit AGENTS.md section 1 and this decision and switch the project stage.
- **After 1.0.0:** existing users' stability comes first. Prefer compatible incremental upgrades, tested data migrations
  and backups, stable on-disk/schema/update contracts, and reliable withdrawal/rollback. Avoid ground-up replacements or
  breaking changes; a breaking change needs an explicit owner decision and a communicated migration plan.

## D-163 · What a file already says is shown first; import writes what the form shows

- **Owner rule (2026-12-28), app-wide:** a value the photo's file already carries is always prefilled in the text field
  for it, so the user sees it is there and can correct it. Nothing in a file changes without being visible first.
- **Which value a field starts with:** facts about the photo or the work (photographer, credit, copyright, title, in both
  vault languages, year, size, medium, type, notes, variant) come from the file before the import's defaults. Facts about
  the event (name, place, curator, text author) come from the import's first step, because it names a folder many photos
  share; the file fills only what that step left blank. A studio shot has no such event, so there the file wins.
- **Visible works:** A visible work without a number is shown by title; it is matched or numbered at planning. The review
  lists every visible work an import removes, also one the file names only by number.
- **Accepted edge case (owner, 2026-12-28):** Two visible works with the same title and year in one file count as one
  work. This applies to works without a number; the first one's details are kept. Different numbers are different works.
- **Works of a shot the user calls a view:** the list is read from the file also when the file has no view tag (D-167).
- **EXIF:** photographer and copyright fall back to the camera's EXIF tags when XMP and IPTC have none (D-166).
- **Camera originals:** Prefill reads the delivered image, never the camera original or its sidecar. Edit-first copies
  sidecars unchanged beside their originals.
- **Writing:** a field decided blank is removed from the file. A field nobody decided (no form, or a file that could not
  be read) keeps the delivered photographer, credit and copyright. Destinations are not in the form and always stay.
  The review lists, per field, every delivered value that will change or be removed.
- **"All other shots":** changing photographer, credit, copyright or curator on one shot changes that shot only, and then
  offers to repeat it on the other shots of the session. Archived and rejected shots are never changed.

## D-164 · A vault is its id; its folder is only where it was last seen

- **Owner request (2026-12-28):** vaults must be found reliably when their folders change name or place.
- **Decision:** a vault is the `vaultId` in its own `.teka/vault.json`. The vault list in `preferences.json` is keyed by
  that id; `path` and up to five `previousPaths` are hints. Older entries with a path-derived id get the vault's own id
  when it is next opened. Index and undo history were already stored by vault id, so they follow.
- **Missing:** a listed vault is opened only when its folder answers with its id. A deleted folder, an unplugged drive, an
  empty mount point or another vault at the old path all mean *missing*: nothing is written there, and the entry stays
  until the user removes it. A damaged `vault.json` is not missing; opening it reports the damage.
- **Finding it:** if the last vault is missing at startup, TEKA asks: locate the folder, open another, or create one. It
  also offers folders with the right id at the previous paths and directly beside them. It never opens one unasked.
- **Copies:** the same id in a second folder while the first still answers is a copy (a link to the same folder is not).
  Opening it is refused until the user chooses: use it instead, or keep both, which gives the copy a new id and its own
  history. If the first folder is missing, the second simply is the vault: moved, or restored from a backup.
- **Undo after a move:** `ops_meta.vault_root` records the folder the stored paths belong to. Opening the vault elsewhere
  rewrites undo and interrupted-write paths to the new folder in one database transaction. If any undo record names a path
  outside the vault, the whole undo history is cleared with a notice; a copy stays in `journal_checkpoints`.
- **Undo safety rule:** immediately before an undo or redo runs, every source and target path must be inside the open
  vault with links followed, or none of it runs. Recovery of an interrupted write checks every path it would change in the
  vault the same way before it touches the first file.
- **Why:** core rule 1, identity is content and the path is a location. The id is already in the folder, survives rename,
  move, sync and backup, and is the same on another computer, while the list and undo history stay per computer (D-148).
- **Rejected:** the path as identity (breaks on the first rename); opening or re-attaching silently (a backup could take
  the vault's place unnoticed); merging copies or giving them a new id silently; searching the whole disk (slow, and it
  wakes cloud folders); a second marker file (`vault.json` already is one); clearing undo on every move; keeping part of a
  history (it would undo steps out of order).
- **Later:** noticing a move while the vault is open. Relative journal paths, undo after TEKA's own rename and following
  folders with the operating system are settled in D-165, which replaces the path rewriting described above.

## D-165 · Undo and recovery paths are relative to the vault

- **Owner request (2026-12-28):** undo survives TEKA's own rename of the vault folder; how paths are stored was left to
  be thought through and decided here.
- **What a stored path is for:**
  - *Undo and redo of moves:* each move's source and target. Here the path is an instruction, so it must be right.
  - *Undo and redo of metadata:* a file is found by its DocumentID; the path is a fallback and is used only when it leads
    to a file with the same DocumentID and content hash.
  - *Recovery of an interrupted write:* source, target and staging paths, read when the user picks Resume or Roll back.
- **Decision:** a path in the vault is stored relative to it, `/`-separated, and joined to the open vault's folder when
  it is used. This holds for undo records and for interrupted writes. A path outside the vault (an import's source, staging
  in the app's cache) stays absolute, because it does not move with the vault.
- **What that removes:** a renamed, moved, synced or restored folder needs no rewriting, however it moved and whether TEKA
  was running or not. A stale path cannot point into another folder that has since taken the vault's old place.
- **What it must not weaken:** a relative path always resolves somewhere, so it proves less than an absolute one.
  - It is resolved in one place (`resolveVaultPath`), which refuses `..` that leaves the vault and an absolute path
    outside it. The D-164 checks stay: links followed, every path of the action checked before the first is touched.
  - A path alone never decides what is overwritten: DocumentID, InstanceID and content hash must match as before. A
    restored older copy of the vault therefore refuses an undo that does not fit it.
  - A copy kept beside the original gets a new id, and with it an empty `ops.sqlite`: the two never share a history.
  - Recovery only runs in the vault the record belongs to, so there is always a folder to resolve against. An import into
    a vault that is not open passes that vault's folder.
- **Older records:** on the next open, absolute paths are made relative in one transaction, from the folder they were
  written for, and record digests are renewed. This happens once (`ops_meta.relative_paths`). A path in neither folder is
  left as it is and refused when used; if the vault has also moved, the whole undo history is cleared with a notice and
  kept in `journal_checkpoints`, as in D-164.
- **TEKA's own rename** (Settings, vault name) is now a move like any other: the undo session goes on.
- **Rejected:** *absolute paths, rewritten on every move*: correct only while every way a folder can move is noticed
  before the paths are used, and each rewrite touches the whole history and its digests. *Both, relative with the last
  absolute path as a hint*: two sources of truth for one fact; the hint would only be read when the relative path fails,
  which is when an old absolute path is most dangerous. The one useful hint, the last folder, is kept once per vault.

### Following a folder with the operating system (design; not built)

- **Goal:** when a vault is missing, offer the folder the operating system says it moved to. A suggestion on the locate
  screen, like the folders D-164 already finds; never opened unasked.
- **macOS:** store an ordinary bookmark (`NSURL bookmarkDataWithOptions:`, no security scope) per vault in
  `preferences.json`. Electron's own bookmarks (`securityScopedBookmarks` in `dialog`) are for sandboxed Mac App Store
  builds, which TEKA is not, so this needs two small functions in `native/macos/`: create and resolve.
- **Not a bare inode and volume id:** they can confirm a folder but not find one, and the vault id already confirms it
  better. Inodes are reused and device numbers change between mounts. Linux has no lookup from an inode to a path for an
  ordinary program. Recording them would add stored data and find nothing, so no part of this is built now.
- **Cost:** the bookmark is made after the vault has opened, in the background, and resolved only when the vault is
  missing, without mounting a drive or showing a dialog, and with a time limit. Opening a vault does no extra work.
- **Copied to another disk:** the bookmark follows the original, not the copy. If the original is gone it finds nothing,
  and the user locates the copy by hand. **Drive offline, then online:** the path is normally the same again and no
  bookmark is needed; a folder that Drive created anew may have lost its identity, which has to be tested on a Mac.
- **Always:** whatever is returned is offered only if its `vault.json` holds the right id. Nothing returned, an error or
  Linux: the previous places and the folders beside them (D-164), then "Locate the folder…".

## D-166 · EXIF Artist and Copyright are a fallback, and clearing the field clears the tag

- **Owner decision (2026-12-28):** "Exactly, I agree with all."
- **Prefill:** Photographer starts with EXIF `Artist` and Copyright with EXIF `Copyright` only when the delivered files
  have nothing for that field in XMP (or its IPTC mirror). When both exist and differ, XMP is used and no clash is shown.
- **Hint:** it names the source, "Already in the file (EXIF)." or "The file says (EXIF): …", because a camera wrote it.
- **Text:** EXIF text is ASCII. It is used as it is, with no guessing at encodings and no folding. A value that is empty
  or only spaces is ignored.
- **Writing:** a kept value goes to the XMP and IPTC fields TEKA writes. A cleared field removes those and the EXIF tag, so
  neither is left behind. A field nobody decided keeps all of them. Pixels are never touched.
- **Update (2026-12-28 — one answer per file):** when TEKA writes Photographer or Copyright into XMP at import (kept
  prefilled value, replaced value, or cleared field), it always removes `EXIF:Artist` / `EXIF:Copyright` via
  `-EXIF:Artist=` / `-EXIF:Copyright=`, so EXIF cannot contradict XMP. Same-named tags outside EXIF stay. Prefill
  precedence is unchanged (XMP over EXIF; the file's value over the import's first step).
- **Only on import:** saving a file that is already in the vault does not change its EXIF `Artist` or `Copyright`.

## D-167 · Visible works follow the user's classification, not only the file's tag

- **Owner decision (2026-12-28):** "Ok, proceed with the fix."
- **Decision:** when the user classifies a shot as a view, its visible works are prefilled from the file's works list, also
  when the file has no view tag. Another program can drop that tag while the list survives.
- **Same rules as a tagged view (D-163):** works without a number are shown by title, and the review lists every work the
  import would remove.
- **Any other classification** is unchanged: the list is not read as visible works.
- **Once per shot:** the list is filled in when the shot first becomes a view. A list the user emptied stays empty.

## D-168 · The real name is kept; TEKA derives the safe form

- **Owner decision (2026-12-28), app-wide:** "the typed in name stays and is saved to the artists profile, but whenever
  its required to have sanitized name (Lukasz instead of Łukasz) then TEKA should use the sanitized version instead, but
  it should done by the software not the user." This replaces the earlier rule for vault names, which refused every
  letter outside A–Z and never folded one.
- **Stored:** the name as typed, with accents. The folder name is computed from it each time and never stored beside it.
- **Safe form:** `foldToLatin` drops accents and keeps capitals. `ü` becomes `u`, not `ue`, because the name does not say
  its language. `ß` becomes `ss`, `æ` `ae`, `œ` `oe`, `þ` `th`, `ə` `a`; `ł ø đ ð ħ ŧ ŋ ı` become their base letter. In a
  vault folder name, everything that is not a letter or digit then becomes one `-`.
- **Refused while typing:** `/ \ : * ? " < > |`, and letters without a Latin form. The message names the character.
- **Cyrillic, Greek, Chinese and Japanese are refused, not transliterated.** The same Cyrillic letter is written
  differently for a Russian, Ukrainian, Bulgarian or Serbian name (`Г` is G or H), and TEKA does not know which. A guess
  would put a misspelled name on a folder people share. Refusing can be relaxed later; changing a spelling table would
  make existing folders look renamed by hand.
- **Same folder, same name:** `Łukasz` and `Lukasz` give one folder, so switching between them renames nothing. A folder
  that does not match the derived name was renamed by hand and keeps its name, as before.
- **Titles, events, venues and exports** already worked this way: the title is kept as typed in the metadata, and file
  names carry the ASCII form. They and the place search now share the same folding.

## D-169 · Every sentence is written for a non-technical artist

- **Owner decision (2026-12-28), app-wide:** "the app should be transparent to the not super technical user, this should
  be an app-wide rule as well." The full rule is in `docs/67_PHILOSOPHY-AND-PITFALLS.md` §8.
- **Codes stay in the program.** Refusal codes are still returned and compared, but no longer shown. A refusal has an
  optional `details` with the technical reason, shown only behind "Details".
- **An interrupted save** is offered as "Finish saving (recommended)" or "Put everything back". The engine still calls them
  resume and rollback.
- **An undo that cannot run** can be skipped ("Skip this change"). The files stay as they are.
- **A folder that is not a vault becomes one only after a question.** "Start one here?" offers Create here or Choose another
  folder. This replaces turning any chosen folder into a vault without asking.
- **"Add vault…" is now "Switch to another vault…"**, because for an artist it replaces the open vault. "Create new…" stands
  beside it and asks the questions for a new vault; the open vault stays on the list.
- **An empty vault says so** and offers Import. "No artworks match the current filters" is shown only when filters are on.
- **The role question says that the choice is permanent.**

## D-170 · A large undo runs at once and offers Redo

- **Owner decision (2026-12-28).** It changes D-139, where an undo that moves more than 20 files asked first. The question
  guarded an act that can be reversed.
- **Now:** the undo runs at once, from the button and from Ctrl+Z. A notice then says how many files went back to their
  previous names, that links to them (an image placed in InDesign, a file opened from Photoshop) will break again, and
  offers "Redo".
- **The engine never refuses an undo because of its size.** `UNDO_CONFIRMATION_REQUIRED` and `confirmLarge` are gone.
- **Unchanged:** a save that renames files still warns before it runs.

## D-171 · Local Linux test builds for the owner's machine

- **Owner decision (2027-01-01).** It amends D-161, which allowed no test builds.
- **Allowed:** an unsigned AppImage built from `dev` with `npm run pack:linux`, installed beside the release on the
  owner's Linux machine. It is never tagged, uploaded, published or given to a tester.
- **Label:** the next sub-version after `package.json` plus `-dev.N` (`0.2.8` → `0.2.9-dev.1`). N is never reused. The
  label is never committed; `package.json` alone says which version TEKA is.
- **Updates:** a `-dev.N` build is never offered an update, so it cannot test updates.
- **Shared data:** it uses the same settings, index and undo history as the installed release. Test on a copy of a
  vault; an older release may refuse a database the test build has upgraded.
- **Clean-up:** the owner deletes superseded test builds by hand.
- **Unchanged:** releases only on the owner's call; testers get only real signed releases.

## D-172 · A personal accent colour, kept with the vault

- **Owner decision (2026-12-31).** An exception to the strictly monochrome interface.
- **Where it shows:** the TEKA name (the top-bar label), large titles (serif, 20px and up), main buttons and progress
  bars. Small text, photo surrounds, selection markers and status colours stay as they were.
- **Choice:** black and white (default), eight presets or any colour, in setup and in Settings → Display.
- **Readability:** only the chosen colour is stored. Each theme derives a darker or lighter shade with at least 4.5:1
  contrast against its surfaces and its button text (`src/shared/accent.ts`).
- **Storage:** `<vault>/.teka/appearance.json` (docs/71). Missing, damaged or unrecognised data gives black and white.

## D-173 · The accent colour in Portfolio (on a branch, awaiting owner review)

- **Request (F-002).** Portfolio follows TEKA's accent colour by default, or takes its own.
- **Where it shows:** the title of the first slide only. Body text, captions, photos, the website kit and status colours
  stay as they were.
- **Choice:** `accent` in portfolio settings, on Master and on each Version: `teka` (follow), `none` or `#rrggbb`.
- **Existing portfolios:** nothing stored means no colour. Only new portfolios start on `teka`.
- **Readability:** the title is darkened or lightened against the slide's own background to at least 4.5:1.

## Open questions

- Where profile and app preference data live, and exactly what they include.
- Sweep the remaining state (staging, backups, locks, logs, thumbnails, session caches, preferences) through the D-113 test
  and record each placement.
