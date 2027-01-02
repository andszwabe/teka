// Builds and scores the reference dataset, which stays outside the repository:
//   node scripts/dataset/run.mjs topup [--ref dir]          (asks the museum's open-access service)
//   node scripts/dataset/run.mjs review [--ref dir] [--seed text]   (contact sheets, view labels)
//   node scripts/dataset/run.mjs generate [--ref dir] [--out dir] [--seed text]
//   node scripts/dataset/run.mjs score [--ref dir] [--dataset dir] [--report dir]
// Not named after either step: an import of `./generate` must find `generate.ts`, never a launcher.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const [step, ...rest] = process.argv.slice(2);
if (!['topup', 'review', 'generate', 'score'].includes(step)) {
  console.error('Say what to do: topup, review, generate or score.');
  process.exit(1);
}
const entry = fileURLToPath(new URL(`./${step}.ts`, import.meta.url));
// The app's build gives its core a `__dirname` for each file; give the same here.
const dirnames = {
  name: 'dirname',
  transform(code, id) {
    if (!id.endsWith('.ts') || !code.includes('__dirname')) return null;
    return { code: `const __dirname = ${JSON.stringify(path.dirname(id))};\n${code}`, map: null };
  },
};
const { module } = await runnerImport(entry, {
  configFile: false,
  logLevel: 'error',
  plugins: [dirnames],
});
try {
  await module.main(rest);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
