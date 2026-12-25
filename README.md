# TEKA

A metadata-first, local desktop app for artists who document photographs of their works and exhibitions.

TEKA works directly on plain folders and files. It reads photo metadata and writes it back non-destructively: embedded
IPTC Core, IPTC Extension and XMP metadata in finished masters and web files. Image pixels are never changed, camera
RAW files other than DNG are never written to, and no `.xmp` sidecars are created for finished images. The files are all yours, all the
time: there is no proprietary library, and the SQLite index is a disposable cache kept outside your archive.

> **Pre-release, testing stage.** TEKA is not ready for real work. File naming, metadata layout and the index format can
> change without migration. Try it only on **copies** of your photographs.

## Install

Builds are produced by the release workflows — download the latest published **Release** on the
[Releases](https://github.com/andszwabe/teka/releases) page, or (if no release is published yet) the workflow artifacts on
the [Actions](https://github.com/andszwabe/teka/actions) page:

- **Linux:** `TEKA-x86_64.AppImage` (x64). Make it executable (`chmod +x TEKA-x86_64.AppImage`) and run it.
  The AppImage can update itself in place from **Settings → Updates** (or from the update banner after the startup
  check): check, download, then confirm the restart. TEKA never installs an update without confirmation.
- **macOS:** `.dmg` for Apple Silicon (arm64). The macOS build is not notarised, so automatic installation is not
  possible; **Settings → Updates** checks for a newer release and opens its Releases page so you can download it.

The macOS build is not notarised; it is ad-hoc signed. On macOS Sequoia (15) and later:

1. Open the `.dmg` and drag **TEKA.app** into **Applications**.
2. Launch TEKA once, then dismiss the unverified developer dialog.
3. Open **System Settings → Privacy & Security**, scroll to **Security**, click **Open Anyway** next to TEKA and confirm.

## How to run the app

Prerequisites: Node.js 24 (see `.nvmrc`), npm, and Perl 5 (the system `perl` is used in development).

```bash
npm ci               # installs dependencies and builds better-sqlite3 for both Node and Electron
npm run dev          # run in development mode
npm run build        # production bundles
npm run pack:linux   # Linux AppImage in release/
npm run pack:mac     # macOS .dmg in release/ (on macOS)
```

## How to run the tests

```bash
npm run typecheck
npm run lint
npm test
npm run build && npm run verify:visual   # drives the built app (needs a display, or xvfb on Linux)
```

Tests generate synthetic images at run time. An optional real-data test runs only when `TEKA_DELIVERIES_ROOT` points at your own delivery folder (`tests/import/real-delivery.test.ts`); it prints counts only, never filenames.

## Repository layout

| Path | Contents |
| :--- | :--- |
| `src/core/` | Domain logic in Node/TypeScript, with no Electron imports |
| `src/shared/` | Types and pure helpers used by all processes |
| `src/electron/` | Main process, `thumb://` protocol, preload IPC |
| `src/renderer/` | React user interface |
| `native/macos/` | macOS N-API addon for cloud-only files and coordinated writes |
| `tests/`, `scripts/` | Tests and verification tools |
| `docs/` | Design documents; start at [`docs/00_INDEX.md`](docs/00_INDEX.md) |

Design decisions and their reasons are in [`docs/DECISIONS.md`](docs/DECISIONS.md). To contribute, read
[`CONTRIBUTING.md`](CONTRIBUTING.md).

## Licence

Copyright (C) 2026 Andrzej Szwabe.

TEKA is licensed under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`); see [`LICENSE`](LICENSE).
It comes with no warranty. Third-party components are listed in
[`packaging/THIRD-PARTY-LICENSES.md`](packaging/THIRD-PARTY-LICENSES.md).
