import type { getOctokit } from '@actions/github';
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

/** Fetch open PRs or issues, newest first, up to `limit`. */
export async function fetchOpen(octokit: Octokit, repo: RepoRef, kind: Item['kind'], limit: number): Promise<Item[]> {
  const conn = kind === 'pr' ? 'pullRequests' : 'issues';
  const fields = kind === 'pr' ? PR_FIELDS : COMMON;
  const pageSize = kind === 'pr' ? PR_PAGE : ISSUE_PAGE;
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
    const page: Page = await octokit.graphql<Page>(query, {
      owner: repo.owner,
      repo: repo.repo,
      first: Math.min(pageSize, limit - out.length),
      after,
    });
    for (const n of page.repository.items.nodes) if (n) out.push(toItem(kind, n, repo));
    if (!page.repository.items.pageInfo.hasNextPage) break;
    after = page.repository.items.pageInfo.endCursor;
  }
  return out;
}

/** Fetch one PR or issue by number. */
export async function fetchItem(octokit: Octokit, repo: RepoRef, kind: Item['kind'], number: number): Promise<Item> {
  const field = kind === 'pr' ? 'pullRequest' : 'issue';
  const fields = kind === 'pr' ? PR_FIELDS : COMMON;
  const query = `query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) { item: ${field}(number: $number) { ${fields} } }
  }`;
  const res = await octokit.graphql<{ repository: { item: RawNode } }>(query, { owner: repo.owner, repo: repo.repo, number });
  return toItem(kind, res.repository.item, repo);
}

/** Dupe Radar's own comment on an item, if it has one. */
export async function findOwnComment(octokit: Octokit, repo: RepoRef, number: number, marker: string) {
  const comments = await octokit.paginate(octokit.rest.issues.listComments, {
    owner: repo.owner, repo: repo.repo, issue_number: number, per_page: 100,
  });
  return comments.find((c) => c.body?.startsWith(marker) && c.user?.type === 'Bot') ?? null;
}

/** Create Dupe Radar's comment on an item, or update it in place if one with `marker` already exists. */
export async function upsertComment(octokit: Octokit, repo: RepoRef, number: number, marker: string, body: string): Promise<'created' | 'updated' | 'unchanged'> {
  const mine = await findOwnComment(octokit, repo, number, marker);
  if (mine) {
    if (mine.body === body) return 'unchanged';
    await octokit.rest.issues.updateComment({ owner: repo.owner, repo: repo.repo, comment_id: mine.id, body });
    return 'updated';
  }
  await octokit.rest.issues.createComment({ owner: repo.owner, repo: repo.repo, issue_number: number, body });
  return 'created';
}

export async function addLabel(octokit: Octokit, repo: RepoRef, number: number, label: string): Promise<void> {
  await octokit.rest.issues.addLabels({ owner: repo.owner, repo: repo.repo, issue_number: number, labels: [label] });
}
