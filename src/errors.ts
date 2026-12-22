/** Classify errors from GitHub's API and the network, so each kind gets the right handling and message. */

function statusOf(e: unknown): number | undefined {
  const s = (e as { status?: unknown } | null)?.status;
  return typeof s === 'number' && s > 0 ? s : undefined;
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** A temporary problem (server error, rate limit, timeout, dropped connection) that a later run may not hit. */
export function isTransient(e: unknown): boolean {
  const status = statusOf(e);
  const msg = messageOf(e);
  if (status !== undefined) {
    if (status >= 500 || status === 429) return true;
    return status === 403 && /rate limit/i.test(msg);
  }
  return /ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|network|timed? ?out|timeout|Something went wrong while executing your query/i.test(msg);
}

/** GitHub failed on its side (5xx) or the query timed out: a smaller request may succeed. Not rate limits. */
export function isServerTimeout(e: unknown): boolean {
  const status = statusOf(e);
  if (status !== undefined) return status >= 500;
  return /Something went wrong while executing your query|timed? ?out|timeout/i.test(messageOf(e));
}

/**
 * The workflow token lacks a permission (missing `permissions:` in the workflow, or a read-only token).
 * That affects every item alike. Other 403s (a locked conversation, say) are about one item only.
 */
export function isPermissionError(e: unknown): boolean {
  return /Resource not accessible by (integration|personal access token)/i.test(messageOf(e));
}

export function isNotFound(e: unknown): boolean {
  return statusOf(e) === 404 || /Could not resolve to (a|an) (Issue|PullRequest|Repository)/i.test(messageOf(e));
}

/** Copy the HTTP status of `from` onto a new error with a clearer message, so classification still works. */
export function rewrap(from: unknown, message: string): Error {
  const err = new Error(message);
  const status = statusOf(from);
  if (status !== undefined) (err as { status?: number }).status = status;
  if ((from as { fatal?: boolean } | null)?.fatal) (err as { fatal?: boolean }).fatal = true;
  return err;
}

export const WRITE_PERMISSION_HINT =
  'Give the workflow `permissions: { issues: write, pull-requests: write }` (see the README quick start). ' +
  'On `pull_request` runs from forks GitHub only grants a read-only token; Dupe Radar leaves those to the scheduled sweep.';
