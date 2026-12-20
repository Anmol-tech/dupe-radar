import { PROVIDERS } from './providers/presets.js';
import type { SignalName } from './types.js';

export type Provider = (typeof PROVIDERS)[number];
export type Mode = 'comment' | 'label' | 'both' | 'dry-run';

export interface Config {
  provider: Provider;
  model: string;
  apiKey: string;
  /** API base URL override: OpenAI-compatible servers, proxies, or the Ollama host. Empty = provider default. */
  baseUrl: string;
  /** Confidence needed before Dupe Radar comments or labels. */
  threshold: number;
  /** Minimum rules score for a pair to be shortlisted (and, later, sent to the model). */
  shortlistThreshold: number;
  /** Shortlist bar for issues. Issue duplicates share fewer words, so with a model it defaults lower (0.20). */
  issueShortlistThreshold: number;
  /** Confidence needed before acting on an issue. Defaults to `threshold`. */
  issueThreshold: number;
  mode: Mode;
  label: string;
  /** Items carrying this label are never flagged and never flag others. */
  ignoreLabel: string;
  ignorePaths: string[];
  signals: SignalName[];
  skipAuthors: string[];
  maxItems: number;
  maxMatches: number;
  maxModelCalls: number;
  backlogComment: boolean;
  /** Scheduled runs check PRs from forks updated in the last N minutes (0 = scheduled runs scan the backlog instead). */
  sweepMinutes: number;
}

export const ALL_SIGNALS: SignalName[] = ['linked-issue', 'title', 'files', 'body'];

export const DEFAULT_IGNORE_PATHS = [
  // Lockfiles and generated files: touched by many unrelated PRs.
  '**/package-lock.json', '**/yarn.lock', '**/pnpm-lock.yaml', '**/Cargo.lock', '**/poetry.lock',
  '**/uv.lock', '**/go.sum', '**/Gemfile.lock', '**/composer.lock',
  // Changelogs and release notes.
  'CHANGELOG*', '**/CHANGELOG*', 'CHANGES*', '**/.changeset/**', '**/changelog.d/**', '**/newsfragments/**',
];

export function defaultConfig(): Config {
  return {
    provider: 'none',
    model: '',
    apiKey: '',
    baseUrl: '',
    threshold: 0.85,
    shortlistThreshold: 0.45,
    issueShortlistThreshold: 0.45,
    issueThreshold: 0.85,
    mode: 'comment',
    label: 'possible-duplicate',
    ignoreLabel: 'not-a-duplicate',
    ignorePaths: [...DEFAULT_IGNORE_PATHS],
    signals: [...ALL_SIGNALS],
    skipAuthors: ['dependabot[bot]', 'renovate[bot]', 'github-actions[bot]'],
    maxItems: 1000,
    maxMatches: 3,
    maxModelCalls: 10,
    backlogComment: false,
    sweepMinutes: 30,
  };
}

/**
 * Default confidence threshold. Backtests on 7 repos: with a decision model, 0.80 caught 12/13 human-confirmed
 * duplicates (vs 11/13 at 0.85) with the same 0.3% false-alarm rate; rules alone get much noisier below 0.85.
 */
/** Issues: a lower bar lets the model judge reworded duplicates (backtest: 6 -> 15 of 42 caught, false alarms still 0.1%). */
export function defaultIssueShortlist(provider: string): number {
  const p = provider.trim().toLowerCase();
  return p === '' || p === 'none' ? 0.45 : 0.2;
}

/**
 * Issues with a model: 0.60. Backtest on 6 repos: 19 of 42 caught (vs 15 at 0.80), false alarms on look-alikes
 * still 0.1%, about a third more comments. Rules only: same as threshold.
 */
export function defaultIssueThreshold(provider: string, threshold: number): number {
  const p = provider.trim().toLowerCase();
  return p === '' || p === 'none' ? threshold : 0.6;
}

export function defaultThreshold(provider: string): number {
  const p = provider.trim().toLowerCase();
  return p === '' || p === 'none' ? 0.85 : 0.8;
}

/** Split a comma- or newline-separated input into trimmed, non-empty entries. */
export function list(raw: string): string[] {
  return raw.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
}

function num(name: string, raw: string, fallback: number, min: number, max: number): number {
  if (raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new Error(`Input "${name}" must be a number between ${min} and ${max}, got "${raw}".`);
  }
  return n;
}

function oneOf<T extends string>(name: string, raw: string, allowed: readonly T[], fallback: T): T {
  const v = raw.trim().toLowerCase();
  if (v === '') return fallback;
  if (!(allowed as readonly string[]).includes(v)) {
    throw new Error(`Input "${name}" must be one of ${allowed.join(', ')}, got "${raw}".`);
  }
  return v as T;
}

/**
 * Build the config from action inputs. `get` returns the raw input string ('' when unset),
 * so this stays testable without @actions/core.
 */
export function parseConfig(get: (name: string) => string): Config {
  const d = defaultConfig();
  const signals = list(get('signals'));
  for (const s of signals) {
    if (!(ALL_SIGNALS as string[]).includes(s)) {
      throw new Error(`Unknown signal "${s}". Valid signals: ${ALL_SIGNALS.join(', ')}.`);
    }
  }
  const ignorePaths = list(get('ignore-paths'));
  const extraIgnore = get('use-default-ignore-paths').trim().toLowerCase() !== 'false';
  const skipAuthors = get('skip-authors');
  return {
    provider: oneOf('provider', get('provider'), PROVIDERS, d.provider),
    model: get('model').trim(),
    apiKey: get('api-key').trim(),
    baseUrl: get('base-url').trim(),
    // Empty = data-backed default: 0.85 for rules only, 0.80 with a model (see README "Accuracy").
    threshold: num('threshold', get('threshold'), defaultThreshold(get('provider')), 0, 1),
    shortlistThreshold: num('shortlist-threshold', get('shortlist-threshold'), d.shortlistThreshold, 0, 1),
    issueThreshold: num('issue-threshold', get('issue-threshold'), defaultIssueThreshold(get('provider'), num('threshold', get('threshold'), defaultThreshold(get('provider')), 0, 1)), 0, 1),
    issueShortlistThreshold: num('issue-shortlist-threshold', get('issue-shortlist-threshold'), defaultIssueShortlist(get('provider')), 0, 1),
    mode: oneOf('mode', get('mode'), ['comment', 'label', 'both', 'dry-run'] as const, d.mode),
    label: get('label').trim() || d.label,
    ignoreLabel: get('ignore-label').trim() || d.ignoreLabel,
    ignorePaths: extraIgnore ? [...d.ignorePaths, ...ignorePaths] : ignorePaths,
    signals: signals.length ? (signals as SignalName[]) : d.signals,
    skipAuthors: skipAuthors.trim() === '' ? d.skipAuthors : list(skipAuthors),
    maxItems: num('max-items', get('max-items'), d.maxItems, 1, 20000),
    maxMatches: num('max-matches', get('max-matches'), d.maxMatches, 1, 10),
    maxModelCalls: num('max-model-calls', get('max-model-calls'), d.maxModelCalls, 0, 200),
    backlogComment: get('backlog-comment').trim().toLowerCase() === 'true',
    sweepMinutes: num('sweep-minutes', get('sweep-minutes'), d.sweepMinutes, 0, 10080),
  };
}
