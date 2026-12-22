# Dupe Radar accuracy report

*Benchmark run 2026-12-18 · Dupe Radar main branch · raw per-run results in [`backtest-results/`](../backtest-results/SUMMARY.md)*

## Headline

**With a free decision model, Dupe Radar caught 12 of 13 human-confirmed duplicate PRs and raised a false alarm on 0.3% of look-alike PRs, across 29,776 real PRs from 7 public repos.**

**Against the methods other tools use** (embeddings, fuzzy title matching), at the same noise level it catches 4–6× more duplicate PRs, and on issues it raises a small fraction of their false alarms. See [Compared with other approaches](#compared-with-other-approaches).

**On issues it is just as precise but catches less:** 19 of 42 confirmed issue duplicates, with 0.1% false alarms, across 6,997 issues. See [Issues](#issues).

| Setup (threshold) | Duplicates caught | False alarms on look-alikes | Comments per 1,000 PRs | Model cost |
|---|---|---|---|---|
| Rules only (0.85) | 9 / 13 (69.2%) | 3.0% (240 / 7,902) | 32.4 | $0 |
| **Rules + `pplx-decider` free (0.80)** | **12 / 13 (92.3%)** | **0.3% (22 / 7,902)** | **20.2** | **$0** |

Adding the model cuts false alarms 10× and comment volume by 38%, and it catches 3 more duplicates. The action now ships with these defaults: a threshold of 0.85 for rules only and 0.80 with a model.

```mermaid
xychart-beta
    title "False alarms on look-alike PRs (%), all repos pooled"
    x-axis ["Rules 0.85", "Rules 0.80", "Rules 0.75", "pplx 0.80", "liquid 0.80", "jev 0.80"]
    y-axis "False-alarm rate (%)" 0 --> 9
    bar [3.0, 5.3, 8.1, 0.3, 0.3, 0.3]
```

---

## How the test works

1. **Replay history.** For every PR created in a repo's window, Dupe Radar compares it only with the PRs that were **open at that moment**, which is exactly what the action would have seen. A look-back pool before the window supplies the older open PRs.
2. **Human answer key.** A pair counts as a real duplicate only when a person said so: a maintainer (OWNER, MEMBER or COLLABORATOR) commented "duplicate of #N", "dupe of #N", "duplicate to #N" or "as a duplicate", or the PR's own author closed it that way. Bot comments never count, so no AI is graded against another AI. Duplicate clusters are merged with union-find, so flagging any PR in the cluster counts.
3. **Look-alikes as the negative set.** These are pairs the rules shortlisted (similar title, files or linked issue) where **both PRs were merged**. Maintainers kept both, so they are almost certainly not duplicates. A flag on one of these is a false alarm.
4. **Metrics**
   - **Catch rate** = catchable human-confirmed pairs the newer PR was flagged on.
   - **False-alarm rate** = look-alike pairs that were flagged.
   - **Comments per 1,000 PRs** = how much noise a maintainer would see.
   - **Unconfirmed flags** = flags with no label either way. These are either false alarms or duplicates nobody labelled.

**Catchable** means the original PR was still open when the duplicate was created, inside the fetched range. Most labelled duplicates aren't catchable: the original was already closed, or it was an issue, or it fell outside the window. When the author had already linked the two PRs, Dupe Radar stays quiet by design, so those pairs don't count either.

---

## Repos and windows

| Repo | Window (PR created) | Look-back | PRs replayed | PRs fetched | Human "duplicate" labels | Catchable |
|---|---|---|---|---|---|---|
| home-assistant/core | 2026-10-05 → 2026-12-03 | 30 days | 9,237 | 11,595 | 5 | 3 |
| Homebrew/homebrew-core | 2026-11-04 → 2026-12-03 | 7 days | 6,079 | 7,865 | 0¹ | 0 |
| pytorch/pytorch | 2026-10-05 → 2026-12-03 | 30 days | 6,021 | 9,063 | 17 | 5 |
| openclaw/openclaw | 2026-11-19 → 2026-11-25 | 14 days | 2,498 | 9,422 | 12 | 1 |
| rust-lang/rust | 2026-10-05 → 2026-12-03 | 30 days | 2,350 | 3,534 | 2 | 0 |
| kubernetes/kubernetes | 2026-09-05 → 2026-12-03 | 60 days | 2,240 | 3,464 | 10 | 2 |
| walidboulanouar/freefall | 2026-12-15 → 2026-12-17 | 1 day | 1,351 | 1,697 | 4 | 2 |
| **Total** | | | **29,776** | **46,640** | **50** | **13** |

¹ Homebrew's "duplicate of" mentions were BrewTestBot's PR template text, so none counted.

---

## Pooled results: every setup

All 7 repos, 29,776 PRs, 13 catchable pairs and 7,902 look-alike pairs. Sorted by catch rate, then false alarms.

| Setup | Threshold | Caught | Catch rate | False alarms | Comments / 1,000 PRs |
|---|---|---|---|---|---|
| Rules + pplx-decider (free) | 0.75 | 13 / 13 | 100.0% | 0.3% (23) | 21.7 |
| **Rules + pplx-decider (free)** | **0.80** | **12 / 13** | **92.3%** | **0.3% (22)** | **20.2** |
| Rules + liquid/d1.3 | 0.75 | 12 / 13 | 92.3% | 0.4% (29) | 21.4 |
| Rules + pplx-decider (free) | 0.85 | 11 / 13 | 84.6% | 0.3% (21) | 18.4 |
| Rules only | 0.80 | 11 / 13 | 84.6% | 5.3% (422) | 48.6 |
| Rules only | 0.75 | 11 / 13 | 84.6% | 8.0% (630) | 67.5 |
| Rules + liquid/d1.3 | 0.80 | 10 / 13 | 76.9% | 0.3% (25) | 19.2 |
| Rules + typesafe/jev-1.16 | 0.75 | 10 / 13 | 76.9% | 0.3% (24) | 19.5 |
| Rules + typesafe/jev-1.16 | 0.85 | 9 / 13 | 69.2% | 0.3% (20) | 17.5 |
| Rules + liquid/d1.3 | 0.85 | 9 / 13 | 69.2% | 0.3% (24) | 16.3 |
| Rules + typesafe/jev-1.16 | 0.80 | 9 / 13 | 69.2% | 0.3% (24) | 18.5 |
| Rules only | 0.85 | 9 / 13 | 69.2% | 3.0% (240) | 32.4 |

---

## Threshold sweep and the chosen defaults

With a model, a lower threshold catches more duplicates for almost no extra noise. With rules alone, a lower threshold mostly adds noise.

| Threshold | Rules only: caught · false alarms · comments | Rules + pplx-decider: caught · false alarms · comments |
|---|---|---|
| 0.85 | 9/13 · 3.0% · 32.4 | 11/13 · 0.3% · 18.4 |
| 0.80 | 11/13 · 5.3% · 48.6 | **12/13 · 0.3% · 20.2** |
| 0.75 | 11/13 · 8.0% · 67.5 | 13/13 · 0.3% · 21.7 |

```mermaid
xychart-beta
    title "Comments per 1,000 PRs by threshold (line 1: rules only, line 2: rules + pplx-decider)"
    x-axis ["0.85", "0.80", "0.75"]
    y-axis "Comments per 1,000 PRs" 0 --> 75
    line [32.4, 48.6, 67.5]
    line [18.4, 20.2, 21.7]
```

**Defaults chosen**
- **0.85 with rules only.** Going lower adds 2 catches but nearly doubles the comments and false alarms.
- **0.80 with a model.** This setting misses 1 duplicate. 0.75 caught all 13, but fitting a default to 13 pairs risks overfitting, so we kept a margin.

---

## Per-repo results

Rules only at 0.85 → rules + pplx-decider (free) at 0.80.

| Repo | Caught | False alarms on look-alikes | Comments / 1,000 PRs |
|---|---|---|---|
| kubernetes/kubernetes | 1/2 → **2/2** | 28.4% (134/472) → **3.2% (15/472)** | 80.4 → **41.1** |
| pytorch/pytorch | 3/5 → **4/5** | 69.2% (9/13) → **0% (0/13)** | 65.6 → **47.7** |
| home-assistant/core | 2/3 → **3/3** | 1.4% (91/6,713) → **0.1% (4/6,713)** | 18.6 → **7.7** |
| openclaw/openclaw | 1/1 → 1/1 | 1.7% (3/173) → **0.6% (1/173)** | 21.6 → 23.6 |
| rust-lang/rust | no catchable pairs | 0.8% (2/245) → 0.8% (2/245) | 45.5 → **5.5** |
| Homebrew/homebrew-core | no catchable pairs | 0.3% (1/286) → **0% (0/286)** | 1.5 → **1.3** |
| walidboulanouar/freefall² | 2/2 → 2/2 | no look-alikes yet | 35.5 → 52.6 |

² A repo 3 days old, flooded with agent-written PRs and with few labels yet. A hand check of the model's extra flags found that most were genuine reworded duplicates.

```mermaid
xychart-beta
    title "Comments per 1,000 PRs per repo (bar: rules only 0.85, line: rules + pplx-decider 0.80)"
    x-axis ["kubernetes", "pytorch", "home-assistant", "openclaw", "rust", "Homebrew", "freefall"]
    y-axis "Comments per 1,000 PRs" 0 --> 85
    bar [80.4, 65.6, 18.6, 21.6, 45.5, 1.5, 35.5]
    line [41.1, 47.7, 7.7, 23.6, 5.5, 1.3, 52.6]
```

<details>
<summary>Full per-repo table: every setup and threshold (84 runs)</summary>

| Repo | Setup | Threshold | Caught | False alarms | Comments / 1,000 PRs | Unconfirmed flags |
|---|---|---|---|---|---|---|
| Homebrew/homebrew-core | rules only | 0.85 | – | 0.3% (1/286) | 1.5 | 10 |
| Homebrew/homebrew-core | rules only | 0.80 | – | 4.2% (12/286) | 7.7 | 48 |
| Homebrew/homebrew-core | rules only | 0.75 | – | 5.2% (15/286) | 10.5 | 67 |
| Homebrew/homebrew-core | pplx-decider | 0.85 | – | 0.0% (0/286) | 1.3 | 9 |
| Homebrew/homebrew-core | pplx-decider | 0.80 | – | 0.0% (0/286) | 1.3 | 9 |
| Homebrew/homebrew-core | pplx-decider | 0.75 | – | 0.0% (0/286) | 1.5 | 10 |
| Homebrew/homebrew-core | liquid/d1.3 | 0.85 | – | 0.0% (0/286) | 1.3 | 9 |
| Homebrew/homebrew-core | liquid/d1.3 | 0.80 | – | 0.0% (0/286) | 1.5 | 10 |
| Homebrew/homebrew-core | liquid/d1.3 | 0.75 | – | 0.0% (0/286) | 2.0 | 13 |
| Homebrew/homebrew-core | jev-1.16 | 0.85 | – | 0.0% (0/286) | 1.3 | 8 |
| Homebrew/homebrew-core | jev-1.16 | 0.80 | – | 0.0% (0/286) | 1.3 | 8 |
| Homebrew/homebrew-core | jev-1.16 | 0.75 | – | 0.0% (0/286) | 1.3 | 8 |
| home-assistant/core | rules only | 0.85 | 2/3 | 1.4% (91/6713) | 18.6 | 214 |
| home-assistant/core | rules only | 0.80 | 3/3 | 3.6% (244/6713) | 34.9 | 430 |
| home-assistant/core | rules only | 0.75 | 3/3 | 6.2% (415/6713) | 54.1 | 678 |
| home-assistant/core | pplx-decider | 0.85 | 3/3 | 0.0% (3/6713) | 6.6 | 58 |
| home-assistant/core | pplx-decider | 0.80 | 3/3 | 0.1% (4/6713) | 7.7 | 69 |
| home-assistant/core | pplx-decider | 0.75 | 3/3 | 0.1% (4/6713) | 8.2 | 74 |
| home-assistant/core | liquid/d1.3 | 0.85 | 2/3 | 0.0% (3/6713) | 6.0 | 53 |
| home-assistant/core | liquid/d1.3 | 0.80 | 3/3 | 0.1% (4/6713) | 6.8 | 61 |
| home-assistant/core | liquid/d1.3 | 0.75 | 3/3 | 0.1% (4/6713) | 7.3 | 68 |
| home-assistant/core | jev-1.16 | 0.85 | 2/3 | 0.0% (2/6713) | 6.0 | 53 |
| home-assistant/core | jev-1.16 | 0.80 | 2/3 | 0.0% (3/6713) | 6.4 | 58 |
| home-assistant/core | jev-1.16 | 0.75 | 2/3 | 0.0% (3/6713) | 6.6 | 60 |
| kubernetes/kubernetes | rules only | 0.85 | 1/2 | 28.4% (134/472) | 80.4 | 250 |
| kubernetes/kubernetes | rules only | 0.80 | 1/2 | 29.7% (140/472) | 103.6 | 321 |
| kubernetes/kubernetes | rules only | 0.75 | 1/2 | 31.4% (148/472) | 124.6 | 382 |
| kubernetes/kubernetes | pplx-decider | 0.85 | 2/2 | 3.2% (15/472) | 39.3 | 104 |
| kubernetes/kubernetes | pplx-decider | 0.80 | 2/2 | 3.2% (15/472) | 41.1 | 110 |
| kubernetes/kubernetes | pplx-decider | 0.75 | 2/2 | 3.4% (16/472) | 44.6 | 119 |
| kubernetes/kubernetes | liquid/d1.3 | 0.85 | 2/2 | 4.0% (19/472) | 34.8 | 94 |
| kubernetes/kubernetes | liquid/d1.3 | 0.80 | 2/2 | 4.0% (19/472) | 40.2 | 108 |
| kubernetes/kubernetes | liquid/d1.3 | 0.75 | 2/2 | 4.7% (22/472) | 45.1 | 121 |
| kubernetes/kubernetes | jev-1.16 | 0.85 | 2/2 | 3.6% (17/472) | 37.5 | 101 |
| kubernetes/kubernetes | jev-1.16 | 0.80 | 2/2 | 3.8% (18/472) | 39.3 | 105 |
| kubernetes/kubernetes | jev-1.16 | 0.75 | 2/2 | 3.8% (18/472) | 40.6 | 109 |
| openclaw/openclaw | rules only | 0.85 | 1/1 | 1.7% (3/173) | 21.6 | 59 |
| openclaw/openclaw | rules only | 0.80 | 1/1 | 4.6% (8/173) | 26.4 | 76 |
| openclaw/openclaw | rules only | 0.75 | 1/1 | 8.7% (15/173) | 33.6 | 98 |
| openclaw/openclaw | pplx-decider | 0.85 | 1/1 | 0.6% (1/173) | 21.6 | 57 |
| openclaw/openclaw | pplx-decider | 0.80 | 1/1 | 0.6% (1/173) | 23.6 | 62 |
| openclaw/openclaw | pplx-decider | 0.75 | 1/1 | 0.6% (1/173) | 24.4 | 64 |
| openclaw/openclaw | liquid/d1.3 | 0.85 | 1/1 | 0.6% (1/173) | 20.8 | 55 |
| openclaw/openclaw | liquid/d1.3 | 0.80 | 1/1 | 0.6% (1/173) | 23.2 | 61 |
| openclaw/openclaw | liquid/d1.3 | 0.75 | 1/1 | 0.6% (1/173) | 24.8 | 66 |
| openclaw/openclaw | jev-1.16 | 0.85 | 1/1 | 0.6% (1/173) | 20.0 | 53 |
| openclaw/openclaw | jev-1.16 | 0.80 | 1/1 | 0.6% (1/173) | 21.6 | 57 |
| openclaw/openclaw | jev-1.16 | 0.75 | 1/1 | 0.6% (1/173) | 23.6 | 62 |
| pytorch/pytorch | rules only | 0.85 | 3/5 | 69.2% (9/13) | 65.6 | 521 |
| pytorch/pytorch | rules only | 0.80 | 4/5 | 76.9% (10/13) | 97.3 | 813 |
| pytorch/pytorch | rules only | 0.75 | 4/5 | 76.9% (10/13) | 135.2 | 1197 |
| pytorch/pytorch | pplx-decider | 0.85 | 3/5 | 0.0% (0/13) | 43.2 | 300 |
| pytorch/pytorch | pplx-decider | 0.80 | 4/5 | 0.0% (0/13) | 47.7 | 334 |
| pytorch/pytorch | pplx-decider | 0.75 | 5/5 | 0.0% (0/13) | 50.8 | 356 |
| pytorch/pytorch | liquid/d1.3 | 0.85 | 2/5 | 0.0% (0/13) | 37.2 | 258 |
| pytorch/pytorch | liquid/d1.3 | 0.80 | 2/5 | 0.0% (0/13) | 45.0 | 309 |
| pytorch/pytorch | liquid/d1.3 | 0.75 | 4/5 | 0.0% (0/13) | 49.8 | 343 |
| pytorch/pytorch | jev-1.16 | 0.85 | 2/5 | 0.0% (0/13) | 41.4 | 284 |
| pytorch/pytorch | jev-1.16 | 0.80 | 2/5 | 0.0% (0/13) | 43.8 | 305 |
| pytorch/pytorch | jev-1.16 | 0.75 | 3/5 | 0.0% (0/13) | 46.8 | 328 |
| rust-lang/rust | rules only | 0.85 | – | 0.8% (2/245) | 45.5 | 117 |
| rust-lang/rust | rules only | 0.80 | – | 3.3% (8/245) | 51.1 | 133 |
| rust-lang/rust | rules only | 0.75 | – | 11.0% (27/245) | 70.6 | 183 |
| rust-lang/rust | pplx-decider | 0.85 | – | 0.8% (2/245) | 4.3 | 10 |
| rust-lang/rust | pplx-decider | 0.80 | – | 0.8% (2/245) | 5.5 | 13 |
| rust-lang/rust | pplx-decider | 0.75 | – | 0.8% (2/245) | 7.2 | 17 |
| rust-lang/rust | liquid/d1.3 | 0.85 | – | 0.4% (1/245) | 2.6 | 6 |
| rust-lang/rust | liquid/d1.3 | 0.80 | – | 0.4% (1/245) | 3.8 | 9 |
| rust-lang/rust | liquid/d1.3 | 0.75 | – | 0.8% (2/245) | 6.0 | 14 |
| rust-lang/rust | jev-1.16 | 0.85 | – | 0.0% (0/245) | 3.4 | 8 |
| rust-lang/rust | jev-1.16 | 0.80 | – | 0.8% (2/245) | 4.3 | 10 |
| rust-lang/rust | jev-1.16 | 0.75 | – | 0.8% (2/245) | 4.7 | 11 |
| walidboulanouar/freefall | rules only | 0.85 | 2/2 | – | 35.5 | 53 |
| walidboulanouar/freefall | rules only | 0.80 | 2/2 | – | 55.5 | 93 |
| walidboulanouar/freefall | rules only | 0.75 | 2/2 | – | 77.0 | 129 |
| walidboulanouar/freefall | pplx-decider | 0.85 | 2/2 | – | 48.9 | 69 |
| walidboulanouar/freefall | pplx-decider | 0.80 | 2/2 | – | 52.6 | 74 |
| walidboulanouar/freefall | pplx-decider | 0.75 | 2/2 | – | 57.7 | 82 |
| walidboulanouar/freefall | liquid/d1.3 | 0.85 | 2/2 | – | 45.9 | 63 |
| walidboulanouar/freefall | liquid/d1.3 | 0.80 | 2/2 | – | 53.3 | 73 |
| walidboulanouar/freefall | liquid/d1.3 | 0.75 | 2/2 | – | 60.0 | 82 |
| walidboulanouar/freefall | jev-1.16 | 0.85 | 2/2 | – | 48.9 | 67 |
| walidboulanouar/freefall | jev-1.16 | 0.80 | 2/2 | – | 49.6 | 68 |
| walidboulanouar/freefall | jev-1.16 | 0.75 | 2/2 | – | 51.1 | 70 |

"–" means the repo had no catchable pairs or no look-alikes in its window.
</details>

---

## Issues

**Issues are harder. With the free model and the default settings, Dupe Radar caught 19 of 42 human-confirmed issue duplicates (45%), with false alarms on 0.1% of look-alike issues, across 6,997 issues from 6 repos.** It is precise: when it comments, it is almost always right. But it misses about half of issue duplicates, so treat it as a helpful hint, not full coverage.

| Setup (threshold, issue shortlist) | Duplicates caught | False alarms on look-alikes | Comments per 1,000 issues |
|---|---|---|---|
| Rules only (0.85) | 9 / 42 (21.4%) | 8.4% (164 / 1,951) | 48.0 |
| Rules only (0.80) | 11 / 42 (26.2%) | 20.5% (400 / 1,951) | 67.7 |
| Rules + pplx-decider (0.80, shortlist 0.45) | 6 / 42 (14.3%) | 0.1% (1 / 1,951) | 22.0 |
| Rules + pplx-decider (0.80, shortlist 0.30) | 12 / 42 (28.6%) | 0.0% (1 / 2,081) | 27.7 |
| Rules + pplx-decider (0.80, shortlist 0.20) | 15 / 42 (35.7%) | 0.1% (2 / 2,183) | 31.7 |
| **Rules + pplx-decider (issue threshold 0.60, shortlist 0.20)** | **19 / 42 (45.2%)** | **0.1% (3 / 2,183)** | **43.2** |

The action now ships with these defaults: with a model, issue pairs are shortlisted from a rules score of 0.20 (`issue-shortlist-threshold`) and acted on from a confidence of 0.60 (`issue-threshold`, see [Issue threshold tuning](#compared-with-other-approaches)). PRs stay at 0.45 and 0.80.

**How issues differ from PRs**

- **The answer key** is maintainers' "duplicate of #N" comments, the issue author closing their own issue as a duplicate, and GitHub's own "Mark as duplicate" events. Bots never count.
- **Look-alikes** are shortlisted pairs where each issue was closed as completed by a **different** merged PR. One PR fixing both suggests they were the same problem, so those pairs are left out.
- Duplicate PRs share hard signals: the same linked issue and the same changed files. Issues share only their wording, and duplicate reports are often worded very differently. Examples: "Can't update Core" vs "2026.11.3 fails to start and rolls back", or "fp16 GEMM ~5x slower than fp32 on GTX 16-series" vs "fp16 matmul on GTX 1660 Ti is ~9x slower".

**Per repo** (rules only at 0.85 → rules + pplx-decider at 0.80, shortlist 0.20)

| Repo | Issues replayed | Caught | False alarms on look-alikes | Comments / 1,000 issues |
|---|---|---|---|---|
| home-assistant/core | 2,649 | 0/12 → **4/12** | 8.8% → **0.1%** | 64.2 → **52.9** |
| pytorch/pytorch³ | 1,862 | 9/23 → 8/23 | no look-alikes | 64.4 → **15.6** |
| openclaw/openclaw | 946 | 0/2 → **2/2** | 0% → 0% | 32.8 → 34.9 |
| rust-lang/rust | 828 | 0/4 → **1/4** | 0% → 0% | 10.9 → 13.3 |
| kubernetes/kubernetes | 499 | 0/1 → 0/1 | 20% → **0%** | 12.0 → **10.0** |
| walidboulanouar/freefall | 213 | no catchable pairs | no look-alikes | 0.0 → 18.8 |

³ Eight of pytorch's 23 catchable pairs come from one umbrella issue: issues about single `torch.special` polynomial functions were closed as duplicates of an issue covering all of them. The model calls these pairs "overlaps", which is defensible, and Dupe Radar only acts on "duplicate". Rules alone catch several of them, which is why the model does slightly worse on pytorch.

**Where the misses come from**
- **Never shortlisted.** Most of the remaining misses share almost no words, so they score under 0.20 and the model never sees them. Matching by meaning (embeddings) would be the next step.
- **"Overlaps" verdicts.** A few pairs the model saw got "overlaps" at 92–96% where maintainers said duplicate.

---

## Compared with other approaches

**At the same noise level, Dupe Radar catches 4–6× more duplicate PRs than the methods other tools use, and on issues it raises a small fraction of their false alarms.**

Installable duplicate detectors are built on one of two methods: **embeddings**, which compare the meaning of titles and descriptions above a similarity threshold (the AI duplicate-detector actions, vector-database bots, and broadly GitHub's own similar-issue suggestions), or **fuzzy title matching** (simple bots). None of them publishes accuracy numbers. So we ran both methods on exactly the same replay, answer key and look-alike pairs as above. Embeddings came from `openai/text-embedding-3-small` (title plus the first 2,000 characters of the description, at a cost of $0.32). Each method lists up to 3 matches above its threshold.

**Pull requests** (29,776 PRs, 13 catchable duplicates, 7,902 look-alike pairs)

| Method | Caught | False alarms on look-alikes | Comments per 1,000 PRs |
|---|---|---|---|
| **Dupe Radar** (rules + free decision model) | **12 / 13** | **0.3%** | **20.2** |
| Embeddings, threshold 0.95 (same noise as Dupe Radar) | 2 / 13 | 4.9% | 17.8 |
| Embeddings, threshold 0.85 (a common default) | 8 / 13 | 26.6% | 100.1 |
| Embeddings, threshold 0.70 (as many catches as Dupe Radar) | 12 / 13 | 47.4% | 475.3 |
| Fuzzy title match, threshold 0.95 | 3 / 13 | 4.0% | 15.4 |
| Fuzzy title match, threshold 0.70 | 6 / 13 | 33.1% | 140.0 |

To catch as many duplicate PRs as Dupe Radar, embeddings must comment on almost half of all PRs (475 per 1,000), and about half of their flags on look-alikes are wrong. Embeddings can't see that two PRs close the same issue or change the same files, which is what gives duplicate PRs away.

**Issues** (6,997 issues, 42 catchable duplicates, 2,183 look-alike pairs)

| Method | Caught | False alarms on look-alikes | Comments per 1,000 issues |
|---|---|---|---|
| **Dupe Radar** (rules + free decision model, defaults) | **19 / 42** | **0.1%** | **43.2** |
| Embeddings, threshold 0.95 | 8 / 42 | 1.9% | 45.3 |
| Embeddings, threshold 0.80 (a few fewer catches than Dupe Radar) | 17 / 42 | 18.5% | 161.1 |
| Embeddings, threshold 0.70 | 31 / 42 | 22.5% | 445.3 |
| Fuzzy title match, threshold 0.95 | 6 / 42 | 0.1% | 32.0 |
| Fuzzy title match, threshold 0.80 | 9 / 42 | 10.9% | 88.0 |

On issues, embeddings can find more duplicates, but only by flooding the tracker. At threshold 0.70 they catch 31 of 42 while commenting on 45% of all new issues, with 22% false alarms on look-alikes. Near Dupe Radar's catch level, they make about 4× more comments and about 100× more false alarms on look-alikes (18.5% against 0.14%).

**Caveats**
- The look-alike pairs come from Dupe Radar's own rules shortlist, so they are the pairs that look most alike *to Dupe Radar*. "Comments per 1,000" doesn't depend on that choice, and it tells the same story.
- This tests each method, not each product. A tool that adds its own extra checks could do better than its bare method. None of the tools publishes results to compare.
- Embeddings catch reworded issue duplicates that Dupe Radar's rules never shortlist.

**Hybrid test: embeddings to shortlist, the decision model to decide.** For each issue we added up to 5 of the open issues nearest in meaning to the rules' shortlist, and let the free decision model judge every pair (at the earlier 0.80 issue threshold; at 0.60 the hybrid catches 21 of 42 against 19):

| Issue shortlist | Caught | False alarms on look-alikes | Comments / 1,000 issues | Model calls / issue |
|---|---|---|---|---|
| Rules only | 15 / 42 (35.7%) | 0.1% | 31.7 | 2.3 |
| Rules + embeddings ≥ 0.80 | 17 / 42 (40.5%) | 0.1% | 33.3 | 2.4 |

The gain is real but small, and the noise stays as low. Most remaining misses are now pairs the model did judge: 13 got "overlaps" (8 of them the pytorch umbrella issue), and 5 got "duplicate" below the 0.80 threshold. Only about 6 were never shortlisted. The shortlist is no longer the main limit; the model's verdict is. Embeddings would also add a second key and roughly 1¢ per run to embed the open issues, so they are not in v1. Reproduce with `npx tsx scripts/hybrid.ts --grid` (results in [`backtest-results/ISSUE-TUNING.md`](../backtest-results/ISSUE-TUNING.md)).

**Issue threshold tuning.** Since the model's verdict is now the main limit, we also tried acting on more of its answers (rules shortlist, from cached verdicts):

| Issues: act when the model says | Caught | False alarms on look-alikes | Comments / 1,000 issues |
|---|---|---|---|
| "duplicate" ≥ 0.80 | 15 / 42 (35.7%) | 0.1% | 31.7 |
| "duplicate" ≥ 0.65 | 17 / 42 (40.5%) | 0.1% | 39.9 |
| **"duplicate" ≥ 0.60 (default)** | **19 / 42 (45.2%)** | **0.1%** | **43.2** |
| "duplicate" ≥ 0.50 | 21 / 42 (50.0%) | 0.1% | 47.2 |
| "duplicate" ≥ 0.80, or "overlaps" ≥ 0.95 | 16 / 42 | 1.5% | 42.7 |
| "duplicate" ≥ 0.80, or "overlaps" ≥ 0.85 | 22 / 42 | 9.0% | 145.3 |

- **Acting on "overlaps" brings the noise back**, even at 95% confidence, so Dupe Radar never does.
- **A lower "duplicate" bar** keeps false alarms on look-alikes at 0.1% but adds comments. In a hand check of 25 random extra flags (model said "duplicate" at 50–80%), about 10–12 looked like real duplicates, about 9 were ambiguous (mostly OpenClaw's templated "Update failure" reports from different platforms), and 3–4 were wrong. So roughly half of the extra comments are right.
- **0.60 is the default for issues with a model** (`issue-threshold`): 4 more duplicates caught, false alarms unchanged, about 11 more comments per 1,000 issues. Repos that want fewer issue comments can set `issue-threshold: '0.80'`. Rules-only setups keep the same bar as `threshold`.

All results in this report skip bot-authored items. A fix on 2026-12-20 made that work for logins GitHub reports without the `[bot]` suffix (such as `github-actions`); the numbers above include it.

Reproduce with `npx tsx scripts/baseline.ts` (add `--estimate` first to see the cost). Full table: [`backtest-results/BASELINES.md`](../backtest-results/BASELINES.md).

---

## Decision-model comparison

We tested only models from OpenRouter's **Decisions** category, which answer one typed choice question and return a probability for each option. All three ran at a threshold of 0.80, pooled.

| Model | Caught | False alarms | Comments / 1,000 PRs | Price | Benchmark spend |
|---|---|---|---|---|---|
| **perplexity/pplx-decider-v1.3:free** | **12 / 13** | **0.3% (22)** | 20.2 | **free** | $0 |
| liquid/d1.3 | 10 / 13 | 0.3% (25) | 19.2 | paid | ≈ $0.68 |
| typesafe/jev-1.16 | 9 / 13 | 0.3% (24) | 18.5 | paid | ≈ $0.71 |

All three cut false alarms by the same amount. The free pplx-decider is the only one that also catches more duplicates, because it scores reworded duplicates higher. `langchain/raven-1:free` was dropped because it rejects the structured state format.

An earlier spot check on 10 hand-labelled freefall pairs found that pplx-decider, liquid/d1.3, liquid/d1.3-ultra, jev-1.16, gemini-decision-2 and bison-1 all scored 10/10, taking about 0.2–0.4 s per pair.

---

## Misses explained

| Missed pair | Missed by | Why |
|---|---|---|
| [pytorch#201412](https://github.com/pytorch/pytorch/pull/201412) → [#201405](https://github.com/pytorch/pytorch/pull/201405) | pplx-decider at 0.80 and 0.85 | The model called it a duplicate at 79%, just under the threshold. It is caught at 0.75. |
| [pytorch#206704](https://github.com/pytorch/pytorch/pull/206704) → [#205407](https://github.com/pytorch/pytorch/pull/205407) | pplx-decider at 0.85 | Model confidence was 83%. It is caught at 0.80 and below. |
| [pytorch#205423](https://github.com/pytorch/pytorch/pull/205423) → [#204786](https://github.com/pytorch/pytorch/pull/204786) | Rules only at every threshold | Reworded, with weak overlap in title and files. The model catches it. |
| [pytorch#206588](https://github.com/pytorch/pytorch/pull/206588) → [#205446](https://github.com/pytorch/pytorch/pull/205446) | Rules only at 0.85 | Scored just under 0.85. Caught at 0.80. |
| [kubernetes#142078](https://github.com/kubernetes/kubernetes/pull/142078) → [#141877](https://github.com/kubernetes/kubernetes/pull/141877) | Rules only at every threshold | Same fix, different wording. Every model catches it. |
| [home-assistant#185875](https://github.com/home-assistant/core/pull/185875) → [#185616](https://github.com/home-assistant/core/pull/185616) | Rules only at 0.85; jev-1.16; liquid at 0.85 | A borderline score. pplx-decider catches it at every threshold. |

Two more human-labelled pairs (one in pytorch, one in openclaw) were left out of the score: their authors had already linked the two PRs, and Dupe Radar stays quiet on those by design.

---

## Cost and runtime

- **The free model:** $0 per run.
- **Paid decision models:** about $0.00002 per pair. A busy repo, with a few model calls per new PR, pays cents per month.
- **This benchmark:** about $1.50 of OpenRouter spend, all of it from the two paid models. It made about 13,000 model calls per model on pytorch alone.
- **Runtime:** fetching history from GitHub is the slow part and takes minutes per large repo because of search rate limits. It runs once; after that, rescoring from cache (`scripts/sweep.sh`) takes seconds and costs nothing.
- **In the action:** one run on a new PR makes a handful of GitHub API calls and at most `max-model-calls` (default 10) model calls, so it finishes in seconds.

---

## Caveats

- **The catch rate rests on just 13 catchable pairs.** Read 92% as "most of them", not as a precise figure. The false-alarm and noise numbers are much firmer: they rest on 7,902 look-alike pairs and 29,776 PRs.
- **Look-alikes are a proxy for non-duplicates.** Two merged PRs can still overlap, so the real false-alarm rate may be a little lower than measured.
- **Unconfirmed flags are unlabeled, not wrong.** Many repos never label duplicates. In freefall, a hand check found most of the extra flags were real duplicates.
- **Rust and Homebrew had no catchable pairs,** so they contribute noise numbers only.
- **The windows are short** (7 days for openclaw, 3 days for freefall).
- **Issue numbers rest on 42 catchable pairs**, and 8 of them are one pytorch umbrella issue.
- **Model outages are not part of the test.** None of the 171 runs had a failed model call. In production, a pair the model can't judge falls back to the rules at the rules-only bar (0.85), so during an outage Dupe Radar behaves like the "Rules only (0.85)" rows.
- **Not yet included:** a PRism baseline.

## Next steps

- Run longer windows on kubernetes and pytorch with the free model, at $0, to grow the catchable set well past 13.
- Add the PRism baseline.
- Hand-label a sample of unconfirmed flags to estimate precision directly.

---

## How to reproduce

```bash
# needs: gh auth, Node 24, OPENROUTER_API_KEY in .env (only for model runs)
scripts/run-all.sh        # fetch history + replay all 7 repos (cached under .cache/)
scripts/sweep.sh          # rescore every repo × model × threshold from cache, no model calls
scripts/run-issues.sh     # the issue benchmark (free model only)
npx tsx scripts/aggregate.ts   # rebuild backtest-results/SUMMARY.md
npx tsx scripts/explain-miss.ts pytorch/pytorch 201412 201405   # why one pair was missed
```

Single repo example:

```bash
npm run backtest -- --repo kubernetes/kubernetes --from 2026-09-05 --to 2026-12-03 --lookback 60 \
  --provider openrouter-decisions --model perplexity/pplx-decider-v1.3:free --threshold 0.80
```
