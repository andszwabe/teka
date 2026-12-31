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

## 6. The user is not an engineer — files change outside TEKA

**The rule.** Assume the person using TEKA is not technical, keeps the vault in a folder synced by Google Drive or a
similar service, and changes it through those services, through mobile apps, or through the Finder/Explorer as often as
through TEKA. TEKA is never the only thing that renames, moves, copies or restores files. A vault folder renamed or
moved, a file renamed by hand, a duplicate on another path, a restored backup, a vault on an unplugged drive, an edit
arriving from a phone — all of that is **normal operation, not an error**. The app must survive it without losing
identity, index, undo history or data, and without ever writing to the wrong file.

**How the rule shows up in the design.**

- **Identity travels inside the folder** (`.teka/vault.json`), never only in the app's preferences; locations are
  recorded as a history and a vault is re-attached by identity when the user points at it (D-164, S6-18).
- **Missing or moved things are explained, not thrown.** A missing vault opens a quiet locate screen — Locate the
  folder… / Open another folder… / Create a new vault — and nothing is opened, renamed or deleted until the user answers.
- **Safety beats completeness when the two conflict.** An operation that cannot prove every source and target is inside
  the open vault (links followed) does not run — that is the undo rule and the write rule. Better to refuse with one
  plain sentence than to touch the wrong folder.
- **Hidden changes are assumed.** A rename, a move or a sync restore may happen between two clicks or while the app is
  open. Re-read from disk at every boundary (open, rescan, commit, undo), never trust that the index is still in step
  with the filesystem, and re-derive what can be re-derived instead of storing a second source of truth (rule 2).
- **The tradeoff is explicit.** Efficiency shortcuts are welcome where a wrong answer can do no harm: caches keyed by
  `(size, mtime)`, lazy re-reads, skipped re-hashing. They are never allowed to weaken the two that matter — content
  identity (rule 1) and the inside-the-vault check before any write or undo. When the choice is speed versus safety on
  anything that writes, undoes or deletes, **safety wins**; speed is recovered with a cache, not with a risky guess.
- **Plain words at the boundary.** The message says what happened, what TEKA did or will do, and offers one obvious
  action ("The vault folder may have been renamed or moved. Locate the folder…"). No error codes, no raw paths on
  their own, never a dead end.

**Why it is not optional.** The owner's users are artists and curators, not engineers; a sync client will rename a
conflicted folder, a phone will move a file, a restored Drive version will rewrite a folder while TEKA is open. Any
design that ends at "the path is gone" ends at a support call the user cannot solve.

**The benchmark task (not yet run).** Keep a checklist of the outside-TEKA events each new feature must survive —
folder renamed while closed, folder renamed while open, file moved by hand, duplicate copy, sync restore, unplugged
drive — and cover the ones the feature can touch with a test. Add the checklist to the slice gate rather than trusting
review to remember.

## 7. The real name is kept; the safe form is derived

**The rule (owner, 2026-12-28; D-168), app-wide.** A person types a name as it is spelled, and TEKA stores and shows it
that way: `Łukasz Kowalski`, `Zoë`, `O'Connor`. Wherever a name has to be safe for a folder, a file, a link or a sync
client, TEKA derives the safe form itself (`Lukasz-Kowalski_920101_teka`). Nobody is asked to spell a name another way
because of accents.

- **One folding, `foldToLatin` (`src/shared/name-key.ts`).** Vault folders, artwork and event file names, exports and
  search keys all go through it. A second table of accents is a defect.
- **Derived, never stored** (rule 2). Two spellings with one safe form are the same folder: changing `Łukasz` to `Lukasz`
  renames nothing.
- **Refuse only what cannot be derived**, name the character and say why: the characters a folder name cannot hold
  (`/ \ : * ? " < > |`), and letters with no Latin form TEKA knows.
- **Show the outcome.** Where a name makes a folder, the folder name is shown under the field.

## 8. TEKA speaks plainly

**The rule (owner, 2026-12-28; D-169), app-wide.** Every sentence TEKA shows is written for a non-technical artist. This
covers buttons, titles, empty lists, questions, errors and the messages the engine returns for the window to show.

- **No internal codes, no database words, no developer vocabulary.** Not `HISTORY_CORRUPT`, `SF_DATALESS`, "transaction",
  "journal", "rollback", "propagate", "indexed" or "retire". A code is for the program to compare, never to render.
- **An error says three things:** what happened, what TEKA did or will do, and what the user can do next. It is never a
  dead end, and "nothing was changed" is said only when it is true.
- **A button says what it does** in the user's terms: "Keep my edits", not "Overwrite Local". A choice that cannot be taken
  back says so before it is made.
- **An empty list says why it is empty.** An empty vault leads to Import; it does not blame the filters.
- **Technical detail lives behind "Details" or "Advanced"** and is never the only explanation. A refusal carries it in
  `details`, apart from `message` and `nextSteps`.
- **Power users stay fast.** Plain words cost no extra clicks: shortcuts stay, and reversible things ask nothing.

Sentences used in more than one place are in `src/shared/plain-words.ts`.

## 9. Pitfalls already paid for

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

## 10. Graceful, hierarchy-based fallback

**The rule (owner, 2026-12-31), app-wide.** When something is missing, TEKA uses the next best choice from one fixed,
tested order, shows what it chose and lets the person change it, but never guesses identity, names, private details or
where to write.

- **One resolver, one order.** Every fallback lives in a single named function with an explicit, documented order; two
  callers must not invent different "next best" choices.
- **Prefer, never dead-end.** Try the preferred source, then the next in the hierarchy, and only then an honest empty
  state or a question. A missing value is a branch, not a crash or a blank field.
- **Show the choice and the override.** The person sees which fallback TEKA picked and can replace it; an override is
  remembered and is not silently replaced when a preferred source appears later.
- **Never guess what must be true.** Identity, names, private contact details, permissions and write locations are
  never filled by heuristic fallback. The rule covers presentation/default choices, not facts.
- **Examples:** Master's default link selection from the Me hub (own website → Instagram → first other public profile →
  first gallery website; own email → first gallery email; Instagram if unused; at most three, no duplicates, skipping
  missing slots); missing images rebuild from the vault only where the chosen file was not a manual choice; a saved
  folder location that no longer exists opens Artworks instead of an error.
