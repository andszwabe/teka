# Provenance architecture — the decision, and what it rests on

**Status:** decided 2026-11-28. Tier 1 exact hash and Tier 2A PDQ duplicate matching are implemented (`src/core/provenance/`); Tier 2C geometric verifier is **disabled at runtime**; Tier 2D DINOv2 is deferred; session layout updated by D-95/D-97. Thresholds are pre-calibration.
**Evidence:** a research report on content-based provenance, plus our own measurements on private delivery samples (see
`docs/59` and `docs/65`).

## The governing principle

> The exported file is not a reliable witness. We do not ask it where it came from; we compare it to the sources we already
> hold and recorded at import.

Measured on real deliveries: Capture One exports carry **no** camera data, no capture date, no `xmpMM` link; a WordPress
`-scaled` re-encode carries **nothing** but JFIF; Photoshop records a **PSD** document id, not the RAW. Provenance therefore
has to be a *comparison* problem — and comparison cannot be stripped by an exporter.

## C2PA / Content Credentials: avoided (D-59)

| Reason | Detail |
|---|---|
| Fragmented preservation | Capture One "under review", Affinity "announced", darktable neither authors nor preserves, Photo Mechanic unreleased; Adobe's own docs say Lightroom → "Edit in Photoshop" is unsupported, and PSD/PSB are unsupported |
| Sources unsupported | Proprietary RAWs are read-only or unsupported in official tooling; we never modify camera RAWs other than DNG (DNG stays writable — S-5) |
| 10-year expiry trap | Offline-signed manifests go `signingCredential.expired` when the certificate expires unless a C2PA-trusted RFC 3161 TSA signs them — paid (~$18/month), violating free/offline |
| Wrong brittleness | Hard bindings hash the bytes, so one later keyword edit breaks the seal; the recovery path (soft bindings) needs cloud repositories |

What we borrow: the *idea* of detecting stripping. Implemented offline via `teka:MasterImageDataSHA256` +
`teka:MetadataSeal` (§ below).

## The three-tier cascade (D-60)

| Tier | Signal | Auto-link rule |
|---|---|---|
| 1 | SHA-256 whole file, or `ImageDataHash` (pixel payload only) | exact match → `linked-deterministic` |
| 2A | PDQ — 256-bit, 8 dihedral symmetries, quality score | **duplicate only**: `d ≤ 20`, `min(Q) ≥ 50`, margin `d₂ − d₁ ≥ 15` → `linked-high` |
| 2B | PDQ as **prefilter** | `20 < d ≤ 60` → candidate for 2C (measured gap: true preview↔render pairs sit at 34–44, unrelated images at ≥ 110) |
| 2C | RootSIFT + RANSAC homography (≤1400 px, ratio 0.75, 5 px) | **currently disabled at runtime** (returns `{ method: 'unavailable' }`, leaving prefilter candidates `ambiguous`; see 2A implementation notes below). Target rule: `inliers ≥ 45`, `ratio ≥ 0.50`, `0.4 ≤ area ≤ 5.0` → `linked-high` (**calibrated in `docs/65`; the report's 30/0.25 produced a 5 % false-positive rate**) |
| 2D | DINOv2 ViT-S/14, 384-D cosine | **deferred**: not needed to reach recall on our material once PDQ prefilters; revisit if unseen deliveries disappoint |
| 3 | Capture tuple + surviving editor XMP | **never auto-links**; corroborates, vetoes on sharp contradiction, or suggests for review |

**Measured before shipping (see `docs/65_CALIBRATION-EXPERIMENTS.md`):** a camera preview and a neutral third-party render
of the same RAW differ by **PDQ 34–44** with no editing at all — so PDQ cannot be the provenance test, only the duplicate
test and the prefilter. SIFT gives 336–1070 inliers with area 0.89–1.02 on the same pairs, survives 25 % crops (441–444
inliers) and 10° rotation (506–732), and produces at most 40 inliers on genuinely different photographs — all of them with
degenerate geometry, hence the area window.

Why not a perceptual hash alone: PDQ is near-perfect on format conversion, resizing and re-compression, but collapses on
crops (50–90 % retained) and arbitrary rotation (15° → 0 % recall). DINOv2 recovers the semantic candidate; the homography
proves it geometrically — which is exactly the wall-shot → canvas-crop case in the artist's own archive.

Licence note: SSCD scores better than DINOv2 (97.6 % vs 92.7 % top-1) but its pretrained weights are trained on
non-commercial data → unusable. CLIP is unsuitable (clusters different abstract canvases together).

## RAW preview as the import-time anchor

**Extraction order (measured in `docs/65`):** LibRaw thumbnail (`rawpy.extract_thumb`) → ExifTool `-PreviewImage` → demosaic.
ExifTool alone is not enough: on the Nikon file it returned a **640×424** thumbnail while LibRaw returned **6048×4024** from
the same RAW; Sony 1616×1080 vs **4608×3072**. Canon CR3 is the exception in the other direction — neither tool decodes its
preview (ExifTool: *"PreviewImage is not a valid JPEG"*; LibRaw: thumb type 4), so demosaic is the fallback there. Use the
preview when its long edge ≥ 640 px. Caveat to measure, not assume: mirrorless bodies bake lens distortion correction and a
slight crop into the preview; PDQ may suffer where RANSAC does not.

## Fields written into archived Masters (D-61)

Standard, cross-vendor (survives because the namespaces are understood):

- `xmpMM:DocumentID` — UUIDv4 of this Master
- `xmpMM:OriginalDocumentID` — `UUIDv5(TEKA_NS, source_sha256)`, reconstructible from the RAW alone
- `xmpMM:DerivedFromDocumentID` — same UUIDv5 = the link
- `xmpMM:History` — appended `Action=derived` entry with `src_sha256`, status, method, confidence
- `Iptc4xmpExt:RegistryID` — write as `{RegOrgId=urn:teka:source-sha256:v1,RegItemId=<digest>,RegEntryRole=source}`;
  on read it surfaces as the flat tags `RegistryOrganisationID` / `RegistryItemID` / `RegistryEntryRole` (verified)
- `dc:Source` — `sha256:<hex> (<original filename>)`; the filename is description, never a key

Private audit layer (reconstructible hints only):

- `teka:LinkStatus` (`linked | manual | ambiguous | unresolved`), `teka:MatchMethod`, `teka:MatchConfidence`,
  `teka:MatchEvidence` (compact JSON), `teka:AssetPDQ`, `teka:MasterImageDataSHA256`, `teka:MetadataSeal`

**Never** write DINOv2 embeddings into XMP — metadata bloat, and embeddings leak identity.

## Verification without TEKA, ten years later

1. `exiftool -ImageDataHash -API ImageHashType=SHA256` vs `teka:MasterImageDataSHA256` → pixel integrity.
2. Recompute the canonical JSON hash vs `teka:MetadataSeal` → metadata rewritten or stripped.
3. `sha256sum source.CR3` vs `Iptc4xmpExt:RegistryID`, and regenerate the UUIDv5; if the link itself is questioned, re-run
   PDQ/SIFT between the RAW preview and the Master → proof from pixels alone.

## Failure policy (D-62)

- `ambiguous`: SIFT inliers 15–30, no dominance over rank-2, high DINOv2 without geometric confirmation, or a tuple
  contradiction.
- `unresolved`: nothing clears retrieval.
- Unresolved **never blocks archiving**; `DerivedFrom`/`RegistryID` stay empty rather than guessed.
- Review shows the projected RANSAC crop polygon over the top-3 candidates.
- Re-linking remains open forever because the state lives in the file.

## Before thresholds are frozen — five local experiments

1. RAW preview anchor vs. third-party export matrix (7 transformations × 4 makers).
2. Real-delivery dedupe and minimalist-canvas stress test (our three deliveries + the 12-file archive).
3. Hard-negative calibration on a 1,000+ image distractor set → set the inlier floor at 1.5 × worst false pair, never below 25.
4. Cross-platform determinism and CPU budget (macOS arm64 + Linux x86_64; target < 5 min for 5,000 files, < 1.5 GB RAM).
5. Metadata write survival + `ImageDataHash` round-trip across JPEG/16-bit TIFF/PNG/DNG, edited afterwards in four editors.

Test material (kept outside the repository): three real deliveries, four CC0 RAWs and samples.

---

## 2A implementation notes (2026-11-29)

**PDQ.** Implemented in `src/core/provenance/pdq.ts`: 64×64 luma (BT.601), 16×16 DCT per 32×32 quadrant,
median-thresholded to 256 bits, plus the reference **gradient** quality metric — `min(100, trunc(sum of |dx| + |dy| over the
64×64 grid / 90))`, not a hash-vs-image distance. Our TypeScript reproduces the Python `pdqhash` reference **bit-for-bit** on
all four fixture images, so the fingerprints are comparable with any other PDQ implementation; the hash-space dihedral
reindexing agrees with a freshly computed DCT-domain rotation to within 6 bits on the fixture (median tie-breaking at the
boundary differs — measured, and bounded in the test rather than asserted away).

**Geometric verifier: not shipped in 2A.** The cascade calls it, but it currently answers
`{ inliers: 0, ratio: 0, area: 0, method: 'unavailable' }`, and the matcher therefore returns `ambiguous` with
`reason: 'geometric_verifier_unavailable'` for anything that fell into the PDQ prefilter band. This is a deliberate,
measured decision:

- `opencv-wasm` 4.3.0-10 loads in plain Node in ~90 ms and `Mat`/`ORB` construct fine, but a real
  `detectAndCompute` + `knnMatch` pass over two 1200 px images **never returns** — no error, no timeout, 0 % CPU. Reproduced
  under vitest (whole-suite hang) and under a plain `node` harness with a bundle, `--external` and inline variants.
- A verifier that can hang an import on a 5 000-image delivery is worse than no verifier, and the brief forbids fabricating
  a measurement. So the runtime load is disabled behind a single function, the pure geometry helpers (downscale, shoelace,
  homography area) are kept and tested, and the contract "unavailable, never a guess" is asserted in
  `tests/provenance/geometric.test.ts`.

**Consequence for 2B.** Tier 1 (identity) and tier 2A (PDQ duplicate, `d ≤ 20`) work end to end; preview↔render provenance —
the case that needs geometry — is detected as a *candidate* and left `ambiguous` for review. Unlocking it needs one of: a
maintained WASM OpenCV build proven on this corpus, a worker-thread loader with a hard kill, or a native addon. Thresholds
stay as calibrated in `docs/65`; nothing was loosened to make a test pass.

**Gate.** `typecheck` clean, `lint` clean, **192 tests / 68 files** (was 170 / 61 before 2A).

---

## 2B implementation notes (2026-11-29)

**What the import flow writes.**
- **Session workspace (updated by D-95/D-97):** Sessions now live **inside the vault** at `<vault>/imports/<session>/{raw,edited}` with `session.json` and `import-report.json` at the session root (superseding the earlier external `imports-<vault-slug>/YY-MM-DD_<slug>/{raw,work,work/processed,meta}` layout).
- **Import pipeline (`src/core/import-session/`):** `confirmImport` copies RAWs to `raw/` (strictly read-only, zero sidecars) and exports to `edited/`; `buildSessionProvenance` then fingerprints the RAWs and matches the exports via `ProvenanceService`. `commitImport` writes `import-report.json`: files written, shots, failed cards and warnings, with one rotated `import-report.previous-NN.json` per earlier pass. The report holds no per-file match rows; the match is embedded in each archived file (below). Settings → Diagnostics lists these reports read-only through `listPastImports`.
- **Archive-time XMP (`ArchiveService.planIngest` → `executeIngestPlan`):** writes provenance from the stored session link without recomputing: fresh UUIDv4 `xmpMM:DocumentID`, `XMP-teka:ImportSession` set to the session label (never path), all 8 `teka:` audit fields, one appended `xmpMM:History` entry, and `teka:MetadataSeal` (SHA-256 over canonical compact JSON of the 10 provenance core keys so descriptive keyword edits do not break the seal). Linked assets also carry `OriginalDocumentID` / `DerivedFromDocumentID` = `uuidv5(TEKA_NS, source_sha256)`, `dc:Source`, and `Iptc4xmpExt:RegistryID` (`urn:teka:source-sha256:v1`); `unresolved` and `ambiguous` assets archive cleanly without them.

**Left unresolved by design in 2B.**
- The geometric verifier remains `unavailable` (per 2A notes), so preview↔render candidates in `20 < d ≤ 60` remain `ambiguous` (`geometric_verifier_unavailable`) and surface neutrally in the UI with their candidate list.
- Manual re-linking UI actions, automatic `work/` folder watching, and LibRaw `unpack_thumb` binding remain deferred.

**Deviations forced by reality.**
- **Session provenance DB separation:** Session fingerprints and links live in `<cache>/sessions/<session_id>/provenance.sqlite` (`session_assets` FK) rather than vault `index.sqlite` (`files` FK), keeping sessions outside the vault index.
- **`unsupported` RAW PDQ sentinel:** `provenance_fingerprint.pdq` stays `BLOB NOT NULL` (32 zero bytes when `anchor_source = 'unsupported'`), while XMP omits `teka:AssetPDQ`.
- **`TEKA_PROPERTIES` split:** The 8 provenance tags live in `TEKA_PROVENANCE_PROPERTIES`, and `TEKA_PROPERTIES` has since grown to 18 core tags (`ALL_TEKA_PROPERTIES` = 26 tags in `src/core/metadata/namespace.ts`); `StayOpenWorker.verifyConfigLoaded` checks `ALL_TEKA_PROPERTIES`.
