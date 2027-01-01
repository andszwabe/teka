# Research Note: How Archivists Manage Many Artists' Material (F-015)

**Date:** 2027-01-01 · **Unit:** F-015 · **Scope:** Research only — no design decision is recorded here  
**Context:** Companion to the synthetic multi-artist audit [`CURATOR-MANY-ARTISTS-AUDIT-2027-01-01.md`](CURATOR-MANY-ARTISTS-AUDIT-2027-01-01.md) (F-014).  
**Owner direction (2027-01-01):** *"curator profile is just level up from artist profile - it's an aggregate of artists profiles imported"*.

This note answers three questions from public primary documentation — collections software schemas, archival standards, and digital preservation specs — to ground how TEKA's Curator profile should handle multiple imported artists without losing provenance, blurring roles, or corrupting repeat deliveries. Every finding ends with a concrete **TEKA should / should not** recommendation. Where a source could not be verified directly in public documentation, it is marked **unverified**.

---

## 1. Separating the Work Maker, the Delivery Sender, and the Text Author

In a single-artist studio vault, one person usually makes the work, drops off the folder, and writes the wall text. In a curator vault, those are routinely three different people — for example, `Alex Novak` made the painting, a photographer or studio assistant sent the folder, and `Soren Lind` or `Mira Valen` wrote the exhibition essay. CollectiveAccess, ArchivesSpace, and The Museum System (TMS) all solve this the same way: **one person authority record, separate record types for works vs. transfers vs. texts/media, and typed links between them.**

| System | Person Identity | Work Maker | Delivery Sender / Source | Text Author | Image / Media Credit |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **CollectiveAccess** (`[CA-1]`, `[CA-2]`) | Shared `ca_entities` record | `ca_objects_x_entities` with role e.g. `artist`, `architect`, `designer`, `performer` | `ca_object_lots` linked via `ca_object_lots_x_entities` (`donor`, `provider`) | `ca_objects_x_entities` (`author`, `curator`) or `ca_occurrences` (citations) | `ca_object_representations` holds media-specific captions, credits, rights |
| **ArchivesSpace** (`[AS-1]`) | Shared Agent record (`agent_person`, `agent_family`, `agent_corporate_entity`) | `linked_agents[]` on archival object/resource with `role: "creator"` (+ MARC `relator`) | `accession.rb` (`role: "source"`) & `event.rb` (`linked_agent_event_roles`: `transmitter`, `recipient`, etc.) | `finding_aid_author` on `resource.rb`; citations in `note_bibliography` | Digital object records (`abstract_archival_object.rb`) carry separate `linked_agents[]` |
| **TMS** (`[TMS-1]`) | Shared **Constituents** authority record | Linked as `"maker"` (*"crafted or authored a collection artifact"*) | Linked as `"donor"`, `"gifter"`, `"depositor"`, or `"lender"` *(internal SQL schema names **unverified**)* | Separate **Publications** module for citations *(internal `TextEntries` / `ReferenceMaster` **unverified**)* | Separate **Media module** linked to objects/records |

### Finding 1.1 — One shared person record, linked with context-specific roles

All three systems store each real-world person or organization **once** in a dedicated authority record and never identify them solely by display name in text columns. CollectiveAccess states that *"Entity records represent specific people and organizations. Relationships can be created between entity and object records (or any other records in any other table) with fully customizable relationship types"* and that *"All Relationships in CollectiveAccess are reciprocal and are defined by Relationship Types"* `[CA-1]`, `[CA-2]`. ArchivesSpace links shared Agent records (`agent_person`, `agent_family`, `agent_corporate_entity`) through `linked_agents[]`, requiring an explicit `role` from `linked_agent_role` (`creator`, `source`, `subject`) plus an optional MARC relator (`linked_agent_archival_record_relators`) `[AS-1]`. NARA's public Privacy Impact Assessment for TMS describes the same pattern: the **Constituents** module holds *"(name) authority records which record background and/or contact information for individuals or organizations with a specified role(s) in relation to the collections or to collections management processes, i.e. Donor, Gifter, Conservator, Borrower/Lender, etc."* — allowing the same person to be `"curator"`, `"cataloger"`, `"handler"`, `"donor"`, or `"maker"` in different contexts `[TMS-1]`.

- **TEKA should** give every person a stable identifier independent of display name (so two artists both named `Alex Novak` never merge, fixing F-014's critical collision) and attach roles per link (maker of work, curator of show, author of text, sender of delivery). **TEKA should not** key people, event participants, or contributors by lowercased display name alone, **should not** force the vault owner to carry the `artist` role when they made zero works, and **should not** stamp the vault/curator name into `{artist}` credit or copyright templates.

### Finding 1.2 — Delivery/accession records are separate from artwork records

Collections and archival systems never store "who sent this batch" in the same field as "who made this object." CollectiveAccess separates **Object Lots** (`ca_object_lots`) from **Objects** (`ca_objects`): *"Lots record the accession or acquisition of one or more objects... Registrarial information, such as the Deed of Gift, may be recorded in a lot record while cataloging for each accessioned object remains at the object level"* `[CA-1]`. In its default profile (`default.xml`), lot-to-entity links (`ca_object_lots_x_entities`) use delivery roles (`donor`, `provider`), distinct from object-to-entity roles (`artist`, `curator`, `author`, `documentarian`, `publisher`) `[CA-2]`.

ArchivesSpace draws the same boundary in two places: on `accession.rb` (`linked_agents` with `role: "source"`), and on transfer/custody events (`event.rb`), which use a dedicated enumeration `linked_agent_event_roles`: `authorizer`, `executing_program`, `implementer`, `recipient`, `requester`, `transmitter`, and `validator` `[AS-1]`. That isolates the `transmitter` (sender of a folder) on the event from the `creator` on the archival record. ISAD(G) formalises the same split between element `3.2.1 Name of creator(s)` and element `3.2.4 Immediate source of acquisition or transfer` (*"Record the source from which the unit of description was acquired and the date and/or method of acquisition if any or all of this information is not confidential"*) `[ICA-1]`.

- **TEKA should** record the delivery sender/source (for example, an artist studio, photographer, or assistant) on the import session (`session.json`) and its provenance record — separate from each artwork's `Iptc4xmpExt:ArtworkOrObject[].AOCreator` / `creators[]`. **TEKA should not** equate the sender of an import delivery with the maker of the works inside it, and **should not** drop co-creators when building planned artwork entries.

### Finding 1.3 — Text authorship and media-file credit belong on the text or media record, not on the artwork creator

When an archivist or curator writes a finding aid, wall text, or essay, ArchivesSpace records that authorship in `finding_aid_author` on the Resource record (`resource.rb`) — separate from `linked_agents[]` — and stores published references in `note_bibliography` (`note_bibliography.rb`), keeping curator prose out of the creator slot `[AS-1]`. CollectiveAccess similarly distinguishes the artwork (`ca_objects`) from the digital media file (`ca_object_representations`), noting that representations *"can accommodate additional cataloguing that is specific to the media file (not to the object the file depicts or represents) if desired. When used, representation metadata often includes captions, credits, access information, rights and reproduction restrictions"* `[CA-1]`.

TMS applies the same separation across modules: NARA's PIA lists a **Media module** (*"physical and descriptive metadata for media files that are associated with TMS and may be linked to records throughout the database"*) and a **Publications** module (*"citations for books, web, and other published materials with collection item citations"*) distinct from Objects Catalog and Constituents `[TMS-1]`. *Verification caveat:* Gallery Systems keeps full TMS user manuals and database data dictionaries behind a client-only portal (and `gallerysystems.com` returned HTTP 403 during this research), so internal SQL table names frequently cited in third-party posts — such as `ConXrefs`, `RoleTypes`, `TextEntries`, and `ReferenceMaster` — are **unverified** against Gallery Systems' own public documentation.

- **TEKA should** give accompanying essays and notes their own lightweight authorship and target links (`authorPersonIds`, `artistIds`, `artworkInvNos`, `eventIds`) — supporting multi-artist texts like F-014's `02-mira-valen-two-artists-essay.md` — and keep photographer/media-file credit (`dc:creator` on the image) distinct from artwork maker (`AOCreator`). **TEKA should not** rely solely on placing a text inside an event folder to link it, and **should not** mix text authors into artwork creator lists.

---

## 2. Preserving Original Order and Provenance While Adding Curator Arrangement

A curator inevitably rearranges imported material — assembling group exhibitions, reordering sequences for a portfolio, or pairing works by two artists in one essay. Archival standards agree that **curatorial arrangement must sit on top of creator provenance, never erase it.**

### Finding 2.1 — Separate creator provenance (*respect des fonds*) from curator views

ICA's **Records in Contexts Conceptual Model (RiC-CM 1.0)** summarises the classic Principle of Provenance and its two facets: *"Respect des fonds stipulates that the records created, accumulated, and used by a person or group in the course of life and work are to be kept together and not intermixed with records from other sources. Respect for original order stipulates that the interrelations among the records in a fonds established in the context of accumulation and use is to be preserved"* `[ICA-2]`.

Legacy tree standards like ISAD(G) had to express this inside a single hierarchy (`3.3.4 System of arrangement`), which forced archivists to choose one physical placement `[ICA-1]`. RiC-CM 1.0 solves the limitation by separating **Record Resource** (`RiC-E02`: `RiC-E03 Record Set`, `RiC-E04 Record`, `RiC-E05 Record Part` — intellectual groupings and content) from **Instantiation** (`RiC-E06` — the specific physical or digital file carrier) and linking them to **Agent** (`RiC-E07`) and **Activity** (`RiC-E15`) `[ICA-2]`. That graph model lets one file participate in multiple intellectual contexts (an artist's studio body of work *and* a group show *and* a catalogue essay) without duplicating or mixing the underlying creator records.

The Society of American Archivists' **Describing Archives: A Content Standard (DACS)** is equally explicit about the risk of flattening provenance by theme: *"Keeping the records of a given creator separate from other records (physically, intellectually, and in descriptive systems) has been an excellent mechanism to ensure that contexts of creation and maintenance are maintained"* — and *"This should not be taken as permission for archivists to create their own physical or intellectual order by subject, genre, form, or other facet -- doing so often destroys context"* `[DACS-1]`.

- **TEKA should** preserve each artist's provenance boundary as a first-class scope (in identity/matching keys and, where appropriate, folder layout) and model curator views — exhibitions, portfolios, thematic selections, and custom shot ordering — as non-destructive overlays in metadata and `.teka/` JSON (extending how `.teka/presentation.json` already stores covers and shot order without touching files; see `docs/71_STORAGE-CONTRACT.md`). **TEKA should not** mix different artists' works under shared title-only uniqueness keys or folders, and **should not** physically move or rename artist files just to express a curator's exhibition sequence.

### Finding 2.2 — Preserve deliveries as received ("parsimonious preservation") and document every intervention

The UK National Archives describes its born-digital approach as *"‘Parsimonious Preservation’: preserving the original as received and creating access copies in a more accessible format where necessary"* `[TNA-1]`. Because digital files lack physical boxes, *"record properties around veracity, accountability, authenticity and integrity are not found in the digital object itself, but in the metadata that accompanies it, which becomes inextricably bound with it"* `[TNA-1]`. When a delivery's original structure is missing or changed during curation, TNA instructs archivists to say so plainly: *"The arrangement field at series level is also the appropriate place to record that the original arrangement has been disturbed or that we may not able to restore it. The fact that a digital accumulation may not appear to possess any order whatsoever should also be documented at series level"* `[TNA-1]`.

Both ISAD(G) (`3.3.4 System of arrangement`: *"Note how these have been treated by the archivist"*) and DACS agree: *"Information about appraisal, custodial history, administrative interventions, restrictions, reformatting, or any other activity that has the power to change users’ understanding of records’ content or context should be faithfully documented and presented to the user"* `[ICA-1]`, `[DACS-1]`.

- **TEKA should** treat `<vault>/imports/<session>/` as an immutable record of what arrived — copying accompanying studio notes and text files (which F-014 found `DELIVERY_FAMILIES` currently skips) and storing each file's original relative path and filename in the session manifest/provenance record so later renames or rearrangements never erase original order. **TEKA should not** silently modify, prune, or overwrite source delivery folders, and **should not** rearrange files without leaving an audit trail in `ops.sqlite` / session metadata.

---

## 3. Handling a Second, Updated Artist Folder / Delivery

Artists routinely send a follow-up folder: unchanged photos mixed with a newly retouched master, corrected titles or dimensions, and two new works. In F-014, exact resends (`Blue Horizon`) skipped cleanly, while a retouched `study_a.jpg` fell through to creating a silent `_01` sibling (`study_40x30cm_master_wall_01.jpg`). Proven archival practice separates *recording the new delivery* from *updating the active archive record*.

### Finding 3.1 — Treat every follow-up delivery as a linked accrual, never an overwrite of the first delivery

ISAD(G) element `3.3.3 Accruals` and DACS element `5.4 Accruals` both treat subsequent arrivals as additions to custody rather than replacements of history. DACS defines it concisely: *"An accrual is an acquisition of archival materials additional to that already in the custody of the repository"* `[DACS-1]`. In ArchivesSpace, `accession.rb` links follow-up transfers via `related_accessions` (with relators `forms_part_of`, `has_part`, `sibling_of`) and `related_resources` — keeping **each delivery as its own dated Accession record** while tying all of them to the same intellectual Resource `[AS-1]`.

- **TEKA should** open every repeat delivery from an artist as a **new dated import session** under `<vault>/imports/<session>/` linked to the same artist person ID (and optionally the earlier session it updates). **TEKA should not** overwrite, merge into, or mutate an earlier import session folder.

### Finding 3.2 — Compare the three standard update mechanics and their trade-offs

Digital preservation tools handle repeat deliveries and updates using three distinct mechanics:

| Approach | How it handles updates | Plain-folder readability | Sync cost (Google Drive) | Auditability & trade-offs |
| :--- | :--- | :--- | :--- | :--- |
| **1. Separate Accrual / Append-Only** (ArchivesSpace, DACS `[AS-1]`, `[DACS-1]`) | Each transfer stays a separate accession record linked to the same collection/artist. | High — ordinary dated delivery folders. | Low — old sessions never change, so Drive does not re-upload them. | Simple and faithful to provenance; needs an explicit reconciliation step so active archive folders do not accumulate silent duplicates. |
| **2. Package Re-ingest** (Archivematica 1.18 `[AM-1]`) | Three explicit paths: **(a) Metadata only** (keeps original `dmdSec`, appends a new `dmdSec` with `STATUS="updated"`); **(b) Partial re-ingest** (rebuilds access DIP without touching preservation masters); **(c) Full re-ingest** (re-runs microservices; logs `CREATEDATE` / `LASTMODDATE`). | Moderate — wrapped in AIP/METS packages. | High on full re-ingest (rewritten packages trigger uploads). | Strong explicit distinction between metadata-only and pixel/file updates. Notably, *"Send AIP to backlog for re-arrangement during re-ingest"* is **not** supported `[AM-1]`. |
| **3. Forward-Delta Content-Addressed Versioning** (OCFL 1.1 `[OCFL-1]`) | Stores numbered immutable versions (`v1/`, `v2/`, …). A JSON `manifest` maps digest → immutable content path; each version's `state` maps digest → logical path (*"utilizes forward deltas to track the history of the object"*). | Low for humans inside `v1/content/<digest>`; designed for repository tools. | Low for unchanged files (deduplicated by digest), higher churn if many tiny manifests/dirs exist. | Cleanest automatic deduplication and full rollback history across both renames and pixel edits, but opaque as a browsable gallery folder tree. |

TEKA does not need to pick only one: it already has dated plain-folder sessions (`imports/<session>/`), pixel/content digests (`ImageDataHash` + PDQ), and an immutable-original rule (`docs/66_OBJECT-MODEL.md`). Combining those concepts yields **four explicit file buckets** whenever a curator imports a second delivery from an artist:

1. **Byte-identical unchanged file** (same SHA-256 / `ImageDataHash` + matching metadata) → skip idempotently (OCFL `manifest` deduplication; TEKA already does this for `Blue Horizon`).
2. **Same pixels, changed metadata** (same `ImageDataHash`, updated title/year/dimensions/caption) → show a metadata-only diff and let the curator accept, keep current, or merge — **without** re-copying or duplicating the image (Archivematica metadata-only re-ingest principle).
3. **Revised pixels of an existing work** (different `ImageDataHash`, matched by `AOSourceInvNo`, PDQ similarity, or original source filename) → **stop and ask** whether to (a) replace the active archive image while keeping the earlier version recoverable (in its original import session or explicit revision history) and recording `xmpMM:DerivedFrom` lineage, or (b) add it as a distinct shot/variant.
4. **Genuinely new work or text** → import normally as a new accrual item under that artist's person ID.

- **TEKA should** classify every file in a repeat artist delivery into those four buckets — unchanged, metadata-only update, revised pixel version, or new accrual — and require explicit user confirmation before replacing an active master or creating a revision. **TEKA should not** adopt OCFL's `v1/content/<digest>` directory layout inside `<vault>/<year>/` (it breaks TEKA's plain-folder browsing contract), and **should not** silently create `_01` suffix siblings when a retouched resend arrives (Core Rule 4: no downstream deduplication).

---

## 4. What This Changes for the Curator Build

Mapping these proven archival patterns directly onto F-014's verified findings (`CURATOR-MANY-ARTISTS-AUDIT-2027-01-01.md`) gives a clear checklist for upcoming Curator slices:

1. **Introduce stable person IDs** (e.g. `per_<uuid>`) stored durably and indexed by ID — not lowercased display name — and decouple vault-owner (`curator`) identity from the `artist` role (`isSelf` must not imply artist).
2. **Separate three agent-role slots end-to-end:** artwork maker(s) (`AOCreator` / `creators[]`, preserving co-authors), delivery sender/source (recorded on `session.json` and the import event, distinct from makers), and text author / image photographer (recorded on the text or media file).
3. **Fix credit and copyright template resolution** so `{artist}` resolves from the artwork's maker(s) rather than the vault owner / batch name.
4. **Preserve artist provenance boundaries in matching and folder allocation** so two artists' works with the same title, year, and dimensions — or two artists sharing a name — never silently merge or hit `NAME_KEY_COLLISION`.
5. **Keep curator arrangements non-destructive** (exhibitions, portfolios, multi-artist essays, custom sequences live in metadata/`.teka/` overlays), while keeping `<vault>/imports/<session>/` immutable with original relative paths recorded.
6. **Copy accompanying studio text files into import sessions** and add a many-to-many text-link model (`authorPersonIds`, `artistIds`, `artworkInvNos`, `eventIds`) so standalone curator essays are linked, searchable, and exportable — not stranded in "Other files".
7. **Replace silent `_01` resend siblings with four-way repeat-delivery reconciliation** (unchanged → skip; metadata-only diff → merge prompt; revised pixels → replace-with-lineage vs. new shot prompt; new file → accrual) inside a new linked dated import session.
8. **Update curator-aware outputs** (Portfolio work slides rendering `work.creators`, export-pack `captions.csv` adding `creator`, Website Kit supporting curator/multi-artist metadata instead of flagging a blank single `artist`, and event composition returning `'solo'` when a curator hosts one exhibiting artist).

---

## 5. Open Questions for the Owner

No design decision is made in this note. Before implementing the Curator migration, the owner should settle five choices:

1. **Folder layout for multi-artist curator vaults:** Should curator vaults namespace artwork folders by artist (e.g. `<vault>/<artist-slug>/<year>/<work>/`) to make *respect des fonds* visible on disk and prevent title collisions, or keep `<vault>/<year>/` with an artist prefix/disambiguator in folder and file stems?
2. **Where superseded image versions live:** When a curator replaces a work's active master with a retouched resend, is keeping the prior file intact inside its original `<vault>/imports/<earlier-session>/` folder enough, or should TEKA also expose a superseded/revision copy inside the vault (e.g. a history subfolder)?
3. **How imported artist profiles update:** When an artist sends a second folder with an updated `.teka/artist.json` (bio, links, contact), should TEKA store one snapshot per imported artist (e.g. `.teka/artists/<person-id>.json`) and show a field-by-field merge prompt on updates, or treat embedded XMP plus a curator-edited directory as authoritative?
4. **Where curator text links are stored:** Should standalone curator essays/notes carry their links (`author`, `artists`, `works`, `events`) inside YAML front-matter in the `.md` file (portable outside TEKA, edits the markdown file) or in a `.teka/` JSON manifest (keeps `.md` files byte-untouched)?
5. **Privacy default for delivery sender/source:** Following ISAD(G) `3.2.4` and DACS `5.2`, should delivery-sender / studio-source details stay private to the curator vault by default (excluded from Website Kit and public export packs)?

---

## 6. Cited Sources (Accessed 2027-01-01)

- **`[CA-1]`** CollectiveAccess 1.8 Documentation — *Primary Tables and Intrinsic Fields*: https://providence.readthedocs.io/en/latest/dataModelling/primaryTables.html
- **`[CA-2]`** CollectiveAccess Documentation — *Configuring Relationship Types* & *Default Installation Profile (`default.xml`)*: https://docs.collectiveaccess.org/providence/user/editing/config_rel_types · https://raw.githubusercontent.com/collectiveaccess/providence/master/install/profiles/xml/default.xml
- **`[AS-1]`** ArchivesSpace Official Source Repository — JSONModel Schemas & Enumerations:
  - `enums/en.yml`: https://github.com/archivesspace/archivesspace/blob/master/common/locales/enums/en.yml
  - `abstract_archival_object.rb`: https://github.com/archivesspace/archivesspace/blob/master/common/schemas/abstract_archival_object.rb
  - `accession.rb`: https://github.com/archivesspace/archivesspace/blob/master/common/schemas/accession.rb
  - `resource.rb`: https://github.com/archivesspace/archivesspace/blob/master/common/schemas/resource.rb
  - `event.rb`: https://github.com/archivesspace/archivesspace/blob/master/common/schemas/event.rb
  - `note_bibliography.rb`: https://github.com/archivesspace/archivesspace/blob/master/common/schemas/note_bibliography.rb
- **`[TMS-1]`** U.S. National Archives and Records Administration (NARA) — *Privacy Impact Assessment: Presidential Libraries Museum Collections Management Database – TMS® (The Museum System)* (`MCMD-TMS`): https://www.archives.gov/files/privacy/privacy-impact-assessments/mcmd-tms.pdf *(Note: Gallery Systems' proprietary manuals/data dictionary are not publicly accessible; internal SQL table names are marked **unverified**.)*
- **`[ICA-1]`** International Council on Archives (ICA) — *ISAD(G): General International Standard Archival Description (Second Edition, 2000)*: https://www.ica.org/app/uploads/2024/01/CBPS_2000_Guidelines_ISADG_Second-edition_EN.pdf
- **`[ICA-2]`** International Council on Archives (ICA) — *Records in Contexts Conceptual Model (RiC-CM 1.0)*: https://www.ica.org/app/uploads/2024/01/ric-cm-1.0_0.pdf
- **`[DACS-1]`** Society of American Archivists (SAA) — *Describing Archives: A Content Standard (DACS)*:
  - Statement of Principles: https://github.com/saa-ts-dacs/dacs/blob/master/04_statement_of_principles.md
  - `3.2 System of Arrangement`: https://github.com/saa-ts-dacs/dacs/blob/master/06_part_I/04_chapter_03/02_system_of_arrangement.md
  - `5.2 Immediate Source of Acquisition`: https://github.com/saa-ts-dacs/dacs/blob/master/06_part_I/06_chapter_05/02_immediate_source_of_acquisition.md
  - `5.4 Accruals`: https://github.com/saa-ts-dacs/dacs/blob/master/06_part_I/06_chapter_05/04_accruals.md
- **`[TNA-1]`** The National Archives (UK) — *Our digital cataloguing practices*: https://www.nationalarchives.gov.uk/professional-guidance-and-services/cataloguing-practices/digital-cataloguing-practices/
- **`[AM-1]`** Archivematica 1.18 User Manual — *Ingest (Re-ingest AIP)* & *Archival Storage*: https://www.archivematica.org/en/docs/archivematica-1.18/user-manual/ingest/ingest/ · https://www.archivematica.org/en/docs/archivematica-1.18/user-manual/archival-storage/archival-storage/
- **`[OCFL-1]`** Oxford Common File Layout (OCFL) — *Specification 1.1*: https://ocfl.io/1.1/spec/
