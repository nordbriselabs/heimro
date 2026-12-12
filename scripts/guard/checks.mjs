// @ts-check
/** Guardrail and ADR checks on a git checkout. Run via `cli.mjs`. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  adrNumber,
  DECIDED_BY_EXAMPLE,
  lacksDecidedBy,
  protectedChange,
  readmeStatuses,
  statusWord,
} from './adr.mjs';
import {
  changedFiles,
  changedModes,
  commitsTouching,
  diffZeroContext,
  resolveBase,
  showFile,
  trackedFiles,
  trackedSymlinks,
} from './git.mjs';
import {
  addedLinesByFile,
  checkAddedLines,
  checkChanges,
  checkCoreImports,
  checkDrizzleJournal,
  checkMigrationStatements,
  checkSymlinks,
  DRIZZLE_JOURNAL,
  error,
  isCodeFile,
  isForbiddenFile,
  warning,
} from './rules.mjs';

/**
 * @typedef {import('./rules.mjs').Finding} Finding
 * @typedef {{ findings: Finding[], base: string | null }} Result
 */

const ADR_README = 'docs/adr/README.md';
/** The GitHub account agents act as. Every commit of a PR it opened counts as an agent's. */
const AGENT_LOGIN = 'nordbrise-agent';
/** `docs`, `docs/adr` and everything in it. A link there would let ADRs live elsewhere. */
const ADR_LOCATION = /^docs$|^docs\/adr(?:\/|$)/i;

/**
 * True for commits made by an AI agent. Claude Code adds a `Co-Authored-By: Claude …` trailer
 * to every commit it makes (and `Claude-Session:` in cloud sessions).
 * @param {string} message
 */
export function isAgentCommit(message) {
  return (
    /^co-authored-by:.*(?:\bclaude\b|noreply@anthropic\.com)/im.test(message) ||
    /^claude-session:/im.test(message)
  );
}

/**
 * Code guardrails: whole-tree checks always, diff checks against the merge base when known.
 * @param {{ cwd: string, base?: string }} options
 * @returns {Result}
 */
export function runGuardrails({ cwd, base }) {
  /** @type {Finding[]} */
  const findings = [];

  for (const file of trackedFiles(cwd)) {
    if (isForbiddenFile(file)) {
      findings.push(
        error('forbidden-file', file, 'Secrets, keys and .env files are never committed.'),
      );
    }
  }

  for (const file of trackedFiles(cwd, ['packages/home-core/src'])) {
    if (!isCodeFile(file) || !existsSync(join(cwd, file))) continue;
    findings.push(...checkCoreImports(file, readFileSync(join(cwd, file), 'utf8')));
  }

  const mergeBase = resolveBase(cwd, base);
  if (mergeBase) {
    const changes = changedFiles(cwd, mergeBase);
    findings.push(...checkChanges(changes));
    findings.push(...checkSymlinks(changedModes(cwd, mergeBase)));
    findings.push(...checkMigrationStatements(changes, (path) => showFile(cwd, 'HEAD', path)));
    findings.push(
      ...checkDrizzleJournal(
        showFile(cwd, mergeBase, DRIZZLE_JOURNAL),
        showFile(cwd, 'HEAD', DRIZZLE_JOURNAL),
      ),
    );
    findings.push(...checkAddedLines(addedLinesByFile(diffZeroContext(cwd, mergeBase))));
  }
  return { findings, base: mergeBase };
}

/**
 * ADR approval: no symbolic link in `docs/adr/` (or as `docs/adr` or `docs`), the README table
 * matches the ADR files and every decided ADR from ADR-0012 on has a filled "Decided by" line;
 * against the merge base, no ADR in the change is still `Proposed` (it waits for the architect's
 * decision), and no agent commit edits, renames or deletes an ADR that is decided at the merge
 * base. An agent commit carries the Claude Code trailers; when `PR_AUTHOR` in `env` (CI sets it
 * to the PR's author) is `nordbrise-agent`, every commit in the range counts as one, so removing
 * the trailers does not help.
 * @param {{ cwd: string, base?: string, env?: Record<string, string | undefined> }} options
 * @returns {Result}
 */
export function runAdrGate({ cwd, base, env = process.env }) {
  const agentPullRequest = env.PR_AUTHOR?.toLowerCase() === AGENT_LOGIN;
  /** @type {Finding[]} */
  const findings = [];
  const adrFiles = trackedFiles(cwd, ['docs/adr']).filter((file) => adrNumber(file));

  const readmePath = join(cwd, ADR_README);
  const rows = existsSync(readmePath)
    ? readmeStatuses(readFileSync(readmePath, 'utf8'))
    : new Map();
  for (const link of trackedSymlinks(cwd).filter((path) => ADR_LOCATION.test(path))) {
    findings.push(
      error(
        'adr-symlink',
        link,
        `${link} is a symbolic link. docs/, docs/adr/ and the ADRs must be regular folders and ` +
          'files, so the ADR hook and this check see the file that changes. Replace the link ' +
          'with what it points to.',
      ),
    );
  }

  const numbers = new Set();
  for (const file of adrFiles) {
    const number = /** @type {string} */ (adrNumber(file));
    numbers.add(number);
    const content = readFileSync(join(cwd, file), 'utf8');
    const status = statusWord(content);
    if (lacksDecidedBy(number, content)) {
      findings.push(
        error(
          'adr-decided-by',
          file,
          `ADR-${number} is ${status} but has no filled "Decided by" line. A filled line ` +
            'carries the date of the decision and no placeholder (pending, open, TBD, <…>). ' +
            `Write "${DECIDED_BY_EXAMPLE}" below the Scope line, with the real date and reviewers.`,
        ),
      );
    }
    const row = rows.get(number);
    if (row === undefined) {
      findings.push(error('adr-readme', ADR_README, `ADR-${number} is missing from the table.`));
    } else if (status && !row.toLowerCase().startsWith(status.toLowerCase())) {
      findings.push(
        warning(
          'adr-readme',
          ADR_README,
          `ADR-${number} is "${status}" in its file but "${row}" in the table – sync the table.`,
        ),
      );
    }
  }
  for (const number of rows.keys()) {
    if (!numbers.has(number)) {
      findings.push(error('adr-readme', ADR_README, `ADR-${number} is listed but has no file.`));
    }
  }

  const mergeBase = resolveBase(cwd, base);
  if (!mergeBase) return { findings, base: null };

  for (const change of changedFiles(cwd, mergeBase)) {
    const oldPath = change.oldPath ?? change.path;
    const number = adrNumber(change.path) ?? adrNumber(oldPath);
    if (!number) continue;

    const before = change.status === 'A' ? null : showFile(cwd, mergeBase, oldPath);
    const after = change.status === 'D' ? null : showFile(cwd, 'HEAD', change.path);

    if (after !== null) {
      const status = statusWord(after);
      if (!status) {
        findings.push(
          error('adr-status', change.path, `ADR-${number} has no valid "- **Status:**" line.`),
        );
      } else if (status === 'Proposed') {
        findings.push(
          error(
            'adr-pending',
            change.path,
            `ADR-${number} is Proposed and waits for the architect's decision after review. ` +
              'Once the reviews have no open must-fix findings, the architect sets Accepted or ' +
              'Rejected; this check turns green then.',
          ),
        );
      }
    }

    const renamed = change.status === 'R';
    const violation = protectedChange(before, after, { renamed });
    if (!violation) continue;
    const fix = renamed
      ? `Rename it back to ${oldPath} and keep the content it has on main.`
      : 'Undo that change and write a new ADR that supersedes this one.';
    const commits = commitsTouching(cwd, mergeBase, [...new Set([oldPath, change.path])]);
    for (const commit of commits) {
      const byAgent = isAgentCommit(commit.message)
        ? 'was made by an agent'
        : agentPullRequest && `is part of a pull request by ${AGENT_LOGIN}`;
      if (!byAgent) continue;
      findings.push(
        error(
          'adr-protected',
          oldPath,
          `ADR-${number}: ${violation.message} is not allowed for agents, but commit ` +
            `${commit.sha.slice(0, 7)} ${byAgent}. ${fix}`,
        ),
      );
    }
  }
  return { findings, base: mergeBase };
}
