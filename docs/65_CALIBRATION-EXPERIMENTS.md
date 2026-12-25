# Calibration experiments — what we measured, and what it changes

**Date:** 2026-11-28 · **Corpus:** three real deliveries (68 images), four CC0 RAWs, four test images
**Platform:** Linux x86_64, 11 GB RAM for RAW rendering and fingerprinting
**Raw data:** not kept in the repository; the tables are reproduced below.

The report behind `docs/64` set thresholds from published benchmarks. This document replaces them with numbers measured
on our own material. **Three of the report's recommendations change.**

---

## Headline findings

1. **PDQ cannot link a camera preview to a third-party render.** Same RAW, no editing at all: PDQ distance **34–44**,
   against a proposed auto-link threshold of 20. PDQ is a *duplicate* detector, not a *provenance* detector.
2. **SIFT+RANSAC can.** The same pairs give **336–1070 inliers**, inlier ratio 0.89–0.96, homography area 0.89–1.02 — and
   it survives crops (25 % retained → 441–444 inliers), 10° rotation (506–732), distortion (426–615) and B&W.
3. **The report's SIFT floor (30 inliers) is unsafe on our material.** Two certainly-different photographs produced
   **40 inliers** (ratio 0.71) — but with a degenerate homography (area factor 50). Adding a geometry window removes every
   false positive; inliers alone do not.
4. **ExifTool is the wrong tool for extracting the anchor.** `-PreviewImage` gave Nikon a **640×424** thumbnail while
   LibRaw/rawpy returns **6048×4024** from the same file; Sony likewise 1616×1080 vs **4608×3072**. Canon CR3 previews are
   neither: ExifTool reports *"PreviewImage is not a valid JPEG"* and LibRaw returns thumb type 4 — undecodable by either.
5. **Cross-delivery duplicates are real and common here.** 68 images collapse into 58 clusters; six clusters contain
   exhibition documentation, the artist's archive exports and the photographer's delivery *of the same photograph*.

---

## Experiment 1 — RAW preview vs third-party render (2 makers × 2 developers × 9 transforms)

Anchor = camera-embedded preview (LibRaw full-size thumb). Export = neutral render of the same RAW, then transformed.

| RAW | transform | PDQ | pHash | SIFT inliers | inlier ratio | homography area |
|---|---|---|---|---|---|---|
| Fuji X-T5 | none | 44 | 12 | 840 | 0.96 | 1.02 |
| Fuji X-T5 | +1 EV / WB | 36 | 2 | 1298 | 0.95 | 1.00 |
| Fuji X-T5 | B&W | 44 | 10 | 874 | 0.95 | 1.02 |
| Fuji X-T5 | distortion + 6 % crop | 98 | 14 | 615 | 0.86 | 1.06 |
| Fuji X-T5 | rotate 3° | 68 | 16 | 652 | 0.92 | 1.03 |
| Fuji X-T5 | rotate 10° | 116 | 20 | 732 | 0.90 | 1.01 |
| Fuji X-T5 | crop 60 % area | 126 | 18 | 783 | 0.95 | 1.01 |
| Fuji X-T5 | crop 25 % area | 132 | 34 | 444 | 0.94 | 1.02 |
| Fuji X-T5 | 1600 px + q60 | 44 | 12 | 699 | 0.94 | 1.02 |
| Nikon Z 6 | none | 34 | 2 | 643 | 0.94 | 0.89 |
| Nikon Z 6 | +1 EV / WB | 36 | 6 | 629 | 0.93 | 0.88 |
| Nikon Z 6 | B&W | 34 | 2 | 790 | 0.94 | 0.89 |
| Nikon Z 6 | distortion + 6 % crop | 68 | 8 | 485 | 0.80 | 0.91 |
| Nikon Z 6 | rotate 3° | 58 | 8 | 606 | 0.92 | 0.89 |
| Nikon Z 6 | rotate 10° | 108 | 14 | 590 | 0.89 | 0.89 |
| Nikon Z 6 | crop 60 % area | 116 | 16 | 628 | 0.96 | 0.89 |
| Nikon Z 6 | crop 25 % area | 128 | 32 | 441 | 0.96 | 0.89 |
| Nikon Z 6 | 1600 px + q60 | 34 | 2 | 616 | 0.94 | 0.89 |

Two developers agree: LibRaw neutral vs darktable default on the same RAW differ by PDQ 44 vs 14 (Fuji) and 36 vs 36
(Nikon), with 840–1070 vs 1070–573 inliers — i.e. **engine-to-engine divergence is smaller than preview-to-render
divergence**, and neither matters to SIFT.

**Obstacles met here (recorded, not hidden):**
- darktable 4.6 failed to export the 33 MP Sony and 45 MP Canon files (`mipmap allocation failed`) on an 11 GB machine;
  26 MP/24 MP exported fine. LibRaw rendered Canon/Fuji/Nikon but rejected the Sony A7 IV file
  (*"Unsupported file format or not RAW file"*), and RawTherapee 5.10 also refused it. **No third-party render exists for
  that Sony file** → Experiment 1 covers Fuji and Nikon only.
- Canon CR3 previews could not be decoded by ExifTool (`-PreviewImage` is not a JPEG; `-ThumbnailImage` fails the same
  way), by LibRaw (`thumb type 4`) or by ffmpeg on the extracted payload. **Canon's preview anchor is an open problem**;
  the demosaic fallback must cover it.

## Experiment 2 — real-delivery dedupe

68 images from three deliveries (`Repassage` 4000 px exports, scaled copies, `OPEN FIELD` exhibition
documentation) + the artist's 12-file archive. All 2 278 pairs fingerprinted.

- **58 clusters** at `PDQ ≤ 20 & min(Q) ≥ 50`. Six clusters contain more than one file:

| cluster | contents |
|---|---|
| 3 | `Web_Open_Field_…_001.jpg` · `25_paper-plane-jumping…wall.jpg` · `…_2400px.jpg` |
| 3 | `Web_Open_Field_…_004.jpg` · `25_open-field_install_01.jpg` · `…_2400px.jpg` |
| 3 | `Web_Open_Field_…_005.jpg` · `25_blue-hour-1_70x50cm_wall.jpg` · `…_2400px.jpg` |
| 3 | `Web_Open_Field_…_006.jpg` · `25_paper-plane…_01.jpg` · `…_2400px.jpg` |
| 2 | `Web_Open_Field_…_007.jpg` · `field-notes_40x30cm_S_wall.jpg` |
| 2 | `Web_Open_Field_…_011.jpg` · `Web_Open_Field_…_012.jpg` |

The exhibition photographer's web JPEGs match the artist's archive exports at **PDQ 0–6** — different camera, different
crop, different year, same artwork. This is exactly the dedupe case the vault needs, and PDQ solves it without SIFT.

- Duplicate distances: **0–6** (median 2). Non-duplicate distances: **≥ 110** in the sample of certain negatives.
- **A distance window of 20 is a duplicate test; the gap to 110 is what makes PDQ a usable prefilter at 60.**

## Experiment 3 — hard-negative calibration (the threshold that matters)

Labelled pairs on the same 68 images:

| group | n | PDQ | SIFT inliers | inlier ratio | matches | homography area |
|---|---|---|---|---|---|---|
| duplicates (`PDQ ≤ 12`) | 15 | 0–6 | **38–162** (med 100) | 0.93–1.00 | 39–168 | **1.00** |
| certainly different (`PDQ ≥ 110`) | 60 | 110–144 | **0–40** (med 4, p95 14) | 0–0.78 | 2–81 | 0 or **48–50** |
| ambiguous (`12 < PDQ ≤ 60`) | 2 | 52–54 | 7–9 | 0.29–0.39 | 18–31 | 1.0–2.5 |

Rule evaluation (TPR on duplicates, FPR on certain negatives):

| rule | TPR | FPR |
|---|---|---|
| report: `inliers ≥ 30 & ratio ≥ 0.25` | 1.00 | **0.05** |
| `inliers ≥ 45 & ratio ≥ 0.35` | 0.73 | 0.00 |
| `inliers ≥ 45 & ratio ≥ 0.5 & matches ≥ 20` | 0.73 | 0.00 |
| `inliers ≥ 45 & ratio ≥ 0.5 & 0.4 ≤ area ≤ 5.0` | 0.73 | 0.00 |

**Adopted:** `inliers ≥ 45`, `ratio ≥ 0.50`, `0.4 ≤ area ≤ 5.0`. The 27 % of duplicates it does not confirm all sit at
`PDQ ≤ 6`, so tier 2A links them before SIFT is ever consulted; the area window is what kills the degenerate
40-inlier false positive.

## Experiment 4 — cost and determinism

Per image at 1400 px long edge, this machine:

| step | time | 5 000 files, 1 worker |
|---|---|---|
| decode + resize | 44 ms | 3.7 min |
| PDQ (256-bit + quality) | 11 ms | **0.9 min** |
| pHash (64-bit) | 15 ms | 1.3 min |
| SIFT detect + describe | 76 ms | 6.3 min |
| SIFT 1:1 match | ≲ 5 ms | — |

The pipeline fits the report's budget (< 5 min for 5 000 files at 6 workers) with room to spare. SIFT is affordable as an
escalation step against every candidate a PDQ prefilter proposes; it is **not** affordable as a first pass over a whole
vault, which is why the prefilter stays.

**Obstacle:** cross-platform determinism (macOS arm64 vs Linux x86_64) could not be measured — no Mac is reachable from
this session. Only same-platform repeatability was verified (identical distances across runs). Treat the ≤ 2-bit
cross-platform claim as unverified until a Mac run exists.

## Experiment 5 — metadata write survival and the seal

Written to JPEG, PNG and 16-bit TIFF, then read back:

- **`ImageDataHash` was byte-identical before and after every write** on all three formats — metadata writes do not touch
  the pixel payload, so the pixel hash is a safe anchor (this is the reason the design can avoid the circularity of hashing
  a file that contains its own hash).
- All proposed fields write and read back: `xmpMM:DocumentID`, `OriginalDocumentID`, `DerivedFromDocumentID`,
  `dc:Source`, the eight new `teka:` audit fields, `xmpMM:History`, `Iptc4xmpExt:RegistryID`.
- **`Iptc4xmpExt:RegistryID` syntax:** the struct fields are `RegOrgId`, `RegItemId`, `RegEntryRole` on write; on read the
  values surface as flat tags `RegistryOrganisationID`, `RegistryItemID`, `RegistryEntryRole`. Reading
  `-XMP-iptcExt:RegistryID` returns nothing — a real trap for the writer code.
- `xmpMM:History` appends as `HistoryAction` / `HistoryParameters` / `HistorySoftwareAgent` / `HistoryWhen`, one entry per
  write. Repeated appends duplicate; the writer must read-then-append, not blindly `+=`.
- **Seal semantics measured:** recomputing the seal over the tracked fields matches after a fresh write; changing
  `teka:LinkStatus` is **detected**; adding a keyword is **not** detected (deliberate — the seal covers the provenance
  core, not the descriptive layer); stripping all metadata removes the seal entirely, which in an archive context is the
  "tell" that a file was scrubbed.
- **`teka:` registry grew from 14 to 22 properties** (see `packaging/teka.config`): `SchemaVersion`, `LinkStatus`,
  `MatchMethod`, `MatchConfidence`, `MatchEvidence`, `AssetPDQ`, `MasterImageDataSHA256`, `MetadataSeal`.
- **No DNG was testable** — we can neither create nor obtain one legally-clean here; the DNG path stays on the write
  allowlist but unverified (lower risk: DNG and TIFF share the TIFF writer).

---

## What changes in the design (applied to Phase 2)

| was | becomes |
|---|---|
| PDQ `d ≤ 20` auto-links a preview↔export match | **PDQ never links preview↔export.** `d ≤ 20` = duplicate; `d ≤ 60` = candidate for SIFT; `> 60` = not a candidate |
| SIFT `inliers ≥ 30`, ratio ≥ 0.25 | `inliers ≥ 45`, `ratio ≥ 0.50`, `0.4 ≤ area ≤ 5.0` |
| anchor from `exiftool -PreviewImage` | anchor from **LibRaw thumbnail** (`rawpy.extract_thumb`), ExifTool as fallback; ≥ 640 px long edge; demosaic if neither |
| DINOv2 required as an intermediate tier | **DINOv2 deferred** — with a PDQ prefilter, SIFT is affordable and demonstrably sufficient on this material; revisit only if recall on unseen deliveries disappoints |
| capture tuple as a tier | unchanged: corroborates or vetoes, never links |
| `MetadataSeal` covers everything after import | covers the **provenance core only**; descriptive keywords must stay editable without flagging the file |
