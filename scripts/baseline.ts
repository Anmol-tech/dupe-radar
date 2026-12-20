/**
 * Head-to-head baselines: score the two approaches other duplicate detectors use on exactly the same
 * replay, answer key and look-alike pairs as Dupe Radar's benchmark.
 *
 *   1. Fuzzy title match: character-bigram similarity of titles (simple duplicate bots).
 *   2. Embeddings: cosine similarity of title + description embeddings (the "AI duplicate detector"
 *      actions and similar-issue features). Model: openai/text-embedding-3-small via OpenRouter.
 *
 *   npx tsx scripts/baseline.ts --estimate   # count what would be embedded; sends nothing
 *   npx tsx scripts/baseline.ts              # embed (cached under .cache/), score, write backtest-results/BASELINES.md
 *
 * Read-only on GitHub: everything comes from the benchmark's cache. The key comes from .env and is never printed.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { getOctokit } from '@actions/github';
import { type Config, defaultConfig } from '../src/config.js';
import type { KeyPair } from '../src/eval/answerKey.js';
import { Cache, type Kind, fetchAnswerKey, fetchCreated } from '../src/eval/history.js';
import { type Flag, type Metrics, openAt, replay, score } from '../src/eval/replay.js';
import { cleanBody } from '../src/rules/text.js';
import type { Item, RepoRef } from '../src/types.js';

const EMBED_MODEL = 'openai/text-embedding-3-small';
const DIMS = 512;
const MAX_CHARS = 2000; // ~500 tokens: title + the start of the description, like most embedding tools
const PRICE_PER_M_TOKENS = 0.02;

interface Run { repo: string; kind: Kind; from: string; to: string; lookback: number }
const RUNS: Run[] = [
  // PRs: the same windows as scripts/run-all.sh
  { repo: 'openclaw/openclaw', kind: 'pr', from: '2026-11-19', to: '2026-11-25', lookback: 14 },
  { repo: 'Homebrew/homebrew-core', kind: 'pr', from: '2026-11-04', to: '2026-12-03', lookback: 7 },
  { repo: 'pytorch/pytorch', kind: 'pr', from: '2026-10-05', to: '2026-12-03', lookback: 30 },
  { repo: 'rust-lang/rust', kind: 'pr', from: '2026-10-05', to: '2026-12-03', lookback: 30 },
  { repo: 'home-assistant/core', kind: 'pr', from: '2026-10-05', to: '2026-12-03', lookback: 30 },
  { repo: 'kubernetes/kubernetes', kind: 'pr', from: '2026-09-05', to: '2026-12-03', lookback: 60 },
  { repo: 'walidboulanouar/freefall', kind: 'pr', from: '2026-12-15', to: '2026-12-17', lookback: 1 },
  // Issues: the same windows as scripts/run-issues.sh
  { repo: 'home-assistant/core', kind: 'issue', from: '2026-10-05', to: '2026-12-03', lookback: 30 },
  { repo: 'pytorch/pytorch', kind: 'issue', from: '2026-10-05', to: '2026-12-03', lookback: 30 },
  { repo: 'rust-lang/rust', kind: 'issue', from: '2026-10-05', to: '2026-12-03', lookback: 30 },
  { repo: 'kubernetes/kubernetes', kind: 'issue', from: '2026-09-05', to: '2026-12-03', lookback: 60 },
  { repo: 'openclaw/openclaw', kind: 'issue', from: '2026-11-19', to: '2026-11-25', lookback: 14 },
  { repo: 'walidboulanouar/freefall', kind: 'issue', from: '2026-12-15', to: '2026-12-17', lookback: 1 },
];
const THRESHOLDS = { embed: [0.95, 0.9, 0.85, 0.8, 0.75, 0.7], title: [0.95, 0.9, 0.85, 0.8, 0.75, 0.7] };
const MAX_MATCHES = 3;

const estimate = process.argv.includes('--estimate');
const log = (m: string) => console.error(m);
const noGithub = null as unknown as ReturnType<typeof getOctokit>; // everything is cached; a cache miss would fail loudly
const apiKey = loadKey();
const day = 86_400_000;
const text = (it: Item) => `${it.title}\n\n${cleanBody(it.body)}`.slice(0, MAX_CHARS);

type Totals = { caught: number; catchable: number; la: number; laf: number; targets: number; commented: number };
const totals = new Map<string, Totals>(); // `${kind}|${method}|${t}`
let charsToEmbed = 0;

for (const r of RUNS) {
  const [owner, name] = r.repo.split('/') as [string, string];
  const repo: RepoRef = { owner, repo: name };
  const from = new Date(`${r.from}T00:00:00Z`);
  const to = new Date(`${r.to}T00:00:00Z`);
  const poolFrom = new Date(from.getTime() - r.lookback * day);
  const cache = new Cache('.cache', repo);
  const items = await fetchCreated(r.kind, noGithub, repo, poolFrom, to, cache, () => {});
  const commentKey = await fetchAnswerKey(noGithub, repo, poolFrom, to, cache, () => {}, r.kind);
  const marked: KeyPair[] = items.flatMap((it) => (it.markedDuplicateOf ? [{ dup: it.number, original: it.markedDuplicateOf.original, by: it.markedDuplicateOf.by }] : []));
  const key = [...new Map([...commentKey, ...marked].map((k) => [`${k.dup}-${k.original}`, k])).values()];

  // Embeddings (cached per repo and kind).
  const embFile = join(cache.dir, `emb-${r.kind}-${EMBED_MODEL.replace(/\W+/g, '-')}-${DIMS}.json`);
  const stored: Record<string, string> = existsSync(embFile) ? JSON.parse(readFileSync(embFile, 'utf8')) : {};
  const missing = items.filter((it) => !stored[it.number]);
  charsToEmbed += missing.reduce((n, it) => n + text(it).length, 0);
  if (estimate) {
    log(`${r.repo} ${r.kind}: ${items.length} items, ${missing.length} to embed`);
    continue;
  }
  if (missing.length) {
    log(`${r.repo} ${r.kind}: embedding ${missing.length} items...`);
    await embedAll(missing, stored);
    writeFileSync(embFile, JSON.stringify(stored));
  }
  const vec = new Map(items.map((it) => [it.number, decode(stored[it.number]!)]));

  // The same look-alike universe as Dupe Radar's runs: pairs its rules shortlist (PRs 0.45, issues 0.20).
  const opts = { from, to };
  const cfg: Config = { ...defaultConfig(), issueShortlistThreshold: 0.2 };
  const rules = await replay(items, cfg, null, opts);

  // For each target, the best few candidates among items open at the time, by each method.
  const sorted = [...items].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const targets = sorted.filter((it) => Date.parse(it.createdAt) >= from.getTime() && Date.parse(it.createdAt) < to.getTime());
  const bigrams = new Map(items.map((it) => [it.number, bigramSet(it.title)]));
  const best: Record<'embed' | 'title', Map<number, { other: number; s: number }[]>> = { embed: new Map(), title: new Map() };
  for (const target of targets) {
    const pool = sorted.filter((o) => o.number !== target.number && openAt(o, target));
    const tv = vec.get(target.number)!;
    const tb = bigrams.get(target.number)!;
    best.embed.set(target.number, topK(pool.map((o) => ({ other: o.number, s: dot(tv, vec.get(o.number)!) }))));
    best.title.set(target.number, topK(pool.map((o) => ({ other: o.number, s: dice(tb, bigrams.get(o.number)!) }))));
  }

  for (const method of ['embed', 'title'] as const) {
    for (const t of THRESHOLDS[method]) {
      const flags: Flag[] = [];
      for (const [target, list] of best[method]) {
        for (const c of list) if (c.s >= t) flags.push({ target, other: c.other, confidence: c.s, source: 'rules', reason: method });
      }
      const m: Metrics = score(items, key, { targets: targets.length, flags, shortlisted: rules.shortlisted, modelCalls: 0, modelFallbacks: 0 }, opts);
      add(`${r.kind}|${method}|${t}`, m);
    }
  }
  log(`${r.repo} ${r.kind}: scored ${targets.length} targets`);
}

const tokens = Math.round(charsToEmbed / 4);
log(`To embed: ~${tokens.toLocaleString('en-US')} tokens, about $${((tokens / 1e6) * PRICE_PER_M_TOKENS).toFixed(2)} with ${EMBED_MODEL}.`);
if (estimate) process.exit(0);

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : 'n/a');
const lines = ['# Baselines: other duplicate-detection approaches on the same data', ''];
for (const kind of ['pr', 'issue'] as const) {
  lines.push(`## ${kind === 'pr' ? 'Pull requests' : 'Issues'}`, '', '| Method | Threshold | Caught | False alarms on look-alikes | Comments / 1,000 |', '|---|---|---|---|---|');
  for (const method of ['embed', 'title'] as const) {
    for (const t of THRESHOLDS[method]) {
      const x = totals.get(`${kind}|${method}|${t}`)!;
      lines.push(`| ${method === 'embed' ? `Embeddings (${EMBED_MODEL})` : 'Fuzzy title match'} | ${t.toFixed(2)} | ${x.caught} / ${x.catchable} (${pct(x.caught, x.catchable)}) | ${pct(x.laf, x.la)} (${x.laf} / ${x.la}) | ${((1000 * x.commented) / x.targets).toFixed(1)} |`);
    }
  }
  lines.push('');
}
writeFileSync('backtest-results/BASELINES.md', `${lines.join('\n')}\n`);
console.log(lines.join('\n'));

// ---------------------------------------------------------------------------------------------

function add(k: string, m: Metrics): void {
  const x = totals.get(k) ?? { caught: 0, catchable: 0, la: 0, laf: 0, targets: 0, commented: 0 };
  x.caught += m.caught; x.catchable += m.catchable; x.la += m.lookalikes; x.laf += m.lookalikesFlagged;
  x.targets += m.replayedPrs; x.commented += (m.commentsPer1000 * m.replayedPrs) / 1000;
  totals.set(k, x);
}

function topK(xs: { other: number; s: number }[]): { other: number; s: number }[] {
  return xs.sort((a, b) => b.s - a.s).slice(0, MAX_MATCHES);
}

function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

function bigramSet(s: string): Map<string, number> {
  const t = s.toLowerCase().replace(/\s+/g, ' ').trim();
  const m = new Map<string, number>();
  for (let i = 0; i < t.length - 1; i++) m.set(t.slice(i, i + 2), (m.get(t.slice(i, i + 2)) ?? 0) + 1);
  return m;
}

/** Sørensen–Dice on character bigrams (the "string similarity" most JS duplicate bots use). */
function dice(a: Map<string, number>, b: Map<string, number>): number {
  let inter = 0, na = 0, nb = 0;
  for (const v of a.values()) na += v;
  for (const v of b.values()) nb += v;
  for (const [k, v] of a) inter += Math.min(v, b.get(k) ?? 0);
  return na + nb ? (2 * inter) / (na + nb) : 0;
}

function decode(b64: string): Float32Array {
  const buf = Buffer.from(b64, 'base64');
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}

async function embedAll(items: Item[], stored: Record<string, string>): Promise<void> {
  const batches: Item[][] = [];
  for (let i = 0; i < items.length; i += 100) batches.push(items.slice(i, i + 100));
  let done = 0;
  const queue = [...batches];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let b = queue.shift(); b; b = queue.shift()) {
      const vecs = await embed(b.map(text));
      b.forEach((it, i) => {
        const v = Float32Array.from(vecs[i]!);
        const norm = Math.hypot(...v) || 1;
        for (let j = 0; j < v.length; j++) v[j]! /= norm;
        stored[it.number] = Buffer.from(v.buffer).toString('base64');
      });
      if (++done % 20 === 0) log(`  ${done}/${batches.length} batches`);
    }
  }));
}

async function embed(input: string[], attempt = 0): Promise<number[][]> {
  const res = await fetch('https://openrouter.ai/api/v1/embeddings', {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', 'X-Title': 'Dupe Radar baseline' },
    body: JSON.stringify({ model: EMBED_MODEL, input, dimensions: DIMS }),
  });
  if (!res.ok) {
    const body = (await res.text()).slice(0, 200);
    if (attempt < 3 && (res.status === 429 || res.status >= 500)) {
      await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
      return embed(input, attempt + 1);
    }
    throw new Error(`embeddings HTTP ${res.status}: ${body}`);
  }
  const json = (await res.json()) as { data: { index: number; embedding: number[] }[] };
  return json.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

function loadKey(): string {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  if (!existsSync('.env')) return '';
  return readFileSync('.env', 'utf8').match(/^\s*OPENROUTER_API_KEY\s*=\s*(.*?)\s*$/m)?.[1]?.replace(/^['"]|['"]$/g, '') ?? '';
}
