/**
 * Explain why a known duplicate pair was missed: was it shortlisted by the rules, and what did the model say?
 *   npx tsx scripts/explain-miss.ts owner/repo newer older [verdicts-file-suffix]
 */
import { readFileSync, readdirSync } from 'node:fs';
import { defaultConfig } from '../src/config.js';
import { Detector } from '../src/rules/detector.js';
import type { Item } from '../src/types.js';

const [slug, newerArg, olderArg, model = 'openrouter-decisions-perplexity-pplx-decider-v1.3-free'] = process.argv.slice(2);
const dir = `.cache/${slug!.replace('/', '__')}`;
const items = new Map<number, Item>();
for (const f of readdirSync(dir).filter((f) => f.startsWith('prs-'))) {
  for (const i of JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')) as Item[]) items.set(i.number, i);
}
const a = items.get(Number(newerArg));
const b = items.get(Number(olderArg));
if (!a || !b) throw new Error('pair not in cached data');
const config = defaultConfig();
const c = new Detector([...items.values()], config).score(a, b);
const verdicts = JSON.parse(readFileSync(`${dir}/verdicts-${model}.json`, 'utf8')) as Record<string, { verdict: string; confidence: number }>;
const v = verdicts[`${a.number}-${b.number}`];
console.log(`${slug} #${a.number} vs #${b.number}`);
console.log(`  new: ${a.title.slice(0, 100)}  [${a.files.length} files]`);
console.log(`  old: ${b.title.slice(0, 100)}  [${b.files.length} files]`);
console.log(`  rules score ${c.score.toFixed(2)} (shortlist needs ${config.shortlistThreshold}): ${c.signals.map((s) => `${s.name} ${s.score.toFixed(2)}`).join(', ') || 'no signals'}${c.penalties.length ? ` [${c.penalties.join(', ')}]` : ''}`);
console.log(`  model: ${v ? `${v.verdict} ${Math.round(v.confidence * 100)}%` : 'never asked (not shortlisted)'}`);
