# Changelog

All notable changes are listed here. Versions follow [Semantic Versioning](https://semver.org): `@v1` always points to the latest `1.x.y`.

## 1.0.0 (2026-12-22)

First release, on the [GitHub Marketplace](https://github.com/marketplace/actions/dupe-radar). See the [release notes](docs/releases/v1.0.0.md).

- Rules shortlist (linked issues, titles, descriptions, changed files) and an optional decision model, with OpenRouter Decisions, OpenAI-compatible servers, Anthropic, Gemini and Ollama.
- Triggers: `pull_request`, `issues`, a scheduled sweep for PRs from forks, and a backlog scan on `workflow_dispatch`.
- Defaults from a replay of 29,776 PRs and 6,997 issues: threshold 0.80 with a model (0.85 rules only), 0.60 for issues with a model.
- Reliability: rules-only bar (0.85) when the model can't answer, model switched off after 2 failures in a row, GitHub retries and rate-limit handling, one comment per item even when runs overlap, early exit for forks and bots before any secret is needed, and a sweep that catches up after late schedules.
