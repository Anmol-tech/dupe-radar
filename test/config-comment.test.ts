import { describe, expect, it } from 'vitest';
import { DEFAULT_IGNORE_PATHS, parseConfig } from '../src/config.js';
import { MARKER, renderComment, sanitize, shownConfidence } from '../src/comment.js';
import { toItem } from '../src/github.js';
import { defaultConfig } from '../src/config.js';
import { Detector } from '../src/rules/detector.js';
import { item } from './helpers.js';

const inputs = (o: Record<string, string>) => (k: string) => o[k] ?? '';

describe('parseConfig', () => {
  it('uses defaults for empty inputs', () => {
    const c = parseConfig(inputs({}));
    expect(c).toMatchObject({ provider: 'none', threshold: 0.85, mode: 'comment', maxMatches: 3 });
    expect(c.ignorePaths).toEqual(DEFAULT_IGNORE_PATHS);
  });
  it('defaults the threshold to 0.85 rules-only and 0.80 with a model, unless set', () => {
    expect(parseConfig(inputs({})).threshold).toBe(0.85);
    expect(parseConfig(inputs({ provider: 'openrouter-decisions' })).threshold).toBe(0.8);
    expect(parseConfig(inputs({ provider: 'ollama', threshold: '0.9' })).threshold).toBe(0.9);
    expect(parseConfig(inputs({})).issueShortlistThreshold).toBe(0.45);
    expect(parseConfig(inputs({ provider: 'openrouter-decisions' })).issueThreshold).toBe(0.6);
    expect(parseConfig(inputs({ provider: 'openrouter-decisions', threshold: '0.9' })).issueThreshold).toBe(0.6);
    expect(parseConfig(inputs({})).issueThreshold).toBe(0.85);
    expect(parseConfig(inputs({ threshold: '0.9' })).issueThreshold).toBe(0.9);
    expect(parseConfig(inputs({ provider: 'openrouter-decisions', 'issue-threshold': '0.6' })).issueThreshold).toBe(0.6);
    expect(parseConfig(inputs({ provider: 'openrouter-decisions' })).issueShortlistThreshold).toBe(0.2);
    expect(parseConfig(inputs({ provider: 'openrouter-decisions', 'issue-shortlist-threshold': '0.3' })).issueShortlistThreshold).toBe(0.3);
  });

  it('parses lists and validates values', () => {
    const c = parseConfig(inputs({ signals: 'title, files', 'ignore-paths': 'docs/**\nvendor/**', 'use-default-ignore-paths': 'false', threshold: '0.9' }));
    expect(c.signals).toEqual(['title', 'files']);
    expect(c.ignorePaths).toEqual(['docs/**', 'vendor/**']);
    expect(c.threshold).toBe(0.9);
    expect(() => parseConfig(inputs({ threshold: '2' }))).toThrow(/threshold/);
    expect(() => parseConfig(inputs({ provider: 'skynet' }))).toThrow(/provider/);
    expect(() => parseConfig(inputs({ signals: 'vibes' }))).toThrow(/signal/);
  });
});

describe('sweep inputs', () => {
  it('defaults sweep-minutes to 30 and accepts 0', () => {
    expect(parseConfig(inputs({})).sweepMinutes).toBe(30);
    expect(parseConfig(inputs({ 'sweep-minutes': '0' })).sweepMinutes).toBe(0);
  });

  it('keeps fork and last-activity fields from GitHub', () => {
    const node = { number: 7, title: 't', body: null, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z', closedAt: null, author: null, isCrossRepository: true };
    const it7 = toItem('pr', node, { owner: 'o', repo: 'r' });
    expect(it7.fromFork).toBe(true);
    expect(it7.updatedAt).toBe('2026-12-02T00:00:00Z');
  });
});

describe('comment', () => {
  it('sanitizes untrusted text', () => {
    const s = sanitize('Ping @maintainers <img src=x> see https://evil.example/x | `code`\nnext line');
    expect(s).not.toMatch(/@m/);
    expect(s).not.toMatch(/<img|https?:/);
    expect(s).not.toMatch(/\n/);
    expect(s).toContain('\\|');
    expect(sanitize('x'.repeat(500)).length).toBeLessThanOrEqual(240);
  });

  it('renders a marked, single comment with a table', () => {
    const a = item({ number: 1, title: 'Fix crash on empty config file', body: 'Fixes #99', files: ['src/config/load.ts'] });
    const b = item({ number: 2, title: 'Fix crash on empty config file', body: 'Fixes #99', files: ['src/config/load.ts'] });
    const matches = new Detector([a, b], defaultConfig()).detect(b);
    const body = renderComment(b, matches, 'not-a-duplicate');
    expect(body.startsWith(MARKER)).toBe(true);
    expect(body).toContain('| #1 Fix crash on empty config file |');
    expect(body).toMatch(/Both close #99; titles are \d+% similar/);
    expect(body).toMatch(/\| 9\d% \|/);
    expect(body).not.toMatch(/\| 100% \|/);
    expect(body).toContain('nothing was closed');
    expect(body).toContain('Checked by: rules only');
  });

  it('caps shown confidence at 99% and explains a decision model plainly', () => {
    expect(shownConfidence(1)).toBe('99%');
    expect(shownConfidence(0.874)).toBe('87%');
    const a = item({ number: 1, title: 'Crash when config file is empty', body: 'Empty config.json raises JSONDecodeError.' });
    const b = item({ number: 2, title: 'App crashes on empty config.json', body: 'Empty config.json dies with JSONDecodeError.' });
    const [candidate] = new Detector([a, b], defaultConfig()).candidates(b);
    const verdict = { verdict: 'duplicate' as const, confidence: 1, reason: 'Decision model: duplicate 100%, overlaps 0%, different 0%.', source: 'model' as const };
    const body = renderComment(b, [{ candidate: candidate!, verdict }], 'not-a-duplicate');
    expect(body).toContain('| #1 Crash when config file is empty | 99% |');
    expect(body).toContain('A decision model agreed.');
    expect(body).not.toContain('overlaps 0%');
  });
});
