import { describe, expect, it } from 'vitest';
import { MARKER } from '../src/comment.js';
import { GitHubRepo, type Octokit } from '../src/github.js';
import { isPermissionError, isTransient } from '../src/errors.js';

const REPO = { owner: 'acme', repo: 'widgets' };

interface C { id: number; body: string; user: { login: string; type: string } }

/** Just enough of Octokit for GitHubRepo: comments, the authenticated user, workflow runs and GraphQL. */
function fakeOctokit(opts: {
  comments?: C[];
  me?: string;
  graphql?: (q: string, v: Record<string, unknown>) => unknown;
  runs?: { id: number; run_started_at: string }[];
  current?: { id: number; workflow_id: number; run_started_at: string };
}) {
  let comments = [...(opts.comments ?? [])];
  let nextId = 100;
  const log: string[] = [];
  const err = (status: number, message: string) => Object.assign(new Error(message), { status });
  const listComments = async () => ({ data: comments });
  const o = {
    paginate: async (fn: () => Promise<{ data: C[] }>) => (await fn()).data,
    graphql: async (q: string, v: Record<string, unknown>) => opts.graphql!(q, v),
    rest: {
      users: {
        getAuthenticated: async () => {
          if (!opts.me) throw err(403, 'Resource not accessible by integration');
          return { data: { login: opts.me } };
        },
      },
      issues: {
        listComments,
        createComment: async ({ body }: { body: string }) => {
          log.push('create');
          comments.push({ id: nextId++, body, user: opts.me ? { login: opts.me, type: 'User' } : { login: 'github-actions[bot]', type: 'Bot' } });
          return { data: {} };
        },
        updateComment: async ({ comment_id, body }: { comment_id: number; body: string }) => {
          log.push(`update:${comment_id}`);
          const c = comments.find((x) => x.id === comment_id);
          if (!c) throw err(404, 'Not Found');
          c.body = body;
          return { data: {} };
        },
        deleteComment: async ({ comment_id }: { comment_id: number }) => {
          log.push(`delete:${comment_id}`);
          if (!comments.some((x) => x.id === comment_id)) throw err(404, 'Not Found');
          comments = comments.filter((x) => x.id !== comment_id);
          return { data: {} };
        },
        addLabels: async () => ({ data: {} }),
      },
      actions: {
        getWorkflowRun: async () => {
          if (!opts.current) throw err(403, 'Resource not accessible by integration');
          return { data: { ...opts.current, created_at: opts.current.run_started_at } };
        },
        listWorkflowRuns: async () => ({ data: { workflow_runs: (opts.runs ?? []).map((r) => ({ ...r, created_at: r.run_started_at })) } }),
      },
    },
  };
  return { octokit: o as unknown as Octokit, log, comments: () => comments };
}

const bot = (id: number, body: string): C => ({ id, body, user: { login: 'github-actions[bot]', type: 'Bot' } });
const human = (id: number, body: string, login = 'mallory'): C => ({ id, body, user: { login, type: 'User' } });

describe('GitHubRepo comments', () => {
  it('creates one comment, then updates it in place', async () => {
    const f = fakeOctokit({});
    const gh = new GitHubRepo(f.octokit, REPO);
    expect(await gh.upsertComment(1, `${MARKER}\na`)).toBe('created');
    expect(await gh.upsertComment(1, `${MARKER}\na`)).toBe('unchanged');
    expect(await gh.upsertComment(1, `${MARKER}\nb`)).toBe('updated');
    expect(f.comments()).toHaveLength(1);
    expect(f.comments()[0]!.body).toBe(`${MARKER}\nb`);
  });

  it('cleans up duplicates left by two racing runs, keeping the oldest', async () => {
    const f = fakeOctokit({ comments: [bot(1, `${MARKER}\nx`), bot(2, `${MARKER}\nx`)] });
    const gh = new GitHubRepo(f.octokit, REPO);
    expect(await gh.upsertComment(5, `${MARKER}\nx`)).toBe('unchanged');
    expect(f.comments().map((c) => c.id)).toEqual([1]);
  });

  it('ignores a marker comment posted by someone else, so nobody can silence or hijack it', async () => {
    const f = fakeOctokit({ comments: [human(1, `${MARKER}\nfake`)] });
    const gh = new GitHubRepo(f.octokit, REPO);
    expect(await gh.findOwnComment(5)).toBeNull();
    expect(await gh.upsertComment(5, `${MARKER}\nreal`)).toBe('created');
    expect(f.comments().map((c) => c.body)).toEqual([`${MARKER}\nfake`, `${MARKER}\nreal`]);
  });

  it('with a personal access token, recognises its own comments by login', async () => {
    const f = fakeOctokit({ me: 'Maintainer', comments: [human(1, `${MARKER}\nmine`, 'maintainer'), bot(2, `${MARKER}\nother bot`)] });
    const gh = new GitHubRepo(f.octokit, REPO);
    expect((await gh.findOwnComment(5))?.id).toBe(1);
  });

  it('re-creates the comment if it was deleted between reading and updating', async () => {
    const f = fakeOctokit({ comments: [bot(1, `${MARKER}\nold`)] });
    const gh = new GitHubRepo(f.octokit, REPO);
    // Someone deletes our comment after we listed it: updating it then returns 404.
    (f.octokit.rest.issues as { updateComment: unknown }).updateComment = async () => {
      await f.octokit.rest.issues.deleteComment({ comment_id: 1 } as never);
      throw Object.assign(new Error('Not Found'), { status: 404 });
    };
    expect(await gh.upsertComment(5, `${MARKER}\nnew`)).toBe('created');
    expect(f.comments().map((c) => c.body)).toEqual([`${MARKER}\nnew`]);
  });

  it('a transient failure looking up the token owner is not mistaken for "not a PAT"', async () => {
    const f = fakeOctokit({ comments: [] });
    (f.octokit.rest.users as { getAuthenticated: unknown }).getAuthenticated = async () => {
      throw Object.assign(new Error('Server Error'), { status: 502 });
    };
    const gh = new GitHubRepo(f.octokit, REPO);
    await expect(gh.findOwnComment(5)).rejects.toThrow(/Server Error/);
  });
});

describe('GitHubRepo reads', () => {
  const node = (n: number) => ({ number: n, title: `t${n}`, body: '', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', closedAt: null, author: { login: 'a' } });

  it('shrinks the page size when GitHub times out on a heavy query', async () => {
    const sizes: number[] = [];
    const f = fakeOctokit({
      graphql: (_q, v) => {
        sizes.push(v.first as number);
        if ((v.first as number) > 20) throw new Error('Something went wrong while executing your query. This may be the result of a timeout.');
        return { repository: { items: { nodes: [node(1), node(2)], pageInfo: { hasNextPage: false, endCursor: null } } } };
      },
    });
    const items = await new GitHubRepo(f.octokit, REPO).fetchOpen('pr', 1000);
    expect(items.map((i) => i.number)).toEqual([1, 2]);
    expect(sizes).toEqual([50, 25, 13]);
  });

  it('gives up on errors that are not temporary', async () => {
    const f = fakeOctokit({ graphql: () => { throw Object.assign(new Error('Bad credentials'), { status: 401 }); } });
    await expect(new GitHubRepo(f.octokit, REPO).fetchOpen('issue', 10)).rejects.toThrow(/Bad credentials/);
  });

  it('returns null for an item that no longer exists', async () => {
    const f = fakeOctokit({ graphql: () => { throw new Error("Could not resolve to an Issue with the number of 5."); } });
    expect(await new GitHubRepo(f.octokit, REPO).fetchItem('issue', 5)).toBeNull();
    const g = fakeOctokit({ graphql: () => ({ repository: { item: null } }) });
    expect(await new GitHubRepo(g.octokit, REPO).fetchItem('pr', 5)).toBeNull();
  });

  it('finds the last successful scheduled run before this one', async () => {
    const f = fakeOctokit({
      current: { id: 9, workflow_id: 3, run_started_at: '2026-12-20T12:00:00Z' },
      runs: [{ id: 9, run_started_at: '2026-12-20T12:00:00Z' }, { id: 8, run_started_at: '2026-12-20T09:00:00Z' }],
    });
    expect(await new GitHubRepo(f.octokit, REPO).lastScheduledSuccess(9)).toEqual({ at: Date.parse('2026-12-20T09:00:00Z') });
  });

  it('reports when earlier runs cannot be read (no actions: read)', async () => {
    const r = await new GitHubRepo(fakeOctokit({}).octokit, REPO).lastScheduledSuccess(9);
    expect(r.at).toBeNull();
    expect(r.error).toMatch(/not accessible/);
  });
});

describe('error classification', () => {
  it.each([
    [{ status: 502, message: 'Bad Gateway' }, true],
    [{ status: 429, message: 'Too Many Requests' }, true],
    [{ status: 403, message: 'API rate limit exceeded' }, true],
    [{ status: 403, message: 'Resource not accessible by integration' }, false],
    [{ status: 404, message: 'Not Found' }, false],
    [{ message: 'read ECONNRESET' }, true],
    [{ message: 'Something went wrong while executing your query. This may be the result of a timeout' }, true],
  ])('isTransient(%o) = %s', (e, want) => {
    expect(isTransient(Object.assign(new Error(e.message), e))).toBe(want);
  });

  it('spots permission errors but not rate limits', () => {
    expect(isPermissionError(Object.assign(new Error('Resource not accessible by integration'), { status: 403 }))).toBe(true);
    expect(isPermissionError(Object.assign(new Error('API rate limit exceeded'), { status: 403 }))).toBe(false);
  });
});
