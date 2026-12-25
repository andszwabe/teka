# 57 — Metadata conformance: XMP, Dublin Core, IPTC

**Status: Historical.** Pre-implementation conformance audit from 2026-11-28. High-severity findings F-1, F-2, and F-3 have
since been fixed in `src/core/metadata/` and `packaging/teka.config`. Retained as historical context; current namespace
and write behaviour is documented in `docs/60_XMP-NAMESPACE-ARCHITECTURE.md` and `docs/61_WRITE-SAFETY.md`.

---

## 1. The rule

> **Standard first, always.** TEKA keeps maximum compatibility with the metadata formats best suited to its needs, and
> anything extra it needs to store is added **as an extension that cannot break other software** — neither by
> overloading a standard field with private meaning, nor by destroying values another tool wrote.

Why this is right, and one refinement:

- Right, because the archive's whole premise is *no lock-in*. If a file's meaning depends on our conventions being read
  by our app, we have built a private format with file extensions on top.
- The refinement: "compatible" has to hold **in both directions** — other software must be able to read what we write
  *and* we must not silently delete what other software wrote. Write-only compatibility is not compatibility.
- **No sidecars, ever.** Metadata goes into the image file itself — no `.xmp` companions, no hidden state next to the
  photo. This is the owner's standing rule (28.11.2026) and it is stricter than the industry default, which allows sidecars
  for formats that cannot hold XMP internally. Open question for the research: what to do for RAW bodies where writing
  XMP internally is unsafe or impossible — the rule as written forbids the usual answer.
- The mechanism for extensions is not a new field in `dc:` or `photoshop:`; it is a **separate XMP namespace** that we
  own (e.g. `teka:` → `http://ns.teka.app/1.0/`). XMP is designed for exactly this: unknown namespaces are preserved by
  other tools, ignored by Lightroom's keyword panel and by NIL, and read by us.

---

## 2. What TEKA writes today

Layer 1 — **IPTC Extension** (`Iptc4xmpExt`), the professional art/documentation vocabulary:

| Property | Content | Verdict |
| --- | --- | --- |
| `ArtworkOrObject[]` with `AOSourceInvNo`, `AOTitle`, `AOCreator`, `AODateCreated` / `AOCircaDateCreated`, `AOPhysicalDescription`, `AOCopyrightNotice` | the works visible in the image | correct standard use |
| `Event` | event name | correct |
| `LocationShown[]` (`Sublocation`, `City`, `CountryName`, `CountryCode`) | venue and place | correct |
| `Contributor[]` (`Name`, `Role`) | curator, text author, press-release author, participants | correct structure; roles are free text, not the IPTC vocabulary |

Layer 2 — **Dublin Core + IPTC Core/IIM mirrors**, for software that reads the old blocks:

| Property | Content | Verdict |
| --- | --- | --- |
| `dc:Title` + `IPTC:ObjectName` + `photoshop:Headline` / `IPTC:Headline` | display title | correct |
| `dc:Description` + `IPTC:Caption-Abstract` | tombstone caption | correct |
| `dc:Creator` + `IPTC:By-line` | photographer | correct |
| `dc:Rights` + `IPTC:CopyrightNotice` | copyright | correct |
| `dc:Subject` + `IPTC:Keywords` | **see F-1** | **wrong content** |
| `xmpMM:DocumentID` / `InstanceID` / `PreservedFileName` | identity, original name | correct |
| `photoshop:Credit` | credit line | correct |
| `photoshop:Instructions` | caption extra | semantically loose (F-5) |

So the *skeleton* is genuinely standards-first: IPTC Extension for the art-specific layer, Dublin Core with IIM mirrors for
everything a normal viewer understands. The problems are all in the one field where we put our own bookkeeping.

---

## 3. Findings

**F-1 · `dc:Subject` is used as a state store — HIGH.**
`buildControlledKeywords()` writes `type:view` / `type:artwork`, `shot:wall`, `dest:website`, `dest:instagram`,
`dest:press`, `dest:portfolio`, `event:gallery`, `event-year:2026`, `event-open:2026-03-01`, `event-close:2026-05-02`,
`show:solo`, `worktype:painting`, `teka:auto-jpeg` into `dc:Subject` — the field every viewer, DAM and gallery reads as
*keywords*. Open the file in Lightroom and the keyword panel is full of machine tokens; hand the file to NIL and those
tokens arrive as keywords in the gallery's database. That is precisely the failure the rule forbids.

**F-2 · We delete whoever else wrote keywords — HIGH.**
The write plan clears `XMP-dc:Subject` and `IPTC:Keywords` unconditionally before writing ours. A photographer who
keywords their delivery in Photo Mechanic, or the artist who tagged files in Lightroom, loses those words the first time
TEKA saves metadata to the file. Nothing warns them, and nothing can restore it.

**F-3 · No private namespace exists — HIGH (root cause of F-1).**
Every piece of TEKA state is crammed into standard fields because there is nowhere else to put it. The fix is the
namespace, not a better token format.

**F-4 · Contributor roles use our words, not the IPTC vocabulary — LOW.**
`curator`, `text-author`, `press-release-author`, `event-participant` are readable but not from IPTC's contributor-role
controlled vocabulary. Map to CV terms where one exists, keep free text where it does not.

**F-5 · `photoshop:Instructions` holds the caption extra — LOW.**
`Instructions` means "how to use this file"; we put the extra caption line there. `dc:Description` with a second
paragraph, or a private property, is cleaner. No compatibility damage; cosmetic.

**F-6 · `dc:Title` is written as a plain string, not `lang-alt` — INFORMATIONAL.**
ExifTool maps a plain write to `x-default`, which every viewer reads. Acceptable; noted so nobody "fixes" it blindly.

**F-7 · Reading is properly tolerant — POSITIVE.**
The read path prefers XMP and falls back to IIM per field (`dc:Creator` → `IPTC:By-line`, `dc:Rights` →
`IPTC:CopyrightNotice`, `LocationShown` → `IPTC:City`, …), and metadata outranks filenames on rescan. Keep that shape.

---

## 4. What "adhering" looks like from now on

1. **`dc:Subject` / `IPTC:Keywords` hold human keywords only** — the artist's words plus whatever was already in the
   file. No prefixes, no machine state, no `teka:` tokens.
2. **All TEKA state moves to the private namespace** (`teka:AssetType`, `teka:ShotVariant`, `teka:Destinations` (bag),
   `teka:EventID`, `teka:EventKind`, `teka:EventYear`, `teka:EventOpen`, `teka:EventClose`, `teka:EventComposition`, `teka:WorkTypes`
   (bag), `teka:Order`, `teka:AutoJpeg`).
3. **Writes merge, never replace**: read the existing list, union it with what the record says, write back. A value we
   did not put there is never removed.
4. **Legacy tokens are read for a transition period** and can be cleaned by an explicit, user-triggered pass — never
   silently, because a silent rewrite of 40k files is indistinguishable from corruption.
5. **IIM limits are respected** (64 bytes per keyword, so a long XMP keyword is truncated or omitted from the IIM
   mirror and kept whole in XMP).
6. **A golden test** proves it: a fixture with pre-existing `dc:Subject` keywords survives a save with both values
   present, and no `type:`/`shot:`/`dest:` tokens appear in it.

---

## 5. Migration plan (when we build it)

1. Register the namespace string in one place; add the properties to the write plan alongside the existing ones.
2. Write **both** old tokens and new properties for one release (`TEKA_LEGACY_KEYWORD_TOKENS=1`), so archives written
   before the change still resolve in either build.
3. Teach the reader to prefer the namespace and fall back to tokens.
4. Flip the default: new writes stop emitting tokens.
5. Offer "Clean keyword metadata" in settings: strips only the token families we know we wrote
   (`type:`, `shot:`, `dest:`, `event:`, `event-year:`, `event-open:`, `event-close:`, `show:`, `worktype:`, `teka:`) and
   leaves every other keyword untouched, with a preview count before it runs.

Until step 4 ships, **do not hand files to a gallery** — those tokens would land in NIL's keyword field.

---

## 6. What the research established — 28.11.2026 (76 sources)

Directed research on XMP keyword state versus a private namespace, distilled to what changes our design:

- **`dc:subject` is an unordered `rdf:Bag`.** Cardinality 0..∞, **no language alternatives**, and **order carries no
  meaning**. Consequence: sequence/cover can never live there — our ordering design needs its own property, and if that
  property is lost the order must be recoverable from the filename (`_NN`).
- **`IPTC:Keywords` (IIM 2:25) is 64 bytes per keyword**, not characters, so multi-byte UTF-8 truncates; ExifTool syncs
  it with `dc:subject`, and tools use `photoshop:LegacyIPTCDigest` to decide which layer is authoritative. Editing XMP
  without refreshing the digest produces the familiar *"IPTCDigest is not current"* warning and inconsistent reads.
- **Custom namespaces are normal practice** — `XMP-digiKam`, `XMP-acdsee`, `crs`, `darktable` all do it — but ExifTool's
  own documentation warns against inventing private tags for public concepts.
- **Preservation of unknown namespaces is unproven in the tools that matter.** No source gives a verified matrix for
  Lightroom Classic/cloud, Capture One, Photo Mechanic or Bridge. digiKam and PhotoPrism **ignore** unknown namespaces on
  read; Apple Preview **deletes** XMP written after the PNG `IDAT` chunk; digiKam had to add an ExifTool writing backend
  after Exiv2 corruption bugs. Treat the private namespace as *probably* preserved, never as guaranteed.
- **darktable is the cautionary precedent.** It wrote `darktable|style|…`, `darktable|format|orf` and `changed` into
  `dc:subject` and `lr:hierarchicalSubject`, polluting users' catalogues for years and resisting the fix. Cleanup is
  possible — ExifTool's subtractive syntax (`-Keywords-=darktable|style|x`) removes values without touching the rest —
  but it is manual and per-file. Exactly the trap we are in, one step earlier.
- **Formats:** JPEG, TIFF, PNG, DNG, HEIC and CR3 can hold XMP internally; ExifTool writes into proprietary RAWs (NEF,
  ARW, CR2, CR3) without touching sensor pixels, while Adobe refuses to and uses sidecars. With sidecars forbidden, the
  recommended route is to keep metadata in the delivered JPEG/TIFF (or convert to DNG).
- **Derived files have a standard home:** `xmpMM:DerivedFrom` records "this JPEG came from that TIFF" — better than any
  private generated-file flag.
- **Testing:** golden fixtures with expected ExifTool output, plus pixel-hash equality on the masters to prove nothing was
  rewritten.

## 7. Revised architecture (supersedes the property sketch in §4)

The principle the research forces: **the private namespace carries only hints that can be reconstructed; anything
irreplaceable lives in a standard field.** That way a tool that strips unknown namespaces degrades the file, it does not
corrupt the archive.

| Concept | Where it goes | Why |
| --- | --- | --- |
| human keywords | `dc:subject` (Bag) + `IPTC:Keywords` mirror, merged with `-NoDups` | the only standard home; never machine values |
| sequence / cover | not in the photo: `<vault>/.teka/presentation.json` (`docs/71`) | `dc:subject` is unordered; fallback is the filename `_NN` |
| asset type, shot variant | `teka:AssetType`, `teka:ShotVariant` | hints only — both are re-derivable from the filename and from `ArtworkOrObject` |
| destinations | `teka:Destinations` (Bag) | publishing routing, ours alone |
| event name | `Iptc4xmpExt:Event` | standard |
| event identity | `teka:EventID` (`ev_<uuid>`) | no standard field covers it. Not reconstructible, but its loss is soft: a stripped photo is matched to its event by title, year and venue until the event is saved again. Never written for an event only guessed from folder names |
| event kind, opening/closing, composition | `teka:EventKind`, `teka:EventOpen`, `teka:EventClose`, `teka:EventComposition` | no standard field covers them; losing them costs a dropdown, not data |
| work types | `teka:WorkTypes` (Bag), with `dc:type` for the coarse class | keeps `dc:type` readable by viewers |
| derived / generated file | `xmpMM:DerivedFrom` (ResourceRef) | standard place for derivation; no private flag needed |
| stable identity | `xmpMM:DocumentID` / `OriginalDocumentID` / `InstanceID` | standard, survives everything |
| inventory number | `Iptc4xmpExt:ArtworkOrObject.AOSourceInvNo` | already correct |
| **never** | order or machine tokens in `dc:subject`; invented meanings in `photoshop:*`; sidecars | the audit's three findings |

Open decision: **RAW.** The owner's rule forbids sidecars; ExifTool can write RAW safely, Adobe cannot. Recommendation
pending his call — either write only to formats proven in our own test matrix (DNG, CR3 first) and leave the rest pristine,
or write to all RAWs and prove pixel equality per format.
