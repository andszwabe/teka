# Audit: Many Artists Under One Curator (F-014)

**Date:** 2027-01-01 · **Base commit:** `378e9efe298d6456d39a7b1251141653cef781b5` · **Profile audited:** Curator vault aggregating many imported artists' material  
**Harness:** [`tests/audit/curator-many-artists-audit.test.ts`](../../tests/audit/curator-many-artists-audit.test.ts) (synthetic, deterministic, privacy-safe — zero real people, zero committed media)

---

## One-Page Result (Plain Language)

### Verdict

Supporting many artists under one curator is **not a small, local fix**. It requires a **data-model, storage, and export migration** across person identity, artwork matching/folders, import forms, curator texts, Portfolio, and export packs. Because TEKA is still pre-1.0 (D-162), we have full freedom to make this foundation right before `1.0.0` locks on-disk and export contracts.

### What Works Today

- **Source deliveries stay untouched.** All 21 files across 5 synthetic deliveries and 6 curator texts were byte-identical (same size and SHA-256) before and after running import, People, Events, Portfolio, and export paths.
- **Exact resend deduplication works.** Re-importing byte-identical files from an earlier delivery (`Blue Horizon`) is skipped cleanly without duplicating files.
- **One person can hold multiple roles.** In People, `Mira Valen` appears once with both `artist` and `curator` roles.
- **Events support multiple curators and multiple artists.** `"Shared Ground"` keeps both curators (`Mira Valen`, `Soren Lind`), links artworks from different artists, and picks up accompanying texts stored inside its event folder (`exhibition-text.md`, `press-release.md`, `shared-ground-essay.md`).
- **Two outputs already include artist names per work.** The inventory CSV includes a `creator` column, and each Website Kit work page (`works/<id>.md`) renders an `Artist:` line.
- **Core safety layers are artist-agnostic.** Content hashing, conflict-copy detection, visual provenance/PDQ, WAL crash-safe transactions, covers/ordering, color pipeline, and disagreement detection have no "vault owner = artist" assumptions.

### What Breaks Today

1. **Two artists with the same name are silently merged.** TEKA has no stable person ID. People, event participants, and contributor lists all key by lowercased name, so two distinct people named `Alex Novak` collapse into one person holding every work from both (`Blue Horizon`, `Clay Vessel`, `Red Interval`, `Study`) and one participant row on `"Shared Ground"`.
2. **The curator is forced to be an artist.** `listPeople()` puts the vault owner first, marks them `isSelf: true`, and gives them the `artist` role even when the vault role is `curator` and they made zero works.
3. **Different artists cannot safely share an artwork title.** When the second `Alex Novak` brings a `"Study"` (2025, 40 × 30 cm), TEKA either silently merges it onto the first artist's artwork (no inventory number given) or refuses it with `NAME_KEY_COLLISION` (explicit inventory number given). Neither path considers who made the work.
4. **Import cannot assign an artist per work, and drops co-authors.** The import draft form has no per-card creator field, and `planIngest` constructs artwork entries with only `creator`, dropping co-authors from `creators[]` (e.g. `Paper Fold II` loses `Alex Novak`, keeping only `Mira Valen`).
5. **Credit and copyright stamp the curator instead of the artist.** Templates such as `© {artist}` and `© {artist}, {year}` fill `{artist}` from the batch/vault name (`Soren Lind`), not from each work's creator (`Alex Novak`), stamping `© Soren Lind` and `© Soren Lind, 2025` onto another artist's photos.
6. **An updated resend silently creates a duplicate sibling file.** When a photographer resends a slightly retouched `study_a.jpg` for the same work, TEKA neither replaces the earlier version nor links a revision — it writes a `_01` suffix sibling (`study_40x30cm_master_wall_01.jpg`) beside the original.
7. **Studio texts are dropped on copy, and standalone curator texts have no multi-artist link.** `confirmImport` ignores `.md` text files in studio deliveries (`artist-studio-note.md` is not copied into `edited/`). Standalone curator texts — including a text covering two artists (`02-mira-valen-two-artists-essay.md`) — land in "Other files" with no link to artists, works, or events, and are omitted from packs and the Website Kit.
8. **Single-artist shows in a curator vault are mislabelled `"duo"`.** Composition assumes the vault owner is always exhibiting, so 1 non-self participant counts as `duo` instead of `solo`.
9. **Portfolio, Packs, and Website Kit assume one vault artist.** There is one `.teka/artist.json` and one top-level `artist` in snapshots and `catalogue.json`. When blank on a curator vault, the Website Kit warns that the artist name is missing. Worse, Portfolio slides never show `work.creators` (0 work slides showed any artist name), and export-pack `captions.csv` has no `creator`/`artist` column.

### Migration Scope & Recommended Direction

This is a **storage, identity, and export migration**, not a local patch:

1. **Person identity (schema + XMP):** introduce stable person IDs (separate from display names) in both metadata and the disposable SQLite index, allow multiple artists per vault without forcing the owner to be an artist, and stop keying `people`, `event_participants`, and `Contributor` by display name alone.
2. **Artist-scoped works & resends (ingest + naming):** add per-card `creators[]` to `CardDraft`/import sessions, preserve `creators[]` in `planIngest`, resolve credit/copyright `{artist}` from the work's creator(s), scope title/folder collision checks by artist (or stable work/person ID), and design explicit resend/revision handling instead of silent `_01` siblings.
3. **Curator texts (storage + reachability):** define how standalone texts link to one or more artists, works, or events (including multi-artist essays) and copy accompanying texts in studio imports.
4. **Curator-aware Portfolio & exports (schema + templates):** support multi-artist / curator vault attribution in `.teka/`, render `work.creators` on Portfolio slides, add `creator` to pack `captions.csv`, include linked curator texts in packs/Website Kit, and fix `deriveEventComposition()` when no artist is `isSelf`.

---

## Detailed Findings by Inspected Area

| Area | Finding | Severity | Evidence | Proposed change |
| :--- | :--- | :--- | :--- | :--- |
| **Vault & Profile** | `src/core/profile/artist-info.ts:21` & `src/core/profile/artist-portrait.ts:163-164,183,223-224` — Single `.teka/artist.json` and `.teka/artist-portrait.jpg` assume one artist owns the vault. | High | Curator vault returns `artistProfile.artistName === ""` and `artistInfo.info.name === ""`. | Add vault-owner profile distinct from a list/directory of represented/imported artists (each with a stable person ID). |
| **Vault & Profile** | `src/core/profile/vault-profile.ts:97-115` & `src/core/archive-service.ts:1300-1325,2103-2155` — Vault role `'curator'` suppresses synthesizing `artistName` from `displayName`, leaving a single empty artist profile while `createVault` still writes one `artistProfile`. | Medium | `vaultRole: "curator"`, `vaultArtistProfileName: ""`, `vaultArtistInfoName: ""`. | Decouple vault owner metadata (curator/gallerist identity) from default artwork creator metadata. |
| **Import Session & Copy** | `src/core/import-session/copy.ts:80,295,434` — `DELIVERY_FAMILIES` is `['raw', 'raster', 'sidecar']` and omits `'text'`. | Medium | `artist-studio-note.md` in Delivery 1 was not copied into `imports/<session>/edited/` (`importSessionCopiedStudioNote: false`). | Include accompanying text files in session copy (or copy them via a dedicated `texts/` slot) so studio notes are not silently skipped. |
| **Import Session & Copy** | `src/shared/ingest-draft.ts:66,702` & `src/shared/card-draft-session.ts` — `CardDraft` has no `creator`/`creators` field; `sessionArtworksFromDrafts` fills `creator` only from `defaults.artistName`. | High | `importSessionHasPerCardCreator: false`. A multi-artist import session cannot assign different artists to shots. | Add `creators: string[]` (and future person IDs) to `CardDraft`, describe patch serialization, and `sessionArtworksFromDrafts`. |
| **Import Session & Copy** | `src/core/metadata/embedded-fields.ts:49-155` — Reads `XMP-dc:Creator` as photographer, does not surface `ArtworkOrObject[].AOCreator` as editable artwork creator fields. | Medium | Code inspection of `embeddedFileFields()`. | Surface `AOCreator` (and `AOSourceInvNo`) into `EmbeddedFileFields` and prefill per-card artwork creators. |
| **Ingest Planning & Matching** | `src/core/ingest/ingest-engine.ts:1262-1287` — `planIngest` constructs `artwork: ArtworkObjectEntry` with `creator` only, dropping `provided.creators`. | High | Joint work `Paper Fold II` passed `creators: ['Mira Valen', 'Alex Novak']`; after ingest + rescan, `jointWorkCreatorsAfterIngest: ["Mira Valen"]`. | Copy and normalize `creators: resolveCreators(provided)` into the planned `ArtworkObjectEntry`. |
| **Ingest Planning & Matching** | `src/core/ingest/ingest-engine.ts:943,1177,1425,1456` — Credit/copyright templates resolve `{artist}` from `batchArtistName` (`Soren Lind`), ignoring `artwork.creator` (`Alex Novak`). | High | Planned Delivery 1 metadata produced `credit: "© Soren Lind"` and `copyright: "© Soren Lind, 2025"` on Alex Novak's work. | Resolve `{artist}` from the work's own creator(s) when present; only fall back to vault `artistName` on single-artist vaults. |
| **Ingest Planning & Matching** | `src/core/ingest/ingest-engine.ts:815-865` — Resend idempotency checks exact content; a retouched resend of the same work falls through to `seq += 1`, writing a `_01` suffix sibling. | High | Delivery 2 `Blue Horizon` skipped idempotently (`true`), while retouched `study_a.jpg` planned `study_40x30cm_master_wall_01.jpg` (`resendStudyCreatesSuffixSibling: true`). | Detect resend / revision candidates (same work + matching PDQ / source filename) and prompt replace / version / keep-both instead of silent `_01` duplication. |
| **Ingest Planning & Matching** | `src/shared/title-matcher.ts:161-237` & `src/core/ingest/ingest-engine.ts:507,679-719,1366-1376` — Title matching and `NAME_KEY_COLLISION` ignore artist identity. | Critical | Artist 2's `"Study"` (2025, 40 × 30 cm): draft layer merged to `TK-25-ALEXA-STUDY` (`true`); `planIngest` with no `invNo` merged to `TK-25-ALEXA-STUDY` (`true`); `planIngest` with `TK-25-ALEXB-STUDY` failed with `NAME_KEY_COLLISION`. | Include artist/person ID in artwork matching, uniqueness keys, and folder allocation (e.g. per-artist namespace or explicit disambiguator). |
| **Naming & Folder Layout** | `src/core/naming/engine.ts:154-175,198-252` & `src/core/artworks/artwork-rename.ts:127-130` — Folder and file stems encode only `<title-slug>_<dims>`, with no artist segment, and rename checks siblings only by folder name inside `<year>/`. | High | Same title + year + dims from two artists collide directly at `<vault>/2025/study_40x30cm/`. | Define curator vault folder layout (e.g. `<vault>/<artist-slug>/<year>/...` or artist-disambiguated stems) and update rename sibling checks accordingly. |
| **People & Identity** | `src/core/archive-service.ts:8471-8487` & `src/core/db/queries.ts:1062-1175` — `listPeople()` passes the vault owner as `selfName`; `buildPeopleSummaries()` always emits `selfName` first with `isSelf: true` and role `'artist'`. | High | Curator `Soren Lind` (`role: 'curator'`, 0 artworks) is row 0 with `isSelf: true`, `roles: ["artist", "curator", "text_author"]`, `artworkCount: 0`. | Only mark/add `selfName` with role `'artist'` when the vault owner is an artist or has authored works; distinguish curator owner from artists. |
| **People & Identity** | `src/core/db/queries.ts:1062-1175`, `src/core/db/schema.ts:156`, `src/core/db/database.ts:1869-1874,2059`, `src/shared/creators.ts:12-34`, `src/core/metadata/write-plan.ts:569-592`, `src/core/metadata/reader.ts:510-539` — No stable person ID anywhere; every table and serializer deduplicates by normalized display name. | Critical | Two distinct `Alex Novak` artists collapsed into `alexNovakPeopleRows: 1` owning `["Blue Horizon", "Clay Vessel", "Red Interval", "Study"]`. `sharedGroundParticipantCount: 2` (should be 3). | Mint stable person IDs (e.g. `per_<uuid>`), store in XMP/vault directory and index tables, and key `event_participants` and `People` by `person_id`. |
| **Events & Composition** | `src/shared/event-participants.ts:16-23`, `src/core/metadata/reader.ts:538-539`, `src/core/metadata/write-plan.ts:357-360` — `deriveEventComposition()` treats 1 participant as `'duo'`, assuming an un-listed vault-owner artist is always participating. | Medium | `deriveEventComposition([{ name: 'Mira Valen' }]) === "duo"` instead of `"solo"`. | Pass vault-owner participation explicitly (or check `isSelf`) so a curator vault hosting a 1-artist show classifies as `'solo'`. |
| **Curator Texts** | `src/core/db/queries.ts:295-370,925-935` & `src/core/export/exporter.ts:44-63` — Accompanying texts are linked only if placed inside an event's `default_folder_path`; no schema exists to link a text to multiple artists or artworks. | High | `02-mira-valen-two-artists-essay.md` (and texts 3–5) all landed in `standaloneCuratorTextsInOther`; `dualArtistTextInEventTexts: false`. | Introduce a lightweight text record/front-matter link format supporting `eventIds`, `artistIds`, and `artworkInvNos` (many-to-many). |
| **Portfolio** | `src/core/portfolio/store.ts:202`, `src/core/portfolio/snapshot.ts:465,1113`, `src/electron/portfolio/catalogue-input.ts:62-135` — Single `master.json` and single top-level `artist` field. | High | `portfolioSnapshotArtistName: ""` on curator vault; `snapshot.works` carries 6 works across multiple artists. | Allow curator/multi-artist intro metadata (or per-artist portfolio scope) instead of a single `artist` object. |
| **Portfolio** | `src/core/portfolio/compose.ts` & `src/core/portfolio/text.ts` — Composer never renders `work.creators` on work slides. | High | `portfolioDeckWorkSlidesWithCreatorText: 0` across all 6 multi-artist works in the composed deck. | Render `work.creators` on work captions/metadata lines whenever a deck has multiple artists (or when configured). |
| **Export Packs & Share** | `src/core/export/exporter.ts:307-360` — Destination pack `captions.csv` header is `title,year,dimensions,medium,filename` (no `creator`/`artist` column), and `includeTexts` only walks matched stack folders and matched event folders. | High | `packCaptionsHeader: "title,year,dimensions,medium,filename"`; `packIncludesDualArtistText: false`. | Add `creator` (and optional `credit`/`copyright`) to `captions.csv` and include curator texts linked to exported artists/works/events. |
| **Export Packs & Share** | `src/core/export/exporter.ts:146-160,282` — `uniqueName()` still invents `_01` deduplication suffixes downstream instead of asserting uniqueness (Core Rule 4). | Low | Code inspection of `collectShareFiles()` and `collectPackContents()`. | Replace silent deduplication with upstream artist-scoped unique naming plus an assertion. |
| **Website Kit** | `src/core/website/kit.ts:163` & `src/core/website/summary.ts:134,178` — `catalogue.json` carries a single top-level `artist: { name }` and `summarizeWebsiteKit` flags blank artist name as missing. Curator texts are never exported. | Medium | `websiteKitArtistName: ""`, `websiteKitMissingArtistName: true`, `websiteKitIncludesAnyCuratorText: false` (while `works/<id>.md` **does** include `- Artist:`). | Add curator/multi-artist site metadata (e.g. `curator` / `artists[]`) and optionally export linked curator texts as readable pages. |
| **Renderer / IPC** | `LeftSidebar.tsx:167,188,666,755`, `PeopleView.tsx:178,214,281`, `App.tsx:3874`, `IngestWizard.tsx:189-198,1879,1977`, `FirstRunIdentityGate.tsx:67-73,285`, `WebsiteExportReview.tsx:53` — UI copy and selection assume one `isSelf` artist (`people.find(p => p.isSelf)`) and one `artistProfile.artistName`. | Medium | Static grep across `src/renderer/` and `src/electron/`. | Update UI labels and selectors to distinguish vault owner (curator) from artists once core person IDs land. |

### Clean Inspected Areas ("None Found")

| Area | Result |
| :--- | :--- |
| `src/core/identity/` (pixel/content hashing & conflict-copy detection) | **none found** |
| `src/core/provenance/` (PDQ & RAW-to-export visual lineage) | **none found** |
| `src/core/transactions/tx-engine.ts` & `src/core/db/ops-db.ts` (WAL staging/commit/recovery) | **none found** |
| `src/core/vault/presentation.ts` (covers & shot ordering) | **none found** |
| `src/core/imaging/` (color pipeline & thumbnails) | **none found** |
| `src/core/db/disagreements.ts` (per-work/event disagreement detection) | **none found** |
| `src/core/export/exporter.ts` (`exportInventoryCsv`) | **none found** (already emits a `creator` column joined with `; `) |

---

## Synthetic Vault Specification & Byte-Identical Delivery Proof

Reproduce with:

```bash
SHARP_IGNORE_GLOBAL_LIBVIPS=1 npx vitest run tests/audit/curator-many-artists-audit.test.ts
```

Both tests pass (`2/2`):
1. Runs the entire synthetic curator vault through `runImportCommand`, `ArchiveService.createVault`, `planIngest`/`executeIngestPlan`, `ArchiveService.rescanArchive`, `listPeople`, `listEvents`, `listEventDetail`, `getOtherFileStacks`, `collectCatalogueInput`/`buildPortfolioSnapshot`/`composeDeck`, `exportInventoryCsv`, `exportDestinationPack`, `exportSharePackFolder`, `exportSharePackZip`, and Website Kit `planWebsiteKit`/`renderWebsiteKit`/`summarizeWebsiteKit`.
2. Repeats the entire run in a second isolated temp directory and asserts exact equality of both `manifestBefore`, `manifestAfter`, and `summary`.

### Verified Delivery & Curator-Text Manifest (identical before and after run, and across both runs)

| File (relative to temp corpus root) | Bytes | SHA-256 (before == after) |
| :--- | ---: | :--- |
| `curator-texts/01-soren-lind-shared-ground-essay.md` | 99 | `6ac92aa1b61bab6aa85f58b9d6850f33fc8fce7ada39625a56d6b65be6b4f017` |
| `curator-texts/02-mira-valen-two-artists-essay.md` | 146 | `7b270e650999741d174f55563f21065078893c6b14d0cc81cebb855aeff61964` |
| `curator-texts/03-soren-lind-alex-novak-a-note.md` | 97 | `2258e8be9d5d5a021ad40b9fe7c10e0c5d6861462adaf4cf22255bbf25a152e5` |
| `curator-texts/04-soren-lind-alex-novak-b-note.md` | 99 | `f894b443b79aecaad69b2045ecc47f25736dc5416729c48aabccfa74dc92176f` |
| `curator-texts/05-soren-lind-mira-valen-bio.md` | 116 | `2bf4020f204e30832966de01154b81e6aea21ed1290dba436306d760f254124c` |
| `curator-texts/06-soren-lind-shared-ground-press-release.md` | 152 | `ce4e7ccf49f2d9c15fa607315f2c76b785e66370053d586609560783dc34971f` |
| `deliveries/01-alex-novak-a-studio/artist-studio-note.md` | 85 | `1332eab24c47fd44b4ed47b07e1a3a76943b4f81459e6f9491b958705892dd74` |
| `deliveries/01-alex-novak-a-studio/blue-horizon_master.jpg` | 12549 | `9c189b1766d13b995fc3e9348dbc2ddb72159bd7e163b40ba9efd8e5fe751df3` |
| `deliveries/01-alex-novak-a-studio/blue-horizon_web.jpg` | 10371 | `de2501f503c676510251ca9def1d02a077b8b7704b46e4b552f9a2381915a801` |
| `deliveries/01-alex-novak-a-studio/study_a.jpg` | 12999 | `f677ad6ff24536232e06d509745d0e23f2b736777e33d9db6803e8e78f9a89d8` |
| `deliveries/02-alex-novak-a-resend/blue-horizon_master.jpg` | 12549 | `9c189b1766d13b995fc3e9348dbc2ddb72159bd7e163b40ba9efd8e5fe751df3` |
| `deliveries/02-alex-novak-a-resend/blue-horizon_web.jpg` | 10371 | `de2501f503c676510251ca9def1d02a077b8b7704b46e4b552f9a2381915a801` |
| `deliveries/02-alex-novak-a-resend/red-interval.jpg` | 12909 | `50a51608b3f568cb5ccfb9da96455d9634d65521c86731d44078fddb32d135c3` |
| `deliveries/02-alex-novak-a-resend/study_a.jpg` | 12811 | `06c73e6c201051b95c346b1b54b488a863296e83989ed0184a472e2821c0d73e` |
| `deliveries/03-alex-novak-b-studio/clay-vessel.jpg` | 12808 | `d3cf808e8e9efa0ab470a6bb00f211c378b5befa40f831b7aaf17d6512095a46` |
| `deliveries/03-alex-novak-b-studio/study_b.jpg` | 13159 | `36c09958bfba67ea9827cc01305e12c97c1f2d9cb7d0670dae963ff21651f6e3` |
| `deliveries/04-mira-valen-studio/paper-fold-i.jpg` | 12809 | `465284274679d99f37eecc909a8eb6cd333c6c6a45726fcc0b355713872ea4ff` |
| `deliveries/04-mira-valen-studio/paper-fold-ii.jpg` | 12945 | `4387ef600c3bb8140c6bdfb3dfd578f476f5cf8f71e20a06ea0dec94058119c8` |
| `deliveries/05-shared-ground-exhibition/install-01.jpg` | 12996 | `4839e48bbf1ff9bdbaabbe87cee5cf4b1e1ca1fd7964a9265ed8d0f53001f941` |
| `deliveries/05-shared-ground-exhibition/install-02.jpg` | 12770 | `b1ed4410f33107bf403ba43f9abbe3a76eebd18787f069a368df93c2027cf150` |
| `deliveries/05-shared-ground-exhibition/shared-ground-essay.md` | 89 | `ac2fd42fd021e39eb45961dbdefe5324a5ec723347c0747d145c1c034ea28be1` |

*Total: 21 files (15 delivery files across 5 folders + 6 curator texts), 0 bytes modified.*
