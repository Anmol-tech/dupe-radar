import type { RepoRef } from '../types.js';

/** A maintainer said PR `dup` duplicates PR/issue `original`. */
export interface KeyPair {
  dup: number;
  original: number;
  /** Login of the person who said so. */
  by: string;
  /** A maintainer said so, or the PR's own author closed it as a duplicate. Bots never count. */
  source?: 'maintainer' | 'author';
}

export interface RawComment {
  author: string | null;
  authorAssociation: string;
  body: string;
}

/** Only people with write/triage roles count; drive-by "dupe of #N" comments do not. */
const MAINTAINER_ROLES = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

/**
 * Find "duplicate of #N" statements. Accepts common wordings: "duplicate of #12", "Duplicate of
 * https://github.com/o/r/pull/12", "closing as a dupe of #12", "dup of PR #12", "duplicates #12".
 * Code blocks and quotes are ignored so quoted earlier comments don't count twice.
 */
export function duplicateRefs(body: string, repo: RepoRef): number[] {
  const text = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .split('\n')
    .filter((l) => !/^\s*>/.test(l))
    .join('\n');
  const slug = `${repo.owner}/${repo.repo}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ref = String.raw`(?:(?:PR|pull request|issue)\s+)?(?:#(\d+)|${slug}#(\d+)|https?:\/\/github\.com\/${slug}\/(?:pull|issues)\/(\d+))`;
  // "duplicate of #12", "dupe to #12", "duplicates #12", "closing as a duplicate: #12"; but not "not a duplicate of #12".
  const re = new RegExp(String.raw`(?<!\bnot\s+(?:a\s+)?)\b(?:(?:duplicate|dupe|dup)\s+(?:of|to)|duplicates|duplicate\s*:)\s*:?\s*${ref}`, 'gi');
  const out = new Set<number>();
  for (const m of text.matchAll(re)) {
    const n = Number(m[1] ?? m[2] ?? m[3]);
    if (n > 0) out.add(n);
  }
  return [...out];
}

/**
 * Key pairs stated in the comments of PR `number`: by a maintainer, or by the PR's own author closing it
 * as a duplicate. Bots never count (an AI label would make the benchmark circular).
 */
export function keyPairsFromComments(number: number, comments: RawComment[], repo: RepoRef, prAuthor?: string): KeyPair[] {
  const out: KeyPair[] = [];
  for (const c of comments) {
    if (!c.author || isBot(c.author)) continue;
    const source = MAINTAINER_ROLES.has(c.authorAssociation) ? 'maintainer' : c.author === prAuthor ? 'author' : null;
    if (!source) continue;
    for (const original of duplicateRefs(c.body, repo)) {
      if (original !== number && !out.some((p) => p.original === original)) out.push({ dup: number, original, by: c.author, source });
    }
  }
  return out;
}

/** GitHub Apps end in [bot]; some automation runs on plain accounts, so known names are listed too. */
const BOT_ACCOUNTS = new Set(['clawsweeper', 'roboclaw-bot', 'brewtestbot', 'pytorchmergebot', 'pytorchbot', 'bors', 'rustbot', 'rust-highfive', 'k8s-ci-robot', 'k8s-triage-robot', 'home-assistant']);
export function isBot(login: string): boolean {
  const l = login.toLowerCase();
  return l.endsWith('[bot]') || l.endsWith('-bot') || BOT_ACCOUNTS.has(l);
}
