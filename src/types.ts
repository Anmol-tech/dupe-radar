/** A pull request or issue, reduced to the metadata Dupe Radar compares. Never contains code changes. */
export interface Item {
  kind: 'pr' | 'issue';
  number: number;
  title: string;
  body: string;
  author: string;
  createdAt: string; // ISO 8601
  closedAt?: string | null;
  /** Changed file paths (PRs only; empty for issues). */
  files: string[];
  /** Issues this item says it closes: `Fixes #12`, `Closes owner/repo#12`, closing URLs. */
  closingRefs: number[];
  /** Every `#N` (or same-repo URL) the item mentions, closing or not. */
  mentions: number[];
  labels: string[];
  /** Set for merged PRs (history replay uses it: two merged PRs are almost never duplicates). */
  mergedAt?: string | null;
  /** Last activity time (live runs only). */
  updatedAt?: string;
  /** Issues only, history replay: merged PRs that fixed it (two issues fixed by different PRs are not duplicates). */
  fixedBy?: number[];
  /** Issues only, history replay: a person used GitHub's "Mark as duplicate" pointing at this issue number. */
  markedDuplicateOf?: { original: number; by: string };
  /** PR opened from a fork (live runs only). Fork PRs get no write token on `pull_request`, so the sweep handles them. */
  fromFork?: boolean;
}

export interface RepoRef {
  owner: string;
  repo: string;
}

export type SignalName = 'linked-issue' | 'title' | 'files' | 'body';

export interface Signal {
  name: SignalName;
  /** 0..1 strength of this signal for the pair. */
  score: number;
  /** Short human explanation, safe to print (built from our own code, not from untrusted text). */
  detail: string;
}

/** A pair the rules think may be duplicates: `target` is the newer item, `other` the older one. */
export interface Candidate {
  target: Item;
  other: Item;
  signals: Signal[];
  /** Reasons the score was scaled down, e.g. "but they change no files in common". */
  penalties: string[];
  /** Combined rules score, 0..1. */
  score: number;
}

export type VerdictLabel = 'duplicate' | 'overlaps' | 'different';

export interface Verdict {
  verdict: VerdictLabel;
  confidence: number; // 0..1
  reason: string; // one sentence
  source: 'rules' | 'model';
}

export interface Match {
  candidate: Candidate;
  verdict: Verdict;
}
