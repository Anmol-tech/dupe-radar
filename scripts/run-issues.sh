#!/usr/bin/env bash
# Issue benchmark: replay issue history on public repos with rules only and with the free decision model,
# at thresholds 0.85 and 0.80 (the second pass reuses cached verdicts, so it makes no new model calls).
# Needs gh auth, plus OPENROUTER_API_KEY in .env.
set -u
cd "$(dirname "$0")/.."
MODEL=perplexity/pplx-decider-v1.3:free
run() { # repo from to lookback
  for t in 0.85 0.80; do
    npx tsx scripts/backtest.ts --kind issue --repo "$1" --from "$2" --to "$3" --lookback "$4" \
      --provider openrouter-decisions --model "$MODEL" --threshold "$t" --max-model-calls 20000 \
      > /dev/null 2> "backtest-results/logs/issues_${1//\//__}_t$t.log" || echo "FAILED $1 @$t"
  done
  echo "done $1"
}
mkdir -p backtest-results/logs
run home-assistant/core 2026-10-05 2026-12-03 30 &
run pytorch/pytorch 2026-10-05 2026-12-03 30 &
run rust-lang/rust 2026-10-05 2026-12-03 30 &
run kubernetes/kubernetes 2026-09-05 2026-12-03 60 &
run openclaw/openclaw 2026-11-19 2026-11-25 14 &
run walidboulanouar/freefall 2026-12-15 2026-12-17 1 &
wait
npx tsx scripts/aggregate.ts > /dev/null
echo "all done"
