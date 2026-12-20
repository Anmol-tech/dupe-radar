import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/config.js';
import { Detector } from '../src/rules/detector.js';
import type { Item } from '../src/types.js';
import { item } from './helpers.js';

/** 30 unrelated PRs that all touch the same hot file, like a busy repo. */
function noise(start: number): Item[] {
  const topics = ['router', 'parser', 'logger', 'theme', 'auth', 'billing', 'search', 'upload', 'emoji', 'locale'];
  return Array.from({ length: 30 }, (_, i) =>
    item({
      number: start + i,
      title: `Improve ${topics[i % 10]} handling in module ${i}`,
      files: ['src/index.ts', `src/${topics[i % 10]}/m${i}.ts`],
    }),
  );
}

const cfg = (over: Partial<ReturnType<typeof defaultConfig>> = {}) => ({ ...defaultConfig(), ...over });

describe('Detector', () => {
  it('flags two PRs that close the same issue and touch the same rare files', () => {
    const a = item({ number: 1, title: 'Fix crash when config file is empty', body: 'Fixes #99', files: ['src/config/load.ts', 'src/index.ts'] });
    const pool = [a, ...noise(100)];
    const b = item({ number: 200, title: 'Handle empty config file without crashing', body: 'Closes #99', files: ['src/config/load.ts'] });
    pool.push(b);
    const d = new Detector(pool, cfg());
    const m = d.detect(b);
    expect(m.map((x) => x.candidate.other.number)).toEqual([1]);
    expect(m[0]!.verdict.reason).toMatch(/^Both close #99/);
    expect(m[0]!.verdict.source).toBe('rules');
  });

  it('does not flag PRs that only share a hot file', () => {
    const pool = noise(100);
    const d = new Detector(pool, cfg());
    expect(d.scanAll()).toEqual([]);
  });

  it('only ever compares against older items', () => {
    const old = item({ number: 1, title: 'Add dark mode toggle to settings page', files: ['src/settings/theme.ts'] });
    const neu = item({ number: 2, title: 'Add dark mode toggle to settings page', files: ['src/settings/theme.ts'] });
    const d = new Detector([old, neu], cfg());
    expect(d.detect(old)).toEqual([]);
    expect(d.detect(neu).map((m) => m.candidate.other.number)).toEqual([1]);
  });

  it('skips pairs the author already linked', () => {
    const a = item({ number: 1, title: 'Add dark mode toggle to settings page', files: ['src/settings/theme.ts'] });
    const b = item({ number: 2, title: 'Add dark mode toggle to settings page', body: 'Alternative to #1', files: ['src/settings/theme.ts'] });
    const d = new Detector([a, b], cfg());
    expect(d.eligibility(b, a)).toBe('already linked');
    expect(d.detect(b)).toEqual([]);
  });

  it('ignores lockfile-only overlap', () => {
    const a = item({ number: 1, title: 'Bump left-pad', files: ['package-lock.json', 'package.json'] });
    const b = item({ number: 2, title: 'Add retry to uploader', files: ['package-lock.json', 'src/upload.ts'] });
    const d = new Detector([a, b], cfg());
    expect(d.score(b, a).signals.find((s) => s.name === 'files')).toBeUndefined();
  });

  it('respects ignore label, skipped authors, and disabled signals', () => {
    const a = item({ number: 1, title: 'Add dark mode toggle to settings page', body: 'Fixes #9', files: ['src/settings/theme.ts'] });
    const b = item({ number: 2, title: 'Add dark mode toggle to settings page', body: 'Fixes #9', files: ['src/settings/theme.ts'] });
    expect(new Detector([a, b], cfg()).detect(b)).toHaveLength(1);
    expect(new Detector([a, { ...b, labels: ['not-a-duplicate'] }], cfg()).detect({ ...b, labels: ['not-a-duplicate'] })).toEqual([]);
    expect(new Detector([{ ...a, author: 'dependabot[bot]' }, b], cfg()).detect(b)).toEqual([]);
    // GraphQL reports bots without the [bot] suffix; they must still be skipped.
    expect(new Detector([{ ...a, author: 'github-actions' }, b], cfg()).detect(b)).toEqual([]);
    expect(new Detector([a, { ...b, author: 'Dependabot' }], cfg()).detect({ ...b, author: 'Dependabot' })).toEqual([]);
    const titleOnly = new Detector([a, b], cfg({ signals: ['title'] }));
    expect(titleOnly.score(b, a).signals.map((s) => s.name)).toEqual(['title']);
  });

  it('does not flag on a similar title alone (needs corroboration)', () => {
    const a = item({ number: 1, title: 'Add dark mode toggle to settings page', files: ['src/settings/theme.ts'] });
    const b = item({ number: 2, title: 'Add dark mode toggle to settings page', files: ['src/billing/invoice.ts'] });
    const d = new Detector([a, b], cfg());
    const [c] = d.candidates(b);
    expect(c).toBeDefined();
    expect(d.rulesVerdict(c!).verdict).toBe('overlaps');
    expect(d.detect(b)).toEqual([]);
  });

  it('compares issues with issues using title and description', () => {
    const body = 'When I upload a PNG larger than 10 MB the progress bar freezes at 99 percent and the request times out.';
    const a = item({ kind: 'issue', number: 1, title: 'Large PNG upload hangs at 99%', body });
    const b = item({ kind: 'issue', number: 2, title: 'Upload of large PNG hangs at 99 percent', body: `${body} Happens in Firefox too.` });
    const pr = item({ number: 3, title: 'Upload of large PNG hangs at 99 percent', body });
    const d = new Detector([a, b, pr], cfg());
    expect(d.detect(b).map((m) => m.candidate.other.number)).toEqual([1]);
    expect(d.eligibility(pr, a)).toBe('different kinds');
  });

  it('downgrades PRs with near-identical text but no files in common', () => {
    const body = 'Accept rightctrl, rightalt and rightwin as aliases in the modifier parser so bindings work.';
    const linux = item({ number: 1, title: 'fix(linux): support rightctrl, rightalt, and rightwin modifier aliases', body, files: ['clients/linux/keys.rs'] });
    const win = item({ number: 2, title: 'fix(windows): support rightctrl, rightalt, and rightwin modifier aliases', body, files: ['clients/windows/keys.rs'] });
    const d = new Detector([linux, win], cfg());
    const c = d.score(win, linux);
    expect(c.penalties).toEqual(['but they change no files in common']);
    expect(d.rulesVerdict(c).reason).toMatch(/but they change no files in common\.$/);
    expect(d.detect(win)).toEqual([]);
  });

  it('keeps competing fixes for the same issue even when they touch different files', () => {
    const a = item({ number: 1, title: 'Fix crash when the config file is empty', body: 'Fixes #99', files: ['src/config/load.ts'] });
    const b = item({ number: 2, title: 'Fix crash when the config file is empty', body: 'Fixes #99', files: ['src/cli/main.ts'] });
    const d = new Detector([a, b], cfg());
    expect(d.score(b, a).penalties).toEqual([]);
    expect(d.detect(b)).toHaveLength(1);
  });

  it('tells apart template-generated reports for different versions', () => {
    const report = (v: string, err: string) =>
      [
        'This report was generated automatically by the updater.',
        `Requested version: ${v}`,
        'Platform: macOS arm64, channel stable, installer pkg',
        'Please attach the updater log from the support folder.',
        `Error: ${err}`,
      ].join('\n');
    const filler = Array.from({ length: 6 }, (_, i) =>
      item({ kind: 'issue', number: 100 + i, title: `Update failure: requested (2026.11.${i})`, body: report(`2026.11.${i}`, `disk ${i} full`) }),
    );
    const v1 = item({ kind: 'issue', number: 1, title: 'Update failure: requested (2026.12.1)', body: report('2026.12.1', 'signature check failed for the downloaded bundle') });
    const v1again = item({ kind: 'issue', number: 2, title: 'Update failure: requested (2026.12.1)', body: report('2026.12.1', 'signature check failed for the downloaded bundle') });
    const v14 = item({ kind: 'issue', number: 3, title: 'Update failure: requested (2026.12.14)', body: report('2026.12.14', 'timed out contacting the release server') });
    const d = new Detector([...filler, v1, v1again, v14], cfg());
    expect(d.detect(v1again).map((m) => m.candidate.other.number)).toEqual([1]);
    expect(d.detect(v14)).toEqual([]);
  });

  it('caps matches per target', () => {
    const pool = [1, 2, 3, 4, 5].map((n) => item({ number: n, title: 'Fix crash on empty config file', body: 'Fixes #99', files: ['src/config/load.ts'] }));
    const d = new Detector(pool, cfg({ maxMatches: 2 }));
    expect(d.detect(pool[4]!)).toHaveLength(2);
  });
});
