// @ts-check
/**
 * The GitHub reads of the merge guard for spec PRs (ADR-0024, points 3 and 4) with a stubbed
 * `gh`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RECORD_HEADING } from './decision-record.mjs';
import { READ_DEADLINE_MS, createReader, specPullRequestCheck } from './founder-decision.mjs';
import { FOUNDER, issueReferences } from './gate.mjs';

const REPO = 'repos/nordbriselabs/home-platform';
const ISSUE_URL = 'https://github.com/nordbriselabs/home-platform/issues';
const PULL_URL = 'https://github.com/nordbriselabs/home-platform/pull';
const API_ISSUES = 'https://api.github.com/repos/nordbriselabs/home-platform/issues';
const HEAD = 'b'.repeat(40);

/**
 * @typedef {import('./founder-decision.mjs').Exec} Exec
 * @typedef {Parameters<Exec>[2]} ExecOptions
 */

/**
 * An `exec` that answers `gh api --method GET <endpoint>` from `answers` (endpoint → JSON value,
 * or a function that throws) and records every call.
 * @param {Record<string, unknown>} answers
 */
function stubGh(answers) {
  /** @type {{ endpoint: string, options: ExecOptions }[]} */
  const calls = [];
  /** @type {Exec} */
  const exec = (file, args, options) => {
    assert.equal(file, 'gh');
    assert.deepEqual(args.slice(0, 5), ['api', '--hostname', 'github.com', '--method', 'GET']);
    assert.equal(args.length, 6);
    const endpoint = args[5];
    calls.push({ endpoint, options });
    const answer = answers[endpoint];
    if (typeof answer === 'function') return answer();
    if (answer !== undefined) return JSON.stringify(answer);
    const stderr = 'gh: Not Found (HTTP 404)';
    throw Object.assign(new Error(stderr), { status: 1, stderr });
  };
  return { calls, exec };
}

/** The first page of a list endpoint. */
const page = (/** @type {string} */ endpoint, n = 1) => `${endpoint}?per_page=100&page=${n}`;

/**
 * The answers for PR 12 with `title`, `body`, commit `messages`, timeline `events` and the issues
 * with their labels.
 * @param {{
 *   title?: string,
 *   body?: string | null,
 *   commits?: number,
 *   messages?: string[],
 *   events?: unknown[],
 *   issues?: Record<string, string[]>,
 * }} [pr]
 */
function prAnswers({
  title = 'docs(wallory): flows',
  body = 'Closes #5',
  commits,
  messages = ['docs: flows'],
  events = [],
  issues = { 5: ['ready'] },
} = {}) {
  /** @type {Record<string, unknown>} */
  const answers = {
    [`${REPO}/pulls/12`]: { title, body, commits: commits ?? messages.length, head: { sha: HEAD } },
    [page(`${REPO}/pulls/12/commits`)]: messages.map((message) => ({ commit: { message } })),
    [page(`${REPO}/issues/12/timeline`)]: events,
  };
  for (const [number, labels] of Object.entries(issues)) {
    answers[`${REPO}/issues/${number}`] = {
      state: 'open',
      labels: labels.map((name) => ({ name })),
    };
  }
  return answers;
}

/**
 * The check of PR 12 at `HEAD` with the stubbed answers.
 * @param {Record<string, unknown>} answers
 * @param {{ scopeChanges?: boolean, head?: string }} [options]
 */
function check(answers, { scopeChanges = false, head = HEAD } = {}) {
  const gh = stubGh(answers);
  const reader = createReader({ exec: gh.exec, env: {} });
  const result = specPullRequestCheck(12, reader, { head, scopeChanges });
  return { reason: result.reason, decisions: result.decisions, calls: gh.calls };
}

/** @param {number} number */
const crossReference = (number, url = `${ISSUE_URL}/${number}`) => ({
  event: 'cross-referenced',
  source: { issue: { number, html_url: url } },
});

describe('issueReferences', () => {
  it('finds #n and issue and pull URLs, each once, without leading zeros', () => {
    assert.deepEqual(
      issueReferences([
        'Closes #5, see #05 and other/repo#6',
        `${ISSUE_URL}/7 and https://github.com/NordbriseLabs/Home-Platform/pull/8#issuecomment-9`,
        'no reference: #, #x, issuecomment-3, https://github.com/other/repo/issues/10',
      ]),
      ['5', '6', '7', '8'],
    );
    assert.deepEqual(
      issueReferences([
        'GH-11, gh-12',
        'http://github.com/nordbriselabs/home-platform/issues/13',
        'https://www.github.com/nordbriselabs/home-platform/pull/14',
        'HTTP://WWW.GITHUB.COM/NORDBRISELABS/HOME-PLATFORM/ISSUES/15',
        'siehe www.github.com/nordbriselabs/home-platform/issues/16',
        'WWW.GitHub.com/NordbriseLabs/home-platform/pull/17',
      ]),
      ['11', '12', '13', '14', '15', '16', '17'],
    );
    assert.deepEqual(issueReferences(['#0', '#000']), ['0']);
    assert.deepEqual(issueReferences([]), []);
  });
});

describe('specPullRequestCheck: idea issues', () => {
  it('allows a PR whose references carry no idea label', () => {
    const issues = { 5: [], 6: ['ready'] };
    const { reason, calls, decisions } = check(prAnswers({ events: [crossReference(6)], issues }));
    assert.equal(reason, null);
    assert.deepEqual(decisions, []);
    assert.deepEqual(
      calls.map(({ endpoint }) => endpoint),
      [
        `${REPO}/pulls/12`,
        page(`${REPO}/pulls/12/commits`),
        page(`${REPO}/issues/12/timeline`),
        `${REPO}/issues/5`,
        `${REPO}/issues/6`,
      ],
    );
  });

  it('allows a PR without any reference, and ignores other timeline events', () => {
    const events = [{ event: 'committed' }, { event: 'labeled', label: { name: 'idea' } }];
    assert.equal(check(prAnswers({ body: null, events, issues: {} })).reason, null);
  });

  it('leaves a PR to the founder when GitHub reports another head than the one checked', () => {
    const { reason, calls } = check(prAnswers(), { head: 'c'.repeat(40) });
    assert.equal(
      reason,
      `GitHub reports head ${HEAD}, not ${'c'.repeat(40)}, which the guard checked`,
    );
    assert.equal(calls.length, 1);
  });

  it('finds an idea issue through the title, the body, a commit message, a URL and the timeline', () => {
    const idea = { 5: [], 9: ['Idea'] };
    for (const pr of [
      { title: 'docs: #9' },
      { body: 'Closes #5\nRefs #9' },
      { messages: ['docs: a', 'docs: b for #9'] },
      { body: `Siehe ${ISSUE_URL}/9` },
      { events: [crossReference(9)] },
    ]) {
      const { reason } = check(prAnswers({ ...pr, issues: idea }));
      assert.equal(reason, 'it refers to the `idea` issue #9');
    }
  });

  it('leaves a PR with more than ten references to the founder without reading them', () => {
    const body = Array.from({ length: 11 }, (_, i) => `#${i + 1}`).join(' ');
    const { reason, calls } = check(prAnswers({ body, issues: {} }));
    assert.match(reason ?? '', /more than 10 issues/);
    assert.equal(calls.length, 3);
    const ten = Array.from({ length: 10 }, (_, i) => `#${i + 1}`).join(' ');
    const issues = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i + 1), []]));
    assert.equal(check(prAnswers({ body: ten, issues })).reason, null);
  });

  it('leaves a PR with 251 commits, or a commits list of exactly 250, to the founder', () => {
    assert.match(check(prAnswers({ commits: 251 })).reason ?? '', /more than 250 commits/);
    const answers = prAnswers();
    const full = Array.from({ length: 100 }, () => ({ commit: { message: 'x' } }));
    answers[page(`${REPO}/pulls/12/commits`, 1)] = full;
    answers[page(`${REPO}/pulls/12/commits`, 2)] = full;
    answers[page(`${REPO}/pulls/12/commits`, 3)] = full.slice(0, 50);
    answers[`${REPO}/pulls/12`] = { title: 't', body: '', commits: 250, head: { sha: HEAD } };
    assert.match(check(answers).reason ?? '', /lists 250 commits/);
  });

  it('leaves a PR with an oversized body to the founder', () => {
    assert.match(check(prAnswers({ body: 'x'.repeat(65_537) })).reason ?? '', /longer than 65536/);
  });

  it('leaves a PR to the founder when a timeline link names no issue of this repository', () => {
    for (const event of [
      { event: 'connected' },
      { event: 'connected', source: { issue: { html_url: 7 } } },
      crossReference(3, 'https://github.com/other/repo/issues/3'),
      { event: 'cross-referenced', source: null },
    ]) {
      assert.match(
        check(prAnswers({ events: [event] })).reason ?? '',
        /could not read .*event in repos\/nordbriselabs\/home-platform\/issues\/12\/timeline names no issue/,
      );
    }
  });

  it('leaves a PR to the founder when a read fails or has an unexpected shape', () => {
    const failing = [
      `${REPO}/pulls/12`,
      page(`${REPO}/pulls/12/commits`),
      page(`${REPO}/issues/12/timeline`),
      `${REPO}/issues/5`,
    ];
    for (const endpoint of failing) {
      const answers = prAnswers();
      delete answers[endpoint];
      assert.match(check(answers).reason ?? '', /could not read .*HTTP 404/, endpoint);
    }
    for (const [endpoint, value] of /** @type {[string, unknown][]} */ ([
      [`${REPO}/pulls/12`, { title: 1, body: '', commits: 1, head: { sha: HEAD } }],
      [`${REPO}/pulls/12`, { title: 't', body: 2, commits: 1, head: { sha: HEAD } }],
      [`${REPO}/pulls/12`, { title: 't', body: '', commits: '1', head: { sha: HEAD } }],
      [`${REPO}/pulls/12`, { title: 't', body: '', commits: 1 }],
      [`${REPO}/pulls/12`, { title: 't', body: '', commits: 1, head: { sha: 1 } }],
      [`${REPO}/pulls/12`, []],
      [page(`${REPO}/pulls/12/commits`), [{ commit: { message: 1 } }]],
      [page(`${REPO}/pulls/12/commits`), [{}]],
      [page(`${REPO}/pulls/12/commits`), { message: 'x' }],
      [page(`${REPO}/issues/12/timeline`), [null]],
      [`${REPO}/issues/5`, { labels: 'idea' }],
      [`${REPO}/issues/5`, { labels: [{ name: 1 }] }],
      [`${REPO}/issues/5`, { labels: ['idea'] }],
    ])) {
      const answers = { ...prAnswers(), [endpoint]: value };
      const shape = /could not read .*(unexpected shape|not a list)/;
      assert.match(check(answers).reason ?? '', shape, endpoint);
    }
  });

  it('refuses a PR number that is not a positive whole number', () => {
    const reader = createReader({ exec: () => assert.fail('no read expected') });
    for (const pullNumber of [0, -1, 1.5, Number.NaN]) {
      const result = specPullRequestCheck(pullNumber, reader, { head: HEAD, scopeChanges: true });
      assert.match(result.reason ?? '', /not a positive whole number/);
      assert.deepEqual(result.decisions, []);
    }
  });
});

describe('createReader', () => {
  it('runs gh api without a shell, with a clean environment, a timeout and a size cap', () => {
    const gh = stubGh({ [`${REPO}/issues/5`]: { labels: [] } });
    const env = { PATH: '/bin', GH_HOST: 'evil.example', GH_REPO: 'o/r', GH_ENTERPRISE_TOKEN: 't' };
    const reader = createReader({ exec: gh.exec, env, now: () => 1_000 });
    assert.deepEqual(reader.get(`${REPO}/issues/5`), { labels: [] });
    const [{ options }] = gh.calls;
    assert.deepEqual(options.env, { PATH: '/bin', GH_PROMPT_DISABLED: '1' });
    assert.equal(options.timeout, READ_DEADLINE_MS);
    assert.equal(options.maxBuffer, 1_000_000);
    assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
  });

  it('reads only the fixed endpoints', () => {
    const gh = stubGh({});
    const allowed = createReader({ exec: gh.exec });
    for (const endpoint of [
      `${REPO}/issues/comments/7438624813`,
      page(`${REPO}/issues/5/comments`),
      page(`${REPO}/pulls/12/reviews`),
      page(`${REPO}/pulls/12/comments`),
    ]) {
      assert.throws(() => allowed.get(endpoint), /HTTP 404/, endpoint);
    }
    assert.equal(gh.calls.length, 4);
    const reader = createReader({ exec: () => assert.fail('no call expected') });
    for (const endpoint of [
      'repos/other/repo/issues/5',
      `${REPO}/issues/5/events`,
      `${REPO}/issues/comments/x`,
      `${REPO}/issues/comments/5/reactions`,
      `${REPO}/pulls/comments/5`,
      `${REPO}/pulls/12/reviews/3`,
      `${REPO}/issues/x`,
      `${REPO}/pulls/1/merge`,
      `${REPO}/issues/5?per_page=100&page=1&x=1`,
      `/${REPO}/issues/5`,
    ]) {
      assert.throws(() => reader.get(endpoint), /does not read/, endpoint);
    }
  });

  it('names the endpoint and the status of a failed read, never the response body', () => {
    /** @param {Record<string, unknown>} failure */
    const failingWith = (failure) =>
      createReader({
        exec: () => {
          throw Object.assign(new Error('secret body text'), failure);
        },
      });
    const endpoint = `${REPO}/issues/5`;
    for (const [failure, expected] of /** @type {[Record<string, unknown>, RegExp][]} */ ([
      [{ status: 1, stderr: 'gh: rate limit, secret body text (HTTP 403)' }, /: HTTP 403$/],
      [{ status: 1, stderr: 'gh: secret body text (HTTP 429)' }, /: HTTP 429$/],
      [{ status: 4, stderr: 'secret body text' }, /: gh failed \(exit status 4\)$/],
      [{}, /: gh failed \(exit status unknown\)$/],
      [{ code: 'ETIMEDOUT' }, /: gh did not answer in time$/],
      [{ signal: 'SIGTERM' }, /: gh did not answer in time$/],
      [{ code: 'ENOBUFS' }, /: the answer is larger than 1000000 bytes$/],
    ])) {
      assert.throws(
        () => failingWith(failure).get(endpoint),
        (error) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, expected);
          assert.ok(error.message.startsWith(endpoint));
          assert.ok(!error.message.includes('secret'), error.message);
          return true;
        },
      );
    }
  });

  it('fails on an answer that is not JSON', () => {
    const reader = createReader({ exec: () => '<html>secret</html>' });
    assert.throws(() => reader.get(`${REPO}/issues/5`), /: the answer is not JSON$/);
  });

  it('reads every page up to ten, and fails above', () => {
    const full = Array.from({ length: 100 }, (_, i) => i);
    const endpoint = `${REPO}/issues/12/timeline`;
    const gh = stubGh({ [page(endpoint, 1)]: full, [page(endpoint, 2)]: [1, 2] });
    assert.equal(createReader({ exec: gh.exec }).list(endpoint).length, 102);
    const endless = createReader({ exec: () => JSON.stringify(full) });
    assert.throws(() => endless.list(endpoint), /more than 10 pages/);
    const notList = createReader({ exec: () => '{}' });
    assert.throws(() => notList.list(endpoint), /is not a list|not a list/);
  });

  it('stops after 100 reads for one check', () => {
    const reader = createReader({ exec: () => '{}' });
    for (let i = 0; i < 100; i += 1) reader.get(`${REPO}/issues/5`);
    assert.throws(() => reader.get(`${REPO}/issues/5`), /more than 100 reads/);
  });

  it('keeps one deadline: no call once it has passed, and never a timeout of 0', () => {
    let clock = 0;
    /** @type {number[]} */
    const timeouts = [];
    const reader = createReader({
      deadlineMs: 1_000,
      now: () => clock,
      exec: (_file, _args, options) => {
        timeouts.push(options.timeout);
        return '{}';
      },
    });
    clock = 400;
    reader.get(`${REPO}/issues/5`);
    clock = 999.5;
    reader.get(`${REPO}/issues/5`);
    assert.deepEqual(timeouts, [600, 1]);
    clock = 1_000;
    assert.throws(() => reader.get(`${REPO}/issues/5`), /no time left to read/);
    clock = 2_000;
    assert.throws(() => reader.get(`${REPO}/issues/5`), /no time left to read/);
    assert.equal(timeouts.length, 2);
  });

  it('turns a deadline into a founder reason in the idea check', () => {
    let clock = 0;
    const gh = stubGh(prAnswers());
    const reader = createReader({
      deadlineMs: 10,
      now: () => clock,
      exec: (file, args, options) => {
        clock += 6;
        return gh.exec(file, args, options);
      },
    });
    const result = specPullRequestCheck(12, reader, { head: HEAD, scopeChanges: false });
    assert.match(result.reason ?? '', /could not read .*no time left/);
  });
});

/**
 * A founder decision comment `id` in `thread` (`issues` or `pull`), created at `time`.
 * @param {number} id
 * @param {{ thread?: number, kind?: 'issues' | 'pull', time?: string }} [options]
 */
const decision = (id, { thread = 5, kind = 'issues', time = '2026-12-05T10:00:00Z' } = {}) => ({
  id,
  html_url: `${kind === 'pull' ? PULL_URL : ISSUE_URL}/${thread}#issuecomment-${id}`,
  issue_url: `${API_ISSUES}/${thread}`,
  user: { id: FOUNDER.id, login: FOUNDER.login, type: 'User' },
  performed_via_github_app: null,
  created_at: time,
  updated_at: time,
  body: 'Entscheidung: ja',
});
const ISSUE_DECISION = decision(101);
const PULL_DECISION = decision(102, { thread: 12, kind: 'pull', time: '2026-12-05T10:05:00Z' });
const FOUNDER_USER = { id: FOUNDER.id, login: FOUNDER.login };
const RECORD_BODY = [
  'Closes #5',
  '',
  RECORD_HEADING,
  '',
  `- ${ISSUE_DECISION.html_url} – F12 in M4`,
  `- ${PULL_DECISION.html_url}`,
  '',
  '## Wie getestet',
].join('\r\n');

/**
 * The PR object of PR 12 at `HEAD` with `body`.
 * @param {string} body
 */
const pullWithBody = (body) => ({ title: 't', body, commits: 1, head: { sha: HEAD } });

/**
 * The answers for PR 12 with a record of `ISSUE_DECISION` and `PULL_DECISION`, changed by
 * `overrides` (endpoint → answer; undefined removes the endpoint).
 * @param {Record<string, unknown>} [overrides]
 */
function recordAnswers(overrides = {}) {
  /** @type {Record<string, unknown>} */
  const answers = {
    ...prAnswers({ body: RECORD_BODY }),
    // The record's link to the PR's own thread is a reference too, so the idea check reads it.
    [`${REPO}/issues/12`]: { state: 'open', labels: [], pull_request: {} },
    [`${REPO}/issues/comments/101`]: ISSUE_DECISION,
    [`${REPO}/issues/comments/102`]: PULL_DECISION,
    [page(`${REPO}/issues/12/comments`)]: [
      PULL_DECISION,
      { id: 7, user: { id: 362235692, login: 'nordbrise-agent' }, created_at: 'later' },
    ],
    [page(`${REPO}/issues/5/comments`)]: [ISSUE_DECISION],
    [page(`${REPO}/pulls/12/reviews`)]: [],
    [page(`${REPO}/pulls/12/comments`)]: [],
  };
  for (const [endpoint, value] of Object.entries(overrides)) {
    if (value === undefined) delete answers[endpoint];
    else answers[endpoint] = value;
  }
  return answers;
}

/**
 * The check of PR 12 with scope changes.
 * @param {Record<string, unknown>} answers
 */
const scopeCheck = (answers) => check(answers, { scopeChanges: true });

describe('specPullRequestCheck: binding lines', () => {
  it('reads each counted issue once, for the idea and the binding check', () => {
    const { reason, calls } = check(prAnswers({ body: 'Closes #5\nSiehe #5' }));
    assert.equal(reason, null);
    assert.equal(calls.filter(({ endpoint }) => endpoint === `${REPO}/issues/5`).length, 1);
  });

  it('leaves a spec PR with another closing form or four issues to the founder at once', () => {
    for (const body of ['Closes: #5', `Fixes ${ISSUE_URL}/5`, 'Closes o/r#5', 'Ich closes #5']) {
      const { reason, calls } = check(prAnswers({ body }));
      assert.match(reason ?? '', /names an issue to close in another form/, body);
      assert.equal(calls.length, 1);
    }
    const four = 'Closes #1\nCloses #2\nCloses #3\nCloses #4';
    assert.equal(check(prAnswers({ body: four })).reason, 'it closes more than 3 issues');
  });

  it('leaves a PR whose title or commit message closes an uncounted issue to the founder', () => {
    const extra = check(prAnswers({ messages: ['docs: flows', 'docs: more\n\nCloses #7'] }));
    assert.match(extra.reason ?? '', /^a commit message closes an issue that no line/);
    assert.equal(extra.calls.length, 2);
    const title = check(prAnswers({ title: 'docs(wallory): flows closes #7' }));
    assert.match(title.reason ?? '', /^its title closes an issue/);
    assert.equal(check(prAnswers({ messages: ['docs: flows\n\nCloses #5'] })).reason, null);
  });

  it('leaves a PR whose body hides a closing line or the record to the founder', () => {
    const { reason, calls } = check(prAnswers({ body: '<!--\nCloses #5\n-->' }));
    assert.match(reason ?? '', /an HTML comment, a code fence or raw HTML touches/);
    assert.equal(calls.length, 1);
    const template = '<!-- Vorlage -->\nCloses #5\n<!-- Hinweis -->';
    assert.equal(check(prAnswers({ body: template })).reason, null);
  });

  it('leaves a PR whose closing line names a pull request or a closed issue to the founder', () => {
    const answers = prAnswers();
    answers[`${REPO}/issues/5`] = { state: 'open', labels: [], pull_request: { url: 'x' } };
    assert.equal(check(answers).reason, 'its line `Closes #5` names a pull request, not an issue');
    answers[`${REPO}/issues/5`] = { state: 'closed', labels: [] };
    assert.equal(check(answers).reason, 'its line `Closes #5` names an issue that is not open');
  });

  it('leaves a PR that GitHub connects to an issue it does not close to the founder', () => {
    /** @param {number} number */
    const connected = (number) => ({
      event: 'connected',
      source: { issue: { html_url: `${ISSUE_URL}/${number}` } },
    });
    const answers = prAnswers({ events: [connected(6)], issues: { 5: [], 6: [] } });
    assert.equal(
      check(answers).reason,
      'GitHub links issue #6 to it, but no line `Closes #6` names it',
    );
    assert.equal(check(prAnswers({ events: [connected(5)] })).reason, null);
    assert.match(
      check(prAnswers({ events: [{ event: 'connected' }] })).reason ?? '',
      /`connected` event .* names no issue/,
    );
  });
});

describe('specPullRequestCheck: decision record', () => {
  it('passes a verified record and returns its links with created_at', () => {
    const { reason, decisions, calls } = scopeCheck(recordAnswers());
    assert.equal(reason, null);
    assert.deepEqual(decisions, [
      { url: ISSUE_DECISION.html_url, createdAt: '2026-12-05T10:00:00Z' },
      { url: PULL_DECISION.html_url, createdAt: '2026-12-05T10:05:00Z' },
    ]);
    assert.deepEqual(
      calls.map(({ endpoint }) => endpoint),
      [
        `${REPO}/pulls/12`,
        page(`${REPO}/pulls/12/commits`),
        page(`${REPO}/issues/12/timeline`),
        `${REPO}/issues/5`,
        `${REPO}/issues/12`,
        `${REPO}/issues/comments/101`,
        `${REPO}/issues/comments/102`,
        page(`${REPO}/issues/12/comments`),
        page(`${REPO}/issues/5/comments`),
        page(`${REPO}/pulls/12/reviews`),
        page(`${REPO}/pulls/12/comments`),
      ],
    );
  });

  it('reads no record without scope changes', () => {
    const { reason, calls } = check(recordAnswers());
    assert.equal(reason, null);
    assert.equal(calls.length, 5);
  });

  it('leaves a PR without a valid record to the founder before reading any comment', () => {
    for (const body of ['Closes #5', `Closes #5\n${RECORD_HEADING}\n- x`]) {
      const answers = recordAnswers({ [`${REPO}/pulls/12`]: pullWithBody(body) });
      const { reason, calls } = scopeCheck(answers);
      assert.match(reason ?? '', /decision record|no "## Festgehaltene/, body);
      assert.equal(calls.length, 4);
    }
  });

  it('leaves a PR to the founder when a linked comment fails its check', () => {
    const edited = { ...ISSUE_DECISION, updated_at: '2026-12-05T10:01:00Z' };
    const answers = recordAnswers({ [`${REPO}/issues/comments/101`]: edited });
    const { reason, decisions } = scopeCheck(answers);
    assert.equal(
      reason,
      `its decision record links ${ISSUE_DECISION.html_url} was edited, which voids it as a ` +
        'decision',
    );
    assert.deepEqual(decisions, []);
  });

  it('leaves a PR whose record links an issue it does not close to the founder', () => {
    const other = decision(103, { thread: 6 });
    const answers = recordAnswers({
      [`${REPO}/pulls/12`]: pullWithBody(`Closes #5\n${RECORD_HEADING}\n- ${other.html_url}\n`),
      [`${REPO}/issues/6`]: { state: 'open', labels: [] },
      [`${REPO}/issues/comments/103`]: other,
    });
    assert.match(scopeCheck(answers).reason ?? '', /thread that does not count/);
  });

  it('leaves a PR to the founder for later founder activity and for a change request', () => {
    const wait = {
      ...decision(104, { thread: 12, kind: 'pull', time: '2026-12-05T10:06:00Z' }),
      body: 'Warte noch.',
    };
    const comments = { [page(`${REPO}/issues/12/comments`)]: [PULL_DECISION, wait] };
    assert.match(
      scopeCheck(recordAnswers(comments)).reason ?? '',
      /issuecomment-104 .*came at or after/,
    );
    const changeRequest = {
      id: 9,
      user: FOUNDER_USER,
      state: 'CHANGES_REQUESTED',
      submitted_at: '2026-12-05T09:00:00Z',
    };
    const reviews = { [page(`${REPO}/pulls/12/reviews`)]: [changeRequest] };
    assert.match(scopeCheck(recordAnswers(reviews)).reason ?? '', /review 9 \(CHANGES_REQUESTED\)/);
    const inline = {
      id: 8,
      user: FOUNDER_USER,
      created_at: '2026-12-05T10:07:00Z',
      updated_at: '2026-12-05T10:07:00Z',
    };
    const inlineComments = { [page(`${REPO}/pulls/12/comments`)]: [inline] };
    assert.match(scopeCheck(recordAnswers(inlineComments)).reason ?? '', /review comment/);
  });

  it('leaves a PR to the founder when a read of the record fails or has an unexpected shape', () => {
    for (const endpoint of [
      `${REPO}/issues/comments/101`,
      `${REPO}/issues/comments/102`,
      page(`${REPO}/issues/12/comments`),
      page(`${REPO}/issues/5/comments`),
      page(`${REPO}/pulls/12/reviews`),
      page(`${REPO}/pulls/12/comments`),
    ]) {
      const { reason, decisions } = scopeCheck(recordAnswers({ [endpoint]: undefined }));
      assert.match(reason ?? '', /could not read it on GitHub .*HTTP 404/, endpoint);
      assert.deepEqual(decisions, []);
    }
    for (const [endpoint, value] of /** @type {[string, unknown][]} */ ([
      [page(`${REPO}/issues/12/comments`), [null]],
      [page(`${REPO}/pulls/12/reviews`), { id: 1 }],
      [page(`${REPO}/pulls/12/comments`), ['x']],
    ])) {
      const { reason } = scopeCheck(recordAnswers({ [endpoint]: value }));
      assert.match(reason ?? '', /could not read it on GitHub .*(unexpected shape|not a list)/);
    }
  });

  it('leaves a PR to the founder when a thread has more than ten pages', () => {
    const full = Array.from({ length: 100 }, (_, i) => ({ id: i, user: null }));
    const pages = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [page(`${REPO}/issues/5/comments`, i + 1), full]),
    );
    assert.match(
      scopeCheck(recordAnswers(pages)).reason ?? '',
      /issues\/5\/comments: more than 10 pages/,
    );
  });

  it('leaves a PR to the founder when the reads of the record exceed the deadline', () => {
    let clock = 0;
    const gh = stubGh(recordAnswers());
    const reader = createReader({
      deadlineMs: 50,
      now: () => clock,
      exec: (file, args, options) => {
        clock += 6;
        return gh.exec(file, args, options);
      },
    });
    const result = specPullRequestCheck(12, reader, { head: HEAD, scopeChanges: true });
    assert.match(result.reason ?? '', /could not read it on GitHub .*no time left/);
    assert.deepEqual(result.decisions, []);
  });
});
