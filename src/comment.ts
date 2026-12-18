import type { Item, Match } from './types.js';

export const MARKER = '<!-- dupe-radar -->';

/**
 * Make text safe to embed in our comment: no @mentions (no pings), no HTML, no links,
 * no markdown that could break the table, single line, bounded length.
 * Used for anything that did not come from our own code (e.g. a model's reason).
 */
export function sanitize(text: string, max = 240): string {
  let s = text
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/@(?=[\w-])/g, '@\u200b') // break mentions
    .replace(/[|`*_~[\]]/g, (c) => `\\${c}`)
    .trim();
  if (s.length > max) s = `${s.slice(0, max - 1).trimEnd()}…`;
  return s;
}

const NOUN: Record<Item['kind'], string> = { pr: 'pull request', issue: 'issue' };

export function renderComment(target: Item, matches: Match[], ignoreLabel: string): string {
  const noun = NOUN[target.kind];
  const lines = [
    MARKER,
    `**Dupe Radar:** this ${noun} looks similar to ${matches.length === 1 ? 'an existing one' : 'existing ones'}.`,
    '',
    '| | Verdict | Confidence | Why |',
    '|---|---|---|---|',
    ...matches.map(({ candidate, verdict }) =>
      `| #${candidate.other.number} | ${verdict.verdict} | ${Math.round(verdict.confidence * 100)}% | ${sanitize(verdict.reason)} |`,
    ),
    '',
    `<sub>This is an automated hint; nothing was closed or merged. If the ${noun}s are different, a maintainer can add the \`${ignoreLabel}\` label and Dupe Radar will leave it alone. Checked by: ${matches.some((m) => m.verdict.source === 'model') ? 'rules + model' : 'rules only'}.</sub>`,
  ];
  return lines.join('\n');
}
