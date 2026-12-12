// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { git } from './git.mjs';

const CLI = fileURLToPath(new URL('./cli.mjs', import.meta.url));
const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/**
 * Temporary repository whose `main` holds `files`, on a feature branch, with `changes` committed.
 * @param {Record<string, string>} files
 * @param {Record<string, string>} changes
 */
function repo(files, changes = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'guard-cli-test-'));
  roots.push(cwd);
  git(cwd, ['init', '-q', '-b', 'main']);
  git(cwd, ['config', 'user.name', 'Founder']);
  git(cwd, ['config', 'user.email', 'founder@example.com']);
  git(cwd, ['config', 'commit.gpgsign', 'false']);
  /** @param {Record<string, string>} tree @param {string} message */
  const commit = (tree, message) => {
    for (const [path, content] of Object.entries(tree)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), content);
      git(cwd, ['add', path]);
    }
    git(cwd, ['commit', '-q', '--allow-empty', '-m', message]);
  };
  commit(files, 'chore: initial');
  git(cwd, ['checkout', '-q', '-b', 'feature']);
  commit(changes, 'feat: change');
  return cwd;
}

/**
 * Runs the CLI like CI or a terminal would: `GITHUB_ACTIONS` and `GUARD_BASE` come only from `env`.
 * @param {string} cwd
 * @param {string[]} args
 * @param {Record<string, string>} [env]
 */
function run(cwd, args, env = {}) {
  const { GITHUB_ACTIONS: _actions, GUARD_BASE: _base, ...rest } = process.env;
  const result = spawnSync('node', [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...rest, ...env },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** @param {string} status */
const adr = (status) => `# ADR-0001: A\n\n- **Status:** ${status}\n\nContext.\n`;
/** @param {string} status */
const table = (status) =>
  `| No. | Title | Scope | Status |\n| --- | --- | --- | --- |\n| 0001 | [A](0001-a.md) | org | ${status} |\n`;
const proposed = { 'docs/adr/0001-a.md': adr('Proposed'), 'docs/adr/README.md': table('Proposed') };

describe('cli guardrails', () => {
  it('prints OK and exits 0 for a clean change', () => {
    const cwd = repo({ 'a.txt': 'a\n' }, { 'b.txt': 'b\n' });
    const result = run(cwd, ['guardrails', '--base', 'main']);
    assert.equal(result.status, 0, result.stdout);
    assert.match(result.stdout, /^guardrails: OK – changes since [0-9a-f]{7}\.$/m);
  });

  it('prints findings for a terminal and exits 1', () => {
    const cwd = repo({ 'a.txt': 'a\n' }, { 'packages/home-core/src/a.ts': 'import "react";\n' });
    const result = run(cwd, ['guardrails', '--base', 'main']);
    assert.equal(result.status, 1);
    assert.match(
      result.stdout,
      /✖ \[home-core-import\] packages\/home-core\/src\/a\.ts home-core must not import "react"/,
    );
    assert.match(result.stdout, /guardrails: 1 error\(s\) – changes since [0-9a-f]{7}\./);
    assert.match(result.stdout, /Fix the cause\./);
  });

  it('prints ::error annotations in GitHub Actions, escaping % in the message', () => {
    const cwd = repo(
      { 'a.txt': 'a\n' },
      { 'packages/home-core/src/a.ts': 'import "react/100%";\n' },
    );
    const result = run(cwd, ['guardrails', '--base', 'main'], { GITHUB_ACTIONS: 'true' });
    assert.equal(result.status, 1);
    assert.match(
      result.stdout,
      /^::error file=packages\/home-core\/src\/a\.ts,title=home-core-import::home-core must not import "react\/100%25"\./m,
    );
  });

  it('adds the line of a finding, in a terminal and as an annotation', () => {
    const cwd = repo(
      { 'a.txt': 'a\n' },
      { 'apps/x/a.test.ts': "it('a', () => {});\nit.only('b', () => {});\n" },
    );
    const terminal = run(cwd, ['guardrails', '--base', 'main']);
    assert.equal(terminal.status, 1);
    assert.match(terminal.stdout, /✖ \[test-weakening\] apps\/x\/a\.test\.ts:2 /);
    const actions = run(cwd, ['guardrails', '--base', 'main'], { GITHUB_ACTIONS: 'true' });
    assert.match(
      actions.stdout,
      /^::error file=apps\/x\/a\.test\.ts,line=2,title=test-weakening::Focused or skipped test\./m,
    );
  });

  it('runs only the whole-tree checks without a base', () => {
    const cwd = repo({ 'a.txt': 'a\n' });
    const result = run(cwd, ['guardrails']);
    assert.equal(result.status, 0, result.stdout);
    assert.match(result.stdout, /guardrails: OK – whole tree only \(no base\)\./);
  });

  it('takes the base from GUARD_BASE, and reports a whole-tree error without a base', () => {
    const cwd = repo({ 'a.txt': 'a\n' }, { 'c.txt': 'c\n' });
    const withBase = run(cwd, ['guardrails'], { GUARD_BASE: 'main' });
    assert.match(withBase.stdout, /changes since [0-9a-f]{7}\./);
    const empty = run(cwd, ['guardrails'], { GUARD_BASE: '' });
    assert.match(empty.stdout, /whole tree only \(no base\)/);
    const dirty = repo({ '.env': 'SECRET=1\n' });
    const result = run(dirty, ['guardrails']);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /whole tree only \(no base\)/);
    assert.match(result.stdout, /✖ \[forbidden-file\] \.env /);
  });
});

describe('cli adr', () => {
  it('prints OK and exits 0 when no ADR is pending', () => {
    const cwd = repo({ 'a.txt': 'a\n' }, { 'b.txt': 'b\n' });
    const result = run(cwd, ['adr', '--base', 'main']);
    assert.equal(result.status, 0, result.stdout);
    assert.match(result.stdout, /^adr: OK – changes since [0-9a-f]{7}\.$/m);
    assert.doesNotMatch(result.stdout, /Fix the cause/);
  });

  it('exits 1 while an ADR in the change is Proposed, and annotates in GitHub Actions', () => {
    const cwd = repo({ 'a.txt': 'a\n' }, proposed);
    const terminal = run(cwd, ['adr', '--base', 'main']);
    assert.equal(terminal.status, 1);
    assert.match(terminal.stdout, /✖ \[adr-pending\] docs\/adr\/0001-a\.md /);
    assert.match(terminal.stdout, /adr: 1 error\(s\) – changes since/);
    assert.doesNotMatch(terminal.stdout, /Fix the cause/);
    const actions = run(cwd, ['adr', '--base', 'main'], { GITHUB_ACTIONS: 'true' });
    assert.equal(actions.status, 1);
    assert.match(actions.stdout, /^::error file=docs\/adr\/0001-a\.md,title=adr-pending::/m);
  });

  it('prints warnings without failing', () => {
    const mismatch = {
      'docs/adr/0001-a.md': adr('Accepted'),
      'docs/adr/README.md': table('Proposed'),
    };
    const cwd = repo(mismatch);
    const terminal = run(cwd, ['adr']);
    assert.equal(terminal.status, 0, terminal.stdout);
    assert.match(terminal.stdout, /⚠ \[adr-readme\] docs\/adr\/README\.md ADR-0001 is "Accepted"/);
    assert.match(terminal.stdout, /adr: OK/);
    const actions = run(cwd, ['adr'], { GITHUB_ACTIONS: 'true' });
    assert.match(actions.stdout, /^::warning file=docs\/adr\/README\.md,title=adr-readme::/m);
  });

  it('checks the whole tree only without a base', () => {
    const cwd = repo({ 'a.txt': 'a\n' });
    const result = run(cwd, ['adr']);
    assert.equal(result.status, 0, result.stdout);
    assert.match(result.stdout, /adr: OK – whole tree only \(no base\)\./);
  });
});

describe('cli usage', () => {
  it('prints the usage and exits 2 for an unknown or missing mode', () => {
    const cwd = repo({ 'a.txt': 'a\n' });
    for (const args of [['frobnicate'], []]) {
      const result = run(cwd, args);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /Usage: cli\.mjs <guardrails\|adr\|gate\|founder-paths>/);
    }
  });
});
