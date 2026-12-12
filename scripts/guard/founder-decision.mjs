// @ts-check
/**
 * The merge guard's GitHub reads for pull requests that change `docs/specs/` (ADR-0024), one
 * check per merge ({@link specPullRequestCheck}):
 *
 * - every such PR: the PR on GitHub has the head the guard checked, its closing lines bind it to
 *   at most three open issues (point 3, `decision-record.mjs`) that no comment or code fence
 *   hides, its title and commit messages close no other issue, and no issue it refers to is
 *   labelled `idea` (point 4);
 * - a PR with scope changes also needs a decision record whose every link is a verified founder
 *   decision in a counted thread, with no later founder activity it does not answer and no
 *   founder change request that still holds (point 3).
 *
 * Every read fails closed: `gh api` through `execFileSync` with an argument array (no shell), only
 * the endpoints of {@link ENDPOINT} with the repository written out and numbers checked as
 * digits, a cap on reads, pages and response size, and one deadline for all reads of a check.
 * Error messages name the endpoint and the status, never a response body.
 */
import { execFileSync } from 'node:child_process';
import {
  bindingIssues,
  decisionCommentProblem,
  founderActivityProblem,
  hiddenRecordProblem,
  normalizeLineBreaks,
  parseDecisionRecord,
  unboundClosingProblem,
} from './decision-record.mjs';
import { issueReferences } from './gate.mjs';

const REPOSITORY = 'repos/nordbriselabs/home-platform';
/**
 * The only endpoints the reader asks, one page each: a PR, its commits, reviews and review
 * comments; an issue, its timeline and comments; one issue comment by ID.
 */
const ENDPOINT =
  /^repos\/nordbriselabs\/home-platform\/(?:pulls\/\d+(?:\/(?:commits|reviews|comments))?|issues\/\d+(?:\/(?:timeline|comments))?|issues\/comments\/\d+)(?:\?per_page=100&page=\d+)?$/;
const PER_PAGE = 100;
const MAX_PAGES = 10;
const MAX_READS = 100;
/** Well below the 90 seconds Claude Code gives the hook, which also fetches with git. */
export const READ_DEADLINE_MS = 45_000;
const MAX_RESPONSE_BYTES = 1_000_000;
/** GitHub's own limit for a PR body; a longer one is not what GitHub stores. */
const MAX_BODY_CHARACTERS = 65_536;
const MAX_REFERENCES = 10;
/** GitHub's commits list of a PR stops at 250 entries; at that size it may be cut. */
const MAX_LISTED_COMMITS = 250;
const IDEA_LABEL = 'idea';
const TIMELINE_LINKS = new Set(['connected', 'cross-referenced']);
const ISSUE_URL = /^https:\/\/github\.com\/nordbriselabs\/home-platform\/(?:issues|pull)\/(\d+)$/i;
/** Variables that would point gh at another host or repository. */
const REMOVED_VARIABLES = ['GH_HOST', 'GH_REPO', 'GH_ENTERPRISE_TOKEN'];
const HTTP_STATUS = /\(HTTP (\d{3})\)/;

/**
 * @typedef {(file: string, args: string[], options: {
 *   encoding: 'utf8',
 *   env: Record<string, string | undefined>,
 *   stdio: ['ignore', 'pipe', 'pipe'],
 *   timeout: number,
 *   maxBuffer: number,
 * }) => string} Exec `execFileSync`'s shape, injected so tests stub `gh`
 * @typedef {{ get: (endpoint: string) => unknown, list: (endpoint: string) => unknown[] }} Reader
 *   `get` reads one endpoint, `list` every page of a list; both throw on any failure
 */

/**
 * The child's environment: without the variables that redirect gh, and gh never prompts.
 * @param {Record<string, string | undefined>} env
 */
function childEnvironment(env) {
  /** @type {Record<string, string | undefined>} */
  const child = { ...env, GH_PROMPT_DISABLED: '1' };
  for (const name of REMOVED_VARIABLES) delete child[name];
  return child;
}

/**
 * What went wrong with a gh call, without anything gh printed from the response.
 * @param {unknown} error
 */
function failureOf(error) {
  const failure =
    /** @type {{ code?: string, signal?: string, status?: number, stderr?: unknown }} */ (error);
  if (failure.code === 'ENOBUFS') return `the answer is larger than ${MAX_RESPONSE_BYTES} bytes`;
  if (failure.code === 'ETIMEDOUT' || failure.signal) return 'gh did not answer in time';
  const status = HTTP_STATUS.exec(String(failure.stderr ?? ''))?.[1];
  if (status) return `HTTP ${status}`;
  return `gh failed (exit status ${String(failure.status ?? 'unknown')})`;
}

/**
 * Adapter over `gh api` for the fixed endpoints, with the caps and the deadline of one check.
 * @param {{ exec?: Exec, now?: () => number, env?: Record<string, string | undefined>, deadlineMs?: number }} [options]
 * @returns {Reader}
 */
export function createReader({
  exec = /** @type {Exec} */ (execFileSync),
  now = Date.now,
  env = process.env,
  deadlineMs = READ_DEADLINE_MS,
} = {}) {
  const deadline = now() + deadlineMs;
  let reads = 0;
  /** @param {string} endpoint */
  const get = (endpoint) => {
    if (!ENDPOINT.test(endpoint)) throw new Error(`the guard does not read ${endpoint}`);
    if (reads >= MAX_READS) throw new Error(`more than ${MAX_READS} reads for one check`);
    const remaining = deadline - now();
    if (remaining <= 0) throw new Error(`no time left to read ${endpoint}`);
    reads += 1;
    /** @type {string} */
    let output;
    try {
      output = exec('gh', ['api', '--hostname', 'github.com', '--method', 'GET', endpoint], {
        encoding: 'utf8',
        env: childEnvironment(env),
        stdio: ['ignore', 'pipe', 'pipe'],
        // Node treats 0 as no timeout at all.
        timeout: Math.max(1, remaining),
        maxBuffer: MAX_RESPONSE_BYTES,
      });
    } catch (error) {
      throw new Error(`${endpoint}: ${failureOf(error)}`);
    }
    try {
      return JSON.parse(output);
    } catch {
      throw new Error(`${endpoint}: the answer is not JSON`);
    }
  };
  /** @param {string} endpoint */
  const list = (endpoint) => {
    /** @type {unknown[]} */
    const items = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const answer = get(`${endpoint}?per_page=${PER_PAGE}&page=${page}`);
      if (!Array.isArray(answer)) throw new Error(`${endpoint}: the answer is not a list`);
      items.push(...answer);
      if (answer.length < PER_PAGE) return items;
    }
    throw new Error(`${endpoint}: more than ${MAX_PAGES} pages`);
  };
  return { get, list };
}

/**
 * Whether `value` is a JSON object (not an array, not null).
 * @param {unknown} value
 */
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * `value` as a record, or an empty one if it is none.
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
const asRecord = (value) => (isRecord(value) ? /** @type {Record<string, unknown>} */ (value) : {});

/**
 * `value` as a record; throws if GitHub answered something else.
 * @param {unknown} value
 * @param {string} what for the error
 * @returns {Record<string, unknown>}
 */
function record(value, what) {
  if (!isRecord(value)) throw new Error(`${what} has an unexpected shape`);
  return /** @type {Record<string, unknown>} */ (value);
}

/**
 * The PR's title, body (line breaks normalised), the number of its commits and its head commit.
 * @param {number} pullNumber
 * @param {Reader} reader
 */
function pullRequest(pullNumber, reader) {
  const endpoint = `${REPOSITORY}/pulls/${pullNumber}`;
  const { title, body, commits, head } = record(reader.get(endpoint), endpoint);
  const sha = asRecord(head).sha;
  const valid =
    typeof title === 'string' &&
    (typeof body === 'string' || body === null) &&
    Number.isSafeInteger(commits) &&
    typeof sha === 'string';
  if (!valid) throw new Error(`${endpoint} has an unexpected shape`);
  return {
    title,
    body: normalizeLineBreaks(body ?? ''),
    commits: /** @type {number} */ (commits),
    head: sha,
  };
}

/**
 * The commit messages of the PR's commits.
 * @param {number} pullNumber
 * @param {Reader} reader
 */
function commitMessages(pullNumber, reader) {
  const endpoint = `${REPOSITORY}/pulls/${pullNumber}/commits`;
  return reader.list(endpoint).map((item) => {
    const message = record(record(item, endpoint).commit, endpoint).message;
    if (typeof message !== 'string') throw new Error(`${endpoint} has an unexpected shape`);
    return message;
  });
}

/**
 * The issues the PR's timeline links (`connected`, `cross-referenced`), and which of them are
 * `connected` (linked in the sidebar). Throws when such an event names no issue of this
 * repository – GitHub does not say which issue a `connected` event links, so it always does.
 * @param {unknown[]} timeline
 * @param {string} endpoint for the error
 */
function timelineLinks(timeline, endpoint) {
  /** @type {{ references: string[], connected: string[] }} */
  const links = { references: [], connected: [] };
  for (const item of timeline) {
    const event = record(item, endpoint);
    if (typeof event.event !== 'string' || !TIMELINE_LINKS.has(event.event)) continue;
    const source = asRecord(event.source);
    const number = ISSUE_URL.exec(String(asRecord(source.issue).html_url ?? ''))?.[1];
    if (number === undefined) {
      throw new Error(
        `a \`${event.event}\` event in ${endpoint} names no issue of this repository`,
      );
    }
    links.references.push(number);
    if (event.event === 'connected') links.connected.push(number);
  }
  return links;
}

/**
 * Reads each issue once per check; throws on a failed read or an answer that is not an object.
 * @param {Reader} reader
 * @returns {(number: string) => Record<string, unknown>}
 */
function issueReader(reader) {
  /** @type {Map<string, Record<string, unknown>>} */
  const issues = new Map();
  return (number) => {
    const endpoint = `${REPOSITORY}/issues/${number}`;
    const known = issues.get(endpoint);
    if (known !== undefined) return known;
    const issue = record(reader.get(endpoint), endpoint);
    issues.set(endpoint, issue);
    return issue;
  };
}

/**
 * Whether `issue` carries the `idea` label.
 * @param {Record<string, unknown>} issue
 * @param {string} number for the error
 */
function isIdea({ labels }, number) {
  const endpoint = `${REPOSITORY}/issues/${number}`;
  if (!Array.isArray(labels)) throw new Error(`${endpoint} has an unexpected shape`);
  return labels.some((label) => {
    const { name } = record(label, endpoint);
    if (typeof name !== 'string') throw new Error(`${endpoint} has an unexpected shape`);
    return name.toLowerCase() === IDEA_LABEL;
  });
}

/**
 * Why a closing line binds the PR to something other than an open issue, or null. Only an open
 * issue counts as a thread; a PR or a closed issue named there leaves the PR to the founder.
 * @param {number[]} bound
 * @param {(number: string) => Record<string, unknown>} readIssue
 */
function boundIssueProblem(bound, readIssue) {
  for (const number of bound) {
    const issue = readIssue(String(number));
    if (Object.hasOwn(issue, 'pull_request')) {
      return `its line \`Closes #${number}\` names a pull request, not an issue`;
    }
    if (issue.state !== 'open') {
      return `its line \`Closes #${number}\` names an issue that is not open`;
    }
  }
  return null;
}

/**
 * @typedef {{ url: string, createdAt: string }} VerifiedDecision A linked founder decision the
 *   guard verified, with its `created_at`.
 * @typedef {{ reason: string | null, decisions: VerifiedDecision[] }} SpecCheck `reason`: why the
 *   PR waits for the founder, null if the team may merge it; `decisions`: the verified links of
 *   its record – empty without scope changes and whenever `reason` is set.
 * @typedef {{ head: string, scopeChanges: boolean }} SpecCheckOptions `head`: the commit the
 *   caller checked, which GitHub must report as the PR's head; `scopeChanges`: whether the gate
 *   found scope changes that a decision record must carry.
 */

/** @param {string} reason @returns {SpecCheck} */
const founderOnly = (reason) => ({ reason, decisions: [] });

/**
 * The checks for every spec PR: head, binding lines, `idea` issues. Returns why the PR waits for
 * the founder, or null with what the record check needs. Throws on a failed read.
 * @param {number} pullNumber
 * @param {Reader} reader
 * @param {string} head
 * @returns {{ reason: string } | { reason: null, body: string, threads: Set<number>, timeline: unknown[] }}
 */
function bindingAndIdeaCheck(pullNumber, reader, head) {
  const pr = pullRequest(pullNumber, reader);
  if (pr.head !== head) {
    return { reason: `GitHub reports head ${pr.head}, not ${head}, which the guard checked` };
  }
  if (pr.body.length > MAX_BODY_CHARACTERS) {
    return { reason: `its description is longer than ${MAX_BODY_CHARACTERS} characters` };
  }
  const binding = bindingIssues(pr.body);
  if ('reason' in binding) return { reason: binding.reason };
  const hidden = hiddenRecordProblem(pr.body);
  if (hidden !== null) return { reason: hidden };
  if (pr.commits > MAX_LISTED_COMMITS) {
    return { reason: `it has more than ${MAX_LISTED_COMMITS} commits` };
  }
  const messages = commitMessages(pullNumber, reader);
  if (messages.length >= MAX_LISTED_COMMITS) {
    return { reason: `GitHub lists ${MAX_LISTED_COMMITS} commits for it, so the list may be cut` };
  }
  const closedElsewhere = unboundClosingProblem({
    title: pr.title,
    messages,
    issues: binding.issues,
  });
  if (closedElsewhere !== null) return { reason: closedElsewhere };
  const timelineEndpoint = `${REPOSITORY}/issues/${pullNumber}/timeline`;
  const timeline = reader.list(timelineEndpoint);
  const linked = timelineLinks(timeline, timelineEndpoint);
  const references = new Set([
    ...issueReferences([pr.title, pr.body, ...messages]),
    ...linked.references,
  ]);
  if (references.size > MAX_REFERENCES) {
    return {
      reason: `it refers to more than ${MAX_REFERENCES} issues, so the guard does not read them all`,
    };
  }
  const readIssue = issueReader(reader);
  const idea = [...references].find((number) => isIdea(readIssue(number), number));
  if (idea !== undefined) return { reason: `it refers to the \`${IDEA_LABEL}\` issue #${idea}` };
  const bound = boundIssueProblem(binding.issues, readIssue);
  if (bound !== null) return { reason: bound };
  const threads = new Set([pullNumber, ...binding.issues]);
  const unbound = linked.connected.find((number) => !threads.has(Number(number)));
  if (unbound !== undefined) {
    return {
      reason: `GitHub links issue #${unbound} to it, but no line \`Closes #${unbound}\` names it`,
    };
  }
  return { reason: null, body: pr.body, threads, timeline };
}

/**
 * Reads and verifies every link of the record. Throws on a failed read.
 * @param {import('./decision-record.mjs').DecisionLink[]} links
 * @param {Set<number>} threads
 * @param {Reader} reader
 * @returns {{ reason: string } | { decisions: { id: string, createdAt: number, url: string, created: string }[] }}
 */
function verifiedDecisions(links, threads, reader) {
  /** @type {{ id: string, createdAt: number, url: string, created: string }[]} */
  const decisions = [];
  for (const link of links) {
    const comment = reader.get(`${REPOSITORY}/issues/comments/${link.commentId}`);
    const problem = decisionCommentProblem(comment, link, threads);
    if (problem !== null) return { reason: `its decision record links ${problem}` };
    // A verified comment has a readable `created_at`.
    const created = String(asRecord(comment).created_at);
    decisions.push({ id: link.commentId, createdAt: Date.parse(created), url: link.url, created });
  }
  return { decisions };
}

/**
 * The full check of a PR that changes `docs/specs/`. Throws on a failed read.
 * @param {number} pullNumber
 * @param {Reader} reader
 * @param {SpecCheckOptions} options
 * @returns {SpecCheck}
 */
function checkSpecPullRequest(pullNumber, reader, { head, scopeChanges }) {
  const bound = bindingAndIdeaCheck(pullNumber, reader, head);
  if (bound.reason !== null) return founderOnly(bound.reason);
  if (!scopeChanges) return { reason: null, decisions: [] };
  const record = parseDecisionRecord(bound.body);
  if ('reason' in record) return founderOnly(record.reason);
  const verified = verifiedDecisions(record.links, bound.threads, reader);
  if ('reason' in verified) return founderOnly(verified.reason);
  const activity = founderActivityProblem({
    decisions: verified.decisions,
    comments: [...bound.threads].flatMap((number) =>
      reader.list(`${REPOSITORY}/issues/${number}/comments`),
    ),
    reviews: reader.list(`${REPOSITORY}/pulls/${pullNumber}/reviews`),
    reviewComments: reader.list(`${REPOSITORY}/pulls/${pullNumber}/comments`),
    timeline: bound.timeline,
  });
  if (activity !== null) return founderOnly(activity);
  return {
    reason: null,
    decisions: verified.decisions.map(({ url, created }) => ({ url, createdAt: created })),
  };
}

/**
 * The GitHub check of ADR-0024 for a PR that changes `docs/specs/`, at the head the caller
 * checked: the binding lines and the `idea` issues for every such PR, and for one with scope
 * changes the decision record, each linked comment and the founder's later activity. Any failed
 * read, cap or deadline leaves the PR to the founder.
 * @param {number} pullNumber
 * @param {Reader} reader one per check: its caps and deadline cover all of the check's reads
 * @param {SpecCheckOptions} options
 * @returns {SpecCheck}
 */
export function specPullRequestCheck(pullNumber, reader, options) {
  if (!Number.isSafeInteger(pullNumber) || pullNumber < 1) {
    return founderOnly(`the PR number ${String(pullNumber)} is not a positive whole number`);
  }
  try {
    return checkSpecPullRequest(pullNumber, reader, options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return founderOnly(`the guard could not read it on GitHub in time or at all (${message})`);
  }
}
