import { stripNonProse } from './links.js';

// Generic English plus words that carry no meaning in PR/issue titles.
const STOP = new Set(
  `a an the and or but if then else of to in on at by for with from into onto over under as is are was were be been being
   it its this that these those there here we you i me my our your their they them he she his her not no do does did done
   can could should would will shall may might must just also so very too than via per when where which who what why how
   all any some each more most other such only own same up down out off again further once about after before while
   pr issue please pull request feat fix fixes fixed chore refactor docs doc test tests ci build perf style wip draft
   bug feature update updates updated add adds added make use using used uses support new`.split(/\s+/).filter(Boolean),
);

/** Very light stemmer: enough to make "adds"/"added"/"adding"/"add" collide. */
export function stem(w: string): string {
  if (w.length <= 3) return w;
  let s = w;
  if (/(ies|ied)$/.test(s)) s = `${s.slice(0, -3)}y`;
  else if (/(ing|ed)$/.test(s) && s.replace(/(ing|ed)$/, '').length >= 3) {
    s = s.replace(/(ing|ed)$/, '');
    if (/([^aeiouls])\1$/.test(s)) s = s.slice(0, -1); // running -> run, but keeps "install"
  } else if (/(s|x|z|ch|sh)es$/.test(s)) s = s.slice(0, -2);
  else if (/[^su]s$/.test(s)) s = s.slice(0, -1);
  // Drop a final silent e so "cache"/"cached"/"caching" all become "cach".
  if (s.length > 4 && s.endsWith('e')) s = s.slice(0, -1);
  return s;
}

/** Lowercase word tokens: splits camelCase and snake/kebab/path separators, drops stopwords and numbers. */
export function tokenize(text: string): string[] {
  // Version-like numbers ("2026.12.14", "v1.2.3", "3.11") are kept as single tokens: reports about
  // different versions must not look identical. Plain numbers (issue refs, counts) are still dropped.
  const versions = [...text.matchAll(/(?<![\w.])v?(\d+(?:\.\d+){1,3})(?![\w.]*\d)/gi)].map((m) => `v${m[1]}`);
  const words = text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !/^\d+$/.test(w) && !STOP.has(w));
  return [...words.map(stem).filter((w) => !STOP.has(w)), ...versions];
}

/** Remove PR-template noise from a body: HTML comments, code, checklists, headings, URLs, images. */
export function cleanBody(body: string): string {
  return stripNonProse(body)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .split('\n')
    .filter((l) => !/^\s*(#{1,6}\s|[-*]\s*\[[ xX]\]|>\s)/.test(l))
    .join('\n')
    .slice(0, 4000);
}

/** Document frequencies across a corpus, for IDF weighting. */
export class Idf {
  private df = new Map<string, number>();
  private n = 0;

  add(terms: Iterable<string>): void {
    this.n++;
    for (const t of new Set(terms)) this.df.set(t, (this.df.get(t) ?? 0) + 1);
  }

  /** Smoothed IDF: rare terms ≈ log(N), terms in every document ≈ small but positive. */
  weight(t: string): number {
    const df = this.df.get(t) ?? 0;
    return Math.log(1 + (this.n + 1) / (df + 1));
  }

  get size(): number {
    return this.n;
  }
}

export interface Vec {
  w: Map<string, number>;
  norm: number;
}

/** Sublinear TF-IDF vector, precomputed once per document. */
export function tfidf(tokens: string[], idf: Idf): Vec {
  const w = new Map<string, number>();
  for (const t of tokens) w.set(t, (w.get(t) ?? 0) + 1);
  for (const [t, c] of w) w.set(t, (1 + Math.log(c)) * idf.weight(t));
  return { w, norm: Math.hypot(...w.values()) };
}

export function cosVec(a: Vec, b: Vec): number {
  if (!a.norm || !b.norm) return 0;
  const [small, big] = a.w.size <= b.w.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [t, x] of small.w) dot += x * (big.w.get(t) ?? 0);
  return Math.min(1, dot / (a.norm * b.norm));
}

/** TF-IDF cosine similarity of two token lists. */
export function cosine(a: string[], b: string[], idf: Idf): number {
  return cosVec(tfidf(a, idf), tfidf(b, idf));
}

/**
 * IDF-weighted Jaccard over sets: shared rare elements count a lot, shared common ones barely.
 * This is what keeps "both touched src/index.ts" from flagging half the repo.
 */
export function weightedJaccard(
  a: string[],
  b: string[],
  idf: Idf,
): { score: number; containment: number; shared: string[]; union: number } {
  const sa = new Set(a);
  const sb = new Set(b);
  if (!sa.size || !sb.size) return { score: 0, containment: 0, shared: [], union: sa.size + sb.size };
  let inter = 0;
  let union = 0;
  let wa = 0;
  let wb = 0;
  const shared: string[] = [];
  const all = new Set([...sa, ...sb]);
  for (const x of all) {
    const w = idf.weight(x);
    union += w;
    if (sa.has(x)) wa += w;
    if (sb.has(x)) wb += w;
    if (sa.has(x) && sb.has(x)) {
      inter += w;
      shared.push(x);
    }
  }
  return {
    score: union ? inter / union : 0,
    // Weighted share of the smaller change that the other one also touches.
    containment: Math.min(wa, wb) ? inter / Math.min(wa, wb) : 0,
    shared,
    union: all.size,
  };
}

/** Convert a glob (gitignore-ish: *, **, ?) to a RegExp. Patterns without "/" match the basename anywhere. */
export function globToRegExp(glob: string): RegExp {
  let g = glob.trim().replace(/^\.\//, '');
  if (!g.includes('/')) g = `**/${g}`;
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === '*') {
      if (g[i + 1] === '*') {
        const slash = g[i + 2] === '/';
        re += slash ? '(?:.*/)?' : '.*';
        i += slash ? 2 : 1;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function pathFilter(globs: string[]): (path: string) => boolean {
  const res = globs.map(globToRegExp);
  return (p) => !res.some((r) => r.test(p));
}
