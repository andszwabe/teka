---
trigger: model_decision
description: "Color accuracy rules for fine-art paintings, 16-bit TIFF to 8-bit sRGB JPEG conversion, LittleCMS2 cmsFLAGS_NOOPTIMIZE requirement, 4:4:4 chroma subsampling, thumbnail cascade, and CIEDE2000 tests"
---


# Color Accuracy & Image Processing Rules
Color fidelity for fine-art paintings is mission-critical. Never introduce silent hue or saturation shifts.

## 1. Smart Hybrid Derivative Policy
- Reuse photographer JPEGs untouched: If a Master (.tif/.png) arrives with a matching photographer-delivered .jpg, NEVER re-encode that .jpg. Pair them in the same stack and only embed metadata via ExifTool (zero pixel changes).
- Auto-generate Web JPEGs only when missing: If a stack has a Master but no Web JPEG, generate one using the verified pipeline below, record teka:auto-jpeg in embedded XMP keywords (NOT in the filename), and use configurable Web target sizing (default: long edge 2400 px, preserving aspect ratio, never cropping).

## 2. Exact 16-bit Master -> 8-bit sRGB JPEG Pipeline
- Use sharp >= 0.35.5 (libvips >= 8.18.3, fixing CVE-2026-33327/33328/35590/35591). Set SHARP_IGNORE_GLOBAL_LIBVIPS=1 and mark sharp external in Vite/esbuild configs so global Homebrew installs cannot break @rpath.
- CRITICAL LittleCMS2 cmsFLAGS_NOOPTIMIZE Requirement:
- LittleCMS2 only auto-enables cmsFLAGS_NOOPTIMIZE when source gamma < 1.6. ProPhoto RGB has gamma 1.8, so default 33x33x33 3D CLUT optimization produces errors up to 27 8-bit code levels (37.43% of colors off by >1 level).
- Perform the 16-bit/float ICC color transform (Convert, NEVER Assign) to sRGB IEC61966-2.1 using explicit lcms2 flags: INTENT_RELATIVE_COLORIMETRIC + cmsFLAGS_NOOPTIMIZE | cmsFLAGS_BLACKPOINTCOMPENSATION.
- Strict Operation Order:
- Decode Master in full 16-bit/float precision (never drop to 8-bit before color conversion).
- Convert ICC profile to sRGB IEC61966-2.1 (Relative Colorimetric + BPC + NOOPTIMIZE).
- Resize in high precision (Lanczos3) and bake EXIF orientation into pixels.
- Quantize to 8-bit (with optional TPDF dithering toggle for smooth dark gradients).
- Encode with MozJPEG, 4:4:4 chroma subsampling (subsample_mode: 'off') so saturated red edges and fine brushwork do not bleed, quality 88–92.
- Embed the compact (< 3 KB) sRGB IEC61966-2.1 ICC v2 profile (e.g., from Compact-ICC-Profiles) so Display P3 screens do not oversaturate reds.
- Metadata Whitelist on Generated Derivatives: Preserve the embedded sRGB ICC v2 profile and full Dual-Layer IPTC Core + Extension credits/artwork fields. Strip GPS coordinates, camera serial numbers, redundant EXIF thumbnails, and xmpMM:History.

## 3. Edge Cases & Gamut Warning
- Untagged TIFFs: Detect missing icc-profile-data and warn the user in the UI with an explicit option to Assign a source profile (default fallback assumption: sRGB, with manual override for Adobe RGB / ProPhoto) before converting.
- CMYK / Mismatched Profiles: Validate that image channel model matches the embedded ICC profile header; for untagged European CMYK, warn and offer FOGRA39.
- Alpha Channels: Flatten cleanly onto white before JPEG encoding.
- Gamut Warning Overlay: In Loupe/Full-screen preview, provide a toggleable Gamut Warning overlay highlighting pixels that fall outside linear sRGB [0, 1] (e.g., Phthalo Green PG7, Cadmium Yellow PY35) so artists immediately see which paintings need manual grading.

## 4. Thumbnail Cascade for Stacked Media
- Web JPEG exists locally: Generate cached thumbnail via libvips shrink-on-load (vips_thumbnail).
- No JPEG, Master TIFF/PNG exists locally: Generate via libvips streaming pipeline, converting to sRGB/Display P3 ICC v2 so Chromium renders accurate colors on Display P3 monitors.
- RAW only exists locally: Extract embedded camera JPEG preview via LibRaw (unpack_thumb) or ExifTool (-b -PreviewImage / -JpgFromRaw), then pass buffer to libvips (do not run slow full RAW demosaicing for grid thumbnails).
- File is SF_DATALESS: Never decode or download; show clean cloud placeholder card.

## 5. CIEDE2000 Verification Requirement
Include an automated tests/color/ suite validating:
- Synthetic 16-bit ProPhoto RGB and Adobe RGB patches (33^3 cube + L* 0.5–25 shadow ramp + 5 fine-art pigments) against exact analytical D50 Bradford / Photoshop ACE reference outputs: mean dE2000 < 0.20, p99 < 0.75, max < 1.50 (and <= 1 code level diff in-gamut).
- ExifTool assertions confirming embedded sRGB IEC61966-2.1, 4:4:4 subsampling, stripped GPS, and intact IPTC/XMP.
