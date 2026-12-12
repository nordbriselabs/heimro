// @ts-check
/**
 * The pure parts of the founder-decision record (ADR-0024, point 3): binding lines, the record
 * in the PR body, the check of one linked comment and the founder-activity check.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  RECORD_HEADING,
  bindingIssues,
  decisionCommentProblem,
  founderActivityProblem,
  hiddenRecordProblem,
  parseDecisionRecord,
  unboundClosingProblem,
} from './decision-record.mjs';
import { DECISION_CUTOFF, FOUNDER } from './gate.mjs';

const SITE = 'https://github.com/nordbriselabs/home-platform';
const API = 'https://api.github.com/repos/nordbriselabs/home-platform';
/** @param {number} thread @param {number} id */
const issueLink = (thread, id) => `${SITE}/issues/${thread}#issuecomment-${id}`;
/** @param {number} thread @param {number} id */
const pullLink = (thread, id) => `${SITE}/pull/${thread}#issuecomment-${id}`;
/** @param {string[]} lines */
const body = (lines) =>
  ['Text.', '', RECORD_HEADING, '', ...lines, '', '## Wie getestet', 'x'].join('\n');

describe('bindingIssues', () => {
  it('reads every keyword in every letter case as a whole line', () => {
    const keywords = ['close', 'closes', 'closed', 'fix', 'fixes', 'fixed'];
    const all = [...keywords, 'resolve', 'resolves', 'resolved'];
    for (const keyword of all) {
      for (const written of [
        keyword,
        keyword.toUpperCase(),
        keyword[0].toUpperCase() + keyword.slice(1),
      ]) {
        assert.deepEqual(bindingIssues(`${written} #5`), { issues: [5] }, written);
      }
    }
  });

  it('collects up to three issues, each once, with trailing whitespace allowed', () => {
    assert.deepEqual(bindingIssues('Closes #5\nFixes #6  \nCloses #5\nResolves #7\t'), {
      issues: [5, 6, 7],
    });
    assert.deepEqual(bindingIssues('Kein Bezug, nur #9 erwähnt.'), { issues: [] });
    assert.deepEqual(bindingIssues(''), { issues: [] });
  });

  it('leaves four issues to the founder', () => {
    const result = bindingIssues('Closes #1\nCloses #2\nCloses #3\nCloses #4');
    assert.deepEqual(result, { reason: 'it closes more than 3 issues' });
  });

  it('leaves every other closing form to the founder', () => {
    for (const line of [
      `Closes ${SITE}/issues/5`,
      'Closes nordbriselabs/home-platform#5',
      'Closes: #5',
      'Das hier closes #5 nebenbei.',
      ' Closes #5',
      'Closes  #5',
      'Closes #5, #6',
      '**Closes** #5',
      'fixes www.github.com/nordbriselabs/home-platform/issues/5',
      'fixes github.com/nordbriselabs/home-platform/issues/5',
      'Fixes GH-9',
      'closes gh-282',
      'fixes: GH-7',
      'Das closes, siehe gh-5',
      'fixes:\n#7',
      'Closes\n  - #7',
      'Resolves\nGH-7',
      'Fixes\nnordbriselabs/home-platform#7',
    ]) {
      const result = bindingIssues(`Text\n${line}\n`);
      assert.ok('reason' in result, line);
      assert.match(result.reason, /names an issue to close in another form/, line);
    }
  });

  it('reads a line ending with a keyword as plain when the next line names nothing', () => {
    assert.deepEqual(bindingIssues('Ein kleiner fix\nCloses #5'), { issues: [5] });
    assert.deepEqual(bindingIssues('Das closes\nnichts.'), { issues: [] });
  });

  it('scans a line of 65 000 dashes after a keyword in linear time', () => {
    const started = performance.now();
    assert.deepEqual(bindingIssues(`close${'-'.repeat(65000)}x`), { issues: [] });
    assert.deepEqual(bindingIssues('close-'.repeat(11000)), { issues: [] });
    assert.ok(performance.now() - started < 1000, 'took a second or more');
  });

  it('reads CRLF and lone CR like LF', () => {
    assert.deepEqual(bindingIssues('Text\r\nCloses #5\r\n'), { issues: [5] });
    assert.deepEqual(bindingIssues('Text\rCloses #6\r'), { issues: [6] });
  });

  it('refuses issue number 0 and one too large for a safe integer', () => {
    for (const line of ['Closes #0', 'Closes #000', `Closes #${'9'.repeat(20)}`]) {
      const result = bindingIssues(line);
      assert.ok('reason' in result, line);
      assert.match(result.reason, /names no valid issue number/);
    }
  });
});

describe('unboundClosingProblem', () => {
  /** @param {{ title?: string, messages?: string[], issues?: number[] }} texts */
  const problem = ({ title = 'docs(wallory): flows', messages = [], issues = [10] }) =>
    unboundClosingProblem({ title, messages, issues });

  it('passes texts that close nothing or only counted issues', () => {
    assert.equal(problem({ messages: ['docs: flows', 'fix(guard): review on #283'] }), null);
    assert.equal(problem({ messages: ['docs: flows\n\nCloses #10'] }), null);
    assert.equal(problem({ messages: ['docs: flows (fixes #10)'], title: 'Closes #10' }), null);
    assert.equal(problem({ messages: ['Closes #10, #11'], issues: [10, 11] }), null);
  });

  it('leaves an extra closing keyword in a commit message or the title to the founder', () => {
    const extra = problem({ messages: ['docs: flows', 'docs: more\r\n\r\nCloses #12'] });
    assert.match(extra ?? '', /^a commit message closes an issue that no line `Closes #N`/);
    assert.match(extra ?? '', /"Closes #12"/);
    assert.match(problem({ title: 'docs(wallory): flows, closes #12' }) ?? '', /^its title/);
    for (const line of [
      'closes #12',
      'FIXES: #12',
      'Resolved #12',
      'Closes #10, #12',
      'Closes #10 and fixes #12',
      'Closes nordbriselabs/home-platform#10',
      `Closes ${SITE}/issues/10`,
      'fixes www.github.com/nordbriselabs/home-platform/issues/10',
      'Fixes GH-9',
      'closes gh-282',
      'fixes: GH-7',
      'Closes GH-10',
      'fix: #12 Ablauf',
      'docs: x\n\nfixes:\n#12',
      'Closes #10 and fix\n#12',
    ]) {
      assert.match(problem({ messages: [line] }) ?? '', /closes an issue/, line);
      assert.match(problem({ title: line }) ?? '', /^its title closes an issue/, line);
    }
    assert.match(problem({ messages: ['Closes #10'], issues: [] }) ?? '', /closes an issue/);
  });

  it('joins a line ending with a keyword with the next one', () => {
    assert.equal(problem({ messages: ['docs: flows\n\nCloses:\n#10'] }), null);
    assert.equal(problem({ messages: ['Ein kleiner fix\nfür #12'] }), null);
  });

  it('leaves a line too long to scan to the founder, in linear time', () => {
    const started = performance.now();
    const dashes = `close${'-'.repeat(65000)}x`;
    assert.equal(
      problem({ messages: ['docs: x', dashes] }),
      'a commit message has a line longer than 1000 characters, which the guard does not scan',
    );
    assert.match(problem({ title: 'x'.repeat(1001) }) ?? '', /^its title has a line longer/);
    assert.equal(problem({ messages: [`docs: ${'x'.repeat(994)}`] }), null);
    assert.ok(performance.now() - started < 1000, 'took a second or more');
  });
});

describe('hiddenRecordProblem', () => {
  const record = [RECORD_HEADING, '', `- ${issueLink(5, 1)}`];

  it('passes a body whose comments and fences touch no line it reads', () => {
    const template = [
      '<!-- Bitte ausfüllen -->',
      '<!--',
      'Mehrzeiliger Hinweis der Vorlage',
      '-->',
      'Closes #5',
      '```',
      'Code',
      '````',
      ...record,
      '',
      '## Wie getestet',
      '~~~~',
      'Text',
      '<!-- egal -->',
    ];
    assert.equal(hiddenRecordProblem(template.join('\n')), null);
    assert.equal(hiddenRecordProblem(''), null);
  });

  it('leaves a body to the founder when a comment or fence touches a binding line', () => {
    for (const lines of [
      ['<!--', 'Closes #5', '-->'],
      ['<!-- x --> <!--', 'Closes #5', '-->'],
      ['```', 'Closes #5', '```'],
      ['~~~', 'Closes #5'],
      ['````', 'Closes #5', '```', 'Text', '````'],
      ['```', 'Text', '~~~', 'Closes #5', '```'],
      ['```<!--', 'Closes #5', '```'],
      ['```', '``` hidden', 'Closes #5', '```'],
      ['~~~', '~~~ x', 'Closes #5', '~~~'],
      ['````', '```', 'Closes #5', '````'],
      ['<?x', 'Closes #5', '?>'],
      ['Text <!DOCTYPE x', 'Closes #5'],
      ['<![CDATA[', 'Closes #5', ']]>'],
      ['<details>', 'Closes #5', '</details>'],
      ['<PRE>', 'Closes #5', '</PRE>'],
      ['<script>', 'Closes #5'],
      ['<style>', 'Closes #5'],
      ['<textarea>', 'Closes #5'],
      ['``` a`b', 'Closes #5'],
      ['Text <?x ?> zu', 'Closes #5'],
    ]) {
      assert.match(
        hiddenRecordProblem(lines.join('\r\n')) ?? '',
        /closing line or decision record that an HTML comment, a code fence or raw HTML touches/,
        JSON.stringify(lines),
      );
    }
  });

  it('reads a closer followed only by whitespace as the end of a fence', () => {
    assert.equal(hiddenRecordProblem(['```', 'Code', '```  \t', 'Closes #5'].join('\n')), null);
    assert.equal(hiddenRecordProblem(['~~~~', 'Code', '~~~~~', 'Closes #5'].join('\n')), null);
    // Raw HTML after the lines the guard reads does not matter.
    assert.equal(hiddenRecordProblem(['Closes #5', '<details>', 'x'].join('\n')), null);
  });

  it('leaves the reported repro bodies to the founder', () => {
    const repro = [
      '```',
      '``` hidden',
      'Closes #5',
      '',
      RECORD_HEADING,
      '',
      `- ${issueLink(5, 1)}`,
    ];
    assert.match(hiddenRecordProblem(repro.join('\n')) ?? '', /"Closes #5"/);
    const processing = ['Closes #5', '', '<?x', ...record, '?>'];
    assert.match(hiddenRecordProblem(processing.join('\n')) ?? '', /Festgehaltene/);
  });

  it('leaves a body to the founder when a comment or fence touches the record', () => {
    for (const lines of [
      ['<!--', ...record, '-->'],
      ['```', ...record, '```'],
      ['<!-- x -->', `${RECORD_HEADING}<!--`, `- ${issueLink(5, 1)}`, '-->'],
      [...record, '<!-- Notiz -->'],
      [...record, '```', '```'],
      ['<!-- Text', '# festgehaltene gründer-entscheidungen', '-->', ...record],
    ]) {
      assert.match(hiddenRecordProblem(lines.join('\n')) ?? '', /decision record/, lines[0]);
    }
  });
});

describe('parseDecisionRecord', () => {
  it('reads one link of an issue and of a pull request, with and without a note', () => {
    assert.deepEqual(parseDecisionRecord(body([`- ${issueLink(5, 101)}`])), {
      links: [{ url: issueLink(5, 101), kind: 'issues', thread: 5, commentId: '101' }],
    });
    const record = parseDecisionRecord(
      body([`- ${pullLink(12, 102)} – Datenmodell in M3/M4`, `- ${issueLink(5, 103)}`]),
    );
    assert.ok('links' in record);
    assert.deepEqual(
      record.links.map(({ kind, thread, commentId }) => [kind, thread, commentId]),
      [
        ['pull', 12, '102'],
        ['issues', 5, '103'],
      ],
    );
  });

  it('reads 20 links and stops at the end of the body', () => {
    const links = Array.from({ length: 20 }, (_, i) => `- ${issueLink(5, 200 + i)}`);
    const record = parseDecisionRecord(`${RECORD_HEADING}\n${links.join('\n')}`);
    assert.ok('links' in record);
    assert.equal(record.links.length, 20);
  });

  it('reads CRLF and lone CR like LF', () => {
    for (const lineBreak of ['\r\n', '\r']) {
      const record = parseDecisionRecord(
        body([`- ${issueLink(5, 101)}`]).replaceAll('\n', lineBreak),
      );
      assert.ok('links' in record, JSON.stringify(lineBreak));
    }
  });

  it('refuses 0 and 21 links', () => {
    assert.deepEqual(parseDecisionRecord(body([])), {
      reason: 'its decision record has 0 links, not 1 to 20',
    });
    const links = Array.from({ length: 21 }, (_, i) => `- ${issueLink(5, 200 + i)}`);
    assert.deepEqual(parseDecisionRecord(body(links)), {
      reason: 'its decision record has 21 links, not 1 to 20',
    });
  });

  it('refuses a body without the heading, or with two', () => {
    for (const text of [
      'Closes #5',
      `## Festgehaltene Gründer-Entscheidungen \n- ${issueLink(5, 1)}`,
      `### Festgehaltene Gründer-Entscheidungen\n- ${issueLink(5, 1)}`,
    ]) {
      assert.match(
        /** @type {{ reason: string }} */ (parseDecisionRecord(text)).reason,
        /has no "## Festgehaltene Gründer-Entscheidungen" section/,
      );
    }
    for (const second of [RECORD_HEADING, '# festgehaltene gründer-entscheidungen']) {
      const text = `${body([`- ${issueLink(5, 1)}`])}\n${second}\n- ${issueLink(5, 2)}`;
      assert.match(
        /** @type {{ reason: string }} */ (parseDecisionRecord(text)).reason,
        /more than one "## Festgehaltene/,
      );
    }
  });

  it('refuses every malformed line', () => {
    for (const line of [
      'Ein Satz.',
      `- https://github.com/other/repo/issues/5#issuecomment-1`,
      `- http://github.com/nordbriselabs/home-platform/issues/5#issuecomment-1`,
      `- ${SITE}/issues/x5#issuecomment-1`,
      `- ${SITE}/issues/5#issuecomment-1a`,
      `- ${SITE}/issues/5#issue-1`,
      `- ${SITE}/issues/5#discussion_r1`,
      `- ${SITE}/issues/5`,
      `- ${SITE}/discussions/5#issuecomment-1`,
      `* ${issueLink(5, 1)}`,
      `-  ${issueLink(5, 1)}`,
      `- ${issueLink(5, 1)} `,
      `- ${issueLink(5, 1)} - Notiz`,
      `- ${issueLink(5, 1)} – siehe ${issueLink(5, 2)}`,
      `- ${issueLink(5, 1)} – <!-- versteckt -->`,
      `- <${issueLink(5, 1)}>`,
      `- [Link](${issueLink(5, 1)})`,
      `- ${issueLink(5, 1)} – siehe [Ticket]`,
      `- ${issueLink(5, 1)} – siehe ](#5)`,
      `- ${issueLink(5, 1)} – /nordbriselabs/home-platform/issues/6`,
      `- ${issueLink(5, 1)} –  /issues/6`,
      '### Unterpunkt',
      '   ',
    ]) {
      const record = parseDecisionRecord(body([`- ${issueLink(5, 9)}`, line]));
      assert.ok('reason' in record, line);
      assert.match(record.reason, /a line that is not `- <comment link>`/, line);
    }
  });

  it('refuses a link listed twice', () => {
    const record = parseDecisionRecord(body([`- ${issueLink(5, 1)}`, `- ${issueLink(5, 1)} – x`]));
    assert.deepEqual(record, { reason: `its decision record lists ${issueLink(5, 1)} twice` });
  });
});

/**
 * A founder decision comment on issue 5 with `id` 101, changed by `overrides`.
 * @param {Record<string, unknown>} [overrides]
 */
const comment = (overrides = {}) => ({
  id: 101,
  html_url: issueLink(5, 101),
  issue_url: `${API}/issues/5`,
  user: { id: FOUNDER.id, login: FOUNDER.login, type: 'User' },
  performed_via_github_app: null,
  created_at: '2026-12-05T10:00:00Z',
  updated_at: '2026-12-05T10:00:00Z',
  body: 'Entscheidung: F12 kommt in M4.\r\nDanke.',
  ...overrides,
});
const LINK = /** @type {import('./decision-record.mjs').DecisionLink} */ ({
  url: issueLink(5, 101),
  kind: 'issues',
  thread: 5,
  commentId: '101',
});
const THREADS = new Set([12, 5]);

describe('decisionCommentProblem', () => {
  it('accepts an unedited, marked founder comment in a counted thread', () => {
    assert.equal(decisionCommentProblem(comment(), LINK, THREADS), null);
    assert.equal(
      decisionCommentProblem(comment({ body: '  \tEntscheidung:ja' }), LINK, THREADS),
      null,
    );
    // Markup, entities and invisible characters alone are no footer.
    const marked = 'Entscheidung: **ja**&nbsp;&#x110000;&#65;​ <b>Claude</b> und Code';
    assert.equal(decisionCommentProblem(comment({ body: marked }), LINK, THREADS), null);
    const pull = {
      ...LINK,
      url: pullLink(12, 101),
      kind: /** @type {const} */ ('pull'),
      thread: 12,
    };
    const onPull = comment({ html_url: pullLink(12, 101), issue_url: `${API}/issues/12` });
    assert.equal(decisionCommentProblem(onPull, pull, THREADS), null);
  });

  it('accepts a comment created exactly at the cut-off', () => {
    const atCutoff = comment({ created_at: DECISION_CUTOFF, updated_at: DECISION_CUTOFF });
    assert.equal(decisionCommentProblem(atCutoff, LINK, THREADS), null);
  });

  it('refuses each failure on its own', () => {
    for (const [overrides, expected] of /** @type {[Record<string, unknown>, RegExp][]} */ ([
      [{ html_url: issueLink(5, 102) }, /is not where GitHub shows/],
      [{ html_url: issueLink(5, 101).toUpperCase() }, /is not where GitHub shows/],
      [{ issue_url: `${API}/issues/6` }, /belongs to another thread/],
      [{ issue_url: `${API}/pulls/5` }, /belongs to another thread/],
      [{ user: { id: 1, login: FOUNDER.login, type: 'User' } }, /not written by the founder/],
      [{ user: { id: FOUNDER.id, login: 'waschndolos2', type: 'User' } }, /not written by/],
      [{ user: { id: FOUNDER.id, login: 'waschndolos', type: 'User' } }, /not written by/],
      [{ user: { id: FOUNDER.id, login: FOUNDER.login, type: 'Bot' } }, /not written by/],
      [{ user: null }, /not written by the founder/],
      [{ performed_via_github_app: { id: 1 } }, /posted through an app/],
      [{ performed_via_github_app: undefined }, /posted through an app/],
      [
        { created_at: '2026-11-27T23:59:59Z', updated_at: '2026-11-27T23:59:59Z' },
        /written before 2026-11-28T00:00:00Z/,
      ],
      [{ created_at: 'gestern', updated_at: 'gestern' }, /unreadable time/],
      [{ created_at: '2026-13-45T99:00:00Z', updated_at: '2026-13-45T99:00:00Z' }, /unreadable/],
      [{ updated_at: '2026-12-05T10:00:01Z' }, /was edited/],
      [{ body: 'Entscheidung: ja\n\n_Generated with Claude Code_' }, /agent footer/],
      [{ body: 'Entscheidung: ja – claude code' }, /agent footer/],
      [{ body: 'Entscheidung: ja – ClaudeCode' }, /agent footer/],
      [{ body: 'Entscheidung: ja – CLAUDE\n CODE' }, /agent footer/],
      [{ body: 'Entscheidung: ja – Claude​Code' }, /agent footer/],
      [{ body: 'Entscheidung: ja – Clau⁠de﻿ Co‍de' }, /agent footer/],
      [{ body: 'Entscheidung: ja – Claude&nbsp;Code' }, /agent footer/],
      [{ body: 'Entscheidung: ja – Claude&#32;Code' }, /agent footer/],
      [{ body: 'Entscheidung: ja – Cl&#x61;ude Code' }, /agent footer/],
      [{ body: 'Entscheidung: ja – Claude&#x200B;Code' }, /agent footer/],
      [{ body: 'Entscheidung: ja – **Claude** _Code_' }, /agent footer/],
      [{ body: 'Entscheidung: ja – C*l*a~~u~~d`e` C\\ode' }, /agent footer/],
      [{ body: 'Entscheidung: ja – Claude<!-- -->Code' }, /agent footer/],
      [{ body: 'Entscheidung: ja – [x](https://claude.ai/code/session_1)' }, /agent footer/],
      [{ body: 'Entscheidung: ja – https://claude.com/claude-code' }, /agent footer/],
      [{ body: 'Entscheidung: ja – CLAUDE.AI/CODE' }, /agent footer/],
      [{ body: 'Entscheidung: ja – Claude<!-- <x> -->Code' }, /agent footer/],
      [{ body: 'Entscheidung: ja – [Claude](a) [Code](b)' }, /agent footer/],
      [{ body: 'Entscheidung: ja – [Claude](https://x.example/) Code' }, /agent footer/],
      [{ body: 'Entscheidung: ja – Claude‎Code' }, /agent footer/],
      [{ body: 'Entscheidung: ja – Claude‮ Code' }, /agent footer/],
      [{ body: 'Entscheidung: ja – Cláude Co️de' }, /agent footer/],
      [{ body: 'Ja, so machen wir es.' }, /does not start with "Entscheidung:"/],
      [{ body: 'Hallo\nEntscheidung: ja' }, /does not start with/],
      [{ body: 'Hallo\r\nEntscheidung: ja' }, /does not start with/],
      [{ body: 'entscheidung: ja' }, /does not start with/],
      [{ body: 'Entscheidung： ja' }, /does not start with/],
      [{ body: 'Entscheidung ja' }, /does not start with/],
      [{ body: null }, /has no readable text/],
    ])) {
      const problem = decisionCommentProblem(comment(overrides), LINK, THREADS);
      assert.match(problem ?? '', expected, JSON.stringify(overrides));
      assert.ok(problem?.startsWith(LINK.url), problem ?? '');
    }
  });

  it('refuses a comment in a thread that does not count', () => {
    const problem = decisionCommentProblem(comment(), LINK, new Set([12]));
    assert.match(problem ?? '', /thread that does not count/);
  });

  it('refuses an answer that is no comment', () => {
    for (const answer of [null, [], 'x']) {
      assert.equal(decisionCommentProblem(answer, LINK, THREADS), `${LINK.url} is no comment`);
    }
  });
});

const T = Date.parse('2026-12-05T10:00:00Z');
const FOUNDER_USER = { id: FOUNDER.id, login: FOUNDER.login };
const AGENT_USER = { id: 362235692, login: 'nordbrise-agent' };
/** @param {number} minutes after T @returns {string} */
const at = (minutes) => new Date(T + minutes * 60_000).toISOString().replace('.000Z', 'Z');

/**
 * An issue comment written `created` minutes after T, last edited `updated` minutes after T.
 * @param {number} id
 * @param {number} created
 * @param {{ updated?: number, user?: unknown, body?: string }} [options]
 */
const thread = (
  id,
  created,
  { updated = created, user = FOUNDER_USER, body: text = 'x' } = {},
) => ({
  id,
  html_url: issueLink(5, id),
  user,
  created_at: at(created),
  updated_at: at(updated),
  body: text,
});
/**
 * A review in `state`, submitted `minutes` after T (null: no `submitted_at`).
 * @param {number} id
 * @param {string} state
 * @param {number | null} minutes
 * @param {unknown} [user]
 */
const review = (id, state, minutes, user = FOUNDER_USER) => ({
  id,
  state,
  user,
  ...(minutes === null ? {} : { submitted_at: at(minutes) }),
});
/**
 * A `review_dismissed` event of review `reviewId` by `actor`.
 * @param {number} reviewId
 * @param {unknown} [actor]
 */
const dismissal = (reviewId, actor = FOUNDER_USER) => ({
  event: 'review_dismissed',
  actor,
  dismissed_review: { state: 'changes_requested', review_id: reviewId },
});

/**
 * The activity check with linked decisions at the given minutes after T (IDs 101, 102, …) and
 * their comments in the thread, plus `more`.
 * @param {number[]} decisions
 * @param {Partial<import('./decision-record.mjs').Activity>} [more]
 */
function activity(decisions, more = {}) {
  const linked = decisions.map((minutes, i) =>
    thread(101 + i, minutes, { body: 'Entscheidung: x' }),
  );
  return founderActivityProblem({
    decisions: decisions.map((minutes, i) => ({
      id: String(101 + i),
      createdAt: T + minutes * 60_000,
    })),
    comments: [...linked, ...(more.comments ?? [])],
    reviews: more.reviews ?? [],
    reviewComments: more.reviewComments ?? [],
    timeline: more.timeline ?? [],
  });
}

describe('founderActivityProblem', () => {
  it('passes with only the decisions and older or foreign activity', () => {
    assert.equal(activity([0]), null);
    assert.equal(
      activity([0, 5], {
        comments: [thread(1, -10), thread(2, 30, { user: AGENT_USER })],
        reviews: [review(3, 'COMMENTED', -1), review(4, 'APPROVED', 40, AGENT_USER)],
        reviewComments: [thread(5, -2), { ...thread(6, 50), user: null }],
      }),
      null,
    );
  });

  it('blocks a newer unlinked founder comment, also one with an agent footer', () => {
    for (const text of ['Warte bitte.', 'Ok\n\n_Generated with Claude Code_']) {
      const problem = activity([0], { comments: [thread(1, 1, { body: text })] });
      assert.match(
        problem ?? '',
        /the founder's comment .*issuecomment-1 \(2026-12-05T10:01:00\.000Z\) came at or after/,
      );
    }
  });

  it('blocks an older founder comment edited after the decision', () => {
    assert.match(activity([0], { comments: [thread(1, -60, { updated: 2 })] }) ?? '', /comment/);
  });

  it('blocks a newer founder review and review comment', () => {
    assert.match(
      activity([0], { reviews: [review(7, 'COMMENTED', 1)] }) ?? '',
      /review 7 \(COMMENTED\)/,
    );
    assert.match(
      activity([0], { reviewComments: [thread(8, 1)] }) ?? '',
      /the founder's review comment .*issuecomment-8/,
    );
  });

  it('matches the founder by login only and by ID only', () => {
    for (const user of [
      { id: 1, login: FOUNDER.login },
      { id: 1, login: FOUNDER.login.toUpperCase() },
      { id: FOUNDER.id, login: 'renamed' },
      { id: FOUNDER.id },
    ]) {
      assert.match(activity([0], { comments: [thread(1, 1, { user })] }) ?? '', /came at or after/);
    }
  });

  it('blocks an item at exactly T, and not one older than T', () => {
    assert.match(activity([0], { comments: [thread(1, 0)] }) ?? '', /came at or after/);
    assert.equal(activity([0], { comments: [thread(1, -1)] }), null);
  });

  it('lets a strictly later linked decision lift an interruption, but not one at the same time', () => {
    const interruption = { comments: [thread(1, 5)] };
    assert.equal(activity([0, 6], interruption), null);
    assert.match(activity([0, 5], interruption) ?? '', /came at or after/);
    assert.equal(activity([0, 6], { reviews: [review(2, 'COMMENTED', 5)] }), null);
  });

  it('blocks a founder item without a readable time, whatever decisions follow', () => {
    const undated = { ...thread(1, 1), updated_at: null };
    assert.match(
      activity([0, 60], { comments: [undated] }) ?? '',
      /at a time GitHub does not show/,
    );
    assert.match(
      activity([0, 60], { reviewComments: [{ ...thread(2, 1), created_at: 'x' }] }) ?? '',
      /at a time GitHub does not show/,
    );
    assert.match(activity([0, 60], { reviews: [review(3, 'COMMENTED', null)] }) ?? '', /review 3/);
  });

  it('never lifts a change request with a decision', () => {
    const problem = activity([10], { reviews: [review(1, 'CHANGES_REQUESTED', -5)] });
    assert.match(
      problem ?? '',
      /review 1 \(CHANGES_REQUESTED\) requests changes .*a decision never lifts it/,
    );
    for (const later of ['COMMENTED', 'PENDING']) {
      const reviews = [review(1, 'CHANGES_REQUESTED', -5), review(2, later, -2)];
      assert.match(activity([10], { reviews }) ?? '', /review 1 \(CHANGES_REQUESTED\)/, later);
    }
    const pendingWithoutTime = [review(1, 'CHANGES_REQUESTED', -5), review(2, 'PENDING', null)];
    assert.match(activity([10], { reviews: pendingWithoutTime }) ?? '', /review 1/);
  });

  it('counts a change request as replaced by a strictly later founder approval', () => {
    const replaced = [review(1, 'CHANGES_REQUESTED', -5), review(2, 'APPROVED', -2)];
    assert.equal(activity([0], { reviews: replaced }), null);
    const same = [review(1, 'CHANGES_REQUESTED', -5), review(2, 'APPROVED', -5)];
    assert.match(activity([0], { reviews: same }) ?? '', /review 1/);
    const earlier = [review(2, 'APPROVED', -6), review(1, 'CHANGES_REQUESTED', -5)];
    assert.match(activity([0], { reviews: earlier }) ?? '', /review 1/);
    const foreign = [review(1, 'CHANGES_REQUESTED', -5), review(2, 'APPROVED', -2, AGENT_USER)];
    assert.match(activity([0], { reviews: foreign }) ?? '', /review 1/);
    const undatedApproval = [review(1, 'CHANGES_REQUESTED', -5), review(2, 'APPROVED', null)];
    assert.match(activity([0], { reviews: undatedApproval }) ?? '', /review 1/);
  });

  it('counts an approval as a replacement only by the founder ID and exact login', () => {
    for (const user of [
      { id: FOUNDER.id, login: 'someone' },
      { id: FOUNDER.id, login: FOUNDER.login.toLowerCase() },
      { id: 1, login: FOUNDER.login },
      { login: FOUNDER.login },
    ]) {
      const reviews = [review(1, 'CHANGES_REQUESTED', -5), review(2, 'APPROVED', -2, user)];
      assert.match(
        activity([0], { reviews }) ?? '',
        /review 1 \(CHANGES_REQUESTED\)/,
        JSON.stringify(user),
      );
    }
  });

  it('never replaces a change request without a readable time', () => {
    const reviews = [review(1, 'CHANGES_REQUESTED', null), review(2, 'APPROVED', -2)];
    assert.match(activity([0], { reviews }) ?? '', /review 1 \(CHANGES_REQUESTED\)/);
  });

  it('counts a dismissed review as replaced only when the founder dismissed it', () => {
    const reviews = [review(1, 'DISMISSED', -5)];
    assert.equal(activity([0], { reviews, timeline: [{ event: 'labeled' }, dismissal(1)] }), null);
    for (const timeline of [
      [],
      [dismissal(2)],
      [dismissal(1, AGENT_USER)],
      [dismissal(1, { id: FOUNDER.id, login: 'someone' })],
      [dismissal(1, { id: 1, login: FOUNDER.login })],
      [dismissal(1, null)],
      [{ event: 'review_dismissed', actor: FOUNDER_USER }],
      [{ ...dismissal(1), dismissed_review: { review_id: '1' } }],
      [null, 'x'],
    ]) {
      assert.match(
        activity([0], { reviews, timeline }) ?? '',
        /review 1 \(DISMISSED\)/,
        JSON.stringify(timeline),
      );
    }
    const replacedLater = [review(1, 'DISMISSED', -5), review(2, 'APPROVED', -1)];
    assert.equal(activity([0], { reviews: replacedLater }), null);
    const noId = [{ ...review(1, 'DISMISSED', -5), id: undefined }];
    assert.match(activity([0], { reviews: noId, timeline: [dismissal(1)] }) ?? '', /DISMISSED/);
  });

  it('denies an approval followed by a change request', () => {
    const reviews = [review(1, 'APPROVED', -5), review(2, 'CHANGES_REQUESTED', -2)];
    assert.match(activity([0], { reviews }) ?? '', /review 2 \(CHANGES_REQUESTED\)/);
  });

  it('needs at least one decision', () => {
    assert.equal(activity([]), 'the decision record has no verified decision');
  });

  it('throws on an entry that is not an object', () => {
    assert.throws(() => activity([0], { comments: [null] }), /a comment has an unexpected shape/);
    assert.throws(() => activity([0], { reviewComments: ['x'] }), /a review comment has/);
    assert.throws(() => activity([0], { reviews: [[]] }), /a review has an unexpected shape/);
  });
});
