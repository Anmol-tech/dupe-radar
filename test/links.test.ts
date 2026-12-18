import { describe, expect, it } from 'vitest';
import { extractRefs } from '../src/rules/links.js';

const repo = { owner: 'acme', repo: 'widgets' };

describe('extractRefs', () => {
  it('finds closing keywords in every GitHub form', () => {
    const r = extractRefs('Fixes #12. closes acme/widgets#13\nResolved: https://github.com/acme/widgets/issues/14', repo);
    expect(r.closing).toEqual([12, 13, 14]);
  });

  it('handles lists after one keyword', () => {
    expect(extractRefs('Fixes #1, #2 and #3', repo).closing).toEqual([1, 2, 3]);
  });

  it('ignores other repos for closing and mentions', () => {
    const r = extractRefs('Fixes other/repo#5, see https://github.com/other/repo/pull/6', repo);
    expect(r.closing).toEqual([]);
    expect(r.mentions).toEqual([]);
  });

  it('separates mentions from closing refs', () => {
    const r = extractRefs('Related to #7. Fixes #8.', repo);
    expect(r.closing).toEqual([8]);
    expect(r.mentions).toEqual([7, 8]);
  });

  it('ignores refs in code, HTML comments, and entities', () => {
    const r = extractRefs('<!-- Fixes #1 -->\n`fixes #2`\n```\nfixes #3\n```\n&#123; color', repo);
    expect(r.closing).toEqual([]);
    expect(r.mentions).toEqual([]);
  });

  it('does not treat "prefix" or "fixture" as keywords', () => {
    expect(extractRefs('prefix #4 fixture #5', repo).closing).toEqual([]);
  });
});
