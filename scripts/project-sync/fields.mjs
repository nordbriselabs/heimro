// @ts-check
/**
 * The board fields of one issue, derived only from its GitHub state (design "Project board",
 * docs/agent-team.md → "Project board"). Pure: `sync.mjs` reads the state and writes the result.
 */

/** @typedef {'Backlog'|'Bereit'|'In Arbeit'|'Blockiert'|'Wartet auf dich'|'Angehalten'|'Done'} Status */
/** @typedef {'Hoch' | 'Mittel' | 'Niedrig'} Priority */
/** @typedef {'S' | 'M' | 'L'} Size */
/**
 * A pull request that closes the issue (`Closes #N` or linked under "Development").
 * @typedef {{
 *   isDraft: boolean, state: 'OPEN' | 'CLOSED' | 'MERGED', createdAt: string, labels: string[],
 * }} ClosingPullRequest
 */
/**
 * What the board needs to know about an issue. Timestamps are ISO 8601.
 * @typedef {{
 *   state: 'OPEN' | 'CLOSED',
 *   stateReason: 'COMPLETED' | 'NOT_PLANNED' | 'DUPLICATE' | 'REOPENED' | null,
 *   closedAt: string | null,
 *   labels: string[],
 *   milestoneDueOn: string | null,
 *   closingPullRequests: ClosingPullRequest[],
 * }} IssueState
 */
/**
 * The item's field values, or that the item is archived. Dates are `YYYY-MM-DD`, the UTC date of
 * the timestamp.
 * @typedef {{ archive: true } | {
 *   archive: false, status: Status, priority: Priority | null, size: Size | null,
 *   start: string | null, target: string | null, end: string | null,
 * }} ItemFields
 */

/** Every Status option, in board order. */
export const STATUS_OPTIONS = /** @type {const} */ ([
  'Backlog',
  'Bereit',
  'In Arbeit',
  'Blockiert',
  'Wartet auf dich',
  'Angehalten',
  'Done',
]);
/** Every Priorität option, highest first. */
export const PRIORITY_OPTIONS = /** @type {const} */ (['Hoch', 'Mittel', 'Niedrig']);
/** Every Größe option, smallest first. */
export const SIZE_OPTIONS = /** @type {const} */ (['S', 'M', 'L']);

/**
 * Close reasons that take an issue off the board: it was never done, so it is not `Done`.
 * @type {IssueState['stateReason'][]}
 */
const ARCHIVED_REASONS = ['NOT_PLANNED', 'DUPLICATE'];

/**
 * Priority labels, highest first: with several labels the first one found wins.
 * @type {[string, Priority][]}
 */
const PRIORITY_LABELS = [
  ['priority:high', 'Hoch'],
  ['priority:medium', 'Mittel'],
  ['priority:low', 'Niedrig'],
];
/**
 * Size labels, largest first: with several labels the first one found wins.
 * @type {[string, Size][]}
 */
const SIZE_LABELS = [
  ['size:L', 'L'],
  ['size:M', 'M'],
  ['size:S', 'S'],
];

/**
 * The board fields of `issue`. Status takes the first rule that matches, in the order of the
 * design's table.
 * @param {IssueState} issue
 * @returns {ItemFields}
 */
export function deriveFields(issue) {
  const closed = issue.state === 'CLOSED';
  if (closed && ARCHIVED_REASONS.includes(issue.stateReason)) return { archive: true };
  return {
    archive: false,
    status: deriveStatus(issue),
    priority: firstLabelValue(issue.labels, PRIORITY_LABELS),
    size: firstLabelValue(issue.labels, SIZE_LABELS),
    start: earliestDate(issue.closingPullRequests.map(({ createdAt }) => createdAt)),
    target: issue.milestoneDueOn === null ? null : utcDate(issue.milestoneDueOn),
    // GitHub may keep the old close time of a reopened issue; an open issue has no end yet.
    end: closed && issue.closedAt !== null ? utcDate(issue.closedAt) : null,
  };
}

/**
 * @param {IssueState} issue
 * @returns {Status}
 */
function deriveStatus(issue) {
  if (issue.state === 'CLOSED') return 'Done';
  const labels = new Set(issue.labels);
  const open = issue.closingPullRequests.filter(({ state }) => state === 'OPEN');
  const openPullRequestLabels = new Set(open.flatMap(({ labels }) => labels));
  // The founder holds or asks on the pull request as often as on the issue, so `on-hold` and
  // `needs-decision` count on either; the other labels only on the issue.
  /** @param {string} label */
  const onIssueOrOpenPullRequest = (label) => labels.has(label) || openPullRequestLabels.has(label);
  if (onIssueOrOpenPullRequest('on-hold')) return 'Angehalten';
  // A pull request out of draft waits for the founder's review or merge.
  if (onIssueOrOpenPullRequest('needs-decision') || open.some(({ isDraft }) => !isDraft)) {
    return 'Wartet auf dich';
  }
  if (labels.has('blocked')) return 'Blockiert';
  if (open.some(({ isDraft }) => isDraft)) return 'In Arbeit';
  if (labels.has('ready')) return 'Bereit';
  return 'Backlog';
}

/**
 * The value of the first entry of `table` whose label `labels` has.
 * @template T
 * @param {string[]} labels
 * @param {[string, T][]} table
 * @returns {T | null}
 */
function firstLabelValue(labels, table) {
  const match = table.find(([label]) => labels.includes(label));
  return match === undefined ? null : match[1];
}

/**
 * The UTC date of the earliest of `timestamps`, or `null` if there is none.
 * @param {string[]} timestamps
 * @returns {string | null}
 */
function earliestDate(timestamps) {
  if (timestamps.length === 0) return null;
  return utcDate(Math.min(...timestamps.map((timestamp) => Date.parse(timestamp))));
}

/**
 * `YYYY-MM-DD` of an ISO 8601 timestamp or epoch milliseconds, in UTC. Throws a `RangeError` on
 * an invalid time, so a run fails instead of writing a wrong date.
 * @param {string | number} time
 */
function utcDate(time) {
  return new Date(time).toISOString().slice(0, 10);
}
