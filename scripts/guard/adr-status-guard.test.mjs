// @ts-check
/** The Claude Code ADR hook (`.claude/hooks/adr-status-guard.mjs`) and its git lookup. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import { runAdrGate } from './checks.mjs';
import { fileOnRef, git } from './git.mjs';

const HOOK = fileURLToPath(new URL('../../.claude/hooks/adr-status-guard.mjs', import.meta.url));
const BLOCKED = 2;
const ACCEPTED_ADR = 'docs/adr/0001-a.md';
const PROPOSED_ADR = 'docs/adr/0012-b.md';
const NEW_ADR = 'docs/adr/0013-new.md';
const ARCHITECT = { agent_type: 'architect', agent_id: 'agent-1' };
const IMPLEMENTER = { agent_type: 'implementer', agent_id: 'agent-2' };
const AGENT_TRAILER = '\n\nCo-Authored-By: Claude <noreply@anthropic.com>';

/** @type {string[]} */
const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/** @param {string} status */
const adr = (status, body = 'Context.') => `# ADR: X\n\n- **Status:** ${status}\n\n${body}\n`;

/**
 * Writes `files` into the repository at `cwd` and commits them.
 * @param {string} cwd
 * @param {Record<string, string>} files
 * @param {string} message
 */
function commit(cwd, files, message) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  }
  git(cwd, ['add', '.']);
  git(cwd, ['commit', '-q', '-m', message]);
}

/**
 * Temporary repository with one commit holding `files`. With `withOriginMain`, that commit is
 * also `origin/main`, as after a fetch.
 * @param {Record<string, string>} files
 * @param {{ withOriginMain?: boolean }} [options]
 */
function repo(files, { withOriginMain = true } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'adr-hook-test-'));
  roots.push(cwd);
  git(cwd, ['init', '-q', '-b', 'main']);
  git(cwd, ['config', 'user.name', 'Founder']);
  git(cwd, ['config', 'user.email', 'founder@example.com']);
  git(cwd, ['config', 'commit.gpgsign', 'false']);
  commit(cwd, files, 'chore: initial');
  if (withOriginMain) git(cwd, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  return cwd;
}

/**
 * Runs the hook like Claude Code does: tool call as JSON on stdin. `caller` adds the fields that
 * identify the agent (`agent_type`, `agent_id`); without it the call comes from the main session.
 * @param {string} cwd
 * @param {string} toolName
 * @param {Record<string, unknown>} toolInput
 * @param {Record<string, unknown>} [caller]
 */
const runHook = (cwd, toolName, toolInput, caller = {}) =>
  runHookWithStdin(JSON.stringify({ cwd, tool_name: toolName, tool_input: toolInput, ...caller }));

/**
 * @param {string} stdin
 * @param {string} [hook]
 */
function runHookWithStdin(stdin, hook = HOOK) {
  const result = spawnSync(process.execPath, [hook], { input: stdin, encoding: 'utf8' });
  return { status: result.status, stderr: result.stderr };
}

describe('fileOnRef', () => {
  it('reads the file as it is on the ref, not the working copy', () => {
    const cwd = repo({ [ACCEPTED_ADR]: adr('Accepted') });
    writeFileSync(join(cwd, ACCEPTED_ADR), adr('Accepted', 'Changed locally.'));
    assert.deepEqual(fileOnRef(join(cwd, ACCEPTED_ADR), 'origin/main'), {
      state: 'found',
      content: adr('Accepted'),
    });
  });

  it('tells a file that is not on the ref apart from a lookup that failed', () => {
    const cwd = repo({ [ACCEPTED_ADR]: adr('Accepted') });
    assert.deepEqual(fileOnRef(join(cwd, 'docs/adr/0003-new.md'), 'origin/main'), {
      state: 'absent',
    });
    assert.deepEqual(fileOnRef(join(cwd, ACCEPTED_ADR), 'origin/missing'), { state: 'failed' });
    assert.deepEqual(fileOnRef(join(cwd, 'no-such-dir/0001-a.md'), 'origin/main'), {
      state: 'failed',
    });
    const outsideRepo = mkdtempSync(join(tmpdir(), 'adr-hook-norepo-'));
    roots.push(outsideRepo);
    assert.deepEqual(fileOnRef(join(outsideRepo, '0001-a.md'), 'HEAD'), { state: 'failed' });
  });
});

describe('adr-status-guard hook', () => {
  const files = { [ACCEPTED_ADR]: adr('Accepted'), [PROPOSED_ADR]: adr('Proposed') };
  const rewrite = { file_path: ACCEPTED_ADR, old_string: 'Context.', new_string: 'Rewritten.' };

  it('blocks editing an ADR that is decided on origin/main and points to superseding', () => {
    const cwd = repo(files);
    for (const caller of [{}, ARCHITECT]) {
      const { status, stderr } = runHook(cwd, 'Edit', rewrite, caller);
      assert.equal(status, BLOCKED);
      assert.match(stderr, /editing an ADR that is Accepted on main/);
      assert.match(stderr, /new ADR that supersedes it/);
    }
  });

  const accept = { file_path: PROPOSED_ADR, old_string: 'Proposed', new_string: 'Accepted' };

  it('lets the architect decide an ADR that is Proposed on origin/main', () => {
    const cwd = repo(files);
    const { status } = runHook(
      cwd,
      'Edit',
      { ...accept, file_path: join(cwd, PROPOSED_ADR) },
      ARCHITECT,
    );
    assert.equal(status, 0);
  });

  it('lets the architect decide an ADR that exists only on the PR branch (the #65 flow)', () => {
    /** @param {string[]} rows e.g. `0001 | [A](0001-a.md) | org | Accepted` */
    const adrTable = (...rows) =>
      ['| No. | Title | Scope | Status |', '| --- | --- | --- | --- |']
        .concat(
          rows.map((row) => `| ${row} |`),
          '',
        )
        .join('\n');
    const adr1Row = '0001 | [A](0001-a.md) | org | Accepted';
    const cwd = repo({ [ACCEPTED_ADR]: adr('Accepted'), 'docs/adr/README.md': adrTable(adr1Row) });
    git(cwd, ['checkout', '-q', '-b', 'claude/adr-0012']);
    const draft = `# ADR-0012: B\n\n- **Status:** Proposed\n- **Decided by:** Founder (pending)\n\nContext.\n`;
    const readme = adrTable(adr1Row, '0012 | [B](0012-b.md) | org | Proposed');
    commit(
      cwd,
      { [PROPOSED_ADR]: draft, 'docs/adr/README.md': readme },
      `docs(adr): propose ADR-0012${AGENT_TRAILER}`,
    );

    const setStatus = { file_path: PROPOSED_ADR, old_string: 'Proposed', new_string: 'Accepted' };
    assert.equal(runHook(cwd, 'Edit', setStatus).status, BLOCKED, 'main session');
    assert.equal(runHook(cwd, 'Edit', setStatus, ARCHITECT).status, 0);
    const accepted = draft.replace('Proposed', 'Accepted');
    writeFileSync(join(cwd, PROPOSED_ADR), accepted);

    const decidedBy =
      'architect (agent), 2026-11-23, after review by pr-reviewer, security-reviewer';
    const fillDecidedBy = {
      file_path: PROPOSED_ADR,
      old_string: 'Founder (pending)',
      new_string: decidedBy,
    };
    assert.equal(runHook(cwd, 'Edit', fillDecidedBy, IMPLEMENTER).status, BLOCKED, 'implementer');
    assert.equal(runHook(cwd, 'Edit', fillDecidedBy, ARCHITECT).status, 0);

    commit(
      cwd,
      {
        [PROPOSED_ADR]: accepted.replace('Founder (pending)', decidedBy),
        'docs/adr/README.md': readme.replace('| Proposed |', '| Accepted |'),
      },
      `docs(adr): accept ADR-0012${AGENT_TRAILER}`,
    );
    const gate = runAdrGate({ cwd });
    assert.equal(gate.base, git(cwd, ['rev-parse', 'origin/main']).trim(), 'compared with main');
    assert.deepEqual(gate.findings, [], 'adr-approval is green');
  });

  it('blocks the main session and other agents from deciding an ADR', () => {
    const cwd = repo(files);
    const mainSession = runHook(cwd, 'Edit', accept);
    assert.equal(mainSession.status, BLOCKED);
    assert.match(
      mainSession.stderr,
      /Blocked \(ADR-0012\): setting the status to Accepted is the architect's decision/,
    );

    assert.equal(runHook(cwd, 'Edit', accept, IMPLEMENTER).status, BLOCKED);
  });

  it('does not count a main session started as the architect', () => {
    const cwd = repo(files);
    // Both give the main session agent_type "architect" but no agent_id.
    const mainSessions = {
      '--agent architect': { agent_type: 'architect' },
      '"agent": "architect" in a settings file': { agent_type: 'architect' },
    };
    for (const [startedWith, caller] of Object.entries(mainSessions)) {
      const { status, stderr } = runHook(cwd, 'Edit', accept, caller);
      assert.equal(status, BLOCKED, startedWith);
      assert.match(stderr, /--agent architect does not count/, startedWith);
    }
  });

  it('lets the architect decide only an ADR committed as Proposed at HEAD', () => {
    const cwd = repo(files);
    // An uncommitted draft skips the review: write it empty or as Proposed, then decide at once.
    for (const draft of ['', adr('Proposed')]) {
      writeFileSync(join(cwd, NEW_ADR), draft);
      const decide = { file_path: NEW_ADR, content: adr('Accepted') };
      const { status, stderr } = runHook(cwd, 'Write', decide, ARCHITECT);
      assert.equal(status, BLOCKED);
      assert.match(
        stderr,
        /needs a committed Proposed draft, but the ADR is not committed as Proposed at HEAD/,
      );
    }
  });

  it('lets only the architect edit an ADR decided in the working copy', () => {
    const cwd = repo(files);
    writeFileSync(join(cwd, PROPOSED_ADR), adr('Accepted'));
    const backToProposed = {
      file_path: PROPOSED_ADR,
      old_string: 'Accepted',
      new_string: 'Proposed',
    };
    const body = { file_path: PROPOSED_ADR, old_string: 'Context.', new_string: 'Rewritten.' };
    for (const edit of [backToProposed, body]) {
      const { status, stderr } = runHook(cwd, 'Edit', edit, IMPLEMENTER);
      assert.equal(status, BLOCKED);
      assert.match(stderr, /the ADR is Accepted in the working copy/);
      assert.equal(runHook(cwd, 'Edit', edit, ARCHITECT).status, 0);
    }
  });

  it('blocks a new ADR file that starts decided, even from the architect', () => {
    const cwd = repo(files);
    const write = { file_path: NEW_ADR, content: adr('Accepted') };
    for (const caller of [{}, ARCHITECT]) {
      const { status, stderr } = runHook(cwd, 'Write', write, caller);
      assert.equal(status, BLOCKED);
      assert.match(stderr, /a new ADR starts as Proposed, not Accepted/);
    }
  });

  it('treats Edit and MultiEdit with an empty old_string on a missing ADR as a new file', () => {
    const cwd = repo(files);
    const create = { old_string: '', new_string: adr('Accepted') };
    const calls = /** @type {const} */ ([
      ['Edit', { file_path: NEW_ADR, ...create }],
      ['MultiEdit', { file_path: NEW_ADR, edits: [create] }],
    ]);
    for (const [tool, input] of calls) {
      for (const caller of [{}, ARCHITECT]) {
        const { status, stderr } = runHook(cwd, tool, input, caller);
        assert.equal(status, BLOCKED, tool);
        assert.match(stderr, /a new ADR starts as Proposed, not Accepted/, tool);
      }
    }
    const draft = { file_path: NEW_ADR, old_string: '', new_string: adr('Proposed') };
    assert.equal(runHook(cwd, 'Edit', draft).status, 0);
  });

  it('lets anyone draft a new ADR as Proposed', () => {
    const cwd = repo(files);
    assert.equal(runHook(cwd, 'Write', { file_path: NEW_ADR, content: adr('Proposed') }).status, 0);
  });

  it('protects ADRs decided in the working copy when origin/main is unknown', () => {
    const cwd = repo(files, { withOriginMain: false });
    const { status, stderr } = runHook(cwd, 'Edit', rewrite);
    assert.equal(status, BLOCKED);
    assert.match(stderr, /editing an ADR that is Accepted in the working copy is blocked/);
    assert.match(stderr, /Run "git fetch origin" and retry/);

    const revise = { file_path: PROPOSED_ADR, old_string: 'Context.', new_string: 'Better.' };
    assert.equal(runHook(cwd, 'Edit', revise).status, 0, 'a Proposed ADR stays editable');
    assert.equal(runHook(cwd, 'Write', { file_path: NEW_ADR, content: adr('Proposed') }).status, 0);
  });

  it('blocks an ADR edit whose result it cannot compute', () => {
    const cwd = repo(files);
    const calls = /** @type {const} */ ([
      ['Edit', { file_path: PROPOSED_ADR, old_string: 'missing', new_string: 'x' }],
      ['Edit', { file_path: PROPOSED_ADR, old_string: '', new_string: adr('Accepted') }],
      ['MultiEdit', { file_path: PROPOSED_ADR, edits: 'not a list' }],
      ['Write', { file_path: PROPOSED_ADR }],
      ['NotebookEdit', { file_path: PROPOSED_ADR, new_source: 'x' }],
    ]);
    for (const [tool, input] of calls) {
      const { status, stderr } = runHook(cwd, tool, input, ARCHITECT);
      assert.equal(status, BLOCKED, `${tool} ${JSON.stringify(input)}`);
      assert.match(stderr, /the hook cannot tell what this call does to the ADR/);
    }
  });

  it('lets through what is no ADR: other files, other tools, unreadable input', () => {
    const cwd = repo({ ...files, 'docs/adr/README.md': '| No. |\n' });
    const statuses = [
      runHook(cwd, 'Edit', { file_path: 'docs/adr/README.md', old_string: 'No.', new_string: 'x' }),
      runHook(cwd, 'Edit', { file_path: 'src/a.ts', old_string: 'missing', new_string: 'x' }),
      runHook(cwd, 'Bash', { command: `rm ${ACCEPTED_ADR}` }),
      runHookWithStdin(JSON.stringify({ tool_name: 'Edit' })),
      runHookWithStdin('not json'),
    ].map((result) => result.status);
    assert.deepEqual(statuses, [0, 0, 0, 0, 0]);
  });

  it('matches ADR paths case-insensitively and through symlinks', () => {
    const cwd = repo(files);
    const write = { file_path: 'docs/ADR/0013-New.MD', content: adr('Accepted') };
    assert.match(runHook(cwd, 'Write', write).stderr, /Blocked \(ADR-0013\): a new ADR starts/);

    symlinkSync(join(cwd, 'docs/adr'), join(cwd, 'notes'));
    const viaLink = { ...rewrite, file_path: 'notes/0001-a.md' };
    assert.match(runHook(cwd, 'Edit', viaLink).stderr, /editing an ADR that is Accepted on main/);
    const newViaLink = { file_path: 'notes/0013-new.md', content: adr('Accepted') };
    assert.equal(runHook(cwd, 'Write', newViaLink).status, BLOCKED);
  });

  it('blocks an ADR path that is a link to something other than an ADR file', () => {
    const cwd = repo({ ...files, 'notes/n.md': 'Notes.\n' });
    symlinkSync('../../notes/n.md', join(cwd, 'docs/adr/0013-x.md'));
    const viaLink = { file_path: 'docs/adr/0013-x.md', content: adr('Proposed') };
    const { status, stderr } = runHook(cwd, 'Write', viaLink, ARCHITECT);
    assert.equal(status, BLOCKED);
    assert.match(
      stderr,
      /Blocked \(ADR-0013\): docs\/adr\/0013-x\.md is, or lies in, a symbolic link to .*notes\/n\.md, which is not an ADR file/,
    );
    assert.match(stderr, /Replace the link \(the file, docs\/adr or docs\) with the real file/);

    // docs/adr itself as a link out of the repository's docs/: nothing in it counts as checked.
    const linkedDir = repo({ 'archive/adr/0013-x.md': adr('Proposed') });
    mkdirSync(join(linkedDir, 'docs'));
    symlinkSync('../archive/adr', join(linkedDir, 'docs/adr'));
    const write = { file_path: 'docs/adr/0013-x.md', content: adr('Proposed') };
    assert.match(
      runHook(linkedDir, 'Write', write).stderr,
      /docs\/adr\/0013-x\.md is, or lies in, a symbolic link to .*archive\/adr\/0013-x\.md/,
    );
  });

  it('allows what is allowed on the ADR itself when the edit goes through a link', () => {
    const cwd = repo(files);
    symlinkSync('docs/adr', join(cwd, 'notes'));
    const viaDirLink = {
      file_path: 'notes/0012-b.md',
      old_string: 'Context.',
      new_string: 'Better.',
    };
    assert.equal(runHook(cwd, 'Edit', viaDirLink, IMPLEMENTER).status, 0, 'notes -> docs/adr');

    // A link inside docs/adr to another ADR is judged as that ADR, here the Proposed ADR-0012.
    symlinkSync('0012-b.md', join(cwd, 'docs/adr/0014-x.md'));
    const viaFileLink = {
      file_path: 'docs/adr/0014-x.md',
      old_string: 'Context.',
      new_string: 'Better.',
    };
    assert.equal(
      runHook(cwd, 'Edit', viaFileLink, IMPLEMENTER).status,
      0,
      '0014-x.md -> 0012-b.md',
    );
    const decide = { ...viaFileLink, old_string: 'Proposed', new_string: 'Accepted' };
    assert.match(runHook(cwd, 'Edit', decide).stderr, /Blocked \(ADR-0012\): setting the status/);
  });

  it('blocks a dangling link in or into docs/adr', () => {
    const cwd = repo(files);
    mkdirSync(join(cwd, 'notes'));
    symlinkSync('../docs/adr/0013-new.md', join(cwd, 'notes/0013-new.md'));
    symlinkSync('../../missing/0014.md', join(cwd, 'docs/adr/0014-x.md'));
    symlinkSync('0015-b.md', join(cwd, 'docs/adr/0015-a.md'));
    symlinkSync('0015-a.md', join(cwd, 'docs/adr/0015-b.md'));
    for (const link of ['notes/0013-new.md', 'docs/adr/0014-x.md', 'docs/adr/0015-a.md']) {
      const { status, stderr } = runHook(cwd, 'Write', {
        file_path: link,
        content: adr('Proposed'),
      });
      assert.equal(status, BLOCKED, link);
      assert.match(
        stderr,
        /Blocked \(ADR link\): .* is a symbolic link whose target does not exist/,
        link,
      );
    }
    symlinkSync('../missing.md', join(cwd, 'notes/elsewhere.md'));
    const elsewhere = { file_path: 'notes/elsewhere.md', content: 'x' };
    assert.equal(runHook(cwd, 'Write', elsewhere).status, 0, 'a dangling link outside docs/adr');
  });

  it('lets anyone revise a Proposed ADR', () => {
    const cwd = repo(files);
    const revise = { file_path: PROPOSED_ADR, old_string: 'Context.', new_string: 'Better.' };
    assert.equal(runHook(cwd, 'Edit', revise, IMPLEMENTER).status, 0);
    assert.equal(runHook(cwd, 'Edit', revise).status, 0, 'main session');
  });

  it('has no ADR-0012 cutoff: an ADR-0011 only on the branch is decided like any other', () => {
    const cwd = repo(files);
    git(cwd, ['checkout', '-q', '-b', 'claude/adr-0011']);
    commit(cwd, { 'docs/adr/0011-x.md': adr('Proposed') }, 'docs(adr): propose ADR-0011');
    const decide = {
      file_path: 'docs/adr/0011-x.md',
      old_string: 'Proposed',
      new_string: 'Accepted',
    };
    const mainSession = runHook(cwd, 'Edit', decide);
    assert.equal(mainSession.status, BLOCKED);
    assert.match(mainSession.stderr, /Blocked \(ADR-0011\): setting the status to Accepted/);
    assert.equal(runHook(cwd, 'Edit', decide, ARCHITECT).status, 0);
  });

  it('blocks ADR edits on an attached machine, where it cannot read the file', () => {
    const cwd = repo(files);
    const remote = { file_path: NEW_ADR, content: adr('Proposed'), _host: 'laptop' };
    const { status, stderr } = runHook(cwd, 'Write', remote, ARCHITECT);
    assert.equal(status, BLOCKED);
    assert.match(stderr, /on the attached machine "laptop"/);
    const other = { file_path: 'src/a.ts', content: 'x', _host: 'laptop' };
    assert.equal(runHook(cwd, 'Write', other).status, 0);
    const local = { file_path: NEW_ADR, content: adr('Proposed'), _host: '' };
    assert.equal(runHook(cwd, 'Write', local).status, 0);
  });

  it('blocks ADR edits when its guard module is broken, but nothing else', () => {
    const copy = mkdtempSync(join(tmpdir(), 'adr-hook-broken-'));
    roots.push(copy);
    const hook = join(copy, '.claude/hooks/adr-status-guard.mjs');
    mkdirSync(dirname(hook), { recursive: true });
    mkdirSync(join(copy, 'scripts/guard'), { recursive: true });
    copyFileSync(HOOK, hook);
    writeFileSync(join(copy, 'scripts/guard/adr.mjs'), 'export const broken = ;\n');

    const cwd = repo(files);
    /** @param {string} filePath */
    const write = (filePath) =>
      JSON.stringify({
        cwd,
        tool_name: 'Write',
        tool_input: { file_path: filePath, content: 'x' },
      });
    const onAdr = runHookWithStdin(write(NEW_ADR), hook);
    assert.equal(onAdr.status, BLOCKED);
    assert.match(onAdr.stderr, /Blocked \(ADR hook\): the hook could not check this ADR edit/);
    assert.equal(runHookWithStdin(write('src/a.ts'), hook).status, 0);
  });

  it('blocks an ADR edit when something unexpected fails', () => {
    const cwd = repo(files);
    mkdirSync(join(cwd, 'docs/adr/0014-a-directory.md'));
    const write = { file_path: 'docs/adr/0014-a-directory.md', content: adr('Proposed') };
    const { status, stderr } = runHook(cwd, 'Write', write);
    assert.equal(status, BLOCKED);
    assert.match(
      stderr,
      /Blocked \(ADR hook\): the hook could not check this ADR edit \(Error: EISDIR/,
    );
  });

  it('resolves an absolute path without a cwd in the input', () => {
    const cwd = repo(files);
    const input = {
      tool_name: 'Write',
      tool_input: { file_path: join(cwd, ACCEPTED_ADR), content: adr('Deprecated') },
    };
    assert.equal(runHookWithStdin(JSON.stringify(input)).status, BLOCKED);
  });
});
