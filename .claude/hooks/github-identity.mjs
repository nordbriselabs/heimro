#!/usr/bin/env node
// @ts-check
/**
 * SessionStart hook: tells the session which GitHub identity `gh` uses, so local agents write to
 * GitHub only as `nordbrise-agent` (CLAUDE.md → "Where agents run"), and stores that login for the
 * session (`session_id` from the hook input) in `.git/claude-identity/<session id>` – `unknown`
 * when it cannot be read. The merge guard blocks GitHub writes of a local session unless that file
 * says `nordbrise-agent`. The wording and the file are in `scripts/guard/identity.mjs`. In cloud
 * sessions (`CLAUDE_CODE_REMOTE=true`) it prints and stores nothing. It never fails a session:
 * any error reading the login counts as an unknown login, and the exit code is always 0.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { identityNotice, writeSessionLogin } from '../../scripts/guard/identity.mjs';

const remote = process.env.CLAUDE_CODE_REMOTE === 'true';

/** The `session_id` of the hook input, or null. */
function sessionId() {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    return typeof input?.session_id === 'string' ? input.session_id : null;
  } catch {
    // No input or not JSON: nothing is stored, so the merge guard blocks GitHub writes.
    return null;
  }
}

/** @type {string | null} */
let login = null;
if (!remote) {
  try {
    login =
      execFileSync('gh', ['api', 'user', '--jq', '.login'], {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, GH_PROMPT_DISABLED: '1' },
      }).trim() || null;
  } catch {
    login = null;
  }
  // The main checkout: Claude Code runs the merge guard from there too, worktrees included.
  const projectDir =
    process.env.CLAUDE_PROJECT_DIR || fileURLToPath(new URL('../..', import.meta.url));
  writeSessionLogin(projectDir, sessionId(), login ?? 'unknown');
}

const notice = identityNotice({ remote, login });
if (notice !== null) {
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: notice },
    })}\n`,
  );
}
process.exit(0);
