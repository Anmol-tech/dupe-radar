import { renderComment } from './comment.js';
import { type Config, parseConfig } from './config.js';
import { Budget, decide } from './decide.js';
import { WRITE_PERMISSION_HINT, isPermissionError, isTransient, rewrap } from './errors.js';
import type { RepoApi } from './github.js';
import type { Judge } from './providers/types.js';
import { Detector, isSkippedAuthor } from './rules/detector.js';
import type { Item, Match, RepoRef } from './types.js';

const PR_EVENTS = new Set(['pull_request', 'pull_request_target']);
const ITEM_ACTIONS = new Set(['opened', 'reopened', 'edited', 'synchronize', 'ready_for_review']);
const BACKLOG_EVENTS = new Set(['schedule', 'workflow_dispatch']);

/** The scheduled sweep never looks further back than this, however long ago the last successful sweep was. */
export const MAX_SWEEP_LOOKBACK_MIN = 7 * 24 * 60;
/** Overlap with the previous sweep's window, for clock skew and items updated while it ran. */
export const SWEEP_OVERLAP_MIN = 5;

/** Everything a run talks to; main.ts wires the real ones, tests pass fakes. */
export interface Io {
  info(msg: string): void;
  warning(msg: string): void;
  notice(msg: string): void;
  startGroup(name: string): void;
  endGroup(): void;
  setOutput(name: string, value: string | number): void;
  /** Write a table to the job summary. */
  summary(title: string, intro: string, header: string[], rows: string[][]): Promise<void>;
}

export interface Env {
  eventName: string;
  /** The webhook payload (untyped JSON from GitHub). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  payload: Record<string, any>;
  repo: RepoRef;
  runId: number;
}

export interface Deps {
  input(name: string): string;
  env: Env;
  io: Io;
  api: RepoApi;
  createJudge(config: Config): Judge | null;
  now?: () => number;
  /** Called with the API key as soon as it is known, so logs mask it. */
  secret?: (value: string) => void;
}

interface Ctx {
  config: Config;
  api: RepoApi;
  io: Io;
  judge: Judge | null;
  budget: Budget;
  log: { info(m: string): void; warning(m: string): void };
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * One action run. Cheap checks on the event payload come first, before the model is set up or GitHub
 * is called, so runs that have nothing to do (bots, forks on `pull_request`, ignored items) finish
 * quietly even where GitHub withholds secrets and write access.
 */
export async function runAction(deps: Deps): Promise<Match[]> {
  const { env, io, api } = deps;
  const config = parseConfig(deps.input);
  if (config.apiKey) deps.secret?.(config.apiKey);
  const now = deps.now ?? Date.now;

  let route: (ctx: Ctx) => Promise<Match[]>;
  if (PR_EVENTS.has(env.eventName) || env.eventName === 'issues') {
    const kind: Item['kind'] = env.eventName === 'issues' ? 'issue' : 'pr';
    const skip = skipReason(env, kind, config);
    if (skip) {
      io.info(skip);
      return finish(io, []);
    }
    const number = (kind === 'pr' ? env.payload.pull_request : env.payload.issue).number as number;
    route = (ctx) => checkOne(ctx, kind, number);
  } else if (env.eventName === 'schedule' && config.sweepMinutes > 0) {
    route = (ctx) => sweepForks(ctx, env.runId, now());
  } else if (BACKLOG_EVENTS.has(env.eventName)) {
    route = (ctx) => scanBacklog(ctx);
  } else {
    io.warning(`Dupe Radar does not handle "${env.eventName}" events. Use pull_request, pull_request_target, issues, schedule or workflow_dispatch.`);
    return finish(io, []);
  }

  const judge = deps.createJudge(config);
  const budget = new Budget(judge ? config.maxModelCalls : 0);
  io.info(judge ? `Decision model: ${judge.name} (max ${config.maxModelCalls} calls).` : 'Rules-only mode (no decision model).');
  const ctx: Ctx = { config, api, io, judge, budget, log: { info: io.info, warning: io.warning } };
  const matches = await route(ctx);

  if (judge) {
    io.info(
      `Model calls: ${budget.used}/${config.maxModelCalls}` +
        (budget.fallbacks ? `, ${budget.fallbacks} failed and used the rules verdict` : '') +
        (budget.skipped ? `, ${budget.skipped} pair(s) not sent to the model used the rules verdict` : '') +
        '.',
    );
  }
  return finish(io, matches);
}

/** Why an item event needs no work, read from the payload alone; null when it should be checked. */
export function skipReason(env: Env, kind: Item['kind'], config: Config): string | null {
  const { payload, eventName, repo } = env;
  const raw = kind === 'pr' ? payload.pull_request : payload.issue;
  if (!raw || typeof raw.number !== 'number' || (kind === 'issue' && raw.pull_request)) return 'No PR/issue in the event payload; nothing to do.';
  if (payload.action && !ITEM_ACTIONS.has(payload.action)) return `Ignoring "${payload.action}" event.`;
  if (payload.action === 'edited' && payload.changes && !payload.changes.title && !payload.changes.body) {
    return `#${raw.number}: only fields Dupe Radar does not compare were edited; nothing to do.`;
  }
  if (raw.state !== 'open') return `#${raw.number} is not open; nothing to do.`;
  const author: string = raw.user?.login ?? '';
  if (author && isSkippedAuthor(config.skipAuthors, author)) return `#${raw.number} is by ${author}, who is in skip-authors; nothing to do.`;
  const labels: string[] = (raw.labels ?? []).map((l: { name?: string } | string) => (typeof l === 'string' ? l : (l.name ?? '')));
  if (labels.includes(config.ignoreLabel)) return `#${raw.number} has the "${config.ignoreLabel}" label; nothing to do.`;
  if (eventName === 'pull_request' && raw.head?.repo?.full_name !== `${repo.owner}/${repo.repo}`) {
    // GitHub gives pull_request runs from forks a read-only token and no secrets: leave it to the scheduled sweep.
    return `#${raw.number} comes from a fork; the scheduled sweep will check it.`;
  }
  return null;
}

function finish(io: Io, matches: Match[]): Match[] {
  io.setOutput('count', matches.length);
  io.setOutput(
    'matches',
    JSON.stringify(matches.map((m) => ({
      number: m.candidate.target.number,
      other: m.candidate.other.number,
      verdict: m.verdict.verdict,
      confidence: m.verdict.confidence,
      reason: m.verdict.reason,
    }))),
  );
  return matches;
}

async function loadPool(ctx: Ctx, kind: Item['kind']): Promise<Item[]> {
  const t0 = Date.now();
  const pool = await ctx.api.fetchOpen(kind, ctx.config.maxItems);
  ctx.io.info(`Fetched ${pool.length} open ${kind === 'pr' ? 'pull requests' : 'issues'} in ${Date.now() - t0} ms.`);
  if (pool.length >= ctx.config.maxItems) ctx.io.info(`Reached max-items (${ctx.config.maxItems}); older items were not compared.`);
  return pool;
}

async function judgeOne(ctx: Ctx, detector: Detector, target: Item): Promise<Match[]> {
  const shortlist = detector.candidates(target);
  ctx.io.startGroup(`#${target.number}: ${shortlist.length} shortlisted candidate(s)`);
  try {
    return await decide(detector, shortlist, ctx.config, ctx.judge, ctx.budget, ctx.log);
  } finally {
    ctx.io.endGroup();
  }
}

async function checkOne(ctx: Ctx, kind: Item['kind'], number: number): Promise<Match[]> {
  const target = await ctx.api.fetchItem(kind, number);
  if (!target) {
    ctx.io.info(`#${number} no longer exists (deleted or transferred); nothing to do.`);
    return [];
  }
  const pool = await loadPool(ctx, kind);
  if (!pool.some((p) => p.number === target.number)) pool.push(target);
  const matches = await judgeOne(ctx, new Detector(pool, ctx.config), target);
  await act(ctx, target, matches);
  return matches;
}

/**
 * Scheduled sweep: check open PRs from forks with activity since the last successful sweep (falling back
 * to the last `sweep-minutes` when that can't be read). GitHub often delays scheduled runs, so a fixed
 * window alone would miss PRs. Scheduled runs get the repo's own token and secrets, so they can comment on
 * fork PRs safely (no PR code is ever checked out). PRs that already carry our comment are skipped.
 */
async function sweepForks(ctx: Ctx, runId: number, now: number): Promise<Match[]> {
  const { config, io, api } = ctx;
  const last = await api.lastScheduledSuccess(runId);
  let since: number;
  if (last.at !== null) {
    since = last.at - SWEEP_OVERLAP_MIN * 60_000;
    io.info(`Sweep: checking fork PRs active since the last successful sweep (${new Date(last.at).toISOString()}).`);
  } else {
    since = now - config.sweepMinutes * 60_000;
    if (last.error) {
      io.info(`Sweep: could not read earlier runs (${last.error}); using the last ${config.sweepMinutes} min. Add \`actions: read\` to the workflow's permissions so a delayed schedule never skips a PR.`);
    }
  }
  since = Math.max(since, now - MAX_SWEEP_LOOKBACK_MIN * 60_000);

  const pool = await loadPool(ctx, 'pr');
  const recent = pool.filter((p) => p.fromFork && p.updatedAt && Date.parse(p.updatedAt) >= since);
  io.info(`Sweep: ${recent.length} PR(s) from forks to check.`);
  const detector = new Detector(pool, config);
  return eachItem(ctx, recent, async (target) => {
    if (await api.findOwnComment(target.number)) {
      io.info(`#${target.number}: already has a Dupe Radar comment; skipped.`);
      return [];
    }
    const matches = await judgeOne(ctx, detector, target);
    await act(ctx, target, matches);
    return matches;
  });
}

async function scanBacklog(ctx: Ctx): Promise<Match[]> {
  const { config, io } = ctx;
  const all: Match[] = [];
  for (const kind of ['pr', 'issue'] as const) {
    const pool = await loadPool(ctx, kind);
    const detector = new Detector(pool, config);
    io.startGroup(`Backlog: ${pool.length} open ${kind === 'pr' ? 'pull requests' : 'issues'}`);
    try {
      for (const target of pool) {
        const shortlist = detector.candidates(target);
        if (shortlist.length) all.push(...(await decide(detector, shortlist, config, ctx.judge, ctx.budget, ctx.log)));
      }
    } finally {
      io.endGroup();
    }
  }

  // Summary first, so a failed comment below never loses the scan's results.
  const rows = all.map(({ candidate: c, verdict: v }) => [
    `#${c.target.number}`, `#${c.other.number}`, c.target.kind, `${Math.round(v.confidence * 100)}%`, escapeHtml(`${v.reason} (${v.source})`),
  ]);
  await io.summary(
    'Dupe Radar backlog scan',
    `${all.length} likely duplicate pair(s) (PR threshold ${config.threshold}, issue threshold ${config.issueThreshold}). Newer item first.`,
    ['Newer', 'Older', 'Kind', 'Confidence', 'Why'],
    rows,
  );

  if (config.backlogComment) {
    const byTarget = new Map<string, Match[]>();
    for (const m of all) {
      const key = `${m.candidate.target.kind}:${m.candidate.target.number}`;
      byTarget.set(key, [...(byTarget.get(key) ?? []), m]);
    }
    await eachItem(ctx, [...byTarget.values()], async (ms) => {
      await act(ctx, ms[0]!.candidate.target, ms);
      return [];
    });
  }
  return all;
}

/**
 * Run `fn` for each item, so one item's failure doesn't stop the others:
 * - Problems that hit every item alike (the token lacks a permission, the model key or name is wrong)
 *   stop at once.
 * - Temporary failures (GitHub or network trouble) are retried by failing the run at the end, so the
 *   next sweep covers the same window again.
 * - Anything else is about that one item and would fail again (a locked conversation, a model that
 *   refuses to read it): it is reported as a warning and the run goes on, so it can never stall later sweeps.
 */
async function eachItem<T>(ctx: Ctx, items: T[], fn: (item: T) => Promise<Match[]>): Promise<Match[]> {
  const all: Match[] = [];
  const retry: string[] = [];
  for (const it of items) {
    try {
      all.push(...(await fn(it)));
    } catch (e) {
      if (isPermissionError(e) || (e as { fatal?: boolean }).fatal) throw e;
      const msg = (e as Error).message;
      if (isTransient(e)) retry.push(msg);
      ctx.io.warning(isTransient(e) ? msg : `${msg} (skipped; it would fail again)`);
    }
  }
  if (retry.length) {
    throw new Error(`${retry.length} of ${items.length} item(s) hit a temporary error; the next run will retry them. First error: ${retry[0]}`);
  }
  return all;
}

async function act(ctx: Ctx, target: Item, matches: Match[]): Promise<void> {
  const { config, io, api } = ctx;
  if (!matches.length) return io.info(`#${target.number}: no confident duplicates.`);
  const list = matches.map((m) => `#${m.candidate.other.number} (${Math.round(m.verdict.confidence * 100)}%)`).join(', ');
  if (config.mode === 'dry-run') return io.notice(`[dry-run] #${target.number} looks like a duplicate of ${list}.`);
  try {
    if (config.mode === 'comment' || config.mode === 'both') {
      const result = await api.upsertComment(target.number, renderComment(target, matches, config.ignoreLabel));
      io.info(`#${target.number}: comment ${result} (${list}).`);
    }
    if (config.mode === 'label' || config.mode === 'both') {
      await api.addLabel(target.number, config.label);
      io.info(`#${target.number}: labelled "${config.label}".`);
    }
  } catch (e) {
    if (isPermissionError(e)) throw rewrap(e, `Could not comment on or label #${target.number}: ${(e as Error).message}. ${WRITE_PERMISSION_HINT}`);
    throw rewrap(e, `#${target.number}: ${(e as Error).message}`);
  }
}
