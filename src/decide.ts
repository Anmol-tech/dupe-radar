import type { Config } from './config.js';
import type { Judge } from './providers/types.js';
import { ProviderError } from './providers/types.js';
import type { Detector } from './rules/detector.js';
import type { Candidate, Match } from './types.js';

/** Shared per-run budget of model calls, so cost stays predictable however busy the repo is. */
export class Budget {
  used = 0;
  fallbacks = 0;
  skipped = 0;
  constructor(readonly limit: number) {}
  take(): boolean {
    if (this.used >= this.limit) return false;
    this.used++;
    return true;
  }
}

export interface DecideLog {
  info(msg: string): void;
  warning(msg: string): void;
}

/**
 * Turn a target's shortlist into confident matches.
 * - No judge: the rules verdict decides.
 * - With a judge: the model decides for each pair it is asked about (best rules score first);
 *   pairs past the budget, or whose call fails, fall back to the rules verdict.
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
        } catch (e) {
          if (e instanceof ProviderError && e.fatal) throw e;
          budget.fallbacks++;
          log.warning(`#${candidate.target.number} vs #${candidate.other.number}: ${(e as Error).message}; using the rules verdict.`);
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
    const bar = candidate.target.kind === 'issue' ? (config.issueThreshold ?? config.threshold) : config.threshold;
    if (verdict.verdict === 'duplicate' && verdict.confidence >= bar) matches.push({ candidate, verdict });
  }
  return matches.sort((a, b) => b.verdict.confidence - a.verdict.confidence).slice(0, config.maxMatches);
}
