/**
 * Accuracy backtest: replay a public repo's PR (or, with --kind issue, issue) history and score Dupe Radar
 * against maintainers' "duplicate of #N" comments and GitHub's "marked as duplicate" events.
 *
 *   npm run backtest -- --repo owner/name [--from 2026-10-01 --to 2026-11-01] [--lookback 30]
 *                       [--provider openrouter --model some/model] [--max-model-calls 500]
 *   npm run backtest -- --count-only owner/a owner/b ...
 *
 * Read-only. GitHub token: GITHUB_TOKEN or `gh auth token`. Model keys come from the environment or a
 * local .env file (OPENROUTER_API_KEY, OPENAI_API_KEY, ...); they are never printed.
 */
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { getOctokit } from '@actions/github';
import { type Config, type Provider, defaultConfig, defaultIssueShortlist } from '../src/config.js';
import { CachedJudge } from '../src/eval/cachedJudge.js';
import { Cache, type Kind, countDuplicateMentions, fetchAnswerKey, fetchCreated } from '../src/eval/history.js';
import type { KeyPair } from '../src/eval/answerKey.js';
import { type Metrics, type ReplayResult, replay, score } from '../src/eval/replay.js';
import { createJudge } from '../src/providers/index.js';
import { PROVIDERS } from '../src/providers/presets.js';
import { buildPrompt } from '../src/providers/prompt.js';
import { Detector } from '../src/rules/detector.js';
import type { Item, RepoRef } from '../src/types.js';

const KEY_ENV: Partial<Record<Provider, string>> = {
  openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY', openrouter: 'OPENROUTER_API_KEY',
  'openrouter-decisions': 'OPENROUTER_API_KEY', groq: 'GROQ_API_KEY', together: 'TOGETHER_API_KEY', mistral: 'MISTRAL_API_KEY', deepseek: 'DEEPSEEK_API_KEY',
};

const { values: a, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    repo: { type: 'string' },
    kind: { type: 'string', default: 'pr' },
    from: { type: 'string' },
    to: { type: 'string' },
    lookback: { type: 'string', default: '30' },
    provider: { type: 'string', default: 'none' },
    model: { type: 'string', default: '' },
    'base-url': { type: 'string', default: '' },
    threshold: { type: 'string', default: '0.85' },
    shortlist: { type: 'string', default: '' },
    'max-model-calls': { type: 'string', default: '500' },
    'count-only': { type: 'boolean', default: false },
    out: { type: 'string', default: 'backtest-results' },
  },
});

const log = (m: string) => console.error(m);
loadDotEnv();
const token = process.env.GITHUB_TOKEN || execSync('gh auth token', { encoding: 'utf8' }).trim();
const octokit = getOctokit(token);

if (a['count-only']) {
  console.log('| Repo | Closed PRs mentioning "duplicate of" |\n|---|---|');
  for (const slug of positionals) {
    const [owner, repo] = slug.split('/') as [string, string];
    console.log(`| ${slug} | ${(await countDuplicateMentions(octokit, { owner, repo })).toLocaleString('en-US')} |`);
  }
  process.exit(0);
}

if (!a.repo?.includes('/')) {
  console.error('usage: npm run backtest -- --repo owner/name [--from YYYY-MM-DD --to YYYY-MM-DD] [--provider p --model m]');
  process.exit(1);
}
const [owner, name] = a.repo.split('/') as [string, string];
const repo: RepoRef = { owner, repo: name };
// Default window: the 30 days ending 14 days ago, so duplicates have had time to be closed and labelled.
const to = a.to ? new Date(`${a.to}T00:00:00Z`) : new Date(Date.now() - 14 * 86_400_000);
const from = a.from ? new Date(`${a.from}T00:00:00Z`) : new Date(to.getTime() - 30 * 86_400_000);
const poolFrom = new Date(from.getTime() - Number(a.lookback) * 86_400_000);
const provider = a.provider as Provider;
if (!(PROVIDERS as readonly string[]).includes(provider)) throw new Error(`Unknown provider ${provider}`);

const kind = a.kind as Kind;
if (kind !== 'pr' && kind !== 'issue') throw new Error('--kind must be pr or issue');
const noun = kind === 'pr' ? 'PRs' : 'issues';
const cache = new Cache('.cache', repo);
log(`Repo ${a.repo}: replaying ${noun} created ${day(from)}..${day(to)} (pool from ${day(poolFrom)})`);
const items = await fetchCreated(kind, octokit, repo, poolFrom, to, cache, log);
const commentKey = await fetchAnswerKey(octokit, repo, poolFrom, to, cache, log, kind);
// Issues also carry GitHub's own "Mark as duplicate" events (made by a person; bots are excluded).
const marked: KeyPair[] = items.flatMap((it) => (it.markedDuplicateOf ? [{ dup: it.number, original: it.markedDuplicateOf.original, by: it.markedDuplicateOf.by, source: 'maintainer' as const }] : []));
const key = [...new Map([...commentKey, ...marked].map((k) => [`${k.dup}-${k.original}`, k])).values()];
if (marked.length) log(`Answer key: +${marked.length} "marked as duplicate" events, ${key.length} pairs in all.`);
const opts = { from, to, onProgress: (d: number, n: number) => log(`  replayed ${d}/${n}`) };

const base: Config = { ...defaultConfig(), threshold: Number(a.threshold), issueThreshold: Number(a.threshold), ...(a.shortlist ? { shortlistThreshold: Number(a.shortlist), issueShortlistThreshold: Number(a.shortlist) } : {}) };
// Non-default thresholds get their own result files and mode labels, so sweeps don't overwrite each other.
const sTag = a.shortlist ? ` s${Number(a.shortlist).toFixed(2)}` : '';
const tTag = (base.threshold === 0.85 ? '' : ` @${base.threshold.toFixed(2)}`) + sTag;
const runs: { mode: string; result: ReplayResult; metrics: Metrics }[] = [];

log('Rules only...');
const rules = await replay(items, base, null, opts);
runs.push({ mode: `rules only${tTag}`, result: rules, metrics: score(items, key, rules, opts) });

if (provider !== 'none') {
  const config: Config = {
    ...base,
    // Same defaults as the action: with a model, issues use the lower shortlist bar.
    ...(a.shortlist ? {} : { issueShortlistThreshold: defaultIssueShortlist(provider) }),
    provider,
    model: a.model,
    baseUrl: a['base-url'],
    apiKey: process.env[KEY_ENV[provider] ?? ''] ?? '',
  };
  const inner = createJudge(config)!;
  const model = a.model || '(default)';
  const judge = new CachedJudge(inner, `${provider}:${model}`, cache);

  // Cost guard: count the model calls needed (shortlisted pairs not yet cached) before spending anything.
  const detector = new Detector(items, base);
  const byNum = new Map(items.map((i) => [i.number, i]));
  const needed = rules.shortlisted.filter((s) => !judge.has(s.target, s.other));
  const promptChars = needed.reduce((n, s) => {
    const c = detector.score(byNum.get(s.target)!, byNum.get(s.other)!);
    const p = buildPrompt(c);
    return n + p.system.length + p.user.length;
  }, 0);
  log(`Model ${provider}:${model}: ${rules.shortlisted.length} shortlisted pairs, ${needed.length} not cached, ~${Math.round(promptChars / 4).toLocaleString('en-US')} input tokens.`);
  if (needed.length > Number(a['max-model-calls'])) {
    log(`That is more than --max-model-calls ${a['max-model-calls']}. Raise it or use a shorter window. Nothing was sent.`);
    process.exit(2);
  }
  // Warm the verdict cache with parallel calls, then the replay itself reads from the cache.
  const concurrency = Number(process.env.MODEL_CONCURRENCY ?? 8);
  let done = 0;
  let failed = 0;
  const queue = [...needed];
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (let s = queue.shift(); s; s = queue.shift()) {
        try {
          await judge.judge(detector.score(byNum.get(s.target)!, byNum.get(s.other)!));
        } catch {
          failed++; // the replay retries it once and falls back to rules if it fails again
        }
        if (++done % 200 === 0) log(`  model calls ${done}/${needed.length}${failed ? ` (${failed} failed)` : ''}`);
      }
    }),
  );
  judge.save();
  log(`Rules + model (${provider}:${model})...`);
  const withModel = await replay(items, config, judge, opts);
  judge.save();
  runs.push({ mode: `rules + ${provider}:${model}${tTag}`, result: withModel, metrics: score(items, key, withModel, opts) });
}

const report = render(repo, from, to, items, key, runs);
mkdirSync(a.out, { recursive: true });
const stem = join(a.out, `${owner}__${name}${kind === 'issue' ? '_issues' : ''}_${day(from)}_${day(to)}${provider !== 'none' ? `_${provider}-${(a.model || 'default').replace(/[^\w.-]+/g, '-')}` : ''}${base.threshold !== 0.85 ? `_t${base.threshold.toFixed(2)}` : ''}${a.shortlist ? `_s${Number(a.shortlist).toFixed(2)}` : ''}`);
writeFileSync(`${stem}.md`, report);
writeFileSync(`${stem}.json`, JSON.stringify({ repo: a.repo, kind, from: day(from), to: day(to), keyPairs: key.length, runs: runs.map((r) => ({ mode: r.mode, metrics: r.metrics, modelCalls: r.result.modelCalls })) }, null, 2));
console.log(report);
log(`Wrote ${stem}.md and .json`);

// ---------------------------------------------------------------------------------------------

function day(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function loadDotEnv(): void {
  if (!existsSync('.env')) return;
  for (const line of readFileSync('.env', 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]!]) process.env[m[1]!] = m[2]!.replace(/^['"]|['"]$/g, '');
  }
}

function pct(x: number): string {
  return Number.isNaN(x) ? 'n/a' : `${(100 * x).toFixed(1)}%`;
}

function render(repo: RepoRef, from: Date, to: Date, items: Item[], key: { dup: number; original: number }[], runs: { mode: string; result: ReplayResult; metrics: Metrics }[]): string {
  const url = (n: number) => `[#${n}](https://github.com/${repo.owner}/${repo.repo}/${kind === 'pr' ? 'pull' : 'issues'}/${n})`;
  const m0 = runs[0]!.metrics;
  const lines = [
    `## ${repo.owner}/${repo.repo}: ${noun} created ${day(from)} to ${day(to)}`,
    '',
    `${m0.replayedPrs.toLocaleString('en-US')} ${noun} replayed (each compared only with ${noun} open at the time), ${items.length.toLocaleString('en-US')} ${noun} fetched including the look-back pool. ` +
      `Answer key: ${key.length} human-confirmed duplicate pairs, ${m0.catchable} of them catchable.`,
    '',
    `| Mode | Catch rate | Caught / catchable | False-alarm rate (look-alikes) | Flags confirmed by key | Unconfirmed flags | Comments / 1,000 ${noun} | Model calls |`,
    '|---|---|---|---|---|---|---|---|',
    ...runs.map(({ mode, metrics: m, result: r }) =>
      `| ${mode} | ${pct(m.catchRate)} | ${m.caught} / ${m.catchable} | ${pct(m.falseAlarmRate)} (${m.lookalikesFlagged} / ${m.lookalikes}) | ${m.confirmedFlags} | ${m.unconfirmedFlags} | ${m.commentsPer1000.toFixed(1)} | ${r.modelCalls}${r.modelFallbacks ? ` (${r.modelFallbacks} failed)` : ''} |`,
    ),
    '',
    `- **Catch rate**: share of catchable human-confirmed duplicate pairs where the newer item was flagged against the older one (or another item in the same duplicate cluster).`,
    kind === 'pr'
      ? '- **False-alarm rate**: share of look-alike pairs (shortlisted by the rules, but both PRs were merged, so maintainers kept both) that were flagged.'
      : '- **False-alarm rate**: share of look-alike pairs (shortlisted by the rules, but each issue was closed as completed by a different merged PR) that were flagged.',
    '- **Unconfirmed flags** are either false alarms or duplicates nobody labelled; review them by hand.',
    `- Not catchable: ${Object.entries(m0.notCatchable).map(([k, v]) => `${v} ${k}`).join('; ') || 'none'}.`,
    '',
  ];
  for (const { mode, metrics: m } of runs) {
    lines.push(`### ${mode}: missed (${m.missed.length})`, '');
    lines.push(m.missed.slice(0, 30).map((x) => `- ${url(x.newer)} duplicates ${url(x.older)}`).join('\n') || '_none_', '');
    lines.push(`### ${mode}: unconfirmed flags (${m.unconfirmed.length})`, '');
    lines.push(
      m.unconfirmed.slice(0, 30).map((f) => `- ${url(f.target)} vs ${url(f.other)} (${Math.round(f.confidence * 100)}%, ${f.source}): ${f.reason.replace(/\|/g, '/')}`).join('\n') || '_none_',
      '',
    );
  }
  return lines.join('\n');
}
