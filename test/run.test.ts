import { describe, expect, it } from 'vitest';
import { MARKER } from '../src/comment.js';
import { type Config, defaultConfig } from '../src/config.js';
import { Budget, MODEL_FAILURE_LIMIT, RULES_ONLY_THRESHOLD, decide } from '../src/decide.js';
import type { RepoApi } from '../src/github.js';
import { MockJudge } from '../src/providers/index.js';
import { type Judge, ProviderError } from '../src/providers/types.js';
import { Detector } from '../src/rules/detector.js';
import { type Deps, type Env, MAX_SWEEP_LOOKBACK_MIN, runAction } from '../src/run.js';
import type { Candidate, Item } from '../src/types.js';
import { item } from './helpers.js';

const REPO = { owner: 'acme', repo: 'widgets' };
const NOW = Date.parse('2026-12-20T12:00:00Z');
const min = (n: number) => new Date(NOW - n * 60_000).toISOString();

/** In-memory GitHub: open items, comments and labels, plus switches to make calls fail. */
class FakeRepo implements RepoApi {
  comments = new Map<number, { id: number; body: string }[]>();
  labels = new Map<number, string[]>();
  calls: string[] = [];
  failComment?: (n: number) => Error | undefined;
  lastSuccess: { at: number | null; error?: string } = { at: null };
  private nextId = 1;
  constructor(public items: Item[]) {}
  async fetchOpen(kind: Item['kind'], limit: number) {
    this.calls.push(`fetchOpen:${kind}`);
    return this.items.filter((i) => i.kind === kind).slice(0, limit);
  }
  async fetchItem(kind: Item['kind'], number: number) {
    this.calls.push(`fetchItem:${number}`);
    return this.items.find((i) => i.kind === kind && i.number === number) ?? null;
  }
  async findOwnComment(number: number) {
    return this.comments.get(number)?.[0] ?? null;
  }
  async upsertComment(number: number, body: string) {
    const err = this.failComment?.(number);
    if (err) throw err;
    const list = this.comments.get(number) ?? [];
    if (list[0]) {
      if (list[0].body === body) return 'unchanged' as const;
      list[0].body = body;
      return 'updated' as const;
    }
    this.comments.set(number, [{ id: this.nextId++, body }]);
    return 'created' as const;
  }
  async addLabel(number: number, label: string) {
    this.labels.set(number, [...(this.labels.get(number) ?? []), label]);
  }
  async lastScheduledSuccess() {
    this.calls.push('lastScheduledSuccess');
    return this.lastSuccess;
  }
}

function fakeIo() {
  const lines: string[] = [];
  const outputs: Record<string, string | number> = {};
  return {
    lines,
    outputs,
    io: {
      info: (m: string) => lines.push(m),
      warning: (m: string) => lines.push(`WARN ${m}`),
      notice: (m: string) => lines.push(`NOTICE ${m}`),
      startGroup: () => {},
      endGroup: () => {},
      setOutput: (n: string, v: string | number) => {
        outputs[n] = v;
      },
      summary: async (_t: string, intro: string) => {
        lines.push(`SUMMARY ${intro}`);
      },
    },
  };
}

function deps(api: FakeRepo, env: Partial<Env>, inputs: Record<string, string> = {}, judge?: () => Judge | null) {
  const out = fakeIo();
  let judgeCreated = 0;
  const d: Deps = {
    input: (n) => inputs[n] ?? '',
    env: { eventName: 'issues', payload: {}, repo: REPO, runId: 7, ...env },
    io: out.io,
    api,
    now: () => NOW,
    createJudge: () => {
      judgeCreated++;
      return judge ? judge() : null;
    },
  };
  return { d, ...out, judgeCreated: () => judgeCreated };
}

const dupIssues = () => [
  item({ kind: 'issue', number: 1, title: 'Crash when the config file is empty', body: 'Starting with an empty config.yml crashes on load.' }),
  item({ kind: 'issue', number: 2, title: 'Crash when the config file is empty', body: 'Starting with an empty config.yml crashes on load.' }),
];

const issueEvent = (number: number, extra: Record<string, unknown> = {}) => ({
  eventName: 'issues',
  payload: { action: 'opened', issue: { number, state: 'open', user: { login: 'alice' }, labels: [], ...extra } },
});

const prEvent = (number: number, extra: Record<string, unknown> = {}, fromRepo = 'acme/widgets') => ({
  eventName: 'pull_request',
  payload: { action: 'opened', pull_request: { number, state: 'open', user: { login: 'alice' }, labels: [], head: { repo: { full_name: fromRepo } }, ...extra } },
});

describe('runAction: cheap exits before any secret or API use', () => {
  it('a fork PR on pull_request exits quietly even though the API key secret is missing', async () => {
    const api = new FakeRepo([]);
    const t = deps(api, prEvent(5, {}, 'mallory/widgets'), { provider: 'openrouter-decisions', model: 'm' }, () => {
      throw new Error('Provider "openrouter-decisions" needs an API key');
    });
    await expect(runAction(t.d)).resolves.toEqual([]);
    expect(t.judgeCreated()).toBe(0);
    expect(api.calls).toEqual([]);
    expect(t.lines.join('\n')).toMatch(/comes from a fork; the scheduled sweep will check it/);
  });

  it.each([
    ['a skipped bot author (REST login with [bot])', { user: { login: 'dependabot[bot]' } }, /skip-authors/],
    ['the ignore label', { labels: [{ name: 'not-a-duplicate' }] }, /not-a-duplicate/],
    ['a closed item', { state: 'closed' }, /not open/],
  ])('skips %s without calling GitHub or the model', async (_, extra, why) => {
    const api = new FakeRepo([]);
    const t = deps(api, prEvent(5, extra), { provider: 'mock' });
    await runAction(t.d);
    expect(t.judgeCreated()).toBe(0);
    expect(api.calls).toEqual([]);
    expect(t.lines.join('\n')).toMatch(why);
    expect(t.outputs.count).toBe(0);
  });

  it('ignores edits that touch neither title nor description', async () => {
    const api = new FakeRepo([]);
    const env = prEvent(5);
    const t = deps(api, { ...env, payload: { ...env.payload, action: 'edited', changes: { base: { ref: { from: 'dev' } } } } });
    await runAction(t.d);
    expect(api.calls).toEqual([]);
  });

  it('ignores actions it does not handle, such as labeled', async () => {
    const api = new FakeRepo([]);
    const env = issueEvent(2);
    const t = deps(api, { ...env, payload: { ...env.payload, action: 'labeled' } });
    await runAction(t.d);
    expect(api.calls).toEqual([]);
  });
});

describe('runAction: item events', () => {
  it('comments once on a duplicate issue and leaves it unchanged on the next run', async () => {
    const api = new FakeRepo(dupIssues());
    const first = deps(api, issueEvent(2));
    const m = await runAction(first.d);
    expect(m.map((x) => x.candidate.other.number)).toEqual([1]);
    expect(api.comments.get(2)).toHaveLength(1);
    expect(api.comments.get(2)![0]!.body.startsWith(MARKER)).toBe(true);
    expect(first.outputs.count).toBe(1);

    const again = deps(api, { ...issueEvent(2), payload: { action: 'edited', changes: { body: {} }, issue: { number: 2, state: 'open', user: { login: 'alice' }, labels: [] } } });
    await runAction(again.d);
    expect(api.comments.get(2)).toHaveLength(1);
    expect(again.lines.join('\n')).toMatch(/comment unchanged/);
  });

  it('dry-run never writes', async () => {
    const api = new FakeRepo(dupIssues());
    const t = deps(api, issueEvent(2), { mode: 'dry-run' });
    await runAction(t.d);
    expect(api.comments.size).toBe(0);
    expect(t.lines.join('\n')).toMatch(/NOTICE \[dry-run\] #2 looks like a duplicate of #1/);
  });

  it('label mode labels instead of commenting', async () => {
    const api = new FakeRepo(dupIssues());
    await runAction(deps(api, issueEvent(2), { mode: 'label' }).d);
    expect(api.comments.size).toBe(0);
    expect(api.labels.get(2)).toEqual(['possible-duplicate']);
  });

  it('an item deleted before the run is a quiet no-op', async () => {
    const api = new FakeRepo(dupIssues().slice(0, 1));
    const t = deps(api, issueEvent(2));
    await expect(runAction(t.d)).resolves.toEqual([]);
    expect(t.lines.join('\n')).toMatch(/no longer exists/);
  });

  it('turns a permission error into a clear hint about workflow permissions', async () => {
    const api = new FakeRepo(dupIssues());
    api.failComment = () => Object.assign(new Error('Resource not accessible by integration'), { status: 403 });
    await expect(runAction(deps(api, issueEvent(2)).d)).rejects.toThrow(/permissions: \{ issues: write, pull-requests: write \}/);
  });

  it('a fatal model error (bad key) fails the run', async () => {
    const api = new FakeRepo(dupIssues());
    const judge: Judge = { name: 'x', judge: async () => { throw new ProviderError('x: HTTP 401 bad key', true); } };
    await expect(runAction(deps(api, issueEvent(2), { provider: 'mock' }, () => judge).d)).rejects.toThrow(/401/);
    expect(api.comments.size).toBe(0);
  });

  it('a model outage falls back to rules only, at the rules-only bar', async () => {
    const api = new FakeRepo(dupIssues());
    let calls = 0;
    const judge: Judge = { name: 'flaky', judge: async () => { calls++; throw new ProviderError('flaky: HTTP 503 down'); } };
    const t = deps(api, issueEvent(2), { provider: 'mock' }, () => judge);
    const m = await runAction(t.d);
    // Identical issues score well above 0.85, so the rules alone still flag them.
    expect(m).toHaveLength(1);
    expect(m[0]!.verdict.source).toBe('rules');
    expect(calls).toBe(1);
    expect(t.lines.join('\n')).toMatch(/1 failed and used the rules verdict/);
  });
});

describe('decide: model failures never lower the bar', () => {
  const cfg = (over: Partial<Config> = {}): Config => ({ ...defaultConfig(), threshold: 0.8, issueThreshold: 0.6, ...over });
  const quiet = { info: () => {}, warning: () => {} };
  function shortlist(scores: number[]): { detector: Detector; list: Candidate[] } {
    const items = scores.map((_, i) => item({ kind: 'issue', number: i + 1, title: `Issue ${i + 1}` }));
    const target = item({ kind: 'issue', number: 100, title: 'Target' });
    const detector = new Detector([...items, target], cfg());
    return { detector, list: items.map((other, i) => ({ target, other, signals: [], penalties: [], score: scores[i]! })) };
  }

  it('a pair the model could not judge needs the rules-only bar, not the lower model bar', async () => {
    const { detector, list } = shortlist([0.82, 0.9]);
    const broken: Judge = { name: 'b', judge: async () => { throw new ProviderError('b: HTTP 429'); } };
    const budget = new Budget(10);
    const m = await decide(detector, list, cfg(), broken, budget, quiet);
    expect(m.map((x) => x.candidate.score)).toEqual([0.9]); // 0.82 >= 0.6 (issue bar) but < RULES_ONLY_THRESHOLD
    expect(RULES_ONLY_THRESHOLD).toBe(0.85);
  });

  it('pairs past the call cap also need the rules-only bar', async () => {
    const { detector, list } = shortlist([0.82, 0.9]);
    const budget = new Budget(0);
    const m = await decide(detector, list, cfg(), new MockJudge(), budget, quiet);
    expect(m.map((x) => x.candidate.score)).toEqual([0.9]);
    expect(budget.skipped).toBe(2);
  });

  it(`switches the model off after ${MODEL_FAILURE_LIMIT} failures in a row`, async () => {
    const { detector, list } = shortlist([0.5, 0.5, 0.5, 0.5, 0.5]);
    let calls = 0;
    const broken: Judge = { name: 'b', judge: async () => { calls++; throw new ProviderError('b: timeout'); } };
    const budget = new Budget(10);
    const warnings: string[] = [];
    await decide(detector, list, cfg(), broken, budget, { info: () => {}, warning: (w) => warnings.push(w) });
    expect(calls).toBe(MODEL_FAILURE_LIMIT);
    expect(budget.disabled).toBe(true);
    expect(warnings.at(-1)).toMatch(/using rules only/);
  });

  it('a success resets the failure streak', async () => {
    const { detector, list } = shortlist([0.5, 0.5, 0.5, 0.5]);
    let n = 0;
    const flaky: Judge = {
      name: 'f',
      judge: async () => {
        n++;
        if (n % 2) throw new ProviderError('f: 503');
        return { verdict: 'different', confidence: 0.9, reason: 'x', source: 'model' };
      },
    };
    const budget = new Budget(10);
    await decide(detector, list, cfg(), flaky, budget, quiet);
    expect(n).toBe(4);
    expect(budget.disabled).toBe(false);
  });
});

describe('runAction: scheduled sweep of fork PRs', () => {
  const pr = (number: number, updatedMinAgo: number, fromFork = true) =>
    item({ number, title: `Fix crash when config file is empty (${number})`, body: 'Fixes #99', files: ['src/config/load.ts'], updatedAt: min(updatedMinAgo), fromFork });

  it('covers everything since the last successful sweep, even when GitHub delayed the schedule', async () => {
    const api = new FakeRepo([pr(1, 600, false), pr(2, 180), pr(3, 20)]);
    api.lastSuccess = { at: NOW - 200 * 60_000 }; // cron last succeeded 200 min ago (delayed)
    const t = deps(api, { eventName: 'schedule' });
    await runAction(t.d);
    expect(t.lines.join('\n')).toMatch(/Sweep: 2 PR\(s\) from forks to check/);
    expect([...api.comments.keys()].sort()).toEqual([2, 3]);
  });

  it('falls back to sweep-minutes and says how to fix it when earlier runs cannot be read', async () => {
    const api = new FakeRepo([pr(1, 600, false), pr(2, 180), pr(3, 20)]);
    api.lastSuccess = { at: null, error: 'Resource not accessible by integration' };
    const t = deps(api, { eventName: 'schedule' }, { 'sweep-minutes': '30' });
    await runAction(t.d);
    expect(t.lines.join('\n')).toMatch(/Add `actions: read`/);
    expect([...api.comments.keys()]).toEqual([3]);
  });

  it(`never looks back more than ${MAX_SWEEP_LOOKBACK_MIN / 1440} days`, async () => {
    const api = new FakeRepo([pr(1, 600, false), pr(2, 8 * 1440), pr(3, 20)]);
    api.lastSuccess = { at: NOW - 30 * 1440 * 60_000 };
    await runAction(deps(api, { eventName: 'schedule' }).d);
    expect([...api.comments.keys()]).toEqual([3]);
  });

  it('skips PRs that already have our comment', async () => {
    const api = new FakeRepo([pr(1, 600, false), pr(2, 10)]);
    api.comments.set(2, [{ id: 9, body: `${MARKER}\nold` }]);
    const t = deps(api, { eventName: 'schedule' });
    await runAction(t.d);
    expect(api.comments.get(2)![0]!.body).toBe(`${MARKER}\nold`);
    expect(t.lines.join('\n')).toMatch(/already has a Dupe Radar comment/);
  });

  it('one failing PR does not stop the others, and the run still fails so the window is retried', async () => {
    const api = new FakeRepo([pr(1, 600, false), pr(2, 10), pr(3, 5)]);
    api.failComment = (n) => (n === 2 ? Object.assign(new Error('Server Error'), { status: 502 }) : undefined);
    await expect(runAction(deps(api, { eventName: 'schedule' }).d)).rejects.toThrow(/1 of 2 item\(s\) hit a temporary error/);
    expect([...api.comments.keys()]).toEqual([3]);
  });

  it('a PR that would always fail is skipped with a warning, so it can never stall later sweeps', async () => {
    const api = new FakeRepo([pr(1, 600, false), pr(2, 10), pr(3, 5)]);
    api.failComment = (n) => (n === 2 ? Object.assign(new Error('Unable to create comment because issue is locked.'), { status: 403 }) : undefined);
    const t = deps(api, { eventName: 'schedule' });
    await expect(runAction(t.d)).resolves.toBeDefined();
    expect([...api.comments.keys()]).toEqual([3]);
    expect(t.lines.join('\n')).toMatch(/WARN #2: Unable to create comment because issue is locked\. \(skipped; it would fail again\)/);
  });

  it('a permission error stops the sweep at once', async () => {
    const api = new FakeRepo([pr(1, 600, false), pr(2, 10), pr(3, 5)]);
    let attempts = 0;
    api.failComment = () => {
      attempts++;
      return Object.assign(new Error('Resource not accessible by integration'), { status: 403 });
    };
    await expect(runAction(deps(api, { eventName: 'schedule' }).d)).rejects.toThrow(/permissions/);
    expect(attempts).toBe(1);
  });
});

describe('runAction: backlog scan', () => {
  it('writes a summary and does not comment unless backlog-comment is on', async () => {
    const api = new FakeRepo(dupIssues());
    const t = deps(api, { eventName: 'workflow_dispatch' });
    const m = await runAction(t.d);
    expect(m).toHaveLength(1);
    expect(api.comments.size).toBe(0);
    expect(t.lines.join('\n')).toMatch(/SUMMARY 1 likely duplicate pair/);
  });

  it('comments on each flagged item when backlog-comment is true', async () => {
    const api = new FakeRepo(dupIssues());
    await runAction(deps(api, { eventName: 'workflow_dispatch' }, { 'backlog-comment': 'true' }).d);
    expect([...api.comments.keys()]).toEqual([2]);
  });

  it('a failed comment still leaves the full summary', async () => {
    const api = new FakeRepo([...dupIssues(), ...dupIssues().map((i) => ({ ...i, kind: 'pr' as const, number: i.number + 10 }))]);
    api.failComment = (n) => (n === 12 ? Object.assign(new Error('Server Error'), { status: 502 }) : undefined);
    const t = deps(api, { eventName: 'workflow_dispatch' }, { 'backlog-comment': 'true' });
    await expect(runAction(t.d)).rejects.toThrow(/1 of 2 item\(s\) hit a temporary error/);
    expect(t.lines.join('\n')).toMatch(/SUMMARY 2 likely duplicate pair/);
    expect([...api.comments.keys()]).toEqual([2]);
  });

  it('warns on events it does not handle', async () => {
    const t = deps(new FakeRepo([]), { eventName: 'push' });
    await runAction(t.d);
    expect(t.lines.join('\n')).toMatch(/does not handle "push"/);
  });
});
