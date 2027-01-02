// Offline experiment: which known works appear in a view, and where. Not part of the app.
//   node scripts/lab/artwork-in-view/run.mjs bench --out dir         (draw a stand-in dataset)
//   node scripts/lab/artwork-in-view/run.mjs evaluate [--dataset dir] [--report dir]
//        [--detectors orb,akaze] [--long-edges 1400,2000,0] [--shortlist 50] [--note text]
// The work runs in a child process that is killed after TEKA_LAB_TIMEOUT_MS (default 60 minutes),
// so a library that stops answering cannot leave the run hanging.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const [step, ...rest] = process.argv.slice(2);
if (step !== 'bench' && step !== 'evaluate') {
  console.error('Say what to do: bench or evaluate.');
  process.exit(1);
}

if (process.env.TEKA_LAB_CHILD) {
  const entry = fileURLToPath(new URL(`./${step}.ts`, import.meta.url));
  const { module } = await runnerImport(entry, { configFile: false, logLevel: 'error' });
  try {
    await module.main(rest);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
} else {
  const result = spawnSync(process.execPath, process.argv.slice(1), {
    stdio: 'inherit',
    env: { ...process.env, TEKA_LAB_CHILD: '1' },
    timeout: Number(process.env.TEKA_LAB_TIMEOUT_MS ?? 3_600_000),
    killSignal: 'SIGKILL',
  });
  if (result.error) console.error(`The run was stopped: ${result.error.message}`);
  process.exitCode = result.status ?? 1;
}
