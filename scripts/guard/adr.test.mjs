// @ts-check
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  adrNumber,
  contentAfterTool,
  decisionViolation,
  isArchitectSubagent,
  lacksDecidedBy,
  protectedChange,
  readmeStatuses,
  statusWord,
  storedName,
} from './adr.mjs';

/** @param {string} status */
const adr = (status, body = 'Context.') =>
  `# ADR-0009: Title\n\n- **Status:** ${status}\n- **Date:** 2026-11-21\n\n## Context\n\n${body}\n`;

/** @param {string} status @param {string} decidedBy */
const adrDecidedBy = (status, decidedBy) =>
  `# ADR-0012: Title\n\n- **Status:** ${status}\n- **Scope:** org\n- **Decided by:** ${decidedBy}\n`;

describe('adrNumber', () => {
  it('recognises ADR files but not the template or other files', () => {
    assert.equal(adrNumber('docs/adr/0007-zeitstempel-und-id-format.md'), '0007');
    assert.equal(adrNumber('/home/x/home-platform/docs/adr/0012-sync.md'), '0012');
    assert.equal(adrNumber('docs/adr/0000-template.md'), null);
    assert.equal(adrNumber('docs/adr/README.md'), null);
    assert.equal(adrNumber('docs/specs/heimro/spec.md'), null);
  });

  it('ignores case, as macOS and Windows file systems do', () => {
    assert.equal(adrNumber('docs/ADR/0012-Sync.MD'), '0012');
    assert.equal(adrNumber('C:\\repo\\Docs\\Adr\\0013-x.md'), '0013');
    assert.equal(adrNumber('docs/ADR/0000-template.md'), null);
  });
});

describe('storedName', () => {
  it('prefers the exact name, as on a case-sensitive file system with both spellings', () => {
    assert.equal(storedName('0012-X.md', ['0012-x.md', '0012-X.md']), '0012-X.md');
  });

  it('finds the stored spelling ignoring case, as macOS and Windows open it', () => {
    assert.equal(storedName('0012-X.MD', ['README.md', '0012-x.md']), '0012-x.md');
  });

  it('keeps the name when nothing matches', () => {
    assert.equal(storedName('0013-new.md', ['0012-x.md']), '0013-new.md');
  });
});

describe('isArchitectSubagent', () => {
  it('accepts only a subagent of type architect, which Claude Code gives an agent_id', () => {
    assert.equal(isArchitectSubagent({ agent_type: 'architect', agent_id: 'agent-1' }), true);
  });

  it('rejects a main session started as architect, and every other caller', () => {
    // `--agent architect` and `"agent": "architect"` in settings both give agent_type, no agent_id.
    assert.equal(isArchitectSubagent({ agent_type: 'architect' }), false);
    assert.equal(isArchitectSubagent({ agent_type: 'architect', agent_id: 7 }), false);
    assert.equal(isArchitectSubagent({ agent_type: 'implementer', agent_id: 'agent-2' }), false);
    assert.equal(isArchitectSubagent({}), false);
  });
});

describe('statusWord', () => {
  it('reads the first word of the status line', () => {
    assert.equal(statusWord(adr('Proposed')), 'Proposed');
    assert.equal(statusWord(adr('Accepted – amended by [ADR-0006](0006-x.md)')), 'Accepted');
    assert.equal(statusWord(adr('Superseded by ADR-0010')), 'Superseded');
    assert.equal(statusWord('# ADR without status'), null);
    assert.equal(statusWord(adr('Draft')), null);
  });
});

describe('protectedChange', () => {
  it('lets agents create ADRs with any status', () => {
    assert.equal(protectedChange(null, adr('Proposed')), null);
    assert.equal(protectedChange(null, adr('Accepted')), null);
    assert.equal(protectedChange(null, adr('Rejected')), null);
  });

  it('lets agents revise, decide and delete ADRs that are Proposed at the base', () => {
    assert.equal(protectedChange(adr('Proposed'), adr('Proposed', 'Better context.')), null);
    assert.equal(protectedChange(adr('Proposed'), adr('Accepted')), null);
    assert.equal(protectedChange(adr('Proposed'), adr('Rejected')), null);
    assert.equal(protectedChange(adr('Proposed'), null), null);
  });

  it('treats an ADR without a recognisable status at the base as not decided', () => {
    assert.equal(protectedChange('# ADR-0009: Title\n', adr('Accepted')), null);
  });

  it('protects every decided status at the base from edits', () => {
    for (const status of ['Accepted', 'Rejected', 'Superseded by ADR-0010', 'Deprecated']) {
      const word = status.split(' ')[0];
      assert.deepEqual(protectedChange(adr(status), adr(status, 'Rewritten.')), {
        message: `editing an ADR that is ${word} on main`,
      });
    }
    assert.deepEqual(protectedChange(adr('Accepted'), adr('Superseded by ADR-0010')), {
      message: 'editing an ADR that is Accepted on main',
    });
  });

  it('protects an ADR decided at the base from deletion', () => {
    assert.deepEqual(protectedChange(adr('Accepted'), null), {
      message: 'deleting an ADR that is Accepted on main',
    });
  });

  it('ignores no-op changes', () => {
    assert.equal(protectedChange(adr('Accepted'), adr('Accepted')), null);
  });

  it('calls moving a decided ADR to another path renaming, even with the same content', () => {
    assert.deepEqual(protectedChange(adr('Accepted'), adr('Accepted'), { renamed: true }), {
      message: 'renaming an ADR that is Accepted on main',
    });
    assert.equal(protectedChange(adr('Proposed'), adr('Proposed'), { renamed: true }), null);
  });

  it('names another base in the message', () => {
    const where = 'in the working copy';
    assert.deepEqual(protectedChange(adr('Rejected'), adr('Proposed'), { where }), {
      message: 'editing an ADR that is Rejected in the working copy',
    });
  });
});

describe('decisionViolation', () => {
  /** @type {import('./git.mjs').FileLookup} */
  const proposedAtHead = { state: 'found', content: adr('Proposed') };

  /** @param {Partial<Parameters<typeof decisionViolation>[0]>} edit */
  const decide = (edit) =>
    decisionViolation({
      current: adr('Proposed'),
      after: adr('Accepted'),
      byArchitect: false,
      committed: proposedAtHead,
      ...edit,
    });

  it('lets only the architect subagent decide an ADR', () => {
    assert.equal(decide({ byArchitect: true }), null);
    assert.equal(decide({ after: adr('Rejected'), byArchitect: true }), null);
    assert.match(decide({})?.message ?? '', /setting the status to Accepted is the architect's/);
    assert.match(decide({})?.message ?? '', /--agent architect does not count/);
  });

  it('lets the architect decide only an ADR committed as Proposed at HEAD', () => {
    /** @type {[import('./git.mjs').FileLookup, RegExp][]} */
    const cases = [
      [{ state: 'absent' }, /the ADR is not committed as Proposed at HEAD/],
      [{ state: 'found', content: '# ADR without status\n' }, /not committed as Proposed at HEAD/],
      [{ state: 'found', content: adr('Accepted') }, /the ADR is Accepted at HEAD/],
      [{ state: 'failed' }, /git could not read HEAD/],
    ];
    for (const [committed, message] of cases) {
      assert.match(decide({ byArchitect: true, committed })?.message ?? '', message);
    }
  });

  it('treats switching to another decided status as a decision too', () => {
    const switchToRejected = { current: adr('Accepted'), after: adr('Rejected') };
    assert.match(decide(switchToRejected)?.message ?? '', /Accepted in the working copy/);
    /** @type {import('./git.mjs').FileLookup} */
    const committedAccepted = { state: 'found', content: adr('Accepted') };
    assert.match(
      decide({ ...switchToRejected, byArchitect: true, committed: committedAccepted })?.message ??
        '',
      /setting the status to Rejected needs a committed Proposed draft, but the ADR is Accepted at HEAD/,
    );
    assert.equal(decide({ ...switchToRejected, byArchitect: true }), null, 'Proposed at HEAD');
  });

  it('lets only the architect subagent edit an ADR that is decided in the working copy', () => {
    const decided = { current: adr('Accepted') };
    const edits = [
      adr('Accepted', 'Rewritten.'),
      adr('Accepted – amended by ADR-0013'),
      adr('Proposed'),
    ];
    for (const after of edits) {
      assert.match(
        decide({ ...decided, after })?.message ?? '',
        /the ADR is Accepted in the working copy, and after the architect's decision only/,
      );
      assert.equal(decide({ ...decided, after, byArchitect: true }), null);
    }
  });

  it('allows edits that neither decide nor touch a decided ADR', () => {
    assert.equal(decide({ after: adr('Proposed', 'Better context.') }), null);
    assert.equal(decide({ after: '# ADR without status\n' }), null);
    assert.equal(decide({ current: adr('Accepted'), after: adr('Accepted') }), null);
  });

  it('takes no ADR number, so it judges an ADR-0009 like any other', () => {
    // `adr()` writes ADR-0009, a number this check used to skip. The hook test with an
    // ADR-0011 that exists only on a branch shows the same end to end.
    assert.match(decide({})?.message ?? '', /architect's decision/);
    assert.equal(decide({ byArchitect: true }), null);
  });

  it('blocks a new ADR file that starts decided, for everyone', () => {
    for (const byArchitect of [false, true]) {
      const result = decide({ current: null, byArchitect, committed: { state: 'absent' } });
      assert.match(result?.message ?? '', /a new ADR starts as Proposed, not Accepted/);
    }
    assert.equal(decide({ current: null, after: adr('Proposed') }), null);
  });
});

describe('lacksDecidedBy', () => {
  const filled = 'architect (agent), 2026-11-23, after review by pr-reviewer, security-reviewer';

  it('accepts a decided ADR from ADR-0012 on with a filled line', () => {
    assert.equal(lacksDecidedBy('0012', adrDecidedBy('Accepted', filled)), false);
    assert.equal(lacksDecidedBy('0012', adrDecidedBy('Rejected', 'Founder, 2026-11-23')), false);
    const reopened = 'architect (agent), 2026-11-23, after review by pr-reviewer (reopened)';
    assert.equal(lacksDecidedBy('0012', adrDecidedBy('Accepted', reopened)), false);
  });

  it('flags a decided ADR from ADR-0012 on without a filled line', () => {
    for (const value of ['', '…', '...', '-', 'TBD', 'pending', 'Pending (review)', 'open']) {
      assert.equal(lacksDecidedBy('0012', adrDecidedBy('Accepted', value)), true, value);
    }
    // Without a date nothing counts as filled, so unknown placeholders cannot slip through.
    for (const value of ['Founder (pending)', '–', '—', 'n/a', 'TBD.', 'Founder', '23.11.2026']) {
      assert.equal(lacksDecidedBy('0012', adrDecidedBy('Accepted', value)), true, value);
    }
    // A date does not help while a placeholder is left.
    const withPlaceholder = [
      '… after review by <reviewers>',
      'architect (agent), 2026-11-23, after review by <reviewers>',
      'architect (agent), <2026-11-23>, after review by pr-reviewer',
      'pending, 2026-11-23',
      'open – 2026-11-23',
      'architect (agent), 2026-11-23, after review by TBD',
      'architect (agent), YYYY-11-23, after review by pr-reviewer',
    ];
    for (const value of withPlaceholder) {
      assert.equal(lacksDecidedBy('0012', adrDecidedBy('Accepted', value)), true, value);
    }
    const template = adrDecidedBy('Accepted', 'architect (agent), YYYY-MM-DD, after review by …');
    assert.equal(lacksDecidedBy('0013', template), true);
    assert.equal(lacksDecidedBy('0012', adr('Accepted')), true);
  });

  it('ignores Proposed ADRs and ADRs before ADR-0012', () => {
    assert.equal(lacksDecidedBy('0012', adrDecidedBy('Proposed', 'pending')), false);
    assert.equal(lacksDecidedBy('0011', adrDecidedBy('Accepted', '')), false);
    assert.equal(lacksDecidedBy('0007', adr('Accepted')), false);
  });
});

describe('contentAfterTool', () => {
  const before = adr('Proposed');

  it('returns the written content for Write', () => {
    assert.equal(contentAfterTool('Write', { content: 'new' }, before), 'new');
  });

  it('applies Edit and MultiEdit like Claude Code does', () => {
    const edit = { old_string: 'Proposed', new_string: 'Accepted' };
    assert.equal(contentAfterTool('Edit', edit, before), adr('Accepted'));
    const multi = { edits: [edit, { old_string: 'Context.', new_string: '$& more' }] };
    assert.equal(contentAfterTool('MultiEdit', multi, before), adr('Accepted', '$& more'));
  });

  it('replaces every occurrence with replace_all, and only the first without', () => {
    const twice = adr('Proposed', 'Still Proposed.');
    const edit = { old_string: 'Proposed', new_string: 'Accepted' };
    assert.equal(
      contentAfterTool('Edit', { ...edit, replace_all: true }, twice),
      adr('Accepted', 'Still Accepted.'),
    );
    assert.equal(contentAfterTool('Edit', edit, twice), adr('Accepted', 'Still Proposed.'));
  });

  it('treats an empty old_string on a missing or empty file as creating it', () => {
    const create = { old_string: '', new_string: adr('Accepted') };
    assert.equal(contentAfterTool('Edit', create, null), adr('Accepted'));
    assert.equal(contentAfterTool('Edit', create, ''), adr('Accepted'));
    const createThenEdit = { edits: [create, { old_string: 'Context.', new_string: 'More.' }] };
    assert.equal(contentAfterTool('MultiEdit', createThenEdit, null), adr('Accepted', 'More.'));
  });

  it('gives up when the result cannot be known', () => {
    assert.equal(
      contentAfterTool('Edit', { old_string: 'missing', new_string: 'x' }, before),
      undefined,
    );
    assert.equal(contentAfterTool('Edit', { old_string: 'a', new_string: 'b' }, null), undefined);
    // Claude Code refuses an empty old_string on a file with content, also later in a MultiEdit.
    assert.equal(contentAfterTool('Edit', { old_string: '', new_string: 'x' }, before), undefined);
    const twice = {
      edits: [
        { old_string: '', new_string: 'a' },
        { old_string: '', new_string: 'b' },
      ],
    };
    assert.equal(contentAfterTool('MultiEdit', twice, null), undefined);
    assert.equal(contentAfterTool('MultiEdit', { edits: [] }, null), undefined);
    assert.equal(contentAfterTool('MultiEdit', { edits: 'x' }, null), undefined);
    assert.equal(contentAfterTool('MultiEdit', { edits: [null] }, before), undefined);
    assert.equal(contentAfterTool('Edit', { old_string: 'Proposed' }, before), undefined);
    assert.equal(contentAfterTool('Write', { content: 7 }, before), undefined);
    assert.equal(contentAfterTool('Bash', { command: 'sed' }, before), undefined);
  });
});

describe('readmeStatuses', () => {
  it('reads number and status from the overview table', () => {
    const readme = [
      '| No.  | Title | Scope | Status |',
      '| ---- | ----- | ----- | ------ |',
      '| 0001 | [Repo structure](0001-repo.md) | org | Accepted |',
      '| 0007 | [Timestamps](0007-ts.md) | home-core | Proposed |',
    ].join('\n');
    assert.deepEqual(
      [...readmeStatuses(readme)],
      [
        ['0001', 'Accepted'],
        ['0007', 'Proposed'],
      ],
    );
  });
});
