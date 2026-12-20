/**
 * Hybrid experiment for issues: shortlist pairs with Dupe Radar's rules AND with embeddings (the
 * nearest open issues by meaning), then let the free decision model decide every shortlisted pair.
 * Scored on the same replay, answer key and look-alike pairs as the issue benchmark.
 *
 *   npx tsx scripts/hybrid.ts --estimate   # count new model calls; sends nothing
 *   npx tsx scripts/hybrid.ts              # run (verdicts cached), write backtest-results/HYBRID.md
 *
 * Needs the embeddings cached by scripts/baseline.ts. Model: the free perplexity/pplx-decider-v1.3:free.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { getOctokit } from '@actions/github';
import { type Config, defaultConfig } from '../src/config.js';
import type { KeyPair } from '../src/eval/answerKey.js';
import { CachedJudge } from '../src/eval/cachedJudge.js';
import { Cache, fetchAnswerKey, fetchCreated } from '../src/eval/history.js';
import { type Flag, type Metrics, openAt, replay, score } from '../src/eval/replay.js';
import { createJudge } from '../src/providers/index.js';
import { Detector } from '../src/rules/detector.js';
import type { Candidate, Item, RepoRef } from '../src/types.js';

const MODEL = 'perplexity/pplx-decider-v1.3:free';
const EMB = 'emb-issue-openai-text-embedding-3-small-512.json';
const EMBED_K = 5; // nearest issues by meaning added to each shortlist
const CUTOFFS = [0.8]; // minimum cosine for an embedding candidate
const DUP_AT = [0.8, 0.75, 0.7, 0.65, 0.6, 0.5];
const OVERLAPS_AT = [2, 0.95, 0.9, 0.85]; // 2 = never
const THRESHOLD = 0.8;
const RUNS = [
  { repo: 'home-assistant/core', from: '2026-10-05', to: '2026-12-03', lookback: 30 },
  { repo: 'pytorch/pytorch', from: '2026-10-05', to: '2026-12-03', lookback: 30 },
  { repo: 'rust-lang/rust', from: '2026-10-05', to: '2026-12-03', lookback: 30 },
  { repo: 'kubernetes/kubernetes', from: '2026-09-05', to: '2026-12-03', lookback: 60 },
  { repo: 'openclaw/openclaw', from: '2026-11-19', to: '2026-11-25', lookback: 14 },
  { repo: 'walidboulanouar/freefall', from: '2026-12-15', to: '2026-12-17', lookback: 1 },
];

const estimate = process.argv.includes('--estimate');
const log = (m: string) => console.error(m);
const noGithub = null as unknown as ReturnType<typeof getOctokit>;
const day = 86_400_000;
const cfg: Config = {
  ...defaultConfig(),
  threshold: THRESHOLD,
  issueShortlistThreshold: 0.2,
  provider: 'openrouter-decisions',
  model: MODEL,
  apiKey: loadKey(),
};

type Totals = { caught: number; catchable: number; la: number; laf: number; targets: number; commented: number; calls: number };
const totals = new Map<string, Totals>();
let newCalls = 0;

for (const r of RUNS) {
  const [owner, name] = r.repo.split('/') as [string, string];
  const repo: RepoRef = { owner, repo: name };
  const from = new Date(`${r.from}T00:00:00Z`);
  const to = new Date(`${r.to}T00:00:00Z`);
  const poolFrom = new Date(from.getTime() - r.lookback * day);
  const cache = new Cache('.cache', repo);
  const items = await fetchCreated('issue', noGithub, repo, poolFrom, to, cache, () => {});
  const commentKey = await fetchAnswerKey(noGithub, repo, poolFrom, to, cache, () => {}, 'issue');
  const marked: KeyPair[] = items.flatMap((it) => (it.markedDuplicateOf ? [{ dup: it.number, original: it.markedDuplicateOf.original, by: it.markedDuplicateOf.by }] : []));
  const key = [...new Map([...commentKey, ...marked].map((k) => [`${k.dup}-${k.original}`, k])).values()];
  const stored: Record<string, string> = JSON.parse(readFileSync(join(cache.dir, EMB), 'utf8'));
  const vec = new Map(items.map((it) => [it.number, decode(stored[it.number]!)]));
  const detector = new Detector(items, cfg);
  const judge = new CachedJudge(createJudge(cfg)!, `openrouter-decisions:${MODEL}`, cache);
  const opts = { from, to };
  const rules = await replay(items, cfg, null, opts); // look-alike universe, same as the issue benchmark

  // Per target: rules shortlist plus the nearest open issues by embedding.
  const sorted = [...items].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const targets = sorted.filter((it) => Date.parse(it.createdAt) >= from.getTime() && Date.parse(it.createdAt) < to.getTime());
  const lists: { target: Item; cands: { c: Candidate; cos: number; viaRules: boolean }[] }[] = [];
  for (const target of targets) {
    const pool = sorted.filter((o) => o.number !== target.number && openAt(o, target));
    const viaRules = new Set(detector.candidates(target, pool).map((c) => c.other.number));
    const tv = vec.get(target.number)!;
    const near = pool
      .map((o) => ({ o, cos: dot(tv, vec.get(o.number)!) }))
      .sort((a, b) => b.cos - a.cos)
      .slice(0, EMBED_K)
      .filter((x) => x.cos >= Math.min(...CUTOFFS));
    const byNum = new Map<number, { c: Candidate; cos: number; viaRules: boolean }>();
    for (const o of pool.filter((p) => viaRules.has(p.number))) byNum.set(o.number, { c: detector.score(target, o), cos: dot(tv, vec.get(o.number)!), viaRules: true });
    for (const { o, cos } of near) {
      if (!byNum.has(o.number) && !detector.eligibility(target, o)) byNum.set(o.number, { c: detector.score(target, o), cos, viaRules: false });
    }
    lists.push({ target, cands: [...byNum.values()] });
  }

  const needed = lists.flatMap((l) => l.cands).filter((x) => !judge.has(x.c.target.number, x.c.other.number));
  newCalls += needed.length;
  log(`${r.repo}: ${targets.length} issues, ${lists.reduce((n, l) => n + l.cands.length, 0)} pairs to judge, ${needed.length} not cached`);
  if (estimate) continue;

  // Warm the verdict cache in parallel (free model), then score each cutoff from the cache.
  const queue = [...needed];
  let done = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let x = queue.shift(); x; x = queue.shift()) {
      try { await judge.judge(x.c); } catch { /* counted as a rules fallback below */ }
      if (++done % 500 === 0) log(`  ${done}/${needed.length}`);
    }
  }));
  judge.save();

  // Grid: shortlist (rules only, or + embeddings >= 0.80) x duplicate threshold x high-confidence "overlaps".
  for (const cutoff of [Number.POSITIVE_INFINITY, 0.8]) {
    for (const dupAt of DUP_AT) {
      for (const overlapsAt of OVERLAPS_AT) {
        const flags: Flag[] = [];
        let calls = 0;
        for (const { target, cands } of lists) {
          const ms: Flag[] = [];
          for (const x of cands) {
            if (!x.viaRules && x.cos < cutoff) continue;
            calls++;
            const v = judge.has(target.number, x.c.other.number) ? await judge.judge(x.c) : detector.rulesVerdict(x.c);
            const hit = (v.verdict === 'duplicate' && v.confidence >= dupAt) || (v.source === 'model' && v.verdict === 'overlaps' && v.confidence >= overlapsAt);
            if (hit) ms.push({ target: target.number, other: x.c.other.number, confidence: v.confidence, source: v.source, reason: '' });
          }
          flags.push(...ms.sort((p, q) => q.confidence - p.confidence).slice(0, cfg.maxMatches));
        }
        const m: Metrics = score(items, key, { targets: targets.length, flags, shortlisted: rules.shortlisted, modelCalls: 0, modelFallbacks: 0 }, opts);
        const label = `${cutoff === Number.POSITIVE_INFINITY ? 'rules' : 'rules + emb 0.80'} | ${dupAt.toFixed(2)} | ${overlapsAt > 1 ? 'off' : overlapsAt.toFixed(2)}`;
        add(label, m, calls);
      }
    }
  }
}

log(`New model calls: ${newCalls} (free model).`);
if (estimate) process.exit(0);

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : 'n/a');
const lines = [
  '# Hybrid for issues: rules + embeddings shortlist, free decision model decides',
  '',
  `Threshold ${THRESHOLD}, up to ${EMBED_K} nearest issues by embedding added per issue, model ${MODEL}.`,
  '',
  '| Shortlist | Duplicate at | "Overlaps" at | Caught | False alarms on look-alikes | Comments / 1,000 issues | Model calls / issue |',
  '|---|---|---|---|---|---|---|',
];
for (const [k, x] of totals) lines.push(`| ${k} | ${x.caught} / ${x.catchable} (${pct(x.caught, x.catchable)}) | ${pct(x.laf, x.la)} (${x.laf} / ${x.la}) | ${((1000 * x.commented) / x.targets).toFixed(1)} | ${(x.calls / x.targets).toFixed(1)} |`);
writeFileSync(process.argv.includes('--grid') ? 'backtest-results/ISSUE-TUNING.md' : 'backtest-results/HYBRID.md', `${lines.join('\n')}\n`);
console.log(lines.join('\n'));

function add(k: string, m: Metrics, calls: number): void {
  const x = totals.get(k) ?? { caught: 0, catchable: 0, la: 0, laf: 0, targets: 0, commented: 0, calls: 0 };
  x.caught += m.caught; x.catchable += m.catchable; x.la += m.lookalikes; x.laf += m.lookalikesFlagged;
  x.targets += m.replayedPrs; x.commented += (m.commentsPer1000 * m.replayedPrs) / 1000; x.calls += calls;
  totals.set(k, x);
}
function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}
function decode(b64: string): Float32Array {
  const buf = Buffer.from(b64, 'base64');
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}
function loadKey(): string {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  if (!existsSync('.env')) return '';
  return readFileSync('.env', 'utf8').match(/^\s*OPENROUTER_API_KEY\s*=\s*(.*?)\s*$/m)?.[1]?.replace(/^['"]|['"]$/g, '') ?? '';
}
