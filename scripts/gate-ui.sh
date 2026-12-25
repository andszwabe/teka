#!/usr/bin/env bash
# gate-ui.sh — the UI-slice gate for TEKA (H5/H6). One command, the same one the overseer re-runs.
#
# Why: a green vitest alone is not evidence for a renderer change; the built app has to be checked too.
#
# Double vitest pass: vitest runs twice consecutively by default because an intermittent unhandled
# rejection can fail one run while every test passes — a suite that exits 0 with "Errors 1 error" is
# not green. Override via GATE_UI_VITEST_PASSES (default 2).
#
# Usage: [GATE_UI_VITEST_PASSES=2] bash scripts/gate-ui.sh
# Exit: 0 all stages green · 1 first failing stage (named in the output).
set -uo pipefail
cd "$(dirname "$0")/.." || { echo "GATE_UI no repo"; exit 1; }
export SHARP_IGNORE_GLOBAL_LIBVIPS=1

VITEST_PASSES="${GATE_UI_VITEST_PASSES:-2}"
if ! [[ "$VITEST_PASSES" =~ ^[1-9][0-9]*$ ]]; then
  echo "GATE_UI invalid GATE_UI_VITEST_PASSES=$VITEST_PASSES (expected positive integer >= 1)"
  exit 1
fi

echo "GATE_UI stage 1/4 typecheck"
npm run typecheck || { echo "GATE_UI typecheck FAILED"; exit 1; }

echo "GATE_UI stage 2/4 lint"
npm run lint || { echo "GATE_UI lint FAILED"; exit 1; }

echo "GATE_UI stage 3/4 vitest ($VITEST_PASSES consecutive pass(es); GATE_UI_VITEST_PASSES=$VITEST_PASSES)"
for ((pass = 1; pass <= VITEST_PASSES; pass++)); do
  log="$(mktemp -t teka-gate-XXXXXX.log)"
  npx vitest run --reporter=dot >"$log" 2>&1
  rc=$?
  grep -E "Test Files|Tests  " "$log" | tail -2
  if [ "$rc" -ne 0 ] || grep -qE "^ *Errors +[1-9]" "$log"; then
    echo "GATE_UI vitest pass $pass/$VITEST_PASSES FAILED (rc=$rc)"
    grep -B2 -A12 "Unhandled Error\|Unhandled Rejection\|FAIL " "$log" | head -60
    echo "GATE_UI full log kept at $log"
    exit 1
  fi
  rm -f "$log"
done

echo "GATE_UI stage 4/4 build + verify:stages"
npm run build || { echo "GATE_UI build FAILED"; exit 1; }
ps -eo pid,comm | awk '$2=="electron"{print $1}' | xargs -r kill
timeout 300 npm run verify:stages
rc=$?
echo "GATE_UI rc=$rc"
exit "$rc"
