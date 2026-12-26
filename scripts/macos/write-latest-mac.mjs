#!/usr/bin/env node
// Write latest-mac.yml for the signed update zip, in the format electron-updater reads.
// Usage: node scripts/macos/write-latest-mac.mjs <version> <zip-path> <out-yml>
import { createHash } from 'node:crypto';
import { createReadStream, statSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

const ASSET = 'TEKA-arm64.zip';

function fail(message) {
  process.stderr.write(`write-latest-mac: ${message}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.length !== 3) fail('usage: write-latest-mac.mjs <version> <zip-path> <out-yml>');
const [version, zipPath, outPath] = args;

if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  fail('version must look like 1.2.3 (no leading "v")');
}
if (basename(zipPath) !== ASSET) fail(`zip must be named ${ASSET}`);
if (!outPath.endsWith('.yml')) fail('output path must end in .yml');

try {
  const stat = statSync(zipPath);
  if (!stat.isFile() || stat.size === 0) fail('zip is empty or not a file');

  const hash = createHash('sha512');
  let size = 0;
  for await (const chunk of createReadStream(zipPath)) {
    hash.update(chunk);
    size += chunk.length;
  }
  const sha512 = hash.digest('base64');

  const yml = [
    `version: ${version}`,
    'files:',
    `  - url: ${ASSET}`,
    `    sha512: ${sha512}`,
    `    size: ${size}`,
    `path: ${ASSET}`,
    `sha512: ${sha512}`,
    `releaseDate: '${new Date().toISOString()}'`,
    '',
  ].join('\n');
  writeFileSync(outPath, yml);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
