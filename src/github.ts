import type { getOctokit } from '@actions/github';
import { MARKER } from './comment.js';
import { isNotFound, isServerTimeout } from './errors.js';
import { extractRefs } from './rules/links.js';
import type { Item, RepoRef } from './types.js';

export type Octokit = ReturnType<typeof getOctokit>;

/** GitHub returns at most 100 files per PR in one GraphQL page; that's plenty for overlap scoring. */
const FILES_PER_PR = 100;
const PR_PAGE = 50;
const ISSUE_PAGE = 100;

interface RawNode {
  number: number;
  title: string;
  body: string | null;
  createdAt: string;
  updatedAt?: string;
  closedAt: string | null;
  isCrossRepository?: boolean;
  author: { login: string } | null;
  labels?: { nodes: { name: string }[] };
  files?: { nodes: { path: string }[] } | null;
}

interface Page {
  repository: {
    items: { nodes: (RawNode | null)[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
  };
}

export function toItem(kind: Item['kind'], n: RawNode, repo: RepoRef): Item {
  const body = n.body ?? '';
  const refs = extractRefs(`${n.title}\n${body}`, repo);
  return {
    kind,
    number: n.number,
    title: n.title,
    body,
    author: n.author?.login ?? 'ghost',
    createdAt: n.createdAt,
    closedAt: n.closedAt,
    files: (n.files?.nodes ?? []).map((f) => f.path),
    closingRefs: refs.closing.filter((x) => x !== n.number),
    mentions: refs.mentions.filter((x) => x !== n.number),
    labels: (n.labels?.nodes ?? []).map((l) => l.name),
    ...(n.updatedAt ? { updatedAt: n.updatedAt } : {}),
    ...(n.isCrossRepository !== undefined ? { fromFork: n.isCrossRepository } : {}),
  };
}

const COMMON = `number title body createdAt updatedAt closedAt author { login } labels(first: 20) { nodes { name } }`;
const PR_FIELDS = `${COMMON} isCrossRepository files(first: ${FILES_PER_PR}) { nodes { path } }`;

/** What a run needs from GitHub. GitHubRepo implements it; the tests use an in-memory fake. */
export interface RepoApi {
  /** Open PRs or issues, newest first, up to `limit`. */
  fetchOpen(kind: Item['kind'], limit: number): Promise<Item[]>;
  /** One PR or issue, or null if it no longer exists (deleted or transferred). */
  fetchItem(kind: Item['kind'], number: number): Promise<Item | null>;
  /** Dupe Radar's own comment on an item, if it has one. */
  findOwnComment(number: number): Promise<{ id: number; body: string } | null>;
  /** Create Dupe Radar's comment, or update it in place; never leaves two of them. */
  upsertComment(number: number, body: string): Promise<'created' | 'updated' | 'unchanged'>;
  addLabel(number: number, label: string): Promise<void>;
  /**
   * When the last successful scheduled run of this workflow started (ms since epoch). `at` is null when there
   * is none yet; `error` is set when it could not be read (e.g. the token lacks `actions: read`).
   */
  lastScheduledSuccess(runId: number): Promise<{ at: number | null; error?: string }>;
}

interface Comment {
  id: number;
  body?: string | null;
  user?: { login?: string; type?: string } | null;
}

/** Smallest GraphQL page we shrink to when GitHub times out on a heavy query. */
const MIN_PAGE = 10;

export class GitHubRepo implements RepoApi {
  private me?: Promise<string | null>;

  constructor(
    private readonly octokit: Octokit,
    readonly repo: RepoRef,
    private readonly log: { info(msg: string): void } = { info: () => {} },
  ) {}

  async fetchOpen(kind: Item['kind'], limit: number): Promise<Item[]> {
    const conn = kind === 'pr' ? 'pullRequests' : 'issues';
    const fields = kind === 'pr' ? PR_FIELDS : COMMON;
    let pageSize = kind === 'pr' ? PR_PAGE : ISSUE_PAGE;
    const query = `query($owner: String!, $repo: String!, $first: Int!, $after: String) {
      repository(owner: $owner, name: $repo) {
        items: ${conn}(states: OPEN, first: $first, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
          nodes { ${fields} }
          pageInfo { hasNextPage endCursor }
        }
      }
    }`;
    const out: Item[] = [];
    let after: string | null = null;
    while (out.length < limit) {
      let page: Page;
      try {
        page = await this.octokit.graphql<Page>(query, {
          owner: this.repo.owner,
          repo: this.repo.repo,
          first: Math.min(pageSize, limit - out.length),
          after,
        });
      } catch (e) {
        // Big pages of PRs with their files can time out on GitHub's side: retry with smaller pages.
        if (isServerTimeout(e) && pageSize > MIN_PAGE) {
          pageSize = Math.max(MIN_PAGE, Math.ceil(pageSize / 2));
          this.log.info(`GitHub query failed (${(e as Error).message.slice(0, 120)}); retrying with ${pageSize} per page.`);
          continue;
        }
        throw e;
      }
      for (const n of page.repository.items.nodes) if (n) out.push(toItem(kind, n, this.repo));
      if (!page.repository.items.pageInfo.hasNextPage) break;
      after = page.repository.items.pageInfo.endCursor;
    }
    return out;
  }

  async fetchItem(kind: Item['kind'], number: number): Promise<Item | null> {
    const field = kind === 'pr' ? 'pullRequest' : 'issue';
    const fields = kind === 'pr' ? PR_FIELDS : COMMON;
    const query = `query($owner: String!, $repo: String!, $number: Int!) {
      repository(owner: $owner, name: $repo) { item: ${field}(number: $number) { ${fields} } }
    }`;
    try {
      const res = await this.octokit.graphql<{ repository: { item: RawNode | null } }>(query, { owner: this.repo.owner, repo: this.repo.repo, number });
      return res.repository.item ? toItem(kind, res.repository.item, this.repo) : null;
    } catch (e) {
      if (isNotFound(e)) return null;
      throw e;
    }
  }

  /** The token's own login for a personal access token; null for GITHUB_TOKEN and GitHub App tokens (they are bots). */
  private login(): Promise<string | null> {
    this.me ??= this.octokit.rest.users.getAuthenticated().then(
      (r) => r.data.login.toLowerCase(),
      (e: unknown) => {
        const status = (e as { status?: number }).status;
        if (status === 401 || status === 403 || status === 404) return null; // GITHUB_TOKEN / App token: no user
        this.me = undefined; // a temporary failure: ask again next time rather than guess
        throw e;
      },
    );
    return this.me;
  }

  /** Our comments on an item, oldest first. Only comments by this token's identity count, so nobody else can fake one. */
  private async ownComments(number: number): Promise<Comment[]> {
    const comments: Comment[] = await this.octokit.paginate(this.octokit.rest.issues.listComments, {
      owner: this.repo.owner,
      repo: this.repo.repo,
      issue_number: number,
      per_page: 100,
    });
    const me = await this.login();
    return comments.filter(
      (c) => c.body?.startsWith(MARKER) && (me ? c.user?.login?.toLowerCase() === me : c.user?.type === 'Bot'),
    );
  }

  async findOwnComment(number: number): Promise<{ id: number; body: string } | null> {
    const [first] = await this.ownComments(number);
    return first ? { id: first.id, body: first.body ?? '' } : null;
  }

  async upsertComment(number: number, body: string): Promise<'created' | 'updated' | 'unchanged'> {
    const [first, ...extra] = await this.ownComments(number);
    await this.deleteAll(extra);
    if (first) {
      if (first.body === body) return 'unchanged';
      try {
        await this.octokit.rest.issues.updateComment({ owner: this.repo.owner, repo: this.repo.repo, comment_id: first.id, body });
        return 'updated';
      } catch (e) {
        if (!isNotFound(e)) throw e; // deleted meanwhile: post a new one
      }
    }
    await this.octokit.rest.issues.createComment({ owner: this.repo.owner, repo: this.repo.repo, issue_number: number, body });
    // Two runs for the same item can race (e.g. "opened" then "edited" a second later): keep the oldest comment.
    const [, ...raced] = await this.ownComments(number);
    await this.deleteAll(raced);
    return 'created';
  }

  private async deleteAll(comments: Comment[]): Promise<void> {
    for (const c of comments) {
      try {
        await this.octokit.rest.issues.deleteComment({ owner: this.repo.owner, repo: this.repo.repo, comment_id: c.id });
        this.log.info(`Removed a duplicate Dupe Radar comment (${c.id}).`);
      } catch (e) {
        if (!isNotFound(e)) throw e; // the other run already removed it
      }
    }
  }

  async addLabel(number: number, label: string): Promise<void> {
    await this.octokit.rest.issues.addLabels({ owner: this.repo.owner, repo: this.repo.repo, issue_number: number, labels: [label] });
  }

  async lastScheduledSuccess(runId: number): Promise<{ at: number | null; error?: string }> {
    try {
      const { owner, repo } = this.repo;
      const { data: current } = await this.octokit.rest.actions.getWorkflowRun({ owner, repo, run_id: runId });
      const started = (r: { run_started_at?: string | null; created_at: string }) => Date.parse(r.run_started_at ?? r.created_at);
      const { data } = await this.octokit.rest.actions.listWorkflowRuns({
        owner,
        repo,
        workflow_id: current.workflow_id,
        event: 'schedule',
        status: 'success',
        per_page: 10,
      });
      const prev = data.workflow_runs.find((r) => r.id !== runId && started(r) < started(current));
      return { at: prev ? started(prev) : null };
    } catch (e) {
      return { at: null, error: (e as Error).message.slice(0, 160) };
    }
  }
}
