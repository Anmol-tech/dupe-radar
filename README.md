# dejaview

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

Add `.github/workflows/dejaview.yml`:

```yaml
name: dejaview
on:
  pull_request_target:
    types: [opened, reopened, edited, synchronize]
  issues:
    types: [opened, reopened, edited]
  workflow_dispatch:

permissions:
  contents: read
  pull-requests: write
  issues: write

jobs:
  dejaview:
    runs-on: ubuntu-latest
    steps:
      - uses: OWNER/dejaview@v1
        with:
          mode: comment
```

> **Why `pull_request_target`?** It lets the action comment on PRs from forks. That's safe here because dejaview never checks out or runs the PR's code. It only reads titles, descriptions, linked issues and file names through the API.

### With a decision model

The rules shortlist candidate pairs; a small, fast model then gives the verdict for each one. It sees titles, descriptions, linked issues and changed-file names only, never code.

**Recommended: a local model inside the runner.** No API key, no AI service, and PR/issue text never leaves GitHub's runner. See [examples/dejaview-local-model.yml](examples/dejaview-local-model.yml): it starts Ollama in the job, caches `qwen2.5:3b` (~1.9 GB), and points dejaview at it.

```yaml
      - uses: OWNER/dejaview@v1
        with:
          provider: ollama
          model: qwen2.5:3b
          max-model-calls: '5'
```

On 10 hand-checked pairs from a busy repo, `qwen2.5:3b` matched a human reading on 8, including rejecting a Linux-vs-Windows look-alike that the rules alone flagged. `llama3.2:3b` called every pair a duplicate, so we don't recommend it. Expect roughly 10–40 s per pair on a standard CPU runner.

Or use a hosted model:

```yaml
      - uses: OWNER/dejaview@v1
        with:
          provider: anthropic # or openai, gemini, ollama
          api-key: ${{ secrets.ANTHROPIC_API_KEY }}
          max-model-calls: '10'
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

Every OpenAI-compatible provider tries a strict JSON schema first. If the server rejects that, dejaview steps down to plain JSON mode, then to prompt-only, and remembers what worked. The answer is checked strictly either way.

The model only answers the question. The code then decides: dejaview acts only on `duplicate` at or above `threshold`. Pairs past `max-model-calls`, and pairs whose call fails, fall back to the rules verdict. A bad key or an unknown model fails the run so you notice.

## When it runs

| Trigger | What happens |
|---|---|
| A PR or issue is opened, reopened or edited (and a PR is pushed to) | Compares it with **older** open items of the same kind. If confident, leaves (or updates) **one** comment on the newer item, and/or adds a label. |
| `workflow_dispatch` / `schedule` | Scans the whole open backlog and writes a table of likely duplicate pairs to the job summary. Comments only if `backlog-comment: true`. |
| Anything else | Nothing. It is not a required check and never closes or merges. |

## Inputs

| Input | Default | Description |
|---|---|---|
| `mode` | `comment` | `comment`, `label`, `both`, or `dry-run` (log only) |
| `threshold` | `0.85` | Confidence needed before acting |
| `shortlist-threshold` | `0.45` | Rules score needed to be considered at all |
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

PR and issue text is written by strangers, so dejaview treats it as untrusted:
- It only ever **comments or labels**. Nothing a PR or issue says can make it close, merge or run anything.
- Text it didn't produce itself is cleaned before it's posted: @mentions are broken, and HTML and links are removed.
- The model sees only metadata (never code). The untrusted text is passed as JSON inside a tag with a random name for each call, and the model is told to treat it as data only.
- The model can only return `{verdict, confidence, reason}`. Extra keys, unknown verdicts or a confidence outside 0–1 are rejected, and the rules verdict is used instead. The reason is cut to one short line, with links, mentions, control characters and `::` workflow commands removed.
- The model never triggers anything itself: the code decides based on the verdict and your threshold.

## Accuracy

> Coming in v0.3: replayed against real history, using maintainer "duplicate of #N" comments as the answer key, and compared with PRism as a baseline.

| Repo | PRs replayed | Catch rate | False-alarm rate | Comments / 1,000 PRs | Mode |
|---|---|---|---|---|---|
| Homebrew/homebrew-core | | | | | rules |
| openclaw/openclaw | | | | | rules |

## Development

```bash
npm install
npm run all          # typecheck + tests + bundle to dist/
npm run scan -- owner/repo [pr|issue] [maxItems]   # read-only local scan, uses GITHUB_TOKEN or `gh auth token`
```

`dist/` is committed because GitHub runs it directly. CI fails if it's out of date.

## License

MIT
