// Builds a CI-only electron-builder config: the base YAML plus the extraResources entry
// that bundles a relocatable Perl for the bundled ExifTool.
//
// Why a script instead of CLI overrides: `-c.linux.extraResources[0].from=…` makes
// electron-builder 26.x reject the whole `linux` block ("configuration.linux should be one
// of these: null"), so the override has to be merged into a real config file.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import yaml from 'js-yaml';

const [perlDir, outFile] = process.argv.slice(2);
if (!perlDir || !outFile) {
  console.error('usage: node scripts/ci-builder-config.mjs <perlDir> <outFile>');
  process.exit(2);
}

const base = yaml.load(readFileSync(resolve(process.cwd(), 'electron-builder.yml'), 'utf-8'));
base.linux = base.linux ?? {};
base.linux.extraResources = [
  ...(base.linux.extraResources ?? []),
  { from: perlDir, to: 'perl' },
];

writeFileSync(outFile, JSON.stringify(base, null, 2));
console.log(`wrote ${outFile} (linux.extraResources += ${perlDir} -> perl)`);
