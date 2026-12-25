# Contributing to TEKA

## Development setup

Use Node.js 24 (the version in `.nvmrc`) and Perl 5.

```bash
npm ci
npm run dev
```

## Gate commands

All of these must pass before a pull request is merged:

```bash
npm run typecheck
npm run lint
SHARP_IGNORE_GLOBAL_LIBVIPS=1 npx vitest run
npm run build
```

Check both the exit code and the test summary: a run that prints `Errors N` is not passing, even with exit code 0. For
user interface changes also run `bash scripts/gate-ui.sh`.

## Dependency overrides

`package.json` carries bounded npm `overrides` for patched transitive build helpers (`tar`, `minimatch`, `semver`,
`node-gyp`; see D-149). Do not remove or loosen them without a clean `npm ci`, the full gate and a package build — a warm
cache can hide a `tar` extraction break.

## Branches

Work happens on `dev` (feature branches fork from `dev` and merge back into it). Merging `dev` into `main` and cutting a
release tag is the maintainer's decision; CI verifies both `main` and `dev`.

## Pull requests

1. Open an issue first for large or design-changing work.
2. Read [`AGENTS.md`](AGENTS.md) and [`docs/00_INDEX.md`](docs/00_INDEX.md). A change has to agree with
   [`docs/DECISIONS.md`](docs/DECISIONS.md), or say why a decision should change.
3. Keep each pull request to one topic, with tests.
4. Include this statement in the pull request description (see [`CLA.md`](CLA.md)):

   > I agree to the contribution being licensed under AGPL-3.0 and grant Andrzej Szwabe the right to relicense it

## Privacy and test data

- Never add personal data of real clients, artists or galleries, in code, tests, documents, screenshots or metadata.
- Never add unlicensed photographs. Test fixtures must be synthetic, public domain or Creative Commons, with the source
  and licence recorded next to the fixture.
- Example text uses a long-dead artist (`Marcel Broodthaers`) and a generic venue (`Example Gallery`).

## Licence

TEKA is `AGPL-3.0-only`. Copyright (C) 2026 Andrzej Szwabe.
