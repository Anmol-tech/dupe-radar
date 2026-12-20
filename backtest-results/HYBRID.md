# Hybrid for issues: rules + embeddings shortlist, free decision model decides

Threshold 0.8, up to 5 nearest issues by embedding added per issue, model perplexity/pplx-decider-v1.3:free.

| Shortlist | Caught | False alarms on look-alikes | Comments / 1,000 issues | Model calls / issue |
|---|---|---|---|---|
| rules + embeddings ≥ 0.85 | 16 / 42 (38.1%) | 0.1% (2 / 2233) | 34.6 | 2.5 |
| rules + embeddings ≥ 0.80 | 17 / 42 (40.5%) | 0.1% (2 / 2233) | 36.0 | 2.5 |
| rules + embeddings ≥ 0.75 | 17 / 42 (40.5%) | 0.1% (2 / 2233) | 36.9 | 2.7 |
| rules + embeddings ≥ 0.70 | 17 / 42 (40.5%) | 0.1% (2 / 2233) | 38.4 | 3.0 |
| rules + embeddings ≥ 0.65 | 18 / 42 (42.9%) | 0.1% (2 / 2233) | 40.4 | 3.9 |
| rules shortlist only | 15 / 42 (35.7%) | 0.1% (2 / 2233) | 34.4 | 2.4 |
