# dejaview

> *Haven't I seen this PR before?*

A GitHub Action that flags **duplicate pull requests and issues** in busy repositories.
Cheap rules first, an optional fast model second, and it **comments only when confident**.
It never closes, merges or blocks anything.

- **Rules first, no AI needed.** Shortlists pairs by shared linked issues, similar titles and descriptions, and overlapping changed files, with files that many PRs touch weighted down so `src/index.ts` doesn't flag half the repo.
- **Optional decision model** *(coming in v0.2)*: one fixed-format question per shortlisted pair → `{verdict, confidence, reason}`. OpenAI, Anthropic, Gemini, Ollama, or none.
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
| `provider`, `model`, `api-key`, `ollama-url`, `max-model-calls` | `none` | Decision model *(v0.2)* |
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
- *(v0.2)* The model sees only metadata (never code), gets the untrusted text as clearly marked data, and must answer in a fixed format. Anything else is discarded.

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
