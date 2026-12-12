// @ts-check
/** The board fields of one issue, derived from its GitHub state (`fields.mjs`). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deriveFields } from './fields.mjs';

/** @typedef {import('./fields.mjs').IssueState} IssueState */
/** @typedef {import('./fields.mjs').ClosingPullRequest} ClosingPullRequest */

/**
 * An open issue without labels, milestone or pull requests, with `overrides` applied.
 * @param {Partial<IssueState>} [overrides]
 * @returns {IssueState}
 */
const issue = (overrides = {}) => ({
  state: 'OPEN',
  stateReason: null,
  closedAt: null,
  labels: [],
  milestoneDueOn: null,
  closingPullRequests: [],
  ...overrides,
});

/**
 * A closing pull request: open, out of draft, without labels, with `overrides` applied.
 * @param {Partial<ClosingPullRequest>} [overrides]
 * @returns {ClosingPullRequest}
 */
const pullRequest = (overrides = {}) => ({
  isDraft: false,
  state: 'OPEN',
  createdAt: '2026-11-21T10:00:00Z',
  labels: [],
  ...overrides,
});

const OPEN_DRAFT = pullRequest({ isDraft: true, createdAt: '2026-11-20T10:00:00Z' });
const OPEN_READY = pullRequest();

/**
 * The Status `deriveFields` gives `state`; fails if the issue is archived instead.
 * @param {IssueState} state
 */
const statusOf = (state) => {
  const fields = deriveFields(state);
  assert.equal(fields.archive, false);
  return fields.status;
};

describe('deriveFields – archive', () => {
  it('archives an issue closed as not planned', () => {
    const closed = issue({
      state: 'CLOSED',
      stateReason: 'NOT_PLANNED',
      closedAt: '2026-11-27T09:00:00Z',
    });
    assert.deepEqual(deriveFields(closed), { archive: true });
  });

  it('archives an issue closed as duplicate', () => {
    const closed = issue({
      state: 'CLOSED',
      stateReason: 'DUPLICATE',
      closedAt: '2026-11-27T09:00:00Z',
    });
    assert.deepEqual(deriveFields(closed), { archive: true });
  });
});

describe('deriveFields – Status', () => {
  it('is Done for an issue closed as completed, whatever its labels', () => {
    const closed = issue({
      state: 'CLOSED',
      stateReason: 'COMPLETED',
      closedAt: '2026-11-27T09:00:00Z',
      labels: ['on-hold'],
    });
    assert.equal(statusOf(closed), 'Done');
  });

  it('is Done for a closed issue without a state reason', () => {
    const closed = issue({ state: 'CLOSED', stateReason: null, closedAt: '2026-11-27T09:00:00Z' });
    assert.equal(statusOf(closed), 'Done');
  });

  it('is Angehalten for on-hold', () => {
    assert.equal(statusOf(issue({ labels: ['on-hold'] })), 'Angehalten');
  });

  it('puts on-hold before needs-decision', () => {
    assert.equal(statusOf(issue({ labels: ['needs-decision', 'on-hold'] })), 'Angehalten');
  });

  it('is Wartet auf dich for needs-decision', () => {
    assert.equal(statusOf(issue({ labels: ['needs-decision'] })), 'Wartet auf dich');
  });

  it('is Wartet auf dich for an open pull request that is ready for review', () => {
    assert.equal(statusOf(issue({ closingPullRequests: [OPEN_READY] })), 'Wartet auf dich');
  });

  it('puts an open ready pull request before blocked', () => {
    const state = issue({ labels: ['blocked'], closingPullRequests: [OPEN_READY] });
    assert.equal(statusOf(state), 'Wartet auf dich');
  });

  it('is Blockiert for blocked', () => {
    assert.equal(statusOf(issue({ labels: ['blocked'] })), 'Blockiert');
  });

  it('puts blocked before an open draft pull request', () => {
    const state = issue({ labels: ['blocked'], closingPullRequests: [OPEN_DRAFT] });
    assert.equal(statusOf(state), 'Blockiert');
  });

  it('is In Arbeit for an open draft pull request', () => {
    assert.equal(statusOf(issue({ closingPullRequests: [OPEN_DRAFT] })), 'In Arbeit');
  });

  it('puts an open draft pull request before ready', () => {
    const state = issue({ labels: ['ready'], closingPullRequests: [OPEN_DRAFT] });
    assert.equal(statusOf(state), 'In Arbeit');
  });

  it('is Bereit for ready', () => {
    assert.equal(statusOf(issue({ labels: ['ready'] })), 'Bereit');
  });

  it('is Backlog without a label or pull request that sets a Status', () => {
    assert.equal(statusOf(issue({ labels: ['enhancement'] })), 'Backlog');
  });

  it('ignores closed and merged pull requests, drafts included', () => {
    const closingPullRequests = [
      pullRequest({ isDraft: true, state: 'CLOSED' }),
      pullRequest({ state: 'MERGED' }),
    ];
    assert.equal(statusOf(issue({ labels: ['ready'], closingPullRequests })), 'Bereit');
  });
});

describe('deriveFields – labels on closing pull requests', () => {
  it('is Wartet auf dich for an open draft pull request with needs-decision', () => {
    const asks = pullRequest({ isDraft: true, labels: ['needs-decision'] });
    assert.equal(statusOf(issue({ closingPullRequests: [asks] })), 'Wartet auf dich');
  });

  it('puts needs-decision on a pull request before blocked on the issue', () => {
    const asks = pullRequest({ isDraft: true, labels: ['needs-decision'] });
    const state = issue({ labels: ['blocked'], closingPullRequests: [asks] });
    assert.equal(statusOf(state), 'Wartet auf dich');
  });

  it('is Angehalten for an open pull request with on-hold, before ready on the issue', () => {
    const held = pullRequest({ labels: ['on-hold'] });
    assert.equal(statusOf(issue({ labels: ['ready'], closingPullRequests: [held] })), 'Angehalten');
  });

  it('puts on-hold on a pull request before needs-decision on the issue', () => {
    const held = pullRequest({ isDraft: true, labels: ['on-hold'] });
    const state = issue({ labels: ['needs-decision'], closingPullRequests: [held] });
    assert.equal(statusOf(state), 'Angehalten');
  });

  it('ignores the labels of closed and merged pull requests', () => {
    const closingPullRequests = [
      pullRequest({ state: 'CLOSED', labels: ['on-hold'] }),
      pullRequest({ state: 'MERGED', labels: ['needs-decision'] }),
    ];
    assert.equal(statusOf(issue({ labels: ['ready'], closingPullRequests })), 'Bereit');
  });

  it('ignores other labels on a pull request', () => {
    const labelled = pullRequest({ isDraft: true, labels: ['blocked', 'ready', 'enhancement'] });
    assert.equal(statusOf(issue({ closingPullRequests: [labelled] })), 'In Arbeit');
  });
});

describe('deriveFields – Priorität and Größe', () => {
  it('maps each priority label', () => {
    const priorityOf = (/** @type {string} */ label) => {
      const fields = deriveFields(issue({ labels: [label] }));
      return fields.archive ? undefined : fields.priority;
    };
    assert.equal(priorityOf('priority:high'), 'Hoch');
    assert.equal(priorityOf('priority:medium'), 'Mittel');
    assert.equal(priorityOf('priority:low'), 'Niedrig');
  });

  it('takes the highest of several priority labels', () => {
    const fields = deriveFields(issue({ labels: ['priority:low', 'priority:high'] }));
    assert.equal(fields.archive, false);
    assert.equal(fields.priority, 'Hoch');
  });

  it('maps each size label', () => {
    const sizeOf = (/** @type {string} */ label) => {
      const fields = deriveFields(issue({ labels: [label] }));
      return fields.archive ? undefined : fields.size;
    };
    assert.equal(sizeOf('size:S'), 'S');
    assert.equal(sizeOf('size:M'), 'M');
    assert.equal(sizeOf('size:L'), 'L');
  });

  it('takes the largest of several size labels', () => {
    const fields = deriveFields(issue({ labels: ['size:S', 'size:L'] }));
    assert.equal(fields.archive, false);
    assert.equal(fields.size, 'L');
  });

  it('leaves every optional field empty for an issue without labels, milestone or PRs', () => {
    assert.deepEqual(deriveFields(issue()), {
      archive: false,
      status: 'Backlog',
      priority: null,
      size: null,
      start: null,
      target: null,
      end: null,
    });
  });
});

describe('deriveFields – dates', () => {
  it('starts on the creation date of the earliest closing pull request', () => {
    const closingPullRequests = [
      pullRequest({ state: 'MERGED', createdAt: '2026-11-24T23:30:00Z' }),
      pullRequest({ isDraft: true, state: 'CLOSED', createdAt: '2026-11-22T00:15:00Z' }),
    ];
    const fields = deriveFields(issue({ closingPullRequests }));
    assert.equal(fields.archive, false);
    assert.equal(fields.start, '2026-11-22');
  });

  it("targets the milestone's due date as a UTC date", () => {
    const fields = deriveFields(issue({ milestoneDueOn: '2026-12-20T08:00:00Z' }));
    assert.equal(fields.archive, false);
    assert.equal(fields.target, '2026-12-20');
  });

  it('ends on the UTC date the issue was closed', () => {
    const closed = issue({
      state: 'CLOSED',
      stateReason: 'COMPLETED',
      closedAt: '2026-11-27T23:59:59Z',
    });
    const fields = deriveFields(closed);
    assert.equal(fields.archive, false);
    assert.equal(fields.end, '2026-11-27');
  });

  it('has no end for an open issue, even if GitHub still reports an earlier close', () => {
    const reopened = issue({ stateReason: 'REOPENED', closedAt: '2026-11-27T09:00:00Z' });
    const fields = deriveFields(reopened);
    assert.equal(fields.archive, false);
    assert.equal(fields.end, null);
  });
});
