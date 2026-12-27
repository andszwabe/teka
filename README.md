<img src="docs/assets/teka-screenshot.png" alt="TEKA app screenshot" width="100%">

_Demo data references works and exhibitions by Marcel Broodthaers. Thumbnails are generated placeholders, not
reproductions. TEKA is not affiliated with or endorsed by the artist's estate or any museum._

# Releases

Each file name includes the release version. These links always open the latest published release.

| Platform | Download |
| :--- | :--- |
| macOS (Apple Silicon) | **[Open the latest release](https://github.com/andszwabe/teka/releases/latest)** and download `TEKA-<version>-arm64.dmg` |
| Linux (x86_64 AppImage) | **[Open the latest release](https://github.com/andszwabe/teka/releases/latest)** and download `TEKA-<version>-x86_64.AppImage` |

**Linux:** make the file executable (`chmod +x TEKA-<version>-x86_64.AppImage`) and run it. The AppImage can update itself in place
from **Settings → Updates**. By default TEKA asks before downloading an update. In **Settings → Updates**, **Install updates
automatically** checks on every start, downloads in the background, and installs the update when you quit TEKA.

**macOS:** open the `.dmg` and drag **TEKA.app** into **Applications**. Builds are signed with the project's own
release certificate, not notarised by Apple, so on macOS Sequoia (15) and later the first launch may need these steps:

1. Launch TEKA once (or right-click the app and choose **Open**), then dismiss the unverified developer dialog.
2. Open **System Settings → Privacy & Security**, scroll to **Security**, click **Open Anyway** next to TEKA and confirm.

Release builds can update themselves in place from **Settings → Updates** (when enabled for that release). By default TEKA
asks before downloading an update; turning on **Install updates automatically** checks on every start, downloads in the
background, and installs the update when you quit or restart TEKA. That option is not shown in download-page builds
(unsigned or unsupported). If an update fails, Settings offers **Open Releases page**.

# What is TEKA

TEKA is a local desktop app for artists to organise and describe photographs of their artworks and exhibitions, and to
prepare them for publishing. It works directly on plain folders and files, with no proprietary library: the files are all
yours, all the time.

TEKA reads standard IPTC and XMP metadata and writes it into finished image files without changing their pixels. It
creates no `.xmp` sidecars for finished images and never writes to camera RAW files other than DNG.

> **Still in testing:** file naming and metadata layout can change without migration. Try it only on **copies** of your
> photographs.

## Development

Prerequisites: Node.js 24 (see `.nvmrc`), npm and Perl 5 (development uses the system `perl`).

```bash
npm ci               # install dependencies and build better-sqlite3 for Node and Electron
npm run dev          # run in development mode
npm run build        # production bundles
npm run pack:linux   # Linux packages in release/
npm run pack:mac     # macOS .dmg and .zip in release/ (on macOS)
```

Tests:

```bash
npm run typecheck
npm run lint
npm test
npm run build && npm run verify:visual   # drives the built app in Electron; needs a display, or xvfb on Linux
```

Tests generate synthetic images at run time. An optional real-data test (`tests/import/real-delivery.test.ts`) runs only
when `TEKA_DELIVERIES_ROOT` points at your own delivery folder; it prints counts only, never filenames. On macOS
(`arm64`), `node scripts/verify-update-mac.mjs` runs an optional real self-update check with temporary self-signed
certificates and no trusted signing identity (intended for a macOS runner; outside CI it requires `--allow-user-state`).

## Repository layout

| Path | Contents |
| :--- | :--- |
| `src/core/` | Domain logic in Node/TypeScript, with no Electron imports |
| `src/shared/` | Types and pure helpers used by all processes |
| `src/electron/` | Main process, `thumb://` protocol, preload IPC |
| `src/renderer/` | React user interface |
| `native/macos/` | macOS N-API addon for cloud-only files and coordinated writes |
| `tests/`, `scripts/` | Tests and verification tools |
| `docs/` | Design documents |

To contribute, read [`CONTRIBUTING.md`](CONTRIBUTING.md). Start with the [documentation index](docs/00_INDEX.md); design
decisions and their reasons are in [`docs/DECISIONS.md`](docs/DECISIONS.md).

## Licence

Copyright (C) 2026 Andrzej Szwabe.

TEKA is licensed under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`); see [`LICENSE`](LICENSE).
It comes with no warranty. Third-party components are listed in
[`packaging/THIRD-PARTY-LICENSES.md`](packaging/THIRD-PARTY-LICENSES.md).
