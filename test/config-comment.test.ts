import { describe, expect, it } from 'vitest';
import { DEFAULT_IGNORE_PATHS, parseConfig } from '../src/config.js';
import { MARKER, renderComment, sanitize } from '../src/comment.js';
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
    expect(body).toContain('| #1 | duplicate |');
    expect(body).toContain('nothing was closed');
    expect(body).toContain('Checked by: rules only');
  });
});
