import * as core from '@actions/core';
import * as github from '@actions/github';
import { renderComment, MARKER } from './comment.js';
import { type Config, parseConfig } from './config.js';
import { type Octokit, addLabel, fetchItem, fetchOpen, upsertComment } from './github.js';
import { Detector } from './rules/detector.js';
import type { Item, Match, RepoRef } from './types.js';

const PR_EVENTS = new Set(['pull_request', 'pull_request_target']);
const ITEM_ACTIONS = new Set(['opened', 'reopened', 'edited', 'synchronize', 'ready_for_review']);
const BACKLOG_EVENTS = new Set(['schedule', 'workflow_dispatch']);

async function run(): Promise<void> {
  const config = parseConfig((name) => core.getInput(name));
  if (config.provider !== 'none') {
    core.warning(`Provider "${config.provider}" is not available yet in this version; running rules-only.`);
  }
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
    matches = await checkOne(octokit, repo, config, kind, raw.number as number);
  } else if (BACKLOG_EVENTS.has(eventName)) {
    matches = await scanBacklog(octokit, repo, config);
  } else {
    core.warning(`dejaview does not handle "${eventName}" events. Use pull_request_target, issues, schedule or workflow_dispatch.`);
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

async function checkOne(octokit: Octokit, repo: RepoRef, config: Config, kind: Item['kind'], number: number): Promise<Match[]> {
  const [target, pool] = await Promise.all([fetchItem(octokit, repo, kind, number), loadPool(octokit, repo, config, kind)]);
  if (!pool.some((p) => p.number === target.number)) pool.push(target);
  const detector = new Detector(pool, config);

  const shortlist = detector.candidates(target);
  core.startGroup(`Shortlist for #${number}: ${shortlist.length} candidate(s)`);
  for (const c of shortlist) {
    const v = detector.rulesVerdict(c);
    core.info(`#${c.other.number}  score=${c.score.toFixed(3)}  ${v.verdict}  ${v.reason}`);
  }
  core.endGroup();

  const matches = detector.detect(target);
  await act(octokit, repo, config, target, matches);
  return matches;
}

async function scanBacklog(octokit: Octokit, repo: RepoRef, config: Config): Promise<Match[]> {
  const all: Match[] = [];
  for (const kind of ['pr', 'issue'] as const) {
    const pool = await loadPool(octokit, repo, config, kind);
    const matches = new Detector(pool, config).scanAll();
    all.push(...matches);
    if (config.backlogComment) {
      const byTarget = new Map<number, Match[]>();
      for (const m of matches) byTarget.set(m.candidate.target.number, [...(byTarget.get(m.candidate.target.number) ?? []), m]);
      for (const ms of byTarget.values()) await act(octokit, repo, config, ms[0]!.candidate.target, ms);
    }
  }

  const rows = all.map(({ candidate: c, verdict: v }) => [
    `#${c.target.number}`, `#${c.other.number}`, c.target.kind, `${Math.round(v.confidence * 100)}%`, v.reason,
  ]);
  await core.summary
    .addHeading('dejaview backlog scan', 2)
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
