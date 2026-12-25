# 67 — Philosophy, rules and pitfalls for the whole app

The short list lives in `AGENTS.md` so every agent working in this repo loads it. This file is the long form: the
reasoning, the vocabulary, and the traps that have already cost time.

---

## 1. Identity is content; the path is a location

**The rule.** What a file *is* comes from what is inside it. Where it sits and what it is called are labels that may
change. Identity anchors, in order of strength:

| anchor | what it proves | survives |
|---|---|---|
| `ImageDataHash` (SHA-256 of image data) | these are the same pixels | metadata writes, renames, moves |
| PDQ (perceptual hash, 256 bits) | these are *near*-identical images | resizing, recompression, mild crops, colour shifts |
| `xmpMM:OriginalDocumentID` (UUIDv5 of the source RAW hash) | this image descends from that RAW | every export, every rename |
| `Iptc4xmpExt:AOSourceInvNo` | this belongs to that artwork | renames, retitles, re-exports |
| path, file name | nothing durable | nothing |

**Why it is not optional.** Session asset ids are currently `sha256(resolved path)[:24]`, and the provenance tables key on
them, so today a rename renames identity. Any CV index built the same way would forget everything it had learned the
moment a folder was renamed. This is the difference between an archive that can be reorganised and one that can't.

**The cost, and why it does not bite.** Reading metadata and hashing is work. The escape is the index: it caches
`image_data_hash`, PDQ and `(size, mtime)`, so a rescan only re-hashes files whose size or mtime changed, and lookups
never touch the filesystem. The rule forbids *deriving identity from a path*, not *caching derived facts*.

**The benchmark task (not yet run).** Before content-based identity spreads further, measure on this machine and record
the numbers here:

1. rescan of 20 000 unchanged files with the `(size, mtime)` fast path — target: seconds, not minutes;
2. `ImageDataHash` cost per 24 MP JPEG and per 50 MB RAW;
3. PDQ cost per image, and its accuracy on the corpus (same shot re-encoded vs two different shots);
4. the point at which the cache stops helping (cold index rebuild of a 20 000-file archive);
5. memory: what the fingerprints cost per asset.

If any number is unacceptable, the fix is a better cache or a lazy hash — never a return to path identity.

## 2. Derive, don't store

Before adding a metadata field, ask what it can be computed from. A file should carry:

- **identity** — the invNo, the lineage id, the content hashes;
- **what a human or another program needs** without TEKA — title, dimensions, medium, credit, dates;
- **nothing that duplicates a derivation**, because two sources of truth for one fact drift apart.

Everything else lives in the disposable index: thumbnails, sort keys, "needs a share image", "which image represents
this shot". Those are recomputed from the files, and the files stay clean and small.

Corollary: a derived value must be derived *the same way everywhere*. If two call sites each compute "the representative
image", they will disagree eventually. One function, used by everyone.

## 3. Names are labels

A name may change at any time — during import, or years later when the artist finally titles the work. Changing it is a
**normal operation**, journaled like any other mutation, propagating to the folder, the file names, the title inside every
file, and the index, in one transaction that either fully happens or does not happen.

Two consequences:

- **Uniqueness is enforced where names are made.** Two artworks in a vault never share a name; naming and renaming refuse
  a duplicate rather than appending a suffix.
- **No stage may repair a name.** If the export ever needs to invent `_01`, an upstream rule was violated — assert and
  fail loudly instead.

## 4. Every file in an artwork folder is `<artwork-base>_<tier>[_variant][_NN].<ext>`

`buildArtworkFilename()` is the only namer. The tier token (`master` edited high-resolution image, `web` compressed sharing image; camera originals are not a tier and stay out of the archive per D-90/D-94) sits right after the base so a flattened folder still groups by tier; the sequence tail distinguishes shots of
one artwork. Because the base is unique per vault and the tier token is part of every name, **two files in one vault can
never share a name** — which is why the export needs no deduplication at all.

A file inside an artwork folder that does not match this shape is a defect (an unresolved import, a hand-dropped file) and
must be surfaced, not renamed into place.

## 5. Vocabulary

| word | means | not |
|---|---|---|
| **shot** | one frame the camera took, with every image made from it | an image file |
| **image** | one file of a shot (RAW, uncompressed export, share JPEG) | a shot |
| **artwork** | the physical work | its folder |
| **ImageStack** | the images of one shot, grouped | an artwork |
| **ArtworkStack** | every shot of one artwork — the archive folder and the name | a shot |
| **tier** | what a file is for: `master` (edited, colour-corrected, highest resolution), `web` (compressed, the file that is sent) | a folder |
| **web image** | the compressed file made for sending, posting and printing small — **always the file that represents a shot** | a "derivative" |
| **cover shot** | the single shot that represents an ArtworkStack | an image |
| **cover image** | not a word we use: a shot's representative file is its `web` file | — |

### The two tiers (final, owner-confirmed 2026-11-29 and 2026-11-30)

- **The edited, high-resolution image.** Already edited and colour-corrected by the photographer or the artist; the
  highest resolution TEKA stores for that shot; stays in the vault and is used for prints, detail crops and any future
  derivative. The code calls it `master`, a word the owner likes (InDesign familiarity — but note that in InDesign a
  "master" is a page template, not a source file).
- **The compressed sharing image.** Lower resolution, compressed, fitted for web and portfolio use; the file the artist
  actually sends to curators, galleries, open calls, websites. The code calls it a `derivative`, which is too technical
  for the audience and misnames the file that leaves the vault most often.

Both are **roles, not a mandatory pair**: a shot may have one, both, or (before editing) neither. Tokens are lowercase
and never localised: `nocne_40x30cm_master.tif`, `nocne_40x30cm_web.jpg`.

**The camera original is not a tier.** It never enters the archive (D-94): the original stays in the import session's
`raw/` folder under the name the camera gave it, and TEKA neither renames, copies nor edits it. A file called
`nocne_40x30cm_raw.CR3` is what an earlier draft of this document proposed; it is now wrong, and a shot delivered with
nothing but originals is reported as **"only camera originals, nothing to archive"** rather than archived empty. See D-90 and D-94 in `docs/DECISIONS.md`.

### The cover shot (final rule)

The shot that represents an ArtworkStack: **`crop` → `wall` → `view`, never `detail`** unless a detail is the only kind
present; within the winning category, the **first shot in the stack's manual order** (top-left of the grid). Derived, never
stored as a choice, recomputed whenever the order or the shot kinds change — see `docs/68_CHECK-PASS.md`.

"Stack" always means a grouping, qualified by what is stacked: images, or shots. It is never used bare.

## 6. Pitfalls already paid for

- **"CV" is ambiguous — computer vision or curriculum vitae.** In an art context both are plausible in the same
  conversation. Resolve from context; **ask when it is not clear**. In writing, spell out "computer vision".
- **Path-derived ids.** Cheap, invisible, and they break on the first rename.
- **Filename-derived titles and identities.** `DSC01234` and `2026_09_22 Repassaga ABC1595` are delivery artefacts. The
  removed fallback that promoted them to artwork titles was the E-1 defect.
- **Silent deduplication.** A `_01` suffix means a rule upstream was broken and nobody noticed.
- **"Derivative".** An internal word that leaked into code and never existed in the app's vocabulary; the user-facing term
  is the tier token, and the thing itself is the share image.
- **Assuming no sidecar.** Another tool may keep `.xmp` next to a RAW; renaming or rewriting what it points at destroys
  the artist's edits.
- **Recomputing a name from new evidence.** An untitled artwork's date is frozen at creation; a later, earlier-dated shot
  does not rename the folder.
