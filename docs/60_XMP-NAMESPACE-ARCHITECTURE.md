# 60 — The `teka:` namespace: URI, properties and proof

**Status:** specified 28.11.2026 from research on moving TEKA application state out of `dc:subject`. **Implemented**
(`packaging/teka.config`, `src/core/metadata/namespace.ts`, `write-plan.ts`, `reader.ts`, `provenance-seal.ts`).

---

## 1. What the second pass settled

1. **There is no industry "app state" schema.** ISO 16684-1 custom XMP namespaces *are* the sanctioned extension
   mechanism. `xmpNote` is not a scratchpad — it is reserved for ExtendedXMP packet splitting.
2. **The namespace URI must be `http://`, not `https://`.** Adobe's XMP Toolkit SDK is reported to reject `https`
   namespace URIs; every standard XMP namespace uses `http`. Complying costs nothing.
3. **Registration happens in an ExifTool user-defined config** (`packaging/teka.config`, loaded with `-config`), which
   gives typed properties and correct RDF types (Bag, integer, date, boolean) instead of free-text guesses.
4. **Preservation is unproven across the board.** In-place editors are probably safe (Capture One, notably, *never*
   writes source files); exporters are the risk. This is why D-26 makes `teka:` hints-only.
5. **Lightroom Classic re-sorts `dc:subject` alphabetically on write and export.** Independent confirmation that order can
   never live in keywords — it lives in `<vault>/.teka/presentation.json` (`docs/71`) with the filename `_NN` as fallback.
6. **Capture One does not support `Iptc4xmpExt:ArtworkOrObject` or `LocationShown`.** If a file round-trips through C1,
   the artwork block may not survive — which the round-trip test must measure rather than assume.

## 2. The namespace

```
prefix:  teka
URI:     http://ns.teka.app/1.0/
format:  registered in packaging/teka.config, loaded via exiftool -config packaging/teka.config
```

Why a plain `http://` URI for a domain we do not own: the URI is an identifier, not a fetch target, and this is exactly
what `ns.adobe.com`, `ns.digiKam` and friends do. If `teka.app` is ever ours, nothing changes.

## 3. Property list (v1)

27 registered properties: 19 core (this table) and 8 provenance (the next one).

| Property | Type | What it holds | If it is stripped |
| --- | --- | --- | --- |
| `teka:AssetType` | string | `view` · `artwork` · `detail` · `other` | re-derivable from filename |
| `teka:ShotVariant` | string | our shot vocabulary (`wall`, `crop`, …) | re-derivable from filename |
| `teka:ImageVariant` | string | optional sub-variant label within a shot | re-derivable from filename |
| `teka:ShotNote` | string | private free-text note for the shot; never published | user re-enters |
| `teka:ShotDescription` | string | optional public text about this photo; a Portfolio shows it in place of the artwork description | the Portfolio uses the artwork description |
| `teka:StackOrder` | integer | **legacy, read only**: shot order written by older versions; order now lives in `.teka/presentation.json` (`docs/71`) | nothing, once an order is saved there; else filename `_NN` |
| `teka:Destinations` | Bag | publishing targets (`website`, `instagram`, …) | user re-picks; no data loss |
| `teka:LockedFields` | Bag | field keys locked against bulk overwrite | user re-locks |
| `teka:ImportSession` | string | `YY-MM-DD_<session-name>` of the import | `session.json` in `/imports` |
| `teka:SourceRawHash` | string | registered optional/legacy field (not populated by active provenance writer; see D-61 fields below) | recompute by re-hashing `/imports` |
| `teka:SourceRawName` | string | registered optional/legacy field (not populated by active provenance writer; see D-61 fields below) | same |
| `teka:EventID` | string | permanent event identity, `ev_<uuid v4>`; generated once, never changed by a title, year or venue correction | the photo joins the event with the same title, year and venue; saving the event writes it again |
| `teka:EventKind` | string | `solo` · `group` · `fair` · `open-studio` | user re-picks |
| `teka:EventYear` | integer | the show year | Event folder name |
| `teka:EventOpen`, `teka:EventClose` | date | optional run dates | `session.json`, website |
| `teka:EventComposition` | string | 1-person / 2-person / group | user re-picks |
| `teka:WorkTypes` | Bag | `painting`, `photography`, … | `dc:type` + artwork form |
| `teka:MediumParts` | Bag | decomposition of "oil on canvas" | `ArtworkOrObject.AOSourceType` / re-entry |

`teka:AssetType = other` is its own classification (neither a work nor an installation view): nothing is required, it
carries no `ArtworkOrObject` entries or shot variants, and it never lives in an artwork folder. It lives in
`<event>/other/` or `<year>/other/` as `…_other_NN`; folder and name keep it `other` when the embedded metadata names no work and no view.

Active provenance audit layer (`TEKA_PROVENANCE_PROPERTIES`, D-61; reconstructible hints — the durable cross-vendor source
link lives in `Iptc4xmpExt:RegistryID` with `urn:teka:source-sha256:v1`, `xmpMM:OriginalDocumentID`,
`xmpMM:DerivedFromDocumentID`, `dc:Source`, and `xmpMM:History`; see `docs/64`):

| Property | Type | What it holds |
| --- | --- | --- |
| `teka:SchemaVersion` | string | provenance XMP schema version (`"1"`) |
| `teka:LinkStatus` | string | `linked` · `manual` · `ambiguous` · `unresolved` |
| `teka:MatchMethod` | string | `hash` · `pdq` · `dinov2+sift` · `capture-tuple` · `manual` |
| `teka:MatchConfidence` | string | `deterministic` · `high` · `low` |
| `teka:MatchEvidence` | string | compact JSON of deciding match metrics |
| `teka:AssetPDQ` | string | `<64-hex>:q<00-100>` perceptual hash |
| `teka:MasterImageDataSHA256` | string | `exiftool -ImageDataHash -API ImageHashType=SHA256` |
| `teka:MetadataSeal` | string | SHA-256 over canonical JSON of provenance core fields |

**Deliberately not in `teka:`** — because a standard field exists and another program is entitled to read it:
title (`dc:title`), artist (`dc:creator`), keywords (`dc:subject`), description (`dc:description`), rights
(`dc:rights`), inventory number (`Iptc4xmpExt:ArtworkOrObject.AOSourceInvNo`), event name (`Iptc4xmpExt:Event`),
identity (`xmpMM:DocumentID`), derivation (`xmpMM:DerivedFrom`).

The test for adding a property: *would another program have an opinion about this value?* If yes, it is not ours.

## 4. Write policy per format

| Format | Write? | Note |
| --- | --- | --- |
| TIFF | yes | preferred archive master |
| JPEG | yes | share tier and acceptable master |
| PNG | yes, with verification | ExifTool writes text chunks before `IDAT` (≥11.63); Apple Preview deletes post-IDAT XMP, so never let another tool rewrite the chunks afterwards |
| WebP · AVIF | yes | in `EMBEDDED_METADATA_EXTENSIONS` (`src/core/scanner/classify.ts`) |
| HEIC · HEIF | **no (door-converted on import)** | direct embedded writes are refused (`READ_ONLY_MASTER_EXTENSIONS`), and `.heic`/`.heif` deliveries are converted at the door during session copy (`DOOR_CONVERTIBLE_EXTENSIONS`, `src/core/ingest/door-conversion.ts`) to full-resolution 8-bit sRGB 4:4:4 MozJPEG Q=95 (`.jpeg`) so metadata can be written; any pre-existing archive HEIC remains a read-only master whose metadata lives on its `_web.jpg` |
| DNG | yes | designed to carry XMP; stays writable (Lightroom behaviour — S-5) |
| NEF · ARW · CR2 · CR3 · ORF · RAF | **no** | read-only, hash-and-forget (D-31) |
| RW2 | **never** | Camera Bits disabled embedded XMP for it because *"too many applications had problems"* |

Open idea, not decided: converting PNG masters to TIFF on import so the archive never contains a format whose metadata a
Mac can silently delete. Costs a lossless-ish transcode and a second file during migration; gain is one uniform container.

## 5. Migration, when we get there

1. **Stop the unconditional clear first** — the destructive behaviour must be gone before anything else changes.
2. Strip only **exact closed-vocabulary matches** (`type:view`, `shot:wall`, …) — never prefix wildcards, so a
   photographer's own `type:monograph` survives.
3. Sync the digest (`MWG:Keywords` or `Photoshop:IPTCDigest=new`) so other readers do not see a stale IPTC block.
4. Keep the **metadata journal and undo history in local `ops.sqlite`** outside the vault
   (`<app data>/teka/archives/<vaultId>/ops.sqlite`, `D-148` in `docs/DECISIONS.md` /
   `docs/71_STORAGE-CONTRACT.md`), keyed by `xmpMM:DocumentID`, so "undo cleanup" is possible without a sidecar and
   without a database or journal file in the vault. `.teka/` holds only `vault.json` and `presentation.json`.
5. Never run it across 40k files without a preview count and a spot-check pass first.

## 6. The proof — three tests that must pass before release

1. **Golden fixture survival.** JPEG/TIFF/PNG/DNG seeded externally with adversarial keywords (`night sky`, `client:museum`,
   `1984`, `Łódź` in NFD, a 75-byte UTF-8 keyword) plus a valid `IPTCDigest`. After a full TEKA write: all foreign values
   byte-identical, our keywords merged without duplicates, zero legacy tokens in `dc:subject`, digest current, PNG XMP
   before `IDAT`.
2. **Cleanup, undo and pixel immutability.** Six genuine legacy tokens plus five look-alikes; after cleanup only the
   look-alikes remain, `teka:*` reads back correctly, undo restores verbatim, and the decoded pixel-buffer SHA-256 is
   identical before, after and after undo.
3. **External round-trip matrix.** The same file through Lightroom (Save Metadata + Export All Metadata), Photo Mechanic,
   Bridge, Capture One, darktable and a Google Drive sync cycle; log a version-stamped matrix of what survived per tool and
   per write mode. Files that lose `teka:*` must still re-import cleanly; shot order does not depend on them (`docs/71`).

Test 3 is the only way vendor silence becomes knowledge — it is a release gate, not a nice-to-have.

## 7. What we never do

No sidecars in the archive · no private `Title`/`Artist`/`Keywords` · no machine tokens in `dc:subject` ·
no order in `dc:subject` · no `https://` namespace URI · no `xmpNote` · no writes into proprietary RAW · no
silent bulk cleanup.
