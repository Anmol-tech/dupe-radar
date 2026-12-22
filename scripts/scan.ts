/**
 * Local, read-only scan of a public repo's open PRs or issues with the rules-only detector.
 *   npm run scan -- owner/repo [pr|issue] [maxItems]
 * Token: GITHUB_TOKEN, or `gh auth token`. Never comments or labels.
 */
import { execSync } from 'node:child_process';
import { getOctokit } from '@actions/github';
import { defaultConfig } from '../src/config.js';
import { GitHubRepo } from '../src/github.js';
import { Detector } from '../src/rules/detector.js';

const [slug, kindArg = 'pr', maxArg = '500'] = process.argv.slice(2);
if (!slug?.includes('/')) {
  console.error('usage: npm run scan -- owner/repo [pr|issue] [maxItems]');
  process.exit(1);
}
const [owner, repo] = slug.split('/') as [string, string];
const kind = kindArg === 'issue' ? 'issue' : 'pr';
const token = process.env.GITHUB_TOKEN || execSync('gh auth token', { encoding: 'utf8' }).trim();
const config = { ...defaultConfig(), maxItems: Number(maxArg) };

const t0 = Date.now();
const pool = await new GitHubRepo(getOctokit(token), { owner, repo }).fetchOpen(kind, config.maxItems);
const t1 = Date.now();
const d = new Detector(pool, config);
const shortlisted = pool.reduce((n, t) => n + d.candidates(t).length, 0);
const matches = d.scanAll();
const t2 = Date.now();

console.log(`${slug}: ${pool.length} open ${kind}s (fetch ${t1 - t0} ms, detect ${t2 - t1} ms)`);
console.log(`shortlisted pairs: ${shortlisted}; confident matches (>= ${config.threshold}): ${matches.length}`);
console.log(`=> ${((1000 * new Set(matches.map((m) => m.candidate.target.number)).size) / Math.max(1, pool.length)).toFixed(1)} comments per 1,000 items\n`);
for (const { candidate: c, verdict: v } of matches) {
  console.log(`#${c.target.number} -> #${c.other.number}  ${Math.round(v.confidence * 100)}%  ${v.reason}`);
  console.log(`   new: ${c.target.title.slice(0, 90)}`);
  console.log(`   old: ${c.other.title.slice(0, 90)}`);
}
