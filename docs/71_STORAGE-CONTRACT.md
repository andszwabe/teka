# 71 — STORAGE CONTRACT: where TEKA's data may live

*Source of the decision: D-113 (2026-12-01) in `docs/DECISIONS.md`. This document is the written contract for it; the
audit test `tests/audit/storage-contract.test.ts` enforces it mechanically.*

## The rule, re-cut by kind (D-113)

- **Information** — anything unique or durable: session drafts, vault identity, vocabulary, the artist's choices —
  lives **inside the vault** (`<vault>/.teka/`, `<vault>/imports/`), as human-readable files. **Exception (D-148,
  2026-12-23):** the metadata journal / undo history lives in local `ops.sqlite` outside the vault so one machine's
  undo never syncs or collides over Google Drive.
- **Derived state** — anything rebuildable from the vault's own files: the index, thumbnails, caches — lives **outside**,
  in app data / cache, keyed by the vault's own id (`vaultId`, minted once into `<vault>/.teka/vault.json`).
- Rider: durable append-only state is **one small file per subject**, never a directory of segments (a directory of
  segments is the shape sync clients handle worst — thousands of small files).
- Rider: the index rebuild must be provable — delete `index.sqlite`, rescan, reach identical conclusions.
- Forward note (owner): a future pass sweeps TEKA's remaining state (staging, backups, locks, logs, session caches,
  preferences) through the same test and decides each placement explicitly.

## The table

| what | where | why | rebuildable? |
|---|---|---|---|
| Artwork files (year folders) | `<vault>/<year>/` | the archive itself | — |
| Vault identity (`vaultId`, label, artist name) | `<vault>/.teka/vault.json` | information; survives sync | no |
| Shot covers and shot order | `<vault>/.teka/presentation.json` | information — the artist's choices, about photos but not in them | no |
| Accent colour (`{ schemaVersion, accent }`, `accent` is `#rrggbb` or `null` for black and white) | `<vault>/.teka/appearance.json` | information — the artist's choice; kept out of `profile.json` so older TEKA builds cannot erase it (D-172) | no |
| Artist profile (name, bios, galleries, links, private contact) | `<vault>/.teka/artist.json` | information — the Me hub is the single source for Portfolio/CV/Website; kept out of `profile.json` so older TEKA builds cannot erase unknown fields | no |
| Artist portrait (processed JPEG) | `<vault>/.teka/artist-portrait.jpg` | information — synced with `artist.json` across machines | no |
| Session state, drafts | `<vault>/imports/<session>/` | information (D-96/D-97) | no |
| Linked artist archives (name, linked vault's id and folder) | `<vault>/.teka/archives/<archiveId>.json` | information — the curator's links; linking copies nothing and writes nothing into the linked vault | no |
| Gallerist's gallery link (gallery record id, position, which vault is which artist's — ids only) | `<vault>/.teka/gallerist.json` | information — private; holds no folder paths, never exported | no |
| Artist PDFs added by the curator (unchanged copies) | `<vault>/_documents/` | information — the curator's own copy; not scanned as artwork, never written into a linked vault | no |
| Records of those PDFs (artist's vault id, file, SHA-256, size, page count, title) | `<vault>/.teka/documents/<documentId>.json` | information — written last, so an interrupted import leaves no record. Page geometry is not stored; PDF.js derives it | no |
| Curator's exhibitions | `<vault>/.teka/exhibitions/<eventId>.json` | information — a record of its own, separate from Events, so an exhibition without photos stays. `<eventId>` is the permanent `ev_<uuid>` that installation photos carry; attached photos are found by document id or content hash and are never rewritten | no |
| Venue records (a gallery is a type of venue) | `<vault>/.teka/entities/ven_<uuid>.json` | information — one record per file, never app-wide; public and private details apart; linked events are held here by permanent `ev_` id and no venue id is written into a photo | no |
| Person records | `<vault>/.teka/entities/per_<uuid>.json` | information — one record per file; public and private details apart; no artwork is attached to a person by name | no |
| Index and thumbnails of a linked (read-only) vault | `<app data>/teka/linked/archives/<vaultId>/`, `<cache>/teka/linked/archives/<vaultId>/` | derived; kept apart so a linked vault never shares state with one opened for writing; no `ops.sqlite` | yes |
| Vocabulary, prefills, recents | `<vault>/.teka/vault.json` | learned usage — not derivable from files | no |
| Index (`index.sqlite`) | `<app data>/teka/archives/<vaultId>/` | derived; a DB inside a synced folder stalls Drive (D-113 evidence) | **yes — delete + rescan** |
| Local operations DB (`ops.sqlite`): crash recovery + metadata journal/undo history | `<app data>/teka/archives/<vaultId>/` | interrupted writes on this machine + undo history (D-148 exception to D-113); never syncs or collides over Drive, and a DB must not sit in a synced folder | **no** — never deleted automatically |
| Local functional images (e.g., venue cover pictures + `index.json`) | `<app data>/teka/archives/<vaultId>/images/` | machine-local UI images kept out of the synced vault (may differ between computers); auto covers rebuild from vault, manual disk picks stay preserved with graceful fallback when missing | **auto: yes**; manual disk picks: no |
| Fonts the artist added (copied files + `index.json`) | `<app data>/teka/fonts/` | one computer's choice of fonts, licensed to that computer; never synced, never in the website kit. A portfolio stores only the font's id and falls back with a warning elsewhere | no — add the font again |
| Thumbnails | `<cache>/teka/archives/<vaultId>/thumbs/` | derived, bulky, worthless after rescan | yes |
| Staging, backup, locks | `<cache>/teka/{staging,backup,locks}/` | transient working state; an import stages one group at a time (`docs/61_WRITE-SAFETY.md` §3) | yes |
| Ingest session provenance DB | `<cache>/teka/sessions/<id>/` | derived from the session's own files | yes |
| Preferences (`userProfile`, vault list, grid, JPEG edge) | `<app config>/teka/preferences.json` | app-wide taste, machine-local; losing it costs one folder-pick (§3 pointer test). The list is keyed by `vaultId`; its paths are only where each vault was last seen (D-164) | no (but loss is cheap) |
| App log | `<app config>/teka/logs/teka.log` | diagnostics, machine-local | — |

## Known bends of the letter, stated

The index lives outside the synced vault although it is "about" the vault. The D-113 evidence made this near-certain,
not merely sensible: Insync cannot exclude an existing subfolder; a database inside a Drive-synced folder has
documented cases of stalling the sync anchor with thousands of errors — and of the sync client's own database
deadlocking so Drive keeps saying "connected" while uploading nothing. The rebuild contract (delete → rescan →
identical) is what makes the bend safe: nothing in the index is information.

So the index is never migrated. A damaged one, or one of another schema version, is renamed beside itself
(`index.sqlite-corrupt-<timestamp>` / `index.sqlite-old-<timestamp>`) and a new one is built from the files when the
vault opens. A damaged `ops.sqlite` is set aside the same way, but it may describe an interrupted write: the vault opens,
and writing is refused until someone has checked that file and moved it away. The same holds for an index from before
schema 18 that still records an unfinished write: it is kept as `index.sqlite-interrupted-<timestamp>`.

The metadata journal and undo/redo history (`journal_entries`, `journal_checkpoints`, `ops_meta`) also live in
`ops.sqlite` by the owner's **D-148** exception to D-113 (2026-12-23). Undo history is unique information, not a
derivation, but keeping it machine-local avoids Google Drive sync conflicts and blocking across machines. Nothing is
written under `<vault>/.teka/journal/`; a legacy `.teka/journal/metadata-journal.jsonl` is imported read-only once and
left untouched; until that succeeds (a marker in `ops_meta`), every open looks for it again. Undo/redo matches files by
content hash (`afterContentSha256`, falling back to `afterStat` on legacy records without a hash) rather than inode or
mtime, and `batch_tx`/`tx_ops` crash recovery never depends on `journal_entries`/`journal_checkpoints`.

Paths in `ops.sqlite` that are in the vault are stored relative to it and resolved against the open vault when used, so a
move changes none of them (D-165). Paths outside it (an import's source, staging in the cache) stay absolute. Records
from before D-165 are made relative once, in one transaction, using the folder in `ops_meta.vault_root`. When the vault
opens in another folder and its undo history names a path outside the vault, the history is cleared and kept in one
`journal_checkpoints` row (D-164). Code: `src/core/vault/relocate-records.ts`, `src/core/vault/paths.ts`.

## Covers and shot order: `.teka/presentation.json`

Code: `src/core/vault/presentation.ts`. Choosing a cover or reordering shots writes this file and nothing else: no photo
changes, so nothing is uploaded again and the metadata undo history is not involved.

```json
{
  "schemaVersion": 1,
  "photos": [
    {
      "documentId": "xmp.did:…",
      "contentHash": "jpeg-scan:…",
      "file": "2026/26_fog_40x30cm/26_fog_40x30cm_web_crop.jpg",
      "order": 1,
      "coverChosenAt": "2026-12-23T10:00:00.000Z"
    }
  ]
}
```

**Key rule.** An entry belongs to a photo, never to a path, a name or a shot key. It is found by `documentId`
(`xmpMM:DocumentID`) first, and by `contentHash` only while the photo or the entry has no id (for camera RAW, the
head/tail sample). Two different ids never match, even with identical content. `file` is for human readers and for telling
identical photos apart; it is not identity. A rename or a move therefore needs no change here. When a photo receives its
id, or is retouched in place, TEKA updates its entry at the next refresh of the index. An entry whose photo is missing is
kept: the photo may still be syncing.

**A shot's values come from the photos now in it.** The lowest `order` counts; the latest `coverChosenAt` is the cover.
`order: null` means "deliberately none" and hides a legacy tag. `files.stack_order` in the index is only a copy.

**Writing.** Atomic (temp file, fsync, rename), after reading the file again; unknown keys are kept. A damaged file, or one
from a newer version, is not overwritten. Two machines changing it at the same time is a sync conflict like any other: the
copy the sync client sets aside is not merged.

**Migration.**

- *Covers:* when an index older than schema 19 is set aside and `presentation.json` does not exist, its `shot_covers` rows
  are copied into the file, once. Afterwards the file alone decides.
- *Order:* `XMP-teka:StackOrder` in photos is read only while no photo in the shot has an `order` entry. TEKA no longer
  writes or clears it, with one exception: undoing a metadata save restores the tags the photo had before that save.

## Venues: `.teka/entities/<id>.json`

Code: `src/core/entities/record-file.ts` (shared with person records), `venue-store.ts`, `person-store.ts`,
`src/shared/entities.ts`. A record is an envelope (`schemaVersion`, random `id`,
`kind`, `revision`, `ancestors`, `originVaultId`, `createdAt`, `updatedAt`) with `public` and `private` parts. The same
envelope is meant for later record kinds. Keys this version does not know are kept.

**Writing.** Atomic, and only if the file is still the one that was opened. A damaged file, one from a newer version, and
any other file in the folder (a sync service's second copy) is reported and left as it is. Nothing is created until the
first save.

**Revision.** `revision` and `ancestors` change only when something public changes, or on deletion.

**People.** `kind: "person"`, id `per_<uuid>`: public name, professions, links and bio; private contacts and notes. Two
people with one name are two records.

**Represented artists.** A gallery record holds `representations`: `{ id: rep_<uuid>, personId, from, to, public }`.
They are held nowhere else and give no access to the artist's vault. New entries are private. Ending one sets `to`, and
the entry stays. A person listed by a gallery cannot be deleted.

**Deleting** replaces the record with a tombstone: the envelope and `deletedAt`, with no `public` or `private`. Earlier
copies a sync service keeps are outside TEKA's reach.

**Sharing.** “Export to share” writes one venue and the people in its public representations to a file the person
chooses: `{ format: "teka-records", schemaVersion: 1, records: [...] }`. Each record is built field by field: `id`,
`kind`, `revision`, `ancestors`, `originVaultId`, `public`, and for a venue the public `representations`. No private
details, timestamps or unknown keys. Code: `src/core/entities/record-share.ts`.

Import shows a preview first and matches by id only. A later version updates public details; an earlier or equal one
changes nothing; versions changed in both places, and records deleted here, offer **Keep mine** (the default) or **Use
theirs**. Private details and private representations stay. A file over 2 MB, or with anything TEKA cannot understand,
is refused whole before anything is written.

## Two-machine use

Same user, sequentially: open on one machine, quit, let the sync finish, open on the other. No serverless lease
survives a sync client; D-105's single-instance lock is per OS instance, by design.

## For implementers

- Writing anything under `getConfigBaseDir()` / app data: the audit test's allowlist is `preferences.json`, the app
  log, `archives/<vaultId>/{index,ops}.sqlite`, and the local app-data folders `archives/<vaultId>/images/` and `fonts/`.
  Anything else fails the audit.
- The vault's control areas (`imports/`, `.teka/`, `_exports/`, `_documents/`) are the ONLY machine-file locations inside the vault,
  by mandate of D-96/D-97 and D-113. The archive itself (year folders) holds no machine files — a file browser sees
  only artwork folders and the `.teka` identity card.
- Vault moves are safe by construction: the index is keyed by `vaultId`, not by a hash of the path.
