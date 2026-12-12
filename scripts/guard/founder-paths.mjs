// @ts-check
/**
 * `node scripts/guard/cli.mjs founder-paths <branch>`: whether a branch on `origin` changes
 * founder paths or paths that need a live session, so unattended orchestrator runs decide it with
 * a tested command instead of judgement (#118).
 *
 * The rules are those of `gate.mjs` (`founderGateReasons`, `needsLiveSession`), read from the
 * checkout that runs the command. That checkout's `scripts/guard/` must match `main` as just
 * fetched, so a branch can never bring its own, weaker rules to its own check.
 *
 * Also the reports of `cli.mjs gate`: {@link gateReport} offline, and
 * {@link pullRequestGateReport} for `gate --pr <n>` with the merge guard's GitHub checks.
 */
import {
  PHASE,
  founderGateReasons,
  founderGateSplit,
  needsLiveSession,
  touchesSpecs,
} from './gate.mjs';
import {
  changedGuardFiles,
  fetchMainAndBranch,
  fileAtCommit,
  git,
  mergeBase,
  pullRequestFiles,
  tryGit,
} from './git.mjs';

/** Exit codes of the command: nothing found, a hit, or a failure (no report then). */
export const FOUNDER_PATHS_EXIT = Object.freeze({ clean: 0, found: 1, failed: 2 });

/** The guard code the command runs, from the repository root and in any letter case. */
const GUARD_CODE_PATHSPECS = [':(top,icase)scripts/guard'];

/**
 * What the founder gate says about a change: the reasons only the founder merges it, and the
 * changed paths that need a live session.
 * @typedef {{ phase: import('./gate.mjs').Phase, founder: string[], liveSession: string[] }} GateReport
 */

/**
 * What `gate --pr <n>` reports: like {@link GateReport}, with `scope` the scope reasons a verified
 * record of founder decisions carries (they stay in `founder` otherwise) and `decisions` its
 * verified links.
 * @typedef {{
 *   phase: import('./gate.mjs').Phase,
 *   founder: string[],
 *   scope: string[],
 *   liveSession: string[],
 *   decisions: import('./founder-decision.mjs').VerifiedDecision[],
 * }} PullRequestGateReport
 * @typedef {(
 *   pullNumber: number,
 *   options: import('./founder-decision.mjs').SpecCheckOptions,
 * ) => import('./founder-decision.mjs').SpecCheck} SpecCheckRunner
 */

/**
 * The change from the merge base of `main` and `head` to `head` – what a squash merge would
 * apply: its files, a reader for their two versions, and the head commit. Throws if git fails.
 * @param {string} dir
 * @param {string} main
 * @param {string} head
 */
function changeOf(dir, main, head) {
  const files = pullRequestFiles(dir, main, head);
  const base = mergeBase(dir, main, head);
  const headCommit = git(dir, ['rev-parse', '--verify', `${head}^{commit}`]).trim();
  const read = (/** @type {string} */ path) => ({
    before: fileAtCommit(dir, base, path),
    after: fileAtCommit(dir, headCommit, path),
  });
  return { files, read, headCommit };
}

/**
 * The founder gate's report for the change from the merge base of `main` and `head` to `head`.
 * Scope changes in a spec count as founder reasons here. Throws if git fails.
 * @param {string} dir
 * @param {string} main
 * @param {string} head
 * @returns {GateReport}
 */
export function gateReport(dir, main, head) {
  const { files, read } = changeOf(dir, main, head);
  return {
    phase: PHASE,
    founder: founderGateReasons(files, read),
    liveSession: files.filter(needsLiveSession),
  };
}

/**
 * The founder gate's report for pull request `pullNumber` whose head is `head`, with the same
 * GitHub checks the merge guard runs (`check`, ADR-0024): a PR without founder findings that
 * changes `docs/specs/` is checked on GitHub, and its scope reasons move from `founder` to
 * `scope` only when the check passes. A founder finding stops before any read. Throws if git
 * fails.
 * @param {string} dir
 * @param {{ main: string, head: string, pullNumber: number, check: SpecCheckRunner }} options
 * @returns {PullRequestGateReport}
 */
export function pullRequestGateReport(dir, { main, head, pullNumber, check }) {
  const { files, read, headCommit } = changeOf(dir, main, head);
  const { founder, scope } = founderGateSplit(files, read);
  const liveSession = files.filter(needsLiveSession);
  /** @param {string[]} reasons */
  const toFounder = (reasons) => ({
    phase: PHASE,
    founder: reasons,
    scope: [],
    liveSession,
    decisions: [],
  });
  if (founder.length > 0 || !files.some(touchesSpecs)) return toFounder([...founder, ...scope]);
  const result = check(pullNumber, { head: headCommit, scopeChanges: scope.length > 0 });
  if (result.reason !== null) return toFounder([...scope, `PR #${pullNumber}: ${result.reason}`]);
  return { phase: PHASE, founder: [], scope, liveSession, decisions: result.decisions };
}

/** ASCII only, so a look-alike (Cyrillic `а`, full-width `／`) cannot pass for another name. */
const BRANCH_NAME_CHARACTERS = /^[A-Za-z0-9._/-]+$/;

/**
 * Throws unless `branch` is a valid branch name that is safe in a refspec. `git check-ref-format`
 * rejects `..`, a trailing `/`, `.lock` and the rest; a leading `-` could read as an option,
 * `HEAD` would overwrite `origin/HEAD`, `main` diffs empty against itself and would pass as
 * clean, and `refs/…` names a ref, not the branch. `HEAD` and `main` count in any letter case:
 * on a case-insensitive file system `Main` and `main` are the same ref file.
 * @param {string} dir
 * @param {string} branch
 */
export function assertBranchName(dir, branch) {
  const lowerCase = branch.toLowerCase();
  const valid =
    BRANCH_NAME_CHARACTERS.test(branch) &&
    !branch.startsWith('-') &&
    !branch.startsWith('refs/') &&
    lowerCase !== 'head' &&
    lowerCase !== 'main' &&
    tryGit(dir, ['check-ref-format', `refs/heads/${branch}`]) !== null;
  if (!valid) throw new Error(`Invalid branch name: ${JSON.stringify(branch)}`);
}

/**
 * `fetchMainAndBranch` with a hint on failure: the usual causes are a wrong branch name and the
 * network, and both are for the caller to check.
 * @param {string} dir
 * @param {string} branch
 */
function fetchWithHint(dir, branch) {
  try {
    return fetchMainAndBranch(dir, branch);
  } catch (error) {
    // git.mjs throws `Error`s; its message carries git's own output.
    const cause = /** @type {Error} */ (error);
    throw new Error(
      `origin has no branch \`${branch}\`, or the fetch failed: check the PR's head branch ` +
        `name and the network, then run it again. (${cause.message})`,
      { cause },
    );
  }
}

/**
 * Fetches `main` and `branch` from `origin` fresh and reports what the founder gate says about
 * the branch, with the commit it checked. Throws on an invalid branch name, a failed fetch (also
 * when `origin` has no such branch), a failing git call, or when `scripts/guard/` in `dir`
 * differs from `main` – then the rules that would run are not the ones on `main`.
 * @param {{ dir: string, branch: string }} options `dir`: the checkout whose `scripts/guard/`
 *   runs, normally the main checkout
 * @returns {GateReport & { branch: string, head: string }}
 */
export function founderPathsReport({ dir, branch }) {
  assertBranchName(dir, branch);
  const { main, head } = fetchWithHint(dir, branch);
  const differing = changedGuardFiles(dir, main, GUARD_CODE_PATHSPECS);
  if (differing.length > 0) {
    throw new Error(
      `scripts/guard/ in ${dir} differs from origin/main (${differing.join(', ')}), so this ` +
        'check would not run the rules on main. Run it from the main checkout on an up-to-date ' +
        '`main` (git switch main && git pull --ff-only).',
    );
  }
  return { ...gateReport(dir, main, head), branch, head };
}

/**
 * The exit code for a report: `clean` only when both lists are empty.
 * @param {GateReport} report
 */
export const founderPathsExitCode = (report) =>
  report.founder.length === 0 && report.liveSession.length === 0
    ? FOUNDER_PATHS_EXIT.clean
    : FOUNDER_PATHS_EXIT.found;
