// Asks whether the installed opencv-wasm can do one feature-matching pass without hanging.
// The pass runs in a child process that is killed after a deadline, so a hang cannot reach the caller.
//   node scripts/lab/artwork-in-view/opencv-probe.mjs [--timeout-ms 60000] [--sizes 300,1200]
import { spawnSync } from 'node:child_process';
import { writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    'timeout-ms': { type: 'string', default: '60000' },
    sizes: { type: 'string', default: '300,600,1200' },
    child: { type: 'string' },
  },
});

/** Synchronous, so that the last stage reached is on record even when the next one never returns. */
const say = (record) => writeSync(1, `${JSON.stringify(record)}\n`);

function textured(size, shift) {
  const data = new Uint8Array(size * size).fill(128);
  let state = 1;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  for (let block = 0; block < 400; block += 1) {
    const side = 4 + Math.floor(random() * (size / 12));
    const left = Math.floor(random() * (size - side)) + shift;
    const top = Math.floor(random() * (size - side));
    const grey = Math.floor(random() * 255);
    for (let y = top; y < top + side; y += 1) {
      data.fill(grey, y * size + left, y * size + Math.min(size, left + side));
    }
  }
  return data;
}

function child(size) {
  let started = performance.now();
  const done = (stage, more = {}) => {
    say({ stage, ms: Math.round(performance.now() - started), ...more });
    started = performance.now();
  };
  const { cv } = createRequire(import.meta.url)('opencv-wasm');
  done('load');
  const first = cv.matFromArray(size, size, cv.CV_8UC1, textured(size, 0));
  const second = cv.matFromArray(size, size, cv.CV_8UC1, textured(size, 7));
  const orb = new cv.ORB(2000);
  const mask = new cv.Mat();
  const keys = [new cv.KeyPointVector(), new cv.KeyPointVector()];
  const descriptors = [new cv.Mat(), new cv.Mat()];
  done('allocate');
  orb.detectAndCompute(first, mask, keys[0], descriptors[0]);
  done('detect-first', { features: descriptors[0].rows });
  orb.detectAndCompute(second, mask, keys[1], descriptors[1]);
  done('detect-second', { features: descriptors[1].rows });
  const matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
  const matches = new cv.DMatchVectorVector();
  matcher.knnMatch(descriptors[0], descriptors[1], matches, 2);
  done('knn-match', { matches: matches.size() });
  const from = [];
  const to = [];
  for (let at = 0; at < matches.size(); at += 1) {
    const pair = matches.get(at);
    if (pair.size() >= 2 && pair.get(0).distance < 0.75 * pair.get(1).distance) {
      const a = keys[0].get(pair.get(0).queryIdx).pt;
      const b = keys[1].get(pair.get(0).trainIdx).pt;
      from.push(a.x, a.y);
      to.push(b.x, b.y);
    }
    pair.delete();
  }
  done('ratio-test', { good: from.length / 2 });
  if (from.length >= 8) {
    const source = cv.matFromArray(from.length / 2, 1, cv.CV_32FC2, from);
    const target = cv.matFromArray(to.length / 2, 1, cv.CV_32FC2, to);
    const inliers = new cv.Mat();
    cv.findHomography(source, target, cv.RANSAC, 5, inliers);
    done('homography');
  }
  done('finished');
}

/**
 * The library object has its own `then`, so returning it from an `async` function makes JavaScript
 * treat it as a promise. This reports whether that ever settles; a caller that must not stall on it
 * passes the object around wrapped, or uses it synchronously.
 */
function childThenable() {
  const { cv } = createRequire(import.meta.url)('opencv-wasm');
  const names = ['SIFT', 'AKAZE', 'ORB', 'BRISK', 'matchTemplate', 'findHomography'];
  say({
    stage: 'available',
    hasThen: typeof cv.then === 'function',
    ...Object.fromEntries(names.map((name) => [name, typeof cv[name] !== 'undefined'])),
  });
  (async () => cv)().then(() => {
    say({ stage: 'async-return-settled' });
    process.exit(0);
  });
}

if (values.child === 'thenable') {
  childThenable();
} else if (values.child) {
  child(Number(values.child));
  process.exit(0);
} else {
  const timeout = Number(values['timeout-ms']);
  const check = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), '--child', 'thenable'],
    { encoding: 'utf8', timeout: Math.min(timeout, 15000), killSignal: 'SIGKILL' },
  );
  say({
    check: 'async-return',
    outcome: (check.stdout ?? '').includes('async-return-settled') ? 'settled' : 'stalled',
    output: check.stdout,
  });
  for (const size of values.sizes.split(',').map(Number)) {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(import.meta.url), '--child', String(size)],
      { encoding: 'utf8', timeout, killSignal: 'SIGKILL' },
    );
    const stages = (result.stdout ?? '')
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line));
    const finished = stages.some(({ stage }) => stage === 'finished');
    say({
      size,
      outcome: finished ? 'finished' : result.error?.code === 'ETIMEDOUT' ? 'hung' : 'failed',
      lastStage: stages.at(-1)?.stage ?? null,
      stages,
      ...(finished ? {} : { error: (result.stderr ?? '').slice(0, 400) }),
    });
  }
}
