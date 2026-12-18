import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/config.js';
import { duplicateRefs, keyPairsFromComments } from '../src/eval/answerKey.js';
import { clusters, openAt, replay, score } from '../src/eval/replay.js';
import type { Item } from '../src/types.js';

const repo = { owner: 'acme', repo: 'widgets' };
const D = (d: number) => new Date(Date.UTC(2026, 5, 1) + d * 86_400_000).toISOString();

function pr(number: number, created: number, p: Partial<Item> = {}): Item {
  return { kind: 'pr', number, title: `Item ${number}`, body: '', author: `u${number}`, createdAt: D(created), closedAt: null, mergedAt: null, files: [], closingRefs: [], mentions: [], labels: [], ...p };
}

describe('answer key', () => {
  it('reads common "duplicate of" wordings', () => {
    expect(duplicateRefs('Duplicate of #12', repo)).toEqual([12]);
    expect(duplicateRefs('Closing as a dupe of PR #13.', repo)).toEqual([13]);
    expect(duplicateRefs('dup of https://github.com/acme/widgets/pull/14', repo)).toEqual([14]);
    expect(duplicateRefs('This duplicates acme/widgets#15', repo)).toEqual([15]);
    expect(duplicateRefs('duplicate to issue #16', repo)).toEqual([16]);
    expect(duplicateRefs('Closing as a duplicate: #17 opened earlier', repo)).toEqual([17]);
  });

  it('ignores other repos, quotes and code', () => {
    expect(duplicateRefs('Duplicate of other/repo#12', repo)).toEqual([]);
    expect(duplicateRefs('> duplicate of #12\nThanks!', repo)).toEqual([]);
    expect(duplicateRefs('`duplicate of #12`', repo)).toEqual([]);
    expect(duplicateRefs('Not a duplicate, #12 is unrelated', repo)).toEqual([]);
    expect(duplicateRefs('This is not a duplicate of #12', repo)).toEqual([]);
  });

  it('only trusts maintainers, not bots or drive-by commenters', () => {
    const pairs = keyPairsFromComments(20, [
      { author: 'rando', authorAssociation: 'CONTRIBUTOR', body: 'Duplicate of #1' },
      { author: 'helper[bot]', authorAssociation: 'MEMBER', body: 'Duplicate of #2' },
      { author: 'maint', authorAssociation: 'MEMBER', body: 'Duplicate of #3' },
      { author: 'owner', authorAssociation: 'OWNER', body: 'Duplicate of #20' },
    ], repo);
    expect(pairs).toEqual([{ dup: 20, original: 3, by: 'maint', source: 'maintainer' }]);
  });

  it("counts the PR author closing their own PR as a duplicate, but never bots", () => {
    const pairs = keyPairsFromComments(30, [
      { author: 'clawsweeper', authorAssociation: 'CONTRIBUTOR', body: 'Close as a duplicate of #5' },
      { author: 'someone', authorAssociation: 'NONE', body: 'Duplicate of #6' },
      { author: 'alice', authorAssociation: 'NONE', body: 'Closing this as a duplicate of #7, same fix.' },
    ], repo, 'alice');
    expect(pairs).toEqual([{ dup: 30, original: 7, by: 'alice', source: 'author' }]);
  });
});

describe('replay', () => {
  it('openAt: older and not yet closed', () => {
    const t = pr(3, 10);
    expect(openAt(pr(1, 5), t)).toBe(true);
    expect(openAt(pr(1, 5, { closedAt: D(8) }), t)).toBe(false);
    expect(openAt(pr(1, 5, { closedAt: D(12) }), t)).toBe(true);
    expect(openAt(pr(4, 11), t)).toBe(false);
  });

  it('clusters are transitive', () => {
    const c = clusters([{ dup: 2, original: 1, by: 'm' }, { dup: 3, original: 1, by: 'm' }]);
    expect(c(2)).toBe(c(3));
    expect(c(4)).not.toBe(c(1));
  });

  it('scores catches, misses, look-alikes and comments per 1,000 end to end', async () => {
    const same = { title: 'Fix crash when the config file is empty', body: 'Fixes #99', files: ['src/config/load.ts'] };
    const items = [
      pr(1, 1, { ...same, closedAt: D(9) }),         // original, closed after #2 opened
      pr(2, 5, same),                                // duplicate of #1: catchable, caught
      pr(3, 2, { title: 'Speed up the image resizer in uploads', files: ['src/img/resize.ts'], closedAt: D(3) }),
      pr(4, 6, { title: 'Speed up the image resizer in uploads', files: ['src/img/resize.ts'] }), // dup of #3, but #3 already closed
      pr(5, 6, { title: 'Add dark mode toggle to settings', body: 'Fixes #50', files: ['src/ui/theme.ts'], mergedAt: D(7), closedAt: D(7) }),
      pr(6, 6.5, { title: 'Add dark mode toggle to settings', body: 'Fixes #50', files: ['src/ui/theme.ts'], mergedAt: D(8), closedAt: D(8) }), // look-alike
      pr(7, 0, { title: 'Unrelated docs typo', files: ['README.md'] }),
    ];
    const key = [{ dup: 2, original: 1, by: 'm' }, { dup: 4, original: 3, by: 'm' }];
    const window = { from: new Date(D(4)), to: new Date(D(30)) };
    const res = await replay(items, defaultConfig(), null, window);
    const m = score(items, key, res, window);
    expect(res.targets).toBe(4); // #2, #4, #5, #6
    expect(m.catchable).toBe(1);
    expect(m.notCatchable).toEqual({ 'older PR was already closed when the newer one opened': 1 });
    expect(m.caught).toBe(1);
    expect(m.catchRate).toBe(1);
    expect(m.lookalikes).toBe(1);
    expect(m.lookalikesFlagged).toBe(1); // the rules flag #6 vs #5: a false alarm the model should fix
    expect(m.unconfirmedFlags).toBe(1);
    expect(m.commentsPer1000).toBe(500); // 2 of 4 replayed PRs got a comment
  });
});
