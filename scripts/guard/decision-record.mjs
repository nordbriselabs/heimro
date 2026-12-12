// @ts-check
/**
 * The record of founder decisions that lets the team merge a scope change in a spec (ADR-0024,
 * point 3, variant B), as pure functions over the PR body and the data GitHub returned:
 *
 * - {@link bindingIssues}: the issues whose threads count, from the closing lines of the body;
 * - {@link unboundClosingProblem}: whether the title or a commit message closes another issue;
 * - {@link hiddenRecordProblem}: whether a comment, code fence or raw HTML hides a closing line or
 *   the record;
 * - {@link parseDecisionRecord}: the links in `## Festgehaltene Gründer-Entscheidungen`;
 * - {@link decisionCommentProblem}: whether one linked comment is a founder decision;
 * - {@link founderActivityProblem}: whether later founder activity or a change request holds the
 *   PR.
 *
 * Every function fails closed: anything it cannot place is a problem, never a pass. Pure: no
 * file system, no network. `founder-decision.mjs` does the reads.
 */
import { DECISION_CUTOFF, FOUNDER } from './gate.mjs';

/** Every CRLF and every lone CR: GitHub renders both as a line break. */
const LINE_BREAK = /\r\n?/g;
/** A binding line as a whole line (ADR-0024, point 3): keyword in any case, one space, `#<n>`. */
const BINDING_LINE =
  /^(?:close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved) #(\d+)\s*$/i;
/** A closing keyword GitHub knows, as a whole word in any case. */
const CLOSING_KEYWORD = String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b`;
/** What may stand between a keyword and its reference: anything but a letter or digit. */
const REFERENCE_GAP = '[^A-Za-z0-9\\n]*';
/**
 * The start of anything GitHub might link as an issue: `#n`, `GH-n`, `owner/repo#n`, a URL.
 * Owner and repository are bounded by GitHub's own limits (39 and 100 characters) and the owner
 * starts with a letter or digit, so no part can take what the gap takes: each regex built from it
 * runs in linear time, also on a line of 65 000 dashes.
 */
const REFERENCE_START = String.raw`(?:#\d|gh-\d|[A-Za-z0-9][\w.-]{0,38}\/[\w.-]{1,100}#\d|https?:\/\/|www\.|github\.com\/)`;
/**
 * A closing keyword followed by anything GitHub might link, with only punctuation or whitespace
 * in between, anywhere in a line. Matched on every line that is not a binding line, so
 * `Closes: #5`, `Fixes GH-9`, `fixes owner/repo#5`, a URL and a keyword mid-line are caught;
 * over-inclusive on purpose.
 */
const OTHER_CLOSING = new RegExp(CLOSING_KEYWORD + REFERENCE_GAP + REFERENCE_START, 'i');
/** A line that ends with a closing keyword: GitHub may read the next line's start as its target. */
const KEYWORD_AT_END = new RegExp(`${CLOSING_KEYWORD}${REFERENCE_GAP}$`, 'i');
/** A line that starts with a reference, after punctuation or whitespace. */
const REFERENCE_AT_START = new RegExp(`^${REFERENCE_GAP}${REFERENCE_START}`, 'i');
const ANY_CLOSING_KEYWORD = new RegExp(CLOSING_KEYWORD, 'i');
/** A `GH-<n>` reference anywhere, in any case, as `gate.mjs` reads it. */
const GH_REFERENCE = /gh-\d/i;
/** At most this many counted issues (ADR-0024, point 3). */
export const MAX_BINDING_ISSUES = 3;
/** The record's heading line, exactly. */
export const RECORD_HEADING = '## Festgehaltene Gründer-Entscheidungen';
/** Any heading that reads like the record's, so a look-alike second one is seen. */
const RECORD_HEADING_LIKE = /^ {0,3}#{1,6}[ \t]*festgehaltene[ \t]+gründer-entscheidungen\b/i;
/** The end of the record section: the next level-2 heading. */
const SECTION_END = /^## /;
/**
 * One record line: `- <comment URL>`, optionally ` – <text>` (en dash). The text may not name
 * another URL or start raw HTML, so each line carries exactly the one link the guard checks.
 */
const RECORD_LINE =
  /^- (https:\/\/github\.com\/nordbriselabs\/home-platform\/(issues|pull)\/(\d{1,9})#issuecomment-(\d{1,15}))(?: – ([^<>]+))?$/;
/** A note may name no URL, no Markdown link and no path, so it links nothing GitHub resolves. */
const LINK_IN_TEXT = /:\/\/|www\.|\[|\]\(|^\s*\//i;
/** At least one and at most this many links (ADR-0024, point 3). */
export const MAX_RECORD_LINKS = 20;
const ISSUE_API_URL = 'https://api.github.com/repos/nordbriselabs/home-platform/issues/';
/** Agent footers in all their variants, also as the bare link of a footer. */
const AGENT_FOOTER = /claude\s*code|claude\.ai\/code|claude\.com\/claude-code/i;
/**
 * Characters that render as nothing or only mark another: every format character (`\p{Cf}`:
 * zero-width space and joiners, direction marks, BOM, soft hyphen, …), every non-spacing mark
 * (`\p{Mn}`) and the variation selectors.
 */
const INVISIBLE = /[\p{Cf}\p{Mn}\u{FE00}-\u{FE0F}]/gu;
/** An HTML comment, also one left open to the end; it goes before tags, which may nest in it. */
const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
/** A Markdown inline link: its text and its destination. */
const MARKDOWN_LINK = /\[([^[\]]*)\]\(([^()]*)\)/g;
/** Numeric entities; browsers also decode one without the closing semicolon. */
const NUMERIC_ENTITY = /&#(?:x([0-9a-f]{1,6})|(\d{1,7}));?/gi;
/** Named entities go: `&nbsp;` and the like render as space, which the footer pattern allows. */
const NAMED_ENTITY = /&[a-z][a-z0-9]{0,31};/gi;
/** Markdown emphasis and code marks, backslash escapes and HTML tags or comments. */
const MARKUP = /[*_~`\\]|<[^<>]*>/g;
const MAX_CODE_POINT = 0x10ffff;
/** The founder's sign that a comment records a decision: case-sensitive, ASCII colon. */
const DECISION_MARKER = 'Entscheidung:';
const LEADING_WHITESPACE = /^\s+/;
/** The timestamps GitHub returns. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const CHANGES_REQUESTED = 'CHANGES_REQUESTED';
const DISMISSED = 'DISMISSED';
const APPROVED = 'APPROVED';
const REVIEW_DISMISSED_EVENT = 'review_dismissed';

/**
 * @typedef {{ url: string, kind: 'issues' | 'pull', thread: number, commentId: string }} DecisionLink
 *   One link of the record: the comment URL, the thread it names and the comment ID.
 * @typedef {{ id: string, createdAt: number }} Decision A verified decision: comment ID and
 *   `created_at` in milliseconds.
 * @typedef {{
 *   decisions: Decision[],
 *   comments: unknown[],
 *   reviews: unknown[],
 *   reviewComments: unknown[],
 *   timeline: unknown[],
 * }} Activity What GitHub lists for the PR: the issue comments of every counted thread, the
 *   reviews, the review comments and the PR's timeline (for `review_dismissed` events).
 */

/**
 * `text` with every CRLF and lone CR turned into LF.
 * @param {string} text
 */
export const normalizeLineBreaks = (text) => text.replace(LINE_BREAK, '\n');

/**
 * The text in which line `index` of `lines` may close an issue, or null if it closes none: the
 * line itself when a closing keyword precedes a reference on it (also `GH-<n>` anywhere on a line
 * with a keyword), or the line joined with the next when it ends with a keyword and the next
 * starts with a reference. A binding line counts as well; the callers tell it apart.
 * @param {string[]} lines
 * @param {number} index
 * @returns {string | null}
 */
function closingText(lines, index) {
  const line = lines[index];
  const next = lines[index + 1] ?? '';
  if (KEYWORD_AT_END.test(line) && REFERENCE_AT_START.test(next)) return `${line} ${next}`;
  if (OTHER_CLOSING.test(line)) return line;
  return ANY_CLOSING_KEYWORD.test(line) && GH_REFERENCE.test(line) ? line : null;
}

/**
 * The issues whose threads count for a PR that changes `docs/specs/`: those named by a binding
 * line of `body`, each once. A closing keyword in any other form, a number that is no positive
 * whole number, or more than {@link MAX_BINDING_ISSUES} issues leave the PR to the founder.
 * @param {string} body the PR description
 * @returns {{ issues: number[] } | { reason: string }}
 */
export function bindingIssues(body) {
  /** @type {Set<number>} */
  const issues = new Set();
  const lines = normalizeLineBreaks(body).split('\n');
  for (const [index, line] of lines.entries()) {
    const binding = BINDING_LINE.exec(line);
    if (binding === null) {
      const closing = closingText(lines, index);
      if (closing !== null) {
        return {
          reason:
            `its description names an issue to close in another form than a line \`Closes #N\` ` +
            `(${JSON.stringify(closing.trim().slice(0, 80))}), so the guard cannot tell which ` +
            'threads GitHub links',
        };
      }
      continue;
    }
    const number = Number(binding[1]);
    if (!Number.isSafeInteger(number) || number < 1) {
      return { reason: `its line ${JSON.stringify(line.trim())} names no valid issue number` };
    }
    issues.add(number);
  }
  if (issues.size > MAX_BINDING_ISSUES) {
    return { reason: `it closes more than ${MAX_BINDING_ISSUES} issues` };
  }
  return { issues: [...issues] };
}

/**
 * A reference GitHub may close that names no plain `#n`: another repository, a URL or `GH-<n>`.
 */
const FOREIGN_REFERENCE = /\/[\w.-]+#\d|https?:\/\/|www\.|github\.com\/|gh-\d/i;
const PLAIN_REFERENCE = /#(\d+)/g;
/**
 * The longest title or commit-message line the guard scans. Real lines are far shorter; the cap
 * bounds the work on a crafted one, which goes to the founder instead.
 */
export const MAX_SCANNED_LINE = 1000;

/**
 * Why the PR title or a commit message closes an issue that `issues` – the counted issues of the
 * body – does not hold, or null. The squash merge puts every commit message into the commit on
 * `main`, so a closing keyword there closes an issue as well. A line with a closing keyword in any
 * form (the broad detection of {@link bindingIssues}, a keyword at the end of a line joined with
 * the next) may name only counted issues as `#n`; a reference to another repository, a URL or
 * `GH-<n>` on such a line, or a line longer than {@link MAX_SCANNED_LINE}, leaves the PR to the
 * founder.
 * @param {{ title: string, messages: string[], issues: number[] }} texts
 * @returns {string | null}
 */
export function unboundClosingProblem({ title, messages, issues }) {
  const counted = new Set(issues);
  const sources = [
    { where: 'its title', text: title },
    ...messages.map((text) => ({ where: 'a commit message', text })),
  ];
  for (const { where, text } of sources) {
    const lines = normalizeLineBreaks(text).split('\n');
    if (lines.some((line) => line.length > MAX_SCANNED_LINE)) {
      return `${where} has a line longer than ${MAX_SCANNED_LINE} characters, which the guard does not scan`;
    }
    for (const index of lines.keys()) {
      const closing = closingText(lines, index);
      if (closing === null) continue;
      const plain = [...closing.matchAll(PLAIN_REFERENCE)].map(([, number]) => Number(number));
      if (FOREIGN_REFERENCE.test(closing) || plain.some((number) => !counted.has(number))) {
        return (
          `${where} closes an issue that no line \`Closes #N\` of its description names ` +
          `(${JSON.stringify(closing.trim().slice(0, 80))}), so the guard does not read that thread`
        );
      }
    }
  }
  return null;
}

/** A fence opener: up to three spaces, then three or more backticks or tildes. */
const FENCE_OPENER = /^ {0,3}(`{3,}|~{3,})/;
/**
 * A backtick run with a backtick in its info string: CommonMark (§4.5) reads it as no fence
 * opener, so it is plain text here – but a renderer may disagree, so it also counts as
 * {@link AMBIGUOUS_MARKUP} (as in `spec-content.mjs`).
 */
const BACKTICK_RUN_WITH_BACKTICK = /^ {0,3}`{3,}[^`]+`/;
/** A fence closer: the run alone on its line, followed by nothing but spaces or tabs. */
const FENCE_CLOSER = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const COMMENT_OPEN = '<!--';
const COMMENT_CLOSE = '-->';
/**
 * Raw HTML that may hide the lines after it, with ends this parser does not track: a declaration
 * (`<!` and a letter), CDATA, a processing instruction (`<?`), and `<script`, `<style`,
 * `<textarea`, `<pre` and `<details`.
 */
const HIDING_HTML = /<!(?:[A-Za-z]|\[CDATA\[)|<\?|<(?:script|style|textarea|pre|details)\b/i;

/**
 * Whether `line` is a fence closer for the open `fence` run: same character, at least as long.
 * @param {string} line
 * @param {string} fence
 */
function closesFence(line, fence) {
  const closer = FENCE_CLOSER.exec(line);
  return closer !== null && closer[1][0] === fence[0] && closer[1].length >= fence.length;
}

/**
 * Per line of `lines`, whether an HTML comment or a code fence touches it: the line starts inside
 * one, opens or closes a fence, or holds `<!--` or `-->` outside a fence.
 * @param {string[]} lines
 * @returns {boolean[]}
 */
function hiddenLines(lines) {
  /** @type {string | null} */
  let fence = null;
  let inComment = false;
  return lines.map((line) => {
    if (fence !== null) {
      if (closesFence(line, fence)) fence = null;
      return true;
    }
    const opener =
      inComment || BACKTICK_RUN_WITH_BACKTICK.test(line) ? null : FENCE_OPENER.exec(line);
    if (opener !== null) {
      fence = opener[1];
      return true;
    }
    const startsHidden = inComment;
    let rest = line;
    let marked = false;
    for (;;) {
      const marker = inComment ? COMMENT_CLOSE : COMMENT_OPEN;
      const at = rest.indexOf(marker);
      if (at < 0) break;
      marked = true;
      inComment = !inComment;
      rest = rest.slice(at + marker.length);
    }
    return startsHidden || marked;
  });
}

/**
 * The index of the first line of `lines` with {@link HIDING_HTML} or
 * {@link BACKTICK_RUN_WITH_BACKTICK}, or `lines.length` if none has. Inside code fences as well,
 * which is stricter than needed.
 * @param {string[]} lines
 */
function firstAmbiguousLine(lines) {
  const index = lines.findIndex(
    (line) => HIDING_HTML.test(line) || BACKTICK_RUN_WITH_BACKTICK.test(line),
  );
  return index < 0 ? lines.length : index;
}

/**
 * Why `body` hides a binding line or the record from the reader, or null: a line that
 * {@link bindingIssues} or {@link parseDecisionRecord} reads – a binding line, a heading like the
 * record's, or a line of the record section – that an HTML comment or a code fence touches, or
 * that comes on or after raw HTML which may hide it ({@link HIDING_HTML}) or a backtick run a
 * renderer may read as a fence. GitHub links no issue from there and shows no record, so the guard
 * would read threads and links the founder never sees. Comments elsewhere, such as those of the PR
 * template, do not matter.
 * @param {string} body the PR description
 * @returns {string | null}
 */
export function hiddenRecordProblem(body) {
  const lines = normalizeLineBreaks(body).split('\n');
  const hidden = hiddenLines(lines);
  const ambiguousFrom = firstAmbiguousLine(lines);
  let inRecord = false;
  for (const [index, line] of lines.entries()) {
    if (RECORD_HEADING_LIKE.test(line)) inRecord = true;
    else if (SECTION_END.test(line)) inRecord = false;
    const read = inRecord || BINDING_LINE.test(line);
    if (read && (hidden[index] || index >= ambiguousFrom)) {
      return (
        'its description has a closing line or decision record that an HTML comment, a code ' +
        `fence or raw HTML touches or may hide (${JSON.stringify(line.trim().slice(0, 80))})`
      );
    }
  }
  return null;
}

/**
 * The links of the decision record in `body`: the section under exactly
 * {@link RECORD_HEADING} up to the next `## ` line, every non-empty line a link of the form
 * {@link RECORD_LINE}, 1 to {@link MAX_RECORD_LINKS} links, each once.
 * @param {string} body the PR description
 * @returns {{ links: DecisionLink[] } | { reason: string }}
 */
export function parseDecisionRecord(body) {
  const lines = normalizeLineBreaks(body).split('\n');
  const headings = lines.filter((line) => RECORD_HEADING_LIKE.test(line));
  const start = lines.indexOf(RECORD_HEADING);
  if (start < 0 || headings.length !== 1) {
    return {
      reason:
        headings.length > 1
          ? `its description has more than one "${RECORD_HEADING}" heading`
          : `its description has no "${RECORD_HEADING}" section`,
    };
  }
  /** @type {DecisionLink[]} */
  const links = [];
  for (const line of lines.slice(start + 1)) {
    if (SECTION_END.test(line)) break;
    if (line === '') continue;
    const link = recordLine(line);
    if (link === null) {
      return {
        reason: `its decision record has a line that is not \`- <comment link>\`: ${JSON.stringify(line.slice(0, 80))}`,
      };
    }
    if (links.some(({ url }) => url === link.url)) {
      return { reason: `its decision record lists ${link.url} twice` };
    }
    links.push(link);
  }
  if (links.length === 0 || links.length > MAX_RECORD_LINKS) {
    return {
      reason: `its decision record has ${links.length} links, not 1 to ${MAX_RECORD_LINKS}`,
    };
  }
  return { links };
}

/**
 * One record line as a link, or null if it is none.
 * @param {string} line
 * @returns {DecisionLink | null}
 */
function recordLine(line) {
  const match = RECORD_LINE.exec(line);
  if (match === null) return null;
  const [, url, kind, thread, commentId, text] = match;
  if (text !== undefined && LINK_IN_TEXT.test(text)) return null;
  return {
    url,
    kind: kind === 'pull' ? 'pull' : 'issues',
    thread: Number(thread),
    commentId,
  };
}

/**
 * Whether `value` is a JSON object (not an array, not null).
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A GitHub timestamp in milliseconds, or null if `value` is none.
 * @param {unknown} value
 */
function timestamp(value) {
  if (typeof value !== 'string' || !TIMESTAMP.test(value)) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

/**
 * Why the comment GitHub returned for `link` is no founder decision that may back this PR, or
 * null if it is one. `threads` are the PR's number and its counted issues.
 * @param {unknown} comment the answer of `issues/comments/<id>`
 * @param {DecisionLink} link
 * @param {Set<number>} threads
 * @returns {string | null}
 */
export function decisionCommentProblem(comment, link, threads) {
  if (!isRecord(comment)) return `${link.url} is no comment`;
  const problem = [
    threadProblem(comment, link, threads),
    authorProblem(comment),
    timeProblem(comment),
    bodyProblem(comment),
  ].find((found) => found !== null);
  return problem === undefined ? null : `${link.url} ${problem}`;
}

/**
 * @param {Record<string, unknown>} comment
 * @param {DecisionLink} link
 * @param {Set<number>} threads
 */
function threadProblem(comment, link, threads) {
  if (comment.html_url !== link.url) return 'is not where GitHub shows that comment';
  if (comment.issue_url !== `${ISSUE_API_URL}${link.thread}`) {
    return 'belongs to another thread than the link names';
  }
  if (!threads.has(link.thread)) {
    return 'is in a thread that does not count: neither this PR nor an open issue it closes';
  }
  return null;
}

/** @param {Record<string, unknown>} comment */
function authorProblem({ user, performed_via_github_app: app }) {
  const author = isRecord(user) ? user : {};
  const founder =
    author.id === FOUNDER.id && author.login === FOUNDER.login && author.type === 'User';
  if (!founder) return "is not written by the founder's own account";
  return app === null ? null : 'was posted through an app, not by the founder';
}

/** @param {Record<string, unknown>} comment */
function timeProblem({ created_at: created, updated_at: updated }) {
  const createdAt = timestamp(created);
  const cutoff = /** @type {number} */ (timestamp(DECISION_CUTOFF));
  if (createdAt === null || createdAt < cutoff) {
    return `was written before ${DECISION_CUTOFF} or at an unreadable time`;
  }
  return updated === created ? null : 'was edited, which voids it as a decision';
}

/**
 * The readings of `text` the footer check tries: as written; with numeric entities decoded and
 * named entities and invisible characters removed; that again without HTML comments and markup;
 * and that with each Markdown link as `text url` and as its text alone. Each reading only widens
 * what counts as a footer, so over-stripping is safe.
 * @param {string} text
 * @returns {string[]}
 */
function footerReadings(text) {
  const decoded = text
    .replace(NUMERIC_ENTITY, (entity, hex, decimal) => {
      const codePoint = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
      return codePoint <= MAX_CODE_POINT ? String.fromCodePoint(codePoint) : entity;
    })
    .replace(NAMED_ENTITY, '')
    .replace(INVISIBLE, '');
  const unmarked = decoded.replace(HTML_COMMENT, '').replace(MARKUP, '');
  return [
    text,
    decoded,
    unmarked,
    unmarked.replace(MARKDOWN_LINK, '$1 $2'),
    unmarked.replace(MARKDOWN_LINK, '$1'),
  ];
}

/** @param {Record<string, unknown>} comment */
function bodyProblem({ body }) {
  if (typeof body !== 'string') return 'has no readable text';
  if (footerReadings(body).some((reading) => AGENT_FOOTER.test(reading))) {
    return 'carries an agent footer ("Claude Code")';
  }
  const firstLine = normalizeLineBreaks(body).split('\n')[0].replace(LEADING_WHITESPACE, '');
  return firstLine.startsWith(DECISION_MARKER)
    ? null
    : `does not start with "${DECISION_MARKER}" on its first line`;
}

/**
 * Whether a GitHub user is the founder by ID or login – for activity, either one counts.
 * @param {unknown} user
 */
function isFounderByIdOrLogin(user) {
  if (!isRecord(user)) return false;
  const login = typeof user.login === 'string' ? user.login.toLowerCase() : null;
  return user.id === FOUNDER.id || login === FOUNDER.login.toLowerCase();
}

/**
 * A founder item: what it is, and the latest time it shows, null if GitHub gave none readable.
 * @typedef {{ what: string, time: number | null }} FounderItem
 */

/**
 * The founder's issue and review comments as items, each with the later of `created_at` and
 * `updated_at`; a linked decision is no item. Throws on an entry that is not an object.
 * @param {unknown[]} comments
 * @param {Set<string>} linked comment IDs of the record
 * @param {string} kind for the message
 * @returns {FounderItem[]}
 */
function founderComments(comments, linked, kind) {
  return comments.flatMap((comment) => {
    if (!isRecord(comment)) throw new Error(`a ${kind} has an unexpected shape`);
    if (!isFounderByIdOrLogin(comment.user) || linked.has(String(comment.id))) return [];
    const created = timestamp(comment.created_at);
    const updated = timestamp(comment.updated_at);
    const time = created === null || updated === null ? null : Math.max(created, updated);
    return [{ what: `the founder's ${kind} ${String(comment.html_url ?? comment.id)}`, time }];
  });
}

/**
 * Whether a GitHub user is the founder by ID and exact login – for anything that lifts a hold.
 * @param {unknown} user
 */
function isFounderByIdAndLogin(user) {
  return isRecord(user) && user.id === FOUNDER.id && user.login === FOUNDER.login;
}

/**
 * A founder review: its ID, state, `submitted_at`, and whether ID and exact login both match.
 * @typedef {{ id: unknown, state: unknown, time: number | null, exact: boolean }} FounderReview
 */

/**
 * The founder's reviews by ID or login. Throws on an entry that is not an object.
 * @param {unknown[]} reviews
 * @returns {FounderReview[]}
 */
function founderReviews(reviews) {
  return reviews.flatMap((review) => {
    if (!isRecord(review)) throw new Error('a review has an unexpected shape');
    if (!isFounderByIdOrLogin(review.user)) return [];
    return [
      {
        id: review.id,
        state: review.state,
        time: timestamp(review.submitted_at),
        exact: isFounderByIdAndLogin(review.user),
      },
    ];
  });
}

/**
 * Whether the PR's timeline shows that the founder – by ID and login – dismissed review `id`.
 * An event GitHub returns in another shape does not count.
 * @param {unknown[]} timeline
 * @param {unknown} id
 */
function dismissedByFounder(timeline, id) {
  return timeline.some((event) => {
    if (!isRecord(event) || event.event !== REVIEW_DISMISSED_EVENT) return false;
    const review = isRecord(event.dismissed_review) ? event.dismissed_review : {};
    return typeof id === 'number' && review.review_id === id && isFounderByIdAndLogin(event.actor);
  });
}

/**
 * A founder change request that still holds the PR, or null. A review in `CHANGES_REQUESTED`, or
 * one now `DISMISSED` (it may have been one), counts as replaced only when the founder dismissed
 * it, or approved strictly after it – both by ID and exact login. A decision never replaces it.
 * @param {FounderReview[]} reviews
 * @param {unknown[]} timeline
 * @returns {string | null}
 */
function changeRequestProblem(reviews, timeline) {
  const approvalTimes = reviews.flatMap(({ state, time, exact }) =>
    state === APPROVED && exact && time !== null ? [time] : [],
  );
  const held = reviews.find(({ id, state, time }) => {
    if (state !== CHANGES_REQUESTED && state !== DISMISSED) return false;
    if (state === DISMISSED && dismissedByFounder(timeline, id)) return false;
    // Without a readable time no approval can be shown to come after it.
    return time === null || !approvalTimes.some((approved) => approved > time);
  });
  if (held === undefined) return null;
  return (
    `the founder's review ${String(held.id)} (${String(held.state)}) requests changes and is ` +
    'neither dismissed by the founder nor followed by a founder approval; a decision never lifts it'
  );
}

/**
 * Why later founder activity holds a PR whose record has the verified `decisions`, or null.
 * Founder activity is every comment, review and review comment by the founder's ID or login;
 * each counts with the latest time it shows. Let T be the oldest decision: an unlinked item at or
 * after T – or one without a readable time – holds the PR unless a linked decision was created
 * strictly after it. A founder change request holds it whatever the decisions say. Throws when
 * GitHub returned an entry that is not an object.
 * @param {Activity} activity
 * @returns {string | null}
 */
export function founderActivityProblem({ decisions, comments, reviews, reviewComments, timeline }) {
  if (decisions.length === 0) return 'the decision record has no verified decision';
  const reviewsByFounder = founderReviews(reviews);
  const changeRequest = changeRequestProblem(reviewsByFounder, timeline);
  if (changeRequest !== null) return changeRequest;
  const linked = new Set(decisions.map(({ id }) => id));
  // An item at or after T blocks unless a decision is strictly newer. Every decision is at or
  // after T, so this is exactly: an item at or after the newest decision blocks.
  const newest = Math.max(...decisions.map(({ createdAt }) => createdAt));
  /** @type {FounderItem[]} */
  const items = [
    ...founderComments(comments, linked, 'comment'),
    ...founderComments(reviewComments, linked, 'review comment'),
    ...reviewsByFounder.map(({ id, state, time }) => ({
      what: `the founder's review ${String(id)} (${String(state)})`,
      time,
    })),
  ];
  const blocking = items.find(({ time }) => time === null || time >= newest);
  if (blocking === undefined) return null;
  const when =
    blocking.time === null
      ? 'at a time GitHub does not show'
      : new Date(blocking.time).toISOString();
  return (
    `${blocking.what} (${when}) came at or after the first linked decision, and no linked ` +
    '`Entscheidung:` comment was written after it'
  );
}
