# 56 — Field model, keywords and terminology

**Status: Historical.** Pre-implementation specification prepared 2026-11-28. Subsequently implemented; point-in-time file/line
references below (such as `IngestWizard.tsx:2097` and `StackCard.tsx:47`) are obsolete. Current behaviour lives in
`src/core/metadata/` and `docs/60_XMP-NAMESPACE-ARCHITECTURE.md`. Later decisions are logged in `docs/DECISIONS.md`.

---

## 1. Terminology — settled

| Concept | UI label (TEKA) | Stored / internal | Exported as (NIL sheet) |
| --- | --- | --- | --- |
| painting, photograph, sculpture, installation | **Type** | `artworkType(s)` | Artwork type |
| oil on canvas, archival pigment print | **Medium** | `medium` + `mediumParts[]` | Medium |
| a show / fair / off-site / online project | **Event** | `events` | Exhibition (one row per event) |
| exhibition photographs | **View** (plural **Views**) | `shotVariant = 'view'` | Installation views (folder `01_Inst_Views_Retina_4000px`) |
| descriptive words | **Keywords** | `keywords[]` | Keywords |

**Technique → Medium is now the app-wide word.** Audit on 2026-11-28 found the rename is effectively already true:

- the ingest panel already prints the label `Medium` (`IngestWizard.tsx:2097`);
- `captions.csv` already ships a `medium` column;
- no user-facing "Technique" string remains in `src/`, `scripts/` or the current docs;
- the only leftover is a local variable `technique` in `StackCard.tsx:47` (cosmetic rename).

Rule going forward: **Type answers "what is it", Medium answers "what is it made of".** Nothing else is renamed.

---

## 2. Keywords — the model

**Decision (D-17):** keywords are a first-class artwork field, a multi-value list, stored per artwork and inherited by
every file in the artwork's stack. Ranked above captions in importance.

### 2.1 Storage

- **Canonical store:** the artwork record in TEKA's dual-layer metadata block — `keywords: string[]`.
- **Mirrored into the files** as the industry-standard pair, written in one ExifTool call:
  - `XMP-dc:Subject` — a Bag of text, the field Lightroom, Capture One and every DAM reads as keywords;
  - `IPTC:Keywords` — the same list in the older IIM block, for older software and NIL-era workflows.
- **Verified with the ExifTool build we ship** (`exiftool-vendored` 39.4.0): `-Keywords="blue" -Keywords="night sky"`
  produced `[IPTC] Keywords: blue, night sky` **and** `[XMP-dc] Subject: blue, night sky`, and both round-trip as
  multi-value lists with `-sep`. Writing one writes both.
- **No sidecar files.** Consistent with the archive rule: keywords ride inside the image.

### 2.2 Atomicity — Obsidian's hashtag rules are the spec

**Decision (D-23, superseding the earlier "spaces allowed" idea):** a keyword follows the same format the owner already
uses for Obsidian tags, which is also what Instagram taught every user.

Allowed characters: **letters, digits, underscore `_`, hyphen `-`, and forward slash `/`** (nested keywords, should we
ever want them), plus Unicode letters. **No spaces.** A tag must contain **at least one non-numerical character**
(`#1984` is invalid, `#y1984` is fine). Matching is **case-insensitive**, and the first spelling seen is the one
displayed.

**The sanitizer runs while typing**, not after:
- a space becomes a hyphen (`night sky` → `night-sky`);
- any other disallowed character is dropped as it is typed;
- a leading `#` is accepted and stripped (it is an affordance, not data);
- input that is all digits is refused with a hint, not silently mangled;
- consecutive hyphens collapse; leading/trailing hyphens are trimmed.

This is stricter than IPTC would allow (IPTC happily stores `night sky`), and that is deliberate: one rule everywhere
means the same string can be typed in the app, typed as an Obsidian tag, and read by NIL without a translation step.
Multi-word ideas use `#kebab-case` or `#camelCase`, exactly as Obsidian documents.

### 2.3 Interaction

- Type → **autosuggest** from (a) keywords already used in the active vault, (b) vocabulary seeded from medium/type/
  venue terms, (c) the current artwork's siblings. Case-insensitive, prefix matches first, then substring.
- **Enter, comma or space commits** → the text is sanitised, becomes a pill, and focus stays in the field.
- **Backspace on an empty field** removes the last pill.
- Deduplication is case-insensitive; the first spelling is displayed.
- Pills are removable by click; the whole set is editable after ingest, in the details panel.
- Keywords live on the **artwork step**, not the file step — one artwork, one keyword set, inherited by every file in
  the stack.

### 2.4 Export

- `NIL_Ingest_Sheet` → `Keywords` column, comma-separated, no `#`, hyphens intact.
- `captions.csv` → gains a `keywords` column (same separator).
- Nothing else consumes them yet.

### 2.5 Explicit non-goals (now)

- No automatic keyword generation or vision-based suggestions (deferred; see D-09 in the vault log).
- No keyword hierarchies (`lr:hierarchicalSubject`) — flat list only. Revisit only if artists ask for `series|work`.

---

## 3. Order and cover

**Decision (D-05, D-06).** Importance is expressed as an explicit order, and the cover is whatever is first.

- Each stack and each event keeps an **integer `order`** per member. Order changes **only** by an explicit user action
  (drag, or "Set as cover"); never as a side effect of sorting the grid by date, name or size.
- **Cover = the member with the lowest `order`** in that event. No `coverImage` column, so the cover can never disagree
  with what the grid shows.
- The first item carries a small **cover badge**; "Set as cover" is a move-to-front, nothing more.
- Filenames are **not** rewritten when order changes. A separate, explicit action ("apply order to filenames") may
  later renumber `_01…_NN`; it must be a visible command, not a consequence of dragging.

---

## 4. Tier 1 fields — what the NIL handoff needs

Artwork:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `edition` | text + type-aware default | no | painting/drawing/sculpture default `Unique` and stay collapsed; photography/print/multiple/video open an edition input suggesting `1/5` + `+ AP`. Always editable (D-12) |
| `keywords` | list (pills) | no | §2 |
| `series` | text | no | NIL has it; useful for bodies of work |
| `captionExtra` | text | no | the extra line shown under a shared image |
| `websiteVisible` | bool | no | NIL "Websites" flag; default off until the artist opts in |
| `order` | int | no | §3 |

Event:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `category` | select | no | seeded with NIL's five: Gallery · Museum · Fair · Auction · Online & Projects (our vocabulary stays free-text-editable) |
| `soloShow` | bool | no | NIL has the same boolean |
| `loan` | bool | no | works shown are loans, not gallery stock |
| `includeInSummaries` | bool | no | NIL equivalent; controls appearance in artist PDF summaries |
| `curators` | list | no | plural — NIL has a list, our current model has one |
| `websiteVisible` | bool | no | as above |

Artist:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `bio` | long text | no | Markdown; NIL field |
| `cv` | long text | no | NIL has both a CV text field and CV attachments — we keep the text and allow a PDF |
| `pdfs[]` | file + role | no | role ∈ Biography · Bibliography · CV · Selected texts (NIL's four, adopted 1:1) |

---

## 5. Tier 2 fields — text vs document

Rule (D-11): **text the artist writes is a text field; a document someone else wrote may be attached as a file.**
Per field:

| Field | Input | Why |
| --- | --- | --- |
| `description` | long text | the artist's own words about the work |
| `technicalDescription` | long text **+ optional file** | artist writes it; fabricator/framer specs often arrive as a PDF |
| `equipment` | long text | installations: projector, screen, dimensions of gear — artist's text |
| `installationInstructions` | long text **+ optional file** | artist writes the steps; galleries often want a printable |
| `exhibitions` | **structured list** (title · venue · year) | better than NIL's free prose; exports as one line per entry |
| `literature` | **structured list** (author · title · publisher · year) | same reasoning |
| `notes` | long text | internal only, never exported |

Deliberate difference from NIL: NIL keeps exhibitions and literature as free text. We keep them structured and flatten
them at export — the registrar gets the same string, the artist gets sortable data.

---

## 6. Whereabouts (proposed, pending confirmation)

NIL has a sold checkbox. We want to be able to answer "where is this work, and who has it" without prose.

- `whereabouts.status` — enum: `in_studio` · `on_consignment` · `sold` · `gifted` · `destroyed` · `lost`
- `whereabouts.holder` — free text or a linked contact (gallery, collector, institution)
- Optional, never required, collapsed under an "Administration" disclosure; excluded from public/NIL exports by default.

---

## 7. NIL mapping — the sheet

**Tab `Exhibition`** (one row per event): Title · Start date · End date · Category · Location (venue name) · Contact ·
Curators · Solo show · Loan · Include in summaries · Website · Press release (Markdown text).
**Tab `Artworks_Inventory`** (one row per artwork): Inventory # · Artist · Title · Series · Year · Artwork type ·
Medium · H cm · W cm · D cm · Edition · Keywords · Caption extra · Description · Technical description · Equipment ·
Installation instructions · Exhibitions · Literature · Whereabouts · Website · Shot files · Include in export · Cover.

Notes: NIL's `Location` on an exhibition is the **venue name**, not a city — the city rides inside that text. An
artwork's physical location is not on NIL's artwork form at all (it is driven by their Shipping module), so our
`whereabouts` is exported as free text in a notes column, not as a NIL field.

---

## 8. Deferred — other NIL modules, to learn from later

Recorded 2026-11-28 at the owner's instruction ("note that down for the future, not now"):

- **Groups** — NIL's portfolios, price lists and label sheets; conceptually closest to our export packs.
- **Viewing rooms** — private online presentations assembled from an exhibition or a selection.
- **Biblio** — publications, scans, PayPal buttons on the public site.
- **Shipping / Customs** — crate dimensions and movement history; the only place NIL holds an artwork's location.
- **Interests** — a per-contact record of what a client asked about.

Explicitly out of scope permanently: offers, sales, invoices, production costs, customs declarations.

---

## 9. Open questions for a registrar session

1. Which fields does NIL actually mark required on save? (Nothing on the public screenshots is starred.)
2. What does `Edit` mode reveal that the read-only view hides?
3. How are the `Inst. Views` and `Images` tabs structured — order, captions, per-image toggles?
4. Do they import a spreadsheet at all, or is everything typed?
5. What do they do with a photographer's delivery today, step by step, and where does it hurt?
