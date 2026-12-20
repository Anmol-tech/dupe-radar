/** Merge backtest-results/*.json into one table: backtest-results/SUMMARY.md. */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface Run { mode: string; modelCalls: number; metrics: any }
interface File { repo: string; kind?: 'pr' | 'issue'; from: string; to: string; keyPairs: number; runs: Run[] }

const dir = 'backtest-results';
const allFiles: File[] = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
const files = allFiles.filter((f) => (f.kind ?? 'pr') === 'pr');
const rows = new Map<string, { repo: string; window: string; mode: string; m: any; calls: number }>();
for (const f of files) {
  for (const r of f.runs) rows.set(`${f.repo}|${f.from}|${r.mode}`, { repo: f.repo, window: `${f.from} → ${f.to}`, mode: r.mode, m: r.metrics, calls: r.modelCalls });
}
const pct = (x: number) => (x == null || Number.isNaN(x) ? 'n/a' : `${(100 * x).toFixed(1)}%`);
const sorted = [...rows.values()].sort((a, b) => a.repo.localeCompare(b.repo) || (a.mode === 'rules only' ? -1 : b.mode === 'rules only' ? 1 : a.mode.localeCompare(b.mode)));

const lines = [
  '| Repo | Window | Mode | PRs replayed | Catch rate | Caught / catchable | False alarms on look-alikes | Comments / 1,000 PRs | Unconfirmed flags |',
  '|---|---|---|---|---|---|---|---|---|',
  ...sorted.map(({ repo, window, mode, m }) =>
    `| ${repo} | ${window} | ${mode.replace('rules + openrouter-decisions:', 'rules + ')} | ${m.replayedPrs.toLocaleString('en-US')} | ${pct(m.catchRate)} | ${m.caught} / ${m.catchable} | ${pct(m.falseAlarmRate)} (${m.lookalikesFlagged} / ${m.lookalikes}) | ${m.commentsPer1000.toFixed(1)} | ${m.unconfirmedFlags} |`),
];

// Totals per mode across repos (pooled counts, not averages of rates).
const byMode = new Map<string, { caught: number; catchable: number; la: number; laf: number; prs: number; commented: number }>();
for (const r of sorted) {
  const key = r.mode.replace('rules + openrouter-decisions:', 'rules + ');
  const t = byMode.get(key) ?? { caught: 0, catchable: 0, la: 0, laf: 0, prs: 0, commented: 0 };
  t.caught += r.m.caught; t.catchable += r.m.catchable; t.la += r.m.lookalikes; t.laf += r.m.lookalikesFlagged;
  t.prs += r.m.replayedPrs; t.commented += (r.m.commentsPer1000 * r.m.replayedPrs) / 1000;
  byMode.set(key, t);
}
lines.push('', '**All repos pooled**', '', '| Mode | PRs replayed | Catch rate | False alarms on look-alikes | Comments / 1,000 PRs |', '|---|---|---|---|---|');
for (const [mode, t] of byMode) {
  lines.push(`| ${mode} | ${t.prs.toLocaleString('en-US')} | ${pct(t.caught / t.catchable)} (${t.caught} / ${t.catchable}) | ${pct(t.laf / t.la)} (${t.laf} / ${t.la}) | ${((1000 * t.commented) / t.prs).toFixed(1)} |`);
}

// Issues: same tables, kept separate (different answer key and look-alike definition).
const issueFiles = allFiles.filter((f) => f.kind === 'issue');
if (issueFiles.length) {
  const ir = new Map<string, { repo: string; window: string; mode: string; m: any }>();
  for (const f of issueFiles) for (const r of f.runs) ir.set(`${f.repo}|${f.from}|${r.mode}`, { repo: f.repo, window: `${f.from} → ${f.to}`, mode: r.mode.replace('rules + openrouter-decisions:', 'rules + '), m: r.metrics });
  const isorted = [...ir.values()].sort((a, b) => a.repo.localeCompare(b.repo) || a.mode.localeCompare(b.mode));
  lines.push('', '## Issues', '', '| Repo | Window | Mode | Issues replayed | Catch rate | Caught / catchable | False alarms on look-alikes | Comments / 1,000 issues | Unconfirmed flags |', '|---|---|---|---|---|---|---|---|---|');
  for (const { repo, window, mode, m } of isorted) lines.push(`| ${repo} | ${window} | ${mode} | ${m.replayedPrs.toLocaleString('en-US')} | ${pct(m.catchRate)} | ${m.caught} / ${m.catchable} | ${pct(m.falseAlarmRate)} (${m.lookalikesFlagged} / ${m.lookalikes}) | ${m.commentsPer1000.toFixed(1)} | ${m.unconfirmedFlags} |`);
  const im = new Map<string, { caught: number; catchable: number; la: number; laf: number; n: number; c: number }>();
  for (const r of isorted) {
    const t = im.get(r.mode) ?? { caught: 0, catchable: 0, la: 0, laf: 0, n: 0, c: 0 };
    t.caught += r.m.caught; t.catchable += r.m.catchable; t.la += r.m.lookalikes; t.laf += r.m.lookalikesFlagged; t.n += r.m.replayedPrs; t.c += (r.m.commentsPer1000 * r.m.replayedPrs) / 1000;
    im.set(r.mode, t);
  }
  lines.push('', '**Issues, all repos pooled**', '', '| Mode | Issues replayed | Catch rate | False alarms on look-alikes | Comments / 1,000 issues |', '|---|---|---|---|---|');
  for (const [mode, t] of im) lines.push(`| ${mode} | ${t.n.toLocaleString('en-US')} | ${pct(t.caught / t.catchable)} (${t.caught} / ${t.catchable}) | ${pct(t.laf / t.la)} (${t.laf} / ${t.la}) | ${((1000 * t.c) / t.n).toFixed(1)} |`);
}
writeFileSync(join(dir, 'SUMMARY.md'), `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
