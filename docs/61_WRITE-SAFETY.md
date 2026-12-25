# 61 — Safe in-place metadata writes: the verified pipeline

**Status:** specified 28.11.2026 from the third research pass (42 sources) plus five experiments run against our own
vendored ExifTool. **Implemented** (`src/core/metadata/` and `src/core/transactions/tx-engine.ts`); journal location updated by D-148 (exception to D-113, `docs/71_STORAGE-CONTRACT.md`).

The research answered the general engineering questions; the experiments corrected it. Both are recorded here, because the
differences matter.

---

## 1. What we measured ourselves (vendored ExifTool, `node_modules/exiftool-vendored.pl/bin/exiftool`)

| # | Test | Result |
| --- | --- | --- |
| 1 | `-MWG:Keywords="blue" -MWG:Keywords="night sky"` on a clean JPEG | wrote **only `XMP-dc:Subject`**. No `IPTC:Keywords`, no `lr:hierarchicalSubject`, no digest |
| 2 | `-codedcharacterset=utf8 -IPTC:Keywords="Łódź" -XMP-dc:Subject="Łódź"` | both fields written, Polish diacritics intact, `CurrentIPTCDigest` present |
| 3 | `-api NoDups -Keywords+=blue` twice in one invocation | one `blue`, not two |
| 4 | 70-byte keyword into `IPTC:Keywords` | `Warning: [Minor] … exceeds length limit (truncated)`; stored value is **exactly 64 bytes** |
| 5 | `-Photoshop:IPTCDigest=new` after an IPTC write | `Photoshop:IPTCDigest` written and equal to `CurrentIPTCDigest` |

**Consequences, and they are all corrections to what the research implied:**

- **`MWG:Keywords` is not the synchronising writer it is described as.** It wrote XMP only. So TEKA writes
  `IPTC:Keywords` and `XMP-dc:Subject` **explicitly, as a pair**, and verifies both afterwards.
- **The IPTC digest is not maintained automatically.** Any file we touch has to be stamped with
  `-Photoshop:IPTCDigest=new`, or Lightroom and Bridge will report the IPTC block as stale.
- **The 64-byte IIM limit truncates silently apart from a minor warning.** Our sanitizer must cap at 64 **bytes** of UTF-8
  (not characters — `Łódź` costs more bytes than letters), and the writer must treat that warning as an error in tests.
- **`-codedcharacterset=utf8` is mandatory**, not optional: without it, IPTC defaults to cp1252 and Polish names are
  mangled in the legacy block.

## 2. The pipeline

```
lock → validate → read (preserve) → patch → stamp digest → verify → journal → unlock
```

1. **Lock.** Per-path lock directory (`mkdir` is the only atomic primitive that works across the network-ish filesystems
   we care about), plus a pre-flight stat (size, mtime, inode). If any of the three moved since we read the file, abort and
   re-read rather than overwrite someone else's change.
2. **Validate before.** `exiftool -validate -warning -error -a <file>`. A file that is already malformed is not made better
   by writing into it — report it instead.
3. **Read and preserve.** We patch specific tags with ExifTool rather than regenerating a packet from our own model.
   ExifTool extracts unknown namespaces on read and leaves properties it does not own alone on write, but "leaves alone" is
   a behaviour to prove in tests, not to assume.
4. **Patch.** Tags are written individually — never a whole-array replace:
   ```
   -IPTC:Keywords-=…            remove one exact value
   -IPTC:Keywords+=…            append one value
   -api NoDups                  dedupe the values we are queuing
   -codedcharacterset=utf8      UTF-8 in the legacy block
   ```
   and the same operations mirrored on `XMP-dc:Subject`.
5. **Stamp the digest.** `-Photoshop:IPTCDigest=new` whenever IPTC changed.
6. **Verify.** `-validate`, digest equality, and a re-read of every `teka:*` value we intended to write. Pixel bytes are
   compared by hash in tests, and by size + a sampled hash in production.
7. **Journal.** Append before/after values to `journal_entries` in local `ops.sqlite` (`<app data>/teka/archives/<vaultId>/ops.sqlite`, D-148 exception to D-113, `docs/71_STORAGE-CONTRACT.md`), keyed by
   `xmpMM:DocumentID` and path, so an edit can be undone when the only other copy is the file itself. Nothing is written under `<vault>/.teka/journal/`.
   v2 file records also store `afterContentSha256` (lowercase hex SHA-256 of the post-write file bytes). Undo/redo matches by content hash rather than inode/mtime/dev (falling back to `afterStat` only for older records that omit `afterContentSha256`); pre-write TOCTOU checks still verify size/mtime/inode between planning and staging. `batch_tx`/`tx_ops` crash recovery never waits on or fails because of `journal_entries`/`journal_checkpoints` being empty, corrupt, or unreadable.

## 3. Atomicity — and what it costs

`-overwrite_original` writes a temporary file and renames it over the original: one atomic filesystem operation, which is
what protects against a half-written file. The price: it **breaks hard links and does not preserve the original creation
date or extended attributes** (Finder tags and colour labels are extended attributes on macOS).

`-overwrite_original_in_place` preserves those, at the cost of writing into the same inode — less crash-safe.

**Our choice: staged output + the app's own atomic replace (D-48, revised 28.11.2026).** ExifTool writes to a staging file
outside the library (`-o <staging>`), the result is validated, and `platform.coordinatedReplace()` inside the existing WAL
transaction engine renames it into place. This delivers the same atomic rename with an honest mtime, and it is strictly
better than `-overwrite_original` in one respect that matters here: **no `_exiftool_tmp` file ever appears inside a Google
Drive folder**, where a sync client would happily upload a half-written temporary. `AGENTS.md` already forbids
`-overwrite_original` inside archive folders; that rule stands. A direct `-overwrite_original` path may exist for
standalone writes outside the library, never as the archive default.

Under Google Drive the rename can transiently fail with `EPERM`/`EBUSY` because the sync client holds the file open. Retry
with exponential backoff (3–5 attempts), and treat persistent failure as a refused write, never as a silent success.

`-P` (preserve modification time) is deliberately **not** used: an honest mtime is how we and the sync client detect that a
file changed.

**An import commits in groups, not as a whole.** `commitImport` splits the reviewed plan (`commit-groups.ts`): a group closes
at 50 files or 2 GiB, a shot is never split, and all shots of one work stay together even past those limits. Each group is
its own transaction, and its report, hashes and shot marks are durable before the next group starts. If a group fails before
touching the archive, the import stops as `partial` and the next commit plans only the rest. If a group is interrupted while
writing, Resume or Rollback applies to that group alone.

**Free space** is checked as the peak of bytes still to be written, per volume, plus 16 MiB (`disk-space.ts`):

- editing files in place: a staged copy of each file (+ 64 KiB for metadata) and one backup of each original;
- placing files that are already staged: nothing on the same volume, their full size on another one;
- an import, checked before each group is prepared: one copy of the groups still to come on the archive volume and, when the
  cache is on another volume, the largest group there.

A 30 GB delivery on one disk therefore needs about 60 GB beyond its source: 30 GB in `edited/`, then 30 GB for the archive.

## 4. Performance shape

One long-lived ExifTool process for the app's lifetime:

```
exiftool -stay_open True -@ -
```

Arguments written to stdin, each batch terminated with `-execute`, output read until the `{ready}` sentinel. Per-file process
spawning costs an order of magnitude more and is what makes naive implementations crawl on 40k files. Reads use
`-fast`/`-fast2` where the fields we need allow it; writes never do.

## 5. What we log, always

- `EPERM`/`EBUSY` and every retry attempt.
- Any `[Minor]` warning — truncation is data loss wearing a small font.
- Digest mismatch after write.
- `-validate` errors, before and after.
- Packet size approaching the 64 KiB APP1 limit (ExtendedXMP chunking is a different failure surface, and we do not want to
  discover it in a photographer's file).

## 6. Tests this design demands

1. **Foreign-value survival** — seeded adversarial keywords (phrase, colon, numeric, NFD diacritics, 64-byte and 70-byte
   values) byte-identical after our write; zero legacy tokens in `dc:subject`.
2. **Pair integrity** — after any keyword operation, `IPTC:Keywords` and `XMP-dc:Subject` hold the same values, in the same
   order, and `Photoshop:IPTCDigest` equals `CurrentIPTCDigest`.
3. **Truncation guard** — a 70-byte keyword is rejected by the sanitizer, never silently shortened by ExifTool.
4. **Crash safety** — kill the writer mid-batch: no truncated file, no orphaned temp file, journal shows the last committed
   step.
5. **Namespace survival** — a file carrying `teka:*` plus an unrelated unknown namespace keeps both after our write.
6. **Pixel immutability** — decoded pixel hash identical before and after.
