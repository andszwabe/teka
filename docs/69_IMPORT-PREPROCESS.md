# 69 · The import pre-process (camera originals first)

Status: **implemented** (`src/core/import-session/`). Owner's requirement, 2026-11-30 (D-96); post-commit `edited/` cleanup added under D-134.

## Why it exists

An import has two halves, and they happen days apart:

1. **The card comes out of the camera.** Nothing is edited. The only thing the artist knows about these files is what the
   shoot was: which studio or which exhibition, which photographer, what it was for.
2. **The edit is finished.** Lightroom, Capture One, darktable or Photoshop exports a master and a web copy per shot.

TEKA only ever needed phase 2. But phase 1 is where the originals enter the system, where the shoot's context is known
and where the artist is most likely to type it in — standing at the desk with the card in hand, not three weeks later
trying to remember which venue it was.

So the pre-process exists to **capture the context once, at the only moment it is cheap**, and to put the originals
somewhere named, so phase 2 finds them and finds the context.

## What it creates

```
<vault>/imports/import_<venue-or-studio>_<title>_<YYYY-MM-DD>/
├── import.json      ← the context the artist typed, written by TEKA, the only TEKA file in the folder
├── raw/             ← camera originals, exactly as the card wrote them
└── edited/          ← empty at first; the artist's exports land here
```

- **`raw/` is never written to.** Not renamed, not touched by metadata, not deduplicated. Same rule as everywhere else
  (D-82, D-94). Files are **copied** from the card, never moved, so a failed import leaves the card intact.
- **`edited/` is where phase 2 reads from.** The artist points Lightroom's export there. TEKA does not care which
  application produced the files, or in what order they land.
- **The folder name is set once** at pre-process time and never renamed afterwards. It is a workspace, not an archive; the
  artwork folder in the year tree is what gets renamed when a title changes (D-81).
- Uniqueness is handled at creation, not later: a second import of the same venue, title and date becomes `…_02`.

## The context file

`import.json` at the folder root. Deliberately JSON, not a hidden database: it survives a vault copy, it can be read by a
human, and it can be sent to someone along with the folder.

It carries exactly the fields the describe stage collects, so phase 2 has nothing to ask:

| field | example |
| --- | --- |
| `captureType` | `studio` or `event` |
| `photographer` | `Example Photographer` |
| `eventName` / `title` | `Ciche ogrody` |
| `venue`, `city`, `country` | `Example Gallery`, `Łódź`, `PL` |
| `year` | `2026` |
| `curator` | `Example Curator` |
| `credit` | `© Example Photographer` |
| `withArtists` | `["Marcel Broodthaers"]` |
| `untitledWord` | `untitled` (only when artworks will need it) |
| `created`, `updated` | ISO timestamps |
| `sourceLabel` | the folder or card the copy came from, for the log |
| `fileCount`, `totalBytes` | what was copied, so a later run can verify the copy is complete |

## How phase 2 finds it

The user clicks **Import** and selects either the `import_…` folder or its `edited/` subfolder.

- If `import.json` sits at the import root, TEKA **hydrates the describe stage from it and skips asking** — the fields are
  shown, editable, and the stage is one glance instead of a form.
- If `edited/` is empty or missing, TEKA says so instead of showing an empty classify stage.
- If no `import.json` is found, nothing changes: the current flow, with the fields the user types.

Detection is by file presence at the import root, never by folder name — a folder the artist renamed still works.

Resuming `awaiting-edits` reads `edited/` and does not need the card, provided the first copy ran to the end
(`completedCopy` in `session.json`). If that copy was interrupted, TEKA asks for the source again instead of treating a
partly filled `raw/` as complete.

## What this does not do

- It does not cull, rate, or select. The artist's edit is the selection.
- It does not copy the originals into the archive (D-94). They stay in `imports/…/raw/` for good.
- It does not delete the import folder or `raw/` after ingest — nothing in TEKA deletes a camera original or source card. Post-commit, `cleanupEditedCopies` (D-134) deletes TEKA's temporary copies inside `edited/` only after a session reaches `committed`.
- It does not attempt to reconcile `raw/` with `edited/` by filename. Matching happens through the artwork and the shot,
  not through names (D-81), and the CV pipeline that will eventually do it is not part of this slice.

## Settled by the owner (2026-11-30)

1. **Field set — keep the full table above.** He cannot judge it without using it, so it stands as proposed and gets
   validated by real testing rather than by more discussion. If the form turns out to be too long at the card-in-hand
   moment, the fields move to the describe stage then; nothing in the file format changes.
2. **`edited/` — confirmed, and it is the only other folder.** *"I want two subfolders exactly like I said: `/raw` and
   `/edited`. That's it."* So there is no `work/`, no `work/processed/`, and no `meta/` (D-97). The manifest and the
   import report become files at the session root: `session.json`, `import-report.json`.

## Settled: what TEKA says when the copy is done (D-98)

The owner chose the notification, with a specific and deliberately conservative wording:

1. **Where the files are**: the copy is done, and this is the path — ready to open in the photo editor.
2. **Keep the card**: it is *advised to keep the raw files on the SD card until the editing process has been completed*.

Note what the message does **not** say: it never says the card can be wiped. "Keep the originals until the edit is
finished" is advice the artist can follow cheaply; "your card is safe to wipe" is a claim TEKA would have to earn on every
run, including the run where verification failed.
