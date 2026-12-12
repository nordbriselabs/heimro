// @ts-check
/** Thin wrappers around the git CLI. */
import { execFileSync } from 'node:child_process';
import { basename, dirname } from 'node:path';

/**
 * How long each git call of `fileOnRef` waits by default before giving up. The ADR hook makes at
 * most four of them (two each for `origin/main` and `HEAD`), which stays below its 10 s timeout.
 */
const FILE_ON_REF_TIMEOUT_MS = 2000;

/**
 * What `fileOnRef` found: the file's content, `absent` if the ref has no such file, or `failed`
 * if git could not tell (no repository, unknown ref, git failed or timed out).
 * @typedef {{ state: 'found', content: string } | { state: 'absent' } | { state: 'failed' }} FileLookup
 */

/** @type {FileLookup} */
const ABSENT = { state: 'absent' };
/** @type {FileLookup} */
const FAILED = { state: 'failed' };

/**
 * @typedef {{ timeoutMs?: number, env?: NodeJS.ProcessEnv }} GitOptions `timeoutMs` kills git
 *   after that long (default: no limit); `env` replaces the environment (default: this process's).
 */

/**
 * @param {string} cwd
 * @param {string[]} args
 * @param {GitOptions} [options]
 * @returns {string}
 */
export function git(cwd, args, { timeoutMs, env } = {}) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    encoding: 'utf8',
    env,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutMs,
  });
}

/**
 * Like `git`, but null instead of throwing when git fails, cannot start or times out.
 * @param {string} cwd
 * @param {string[]} args
 * @param {GitOptions} [options]
 * @returns {string | null}
 */
export function tryGit(cwd, args, options) {
  try {
    return git(cwd, args, options);
  } catch {
    return null;
  }
}

/**
 * Merge base of HEAD and `base` (default: `origin/main`), or null if there is none –
 * then only checks on the whole tree run.
 * @param {string} cwd
 * @param {string | undefined} base
 * @returns {string | null}
 */
export function resolveBase(cwd, base) {
  if (base?.startsWith('-')) throw new Error(`Invalid base ref: ${base}`);
  const ref = base || 'origin/main';
  if (tryGit(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) === null) {
    if (base)
      throw new Error(`Base ref not found: ${base} (fetch it, e.g. checkout with fetch-depth: 0)`);
    return null;
  }
  return tryGit(cwd, ['merge-base', ref, 'HEAD'])?.trim() || null;
}

/**
 * Files changed between `base` and HEAD, with renames detected.
 * @param {string} cwd
 * @param {string} base
 * @returns {import('./rules.mjs').Change[]}
 */
export function changedFiles(cwd, base) {
  const parts = git(cwd, ['diff', '--name-status', '-M', '-z', base, 'HEAD']).split('\0');
  /** @type {import('./rules.mjs').Change[]} */
  const changes = [];
  for (let i = 0; i < parts.length - 1;) {
    const status = parts[i++].charAt(0);
    if (status === 'R' || status === 'C') {
      const oldPath = parts[i++];
      changes.push({ status, path: parts[i++], oldPath });
    } else {
      changes.push({ status, path: parts[i++] });
    }
  }
  return changes;
}

/**
 * Files changed between `base` and HEAD with their modes before and after. Renames count as a
 * deletion and an addition, so a renamed link shows up as a new one.
 * @param {string} cwd
 * @param {string} base
 * @returns {import('./rules.mjs').ModeChange[]}
 */
export function changedModes(cwd, base) {
  const raw = ['diff', '--raw', '--no-renames', '--no-abbrev', '-z', base, 'HEAD'];
  const parts = git(cwd, raw).split('\0');
  /** @type {import('./rules.mjs').ModeChange[]} */
  const changes = [];
  // Each entry is `:<old mode> <new mode> <old sha> <new sha> <status>` and then the path.
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [oldMode, newMode, , , status] = parts[i].slice(1).split(' ');
    changes.push({ status: status.charAt(0), path: parts[i + 1], oldMode, newMode });
  }
  return changes;
}

/**
 * `git diff -U0` between `base` and HEAD.
 * @param {string} cwd
 * @param {string} base
 */
export const diffZeroContext = (cwd, base) =>
  git(cwd, ['diff', '-U0', '-M', '--no-color', '--no-ext-diff', base, 'HEAD']);

/**
 * Content of `path` at `ref`, or null if it does not exist there.
 * @param {string} cwd
 * @param {string} ref
 * @param {string} path
 */
export const showFile = (cwd, ref, path) => tryGit(cwd, ['show', `${ref}:${path}`]);

/**
 * Tracked files, optionally limited to pathspecs.
 * @param {string} cwd
 * @param {string[]} [pathspecs]
 */
export const trackedFiles = (cwd, pathspecs = []) =>
  git(cwd, ['ls-files', '-z', '--', ...pathspecs])
    .split('\0')
    .filter(Boolean);

/** File mode git records for a symbolic link. */
const SYMLINK_MODE = '120000';

/**
 * Tracked symbolic links, from the index (`git ls-files -s`).
 * @param {string} cwd
 * @returns {string[]}
 */
export const trackedSymlinks = (cwd) =>
  git(cwd, ['ls-files', '-s', '-z'])
    .split('\0')
    .filter((entry) => entry.startsWith(`${SYMLINK_MODE} `))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1));

/**
 * Commits in `base..HEAD` that touch `paths`, newest first, with their message.
 * @param {string} cwd
 * @param {string} base
 * @param {string[]} paths
 * @returns {{ sha: string, message: string }[]}
 */
export function commitsTouching(cwd, base, paths) {
  const out = git(cwd, ['log', '--format=%x1e%H%x00%B%x00', `${base}..HEAD`, '--', ...paths]);
  return out
    .split('\x1e')
    .filter(Boolean)
    .map((chunk) => {
      const [sha, message] = chunk.split('\0');
      return { sha: sha.trim(), message };
    });
}

/**
 * The file at the absolute `filePath` on `ref` (e.g. `origin/main`). Never throws: when git
 * fails for any reason the result is `failed`, so callers can tell "not on the ref" (`absent`)
 * from "could not look" and fall back to something safe.
 *
 * `git ls-tree` answers whether the ref has the file – it exits 0 with no output if not, and
 * fails if the ref or repository is missing. Only then `git show` reads the content.
 *
 * Git runs in the file's own directory, so a file in another worktree is looked up in the
 * repository that holds it. The timeout keeps a slow git from stalling the ADR hook.
 * @param {string} filePath
 * @param {string} ref
 * @param {number} [timeoutMs] per git call
 * @returns {FileLookup}
 */
export function fileOnRef(filePath, ref, timeoutMs = FILE_ON_REF_TIMEOUT_MS) {
  const cwd = dirname(filePath);
  const file = `./${basename(filePath)}`;
  const listing = tryGit(cwd, ['ls-tree', ref, '--', file], { timeoutMs });
  if (listing === null) return FAILED;
  if (listing.trim() === '') return ABSENT;
  const content = tryGit(cwd, ['show', `${ref}:${file}`], { timeoutMs });
  return content === null ? FAILED : { state: 'found', content };
}

/**
 * Limits for the merge guard's git calls. With gh's limit in `github.mjs` they add up to well
 * under the hook's timeout, so a slow network ends in a clear block, not in a killed hook.
 */
const FETCH_TIMEOUT_MS = 20_000;
const LOCAL_TIMEOUT_MS = 5000;
/**
 * Where the merge guard fetches to. Not `FETCH_HEAD`: any other fetch overwrites that, between
 * the guard's fetch and its reading.
 */
export const MERGE_GUARD_REFS = 'refs/merge-guard/';
/** The guard's own folders, from the repository root and in any letter case. */
const GUARD_PATHSPECS = [':(top,icase).claude', ':(top,icase)scripts/guard'];
/** `<owner>/<repo>` at the end of a remote URL, with or without `.git`. */
const REPO_IN_URL = /[/:]([^/:]+)\/([^/]+?)(?:\.git)?\/?$/;
/** `user:secret@` after the scheme of a URL, removed so it never shows up in a message. */
const URL_USER_INFO = /^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i;
/** No file system monitor: a repository's config can point `core.fsmonitor` at any program. */
const GUARD_CONFIG = ['-c', 'core.fsmonitor=false'];
/** The fetch also skips housekeeping and submodules. */
const FETCH_CONFIG = ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false'];

/**
 * The environment of the merge guard's git calls: git and Git Credential Manager never wait for
 * a password. ssh settings stay as they are, so an ssh prompt can still appear.
 */
const guardEnv = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' });

/**
 * One git call of the merge guard.
 * @param {string} dir
 * @param {string[]} args
 * @param {number} [timeoutMs]
 */
const guardGit = (dir, args, timeoutMs = LOCAL_TIMEOUT_MS) =>
  git(dir, [...GUARD_CONFIG, ...args], { timeoutMs, env: guardEnv() });

/** @param {string} output NUL-separated git output */
const splitNul = (output) => output.split('\0').filter(Boolean);

/**
 * Fetches `main` and the head of pull request `pullNumber` from `origin` into
 * `refs/merge-guard/…` and returns both commits. Throws if git fails or times out.
 * @param {string} dir
 * @param {number} pullNumber
 * @returns {{ main: string, head: string }}
 */
export function fetchForMergeGuard(dir, pullNumber) {
  const main = `${MERGE_GUARD_REFS}main`;
  const head = `${MERGE_GUARD_REFS}pull/${pullNumber}/head`;
  fetchFromOrigin(dir, [`+refs/heads/main:${main}`, `+refs/pull/${pullNumber}/head:${head}`]);
  return { main: commitOf(dir, main), head: commitOf(dir, head) };
}

/**
 * Fetches `main` and `branch` from `origin` into `origin/main` and `origin/<branch>` and returns
 * both commits. Throws if git fails or times out, e.g. when `origin` has no such branch. The
 * caller checks the branch name first (`git check-ref-format`), so it cannot change the refspec.
 * @param {string} dir
 * @param {string} branch
 * @returns {{ main: string, head: string }}
 */
export function fetchMainAndBranch(dir, branch) {
  const main = 'refs/remotes/origin/main';
  const head = `refs/remotes/origin/${branch}`;
  fetchFromOrigin(dir, [`+refs/heads/main:${main}`, `+refs/heads/${branch}:${head}`]);
  return { main: commitOf(dir, main), head: commitOf(dir, head) };
}

/**
 * One fetch from `origin`, without tags, submodules, `FETCH_HEAD` or housekeeping.
 * @param {string} dir
 * @param {string[]} refspecs
 */
function fetchFromOrigin(dir, refspecs) {
  const options = ['--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head'];
  guardGit(dir, [...FETCH_CONFIG, 'fetch', ...options, 'origin', ...refspecs], FETCH_TIMEOUT_MS);
}

/**
 * The commit `ref` points to. Throws if there is none.
 * @param {string} dir
 * @param {string} ref
 */
const commitOf = (dir, ref) => guardGit(dir, ['rev-parse', '--verify', `${ref}^{commit}`]).trim();

/** The branches agents push to; the merge guard merges only PRs whose head is one of them. */
const AGENT_BRANCHES = 'refs/heads/claude/';
const COMMIT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/**
 * The commits the agents' branches (`claude/…`) point to on `origin`, from
 * `git ls-remote origin 'refs/heads/claude/*'`. Throws if git fails or times out.
 * @param {string} dir
 * @returns {string[]}
 */
export function agentBranchHeads(dir) {
  const listing = guardGit(dir, ['ls-remote', 'origin', `${AGENT_BRANCHES}*`], FETCH_TIMEOUT_MS);
  return listing
    .split('\n')
    .map((line) => line.split('\t'))
    .filter(([sha, ref]) => COMMIT_ID.test(sha) && ref?.startsWith(AGENT_BRANCHES))
    .map(([sha]) => sha);
}

/**
 * Files a pull request changes, as GitHub compares it: from the merge base with `main` to its
 * head, with both paths of a rename.
 * @param {string} dir
 * @param {string} main
 * @param {string} head
 * @returns {string[]}
 */
export function pullRequestFiles(dir, main, head) {
  const base = mergeBase(dir, main, head);
  const diff = ['diff', '--name-only', '--no-renames', '--no-relative', '-z', base, head];
  return splitNul(guardGit(dir, diff));
}

/**
 * The commit where a pull request with head `head` branched off `main`: what a squash merge
 * changes is the diff from there to `head`. Throws if git fails or there is none.
 * @param {string} dir
 * @param {string} main
 * @param {string} head
 * @returns {string}
 */
export function mergeBase(dir, main, head) {
  return guardGit(dir, ['merge-base', main, head]).trim();
}

/**
 * Content of `path` at `commit`, or null if the commit has no such file. Throws if git fails:
 * an unknown commit, no repository, a timeout – so "absent" is never a guess.
 * @param {string} dir
 * @param {string} commit
 * @param {string} path
 * @returns {string | null}
 */
export function fileAtCommit(dir, commit, path) {
  guardGit(dir, ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`]);
  // Presence comes from the listing, not from git's (translated) error messages.
  const listing = guardGit(dir, ['ls-tree', '-z', '--full-tree', commit, '--', path]);
  if (!/^\d+ blob /.test(listing)) return null;
  return guardGit(dir, ['show', `${commit}:${path}`]);
}

/**
 * Files in `.claude/` and `scripts/guard/` (or in `pathspecs`) of the checkout at `dir` that
 * differ from the commit `main`: changed or deleted (staged or not), and untracked unless git
 * ignores them.
 * @param {string} dir
 * @param {string} main
 * @param {string[]} [pathspecs]
 * @returns {string[]}
 */
export function changedGuardFiles(dir, main, pathspecs = GUARD_PATHSPECS) {
  const changed = ['diff', '--name-only', '--no-relative', '-z', main, '--', ...pathspecs];
  const untracked = ['ls-files', '-z', '--full-name', '--others', '--exclude-standard', '--'];
  return [
    ...splitNul(guardGit(dir, changed)),
    ...splitNul(guardGit(dir, [...untracked, ...pathspecs])),
  ];
}

/**
 * Owner and name of the repository `origin` points to, e.g. `nordbriselabs/home-platform` for
 * `https://github.com/nordbriselabs/home-platform.git` or `git@github.com:nordbriselabs/home-platform`.
 * Null if there is no `origin` or its URL has no such path. User info in the URL is ignored.
 * @param {string} dir
 * @returns {{ owner: string, repo: string } | null}
 */
export function originRepo(dir) {
  const args = [...GUARD_CONFIG, 'remote', 'get-url', 'origin'];
  const url = tryGit(dir, args, { timeoutMs: LOCAL_TIMEOUT_MS, env: guardEnv() });
  const match = url === null ? null : REPO_IN_URL.exec(url.trim().replace(URL_USER_INFO, '$1'));
  return match ? { owner: match[1], repo: match[2] } : null;
}

/**
 * The branches a plain `git push` of the current branch may write to: the current branch, and
 * where `push.default`, `pushRemote` and the upstream send it (`%(push)`). Empty on a detached
 * HEAD, which git does not push without a refspec. Throws if git fails or times out.
 * @param {string} dir
 * @returns {string[]}
 */
export function pushDestinations(dir) {
  const branch = guardGit(dir, ['branch', '--show-current']).trim();
  if (branch === '') return [];
  const format = '--format=%(push:remotename)%00%(push)';
  const [remote, tracking = ''] = guardGit(dir, ['for-each-ref', format, `refs/heads/${branch}`])
    .trim()
    .split('\0');
  const prefix = `refs/remotes/${remote}/`;
  return remote && tracking.startsWith(prefix) ? [branch, tracking.slice(prefix.length)] : [branch];
}
