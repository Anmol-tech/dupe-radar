import type { Config } from './config.js';
import type { Judge } from './providers/types.js';
import { ProviderError } from './providers/types.js';
import type { Detector } from './rules/detector.js';
import type { Candidate, Match } from './types.js';

/**
 * Rules score an unjudged pair needs when a model is configured but could not answer (failed call,
 * model switched off, or past the call cap): the same bar as rules-only mode, so an outage never
 * makes Dupe Radar act on weaker evidence than it would with no model at all.
 */
export const RULES_ONLY_THRESHOLD = 0.85;

/** Consecutive failed model calls after which the model is switched off for the rest of the run. */
export const MODEL_FAILURE_LIMIT = 2;

/** Shared per-run budget of model calls, so cost and run time stay predictable however busy the repo is. */
export class Budget {
  used = 0;
  fallbacks = 0;
  skipped = 0;
  /** Set when the model failed MODEL_FAILURE_LIMIT times in a row: no more calls this run. */
  disabled = false;
  private streak = 0;
  /** `failureLimit`: consecutive failures that switch the model off (the backtest passes Infinity). */
  constructor(
    readonly limit: number,
    private readonly failureLimit = MODEL_FAILURE_LIMIT,
  ) {}
  take(): boolean {
    if (this.disabled || this.used >= this.limit) return false;
    this.used++;
    return true;
  }
  succeeded(): void {
    this.streak = 0;
  }
  /** Record a failed call; returns true when this failure switched the model off. */
  failed(): boolean {
    this.fallbacks++;
    this.streak++;
    if (!this.disabled && this.streak >= this.failureLimit) {
      this.disabled = true;
      return true;
    }
    return false;
  }
}

export interface DecideLog {
  info(msg: string): void;
  warning(msg: string): void;
}

/**
 * Turn a target's shortlist into confident matches.
 * - No judge: the rules verdict decides.
 * - With a judge: the model decides for each pair it is asked about (best rules score first).
 *   Pairs it could not judge (past the budget, failed call, model switched off) fall back to the
 *   rules verdict, which must then clear the rules-only bar (RULES_ONLY_THRESHOLD) as well.
 * The model can only return a verdict: it never triggers an action itself.
 */
export async function decide(
  detector: Detector,
  shortlist: Candidate[],
  config: Config,
  judge: Judge | null,
  budget: Budget,
  log: DecideLog,
): Promise<Match[]> {
  const matches: Match[] = [];
  for (const candidate of shortlist) {
    const rules = detector.rulesVerdict(candidate);
    let verdict = rules;
    if (judge) {
      if (budget.take()) {
        try {
          verdict = await judge.judge(candidate);
          budget.succeeded();
        } catch (e) {
          if (e instanceof ProviderError && e.fatal) throw e;
          log.warning(`#${candidate.target.number} vs #${candidate.other.number}: ${(e as Error).message}; using the rules verdict.`);
          if (budget.failed()) {
            log.warning(`The decision model failed ${MODEL_FAILURE_LIMIT} times in a row; using rules only (bar ${RULES_ONLY_THRESHOLD}) for the rest of this run.`);
          }
        }
      } else {
        budget.skipped++;
      }
    }
    log.info(
      `#${candidate.target.number} vs #${candidate.other.number}: rules ${candidate.score.toFixed(2)}` +
        (verdict.source === 'model' ? `, model ${verdict.verdict} ${verdict.confidence.toFixed(2)}` : '') +
        ` — ${verdict.reason}`,
    );
    let bar = candidate.target.kind === 'issue' ? (config.issueThreshold ?? config.threshold) : config.threshold;
    if (judge && verdict.source !== 'model') bar = Math.max(bar, RULES_ONLY_THRESHOLD);
    if (verdict.verdict === 'duplicate' && verdict.confidence >= bar) matches.push({ candidate, verdict });
  }
  return matches.sort((a, b) => b.verdict.confidence - a.verdict.confidence).slice(0, config.maxMatches);
}
