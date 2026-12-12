// @ts-check
/** The merge guard's one GitHub lookup, through the gh CLI. */
import { execFileSync } from 'node:child_process';

/** Limit for `gh pr view`; see the timeouts in `git.mjs`. */
const GH_TIMEOUT_MS = 20_000;
const FIELDS = 'url,isCrossRepository,headRefOid,baseRefName';

/**
 * What GitHub says about pull request `pullNumber`. gh runs in `cwd`, so it picks the repository
 * the way `gh pr merge` would there: `GH_REPO`, the default from `gh repo set-default`, the
 * remotes. Throws if gh fails, times out or answers something unexpected.
 * @param {string} cwd
 * @param {number} pullNumber
 * @returns {import('./merge-rules.mjs').PullRequestInfo}
 */
export function pullRequestInfo(cwd, pullNumber) {
  const output = execFileSync('gh', ['pr', 'view', String(pullNumber), '--json', FIELDS], {
    cwd,
    encoding: 'utf8',
    // gh never waits for an answer here.
    env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: GH_TIMEOUT_MS,
  });
  const data = JSON.parse(output);
  const valid =
    typeof data === 'object' &&
    data !== null &&
    typeof data.url === 'string' &&
    typeof data.isCrossRepository === 'boolean' &&
    typeof data.headRefOid === 'string' &&
    typeof data.baseRefName === 'string';
  if (!valid) throw new Error(`gh pr view ${pullNumber} returned unexpected data: ${output}`);
  const { url, isCrossRepository, headRefOid, baseRefName } = data;
  return { url, isCrossRepository, headRefOid, baseRefName };
}
