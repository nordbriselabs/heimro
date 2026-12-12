// @ts-check
/**
 * ADR rules shared by the CI gate (`scripts/guard/checks.mjs`) and the Claude Code hook
 * (`.claude/hooks/adr-status-guard.mjs`).
 *
 * The `architect` agent drafts an ADR as `Proposed` and, once the reviews are clean, decides it
 * (`Accepted` or `Rejected`) in the same pull request; the founder's gate is the merge. An ADR
 * that is decided on `main` is protected: agents never edit, rename or delete it, a changed
 * decision comes as a new ADR that supersedes it. That is why the rule compares with the base –
 * the merge base in CI, `origin/main` in the hook – and not with the working copy. Only when the
 * hook cannot read `origin/main` does it fall back to the working copy.
 *
 * Only the architect subagent sets a decided status or edits an ADR that is decided in the
 * working copy (checked in the hook, which knows the calling agent). From ADR-0012 on, every
 * decided ADR names who decided it (checked in CI).
 */

/** @typedef {import('./git.mjs').FileLookup} FileLookup */

const ADR_FILE = /(?:^|\/)docs\/adr\/(\d{4})-[^/]+\.md$/i;
const STATUS_LINE = /^\s*-\s*\*\*Status:\*\*\s*(.+?)\s*$/m;
const STATUS_WORDS = ['Proposed', 'Accepted', 'Rejected', 'Superseded', 'Deprecated'];

/** Statuses of a decided ADR. An ADR carrying one of them on `main` is protected from agents. */
export const DECIDED_STATUSES = new Set(['Accepted', 'Rejected', 'Superseded', 'Deprecated']);

/** First ADR number the architect decides; ADR-0001 to ADR-0011 were decided by the founder. */
export const FIRST_ARCHITECT_ADR = 12;

/** `agent_type` in the hook input of the only agent that decides ADRs (`.claude/agents/architect.md`). */
export const DECIDING_AGENT = 'architect';

/** The line every decided ADR from ADR-0012 on carries, as the architect fills it in. */
export const DECIDED_BY_EXAMPLE =
  '- **Decided by:** architect (agent), <YYYY-MM-DD>, after review by pr-reviewer[, security-reviewer]';

const DECIDED_BY_LINE = /^[ \t]*-[ \t]*\*\*Decided by:\*\*[ \t]*(.*?)[ \t]*$/m;
const DECISION_DATE = /\b\d{4}-\d{2}-\d{2}\b/;
const DECIDED_BY_PLACEHOLDER = /\b(?:pending|open|tbd)\b|<[^<>]*>|YYYY/i;

/** @param {string} number */
const decidedByArchitect = (number) => Number(number) >= FIRST_ARCHITECT_ADR;

/** @param {string | null} status */
const isDecided = (status) => status !== null && DECIDED_STATUSES.has(status);

/**
 * Whether a "Decided by" value is filled. A positive check – it needs the date of the decision
 * and no placeholder – so `Founder (pending)`, `–`, `n/a` or `… after review by <reviewers>` never
 * pass by accident.
 * @param {string} value
 */
const isFilledDecidedBy = (value) =>
  DECISION_DATE.test(value) && !DECIDED_BY_PLACEHOLDER.test(value);

/**
 * ADR number for a path like `docs/adr/0007-some-title.md`, or null for anything else
 * (including the template `0000-template.md`). Case-insensitive, because macOS and Windows file
 * systems are: `docs/ADR/0007-x.MD` is the same file there.
 * @param {string} path
 * @returns {string | null}
 */
export function adrNumber(path) {
  const match = ADR_FILE.exec(path.replaceAll('\\', '/'));
  if (!match || match[1] === '0000') return null;
  return match[1];
}

/**
 * The name under which the existing file `name` is stored in its directory, given the
 * directory's `entries`: `name` itself if it is one, else the entry that matches it ignoring
 * case – on a case-insensitive file system, `0012-X.MD` opens `0012-x.md`, and git only knows
 * the stored name. `name` if nothing matches.
 * @param {string} name
 * @param {string[]} entries
 */
export function storedName(name, entries) {
  if (entries.includes(name)) return name;
  const lower = name.toLowerCase();
  return entries.find((entry) => entry.toLowerCase() === lower) ?? name;
}

/**
 * First word of the `- **Status:** …` line, e.g. `Accepted` for
 * `- **Status:** Accepted – amended by ADR-0006`. Null if there is no recognisable status.
 * @param {string} content
 * @returns {string | null}
 */
export function statusWord(content) {
  const match = STATUS_LINE.exec(content);
  if (!match) return null;
  const raw = match[1].toLowerCase();
  return STATUS_WORDS.find((word) => raw.startsWith(word.toLowerCase())) ?? null;
}

/**
 * Whether a Claude Code hook input comes from a real `architect` subagent. Claude Code sets
 * `agent_type` both inside a subagent and for a main session started with `--agent architect`
 * (or `"agent": "architect"` in a settings file), but `agent_id` only inside a subagent. The
 * founder decided that a main session never counts as the architect.
 * @param {{ agent_type?: unknown, agent_id?: unknown }} hookInput
 */
export const isArchitectSubagent = (hookInput) =>
  hookInput.agent_type === DECIDING_AGENT && typeof hookInput.agent_id === 'string';

/**
 * @param {string | null} after
 * @param {boolean} renamed
 */
function changeAction(after, renamed) {
  if (renamed) return 'renaming';
  return after === null ? 'deleting' : 'editing';
}

/**
 * Whether changing an ADR from `before` to `after` touches an ADR that is decided at the base,
 * which agents may not do. Null if the change is allowed.
 *
 * `before` is the content at the base (merge base in CI, `origin/main` in the hook), null if the
 * ADR does not exist there. `after` is the new content, null for a deleted file. With `renamed`,
 * the ADR moved to another path, which removes it from its path at the base even when the
 * content stays the same. `where` names the base in the message.
 *
 * Allowed: creating an ADR, and any change to an ADR that is `Proposed` (or has no recognisable
 * status) at the base – including setting `Accepted` or `Rejected`.
 * Protected: editing, renaming or deleting an ADR that is decided at the base.
 *
 * @param {string | null} before
 * @param {string | null} after
 * @param {{ where?: string, renamed?: boolean }} [options]
 * @returns {{ message: string } | null}
 */
export function protectedChange(before, after, { where = 'on main', renamed = false } = {}) {
  if (before === null || (before === after && !renamed)) return null;
  const was = statusWord(before);
  if (!isDecided(was)) return null;
  return { message: `${changeAction(after, renamed)} an ADR that is ${was} ${where}` };
}

/**
 * @param {string | null} status
 * @param {FileLookup} committed
 * @returns {{ message: string } | null}
 */
function uncommittedDraft(status, committed) {
  if (committed.state === 'failed') {
    return {
      message:
        `setting the status to ${status} needs the ADR committed as Proposed at HEAD, but git ` +
        'could not read HEAD (no repository, or git failed or timed out). Nothing was changed; ' +
        'retry, and if it keeps failing check the checkout with "git status"',
    };
  }
  const atHead = committed.state === 'found' ? statusWord(committed.content) : null;
  if (atHead === 'Proposed') return null;
  const found = atHead === null ? 'not committed as Proposed' : atHead;
  return {
    message:
      `setting the status to ${status} needs a committed Proposed draft, but the ADR is ${found} ` +
      'at HEAD. Set "- **Status:** Proposed", commit and push it for review, then decide',
  };
}

/**
 * Whether an edit of an ADR in the working copy, from `current` (null: the file does not exist
 * yet) to `after`, breaks the decision rules. Null if the edit is allowed. The rules apply to
 * every ADR number; ADR-0001 to ADR-0011 are decided on main and protected there anyway.
 *
 * - A new ADR file never starts decided – it is drafted as `Proposed` first. Applies to everyone.
 * - An ADR that is decided in the working copy is edited only by the architect subagent: after
 *   its decision nobody else rewrites it or sets it back to `Proposed`.
 * - Setting a decided status, or switching to another one, is the architect subagent's decision,
 *   and only for an ADR committed as `Proposed` at `HEAD`. That is a committed draft; whether it
 *   was pushed or reviewed, this check cannot tell.
 *
 * @param {{ current: string | null, after: string, byArchitect: boolean, committed: FileLookup }} edit
 *   `byArchitect`: see `isArchitectSubagent`. `committed`: the ADR at `HEAD`.
 * @returns {{ message: string } | null}
 */
export function decisionViolation({ current, after, byArchitect, committed }) {
  const now = statusWord(after);
  if (current === null) {
    if (!isDecided(now)) return null;
    return {
      message:
        `a new ADR starts as Proposed, not ${now}. Write it with "- **Status:** Proposed"; ` +
        'the architect decides it once the reviews are clean',
    };
  }
  if (after === current) return null;
  const was = statusWord(current);
  if (isDecided(was) && !byArchitect) {
    return {
      message:
        `the ADR is ${was} in the working copy, and after the architect's decision only the ` +
        'architect subagent edits it. Leave the file as it is and report what should change; ' +
        'the architect sets it back to Proposed for another review',
    };
  }
  if (!isDecided(now) || now === was) return null;
  if (!byArchitect) {
    return {
      message:
        `setting the status to ${now} is the architect's decision, after the reviews – only the ` +
        'architect subagent may set it (a session started with --agent architect does not ' +
        'count). Leave the status as it is; the orchestrator hands the ADR to the architect ' +
        'once no must-fix finding is open',
    };
  }
  return uncommittedDraft(now, committed);
}

/**
 * Whether ADR `number` lacks a filled "Decided by" line although it is decided: from ADR-0012 on,
 * every decided ADR says who decided it, when and after which reviews. Filled means it carries
 * the date of the decision (`YYYY-MM-DD`) and no placeholder (`pending`, `open`, `TBD`, `<…>`,
 * `YYYY`).
 * @param {string} number
 * @param {string} content
 */
export function lacksDecidedBy(number, content) {
  if (!decidedByArchitect(number) || !isDecided(statusWord(content))) return false;
  const match = DECIDED_BY_LINE.exec(content);
  return !match || !isFilledDecidedBy(match[1]);
}

/**
 * File content after a Claude Code Write/Edit/MultiEdit call, or undefined if it cannot be
 * determined (unknown tool, malformed input, or an edit that would fail anyway).
 * @param {string} tool
 * @param {Record<string, unknown>} input
 * @param {string | null} before current file content, null if the file does not exist
 * @returns {string | undefined}
 */
export function contentAfterTool(tool, input, before) {
  if (tool === 'Write') return typeof input.content === 'string' ? input.content : undefined;
  if (tool === 'Edit') return applyEdits(before, [input]);
  if (tool === 'MultiEdit' && Array.isArray(input.edits)) return applyEdits(before, input.edits);
  return undefined;
}

/**
 * Applies edits like Claude Code does. An empty `old_string` creates the file with `new_string`;
 * Claude Code refuses it on a file that already has content.
 * @param {string | null} text
 * @param {unknown[]} edits
 * @returns {string | undefined}
 */
function applyEdits(text, edits) {
  let out = text;
  for (const edit of edits) {
    if (typeof edit !== 'object' || edit === null) return undefined;
    const {
      old_string: oldText,
      new_string: newText,
      replace_all: all,
    } = /** @type {{ old_string?: unknown, new_string?: unknown, replace_all?: unknown }} */ (edit);
    if (typeof oldText !== 'string' || typeof newText !== 'string') return undefined;
    if (oldText === '') {
      if (out !== null && out !== '') return undefined;
      out = newText;
    } else {
      if (out === null || !out.includes(oldText)) return undefined;
      out = all ? out.split(oldText).join(newText) : out.replace(oldText, () => newText);
    }
  }
  return out ?? undefined;
}

/**
 * ADR rows of the overview table in `docs/adr/README.md`: number → status cell.
 * @param {string} readme
 * @returns {Map<string, string>}
 */
export function readmeStatuses(readme) {
  const rows = new Map();
  for (const line of readme.split('\n')) {
    const cells = line.split('|').map((cell) => cell.trim());
    if (cells.length >= 4 && /^\d{4}$/.test(cells[1])) rows.set(cells[1], cells[cells.length - 2]);
  }
  return rows;
}
