---
trigger: glob
description: "Dual-Layer IPTC/XMP schema, AOSourceInvNo cross-file references, <artwork-base>_<tier> naming rules, and Polish NFC/ASCII sanitization"
globs: "**/metadata/**, **/naming/**, **/db/**, **/export/**"
---


# Metadata, Naming & Cross-File Reference Rules

## 1. Dual-Layer Embedded Metadata (ExifTool)
- Pin ExifTool >= 13.64 (fixes macOS CVE-2026-3102). Never pass untrusted image data to shell commands; pass arguments strictly via -stay_open stdin argfile lines (one arg per line).
- Always write with -codedcharacterset=utf8 and keep Photoshop:IPTCDigest synchronized so Adobe apps do not ignore XMP.
- Never overwrite EXIF:DateTimeOriginal or IPTC:DateCreated with the artwork's creation year (those belong to photograph capture time).
- Direct embedded metadata writes apply only to writable containers (`.tif`/`.tiff`, `.jpg`/`.jpeg`, `.png`, `.dng`, `.webp`, `.avif`) and never to camera RAW files other than DNG (DNG stays writable, Lightroom behaviour — S-5).

### Layer 1 — Structured Standard (IPTC Extension / XMP)
Use Iptc4xmpExt:ArtworkOrObject (array of structs) for both single-artwork shots (1 item) and multi-work exhibition views (1..N items):
- AOSourceInvNo: Immutable artwork ID (e.g., TK-26-01J... or short deterministic artist/ULID code). This is the primary key for Obsidian-style cross-file linking.
- AOTitle: Full UTF-8 NFC artwork title (preserving Polish diacritics).
- AOCreator: Artist full name (separated from photographer in XMP-dc:Creator).
- AODateCreated: Full 4-digit artwork creation year (2026), or AOCircaDateCreated for ranges (2025-2026).
- AOPhysicalDescription: Medium and dimensions in museum order Height × Width (× Depth), e.g., Olej na płótnie, 100 × 120 cm.
- AOCopyrightNotice: Artwork copyright (e.g., © Marcel Broodthaers).
Exhibition / venue fields:
- XMP-iptcExt:Event: Exhibition title (always use explicit XMP-iptcExt:Event, never generic XMP:Event).
- XMP-iptcExt:LocationShown + IPTC:Sub-location (venue/gallery name only, never duplicate city), IPTC:City, IPTC:Country-PrimaryLocationName.
- XMP-iptcExt:Contributor: Curator name.
- XMP-xmpMM:DocumentID & XMP-xmpMM:InstanceID: Assign UUIDs if absent; update InstanceID on every write for external-edit detection.

### Layer 2 — Universal Searchable Mirror (IPTC Core / Dublin Core in XMP + IIM UTF-8)
Automatically synthesize and mirror into every written file so macOS Spotlight, Preview, Lightroom Classic, and Capture One can search everything:
- XMP-dc:Title + IPTC:ObjectName + XMP-photoshop:Headline + IPTC:Headline: Artwork title (Type A) or Exhibition title (Type B). Respect IIM 256-byte limit for Headline.
- XMP-dc:Description + IPTC:Caption-Abstract: Formatted tombstone caption (respect IIM 2,000-byte limit):
- Single Artwork: Artist, Title, YYYY, Medium, H × W cm. [Exhibition / Venue, Curator]. Photo: Photographer.
- Exhibition View: Exhibition Title, Venue (YYYY), Curator: ... Works visible: Title A, Title B. Photo: Photographer.
- XMP-dc:Creator + IPTC:By-line: Photographer name.
- XMP-photoshop:Credit + IPTC:Credit: Credit line.
- XMP-dc:Rights + IPTC:CopyrightNotice: Copyright notice.
- XMP-dc:Subject + IPTC:Keywords (<= 64 bytes per keyword for IIM):
- Asset type: type:artwork or type:view (Other uses `XMP-teka:AssetType = other`, never a `type:*` keyword)
- Other asset type: its own classification (neither an artwork nor an installation view). Nothing is required, it carries no `ArtworkOrObject[]` or shot variants, and folder/name keep it `other` when embedded metadata names no work and no view.
- Shot variant: shot:crop, shot:wall, shot:detail, shot:angle, shot:verso, shot:install
- Virtual projects / collections: project:<slug>
- Routing flags: dest:website, dest:instagram, dest:press
- Auto-generated derivative marker (when TEKA created the JPEG from a Master): teka:auto-jpeg (never put this in the filename).

## 2. Obsidian-Style Cross-File Reference Propagation
- Maintain an inverted index table artwork_references(artwork_inv_no, file_id, struct_index) in SQLite.
- When the user edits an artwork's title, year, dimensions, or medium (or renames an artwork stack):
- Query artwork_references for every exhibition view or sibling file referencing that AOSourceInvNo.
- Display a confirmation preview listing all files to be updated (flagging any SF_DATALESS files).
- Update the artwork stack AND every referencing exhibition view's ArtworkOrObject[i] struct + mirrored dc:description in a single atomic WAL transaction, without disturbing other artworks in the same ArtworkOrObject[] array.

### Which files count
- An event read only from folder and file names is unconfirmed (`events.confirmed = 0`). Never write an EventID for it; the artist's save confirms it and generates the id.
- A Drive conflict copy (`photo (1).jpg`, asset role `sync_conflict`) is shown but never decides a work's or event's metadata. The original wins; a copy answers only when no other file does. Any new code that folds files together must use `src/core/identity/conflict-copy.ts`.
- Record disagreements between trusted photos of one work or event are reported via `src/core/db/disagreements.ts` (`ArchiveService.listDisagreements()`), never silently hidden. Conflict copies are not voices; saved edits that bring files into agreement clear the report.

## 3. Default Folder & Filename Specification (v1)
- Top-level Year Folder: Full 4-digit year: `YYYY/` (e.g., `2026/`).
- Default Artwork Folder (`buildArtworkFolderName`): `YYYY/<title-slug>[_<HxWcm>]/` (e.g., `2026/swiatlo-nad-woda_100x120cm/`; untitled works use `<word>-(YYYY-MM-DD)-NN`). No `YY_` prefix on artwork folders or filenames.
  - Web images (`_web`) live flat in the artwork folder.
  - Masters (`_master`) live inside `<artwork-base>_master/`.
  - No `_RAW/` folder is created — camera originals never enter the archive (D-94) and stay in `<vault>/imports/<session>/raw/`.
- Branch B (Studio documentation) routes directly into the year's artwork folders (`YYYY/<artwork-base>/`).
- Default Exhibition Folder (`buildExhibitionFolderName`): `YYYY/YY_<venue-slug>_<show-slug>/` (e.g., `2026/26_example-gallery_tytul-wystawy/`).
  - Holds installation views (`.tif`, `.jpg`) flat inside, plus `texts/` for accompanying long-form texts (`.txt`, `.md`, `.docx` with author metadata header).
- Other Folder & Filename (`buildOtherFilename`): `<event>/other/` or `<year>/other/`, named `YY_<show-slug>_other_NN_<tier>.<ext>` in an event or `YY_other_NN_<tier>.<ext>` in a year (`…_other_NN`). Artwork folders never hold an Other file, and folder/name keep it Other when embedded metadata names no work and no view.
- Filename Templates (Default Archival Profile; customizable in Advanced Settings):
  - Type A (Single Artwork, `buildArtworkFilename`): `<artwork-base>_<tier>[_<variant>][_<imageVariant>][_<NN>].<ext>` where `<tier>` is `master` or `web` (technique/medium excluded from filename; e.g., `swiatlo-nad-woda_100x120cm_master_crop.tif` inside `swiatlo-nad-woda_100x120cm_master/`, `swiatlo-nad-woda_100x120cm_web_crop.jpg`, `_web_wall.jpg`, `_web_detail_01.jpg`).
  - Type B (Exhibition View, `buildExhibitionFilename`): `YY_<show-slug>_<view-kind>_NN_<tier>.<ext>` (e.g., `26_tytul-wystawy_install_01_master.tif`, `26_tytul-wystawy_install_01_web.jpg`).
- Pairing: A Master and its matching Web file share the same `<artwork-base>`, variant, and sequence tail, differentiated by the `_master` vs `_web` tier token (and `<artwork-base>_master/` subfolder for artwork masters). Extensions are always lowercase.
- Dimensions Formatting: Always Height x Width (x Depth) in cm with ASCII x and decimal dot (45.5x60cm, 145x62x48cm) in filenames; typographic × (100 × 120 cm) in metadata and captions.

## 4. Cross-Platform Sanitizer & Polish Unicode Rules
- Normalize ALL strings, paths, and SQLite canonical_nfc_path columns to Unicode NFC (str.normalize('NFC')). Remember: 16 of 18 Polish diacritic letters (ą, ć, ę, ń, ó, ś, ź, ż and uppercase) differ in bytes between macOS NFD (3 bytes) and NFC (2 bytes); only ł/Ł is unchanged.
- In default archival filenames, transliterate Polish characters to lowercase ASCII (ą->a, ć->c, ę->e, ł->l, ń->n, ó->o, ś->s, ź->z, ż->z). Use _ strictly as semantic field separator and - between words.
- Reject/strip < > : " / \ | ? *, control chars 0x00–0x1F, URL hazards (# % & { } +), leading/trailing dots and spaces, and Windows reserved device names (CON, PRN, AUX, NUL, COM1–9, LPT1–9, with or without extensions).
- Enforce <= 100 characters per filename and <= 244 characters for total path safety. Detect case-insensitive collisions.
