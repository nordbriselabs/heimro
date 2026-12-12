#!/usr/bin/env node
// @ts-check
/**
 * PreToolUse hook for Write, Edit and MultiEdit on ADR files. It blocks:
 *
 * - edits to an ADR that is decided on `origin/main` (Accepted, Rejected, Superseded,
 *   Deprecated) – such an ADR is immutable for agents; a changed decision comes as a new ADR that
 *   supersedes it. The CI check `adr-approval` enforces this against the merge base too. If
 *   `origin/main` cannot be read (missing, git failed or timed out), the hook protects every ADR
 *   that is decided in the working copy instead.
 * - a new ADR file that starts with a decided status, for everyone – ADRs are drafted as
 *   `Proposed`. An Edit or MultiEdit with an empty `old_string` on a missing file creates it too.
 * - setting or changing a decided status, and editing an ADR that is decided in the working copy,
 *   unless the caller is a real `architect` subagent: `agent_type` is `architect` and `agent_id`
 *   is set, both by Claude Code. A main session started with `--agent architect` or with
 *   `"agent": "architect"` in a settings file has no `agent_id` and is blocked like any other.
 *   Agent teams are off for this project (`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` is `"0"` in
 *   `.claude/settings.json`), so only an `architect` subagent decides. If they were turned on, an
 *   in-process teammate spawned from the `architect` definition would count too: it gets both
 *   fields and runs with the same definition, prompt and tools.
 * - a decision on an ADR that is not committed as `Proposed` at `HEAD`. That is a committed
 *   draft; whether it was pushed or reviewed, the hook cannot tell.
 * - an ADR edit it cannot judge: a result it cannot compute, a file on an attached machine
 *   (`_host`, the hook only sees this one), an ADR path that is a symbolic link to something
 *   other than an ADR file, a dangling link in or into `docs/adr/`, or an unexpected error.
 *
 * Paths are resolved with symlinks and matched case-insensitively, with the file name as stored on
 * disk, so `docs/ADR/0012-x.MD` on a case-insensitive file system counts as `docs/adr/0012-x.md`.
 *
 * Limits: the hook sees only Write, Edit and MultiEdit. Bash writes (`sed -i`, `cat >`,
 * `git apply`, `cp`) and MCP file writes skip it, and it cannot see hardlinks. CI checks only that
 * `Decided by` is filled and that ADRs decided on main stay unchanged; who decided, and whether
 * the reviews ran, is checked by the founder reading the ADR diff before merging.
 *
 * Exit code 2 blocks the tool call and shows stderr to the agent. Paths outside `docs/adr/` pass
 * without loading the guard modules, so a broken guard module (`scripts/guard/adr.mjs`,
 * `git.mjs`) cannot block unrelated edits.
 *
 * `onFailure: "block"` in `.claude/settings.json` (Claude Code 2.1.295 or later) makes Claude Code
 * block the call when this hook cannot start, crashes or times out – for every Write, Edit and
 * MultiEdit, not only ADRs. If `node` does not start, or this file is broken or missing in
 * `$CLAUDE_PROJECT_DIR` – the folder Claude Code was started in, say with a guard branch checked
 * out there – every such call fails with `… failed; blocking because onFailure is "block"`,
 * followed by node's own error output. Agents then stop and report it; they never switch to Bash
 * writes. Recovery: `docs/agent-team.md` → "Limits of the ADR guard".
 */
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/** The decided state agents must not change. */
const BASE_REF = 'origin/main';
/** Where the `Proposed` draft must be committed before the architect decides it. */
const COMMITTED_REF = 'HEAD';
const ALLOWED = 0;
const BLOCKED = 2;
/** Rough first filter; `adrNumber` makes the exact call. Inside it, the hook fails closed. */
const ADR_DIR = /(?:^|\/)docs\/adr\//i;
/** How many links of a dangling chain the hook follows, like the OS limit for loops (ELOOP). */
const MAX_LINK_HOPS = 40;

/**
 * @param {string} subject
 * @param {string} reason
 * @returns {never}
 */
function block(subject, reason) {
  process.stderr.write(`Blocked (${subject}): ${reason}.\n`);
  process.exit(BLOCKED);
}

/** @returns {never} */
function allow() {
  process.exit(ALLOWED);
}

/** @param {string} path */
const inAdrDir = (path) => ADR_DIR.test(path.replaceAll('\\', '/'));

/** @param {string} path */
const isSymlink = (path) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;

/**
 * `path` with symlinks resolved. For a file that does not exist yet, its parent directory is
 * resolved.
 * @param {string} path
 */
function canonicalPath(path) {
  if (existsSync(path)) return realpathSync.native(path);
  const parent = dirname(path);
  return existsSync(parent) ? join(realpathSync.native(parent), basename(path)) : path;
}

/**
 * The paths a dangling symlink at `path` leads through – the link, every link after it and the
 * missing target, each with its directory resolved. Empty if `path` exists or is no link.
 * @param {string} path
 * @returns {string[]}
 */
function danglingLinkHops(path) {
  if (existsSync(path) || !isSymlink(path)) return [];
  const hops = [path];
  let link = path;
  while (hops.length <= MAX_LINK_HOPS && isSymlink(link)) {
    link = resolve(dirname(link), readlinkSync(link));
    hops.push(link);
  }
  return hops.map(canonicalPath);
}

/**
 * `path` with its file name as stored on disk; unchanged if the file does not exist.
 * @param {string} path
 * @param {(name: string, entries: string[]) => string} storedName see `adr.mjs`
 */
function withStoredName(path, storedName) {
  if (!existsSync(path)) return path;
  const dir = dirname(path);
  return join(dir, storedName(basename(path), readdirSync(dir)));
}

/**
 * The attached machine a tool call runs on (`_host`), or null for this one.
 * @param {Record<string, unknown>} toolInput
 */
function remoteHost(toolInput) {
  const host = toolInput._host;
  return host === undefined || host === null || host === '' ? null : String(host);
}

let failClosed = false;
try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const toolInput = input.tool_input ?? {};
  if (typeof toolInput.file_path !== 'string') allow();

  const requested = resolve(input.cwd ?? process.cwd(), toolInput.file_path);
  const host = remoteHost(toolInput);
  failClosed = inAdrDir(requested);
  // The local file system says nothing about a path on another machine.
  const resolved = host === null ? canonicalPath(requested) : requested;
  const danglingHops = host === null ? danglingLinkHops(requested) : [];
  failClosed ||= [resolved, ...danglingHops].some(inAdrDir);
  if (!failClosed) allow();

  if (danglingHops.length > 0) {
    block(
      'ADR link',
      `${toolInput.file_path} is a symbolic link whose target does not exist, in or into ` +
        'docs/adr/, so the hook cannot check what it writes. Write the ADR as a regular file ' +
        'under docs/adr/ instead',
    );
  }

  // Loaded inside `try`, so a broken guard module blocks ADR edits instead of letting them pass.
  const adr = await import('../../scripts/guard/adr.mjs');
  const { fileOnRef } = await import('../../scripts/guard/git.mjs');

  const path = host === null ? withStoredName(resolved, adr.storedName) : resolved;
  const number = adr.adrNumber(path) ?? adr.adrNumber(requested);
  if (!number) allow();
  const subject = `ADR-${number}`;

  if (!adr.adrNumber(path)) {
    block(
      subject,
      `${toolInput.file_path} is, or lies in, a symbolic link to ${path}, which is not an ADR ` +
        'file, so the hook cannot check it as one. Replace the link (the file, docs/adr or docs) ' +
        'with the real file or folder',
    );
  }
  if (host !== null) {
    block(
      subject,
      `the file is on the attached machine "${host}", where this hook cannot read it. Edit ` +
        "ADRs only in this session's own checkout",
    );
  }

  const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
  const after = adr.contentAfterTool(input.tool_name, toolInput, current);
  if (after === undefined) {
    block(
      subject,
      'the hook cannot tell what this call does to the ADR (old_string not in the file, an ' +
        'empty old_string on a file with content, or malformed input). Read the file again and ' +
        'retry with an old_string copied from it, or Write the whole file',
    );
  }

  const onMain = fileOnRef(path, BASE_REF);
  if (onMain.state === 'failed') {
    const inWorkingCopy = adr.protectedChange(current, after, { where: 'in the working copy' });
    if (inWorkingCopy) {
      block(
        subject,
        `${inWorkingCopy.message} is blocked: origin/main cannot be read (it is missing, or git ` +
          'failed or timed out), so the hook protects every ADR that is decided in the working ' +
          'copy. Run "git fetch origin" and retry',
      );
    }
  } else {
    const violation = adr.protectedChange(onMain.state === 'found' ? onMain.content : null, after);
    if (violation) {
      block(
        subject,
        `${violation.message} is not allowed for agents – decided ADRs on main are immutable. ` +
          'Leave this file unchanged and write a new ADR that supersedes it (template: ' +
          'docs/adr/0000-template.md); marking this one Superseded or "amended by" is up to the founder',
      );
    }
  }

  const decision = adr.decisionViolation({
    current,
    after,
    byArchitect: adr.isArchitectSubagent(input),
    committed: fileOnRef(path, COMMITTED_REF),
  });
  if (decision) block(subject, decision.message);
  allow();
} catch (error) {
  if (!failClosed) allow();
  block(
    'ADR hook',
    `the hook could not check this ADR edit (${String(error)}). Nothing was changed. Retry; if it ` +
      'keeps failing, report it – .claude/hooks/adr-status-guard.mjs or scripts/guard/ may be broken',
  );
}
