import * as core from '@actions/core';
import * as github from '@actions/github';
import { renderComment, MARKER } from './comment.js';
import { type Config, parseConfig } from './config.js';
import { Budget, decide } from './decide.js';
import { createJudge } from './providers/index.js';
import type { Judge } from './providers/types.js';
import { type Octokit, addLabel, fetchItem, fetchOpen, findOwnComment, upsertComment } from './github.js';
import { Detector } from './rules/detector.js';
import type { Item, Match, RepoRef } from './types.js';

const PR_EVENTS = new Set(['pull_request', 'pull_request_target']);
const ITEM_ACTIONS = new Set(['opened', 'reopened', 'edited', 'synchronize', 'ready_for_review']);
const BACKLOG_EVENTS = new Set(['schedule', 'workflow_dispatch']);

interface Run {
  config: Config;
  judge: Judge | null;
  budget: Budget;
}

const log = { info: (m: string) => core.info(m), warning: (m: string) => core.warning(m) };

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function run(): Promise<void> {
  const config = parseConfig((name) => core.getInput(name));
  if (config.apiKey) core.setSecret(config.apiKey);
  const judge = createJudge(config);
  const budget = new Budget(judge ? config.maxModelCalls : 0);
  const ctx: Run = { config, judge, budget };
  core.info(judge ? `Decision model: ${judge.name} (max ${config.maxModelCalls} calls).` : 'Rules-only mode (no decision model).');
  const octokit = github.getOctokit(core.getInput('github-token', { required: true }));
  const repo: RepoRef = github.context.repo;
  const { eventName, payload } = github.context;

  let matches: Match[] = [];
  if (PR_EVENTS.has(eventName) || eventName === 'issues') {
    const kind: Item['kind'] = eventName === 'issues' ? 'issue' : 'pr';
    const raw = kind === 'pr' ? payload.pull_request : payload.issue;
    if (!raw || (kind === 'issue' && raw.pull_request)) return core.info('No PR/issue in the event payload; nothing to do.');
    if (payload.action && !ITEM_ACTIONS.has(payload.action)) return core.info(`Ignoring "${payload.action}" event.`);
    if (raw.state !== 'open') return core.info(`#${raw.number} is not open; nothing to do.`);
    if (eventName === 'pull_request' && raw.head?.repo?.full_name !== `${repo.owner}/${repo.repo}`) {
      // GitHub gives pull_request runs from forks a read-only token and no secrets: leave it to the scheduled sweep.
      return core.info(`#${raw.number} comes from a fork; the scheduled sweep will check it.`);
    }
    matches = await checkOne(octokit, repo, ctx, kind, raw.number as number);
  } else if (eventName === 'schedule' && config.sweepMinutes > 0) {
    matches = await sweepForks(octokit, repo, ctx);
  } else if (BACKLOG_EVENTS.has(eventName)) {
    matches = await scanBacklog(octokit, repo, ctx);
  } else {
    core.warning(`Dupe Radar does not handle "${eventName}" events. Use pull_request, pull_request_target, issues, schedule or workflow_dispatch.`);
  }

  if (judge) {
    core.info(
      `Model calls: ${budget.used}/${config.maxModelCalls}` +
        (budget.fallbacks ? `, ${budget.fallbacks} failed and used the rules verdict` : '') +
        (budget.skipped ? `, ${budget.skipped} pair(s) past the cap used the rules verdict` : '') +
        '.',
    );
  }
  core.setOutput('count', matches.length);
  core.setOutput(
    'matches',
    JSON.stringify(matches.map((m) => ({
      number: m.candidate.target.number,
      other: m.candidate.other.number,
      verdict: m.verdict.verdict,
      confidence: m.verdict.confidence,
      reason: m.verdict.reason,
    }))),
  );
}

async function loadPool(octokit: Octokit, repo: RepoRef, config: Config, kind: Item['kind']): Promise<Item[]> {
  const t0 = Date.now();
  const pool = await fetchOpen(octokit, repo, kind, config.maxItems);
  core.info(`Fetched ${pool.length} open ${kind === 'pr' ? 'pull requests' : 'issues'} in ${Date.now() - t0} ms.`);
  if (pool.length >= config.maxItems) {
    core.info(`Reached max-items (${config.maxItems}); older items were not compared.`);
  }
  return pool;
}

async function checkOne(octokit: Octokit, repo: RepoRef, run: Run, kind: Item['kind'], number: number): Promise<Match[]> {
  const { config } = run;
  const [target, pool] = await Promise.all([fetchItem(octokit, repo, kind, number), loadPool(octokit, repo, config, kind)]);
  if (!pool.some((p) => p.number === target.number)) pool.push(target);
  const detector = new Detector(pool, config);

  const shortlist = detector.candidates(target);
  core.startGroup(`#${number}: ${shortlist.length} shortlisted candidate(s)`);
  const matches = await decide(detector, shortlist, config, run.judge, run.budget, log);
  core.endGroup();

  await act(octokit, repo, config, target, matches);
  return matches;
}

/**
 * Scheduled sweep: check open PRs from forks with activity in the last `sweep-minutes`.
 * Scheduled runs get the repo's own token and secrets, so they can comment on fork PRs safely
 * (no PR code is ever checked out). PRs that already carry our comment are skipped.
 */
async function sweepForks(octokit: Octokit, repo: RepoRef, run: Run): Promise<Match[]> {
  const { config } = run;
  const pool = await loadPool(octokit, repo, config, 'pr');
  const cutoff = Date.now() - config.sweepMinutes * 60_000;
  const recent = pool.filter((p) => p.fromFork && p.updatedAt && Date.parse(p.updatedAt) >= cutoff);
  core.info(`Sweep: ${recent.length} PR(s) from forks active in the last ${config.sweepMinutes} min.`);
  const detector = new Detector(pool, config);
  const all: Match[] = [];
  for (const target of recent) {
    if (await findOwnComment(octokit, repo, target.number, MARKER)) {
      core.info(`#${target.number}: already has a Dupe Radar comment; skipped.`);
      continue;
    }
    const shortlist = detector.candidates(target);
    core.startGroup(`#${target.number}: ${shortlist.length} shortlisted candidate(s)`);
    const matches = await decide(detector, shortlist, config, run.judge, run.budget, log);
    core.endGroup();
    await act(octokit, repo, config, target, matches);
    all.push(...matches);
  }
  return all;
}

async function scanBacklog(octokit: Octokit, repo: RepoRef, run: Run): Promise<Match[]> {
  const { config } = run;
  const all: Match[] = [];
  for (const kind of ['pr', 'issue'] as const) {
    const pool = await loadPool(octokit, repo, config, kind);
    const detector = new Detector(pool, config);
    const matches: Match[] = [];
    core.startGroup(`Backlog: ${pool.length} open ${kind === 'pr' ? 'pull requests' : 'issues'}`);
    for (const target of pool) {
      const shortlist = detector.candidates(target);
      if (shortlist.length) matches.push(...(await decide(detector, shortlist, config, run.judge, run.budget, log)));
    }
    core.endGroup();
    all.push(...matches);
    if (config.backlogComment) {
      const byTarget = new Map<number, Match[]>();
      for (const m of matches) byTarget.set(m.candidate.target.number, [...(byTarget.get(m.candidate.target.number) ?? []), m]);
      for (const ms of byTarget.values()) await act(octokit, repo, config, ms[0]!.candidate.target, ms);
    }
  }

  const rows = all.map(({ candidate: c, verdict: v }) => [
    `#${c.target.number}`, `#${c.other.number}`, c.target.kind, `${Math.round(v.confidence * 100)}%`, escapeHtml(`${v.reason} (${v.source})`),
  ]);
  await core.summary
    .addHeading('Dupe Radar backlog scan', 2)
    .addRaw(`${all.length} likely duplicate pair(s) at threshold ${config.threshold}. Newer item first.`, true)
    .addTable([[{ data: 'Newer', header: true }, { data: 'Older', header: true }, { data: 'Kind', header: true }, { data: 'Confidence', header: true }, { data: 'Why', header: true }], ...rows])
    .write();
  return all;
}

async function act(octokit: Octokit, repo: RepoRef, config: Config, target: Item, matches: Match[]): Promise<void> {
  if (!matches.length) return core.info(`#${target.number}: no confident duplicates.`);
  const list = matches.map((m) => `#${m.candidate.other.number} (${Math.round(m.verdict.confidence * 100)}%)`).join(', ');
  if (config.mode === 'dry-run') return core.notice(`[dry-run] #${target.number} looks like a duplicate of ${list}.`);
  if (config.mode === 'comment' || config.mode === 'both') {
    const result = await upsertComment(octokit, repo, target.number, MARKER, renderComment(target, matches, config.ignoreLabel));
    core.info(`#${target.number}: comment ${result} (${list}).`);
  }
  if (config.mode === 'label' || config.mode === 'both') {
    await addLabel(octokit, repo, target.number, config.label);
    core.info(`#${target.number}: labelled "${config.label}".`);
  }
}

run().catch((err: unknown) => core.setFailed(err instanceof Error ? err.message : String(err)));
