// @ts-check
/**
 * The GitHub identity of a session. Cloud sessions always act as the bot (the claude.ai
 * connection), so they get no notice and store nothing. Local sessions use whatever login `gh`
 * has; agents there may write to GitHub only as the bot, so that their comments are never
 * mistaken for the founder's decisions.
 *
 * `.claude/hooks/github-identity.mjs` prints the notice at session start and stores the login it
 * found in `.git/claude-identity/<session id>` of the main checkout. The merge guard reads that
 * file and blocks GitHub writes of a local session unless it says `nordbrise-agent`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tryGit } from './git.mjs';

export const AGENT_LOGIN = 'nordbrise-agent';
/** The folder in the repository's git directory that holds one file per session. */
const IDENTITY_FOLDER = 'claude-identity';
/** Claude Code's session ids are UUIDs; anything with a dot or a slash could leave the folder. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const GIT_TIMEOUT_MS = 2000;

/**
 * @param {{ remote: boolean, login: string | null }} session `remote`: a cloud session; `login`:
 *   the login `gh` reports, `null` if it could not be read
 * @returns {string | null} the notice, or `null` when there is nothing to say
 */
export function identityNotice({ remote, login }) {
  if (remote) return null;
  if (login === AGENT_LOGIN) {
    return `GitHub identity: ${AGENT_LOGIN}. Agents in this session may write to GitHub.`;
  }
  return (
    `GitHub identity: ${login ?? 'unknown'}, not ${AGENT_LOGIN}. Agents in this session must not ` +
    'write to GitHub – no pull requests, comments, labels or pushes. Tell the founder to set up ' +
    'the local bot login (docs/agent-team.md → "Local sessions").'
  );
}

/**
 * Whether `value` can name a file in the identity folder.
 * @param {unknown} value
 * @returns {value is string}
 */
export const isSessionId = (value) => typeof value === 'string' && SESSION_ID.test(value);

/**
 * The identity file of `sessionId` in the git directory of `projectDir` (for a worktree: of its
 * main repository), or null if git cannot tell or the id is not usable.
 * @param {string} projectDir
 * @param {unknown} sessionId
 */
function identityFile(projectDir, sessionId) {
  if (!isSessionId(sessionId)) return null;
  const args = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
  const gitDir = tryGit(projectDir, args, { timeoutMs: GIT_TIMEOUT_MS })?.trim();
  return gitDir ? join(gitDir, IDENTITY_FOLDER, sessionId) : null;
}

/**
 * Stores `login` for the session. Never throws.
 * @param {string} projectDir the main checkout
 * @param {unknown} sessionId
 * @param {string} login
 * @returns {boolean} whether the file was written
 */
export function writeSessionLogin(projectDir, sessionId, login) {
  const file = identityFile(projectDir, sessionId);
  if (file === null) return false;
  try {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, `${login}\n`);
    return true;
  } catch {
    return false;
  }
}

/**
 * The login stored for the session, or null if there is none or it cannot be read.
 * @param {string} projectDir the main checkout
 * @param {unknown} sessionId
 * @returns {string | null}
 */
export function readSessionLogin(projectDir, sessionId) {
  const file = identityFile(projectDir, sessionId);
  if (file === null) return null;
  try {
    return readFileSync(file, 'utf8').trim() || null;
  } catch {
    return null;
  }
}
