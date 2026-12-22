# Dupe Radar

[![GitHub Marketplace](https://img.shields.io/badge/Marketplace-Dupe%20Radar-purple?logo=github)](https://github.com/marketplace/actions/dupe-radar)
[![Release](https://img.shields.io/github/v/release/Anmol-tech/dupe-radar)](https://github.com/Anmol-tech/dupe-radar/releases)
[![CI](https://github.com/Anmol-tech/dupe-radar/actions/workflows/ci.yml/badge.svg)](https://github.com/Anmol-tech/dupe-radar/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> *Haven't I seen this PR before?*

A GitHub Action that flags **duplicate pull requests and issues** in busy repositories.
Cheap rules first, an optional fast model second, and it **comments only when confident**.
It never closes, merges or blocks anything.

- **Rules first, no AI needed.** Shortlists pairs by shared linked issues, similar titles and descriptions, and overlapping changed files, with files that many PRs touch weighted down so `src/index.ts` doesn't flag half the repo.
- **Optional decision model**: one fixed-format question per shortlisted pair → `{verdict, confidence, reason}`. OpenAI (or any OpenAI-compatible server), Anthropic, Gemini, local models through Ollama, or none.
- **Explains every match**, e.g. *"Both close #226020; 6 of 9 changed files are shared; titles are 72% similar."*
- **No server, no database.** Runs entirely in GitHub Actions with your repo's own token and (optionally) your own API key.
- **Scans an existing backlog** on demand and writes the results to the job summary.

## Quick start

1. Get a free [OpenRouter](https://openrouter.ai) key and add it as a repository secret named `OPENROUTER_API_KEY`.
2. Add `.github/workflows/dupe-radar.yml`:

```yaml
name: Dupe Radar
on:
  pull_request:
    types: [opened, reopened, edited, synchronize]
  issues:
    types: [opened, reopened, edited]
  schedule:
    - cron: '*/15 * * * *' # checks PRs from forks (see below)
  workflow_dispatch: # "Run workflow" button: scan the open backlog

permissions:
  contents: read
  pull-requests: write
  issues: write
  actions: read # lets each scheduled run pick up where the last successful one left off

# One run at a time per PR/issue (a newer event replaces an older run); scheduled runs queue.
concurrency:
  group: dupe-radar-${{ github.event.pull_request.number || github.event.issue.number || github.event_name }}
  cancel-in-progress: ${{ github.event_name != 'schedule' }}

jobs:
  dupe-radar:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: Anmol-tech/dupe-radar@v1
        with:
          provider: openrouter-decisions
          model: perplexity/pplx-decider-v1.3:free
          api-key: ${{ secrets.OPENROUTER_API_KEY }}
```

That's the setup that scored best in the [accuracy report](docs/ACCURACY.md), and it costs nothing. To run **rules only**, with no key and no AI, delete the three `with:` lines under `provider`.

> **Why `pull_request` plus a schedule?** On public repos GitHub now blocks `pull_request_target` by default, and `pull_request` runs for PRs from forks get a read-only token and no secrets. So Dupe Radar checks PRs from your own branches straight away, and a scheduled run checks new PRs from forks with your repo's normal permissions. GitHub often runs schedules late (on a quiet test repo, every few hours instead of every 15 minutes), so each run catches up from the last successful one rather than trusting the clock. Issues are checked straight away either way. Dupe Radar never checks out or runs PR code; it only reads titles, descriptions, linked issues and file names through the API.
>
> If you have an Actions policy that allows `pull_request_target`, you can use it instead of `pull_request` and drop the schedule: forks are then checked straight away too.

### Choosing a decision model

The rules shortlist candidate pairs, and a small, fast model then gives the verdict for each one. The model sees titles, descriptions, linked issues and changed-file names only, never code. Without a model, the rules decide alone, which works but raises about 10× more false alarms.

**Recommended: an OpenRouter decision model.** OpenRouter's [Decisions](https://openrouter.ai/models?output_modalities=decisions) models answer a typed question with calibrated probabilities instead of generated text. They take about 0.3 s per pair and cost nothing or about $0.00002. They were the most accurate option in our backtest. The PR text goes in a separate `state` field, and the only possible answers are `duplicate`, `overlaps` or `different`. Other models: `liquid/d1.3`, `typesafe/jev-1.16`.

Free models may keep prompts on the provider side. That's fine for public PRs, but for a private repo, prefer a paid model or a local one.

**A local model inside the runner.** No API key and no AI service: PR and issue text never leaves GitHub's runner. See [examples/dupe-radar-local-model.yml](examples/dupe-radar-local-model.yml). It starts Ollama in the job, caches `qwen2.5:3b` (about 1.9 GB) and points Dupe Radar at it. Expect roughly 10–40 s per pair on a standard CPU runner.

```yaml
      - uses: Anmol-tech/dupe-radar@v1
        with:
          provider: ollama
          model: qwen2.5:3b
          max-model-calls: '5'
```

**Other hosted models:**

```yaml
      - uses: Anmol-tech/dupe-radar@v1
        with:
          provider: anthropic # or openai, gemini, groq, ...
          api-key: ${{ secrets.ANTHROPIC_API_KEY }}
```

**Hosted APIs**

| `provider` | Default `model` | Key | Notes |
|---|---|---|---|
| `openai` | `gpt-5.4-nano` | required | JSON schema enforced |
| `anthropic` | `claude-haiku-5-5` | required | |
| `gemini` | `gemini-3.5-flash-lite` | required | JSON schema enforced |
| `openrouter` | set one, e.g. `qwen/qwen-2.5-7b-instruct` | required | Hundreds of models behind one key |
| `groq` | set one | required | Very fast inference |
| `together` | set one | required | |
| `mistral` | `mistral-small-latest` | required | |
| `deepseek` | `deepseek-chat` | required | |

**Self-hosted / local** (no key unless your server was started with one)

| `provider` | Default `base-url` | Default `model` |
|---|---|---|
| `ollama` | `http://localhost:11434` | `qwen2.5:3b` |
| `vllm` | `http://localhost:8000/v1` | set the served model name |
| `lmstudio` | `http://localhost:1234/v1` | set the loaded model name |
| `llamacpp` | `http://localhost:8080/v1` | `default` |
| `openai-compatible` | set `base-url` | set one |
| `mock` | | no network; for testing your workflow |

Every OpenAI-compatible provider tries a strict JSON schema first. If the server rejects that, Dupe Radar steps down to plain JSON mode, then to prompt-only, and remembers what worked. The answer is checked strictly either way.

The model only answers the question. The code then decides: Dupe Radar acts only on `duplicate` at or above `threshold`. Pairs past `max-model-calls`, and pairs whose call fails, fall back to the rules verdict. A bad key or an unknown model fails the run so you notice.

## When it runs

| Trigger | What happens |
|---|---|
| An issue is opened, reopened or edited | Compares it with **older** open issues. If confident, leaves (or updates) **one** comment, and/or adds a label. |
| A PR from a branch in the repo is opened, reopened, edited or pushed to | The same, compared with older open PRs. |
| `schedule` (every 15 min) | Checks open PRs from forks with activity since the last successful scheduled run that don't have a Dupe Radar comment yet. GitHub often runs schedules late, so it never relies on the clock alone. Without `actions: read` it falls back to the last `sweep-minutes`. |
| `workflow_dispatch` | Scans the whole open backlog and writes a table of likely duplicate pairs to the job summary. It comments only if `backlog-comment: true`. |
| Anything else | Nothing. It is not a required check and never closes or merges. |

## Inputs

| Input | Default | Description |
|---|---|---|
| `mode` | `comment` | `comment`, `label`, `both`, or `dry-run` (log only) |
| `threshold` | 0.85 rules-only, 0.80 with a model | Confidence needed before acting (defaults from the backtest) |
| `shortlist-threshold` | `0.45` | Rules score a PR pair needs to be considered at all |
| `issue-threshold` | 0.60 with a model, else same as `threshold` | Confidence needed before acting on an issue. Raise it (e.g. `0.80`) for fewer issue comments, at the cost of coverage. |
| `issue-shortlist-threshold` | 0.20 with a model, 0.45 rules only | The same for issues. Reworded issue duplicates score low, so the model judges more of them. |
| `signals` | all | Any of `linked-issue, title, files, body` |
| `ignore-paths` | | Extra globs of changed files to ignore |
| `use-default-ignore-paths` | `true` | Also ignore lockfiles and changelogs |
| `skip-authors` | dependabot, renovate, github-actions | Logins never checked |
| `label` | `possible-duplicate` | Label used in `label`/`both` mode |
| `ignore-label` | `not-a-duplicate` | Items with this label are never flagged or matched |
| `max-items` | `1000` | Open items fetched for comparison (newest first) |
| `max-matches` | `3` | Matches listed per comment |
| `provider` | `none` | `none`, a provider from the tables above, or `mock` |
| `model` | per provider | Override the default model |
| `api-key` | | Provider key, from a secret |
| `base-url` | per provider | API base URL override, e.g. your vLLM or Ollama host |
| `max-model-calls` | `10` | Cost cap per run |
| `backlog-comment` | `false` | Comment during backlog scans too |
| `sweep-minutes` | `30` | On `schedule` runs, the window used when the last successful run can't be read (no `actions: read`) or on the first run. Keep it a little above the cron interval. `0` makes `schedule` scan the backlog instead. |

Outputs: `count`, and `matches` (JSON).

## How the rules score a pair

Each signal gives a strength from 0 to 1, and the strengths are combined so that several moderate signals add up while no single weak one can trigger a comment:

| Signal | PRs | Issues |
|---|---|---|
| Same linked issue (`Fixes #N` on both) | 0.9 | 0.9 |
| Title similarity (TF-IDF cosine) | 0.75 | 0.75 |
| Changed-file overlap, with files many PRs touch weighted down | 0.7 | n/a |
| Description similarity (PR-template noise removed) | 0.5 | 0.7 |

Pairs where one item already mentions the other are skipped, and so are pairs where all of the overlapping files match `ignore-paths`.

## Safety

PR and issue text is written by strangers, so Dupe Radar treats it as untrusted:
- It only ever **comments or labels**. Nothing a PR or issue says can make it close, merge or run anything.
- Text it didn't produce itself is cleaned before it's posted: @mentions are broken, and HTML and links are removed.
- The model sees only metadata (never code). The untrusted text is passed as JSON inside a tag with a random name for each call, and the model is told to treat it as data only.
- The model can only return `{verdict, confidence, reason}`. Extra keys, unknown verdicts or a confidence outside 0–1 are rejected, and the rules verdict is used instead (at the rules-only bar, see below). The reason is cut to one short line, with links, mentions, control characters and `::` workflow commands removed.
- The model never triggers anything itself: the code decides based on the verdict and your threshold.

## Reliability

Dupe Radar is built to fail quietly and safely, never noisily:

| If… | Dupe Radar… |
|---|---|
| The model is down, rate-limited or out of credits | Retries once, then uses the rules verdict for that pair, but only at the **rules-only bar (0.85)**, so an outage never makes it act on weaker evidence than it would with no model. After 2 failures in a row it stops calling the model for the rest of the run. |
| The API key is wrong or the model name doesn't exist | Fails the run with the provider's message, so you notice and fix the setup. |
| GitHub returns a server error or rate limit | Retries server and network errors 3 times with backoff, waits out rate limits (up to 2 minutes), and splits heavy queries into smaller pages. If GitHub is still failing, the run fails with a message and can be re-run. |
| Two runs for the same item overlap | Keeps one comment: the workflow's `concurrency` group runs them one at a time, and if two comments slip through anyway, the extra one is deleted. |
| The PR comes from a fork, or a bot opened it | Exits straight away, before it needs a secret or makes an API call, so those runs never fail for lack of a key. |
| GitHub runs the schedule late or skips a run | With `actions: read`, the next run checks everything since the last *successful* run (up to 7 days back), so no PR from a fork is missed. |
| The workflow lacks write permission | Fails with the exact `permissions:` block to add. |
| An item was deleted or transferred before the run | Does nothing. |

**Limits on the free model.** OpenRouter caps how many requests an account can send to free models per minute and per day. On a busy repo the cap can run out; Dupe Radar then falls back to the rules as described above. `max-model-calls` (default 10 per run) keeps usage predictable. If you see "using rules only" warnings often, use a paid decision model (about $0.00002 per pair) or raise your OpenRouter limits.

**Versions.** `@v1` follows compatible releases. To pin exactly, use a release tag such as `@v1.0.0` or a full commit SHA.

### Troubleshooting

| Message | Fix |
|---|---|
| `Resource not accessible by integration` | Add the `permissions:` block from the quick start. |
| `Provider "…" needs an API key` | Add the repository secret (for example `OPENROUTER_API_KEY`) and pass it as `api-key`. |
| `HTTP 401`, `403` or `404` from the provider | The key is wrong or revoked, or the model name doesn't exist. |
| `The decision model failed 2 times in a row; using rules only` | The model was unreachable or rate-limited for this run. Nothing to do unless it happens often (see the free-model limits above). |
| `Add actions: read to the workflow's permissions` | The schedule works without it, but a late run can then miss PRs from forks. |
| No comments on PRs from forks | The workflow file must be on the default branch for `schedule` to run, and GitHub turns off schedules in repos with no activity for 60 days. |

## Accuracy

Replayed against **29,776 real pull requests from 7 public repos**. Each PR was compared only with the PRs that were open when it was created, exactly as the action would have seen it. The answer key is **human-confirmed duplicates only**: a maintainer's "duplicate of #N" comment, or the PR's own author closing it as a duplicate. Bot labels never count, so an AI is never graded by another AI.

Full report with every run, charts and the misses explained: **[docs/ACCURACY.md](docs/ACCURACY.md)**.

**All repos pooled**

| Setup | Duplicates caught | False alarms on look-alikes¹ | Comments per 1,000 PRs |
|---|---|---|---|
| Rules only (threshold 0.85) | 69% (9 / 13) | 3.0% (240 / 7,902) | 32.4 |
| **Rules + free decision model** (`openrouter-decisions`, `perplexity/pplx-decider-v1.3:free`, threshold 0.80) | **92% (12 / 13)** | **0.3% (22 / 7,902)** | **20.2** |
| Rules + `liquid/d1.3` (0.80) | 77% (10 / 13) | 0.3% (25 / 7,902) | 19.2 |
| Rules + `typesafe/jev-1.16` (0.80) | 69% (9 / 13) | 0.3% (24 / 7,902) | 18.5 |

**Per repo** (rules only → rules + free decision model)

| Repo | PRs replayed | Caught | False alarms¹ | Comments / 1,000 PRs |
|---|---|---|---|---|
| kubernetes/kubernetes | 2,240 | 1/2 → **2/2** | 28.4% → **3.2%** | 80.4 → **41.1** |
| pytorch/pytorch | 6,021 | 3/5 → **4/5** | 69.2% → **0%** | 65.6 → **47.7** |
| rust-lang/rust | 2,350 | n/a² | 0.8% → 0.8% | 45.5 → **5.5** |
| home-assistant/core | 9,237 | 2/3 → **3/3** | 1.4% → **0.1%** | 18.6 → **7.7** |
| openclaw/openclaw | 2,498 | 1/1 → 1/1 | 1.7% → **0.6%** | 21.6 → 23.6 |
| Homebrew/homebrew-core | 6,079 | n/a² | 0.3% → 0% | 1.5 → 1.3 |
| walidboulanouar/freefall³ | 1,351 | 2/2 → 2/2 | n/a | 35.5 → 52.6 |

¹ **Look-alikes** are pairs the rules shortlisted (similar title, files or issue) where **both PRs were merged**, so maintainers kept both: almost certainly not duplicates.
² No human-confirmed duplicate pair could have been caught in the window. Homebrew's "duplicate of" mentions turned out to be bot-generated PR template text.
³ A 3-day-old repo flooded with agent PRs: few labels yet. A hand check of the model's extra flags found most were genuine reworded duplicates.

**What this shows**
- A decision model cuts false alarms about **10×** and comments by about **40%**, while catching *more* duplicates, because it recognises reworded duplicates that the rules miss.
- Rules alone are noisy where many PRs touch the same files (kubernetes, pytorch). A model fixes that.
- **The catch rate rests on only 13 catchable human-confirmed pairs**, so treat it as indicative. Most labelled duplicates can't be caught at all, because the original was already closed when the duplicate opened. The false-alarm and noise numbers rest on about 8,000 pairs and 30,000 PRs.
- The threshold defaults come from this sweep. Lower thresholds help a model, not the rules: rules only at 0.80 means 5.3% false alarms and 49 comments per 1,000 PRs.

**Issues** are harder: duplicate reports are often worded very differently. Across 6,997 issues from 6 repos, the free model caught **45% (19 / 42)** of human-confirmed issue duplicates, with **0.1%** false alarms on look-alike issues. When it comments it is almost always right, but it misses about half of issue duplicates. Details are in the [accuracy report](docs/ACCURACY.md#issues).

**Compared with other approaches:** most duplicate detectors compare embeddings (meaning) or fuzzy titles against a threshold, and none publishes accuracy. We ran both methods on the same data. To catch as many duplicate PRs as Dupe Radar (12 of 13), embeddings must comment on 475 of every 1,000 PRs, against Dupe Radar's 20.2. On issues, near Dupe Radar's catch level, embeddings make about 4× more comments and many times more false alarms. See [the comparison](docs/ACCURACY.md#compared-with-other-approaches).

**Cost:** the free model costs $0. The paid decision models cost about $0.00002 per pair, which is cents per month even for the busiest repos. The whole 7-repo benchmark with two paid models cost about $1.50.

**Reproduce:** `scripts/run-all.sh` (needs `gh` auth, plus `OPENROUTER_API_KEY` in `.env` for the models), then `scripts/sweep.sh` to rescore from cache at no cost. Results go to `backtest-results/SUMMARY.md`. *Not yet included: a PRism baseline.*

## Development

```bash
npm install
npm run all          # typecheck + tests + bundle to dist/
npm run scan -- owner/repo [pr|issue] [maxItems]   # read-only local scan, uses GITHUB_TOKEN or `gh auth token`
npm run backtest -- --repo owner/repo [--provider openrouter-decisions --model perplexity/pplx-decider-v1.3:free]
```

`dist/` is committed because GitHub runs it directly. CI fails if it's out of date, so Dependabot's npm PRs need `npm run build` and a commit before merging. CI also runs the built action on this repo in dry-run mode.

## License

MIT
