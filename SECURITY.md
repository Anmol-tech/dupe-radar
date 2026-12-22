# Security policy

## Reporting a vulnerability

Please report security problems privately through GitHub: **Security → Report a vulnerability** on this repository (a private security advisory). Don't open a public issue for them.

You can expect a first reply within a week. Fixes ship as a new release, and the `v1` tag moves to it.

## What Dupe Radar does, and what it can't do

- It reads PR and issue metadata (titles, descriptions, linked issues, changed file names) through the GitHub API. It never checks out or runs PR code.
- The only things it writes are one comment per item and, optionally, a label. Nothing in a PR or issue can make it close, merge, approve or run anything.
- Text from PRs and issues is treated as untrusted. It is sent to the model inside a randomly named tag, the model's answer must match a strict schema, and anything posted back is cleaned (no mentions, links or HTML).
- The model's API key comes from your repository secret and is masked in logs. On `pull_request` runs from forks, GitHub withholds secrets and Dupe Radar exits before it needs one.
- It needs `issues: write` and `pull-requests: write` to comment and label, and `actions: read` to find its own last scheduled run. It needs nothing else.

## Supported versions

Only the latest `v1.x` release gets fixes. Use `@v1` to receive them automatically, or pin a release tag or commit SHA and update it yourself.
