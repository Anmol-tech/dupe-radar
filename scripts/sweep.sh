#!/usr/bin/env bash
# Rescore every repo and model at several thresholds from the cache only (--max-model-calls 0 makes the
# backtest refuse any paid call). Run scripts/run-all.sh first so the data and verdicts are cached.
# Usage: scripts/sweep.sh [thresholds...]   e.g. scripts/sweep.sh 0.85 0.80 0.75
set -uo pipefail
cd "$(dirname "$0")/.."
THRESHOLDS=("${@:-0.85 0.80 0.75}")
[ $# -eq 0 ] && THRESHOLDS=(0.85 0.80 0.75)
MODELS=(perplexity/pplx-decider-v1.3:free liquid/d1.3 typesafe/jev-1.16)
REPOS=(
  "openclaw/openclaw 2026-11-19 2026-11-25 14"
  "Homebrew/homebrew-core 2026-11-04 2026-12-03 7"
  "pytorch/pytorch 2026-10-05 2026-12-03 30"
  "rust-lang/rust 2026-10-05 2026-12-03 30"
  "home-assistant/core 2026-10-05 2026-12-03 30"
  "kubernetes/kubernetes 2026-09-05 2026-12-03 60"
  "walidboulanouar/freefall 2026-12-15 2026-12-17 1"
)
LOG=backtest-results/logs/sweep.log
mkdir -p backtest-results/logs
: > "$LOG"

one() { # repo from to lookback threshold [model]
  local args=(--repo "$1" --from "$2" --to "$3" --lookback "$4" --threshold "$5" --max-model-calls 0)
  [ -n "${6:-}" ] && args+=(--provider openrouter-decisions --model "$6")
  npx tsx scripts/backtest.ts "${args[@]}" >/dev/null 2>>"$LOG" || echo "FAILED $1 @$5 ${6:-rules}" | tee -a "$LOG" >&2
}

for r in "${REPOS[@]}"; do
  read -r repo from to lookback <<<"$r"
  for t in "${THRESHOLDS[@]}"; do
    (
      one "$repo" "$from" "$to" "$lookback" "$t"
      for m in "${MODELS[@]}"; do one "$repo" "$from" "$to" "$lookback" "$t" "$m"; done
    ) &
  done
  wait
  echo "scored $repo" >&2
done
npx tsx scripts/aggregate.ts >/dev/null
echo "wrote backtest-results/SUMMARY.md" >&2
