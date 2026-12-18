#!/usr/bin/env bash
# Backtest several repos: rules only, then each decision model. Data and verdicts are cached in .cache/,
# so re-running is cheap. Usage: scripts/run-all.sh [parallel_repos]
set -uo pipefail
cd "$(dirname "$0")/.."
PARALLEL="${1:-3}"
export MODELS="${MODELS:-perplexity/pplx-decider-v1.3:free liquid/d1.3 typesafe/jev-1.16}"
mkdir -p backtest-results/logs

# repo  from  to  lookback-days   (windows end 2 weeks ago so duplicates have been closed and labelled)
REPOS="
openclaw/openclaw         2026-11-19 2026-11-25 14
Homebrew/homebrew-core    2026-11-04 2026-12-03 7
pytorch/pytorch           2026-10-05 2026-12-03 30
rust-lang/rust            2026-10-05 2026-12-03 30
home-assistant/core       2026-10-05 2026-12-03 30
kubernetes/kubernetes     2026-09-05 2026-12-03 60
walidboulanouar/freefall  2026-12-15 2026-12-17 1
"

run_repo() {
  local repo=$1 from=$2 to=$3 lookback=$4
  local log="backtest-results/logs/${repo//\//__}.log"
  echo "[$(date +%T)] start $repo" >&2
  npx tsx scripts/backtest.ts --repo "$repo" --from "$from" --to "$to" --lookback "$lookback" >/dev/null 2>>"$log" \
    || { echo "[$(date +%T)] FAILED rules $repo (see $log)" >&2; return; }
  for m in $MODELS; do
    npx tsx scripts/backtest.ts --repo "$repo" --from "$from" --to "$to" --lookback "$lookback" \
      --provider openrouter-decisions --model "$m" --max-model-calls 8000 >/dev/null 2>>"$log" \
      || echo "[$(date +%T)] FAILED $m on $repo (see $log)" >&2
  done
  echo "[$(date +%T)] done  $repo" >&2
}
export -f run_repo
echo "$REPOS" | grep -v '^\s*$' | xargs -P "$PARALLEL" -L 1 bash -c 'run_repo "$@"' _
npx tsx scripts/aggregate.ts
