#!/usr/bin/env node
// @ts-check
/**
 * PreToolUse hook for Bash, Monitor, the GitHub MCP tools and the comment-edit tools of any MCP
 * server: blocks accidental merges, pushes to `main`, edits of comments and reviews, and GitHub
 * writes of a local session that does not act as the bot, and lets through only the merges
 * agents may make – `gh pr merge` locally, the MCP tool `merge_pull_request` in cloud sessions.
 * What it blocks, and its limits, are in `scripts/guard/merge-rules.mjs`. It protects
 * against accidents and is not a security boundary: the boundary is the ruleset on `main` and
 * `CODEOWNERS`; this hook and the deny list in `.claude/settings.json` are a second layer.
 *
 * It runs on every Bash call, so a broken guard must never block ordinary commands:
 *
 * - A Bash or Monitor command without `$`, a backtick or any of the words a blocked command needs
 *   (`merge`, `push`, `gh`, …, read without line continuations, quotes and backslashes) passes
 *   before anything else is loaded. MCP tool calls always go on to the rules.
 * - Only then the rules are imported – inside `try`, so a missing or broken `scripts/guard/`
 *   blocks just that call, with a message that says so.
 * - `.claude/settings.json` starts this file through a short `sh` launcher that is part of the
 *   setting itself. If this file is missing, `node` does not start or the hook crashes, the
 *   launcher blocks only calls whose command or tool name mentions a merge, a push, a GitHub
 *   MCP file tool or a comment edit, and lets everything else through. `onFailure: "block"` (Claude Code 2.1.295
 *   or later) covers the launcher itself, e.g. when it times out.
 *
 * Exit code 2 blocks the call and shows stderr to the agent. Exit code 0 hands the call on to the
 * permission rules, which still apply (`deny` in `.claude/settings.json`).
 */
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ALLOWED = 0;
const BLOCKED = 2;
/** A backslash before a newline joins two lines: `git pu\<newline>sh` runs `git push`. */
const LINE_CONTINUATION = /\\\n/g;
/** Removed before matching: the shell drops them too, so `gh pr "mer"ge` runs `gh pr merge`. */
const QUOTING = /['"\\]/g;
/**
 * Every command the rules may block contains one of these, or `$` or a backtick. The end-to-end
 * tests in `scripts/guard/merge-guard.test.mjs` run every blocked example through this filter.
 */
const GUARDED_WORDS = /merge|push|send-pack|credential|api\.github\.com|\bgh\b/;
/** `$` and backticks build words at run time (`git pu$(:)sh`), so the rules read the command. */
const EXPANSION = /[$`]/;
/** Subagents must not start `claude`, so for them every mention of it is checked. */
const SESSION_WORD = /claude/;
const SHELL_TOOLS = new Set(['Bash', 'Monitor']);

/**
 * @param {string} reason
 * @returns {never}
 */
function block(reason) {
  process.stderr.write(`Blocked by the merge guard: ${reason}\n`);
  process.exit(BLOCKED);
}

/** @returns {never} */
function allow() {
  process.exit(ALLOWED);
}

/** @param {string} text */
const unquoted = (text) => text.replace(LINE_CONTINUATION, '').replace(QUOTING, '').toLowerCase();

/**
 * The hook input, or null if it is not a JSON object.
 * @param {string} raw
 */
function parseInput(raw) {
  try {
    const value = JSON.parse(raw);
    return typeof value === 'object' && value !== null ? value : null;
  } catch {
    // Not JSON: the caller judges the raw text instead.
    return null;
  }
}

const raw = readFileSync(0, 'utf8');
const input = parseInput(raw);
if (input === null) {
  if (!GUARDED_WORDS.test(unquoted(raw))) allow();
  block('it could not read this tool call, which mentions a merge or a push, so it blocks it.');
}

const toolInput = typeof input.tool_input === 'object' && input.tool_input ? input.tool_input : {};
if (SHELL_TOOLS.has(input.tool_name)) {
  if (typeof toolInput.command !== 'string') allow();
  const command = unquoted(toolInput.command);
  const subagent = typeof input.agent_id === 'string' && input.agent_id !== '';
  const guarded =
    GUARDED_WORDS.test(command) ||
    EXPANSION.test(toolInput.command) ||
    (subagent && SESSION_WORD.test(command));
  if (!guarded) allow();
}

try {
  const { guardVerdict } = await import('../../scripts/guard/merge-rules.mjs');
  const git = await import('../../scripts/guard/git.mjs');
  const { pullRequestInfo } = await import('../../scripts/guard/github.mjs');
  const { readSessionLogin } = await import('../../scripts/guard/identity.mjs');
  const { createReader, specPullRequestCheck } =
    await import('../../scripts/guard/founder-decision.mjs');
  const verdict = guardVerdict(input, {
    // The main checkout: Claude Code runs this hook from there, worktrees included.
    projectDir: process.env.CLAUDE_PROJECT_DIR || fileURLToPath(new URL('../..', import.meta.url)),
    env: process.env,
    originRepo: git.originRepo,
    fetchForMergeGuard: git.fetchForMergeGuard,
    agentBranchHeads: git.agentBranchHeads,
    changedGuardFiles: git.changedGuardFiles,
    pullRequestInfo,
    pullRequestFiles: git.pullRequestFiles,
    mergeBase: git.mergeBase,
    fileAt: git.fileAtCommit,
    pushDestinations: git.pushDestinations,
    sessionLogin: readSessionLogin,
    // The native call follows links the way the kernel does (`link/../x`) and returns the case
    // stored on disk (macOS).
    realPath: (path) => realpathSync.native(path),
    // True only when nothing, not even a link, has that name.
    isMissing: (path) => {
      try {
        lstatSync(path);
        return false;
      } catch (error) {
        return /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT';
      }
    },
    readTextFile: (path) => readFileSync(path, 'utf8'),
    // Where agents write request bodies: the session scratchpad lives under /tmp.
    tempDirs: [...new Set([tmpdir(), '/tmp'])],
    // One reader per check: its deadline and read cap cover all reads of that merge.
    specPullRequestReason: (pullNumber, options) =>
      specPullRequestCheck(pullNumber, createReader(), options).reason,
  });
  if (verdict.allow) allow();
  block(verdict.reason);
} catch (error) {
  block(
    `it could not check this call (${String(error)}), so it blocks it; nothing ran. If ` +
      'scripts/guard/ is missing or broken in the main checkout, see docs/agent-team.md → ' +
      '"Limits of the merge guard".',
  );
}
