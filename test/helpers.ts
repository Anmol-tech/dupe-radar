import { extractRefs } from '../src/rules/links.js';
import type { Item } from '../src/types.js';

let day = 0;
/** Build an Item; each call is one day newer than the previous one unless createdAt is given. */
export function item(p: Partial<Item> & { number: number; title: string }): Item {
  day++;
  const body = p.body ?? '';
  const refs = extractRefs(`${p.title}\n${body}`, { owner: 'acme', repo: 'widgets' });
  return {
    kind: 'pr',
    body,
    author: `user${p.number}`,
    createdAt: new Date(Date.UTC(2026, 0, 1) + day * 86_400_000).toISOString(),
    closedAt: null,
    files: [],
    closingRefs: refs.closing.filter((n) => n !== p.number),
    mentions: refs.mentions.filter((n) => n !== p.number),
    labels: [],
    ...p,
  };
}
