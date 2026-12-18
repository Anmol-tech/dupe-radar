/** Merge backtest-results/*.json into one table: backtest-results/SUMMARY.md. */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface Run { mode: string; modelCalls: number; metrics: any }
interface File { repo: string; from: string; to: string; keyPairs: number; runs: Run[] }

const dir = 'backtest-results';
const files: File[] = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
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
writeFileSync(join(dir, 'SUMMARY.md'), `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
