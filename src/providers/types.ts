import type { Candidate, Verdict } from '../types.js';

/** A decision model: one fixed-format question per shortlisted pair. */
export interface Judge {
  readonly name: string;
  judge(candidate: Candidate): Promise<Verdict>;
}

/**
 * A provider failure. `fatal` errors (bad key, unknown model) are configuration problems and fail
 * the run; others (rate limit, timeout, unparseable answer) fall back to the rules verdict.
 */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly fatal = false,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export type Fetch = typeof fetch;

export interface ProviderOptions {
  model: string;
  apiKey: string;
  baseUrl: string;
  timeoutMs?: number;
  fetch?: Fetch;
}

/** POST JSON with a timeout and one retry on 429/5xx. Maps auth/model errors to fatal ProviderErrors. */
export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  opts: { timeoutMs?: number; fetch?: Fetch; provider: string },
): Promise<unknown> {
  const f = opts.fetch ?? fetch;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await f(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      });
    } catch (e) {
      if (attempt === 0) continue;
      throw new ProviderError(`${opts.provider}: request failed (${(e as Error).message})`);
    }
    if (res.ok) return res.json();
    const detail = (await res.text().catch(() => '')).slice(0, 300).replace(/\s+/g, ' ');
    if ((res.status === 429 || res.status >= 500) && attempt === 0) {
      const wait = Math.min(10_000, Number(res.headers.get('retry-after') ?? 2) * 1000 || 2000);
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    // 401/403/404 mean a bad key or model: fail the run so it gets fixed. A 403 for content moderation
    // ("flagged" input) is about this one pair only, so it falls back to the rules like any other failure.
    const moderated = res.status === 403 && /moderat|flagged/i.test(detail);
    const fatal = !moderated && (res.status === 401 || res.status === 403 || res.status === 404);
    throw new ProviderError(`${opts.provider}: HTTP ${res.status} ${detail}`, fatal);
  }
}
