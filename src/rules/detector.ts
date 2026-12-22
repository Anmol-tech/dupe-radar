import type { Config } from '../config.js';
import type { Candidate, Item, Match, Signal, SignalName, Verdict } from '../types.js';
import { Idf, type Vec, cleanBody, cosVec, pathFilter, tfidf, tokenize, weightedJaccard } from './text.js';

/**
 * How much each signal can contribute on its own (noisy-OR weights). Issues have no changed
 * files, so for them the description carries the weight that files carry for PRs.
 */
export const WEIGHTS: Record<Item['kind'], Record<SignalName, number>> = {
  pr: { 'linked-issue': 0.9, title: 0.75, files: 0.7, body: 0.5 },
  issue: { 'linked-issue': 0.9, title: 0.75, files: 0, body: 0.7 },
};

/** Below these, a signal is treated as noise and ignored. */
const FLOOR: Record<SignalName, number> = {
  'linked-issue': 0.01,
  title: 0.35,
  files: 0.2,
  body: 0.3,
};

const MIN_BODY_TOKENS = 5;
/** A description line found in at least this share of the pool (and in 3+ items) is template text. */
const TEMPLATE_LINE_SHARE = 0.05;
/**
 * PRs that both change files but share none of them are usually the same idea in different places
 * (e.g. the Linux and the Windows version of a fix): related, not duplicates. Their score is scaled
 * down so title and description alone cannot reach "duplicate". Pairs that close the same issue are
 * exempt: competing fixes for one issue are duplicates even when they touch different files.
 */
export const DISJOINT_FILES_FACTOR = 0.75;
/** How many shortlisted candidates per target are kept (and, later, may go to the model). */
const MAX_CANDIDATES = 10;

interface Prepared {
  item: Item;
  title: Vec;
  body: Vec;
  bodyTokens: number;
  files: string[];
  closing: Set<number>;
  mentions: Set<number>;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * Rules-only duplicate detector. Build it once over the pool of open items;
 * then ask it about any target (a new PR/issue, or each backlog item in turn).
 */
export class Detector {
  private readonly textIdf = new Idf();
  private readonly fileIdf = new Idf();
  private readonly prepared = new Map<string, Prepared>();
  private readonly keepPath: (p: string) => boolean;
  private readonly enabled: Set<SignalName>;
  private readonly skipAuthors: Set<string>;
  private readonly templateLines = new Set<string>();

  constructor(
    private readonly pool: Item[],
    private readonly config: Config,
  ) {
    this.keepPath = pathFilter(config.ignorePaths);
    this.enabled = new Set(config.signals);
    this.skipAuthors = new Set(config.skipAuthors.map(botless));
    this.learnTemplate();
    // IDF is computed over the whole pool first, then vectors are built against it.
    for (const it of pool) this.index(it);
  }

  private key(it: Item): string {
    return `${it.kind}#${it.number}`;
  }

  /** Lines that recur across many descriptions (issue forms, PR templates, bot reports). */
  private learnTemplate(): void {
    const df = new Map<string, number>();
    for (const it of this.pool) {
      for (const l of new Set(bodyLines(it.body))) df.set(l, (df.get(l) ?? 0) + 1);
    }
    const min = Math.max(3, Math.ceil(this.pool.length * TEMPLATE_LINE_SHARE));
    for (const [l, n] of df) if (n >= min) this.templateLines.add(l);
  }

  /** Description with PR-template noise and pool-wide template lines removed. */
  private body(it: Item): string {
    if (!this.templateLines.size) return cleanBody(it.body);
    return cleanBody(it.body)
      .split('\n')
      .filter((l) => !this.templateLines.has(lineKey(l)))
      .join('\n');
  }

  private index(it: Item): void {
    this.textIdf.add(tokenize(`${it.title}\n${this.body(it)}`));
    if (it.kind === 'pr') this.fileIdf.add(it.files.filter(this.keepPath));
  }

  private prep(it: Item): Prepared {
    const k = this.key(it);
    let p = this.prepared.get(k);
    if (!p) {
      const bodyTokens = tokenize(this.body(it));
      p = {
        item: it,
        title: tfidf(tokenize(it.title), this.textIdf),
        body: tfidf(bodyTokens, this.textIdf),
        bodyTokens: bodyTokens.length,
        files: it.files.filter(this.keepPath),
        closing: new Set(it.closingRefs),
        mentions: new Set(it.mentions),
      };
      this.prepared.set(k, p);
    }
    return p;
  }

  private ignored(it: Item): boolean {
    return this.skipAuthors.has(botless(it.author)) || it.labels.includes(this.config.ignoreLabel);
  }

  /** Why a pair is not even considered, or null if it is eligible. */
  eligibility(target: Item, other: Item): string | null {
    if (other.kind !== target.kind) return 'different kinds';
    if (other.number === target.number) return 'same item';
    if (Date.parse(other.createdAt) >= Date.parse(target.createdAt)) return 'other is newer';
    if (this.ignored(other)) return 'other is ignored';
    if (target.mentions.includes(other.number) || other.mentions.includes(target.number)) return 'already linked';
    return null;
  }

  /** Score one eligible pair. Returns all signals that cleared their noise floor. */
  score(target: Item, other: Item): Candidate {
    const a = this.prep(target);
    const b = this.prep(other);
    const signals: Signal[] = [];

    if (this.enabled.has('linked-issue')) {
      const sharedClosing = [...a.closing].filter((n) => b.closing.has(n));
      const sharedRefs = [...a.mentions].filter((n) => b.mentions.has(n));
      if (sharedClosing.length) {
        signals.push({ name: 'linked-issue', score: 1, detail: `both close ${refs(sharedClosing)}` });
      } else if (sharedRefs.some((n) => a.closing.has(n) || b.closing.has(n))) {
        signals.push({ name: 'linked-issue', score: 0.6, detail: `both reference ${refs(sharedRefs)}, which one of them closes` });
      } else if (sharedRefs.length) {
        signals.push({ name: 'linked-issue', score: 0.4, detail: `both reference ${refs(sharedRefs)}` });
      }
    }

    if (this.enabled.has('title')) {
      const s = cosVec(a.title, b.title);
      if (s >= FLOOR.title) signals.push({ name: 'title', score: s, detail: `titles are ${pct(s)} similar` });
    }

    let disjointFiles = false;
    if (this.enabled.has('files') && target.kind === 'pr' && a.files.length && b.files.length) {
      const j = weightedJaccard(a.files, b.files, this.fileIdf);
      disjointFiles = j.shared.length === 0;
      const s = (j.score + j.containment) / 2;
      if (s >= FLOOR.files) {
        signals.push({
          name: 'files',
          score: s,
          detail: `${j.shared.length} of ${j.union} changed files are shared (${pct(s)} after down-weighting commonly touched files)`,
        });
      }
    }

    if (this.enabled.has('body') && a.bodyTokens >= MIN_BODY_TOKENS && b.bodyTokens >= MIN_BODY_TOKENS) {
      const s = cosVec(a.body, b.body);
      if (s >= FLOOR.body) signals.push({ name: 'body', score: s, detail: `descriptions are ${pct(s)} similar` });
    }

    const w = WEIGHTS[target.kind];
    const miss = signals.reduce((m, s) => m * (1 - w[s.name] * s.score), 1);
    signals.sort((x, y) => w[y.name] * y.score - w[x.name] * x.score);
    let score = 1 - miss;
    const penalties: string[] = [];
    const closeSameIssue = signals.some((s) => s.name === 'linked-issue' && s.score === 1);
    if (disjointFiles && !closeSameIssue) {
      score *= DISJOINT_FILES_FACTOR;
      penalties.push('but they change no files in common');
    }
    return { target, other, signals, penalties, score };
  }

  /**
   * Shortlist: older eligible items whose rules score clears the shortlist threshold, best first.
   * `among` restricts the comparison set (the backtest passes "PRs open at the time").
   */
  candidates(target: Item, among: Item[] = this.pool): Candidate[] {
    if (this.ignored(target)) return [];
    const out: Candidate[] = [];
    for (const other of among) {
      if (this.eligibility(target, other)) continue;
      const c = this.score(target, other);
      if (c.score >= this.shortlistFor(target)) out.push(c);
    }
    return out.sort((x, y) => y.score - x.score).slice(0, MAX_CANDIDATES);
  }

  private shortlistFor(it: Item): number {
    return it.kind === 'issue' ? (this.config.issueShortlistThreshold ?? this.config.shortlistThreshold) : this.config.shortlistThreshold;
  }

  /** Rules-only verdict: the combined score is the confidence. */
  rulesVerdict(c: Candidate): Verdict {
    const verdict = c.score >= this.config.threshold ? 'duplicate' : c.score >= this.shortlistFor(c.target) ? 'overlaps' : 'different';
    return { verdict, confidence: round(c.score), reason: explainSignals(c), source: 'rules' };
  }

  /** Confident matches for one target, best first, at most `maxMatches`. */
  detect(target: Item): Match[] {
    return this.candidates(target)
      .map((candidate) => ({ candidate, verdict: this.rulesVerdict(candidate) }))
      .filter((m) => m.verdict.verdict === 'duplicate' && m.verdict.confidence >= this.config.threshold)
      .slice(0, this.config.maxMatches);
  }

  /** Every confident match in the pool, each item compared only with items older than it. */
  scanAll(): Match[] {
    return this.pool.flatMap((t) => this.detect(t));
  }
}

/** Normalised description lines, for spotting template text: lowercase, digits and spacing collapsed. */
function bodyLines(body: string): string[] {
  return cleanBody(body).split('\n').map(lineKey).filter((l) => l.length >= 12);
}

function lineKey(line: string): string {
  return line.toLowerCase().replace(/\d+/g, '0').replace(/\s+/g, ' ').trim();
}

function refs(ns: number[]): string {
  return ns.slice(0, 3).map((n) => `#${n}`).join(', ');
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}

/** Plain-language reasons from the rules' own signals (built by our code, never from untrusted text). */
export function explainSignals(c: Candidate): string {
  if (!c.signals.length) return 'No shared signals.';
  const parts = c.signals.map((s) => s.detail).join('; ');
  return `${capitalize(parts)}${c.penalties.length ? `, ${c.penalties.join(', ')}` : ''}.`;
}

/** Whether `login` is in the skip list (compared case-insensitively and with or without "[bot]"). */
export function isSkippedAuthor(skipAuthors: string[], login: string): boolean {
  const b = botless(login);
  return skipAuthors.some((s) => botless(s) === b);
}

/** GitHub's GraphQL API drops the "[bot]" suffix (github-actions[bot] -> github-actions), REST keeps it: compare without it. */
function botless(login: string): string {
  return login.toLowerCase().replace(/\[bot\]$/, '');
}
