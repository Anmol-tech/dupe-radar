import * as core from '@actions/core';
import * as github from '@actions/github';
import { retry } from '@octokit/plugin-retry';
import { throttling } from '@octokit/plugin-throttling';
import { isPermissionError, isTransient } from './errors.js';
import { GitHubRepo, type Octokit } from './github.js';
import { createJudge } from './providers/index.js';
import { runAction } from './run.js';

/** Longest GitHub rate-limit wait we sit out (seconds); past that the run fails and the next one retries. */
const MAX_RATE_LIMIT_WAIT_S = 120;

function octokitFor(token: string): Octokit {
  const wait = (kind: string) => (retryAfter: number, options: { method?: string; url?: string }, _o: unknown, retryCount: number) => {
    const ok = retryCount < 2 && retryAfter <= MAX_RATE_LIMIT_WAIT_S;
    core.warning(`GitHub ${kind} on ${options.method} ${options.url}: ${ok ? `retrying in ${retryAfter}s` : 'giving up'}.`);
    return ok;
  };
  // Retries 5xx and network errors (3 times, with backoff) and waits out rate limits.
  return github.getOctokit(
    token,
    { throttle: { onRateLimit: wait('rate limit'), onSecondaryRateLimit: wait('secondary rate limit') } },
    retry,
    throttling,
  ) as unknown as Octokit;
}

async function main(): Promise<void> {
  const token = core.getInput('github-token', { required: true });
  const { eventName, payload, repo, runId } = github.context;
  const api = new GitHubRepo(octokitFor(token), repo, { info: (m) => core.info(m) });
  await runAction({
    input: (name) => core.getInput(name),
    env: { eventName, payload, repo, runId },
    api,
    createJudge,
    secret: (v) => core.setSecret(v),
    io: {
      info: (m) => core.info(m),
      warning: (m) => core.warning(m),
      notice: (m) => core.notice(m),
      startGroup: (n) => core.startGroup(n),
      endGroup: () => core.endGroup(),
      setOutput: (n, v) => core.setOutput(n, v),
      summary: async (title, intro, header, rows) => {
        await core.summary
          .addHeading(title, 2)
          .addRaw(intro, true)
          .addTable([header.map((h) => ({ data: h, header: true })), ...rows])
          .write();
      },
    },
  });
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  // Permission errors already carry the fix; temporary ones get a hint that a re-run may succeed.
  core.setFailed(!isPermissionError(err) && isTransient(err) ? `GitHub or the network had a temporary problem after retries: ${msg}. Re-run the job to try again.` : msg);
});
