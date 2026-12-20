import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Octokit, toItem } from '../github.js';
import type { Item, RepoRef } from '../types.js';
import { type KeyPair, type RawComment, isBot, keyPairsFromComments } from './answerKey.js';

const SEARCH_CAP = 1000; // GitHub search never returns more than 1,000 results per query
/** Split ranges bigger than this so more chunks download in parallel. */
const SPLIT_AT = 400;
const day = (d: Date) => d.toISOString().slice(0, 10);

export interface HistoryLog {
  (msg: string): void;
}

/** JSON file cache under .cache/<owner>__<repo>/, so re-runs cost no API calls. */
export class Cache {
  readonly dir: string;
  constructor(root: string, repo: RepoRef) {
    this.dir = join(root, `${repo.owner}__${repo.repo}`);
    mkdirSync(this.dir, { recursive: true });
  }
  get<T>(name: string): T | undefined {
    const f = join(this.dir, name);
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as T) : undefined;
  }
  set(name: string, value: unknown): void {
    writeFileSync(join(this.dir, name), JSON.stringify(value));
  }
}

async function withRetry<T>(fn: () => Promise<T>, log: HistoryLog): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const msg = (e as Error).message;
      if (attempt >= 3 || !/502|504|timeout|secondary rate|ECONNRESET|abuse/i.test(msg)) throw e;
      log(`  retrying after: ${msg.slice(0, 80)}`);
      await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
    }
  }
}

/** A search query that treats an empty response (seen under load) as a retryable timeout. */
async function searchQuery(octokit: Octokit, query: string, vars: Record<string, unknown>): Promise<SearchPage> {
  const r = await octokit.graphql<SearchPage>(query, vars);
  if (!r?.search) throw new Error('timeout: empty search response');
  return r;
}

const PR_NODE = `... on PullRequest {
  number title body createdAt closedAt mergedAt author { login }
  labels(first: 20) { nodes { name } }
  files(first: 100) { nodes { path } }
}`;

const ISSUE_NODE = `... on Issue {
  number title body createdAt closedAt stateReason author { login }
  labels(first: 20) { nodes { name } }
  closedByPullRequestsReferences(first: 5, includeClosedPrs: true) { nodes { number merged } }
  timelineItems(itemTypes: [MARKED_AS_DUPLICATE_EVENT], last: 3) {
    nodes { ... on MarkedAsDuplicateEvent { actor { login } canonical { ... on Issue { number } } } }
  }
}`;

export type Kind = Item['kind'];
const NAMES: Record<Kind, { search: string; plural: string; items: string; chunk: string; key: string; field: string }> = {
  pr: { search: 'is:pr', plural: 'PRs', items: 'prs', chunk: 'chunk', key: 'key', field: 'pullRequest' },
  issue: { search: 'is:issue', plural: 'issues', items: 'issues', chunk: 'ichunk', key: 'ikey', field: 'issue' },
};

/** Turn a search node into an Item, with the history-only fields the replay scores against. */
function historyItem(kind: Kind, n: any, repo: RepoRef): Item {
  const base = toItem(kind, n, repo);
  if (kind === 'pr') return { ...base, mergedAt: n.mergedAt ?? null };
  // An issue closed as completed by a merged PR counts as "resolved on its own" (the issue analogue of a merged PR).
  const fixedBy: number[] = (n.closedByPullRequestsReferences?.nodes ?? []).filter((p: any) => p?.merged).map((p: any) => p.number);
  const resolved = n.stateReason === 'COMPLETED' && fixedBy.length > 0;
  const marked = (n.timelineItems?.nodes ?? []).filter((e: any) => e?.canonical?.number && e.actor?.login && !isBot(e.actor.login)).at(-1);
  return {
    ...base,
    mergedAt: resolved ? n.closedAt : null,
    fixedBy,
    ...(marked && n.stateReason === 'DUPLICATE' ? { markedDuplicateOf: { original: marked.canonical.number, by: marked.actor.login } } : {}),
  };
}

interface SearchPage {
  search: { issueCount: number; pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: any[] };
}

const HOUR = 3_600_000;

/** At most N GitHub requests in flight: fast, but polite to GitHub's secondary rate limits. */
function limiter(n: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= n) await new Promise<void>((r) => queue.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}
const gh = limiter(4);
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+00:00');

/** All PRs created in [from, to] (inclusive days), with files. */
export async function fetchPrsCreated(octokit: Octokit, repo: RepoRef, from: Date, to: Date, cache: Cache, log: HistoryLog): Promise<Item[]> {
  return fetchCreated('pr', octokit, repo, from, to, cache, log);
}

/** All PRs or issues created in [from, to] (inclusive days). */
export async function fetchCreated(kind: Kind, octokit: Octokit, repo: RepoRef, from: Date, to: Date, cache: Cache, log: HistoryLog): Promise<Item[]> {
  const N = NAMES[kind];
  const start = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  const end = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate()) + 24 * HOUR;
  const name = `${N.items}-${day(from)}_${day(to)}.json`;
  const cached = cache.get<Item[]>(name);
  if (cached) {
    log(`${N.plural} ${day(from)}..${day(to)}: ${cached.length} (cached)`);
    return cached;
  }
  const all = dedupe(await fetchRange(kind, octokit, repo, start, end, cache, log));
  cache.set(name, all);
  log(`${N.plural} ${day(from)}..${day(to)}: ${all.length}`);
  return all;
}

/**
 * PRs created in [start, end). GitHub search returns at most 1,000 results, so a range with more is
 * split in two at an hour boundary until each half fits. Each finished chunk is cached on its own.
 */
async function fetchRange(kind: Kind, octokit: Octokit, repo: RepoRef, start: number, end: number, cache: Cache, log: HistoryLog): Promise<Item[]> {
  const N = NAMES[kind];
  const name = `${N.chunk}-${iso(start)}_${iso(end)}.json`.replace(/[:+]/g, '');
  const cached = cache.get<Item[]>(name);
  if (cached) return cached;
  const q = `repo:${repo.owner}/${repo.repo} ${N.search} created:${iso(start)}..${iso(end - 1000)}`;
  const count = await gh(() =>
    withRetry(
      () => searchQuery(octokit, `query($q: String!) { search(query: $q, type: ISSUE, first: 1) { issueCount pageInfo { hasNextPage endCursor } nodes { __typename } } }`, { q }),
      log,
    ),
  );
  const total = count.search.issueCount;
  if (total > SPLIT_AT) {
    const mid = start + Math.max(1, Math.round((end - start) / 2 / HOUR)) * HOUR;
    if ((mid >= end || end - start <= HOUR) && total > SEARCH_CAP) throw new Error(`More than ${SEARCH_CAP} ${N.plural} created within one hour at ${iso(start)}; cannot split further.`);
  }
  if (total > SPLIT_AT && end - start > HOUR) {
    const mid = start + Math.max(1, Math.round((end - start) / 2 / HOUR)) * HOUR;
    // Both halves in parallel; the limiter caps requests in flight.
    const [l, r] = await Promise.all([fetchRange(kind, octokit, repo, start, mid, cache, log), fetchRange(kind, octokit, repo, mid, end, cache, log)]);
    return [...l, ...r];
  }

  const items: Item[] = [];
  let after: string | null = null;
  let pageSize = 50;
  for (;;) {
    let page: SearchPage;
    try {
      page = await gh(() =>
        withRetry(
          () => searchQuery(octokit, 
            `query($q: String!, $first: Int!, $after: String) { search(query: $q, type: ISSUE, first: $first, after: $after) { issueCount pageInfo { hasNextPage endCursor } nodes { ${kind === 'pr' ? PR_NODE : ISSUE_NODE} } } }`,
            { q, first: pageSize, after },
          ),
          log,
        ),
      );
    } catch (e) {
      if (pageSize > 5) {
        pageSize = Math.max(5, Math.floor(pageSize / 2)); // big PRs can make a page time out
        continue;
      }
      throw e;
    }
    for (const n of page.search.nodes) {
      if (n?.number) items.push(historyItem(kind, n, repo));
    }
    if (!page.search.pageInfo.hasNextPage) break;
    after = page.search.pageInfo.endCursor;
  }
  log(`  ${iso(start).slice(0, 13)}h..${iso(end).slice(0, 13)}h: ${items.length} ${N.plural}`);
  cache.set(name, items);
  return items;
}

function dedupe(items: Item[]): Item[] {
  return [...new Map(items.map((i) => [i.number, i])).values()];
}

/** Number of closed PRs whose text or comments mention "duplicate of" (to check rough counts by hand). */
export async function countDuplicateMentions(octokit: Octokit, repo: RepoRef): Promise<number> {
  const res = await searchQuery(octokit, 
    `query($q: String!) { search(query: $q, type: ISSUE, first: 1) { issueCount pageInfo { hasNextPage endCursor } nodes { __typename } } }`,
    { q: `repo:${repo.owner}/${repo.repo} is:pr is:closed "duplicate of"` },
  );
  return res.search.issueCount;
}

/**
 * Answer key: PRs created in [from, to] whose comments contain "duplicate of", then the maintainer
 * comments themselves (search also matches PR descriptions and non-maintainers, so we re-check).
 */
export async function fetchAnswerKey(octokit: Octokit, repo: RepoRef, from: Date, to: Date, cache: Cache, log: HistoryLog, kind: Kind = 'pr'): Promise<KeyPair[]> {
  const N = NAMES[kind];
  const name = `${N.key}-${day(from)}_${day(to)}.json`;
  const cached = cache.get<KeyPair[]>(name);
  if (cached) {
    log(`Answer key ${day(from)}..${day(to)}: ${cached.length} pairs (cached)`);
    return cached;
  }
  const numbers: number[] = [];
  // One query per day and phrase: busy repos exceed search's 1,000-result cap over longer ranges.
  const days: string[] = [];
  for (let d = new Date(from); d <= to; d = new Date(d.getTime() + 86_400_000)) days.push(day(d));
  const jobs = ['"duplicate of"', '"dupe of"', '"duplicate to"', '"as a duplicate"'].flatMap((p) => days.map((d) => [p, d] as const));
  await Promise.all(
    jobs.map(async ([phrase, date]) => {
      let after: string | null = null;
      const q = `repo:${repo.owner}/${repo.repo} ${N.search} ${phrase} created:${date}`;
      for (;;) {
        const page: SearchPage = await gh(() =>
          withRetry(
            () => searchQuery(octokit, 
              `query($q: String!, $after: String) { search(query: $q, type: ISSUE, first: 100, after: $after) { issueCount pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { number } ... on Issue { number } } } }`,
              { q, after },
            ),
            log,
          ),
        );
        if (page.search.issueCount > SEARCH_CAP) log(`  warning: ${page.search.issueCount} hits for ${phrase} on ${date}; only the first ${SEARCH_CAP} are used.`);
        for (const n of page.search.nodes) if (n?.number) numbers.push(n.number);
        if (!page.search.pageInfo.hasNextPage) break;
        after = page.search.pageInfo.endCursor;
      }
    }),
  );
  const unique = [...new Set(numbers)];
  log(`Answer key: ${unique.length} ${N.plural} mention a duplicate; reading their comments`);

  const key: KeyPair[] = [];
  const batches: number[][] = [];
  for (let i = 0; i < unique.length; i += 20) batches.push(unique.slice(i, i + 20));
  await Promise.all(
    batches.map(async (batch) => {
      const fields = batch
        .map((n) => `p${n}: ${N.field}(number: ${n}) { author { login } comments(last: 50) { nodes { author { login } authorAssociation body } } }`)
        .join('\n');
      const res = await gh(() =>
        withRetry(
          () => octokit.graphql<{ repository: Record<string, { author: { login: string } | null; comments: { nodes: { author: { login: string } | null; authorAssociation: string; body: string }[] } } | null> }>(
            `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${fields} } }`,
            { owner: repo.owner, repo: repo.repo },
          ),
          log,
        ),
      );
      for (const n of batch) {
        const pr = res.repository[`p${n}`];
        if (!pr) continue;
        const comments: RawComment[] = pr.comments.nodes.map((c) => ({ author: c.author?.login ?? null, authorAssociation: c.authorAssociation, body: c.body }));
        key.push(...keyPairsFromComments(n, comments, repo, pr.author?.login));
      }
    }),
  );
  key.sort((a, b) => a.dup - b.dup || a.original - b.original);
  const byAuthor = key.filter((k) => k.source === 'author').length;
  log(`Answer key ${day(from)}..${day(to)}: ${key.length} human-confirmed pairs (${key.length - byAuthor} by maintainers, ${byAuthor} by the item's own author)`);
  cache.set(name, key);
  return key;
}
