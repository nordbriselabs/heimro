// @ts-check
/** Thin wrappers around the git CLI for the home-core check. */
import { execFileSync } from 'node:child_process';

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
