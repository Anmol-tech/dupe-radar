import type { Config } from '../config.js';
import { Budget, decide } from '../decide.js';
import type { Judge } from '../providers/types.js';
import { Detector } from '../rules/detector.js';
import type { Item, Match } from '../types.js';
import type { KeyPair } from './answerKey.js';

export interface ReplayOptions {
  /** Only PRs created in [from, to) are replayed as targets; older ones only serve as the pool. */
  from: Date;
  to: Date;
  /** Called for progress, e.g. every 100 targets. */
  onProgress?: (done: number, total: number) => void;
}

export interface Flag {
  target: number;
  other: number;
  confidence: number;
  source: 'rules' | 'model';
  reason: string;
}

export interface ReplayResult {
  targets: number;
  flags: Flag[];
  /** Every shortlisted pair (newer, older, rules score), for look-alike and cost statistics. */
  shortlisted: { target: number; other: number; score: number }[];
  modelCalls: number;
  modelFallbacks: number;
}

const t = (s: string | null | undefined) => (s ? Date.parse(s) : Number.POSITIVE_INFINITY);

/** Was `other` open at the moment `target` was created? */
export function openAt(other: Item, target: Item): boolean {
  return t(other.createdAt) < t(target.createdAt) && t(other.closedAt) > t(target.createdAt);
}

/**
 * Replay history: for each PR created in the window, in creation order, compare it only with PRs that
 * were open at that moment, exactly as the action would have seen them. IDF and template statistics
 * use the whole dataset (a small, documented approximation that keeps the replay fast).
 */
export async function replay(items: Item[], config: Config, judge: Judge | null, opts: ReplayOptions): Promise<ReplayResult> {
  const detector = new Detector(items, config);
  const sorted = [...items].sort((a, b) => t(a.createdAt) - t(b.createdAt));
  const targets = sorted.filter((it) => t(it.createdAt) >= opts.from.getTime() && t(it.createdAt) < opts.to.getTime());
  const budget = new Budget(judge ? Number.MAX_SAFE_INTEGER : 0, Number.POSITIVE_INFINITY);
  const quiet = { info: () => {}, warning: () => {} };
  const flags: Flag[] = [];
  const shortlisted: ReplayResult['shortlisted'] = [];

  for (const [i, target] of targets.entries()) {
    const pool = sorted.filter((o) => openAt(o, target));
    const shortlist = detector.candidates(target, pool);
    for (const c of shortlist) shortlisted.push({ target: target.number, other: c.other.number, score: c.score });
    const matches: Match[] = shortlist.length ? await decide(detector, shortlist, config, judge, budget, quiet) : [];
    for (const m of matches) {
      flags.push({
        target: target.number,
        other: m.candidate.other.number,
        confidence: m.verdict.confidence,
        source: m.verdict.source,
        reason: m.verdict.reason,
      });
    }
    if ((i + 1) % 100 === 0 || i + 1 === targets.length) opts.onProgress?.(i + 1, targets.length);
  }
  return { targets: targets.length, flags, shortlisted, modelCalls: budget.used, modelFallbacks: budget.fallbacks };
}

/** Union-find over key pairs: A dup of B and C dup of B puts A, B, C in one duplicate cluster. */
export function clusters(key: KeyPair[]): (n: number) => number {
  const parent = new Map<number, number>();
  const find = (n: number): number => {
    let p = parent.get(n) ?? n;
    if (p !== n) {
      p = find(p);
      parent.set(n, p);
    }
    return p;
  };
  for (const { dup, original } of key) {
    const a = find(dup);
    const b = find(original);
    if (a !== b) parent.set(a, b);
  }
  return find;
}

export interface Metrics {
  replayedPrs: number;
  /** Key pairs the action could have caught: both PRs known, newer one replayed, older one open at the time. */
  catchable: number;
  /** Key pairs that couldn't be caught, by reason. */
  notCatchable: Record<string, number>;
  /** Catchable pairs where the newer PR was flagged against a PR in the same duplicate cluster. */
  caught: number;
  catchRate: number;
  flags: number;
  /** Flags confirmed by the answer key (same cluster). The rest are unconfirmed: false alarms or unlabelled duplicates. */
  confirmedFlags: number;
  unconfirmedFlags: number;
  /** Look-alikes: shortlisted pairs where both PRs were merged, so maintainers kept both (not duplicates). */
  lookalikes: number;
  lookalikesFlagged: number;
  falseAlarmRate: number;
  commentsPer1000: number;
  missed: { newer: number; older: number }[];
  unconfirmed: Flag[];
}

export function score(items: Item[], key: KeyPair[], result: ReplayResult, opts: ReplayOptions): Metrics {
  const byNum = new Map(items.map((it) => [it.number, it]));
  const cluster = clusters(key);
  const sameCluster = (a: number, b: number) => cluster(a) === cluster(b);
  const inWindow = (it: Item) => t(it.createdAt) >= opts.from.getTime() && t(it.createdAt) < opts.to.getTime();

  const notCatchable: Record<string, number> = {};
  const skip = (why: string) => (notCatchable[why] = (notCatchable[why] ?? 0) + 1);
  const catchablePairs: { newer: Item; older: Item }[] = [];
  const seen = new Set<string>();
  for (const p of key) {
    const a = byNum.get(p.dup);
    const b = byNum.get(p.original);
    if (!a || !b) {
      skip('original is the other kind (PR vs issue) or outside the fetched range');
      continue;
    }
    const [newer, older] = t(a.createdAt) >= t(b.createdAt) ? [a, b] : [b, a];
    const id = `${newer.number}-${older.number}`;
    if (seen.has(id)) continue;
    seen.add(id);
    if (!inWindow(newer)) skip(`newer ${newer.kind === 'pr' ? 'PR' : 'issue'} outside the replay window`);
    else if (!openAt(older, newer)) skip(`older ${older.kind === 'pr' ? 'PR' : 'issue'} was already closed when the newer one opened`);
    else if (newer.mentions.includes(older.number) || older.mentions.includes(newer.number)) {
      // Dupe Radar deliberately stays quiet when the author already linked the other PR (they know).
      // Note: descriptions are read as they are now, so a link added later also lands here.
      skip('author already linked the two (Dupe Radar stays quiet by design)');
    }
    else catchablePairs.push({ newer, older });
  }

  const flagsByTarget = new Map<number, Flag[]>();
  for (const f of result.flags) flagsByTarget.set(f.target, [...(flagsByTarget.get(f.target) ?? []), f]);
  const missed: Metrics['missed'] = [];
  let caught = 0;
  for (const { newer, older } of catchablePairs) {
    const fs = flagsByTarget.get(newer.number) ?? [];
    if (fs.some((f) => sameCluster(f.other, older.number))) caught++;
    else missed.push({ newer: newer.number, older: older.number });
  }

  const confirmed = result.flags.filter((f) => sameCluster(f.target, f.other));
  const unconfirmed = result.flags.filter((f) => !sameCluster(f.target, f.other));
  const flagged = new Set(result.flags.map((f) => `${f.target}-${f.other}`));
  const lookalikePairs = result.shortlisted.filter((s) => {
    const a = byNum.get(s.target);
    const b = byNum.get(s.other);
    if (!a?.mergedAt || !b?.mergedAt || sameCluster(s.target, s.other)) return false;
    // Issues: both fixed, but by different PRs (one PR fixing both suggests they were the same problem).
    return !(a.fixedBy && b.fixedBy && a.fixedBy.some((n) => b.fixedBy!.includes(n)));
  });
  const lookalikesFlagged = lookalikePairs.filter((s) => flagged.has(`${s.target}-${s.other}`)).length;

  return {
    replayedPrs: result.targets,
    catchable: catchablePairs.length,
    notCatchable,
    caught,
    catchRate: catchablePairs.length ? caught / catchablePairs.length : Number.NaN,
    flags: result.flags.length,
    confirmedFlags: confirmed.length,
    unconfirmedFlags: unconfirmed.length,
    lookalikes: lookalikePairs.length,
    lookalikesFlagged,
    falseAlarmRate: lookalikePairs.length ? lookalikesFlagged / lookalikePairs.length : Number.NaN,
    commentsPer1000: result.targets ? (1000 * flagsByTarget.size) / result.targets : 0,
    missed,
    unconfirmed,
  };
}
