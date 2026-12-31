# D1 — Scanner & Index Pipeline Baseline

Repeatable baseline timings for TEKA's five non-ExifTool archive scan stages (`walk`, `stat`,
`fingerprint`, `database`, `stack`) on **1,000** and **10,000** synthetic JPEG files.

No scanner, database, or stacker behavior was modified in D1.

## Reproduction

```bash
SHARP_IGNORE_GLOBAL_LIBVIPS=1 npx vitest run tests/perf/scan-baseline.test.ts
```

- Harness: `tests/perf/scan-baseline.ts`
- Test suite: `tests/perf/scan-baseline.test.ts`
- Runs per size: **3** measured iterations after 1 untimed `walk` + `stat` warmup pass

## Environment

- **OS:** Linux `7.2.6-76070206-generic` (`x86_64`)
- **Node.js:** `v24.22.3`
- **CPU:** AMD Ryzen 9 5900X 12-Core Processor (24 logical threads)
- **Filesystem:** local ext4 (`/tmp`)

## Synthetic Fixture

Generated strictly in `os.tmpdir()` and deleted in `finally` — zero media files committed to the
repository, no personal data (uses `Marcel Broodthaers`, `Example Gallery`, `Brussels`, `Belgium`).

- **80% artwork files** (4 files per work: 2 shots × `_web.jpg` + `_master.jpg`):
  - `<year>/<yy>_work-<0001>_40x30cm/<yy>_work-<0001>_40x30cm_0<s>_web.jpg` (`800×600`, ~3.1 KiB)
  - `<year>/<yy>_work-<0001>_40x30cm/<yy>_work-<0001>_40x30cm_master/<yy>_work-<0001>_40x30cm_0<s>_master.jpg` (`1600×1200`, ~11.5 KiB)
- **20% exhibition view files** (20 files per exhibition: 10 shots × `_web.jpg` + `_master.jpg`):
  - `<year>/<yy>_example-exhibition-<001>/<yy>_example-exhibition-<001>_view_<ss>_web.jpg`
  - `<year>/<yy>_example-exhibition-<001>/<yy>_example-exhibition-<001>_master/<yy>_example-exhibition-<001>_view_<ss>_master.jpg`
- Spread across 5 year folders (`2022`–`2026`).
- Each file carries a unique 12-byte ASCII marker appended after JPEG EOI so `hashSample` and
  `hashImageData` (`jpeg-scan:`) produce distinct hashes per file without altering header
  dimensions.
- Counts verified per run:
  - **1,000 files:** 425 dirs, 500 stacks, 200 artworks, 10 events, 7.0 MiB
  - **10,000 files:** 4,205 dirs, 5,000 stacks, 2,000 artworks, 100 events, 69.9 MiB

## Measured Results

### 1,000 files (425 dirs, 500 stacks, 200 artworks, 10 events, 7.0 MiB, 3 runs)

| Stage | Cold median (ms) | Cold min–max | Cold % | Warm median (ms) | Warm min–max | Warm % |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `walk` | 13.9 | 13.2–16.7 | 3.4% | 13.9 | 13.2–16.7 | 5.5% |
| `stat` | 25.5 | 24.2–30.5 | 6.3% | 25.5 | 24.2–30.5 | 10.1% |
| `fingerprint` | 239.4 | 231.9–262.6 | 58.9% | 81.2 | 74.4–83.2 | 32.1% |
| &nbsp;&nbsp;↳ `hashSample` | 84.8 | 80.7–95.3 | 20.9% | 81.2 | 74.4–83.2 | 32.1% |
| &nbsp;&nbsp;↳ `probeImageDimensions` | 62.2 | 59.8–63.0 | 15.3% | — | — | — |
| &nbsp;&nbsp;↳ `hashImageData` | 80.7 | 75.3–86.7 | 19.9% | — | — | — |
| `database` | 112.5 | 112.5–125.6 | 27.7% | 117.4 | 115.6–124.9 | 46.4% |
| `stack` | 15.1 | 14.2–24.0 | 3.7% | 15.1 | 14.2–24.0 | 6.0% |
| **Sum of stage medians** | **406.4** | 398.8–459.3 | **100.0%** | **253.0** | 244.4–277.2 | **100.0%** |
| `scanArchiveDirectory` (cal.) | 302.4 | 281.6–321.1 | — | 161.6 | 150.6–161.9 | — |

- **`walk` + `fingerprint`:** cold **62.3%** | warm **37.6%**
- **`walk` + `stat` + `fingerprint`:** cold **68.6%** | warm **47.6%**

### 10,000 files (4,205 dirs, 5,000 stacks, 2,000 artworks, 100 events, 69.9 MiB, 3 runs)

| Stage | Cold median (ms) | Cold min–max | Cold % | Warm median (ms) | Warm min–max | Warm % |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `walk` | 127.9 | 122.0–141.1 | 3.4% | 127.9 | 122.0–141.1 | 5.5% |
| `stat` | 225.1 | 222.4–236.1 | 6.0% | 225.1 | 222.4–236.1 | 9.7% |
| `fingerprint` | 2,164.2 | 2,065.9–2,171.7 | 57.7% | 689.2 | 658.0–698.5 | 29.6% |
| &nbsp;&nbsp;↳ `hashSample` | 786.4 | 753.8–791.9 | 21.0% | 689.2 | 658.0–698.5 | 29.6% |
| &nbsp;&nbsp;↳ `probeImageDimensions` | 525.4 | 509.0–529.5 | 14.0% | — | — | — |
| &nbsp;&nbsp;↳ `hashImageData` | 712.3 | 673.5–721.0 | 19.0% | — | — | — |
| `database` | 1,115.2 | 1,107.3–1,204.2 | 29.7% | 1,165.9 | 1,094.2–1,221.1 | 50.1% |
| `stack` | 120.5 | 111.3–130.5 | 3.2% | 120.5 | 111.3–130.5 | 5.2% |
| **Sum of stage medians** | **3,752.9** | 3,648.7–3,870.5 | **100.0%** | **2,328.7** | 2,267.5–2,373.6 | **100.0%** |
| `scanArchiveDirectory` (cal.) | 2,802.5 | 2,795.1–2,835.0 | — | 1,425.8 | 1,416.9–1,467.6 | — |

- **`walk` + `fingerprint`:** cold **61.1%** | warm **35.1%**
- **`walk` + `stat` + `fingerprint`:** cold **67.1%** | warm **44.8%**

### Scaling (10,000 / 1,000)

| Stage | Ratio |
| :--- | ---: |
| `walk` | 9.24× |
| `stat` | 8.83× |
| `fingerprint` (cold) | 9.04× |
| `fingerprint` (warm) | 8.49× |
| `database` (cold) | 9.91× |
| `database` (warm) | 9.93× |
| `stack` | 7.97× |
| `scanArchiveDirectory` (cold) | 9.27× |
| `scanArchiveDirectory` (warm) | 8.82× |
| `total` (cold) | 9.28× |
| `total` (warm) | 9.21× |

Every stage scales linearly (~8×–10× for a 10× file increase); there is no O(n²) blowup in
`walk`, `stat`, `fingerprint`, `database`, or `stack` on this fixture.

## D1 Decision — Are Walking and Fingerprinting the Main Cost?

**Split verdict — YES on cold scans; NO on warm rescans.**

1. **Cold scan (first open / empty index): YES — proceed for cold-scan optimization.**
   - `walk` + `fingerprint` account for **62.3%** (1k) and **61.1%** (10k) of total pipeline time
     (**68.6%** and **67.1%** including `stat`).
   - `fingerprint` alone is **58.9%** (1k) and **57.7%** (10k), split almost evenly across three
     separate open/read/close passes per file: `hashSample` (21.0%), `hashImageData` (19.0%), and
     `probeImageDimensions` (14.0%).
   - `walk` itself is tiny (**3.4%** at both 1k and 10k).
2. **Warm rescan (unchanged files, populated index): NO — `database` is the main cost.**
   - `walk` + `fingerprint` drop to **37.6%** (1k) and **35.1%** (10k) (**47.6%** and **44.8%**
     including `stat`).
   - `database` (`CacheDb.syncScannedFiles`) becomes the largest single stage at **46.4%** (1k) and
     **50.1%** (10k) — slightly *slower* on warm (1,165.9 ms) than cold (1,115.2 ms) because it
     still runs upserts and derived-index rebuild work across all scanned rows rather than
     skipping unchanged ones.

### Repeatability Check

Two independent Vitest invocations (3 runs each) agreed within a few percent across every stage:

| Metric | Run A | Run B |
| :--- | ---: | ---: |
| 1k cold sum / `walk + fingerprint` | 406.4 ms / 62.3% | 420.7 ms / 61.0% |
| 1k warm sum / `database` | 253.0 ms / 46.4% | 253.0 ms / 48.2% |
| 10k cold sum / `walk + fingerprint` | 3,752.9 ms / 61.1% | 3,621.3 ms / 61.2% |
| 10k warm sum / `database` | 2,328.7 ms / 50.1% | 2,338.7 ms / 48.6% |
| 10k `scanArchiveDirectory` (cold / warm) | 2,802.5 / 1,425.8 ms | 2,860.5 / 1,433.7 ms |

### D2 — Path-Scoped Rescan (2026-12-31)

A watcher report now reads only the reported paths. Median of 3, `ArchiveService.rescanArchive`
including ExifTool, same synthetic fixture and machine. "Full" is the rescan a report triggered before
D2. Both start from copies of one index, and the harness checks that they end with equal ones.

```bash
SHARP_IGNORE_GLOBAL_LIBVIPS=1 npx vitest run tests/perf/scoped-rescan.test.ts --reporter=verbose
```

| Watcher report | 1k full | 1k path-scoped | 10k full | 10k path-scoped |
| :--- | ---: | ---: | ---: | ---: |
| one added JPEG | 284 ms | 151 ms | 2,626 ms | 1,368 ms |
| nothing changed | 269 ms | 36 ms | 2,446 ms | 261 ms |

An added or edited file still pays `syncScannedFiles` over every row, which is most of what is left.
A rename, move or delete still reads the whole vault, so it is no faster. One full rescan also follows
30 s after the last report, or after 5 min while reports keep coming.

### Calibration Notes

- On 10k files, `scanArchiveDirectory` (cold) is **2,802.5 ms** vs `walk + stat + fingerprintCold`
  **2,517.2 ms** (~285 ms / 11% overhead for path normalization, classification, stack-key
  derivation, `assignMeasuredStackRoles`, and sorting by canonical path).
- On 10k files, `scanArchiveDirectory` (warm) is **1,425.8 ms** vs `walk + stat + fingerprintWarm`
  **1,042.2 ms** (~384 ms overhead for the same per-file JS work and hint map lookups).
- These numbers reflect small synthetic JPEGs in hot OS page cache on local ext4. Larger real-world
  files, pixel-decoded formats (TIFF/HEIC) in `hashImageData`, cold disks, or cloud-sync mounts
  will increase `fingerprint` and `stat` cost relative to `database`.
- ExifTool batch metadata reading is not part of D1's five measured stages.
