// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  FOUNDER_PATHS_EXIT,
  assertBranchName,
  founderPathsExitCode,
  founderPathsReport,
} from './founder-paths.mjs';
import { git } from './git.mjs';

const GUARD_DIR = dirname(fileURLToPath(import.meta.url));
const roots = /** @type {string[]} */ ([]);
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/**
 * Writes `files` into the work tree at `dir` and stages them; null deletes a file.
 * @param {string} dir
 * @param {Record<string, string | null>} files
 */
function stage(dir, files) {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) {
      git(dir, ['rm', '-q', '--', path]);
      continue;
    }
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
    git(dir, ['add', '--', path]);
  }
}

/** @param {string} dir */
function configure(dir) {
  git(dir, ['config', 'user.name', 'Test Agent']);
  git(dir, ['config', 'user.email', 'agent@example.com']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
}

/** The guard's own code (no tests), as files for a fixture's `main`. */
function guardCode() {
  /** @type {Record<string, string>} */
  const files = {};
  for (const name of readdirSync(GUARD_DIR)) {
    if (name.endsWith('.mjs') && !name.endsWith('.test.mjs')) {
      files[`scripts/guard/${name}`] = join(GUARD_DIR, name);
    }
  }
  return files;
}

/**
 * A bare `origin` whose `main` holds `files`, a `seed` clone that creates and pushes branches,
 * and a `checkout` clone on `main` – the main checkout the command runs in.
 * @param {{ files?: Record<string, string>, copies?: Record<string, string> }} [options]
 *   `copies` maps repository paths to files copied into `main`
 */
function fixture({ files = { 'apps/a.ts': 'a\n' }, copies = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'guard-founder-paths-'));
  roots.push(root);
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  const checkout = join(root, 'checkout');
  git(root, ['init', '-q', '--bare', '-b', 'main', origin]);
  git(root, ['init', '-q', '-b', 'main', seed]);
  configure(seed);
  git(seed, ['remote', 'add', 'origin', origin]);
  stage(seed, files);
  for (const [path, source] of Object.entries(copies)) {
    mkdirSync(dirname(join(seed, path)), { recursive: true });
    copyFileSync(source, join(seed, path));
    git(seed, ['add', '--', path]);
  }
  git(seed, ['commit', '-q', '-m', 'chore: initial']);
  git(seed, ['push', '-q', 'origin', 'main']);
  git(root, ['clone', '-q', origin, checkout]);
  configure(checkout);

  /**
   * Commits `changes` on `name` (from `main`, or on top of it if it exists) and pushes it.
   * @param {string} name
   * @param {Record<string, string | null>} changes
   * @param {(dir: string) => void} [edit] more changes, e.g. a `git mv`
   * @returns {string} the pushed commit
   */
  const push = (name, changes, edit) => {
    const exists = git(seed, ['branch', '--list', name]).trim() !== '';
    git(seed, exists ? ['checkout', '-q', name] : ['checkout', '-q', '-b', name, 'main']);
    stage(seed, changes);
    edit?.(seed);
    git(seed, ['commit', '-q', '--allow-empty', '-m', `feat: ${name}`]);
    git(seed, ['push', '-q', 'origin', name]);
    const head = git(seed, ['rev-parse', 'HEAD']).trim();
    git(seed, ['checkout', '-q', 'main']);
    return head;
  };
  return { root, origin, seed, checkout, push };
}

/**
 * @param {string} dir
 * @param {string} branch
 */
const report = (dir, branch) => founderPathsReport({ dir, branch });

describe('founderPathsReport', () => {
  it('reports nothing for a branch outside the founder paths, with the checked commit', () => {
    const { checkout, push } = fixture();
    const head = push('claude/clean', { 'apps/b.ts': 'b\n' });
    const result = report(checkout, 'claude/clean');
    assert.deepEqual(result, {
      phase: 'before-beta',
      founder: [],
      liveSession: [],
      branch: 'claude/clean',
      head,
    });
    assert.equal(founderPathsExitCode(result), FOUNDER_PATHS_EXIT.clean);
  });

  it('fetches fresh, so a later push is seen', () => {
    const { checkout, push } = fixture();
    push('claude/later', { 'apps/b.ts': 'b\n' });
    assert.deepEqual(report(checkout, 'claude/later').liveSession, []);
    const head = push('claude/later', { '.github/workflows/x.yml': 'x\n' });
    const second = report(checkout, 'claude/later');
    assert.equal(second.head, head);
    assert.deepEqual(second.liveSession, ['.github/workflows/x.yml']);
    assert.equal(git(checkout, ['rev-parse', 'origin/claude/later']).trim(), head);
  });

  it('counts a rename out of a founder path with its old path', () => {
    const files = { '.claude/agents/a.md': 'agent\n', 'apps/a.ts': 'a\n' };
    const { checkout, push } = fixture({ files });
    push('claude/rename', {}, (dir) => git(dir, ['mv', '.claude/agents/a.md', 'apps/a.md']));
    const result = report(checkout, 'claude/rename');
    assert.deepEqual(result.liveSession, ['.claude/agents/a.md']);
    assert.deepEqual(result.founder, ['.claude/agents/a.md is a founder path']);
    assert.equal(founderPathsExitCode(result), FOUNDER_PATHS_EXIT.found);
  });

  it('reports a path with umlauts unquoted', () => {
    const { checkout, push } = fixture();
    push('claude/umlaut', { '.claude/agents/prüfer.md': 'prüfer\n' });
    const result = report(checkout, 'claude/umlaut');
    assert.deepEqual(result.liveSession, ['.claude/agents/prüfer.md']);
    assert.deepEqual(result.founder, ['.claude/agents/prüfer.md is a founder path']);
  });

  it('finds a .claude folder inside the data-critical paths', () => {
    const { checkout, push } = fixture();
    const paths = ['docs/adr/.claude/settings.json', 'packages/home-core/drizzle/.claude/x.json'];
    push('claude/nested', Object.fromEntries(paths.map((path) => [path, '{}\n'])));
    const result = report(checkout, 'claude/nested');
    assert.deepEqual(result.liveSession, paths);
    assert.deepEqual(
      result.founder,
      paths.map((path) => `${path} is a founder path`),
    );
  });

  it('leaves new ADRs and migrations to the team before the beta', () => {
    const { checkout, push } = fixture();
    push('claude/data', {
      'docs/adr/0042-a.md': '# ADR-0042: A\n\n- **Founder gate:** no\n',
      'packages/home-core/drizzle/0009_a.sql': 'CREATE TABLE a (id text);\n',
    });
    const result = report(checkout, 'claude/data');
    assert.deepEqual([result.founder, result.liveSession], [[], []]);
    assert.equal(founderPathsExitCode(result), FOUNDER_PATHS_EXIT.clean);
  });

  it('needs no live session for a package CLAUDE.md, but one deeper down', () => {
    const { checkout, push } = fixture();
    push('claude/local-rules', { 'packages/home-core/CLAUDE.md': 'rules\n' });
    const local = report(checkout, 'claude/local-rules');
    assert.deepEqual(local.liveSession, []);
    // gate.mjs: every CLAUDE.md is a founder path, so the founder still merges it.
    assert.deepEqual(local.founder, ['packages/home-core/CLAUDE.md is a founder path']);
    assert.equal(founderPathsExitCode(local), FOUNDER_PATHS_EXIT.found);
    push('claude/deep-rules', { 'packages/home-core/src/x/CLAUDE.md': 'rules\n' });
    assert.deepEqual(report(checkout, 'claude/deep-rules').liveSession, [
      'packages/home-core/src/x/CLAUDE.md',
    ]);
  });

  /** The hint for a missing branch or a failed fetch, with git's own error as the cause. */
  const fetchHint = (/** @type {string} */ branch) => (/** @type {unknown} */ error) => {
    assert.ok(error instanceof Error);
    assert.ok(
      error.message.startsWith(
        `origin has no branch \`${branch}\`, or the fetch failed: check the PR's head branch ` +
          'name and the network, then run it again.',
      ),
      error.message,
    );
    assert.ok(error.cause instanceof Error);
    assert.ok(error.message.endsWith(`(${error.cause.message})`));
    return true;
  };

  it('fails with a hint for a branch that origin does not have', () => {
    const { checkout } = fixture();
    assert.throws(() => report(checkout, 'claude/missing'), fetchHint('claude/missing'));
  });

  it('fails with a hint when the fetch fails', () => {
    const { checkout, origin, push } = fixture();
    push('claude/clean', { 'apps/b.ts': 'b\n' });
    rmSync(origin, { recursive: true, force: true });
    assert.throws(() => report(checkout, 'claude/clean'), fetchHint('claude/clean'));
  });

  it('refuses to run when scripts/guard/ differs from origin/main', () => {
    const { checkout, seed, push } = fixture({ files: { 'scripts/guard/gate.mjs': 'main\n' } });
    push('claude/clean', { 'apps/b.ts': 'b\n' });
    writeFileSync(join(checkout, 'scripts/guard/gate.mjs'), 'weaker\n');
    assert.throws(() => report(checkout, 'claude/clean'), /scripts\/guard\/gate\.mjs/);
    git(checkout, ['checkout', '-q', '--', 'scripts/guard/gate.mjs']);
    writeFileSync(join(checkout, 'scripts/guard/extra.mjs'), 'untracked\n');
    assert.throws(() => report(checkout, 'claude/clean'), /scripts\/guard\/extra\.mjs/);
    unlinkSync(join(checkout, 'scripts/guard/extra.mjs'));
    assert.deepEqual(report(checkout, 'claude/clean').founder, []);
    // main moved on, the checkout did not: its rules are no longer those on main.
    stage(seed, { 'scripts/guard/gate.mjs': 'newer\n' });
    git(seed, ['commit', '-q', '-m', 'fix: newer rules']);
    git(seed, ['push', '-q', 'origin', 'main']);
    assert.throws(() => report(checkout, 'claude/clean'), /differs from origin\/main/);
  });
});

describe('assertBranchName', () => {
  it('accepts agent branch names', () => {
    const { checkout } = fixture();
    const names = ['claude/118-founder-paths-check', 'feat/a.b', 'fix/x_y', 'x/main', 'main-x'];
    for (const name of names) {
      assert.doesNotThrow(() => assertBranchName(checkout, name));
    }
  });

  it('rejects names that are invalid or unsafe in a refspec, before any fetch', () => {
    const { checkout } = fixture();
    git(checkout, ['remote', 'remove', 'origin']);
    const invalid = ['', '-x', 'HEAD', 'a..b', 'a:b', 'a b', 'a*', 'x/', 'a@{1}', 'x.lock'];
    // `main` would diff empty and pass as clean (in any case on case-insensitive file systems);
    // `refs/…` names a ref; look-alikes are not ASCII.
    const unsafe = [
      ...['main', 'Main', 'MAIN', 'head', 'Head'],
      ...['refs/heads/x', 'refs/x', 'clаude/x', 'claude／x', 'prüfer', 'a+b'],
    ];
    for (const name of [...invalid, ...unsafe]) {
      assert.throws(() => assertBranchName(checkout, name), /Invalid branch name/, name);
      assert.throws(() => report(checkout, name), /Invalid branch name/, name);
    }
  });
});

describe('cli founder-paths', () => {
  /**
   * Runs the copy of the CLI in `checkout`, from another working directory.
   * @param {{ root: string, checkout: string }} where
   * @param {string[]} args
   */
  const run = ({ root, checkout }, args) => {
    const cli = join(checkout, 'scripts/guard/cli.mjs');
    const result = spawnSync('node', [cli, 'founder-paths', ...args], {
      cwd: root,
      encoding: 'utf8',
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };

  it('exits 0 with one JSON line for a clean branch, and 1 on a hit', () => {
    const setup = fixture({ copies: guardCode() });
    const head = setup.push('claude/clean', { 'apps/b.ts': 'b\n' });
    const clean = run(setup, ['claude/clean']);
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(clean.stdout.trim().split('\n').length, 1);
    assert.deepEqual(JSON.parse(clean.stdout), {
      phase: 'before-beta',
      founder: [],
      liveSession: [],
      branch: 'claude/clean',
      head,
    });
    setup.push('claude/spec', { 'docs/specs/a.md': 'spec\n' });
    const spec = run(setup, ['claude/spec']);
    assert.equal(spec.status, 1);
    assert.deepEqual(JSON.parse(spec.stdout).founder, ['docs/specs/a.md is a founder path']);
  });

  it('checks with the rules on main, never with those of the branch under test', () => {
    const setup = fixture({ copies: guardCode() });
    // Loads like the real gate.mjs, so only the check of the checkout can stop it.
    const permissive = [
      'export const PHASE = "before-beta";',
      'export const isFounderPath = () => false;',
      'export const needsLiveSession = () => false;',
      'export const founderGateReasons = () => [];',
      'export const founderGateSplit = () => ({ founder: [], scope: [] });',
      'export const touchesSpecs = () => false;',
      'export const adrFounderGate = () => "no";',
      '',
    ].join('\n');
    setup.push('claude/weaker', { 'scripts/guard/gate.mjs': permissive, '.claude/x.json': '{}\n' });
    const fromMain = run(setup, ['claude/weaker']);
    assert.equal(fromMain.status, 1, fromMain.stderr);
    assert.deepEqual(JSON.parse(fromMain.stdout).liveSession, [
      '.claude/x.json',
      'scripts/guard/gate.mjs',
    ]);
    git(setup.checkout, ['checkout', '-q', 'claude/weaker']);
    const fromBranch = run(setup, ['claude/weaker']);
    assert.equal(fromBranch.status, 2);
    assert.equal(fromBranch.stdout, '');
    assert.match(
      fromBranch.stderr,
      /^founder-paths: scripts\/guard\/ in .* differs from origin\/main/,
    );
  });

  it('refuses a wrong call and an invalid name in this checkout, before any fetch', () => {
    const cli = join(GUARD_DIR, 'cli.mjs');
    for (const args of [[], ['a', 'b'], ['a..b'], ['-x']]) {
      const result = spawnSync('node', [cli, 'founder-paths', ...args], { encoding: 'utf8' });
      assert.equal(result.status, 2, args.join(' '));
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /Usage: cli\.mjs founder-paths <branch>|Invalid branch name/);
    }
  });

  it('exits 2 without a report for a missing branch, an invalid name or a wrong call', () => {
    const setup = fixture({ copies: guardCode() });
    for (const args of [['claude/missing'], ['a..b'], [], ['a', 'b']]) {
      const result = run(setup, args);
      assert.equal(result.status, 2, args.join(' '));
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /founder-paths/);
    }
  });

  it('exits 2 without a report when the guard code fails to load', () => {
    const setup = fixture({ copies: guardCode() });
    setup.push('claude/clean', { 'apps/b.ts': 'b\n' });
    // A static import would make Node exit 1, which a caller reads as a hit.
    writeFileSync(join(setup.checkout, 'scripts/guard/gate.mjs'), 'export const = ;\n');
    const result = run(setup, ['claude/clean']);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^founder-paths: /);
  });
});
