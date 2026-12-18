import { describe, expect, it } from 'vitest';
import { Idf, cleanBody, cosine, globToRegExp, pathFilter, stem, tokenize, weightedJaccard } from '../src/rules/text.js';

describe('tokenize / stem', () => {
  it('collides inflections', () => {
    expect(new Set(['cache', 'cached', 'caching', 'caches'].map(stem)).size).toBe(1);
    expect(stem('running')).toBe('run');
    expect(stem('install')).toBe('install');
  });
  it('drops stopwords, numbers, and conventional-commit noise; splits camelCase', () => {
    expect(tokenize('feat(api): Add retryPolicy to the HTTP client #123')).toEqual(['api', 'retry', 'policy', 'http', 'client']);
  });
});

describe('version tokens', () => {
  it('keeps version-like numbers but still drops plain numbers', () => {
    expect(tokenize('Update failure: requested (2026.12.14)')).toEqual(['failur', 'v2026.12.14']);
    expect(tokenize('Crash on Python 3.11 and v1.2.3, see #123')).toEqual(expect.arrayContaining(['v3.11', 'v1.2.3']));
    expect(tokenize('see #123 and 42 items')).toEqual(['see', 'item']);
  });
  it('does not take a prefix of a longer version', () => {
    expect(tokenize('2026.12.14').filter((t) => t.startsWith('v'))).toEqual(['v2026.12.14']);
  });
});

describe('cleanBody', () => {
  it('strips template noise', () => {
    const body = '## Checklist\n- [x] tests\n<!-- describe -->\nReal text here https://x.y/z\n> quoted';
    expect(cleanBody(body).trim()).toBe('Real text here');
  });
});

describe('similarity', () => {
  it('cosine is 1 for identical and 0 for disjoint', () => {
    const idf = new Idf();
    idf.add(['a', 'b']);
    expect(cosine(['a', 'b'], ['a', 'b'], idf)).toBeCloseTo(1);
    expect(cosine(['a'], ['b'], idf)).toBe(0);
  });

  it('weighted Jaccard discounts files everybody touches', () => {
    const idf = new Idf();
    for (let i = 0; i < 50; i++) idf.add(['src/index.ts', `src/f${i}.ts`]);
    idf.add(['src/index.ts', 'src/rare.ts']);
    idf.add(['src/index.ts', 'src/rare.ts']);
    const common = weightedJaccard(['src/index.ts', 'src/a.ts'], ['src/index.ts', 'src/b.ts'], idf);
    const rare = weightedJaccard(['src/rare.ts', 'src/a.ts'], ['src/rare.ts', 'src/b.ts'], idf);
    expect(common.shared).toEqual(['src/index.ts']);
    expect(rare.score).toBeGreaterThan(common.score * 2);
  });
});

describe('globs', () => {
  it('matches gitignore-style patterns', () => {
    expect(globToRegExp('**/package-lock.json').test('package-lock.json')).toBe(true);
    expect(globToRegExp('**/package-lock.json').test('web/package-lock.json')).toBe(true);
    expect(globToRegExp('CHANGELOG*').test('docs/CHANGELOG.md')).toBe(true);
    expect(globToRegExp('docs/*.md').test('docs/a/b.md')).toBe(false);
    expect(globToRegExp('docs/**').test('docs/a/b.md')).toBe(true);
  });
  it('pathFilter keeps non-ignored paths', () => {
    const keep = pathFilter(['**/*.lock', 'vendor/**']);
    expect(['a.ts', 'Cargo.lock', 'vendor/x.go'].filter(keep)).toEqual(['a.ts']);
  });
});
