import type { RepoRef } from '../types.js';

const KEYWORD = String.raw`(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)`;
// A single reference: #12, owner/repo#12, or a github.com issue/PR URL.
const REF = String.raw`(?:(?<slug>[\w.-]+\/[\w.-]+)?#(?<num>\d{1,7})|https?:\/\/github\.com\/(?<urlslug>[\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(?<urlnum>\d{1,7}))`;
const REF_RE = () => new RegExp(String.raw`(?<![\w&/])${REF}\b`, 'gi');
// "Fixes #1", "fixes: #1", and lists like "Fixes #1, #2 and #3".
const CLOSING_RE = () =>
  new RegExp(String.raw`\b${KEYWORD}\s*:?\s+((?:${REF}(?:\s*(?:,|and|&)\s*)?)+)`, 'gi');

function sameRepo(slug: string | undefined, repo?: RepoRef): boolean {
  if (!slug) return true; // bare #N always refers to this repo
  if (!repo) return false;
  return slug.toLowerCase() === `${repo.owner}/${repo.repo}`.toLowerCase();
}

function refsIn(text: string, repo?: RepoRef): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(REF_RE())) {
    const g = m.groups ?? {};
    const slug = g.num !== undefined ? g.slug : g.urlslug;
    const num = Number(g.num ?? g.urlnum);
    if (sameRepo(slug, repo) && num > 0) out.push(num);
  }
  return out;
}

/** Strip code blocks, inline code and HTML comments so templates and examples don't create links. */
export function stripNonProse(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ')
    .replace(/`[^`\n]*`/g, ' ');
}

/** Issue/PR numbers this text closes (closing keywords) and every same-repo number it mentions. */
export function extractRefs(text: string, repo?: RepoRef): { closing: number[]; mentions: number[] } {
  const prose = stripNonProse(text);
  const closing = new Set<number>();
  for (const m of prose.matchAll(CLOSING_RE())) {
    for (const n of refsIn(m[1] ?? '', repo)) closing.add(n);
  }
  const mentions = new Set(refsIn(prose, repo));
  return { closing: [...closing].sort((a, b) => a - b), mentions: [...mentions].sort((a, b) => a - b) };
}
