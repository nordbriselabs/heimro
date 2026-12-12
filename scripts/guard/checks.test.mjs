// @ts-check
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { isAgentCommit, runAdrGate, runGuardrails } from './checks.mjs';
import { changedFiles, git } from './git.mjs';

const AGENT = '\n\nCo-Authored-By: Claude <noreply@anthropic.com>';
const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/**
 * Temporary repository whose `main` holds `files`; work continues on a feature branch.
 * @param {Record<string, string>} files
 */
function repo(files) {
  const cwd = mkdtempSync(join(tmpdir(), 'guard-test-'));
  roots.push(cwd);
  git(cwd, ['init', '-q', '-b', 'main']);
  git(cwd, ['config', 'user.name', 'Founder']);
  git(cwd, ['config', 'user.email', 'founder@example.com']);
  git(cwd, ['config', 'commit.gpgsign', 'false']);
  const r = {
    cwd,
    /** @param {Record<string, string | null>} changes @param {string} message */
    commit(changes, message) {
      for (const [path, content] of Object.entries(changes)) {
        if (content === null) {
          git(cwd, ['rm', '-q', path]);
        } else {
          mkdirSync(dirname(join(cwd, path)), { recursive: true });
          writeFileSync(join(cwd, path), content);
          git(cwd, ['add', path]);
        }
      }
      git(cwd, ['commit', '-q', '--allow-empty', '-m', message]);
      return r;
    },
  };
  r.commit(files, 'chore: initial');
  git(cwd, ['checkout', '-q', '-b', 'feature']);
  return r;
}

/** @param {{ findings: import('./rules.mjs').Finding[] }} result */
const errors = (result) =>
  result.findings.filter((f) => f.level === 'error').map((f) => `${f.rule} ${f.file}`);

/** @param {string} status */
const adr = (status, body = 'Context.') => `# ADR-0002: X\n\n- **Status:** ${status}\n\n${body}\n`;
/** @param {string} status */
const readme = (status) =>
  `| No. | Title | Scope | Status |\n| --- | --- | --- | --- |\n| 0001 | [A](0001-a.md) | org | Accepted |\n| 0002 | [X](0002-x.md) | org | ${status} |\n`;

const decided = {
  'docs/adr/0001-a.md': adr('Accepted').replace('0002', '0001'),
  'docs/adr/README.md': readme('Accepted').split('\n').slice(0, 3).join('\n') + '\n',
};

describe('isAgentCommit', () => {
  it('recognises the Claude Code trailers', () => {
    assert.equal(isAgentCommit(`feat: x${AGENT}`), true);
    assert.equal(
      isAgentCommit('feat: x\n\nCo-authored-by: Claude Opus <noreply@anthropic.com>'),
      true,
    );
    assert.equal(
      isAgentCommit('feat: x\n\nClaude-Session: https://claude.ai/code/session_1'),
      true,
    );
    assert.equal(isAgentCommit('feat: x\n\nCo-authored-by: Kim <kim@example.com>'), false);
    assert.equal(isAgentCommit('docs: explain how Claude helps'), false);
  });
});

describe('runAdrGate', () => {
  it('keeps the check red while an ADR in the change is Proposed', () => {
    const r = repo(decided).commit(
      { 'docs/adr/0002-x.md': adr('Proposed'), 'docs/adr/README.md': readme('Proposed') },
      `docs(adr): propose ADR-0002${AGENT}`,
    );
    assert.deepEqual(errors(runAdrGate({ cwd: r.cwd, base: 'main' })), [
      'adr-pending docs/adr/0002-x.md',
    ]);
  });

  it('turns green once the architect accepts a new ADR', () => {
    const r = repo(decided)
      .commit(
        { 'docs/adr/0002-x.md': adr('Proposed'), 'docs/adr/README.md': readme('Proposed') },
        `docs(adr): propose ADR-0002${AGENT}`,
      )
      .commit(
        { 'docs/adr/0002-x.md': adr('Accepted'), 'docs/adr/README.md': readme('Accepted') },
        `docs(adr): accept ADR-0002${AGENT}`,
      );
    const result = runAdrGate({ cwd: r.cwd, base: 'main' });
    assert.deepEqual(result.findings, []);
  });

  it('lets an agent accept an ADR that is Proposed at the base', () => {
    const r = repo({
      ...decided,
      'docs/adr/0002-x.md': adr('Proposed'),
      'docs/adr/README.md': readme('Proposed'),
    }).commit(
      { 'docs/adr/0002-x.md': adr('Accepted'), 'docs/adr/README.md': readme('Accepted') },
      `docs(adr): accept ADR-0002${AGENT}`,
    );
    const result = runAdrGate({ cwd: r.cwd, base: 'main' });
    assert.deepEqual(result.findings, []);
  });

  it('fails when an agent deletes or renames an ADR accepted at the base', () => {
    const tableWithoutRows = decided['docs/adr/README.md'].split('\n').slice(0, 2).join('\n');
    const deleted = repo(decided).commit(
      { 'docs/adr/0001-a.md': null, 'docs/adr/README.md': `${tableWithoutRows}\n` },
      `docs(adr): drop ADR-0001${AGENT}`,
    );
    assert.deepEqual(errors(runAdrGate({ cwd: deleted.cwd, base: 'main' })), [
      'adr-protected docs/adr/0001-a.md',
    ]);

    assert.match(
      runAdrGate({ cwd: deleted.cwd, base: 'main' }).findings[0].message,
      /ADR-0001: deleting an ADR that is Accepted on main is not allowed for agents, .* Undo that change and write a new ADR that supersedes this one\./,
    );

    const renamed = repo(decided).commit(
      { 'docs/adr/0001-a.md': null, 'docs/adr/0001-renamed.md': decided['docs/adr/0001-a.md'] },
      `docs(adr): rename ADR-0001${AGENT}`,
    );
    const renamedResult = runAdrGate({ cwd: renamed.cwd, base: 'main' });
    assert.deepEqual(errors(renamedResult), ['adr-protected docs/adr/0001-a.md']);
    assert.match(
      renamedResult.findings[0].message,
      /ADR-0001: renaming an ADR that is Accepted on main is not allowed for agents, but commit [0-9a-f]{7} was made by an agent\. Rename it back to docs\/adr\/0001-a\.md and keep the content it has on main\./,
    );
  });

  it('fails when an agent edits an ADR accepted at the base, but not when the founder does', () => {
    const agentEdit = repo(decided).commit(
      { 'docs/adr/0001-a.md': decided['docs/adr/0001-a.md'] + '\nMore.\n' },
      `docs(adr): tweak${AGENT}`,
    );
    assert.deepEqual(errors(runAdrGate({ cwd: agentEdit.cwd, base: 'main' })), [
      'adr-protected docs/adr/0001-a.md',
    ]);

    const founderEdit = repo(decided).commit(
      { 'docs/adr/0001-a.md': decided['docs/adr/0001-a.md'] + '\nMore.\n' },
      'docs(adr): clarify',
    );
    assert.deepEqual(errors(runAdrGate({ cwd: founderEdit.cwd, base: 'main' })), []);
  });

  it('counts every commit of a PR by nordbrise-agent as an agent commit, trailer or not', () => {
    const edit = repo(decided).commit(
      { 'docs/adr/0001-a.md': decided['docs/adr/0001-a.md'] + '\nMore.\n' },
      'docs(adr): clarify',
    );
    /** @param {Record<string, string | undefined>} env */
    const gate = (env) => runAdrGate({ cwd: edit.cwd, base: 'main', env });
    for (const author of ['nordbrise-agent', 'Nordbrise-Agent']) {
      const result = gate({ PR_AUTHOR: author });
      assert.deepEqual(errors(result), ['adr-protected docs/adr/0001-a.md'], author);
      assert.match(result.findings[0].message, /is part of a pull request by nordbrise-agent/);
    }
    for (const author of ['Waschndolos', '', undefined, 'nordbrise-agent-x']) {
      assert.deepEqual(errors(gate({ PR_AUTHOR: author })), [], String(author));
    }
  });

  it('gets the PR author from CI through the environment, never inside the script', () => {
    const workflow = readFileSync(
      new URL('../../.github/workflows/ci.yml', import.meta.url),
      'utf8',
    );
    const job = workflow.slice(workflow.indexOf('\n  adr-approval:'));
    const step = job.slice(job.indexOf('- run: node scripts/guard/cli.mjs adr'));
    assert.match(step, /^- run: node scripts\/guard\/cli\.mjs adr --base "\$BASE_SHA"\n/);
    assert.match(step, /\n {10}PR_AUTHOR: \$\{\{ github\.event\.pull_request\.user\.login \}\}\n/);
  });

  it('requires a filled Decided by line once an ADR from ADR-0012 on is decided', () => {
    /** @param {string} status @param {string} decidedBy */
    const adr12 = (status, decidedBy) =>
      `# ADR-0012: Y\n\n- **Status:** ${status}\n- **Decided by:** ${decidedBy}\n\nContext.\n`;
    const table = `${decided['docs/adr/README.md']}| 0012 | [Y](0012-y.md) | org | Accepted |\n`;
    const accept = (/** @type {string} */ decidedBy) =>
      repo(decided).commit(
        { 'docs/adr/0012-y.md': adr12('Accepted', decidedBy), 'docs/adr/README.md': table },
        `docs(adr): accept ADR-0012${AGENT}`,
      );

    const pending = runAdrGate({ cwd: accept('pending').cwd, base: 'main' });
    assert.deepEqual(errors(pending), ['adr-decided-by docs/adr/0012-y.md']);
    assert.match(
      pending.findings[0].message,
      /ADR-0012 is Accepted but has no filled "Decided by" line\. A filled line carries the date of the decision and no placeholder \(pending, open, TBD, <…>\)\. Write "- \*\*Decided by:\*\* architect \(agent\), <YYYY-MM-DD>/,
    );
    // The placeholder ADR-0012 carries on its PR branch today.
    const founderPending = runAdrGate({ cwd: accept('Founder (pending)').cwd, base: 'main' });
    assert.deepEqual(errors(founderPending), ['adr-decided-by docs/adr/0012-y.md']);

    const filled = accept('architect (agent), 2026-11-23, after review by pr-reviewer');
    assert.deepEqual(runAdrGate({ cwd: filled.cwd, base: 'main' }).findings, []);
  });

  it('rejects symbolic links as docs, as docs/adr and inside it', () => {
    /** @param {string} cwd @param {string} target @param {string} link */
    const addLink = (cwd, target, link) => {
      mkdirSync(dirname(join(cwd, link)), { recursive: true });
      symlinkSync(target, join(cwd, link));
      git(cwd, ['add', link]);
    };
    /** @param {string} cwd */
    const symlinkErrors = (cwd) => {
      git(cwd, ['commit', '-q', '-m', `docs: add links${AGENT}`]);
      return errors(runAdrGate({ cwd, base: 'main' })).filter((e) => e.startsWith('adr-symlink'));
    };

    const inside = repo({ ...decided, 'notes/n.md': 'Notes.\n' });
    addLink(inside.cwd, '0001-a.md', 'docs/adr/0002-x.md');
    addLink(inside.cwd, '../../notes', 'docs/adr/archive');
    addLink(inside.cwd, 'docs/adr', 'adr-shortcut');
    addLink(inside.cwd, '../../notes/n.md', 'docs/specs/x.md');
    // Only the two links in docs/adr count; adr-shortcut and docs/specs/x.md lie outside it.
    assert.deepEqual(symlinkErrors(inside.cwd), [
      'adr-symlink docs/adr/0002-x.md',
      'adr-symlink docs/adr/archive',
    ]);

    const linkedDir = repo({ 'archive/adr/0001-a.md': decided['docs/adr/0001-a.md'] });
    addLink(linkedDir.cwd, '../archive/adr', 'docs/adr');
    assert.deepEqual(symlinkErrors(linkedDir.cwd), ['adr-symlink docs/adr']);
    const [finding] = runAdrGate({ cwd: linkedDir.cwd }).findings;
    assert.match(finding.message, /docs\/adr is a symbolic link\. .* Replace the link with what/);

    const linkedDocs = repo({ 'archive/adr/0001-a.md': decided['docs/adr/0001-a.md'] });
    addLink(linkedDocs.cwd, 'archive', 'docs');
    assert.deepEqual(symlinkErrors(linkedDocs.cwd), ['adr-symlink docs']);
  });

  it('checks the README table on the whole tree, even without a base', () => {
    const r = repo({ 'docs/adr/0001-a.md': decided['docs/adr/0001-a.md'] });
    const result = runAdrGate({ cwd: r.cwd });
    assert.equal(result.base, null);
    assert.deepEqual(errors(result), ['adr-readme docs/adr/README.md']);
  });

  it('warns when the table status differs from the ADR file', () => {
    const r = repo({
      'docs/adr/0001-a.md': decided['docs/adr/0001-a.md'],
      'docs/adr/README.md': decided['docs/adr/README.md'].replace('Accepted', 'Proposed'),
    });
    const result = runAdrGate({ cwd: r.cwd });
    assert.deepEqual(
      result.findings.map((f) => [f.level, f.rule]),
      [['warning', 'adr-readme']],
    );
  });
});

describe('runGuardrails', () => {
  it('passes a clean change', () => {
    const r = repo({ 'packages/home-core/src/a.ts': 'export const a = 1;\n' }).commit(
      {
        'packages/home-core/src/b.ts': "import { a } from './a';\nexport const b = a;\n",
        'packages/home-core/drizzle/0001_floor.sql': 'ALTER TABLE `room` ADD `floor_id` text;\n',
      },
      'feat(home-core): add b',
    );
    assert.deepEqual(runGuardrails({ cwd: r.cwd, base: 'main' }).findings, []);
  });

  it('finds weakened tests, changed or destructive migrations and forbidden imports', () => {
    const r = repo({
      'packages/home-core/src/a.ts': 'export const a = 1;\n',
      'packages/home-core/src/a.test.ts': "it('a', () => {});\n",
      'packages/home-core/drizzle/0000_init.sql': 'CREATE TABLE room (id TEXT);\n',
    }).commit(
      {
        'packages/home-core/src/a.test.ts': "it.skip('a', () => {});\n",
        'packages/home-core/drizzle/0000_init.sql': 'CREATE TABLE rooms (id TEXT);\n',
        'packages/home-core/drizzle/0001_drop.sql': 'DROP TABLE rooms;\n',
        'packages/home-core/src/clock.ts': "import * as C from 'expo-crypto';\n",
        '.env': 'TOKEN=x\n',
      },
      'feat: everything wrong',
    );
    assert.deepEqual(errors(runGuardrails({ cwd: r.cwd, base: 'main' })).sort(), [
      'forbidden-file .env',
      'home-core-import packages/home-core/src/clock.ts',
      'migration-changed packages/home-core/drizzle/0000_init.sql',
      'migration-destructive packages/home-core/drizzle/0001_drop.sql',
      'test-weakening packages/home-core/src/a.test.ts',
    ]);
  });

  it('detects deleted tests through git', () => {
    const r = repo({
      'src/a.ts': 'export const a = 1;\n',
      'src/a.test.ts': "it('a', () => {});\n",
    }).commit({ 'src/a.test.ts': null }, 'test: remove');
    assert.deepEqual(errors(runGuardrails({ cwd: r.cwd, base: 'main' })), [
      'test-deleted src/a.test.ts',
    ]);
  });

  it('rejects a symbolic link the change adds, but not one main has', () => {
    const r = repo({ 'docs/notes.md': 'Notes.\n', 'docs/old': 'x\n' });
    git(r.cwd, ['checkout', '-q', 'main']);
    git(r.cwd, ['rm', '-q', 'docs/old']);
    symlinkSync('notes.md', join(r.cwd, 'docs/old'));
    git(r.cwd, ['add', 'docs/old']);
    git(r.cwd, ['commit', '-q', '-m', 'chore: a link on main']);
    git(r.cwd, ['checkout', '-q', '-B', 'feature']);
    mkdirSync(join(r.cwd, 'apps/heimro'), { recursive: true });
    symlinkSync('../../.github', join(r.cwd, 'apps/heimro/.claude'));
    symlinkSync('../../docs/notes.md', join(r.cwd, 'apps/heimro/notes.md'));
    git(r.cwd, ['add', 'apps/heimro/.claude', 'apps/heimro/notes.md']);
    git(r.cwd, ['commit', '-q', '-m', 'chore: links']);
    assert.deepEqual(errors(runGuardrails({ cwd: r.cwd, base: 'main' })), [
      'symlink-added apps/heimro/.claude',
      'symlink-added apps/heimro/notes.md',
    ]);
  });

  it('runs only whole-tree checks without a base', () => {
    const r = repo({ 'src/a.test.ts': "it.only('a', () => {});\n" });
    const result = runGuardrails({ cwd: r.cwd });
    assert.equal(result.base, null);
    assert.deepEqual(result.findings, []);
  });

  it("forbids Drizzle's Expo entry in home-core, tests included", () => {
    const r = repo({ 'packages/home-core/src/a.ts': 'export const a = 1;\n' }).commit(
      {
        'packages/home-core/src/db.ts': "export { drizzle } from 'drizzle-orm/expo-sqlite';\n",
        'packages/home-core/src/db.test.ts': "import 'drizzle-orm/expo-sqlite/migrator';\n",
      },
      'feat(home-core): open the database',
    );
    assert.deepEqual(errors(runGuardrails({ cwd: r.cwd, base: 'main' })).sort(), [
      'home-core-import packages/home-core/src/db.test.ts',
      'home-core-import packages/home-core/src/db.ts',
    ]);
  });

  it('forbids test code in home-core source, but not in tests', () => {
    const helper = 'packages/home-core/src/testing/in-memory-database.ts';
    const r = repo({
      [helper]: "import Database from 'better-sqlite3';\nimport 'drizzle-orm/better-sqlite3';\n",
    }).commit(
      {
        'packages/home-core/src/room.ts': "import Database from 'better-sqlite3';\n",
        'packages/home-core/src/seed.ts': "import { rooms } from './room.test';\n",
        'packages/home-core/src/index.ts': "export * from './testing/in-memory-database';\n",
        'packages/home-core/src/room.test.ts':
          "import { open } from './testing/in-memory-database';\n",
        'packages/home-core/src/testing/README.md': "Tests: `import from 'better-sqlite3'`.\n",
        'packages/home-core/src/migrate.ts':
          "// Unlike migrate() from 'drizzle-orm/expo-sqlite/migrator'\n" +
          "import { readMigrationFiles } from 'drizzle-orm/migrator';\n",
        'packages/home-core/src/migrate.test.ts':
          "/** Compares with `import('drizzle-orm/migrator')`. */\n" +
          "import { readMigrationFiles } from 'drizzle-orm/migrator';\n",
        'packages/home-core/src/files.ts': "import { readFileSync } from 'node:fs';\n",
        'packages/home-core/src/testing/node-database.ts':
          "import { DatabaseSync } from 'node:sqlite';\n",
        'packages/home-core/src/files.test.ts': "import { readFileSync } from 'node:fs';\n",
      },
      'feat(home-core): add rooms',
    );
    const result = runGuardrails({ cwd: r.cwd, base: 'main' });
    assert.deepEqual(errors(result).sort(), [
      'home-core-test-import packages/home-core/src/files.ts',
      'home-core-test-import packages/home-core/src/index.ts',
      'home-core-test-import packages/home-core/src/migrate.ts',
      'home-core-test-import packages/home-core/src/room.ts',
      'home-core-test-import packages/home-core/src/seed.ts',
    ]);
    const fixes = Object.fromEntries(
      result.findings.map((f) => [
        f.file,
        /Remove the export|own runner|database injected|move that into src\/testing\/|let the app inject/.exec(
          f.message,
        )?.[0],
      ]),
    );
    assert.deepEqual(fixes, {
      'packages/home-core/src/files.ts': 'let the app inject',
      'packages/home-core/src/index.ts': 'Remove the export',
      'packages/home-core/src/migrate.ts': 'own runner',
      'packages/home-core/src/room.ts': 'database injected',
      'packages/home-core/src/seed.ts': 'move that into src/testing/',
    });
  });
});

describe('runGuardrails on Drizzle metadata', () => {
  const meta = 'packages/home-core/drizzle/meta';
  /** @param {string[]} tags */
  const journal = (...tags) =>
    `${JSON.stringify(
      {
        version: '7',
        dialect: 'sqlite',
        entries: tags.map((tag, idx) => ({ idx, version: '6', when: idx, tag, breakpoints: true })),
      },
      null,
      2,
    )}\n`;
  /** @param {string} id */
  const snapshot = (id) =>
    `${JSON.stringify({ version: '6', dialect: 'sqlite', id, tables: {} })}\n`;
  const merged = {
    'packages/home-core/drizzle/0000_init.sql': 'CREATE TABLE `room` (`id` text);\n',
    [`${meta}/0000_snapshot.json`]: snapshot('a'),
    [`${meta}/_journal.json`]: journal('0000_init'),
  };

  it('accepts the first migration while drizzle/meta does not exist yet', () => {
    const r = repo({ 'README.md': '# x\n' }).commit(merged, 'feat(home-core): first table');
    assert.deepEqual(runGuardrails({ cwd: r.cwd, base: 'main' }).findings, []);
  });

  it('accepts a new migration with its snapshot and an appended journal entry', () => {
    const r = repo(merged).commit(
      {
        'packages/home-core/drizzle/0001_floor.sql': 'CREATE TABLE `floor` (`id` text);\n',
        [`${meta}/0001_snapshot.json`]: snapshot('b'),
        [`${meta}/_journal.json`]: journal('0000_init', '0001_floor'),
      },
      'feat(home-core): add floors',
    );
    assert.deepEqual(runGuardrails({ cwd: r.cwd, base: 'main' }).findings, []);
  });

  it('fails when a merged snapshot or journal entry changes', () => {
    const r = repo(merged).commit(
      {
        [`${meta}/0000_snapshot.json`]: snapshot('changed'),
        [`${meta}/_journal.json`]: journal('0000_rooms'),
      },
      'chore(home-core): regenerate',
    );
    assert.deepEqual(errors(runGuardrails({ cwd: r.cwd, base: 'main' })).sort(), [
      `drizzle-journal-changed ${meta}/_journal.json`,
      `drizzle-snapshot-changed ${meta}/0000_snapshot.json`,
    ]);
  });

  it('fails when a merged snapshot or the journal is deleted', () => {
    const r = repo(merged).commit(
      { [`${meta}/0000_snapshot.json`]: null, [`${meta}/_journal.json`]: null },
      'chore(home-core): drop meta',
    );
    assert.deepEqual(errors(runGuardrails({ cwd: r.cwd, base: 'main' })).sort(), [
      `drizzle-journal-changed ${meta}/_journal.json`,
      `drizzle-snapshot-changed ${meta}/0000_snapshot.json`,
    ]);
  });

  it('fails when a merged snapshot is renamed, naming its old path', () => {
    const r = repo(merged).commit(
      {
        [`${meta}/0000_snapshot.json`]: null,
        [`${meta}/0000_init_snapshot.json`]: merged[`${meta}/0000_snapshot.json`],
      },
      'chore(home-core): rename snapshot',
    );
    const renamed = changedFiles(r.cwd, 'main').find((c) => c.status === 'R');
    assert.equal(renamed?.oldPath, `${meta}/0000_snapshot.json`, 'git sees a rename');
    assert.deepEqual(errors(runGuardrails({ cwd: r.cwd, base: 'main' })), [
      `drizzle-snapshot-changed ${meta}/0000_snapshot.json`,
    ]);
  });
});
