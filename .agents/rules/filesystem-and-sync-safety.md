---
trigger: always_on
description: "Mandatory filesystem safety, two-phase WAL transactions, local staging, Google Drive CloudStorage protection, and read-only RAW rules"
---


# Filesystem, Cloud Sync & Crash-Safety Invariants

## 1. Local Cache Placement
- Store the disposable SQLite database (`index.sqlite`, `-wal`, `-shm`) strictly in the **OS app data directory** (`<app data>/teka/archives/<vaultId>/index.sqlite`, keyed by `vaultId`; see `docs/71_STORAGE-CONTRACT.md` / D-113).
- Store thumbnails (`archives/<vaultId>/thumbs/`), local staging (`staging/<tx_id>/`), pre-commit backups (`backup/<tx_id>/`), locks (`locks/`), and session provenance DBs (`sessions/<id>/provenance.sqlite`) strictly in the **OS cache directory**:
  - macOS: `~/Library/Caches/teka/`
  - Linux: `$XDG_CACHE_HOME/teka/` (fallback `~/.cache/teka/`)
- NEVER store SQLite databases, lock files, or temporary staging directories inside the user's archive or `~/Library/CloudStorage/`. Only the declared vault control areas (`.teka/`, `imports/`, `_exports/`) live inside the vault per `docs/71_STORAGE-CONTRACT.md`.
- The SQLite index must remain 100% disposable: deleting it and rescanning the archive must reconstruct all artworks, exhibitions, and cross-file references from embedded XMP headers.
- The local operations database (`ops.sqlite`) lives beside the index (`<app data>/teka/archives/<vaultId>/ops.sqlite`) — never inside the vault, and never deleted automatically; it holds both crash-recovery state (`batch_tx`, `tx_ops`) and the metadata journal/undo history (`journal_entries`, `journal_checkpoints`, `ops_meta`, D-148 exception to D-113). Nothing is written under `<vault>/.teka/journal/`. The index may be set aside and rebuilt at any time; `ops.sqlite` may not.

## 2. Google Drive "Stream Files" (SF_DATALESS) Protection (macOS)
- On macOS, Google Drive mounts inside ~/Library/CloudStorage/ via Apple's File Provider framework. Cloud-only files have the BSD kernel flag SF_DATALESS (0x40000000) in stat.st_flags and st_blocks === 0.
- Before opening or reading any file, inspect lstat() for SF_DATALESS. If set, mark the file as cloud_only in SQLite and do not open, hash, thumbnail, or invoke ExifTool/libvips on it.
- On macOS indexing threads, invoke setiopolicy_np(IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_THREAD, IOPOL_MATERIALIZE_DATALESS_FILES_OFF) via the platform adapter so any accidental read fails fast with EDEADLK instead of triggering gigabyte downloads.
- Never recursively scan ~ or ~/Library/Containers/ (triggers macOS TCC privacy dialogs). Access only user-selected root folders opened via native NSOpenPanel.

## 3. Two-Phase Crash-Safe Batch Transactions (SQLite WAL)
Every batch rename, ingest, metadata write, or cross-file reference propagation must run through a single-writer sequential queue logged in SQLite (PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;):
- States: PLANNED -> STAGING -> COMMITTING -> COMPLETED | ABORTED | ROLLED_BACK.
- Pre-Flight Checks (before touching disk):
- Abort or prompt if any target file is SF_DATALESS.
- Verify free disk space in local staging + backup directories.
- Validate all destination paths (NFC, no forbidden chars, no Windows reserved names, length limits, no collisions).
- Break rename cycles (A -> B, B -> A) and case-only renames on case-insensitive APFS (Work.jpg -> work.jpg) via a unique temporary intermediate name.
- Phase 1 (Isolated Staging):
- Run a persistent ExifTool pool (-stay_open True -@ -) writing modified files via -o <local_staging_path>. NEVER use -overwrite_original inside the user's archive.
- Validate every staged file twice: (a) read back written XMP/IPTC tags via ExifTool, and (b) verify image header/raster integrity via libvips. Any failure aborts cleanly and deletes staging before touching the user's folder.
- Phase 2 (Coordinated Commit):
- Copy originals to local backup/<tx_id>/ before replacing.
- macOS: Coordinate writes/replacements/moves through NSFileCoordinator (.forReplacing / itemAtURL:didMoveToURL:).
- Linux: Handle cross-filesystem moves (EXDEV) by copying to a hidden .teka-tmp-<uuid> in the destination directory, calling fsync() on the file, atomic rename(), and fsync() on the parent directory.
- Delete backup/<tx_id>/ only after the transaction reaches COMPLETED.
- Startup Crash Recovery: On launch, inspect unfinished transactions. Cleanly discard aborted PLANNED/STAGING artifacts. For interrupted COMMITTING transactions, show a Startup Crash Recovery modal offering Resume (Forward Recovery) or Rollback using backup/<tx_id>/ and xmpMM:InstanceID checks.

## 4. Strict Read-Only Camera RAW Policy (Other Than DNG)
- NEVER write embedded metadata directly into camera RAW files **other than DNG** (`.cr3`, `.nef`, `.arw`, `.raf`, `.orf`, `.rw2`, `.pef`, `.cr2`, etc.). Direct writes can corrupt MakerNotes or cause editors like DxO PhotoLab to reject `.cr3` files.
- Direct embedded XMP writes are permitted ONLY on `.tif`/`.tiff`, `.jpg`/`.jpeg`, `.png`, `.dng` (stays writable, Lightroom behaviour — S-5), `.webp`, and `.avif`.
- Camera originals (RAW) and their sidecars are **never renamed** by TEKA (D-82, D-94). `renameShotImages` and artwork renames leave any RAW or sidecar files untouched (`leftUntouched`) under their camera-assigned names so external editor sidecars and catalogs are never broken.
- Never put POSIX symlinks or macOS custom Icon\r folder icons inside Google Drive-synced folders.
