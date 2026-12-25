# 66 — Object model: shot, image, artwork. Names are labels; identity is metadata

**Status:** model decided by the owner on 2026-11-29 (`DECISIONS.md` D-81, D-82). Terminology is **proposed** and awaits
his call; the model itself is not in question. One operation this model requires — renaming an artwork folder — is *not
implemented*; see §5.

---

## 1. The three levels

| level | what it is | one per | in the code today |
|---|---|---|---|
| **Shot** | one frame the camera took. A shot owns every image made from it: the RAW, an edited master (TIFF/PSD), a JPEG copy for the web. | frame | `StackCard` (rename proposed, §2), files carry `mediaTier` (`raw` / `master` / `jpeg`) and `shotVariant` |
| **Image** | one file of a shot | file | `FileRecord` |
| **Artwork** | the physical work the shots depict — all shots that show the same work | artwork | archive folder + the artwork entry in XMP, linked by `file_artworks` |

A shot is **not** an image. Two exports of the same RAW at different sizes are one shot, two images. Ten photographs of one
painting are ten shots, one artwork. Every rule below follows from that distinction.

The archive's unit of naming is the **artwork**, never the shot. `<title-slug>_<dims>` is the artwork folder; the shots
inside it keep file names that describe the shot and its tier.

## 2. Terminology

`StackCard` names the shot level, and "stack" is also used casually for the artwork level — two different things wearing
one word. Decided by the owner on 2026-11-29:

- **Shot** = one frame and all its images. **"Stack" never means this level.** `StackCard` → `Shot`.
- **ArtworkStack** = every shot of one work — the collection of shots the artwork is visible on, which is the archive
  folder and the thing that carries the name. "Stack" means this level, always.

Rejected: "Image Stack" (names the contents of a shot, so the artwork level would need a second "stack" word — the
collision comes straight back), "Card" (a UI object: the rail draws cards, which is a view of a shot),
"ArtworkRecord" (accurate in code, but "stack" is what the owner actually says).

Cost of the rename in code: `StackCard` appears 103 times across 18 source files, plus `stackKey`, `stackNeedsDerivative`,
IPC method names and tests. Mechanical, but it must be done in green batches with `verify:stages` identical after each,
not as one sweeping diff.

## 3. Identity versus label

**Identity never changes. The label may change at any time, and everything derived from the label changes with it.**

Both already exist in the files, and they are different fields:

| role | field | behaviour |
|---|---|---|
| stable artwork id | `Iptc4xmpExt:AOSourceInvNo` (via `AOSourceInvNo`), assigned once by `generateArtworkInvNo()` | written once at creation, never rewritten by a rename |
| stable event id | `teka:EventID` (`ev_<uuid>`), generated once | same in every photo of the event; a title, year or venue correction never changes it |
| lineage back to the RAW | `xmpMM:OriginalDocumentID` (UUIDv5 of the source RAW's SHA-256) | never changes; survives every export |
| pixel identity | `ImageDataHash` (SHA-256 of the image data only) and PDQ | immune to metadata writes, which is why it is the anchor rather than a file hash |
| **label** | the artwork **title** → folder name, file names, the title in XMP | **mutable, at any time, including long after import** |

**A guess is not an identity.** An event read only from folder and file names is *unconfirmed*: shown and labelled, but
without a permanent id until the artist saves it. **A conflict copy is not a witness.** `photo (1).jpg` is shown and
labelled, but the original decides; a copy answers only when no other file does. **Disagreements are reported, never
resolved in silence:** when trusted photos of one work or event disagree on a field, the app shows each competing value
and the files carrying it; conflict copies are not voices, and saved edits that agree clear the report. The same three rules
are stated in `.agents/rules/metadata-and-naming.md`.

**Location is not identity, and today it accidentally is.** Session asset ids are `sha256(resolved path)[:24]`
(`ingest-engine.ts`), and `provenance_fingerprint` / `provenance_link` are keyed by that asset id. So moving a file
renames its identity: rename an artwork folder and every PDQ fingerprint and provenance link inside it is orphaned, and a
future CV index keyed the same way would lose everything it had learned. The columns that must become the key already
exist on the table — `image_data_hash` and the PDQ — so this is a re-keying, not new data.

The owner's requirement — one value that stays the same from the first RAW to the last processed image — is satisfied by
`AOSourceInvNo` and `xmpMM:OriginalDocumentID`. A rename rewrites the title inside every file, so a **whole-file** hash
would change; `ImageDataHash` and PDQ survive because they cover the image data, not the metadata. That is precisely why
they are the anchors. Nothing in the naming path may be used as an identity: a folder name or a
file name is a label, and reading identity out of it is the defect this rule exists to prevent.

## 4. Renaming an artwork

A **normal** operation, allowed at any moment: during import, and years later. Not an exception path, not a "fix".

Propagation set — all of it, in one journaled transaction:

1. the artwork folder name;
2. every file name that carries the artwork name;
3. the title as written into every file of every shot in the artwork;
4. the index (`artworks`, `files`, `file_artworks`) and therefore every filter, count and list;
5. nothing else — exports and portfolios are generated, so they are not rewritten.

Rules: refuse on collision instead of overwriting; never touch `AOSourceInvNo`, `xmpMM:OriginalDocumentID`,
`ImageDataHash`; a crash mid-rename must leave either the old name everywhere or the new one everywhere, never a
half-renamed folder. **Uniqueness is a naming-time rule**: two artworks in one vault may never share a name, so naming
and renaming both refuse a duplicate rather than appending a suffix. A suffix generated downstream would mean the artist's
choice was silently edited. The existing `renameStackAtomic()` renames the *files inside* a stack and is the right building
block — **it does not rename the folder**, which is the gap in §5.

## 5. Not implemented

- **Renaming the artwork folder.** Today the folder name is fixed at ingest; only the files inside can be renamed. An
  artwork that gets its real title after import keeps `<placeholder>_<dims>` forever. This is required by §4 and is the
  next slice.
- **Automatic formation of an artwork from many shots.** The CV pipeline (same work across shots) is parked with N-13b /
  tier 2C and the disabled geometric verifier (D-70). When it arrives, the naming it needs already exists (§6).

## 6. The untitled placeholder

`untitled-(YYYY-MM-DD)-NN`, per D-79 and the owner's correction of 2026-11-29:

- **the label** is `untitled` by default and configurable (`.teka/vault.json`, editable on the prestage screen);
- **the date** is the capture date of the **earliest shot among the shots of the artwork at the moment it is created**,
  and it is then **frozen**: a later import that happens to contain an earlier-dated shot does not rename the artwork.
  A work first seen on Monday and revisited on Thursday keeps Monday's date; a work whose June shots arrive in July keeps
  the July date it was created with, because renaming a folder to follow newly arrived evidence is worse than a date that
  is merely approximate. Falls back to the import date when no shot carries a capture date;
- **NN** is a deduplication counter, per label and per date, always present, starting at `01`, allocated **at commit in
  deterministic shot order** so the same input produces the same names;
- it is a **label**, so replacing it with a real title is the ordinary rename of §4, at any time.

## 7. RAW and pre-processing

**RAW is never renamed as a pre-processing step, and never written.** A "prep the card" step that renames camera
originals is ruled out (D-82): the app must be agnostic to the editing software and to any sidecar or catalog another
tool keeps next to the file, and a rename in place is exactly the operation that breaks that assumption. Order is
achieved by TEKA's own records — shot identity and pixel hashes — not by renaming the artist's originals.

Consequence for video and anything else without metadata: the app must not depend on a sidecar to know what a file is
either. Role and tier live in TEKA's metadata (or in the session record before commit), never in a `_raw` / `_jpeg`
suffix.

## 8. Uniqueness, and why the export must not deduplicate

The rule is: **no two artworks share a name, and no two files share a name anywhere in the vault.** Enforced where names
are made, not where they are consumed.

That is already sufficient, because `buildArtworkFilename()` puts the artwork base and the tier token into every file name
(`<base>_<tier>[_variant][_NN].<ext>`). Two artworks have different bases; two tiers of one shot have different tokens; two
shots of one artwork have different sequence tails. So a bare `master.jpg` cannot exist, and a share export — which
flattens many artworks into one archive — cannot collide.

The `uniqueName()` helper in `collectShareFiles()` therefore protects against nothing that can legitimately happen. It
becomes an **assertion that throws**: if it ever fires, a naming rule was violated upstream and that is the bug to fix, not
a file to rename. The export stays flat (a gallery wants a folder of images, not a tree), and it never edits a name.

## Amendment (2026-11-30, D-94): what an artwork folder contains

The artwork folder holds what TEKA produces — the `master` and the `web` image of each shot, in `_master/` and flat
respectively. It does **not** hold camera originals: they stay in the import session's `raw/` folder, under their camera
names, untouched. So the artwork folder is smaller than a shot's full set of files, and that is correct — the archive is
the body of work, not a backup of the card.

A shot whose only files are camera originals has nothing to archive yet. It is not archived empty and it is not dropped
silently: the plan says *"only camera originals, nothing to archive"*.
