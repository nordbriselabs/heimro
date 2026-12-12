// @ts-check
/**
 * The merge-guard hook (`.claude/hooks/merge-guard.mjs`) end to end, its launcher in
 * `.claude/settings.json`, and the git and gh lookups it uses. `origin` is a local bare
 * repository that carries `refs/pull/<n>/head` like GitHub; a fake `gh` on `PATH` answers
 * `gh pr view`. One test per bypass from the security review of #68 (issue #90).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import {
  agentBranchHeads,
  changedGuardFiles,
  fetchForMergeGuard,
  git,
  mergeBase,
  originRepo,
  pullRequestFiles,
  pushDestinations,
} from './git.mjs';
import { pullRequestInfo } from './github.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const HOOK = join(REPO_ROOT, '.claude/hooks/merge-guard.mjs');
const SETTINGS = join(REPO_ROOT, '.claude/settings.json');
const ALLOWED = 0;
const BLOCKED = 2;
const SAFE_PR = 7;
const FOUNDER_PR = 8;
const OTHER_CASE_PR = 9;
/** Changes a decided ADR and classifies it `Founder gate: no`. */
const ADR_PR = 10;
const RENAME_PR = 11;
const EMPTY_PR = 12;
/** Adds an ADR classified `Founder gate: no`. */
const TEAM_ADR_PR = 13;
/** Changes only the dependencies in `package.json`; `main` changed its scripts since. */
const DEPENDENCY_PR = 14;
/** Changes the scripts in `package.json`. */
const SCRIPTS_PR = 15;
/** Adds an ADR without a `Founder gate` line. */
const NEW_ADR_PR = 16;
/** A safe change from a branch that is not one of the agents' `claude/…` branches. */
const FOUNDER_BRANCH_PR = 17;
const MISSING_PR = 99;
const AGENT = { agent_id: 'agent-1', agent_type: 'implementer' };
const ORIGIN_NAME = { owner: 'nordbriselabs', repo: 'home-platform' };
/** `package.json` with a test script and dependencies. */
const packageJson = (test = 'node --test', dependencies = {}) =>
  `${JSON.stringify({ scripts: { test }, dependencies }, null, 2)}\n`;

/** @type {string[]} */
const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/** @param {string} prefix */
function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

/** @param {string} cwd */
function initRepo(cwd) {
  mkdirSync(cwd, { recursive: true });
  git(cwd, ['init', '-q', '-b', 'main']);
  git(cwd, ['config', 'user.name', 'Founder']);
  git(cwd, ['config', 'user.email', 'founder@example.com']);
  git(cwd, ['config', 'commit.gpgsign', 'false']);
}

/**
 * @param {string} cwd
 * @param {Record<string, string | null>} changes `null` deletes the file
 */
function commit(cwd, changes) {
  for (const [path, content] of Object.entries(changes)) {
    if (content === null) {
      git(cwd, ['rm', '-q', path]);
    } else {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), content);
      git(cwd, ['add', path]);
    }
  }
  git(cwd, ['commit', '-q', '--allow-empty', '-m', 'change']);
  return git(cwd, ['rev-parse', 'HEAD']).trim();
}

/**
 * The main checkout of `nordbriselabs/home-platform` with its `origin` and pull requests. After
 * the PRs branched, `main` itself changed CI and the `package.json` scripts – that must not count
 * against them.
 */
function mainCheckout() {
  const root = tempDir('merge-guard-test-');
  const origin = join(root, 'nordbriselabs', 'home-platform.git');
  mkdirSync(origin, { recursive: true });
  git(origin, ['init', '-q', '--bare', '-b', 'main']);
  const checkout = join(root, 'home-platform');
  initRepo(checkout);
  git(checkout, ['remote', 'add', 'origin', origin]);
  const initial = commit(checkout, {
    '.claude/settings.json': '{}\n',
    'scripts/guard/rules.mjs': '// rules\n',
    'CLAUDE.md': 'rules\n',
    'docs/adr/0001-a.md': '# ADR-0001\n\n- **Status:** Accepted\n',
    'apps/a.ts': 'a\n',
    'package.json': packageJson(),
  });
  git(checkout, ['push', '-q', 'origin', 'main']);

  /** @type {Record<number, string>} */
  const heads = {};
  /**
   * A PR whose head is also the branch `branch` on `origin`, like on GitHub.
   * @param {number} number
   * @param {Record<string, string | null>} changes
   * @param {string} [branch]
   */
  const pullRequest = (number, changes, branch = `claude/pr-${number}`) => {
    git(checkout, ['checkout', '-q', '-b', `pr-${number}`, initial]);
    heads[number] = commit(checkout, changes);
    const refs = [`HEAD:refs/pull/${number}/head`, `HEAD:refs/heads/${branch}`];
    git(checkout, ['push', '-q', 'origin', ...refs]);
  };
  pullRequest(SAFE_PR, { 'apps/b.ts': 'b\n' });
  pullRequest(FOUNDER_PR, { 'apps/c.ts': 'c\n', '.claude/settings.json': '{ "x": 1 }\n' });
  pullRequest(OTHER_CASE_PR, { '.Claude/agents/x.md': 'x\n' });
  pullRequest(ADR_PR, {
    'docs/adr/0001-a.md': '# ADR-0001\n\n- **Status:** Rejected\n- **Founder gate:** no\n',
  });
  pullRequest(NEW_ADR_PR, { 'docs/adr/0017-c.md': '# ADR-0017\n\n- **Status:** Accepted\n' });
  pullRequest(RENAME_PR, { 'CLAUDE.md': null, 'docs/rules.md': 'rules\n' });
  pullRequest(TEAM_ADR_PR, {
    'docs/adr/0016-b.md': '# ADR-0016\n\n- **Status:** Accepted\n- **Founder gate:** no\n',
  });
  pullRequest(DEPENDENCY_PR, { 'package.json': packageJson('node --test', { zod: '4.0.0' }) });
  pullRequest(SCRIPTS_PR, { 'package.json': packageJson('node --test --test-skip-pattern=x') });
  pullRequest(FOUNDER_BRANCH_PR, { 'apps/d.ts': 'd\n' }, 'feature/claude/d');
  git(checkout, ['checkout', '-q', 'main']);
  heads[EMPTY_PR] = initial;
  git(checkout, ['push', '-q', 'origin', `${initial}:refs/pull/${EMPTY_PR}/head`]);
  commit(checkout, {
    '.github/workflows/ci.yml': 'on: push\n',
    'package.json': packageJson('node --test --experimental-test-coverage'),
  });
  git(checkout, ['push', '-q', 'origin', 'main']);
  for (const number of [
    SAFE_PR,
    FOUNDER_PR,
    OTHER_CASE_PR,
    ADR_PR,
    RENAME_PR,
    TEAM_ADR_PR,
    DEPENDENCY_PR,
    SCRIPTS_PR,
    NEW_ADR_PR,
    FOUNDER_BRANCH_PR,
  ]) {
    git(checkout, ['branch', '-q', '-D', `pr-${number}`]);
  }
  return { root, origin, checkout, heads };
}

/**
 * A `gh` that answers `gh pr view <n> --json …` from `FAKE_GH_PRS` and fails otherwise.
 * @param {string} root
 */
function fakeGh(root) {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const script = [
    '#!/usr/bin/env node',
    "const prs = JSON.parse(process.env.FAKE_GH_PRS ?? '{}');",
    'const [command, subcommand, number] = process.argv.slice(2);',
    "if (command !== 'pr' || subcommand !== 'view' || !(number in prs)) {",
    "  process.stderr.write('no pull requests found\\n');",
    '  process.exit(1);',
    '}',
    'process.stdout.write(JSON.stringify(prs[number]));',
  ].join('\n');
  writeFileSync(join(bin, 'gh'), `${script}\n`);
  chmodSync(join(bin, 'gh'), 0o755);
  return bin;
}

/** @type {ReturnType<typeof mainCheckout>} */
let fixture;
/** @type {string} */
let ghBin;
before(() => {
  fixture = mainCheckout();
  ghBin = fakeGh(fixture.root);
});

/** @param {number} number */
const pullRequestJson = (number) => ({
  url: `https://github.com/nordbriselabs/home-platform/pull/${number}`,
  isCrossRepository: false,
  headRefOid: fixture.heads[number],
  baseRefName: 'main',
});

/**
 * An environment like Claude Code's in a cloud session for the hook, without GH_REPO or GH_HOST
 * from the shell.
 * @param {Record<string, string | undefined>} [overrides]
 */
function hookEnv(overrides = {}) {
  const env = { ...process.env };
  delete env.GH_REPO;
  delete env.GH_HOST;
  const prs = Object.fromEntries(Object.keys(fixture.heads).map((n) => [n, pullRequestJson(+n)]));
  return {
    ...env,
    CLAUDE_CODE_REMOTE: 'true',
    PATH: `${ghBin}:${process.env.PATH}`,
    CLAUDE_PROJECT_DIR: fixture.checkout,
    FAKE_GH_PRS: JSON.stringify(prs),
    ...overrides,
  };
}

/**
 * Runs a hook like Claude Code does: the tool call as JSON on stdin.
 * @param {string} stdin
 * @param {{ env?: Record<string, string | undefined>, hook?: string }} [options]
 */
function runHook(stdin, { env = hookEnv(), hook = HOOK } = {}) {
  const result = spawnSync(process.execPath, [hook], { input: stdin, encoding: 'utf8', env });
  return { status: result.status, stderr: result.stderr };
}

/**
 * @param {string} command
 * @param {{ cwd?: string, caller?: Record<string, unknown>, env?: Record<string, string | undefined>, hook?: string }} [options]
 */
const bash = (command, { cwd = fixture.checkout, caller = {}, ...options } = {}) =>
  runHook(JSON.stringify({ cwd, tool_name: 'Bash', tool_input: { command }, ...caller }), options);

/** @param {number} number */
const mergeCommand = (number) =>
  `gh pr merge ${number} --squash --match-head-commit ${fixture.heads[number]}`;

/**
 * Runs the hook for an MCP tool call from the main checkout.
 * @param {string} tool
 * @param {Record<string, unknown>} toolInput
 * @param {Record<string, unknown>} [caller]
 * @param {Record<string, string | undefined>} [env]
 */
const mcp = (tool, toolInput, caller = {}, env = hookEnv()) =>
  runHook(
    JSON.stringify({ cwd: fixture.checkout, tool_name: tool, tool_input: toolInput, ...caller }),
    { env },
  );

/**
 * The input of a squash merge of PR `number` through the GitHub MCP tool.
 * @param {number} number
 */
const mcpMergeInput = (number) => ({
  ...ORIGIN_NAME,
  pullNumber: number,
  merge_method: 'squash',
});

/**
 * @param {{ status: number | null, stderr: string }} result
 * @param {RegExp} [expected]
 */
function assertBlocked(result, expected = /Blocked by the merge guard/) {
  assert.equal(result.status, BLOCKED, result.stderr);
  assert.match(result.stderr, expected);
}

/** @param {{ status: number | null, stderr: string }} result */
const assertAllowed = (result) => assert.equal(result.status, ALLOWED, result.stderr);

/**
 * A main checkout with `.claude/hooks/merge-guard.mjs` copied in but no `scripts/guard/`.
 * @param {(hookFile: string) => void} [prepare] changes the copied hook
 */
function checkoutWithoutGuardModules(prepare) {
  const dir = tempDir('merge-guard-broken-');
  const hookFile = join(dir, '.claude/hooks/merge-guard.mjs');
  mkdirSync(dirname(hookFile), { recursive: true });
  copyFileSync(HOOK, hookFile);
  prepare?.(hookFile);
  return { dir, hookFile };
}

describe('git and gh lookups of the merge guard', () => {
  it('fetches main and the PR head into its own refs, not FETCH_HEAD', () => {
    const fetchHead = join(fixture.checkout, '.git/FETCH_HEAD');
    writeFileSync(fetchHead, 'untouched\n');
    const refs = fetchForMergeGuard(fixture.checkout, SAFE_PR);
    assert.equal(refs.head, fixture.heads[SAFE_PR]);
    assert.equal(refs.main, git(fixture.checkout, ['rev-parse', 'main']).trim());
    assert.equal(git(fixture.checkout, ['rev-parse', 'refs/merge-guard/main']).trim(), refs.main);
    assert.equal(readFileSync(fetchHead, 'utf8'), 'untouched\n');
    assert.throws(() => fetchForMergeGuard(fixture.checkout, MISSING_PR));
  });

  it("lists the tips of the agents' claude/ branches on origin, and nothing else", () => {
    const tips = agentBranchHeads(fixture.checkout);
    for (const number of [SAFE_PR, FOUNDER_PR, SCRIPTS_PR]) {
      assert.ok(tips.includes(fixture.heads[number]), String(number));
    }
    assert.ok(!tips.includes(fixture.heads[FOUNDER_BRANCH_PR]));
    assert.ok(!tips.includes(git(fixture.checkout, ['rev-parse', 'main']).trim()));
    assert.ok(tips.every((tip) => /^[0-9a-f]{40}$/.test(tip)));
    const noOrigin = tempDir('merge-guard-no-origin-');
    initRepo(noOrigin);
    assert.throws(() => agentBranchHeads(noOrigin));
  });

  it('lists what a PR changes against main, both paths of a rename, nothing for an empty PR', () => {
    /** @param {number} number */
    const files = (number) => {
      const refs = fetchForMergeGuard(fixture.checkout, number);
      return pullRequestFiles(fixture.checkout, refs.main, refs.head);
    };
    assert.deepEqual(files(SAFE_PR), ['apps/b.ts']);
    assert.deepEqual(files(FOUNDER_PR), ['.claude/settings.json', 'apps/c.ts']);
    assert.deepEqual(files(RENAME_PR), ['CLAUDE.md', 'docs/rules.md']);
    assert.deepEqual(files(EMPTY_PR), []);
  });

  it('finds the merge base where a PR branched off, not the newer main', () => {
    const refs = fetchForMergeGuard(fixture.checkout, DEPENDENCY_PR);
    assert.equal(mergeBase(fixture.checkout, refs.main, refs.head), fixture.heads[EMPTY_PR]);
    assert.notEqual(refs.main, fixture.heads[EMPTY_PR]);
    assert.throws(() => mergeBase(fixture.checkout, refs.main, 'f'.repeat(40)));
  });

  it('lists changed, deleted and untracked guard files in any letter case', () => {
    const { checkout } = mainCheckout();
    const main = git(checkout, ['rev-parse', 'main']).trim();
    assert.deepEqual(changedGuardFiles(checkout, main), []);
    writeFileSync(join(checkout, '.claude/settings.json'), '{ "changed": true }\n');
    rmSync(join(checkout, 'scripts/guard/rules.mjs'));
    mkdirSync(join(checkout, '.Claude'));
    writeFileSync(join(checkout, '.Claude/new.md'), 'x\n');
    writeFileSync(join(checkout, 'apps/a.ts'), 'not a guard file\n');
    assert.deepEqual(changedGuardFiles(checkout, main).sort(), [
      '.Claude/new.md',
      '.claude/settings.json',
      'scripts/guard/rules.mjs',
    ]);
  });

  it('reads owner and repository from the origin URL', () => {
    assert.deepEqual(originRepo(fixture.checkout), ORIGIN_NAME);
    const repo = tempDir('merge-guard-url-');
    initRepo(repo);
    assert.equal(originRepo(repo), null);
    git(repo, ['remote', 'add', 'origin', 'git@github.com:Nordbrise/Home-Platform.git']);
    assert.deepEqual(originRepo(repo), { owner: 'Nordbrise', repo: 'Home-Platform' });
    git(repo, ['remote', 'set-url', 'origin', 'home']);
    assert.equal(originRepo(repo), null);
  });

  it('never takes user info from the origin URL', () => {
    const repo = tempDir('merge-guard-url-');
    initRepo(repo);
    git(repo, ['remote', 'add', 'origin', 'https://user:secret@github.com/o/r.git']);
    assert.deepEqual(originRepo(repo), { owner: 'o', repo: 'r' });
    git(repo, ['remote', 'set-url', 'origin', 'https://user:secret@github.com/r']);
    assert.doesNotMatch(JSON.stringify(originRepo(repo)), /secret/);
  });

  it('tells where a plain git push sends the current branch', () => {
    const { checkout } = mainCheckout();
    assert.deepEqual(pushDestinations(checkout), ['main']);
    git(checkout, ['checkout', '-q', '-b', 'feature', 'origin/main']);
    assert.deepEqual(pushDestinations(checkout), ['feature']);
    git(checkout, ['config', 'push.default', 'upstream']);
    assert.deepEqual(pushDestinations(checkout), ['feature', 'main']);
    git(checkout, ['checkout', '-q', '--detach']);
    assert.deepEqual(pushDestinations(checkout), []);
    assert.throws(() => pushDestinations(tempDir('merge-guard-norepo-')));
  });

  it('asks gh about the PR and rejects answers it cannot use', () => {
    /**
     * Runs `run` with the fake gh first on PATH, answering with `prs`.
     * @param {Record<number, unknown>} prs
     * @param {() => unknown} run
     */
    const withFakeGh = (prs, run) => {
      const saved = { PATH: process.env.PATH, FAKE_GH_PRS: process.env.FAKE_GH_PRS };
      process.env.PATH = `${ghBin}:${saved.PATH}`;
      process.env.FAKE_GH_PRS = JSON.stringify(prs);
      try {
        return run();
      } finally {
        process.env.PATH = saved.PATH;
        if (saved.FAKE_GH_PRS === undefined) delete process.env.FAKE_GH_PRS;
        else process.env.FAKE_GH_PRS = saved.FAKE_GH_PRS;
      }
    };
    const info = pullRequestJson(SAFE_PR);
    const lookup = () => pullRequestInfo(fixture.checkout, SAFE_PR);
    assert.deepEqual(withFakeGh({ [SAFE_PR]: { ...info, title: 'x' } }, lookup), info);
    assert.throws(() => withFakeGh({}, lookup), /Command failed: gh pr view/);
    assert.throws(() => withFakeGh({ [SAFE_PR]: { url: 1 } }, lookup), /unexpected data/);
    assert.throws(() => withFakeGh({ [SAFE_PR]: null }, lookup), /unexpected data/);
  });
});

describe('merge-guard hook: merges it checks', () => {
  it('allows the exact merge of a safe PR from the main session', () => {
    assertAllowed(bash(mergeCommand(SAFE_PR)));
    assertAllowed(bash(`${mergeCommand(SAFE_PR)} --delete-branch`));
  });

  it('blocks a PR that touches a founder path, also in another letter case', () => {
    assertBlocked(
      bash(mergeCommand(FOUNDER_PR)),
      /only the founder merges: \.claude\/settings\.json is a founder path\./,
    );
    assertBlocked(
      bash(mergeCommand(OTHER_CASE_PR)),
      /only the founder merges: \.Claude\/agents\/x\.md is a founder path\./,
    );
  });

  it('blocks a PR that renames or deletes a CLAUDE.md', () => {
    assertBlocked(
      bash(mergeCommand(RENAME_PR)),
      /only the founder merges: CLAUDE\.md is a founder path\./,
    );
  });

  it('blocks a PR that changes an existing ADR, even with "Founder gate: no"', () => {
    assertBlocked(
      bash(mergeCommand(ADR_PR)),
      /only the founder merges: docs\/adr\/0001-a\.md changes an existing ADR\./,
    );
  });

  it('blocks a PR whose new ADR has no "Founder gate" line', () => {
    assertBlocked(
      bash(mergeCommand(NEW_ADR_PR)),
      /only the founder merges: docs\/adr\/0017-c\.md has no readable "Founder gate" line\./,
    );
  });

  it('allows a PR whose new ADR says "Founder gate: no", before the beta', () => {
    assertAllowed(bash(mergeCommand(TEAM_ADR_PR)));
  });

  it('reads package.json at the merge base: dependencies pass, scripts wait', () => {
    assertAllowed(bash(mergeCommand(DEPENDENCY_PR)));
    assertBlocked(
      bash(mergeCommand(SCRIPTS_PR)),
      /only the founder merges: package\.json changes keys other than the dependencies and the version \(scripts\)/,
    );
  });

  it('blocks a PR with an empty file list and one it cannot fetch', () => {
    assertBlocked(bash(mergeCommand(EMPTY_PR)), /no changed files for PR #12/);
    const missing = `gh pr merge ${MISSING_PR} --squash --match-head-commit ${'d'.repeat(40)}`;
    assertBlocked(bash(missing), /could not check PR #99 \(Command failed: git/);
  });

  it('blocks while the main checkout differs from main in .claude/ or scripts/guard/', () => {
    const { checkout, heads, root } = mainCheckout();
    const env = hookEnv({ CLAUDE_PROJECT_DIR: checkout });
    const prs = { [SAFE_PR]: { ...pullRequestJson(SAFE_PR), headRefOid: heads[SAFE_PR] } };
    env.FAKE_GH_PRS = JSON.stringify(prs);
    env.PATH = `${fakeGh(root)}:${process.env.PATH}`;
    const merge = `gh pr merge ${SAFE_PR} --squash --match-head-commit ${heads[SAFE_PR]}`;
    const run = (/** @type {string} */ command) => bash(command, { cwd: checkout, env });
    assertAllowed(run(merge));

    writeFileSync(join(checkout, 'scripts/guard/new.mjs'), '// untracked\n');
    assertBlocked(run(merge), /differ from main \(scripts\/guard\/new\.mjs\).*git worktree add/);
    rmSync(join(checkout, 'scripts/guard/new.mjs'));

    git(checkout, ['checkout', '-q', '-b', 'guard-branch']);
    commit(checkout, { '.claude/hooks/merge-guard.mjs': '// a PR that weakens the hook\n' });
    assertBlocked(run(merge), /differ from main \(\.claude\/hooks\/merge-guard\.mjs\)/);
    assertAllowed(run('git status'));
    assertAllowed(run('pnpm test'));
    assertAllowed(run('git push -u origin guard-branch'));
  });

  it('blocks a merge in another repository than origin', () => {
    assertBlocked(
      bash(mergeCommand(SAFE_PR), { env: hookEnv({ GH_REPO: 'someone/else' }) }),
      /GH_REPO is set/,
    );
    const elsewhere = {
      ...pullRequestJson(SAFE_PR),
      url: `https://github.com/nordbriselabs/corporate-identity/pull/${SAFE_PR}`,
    };
    const setDefault = hookEnv({ FAKE_GH_PRS: JSON.stringify({ [SAFE_PR]: elsewhere }) });
    assertBlocked(bash(mergeCommand(SAFE_PR), { env: setDefault }), /gh repo set-default/);

    const sibling = join(fixture.root, 'corporate-identity');
    initRepo(sibling);
    git(sibling, [
      'remote',
      'add',
      'origin',
      'https://github.com/nordbriselabs/corporate-identity',
    ]);
    assertBlocked(
      bash(mergeCommand(SAFE_PR), { cwd: sibling }),
      /checkout of nordbriselabs\/corporate-identity/,
    );
  });

  it('never merges a PR from a fork', () => {
    const fork = { ...pullRequestJson(SAFE_PR), isCrossRepository: true };
    const env = hookEnv({ FAKE_GH_PRS: JSON.stringify({ [SAFE_PR]: fork }) });
    assertBlocked(bash(mergeCommand(SAFE_PR), { env }), /from a fork/);
  });

  it('merges only the head it checked (--match-head-commit)', () => {
    const stale = `gh pr merge ${SAFE_PR} --squash --match-head-commit ${fixture.heads[FOUNDER_PR]}`;
    assertBlocked(bash(stale), /the PR changed after you checked it/);
    assertBlocked(bash(`gh pr merge ${SAFE_PR} --squash`), /--match-head-commit <head SHA>/);
  });

  it('lets only the main session merge', () => {
    assertBlocked(bash(mergeCommand(SAFE_PR), { caller: AGENT }), /never a subagent/);
  });

  it('blocks auto-merge and the GitHub MCP file writes to main', () => {
    assertBlocked(
      mcp('mcp__github__enable_pr_auto_merge', mcpMergeInput(SAFE_PR)),
      /never turn on auto-merge/,
    );
    assertBlocked(
      mcp('mcp__github__push_files', { branch: 'main', files: [] }),
      /straight to main/,
    );
    assertBlocked(mcp('mcp__github__create_or_update_file', { path: 'a' }), /without a branch/);
    assertBlocked(mcp('mcp__github__delete_file', { branch: 'main' }), /straight to main/);
    assertAllowed(mcp('mcp__github__push_files', { branch: 'claude/feature', files: [] }));
  });
});

describe('merge-guard hook: merges through the GitHub MCP tool', () => {
  const MERGE_TOOL = 'mcp__github__merge_pull_request';

  it('allows a squash merge of a safe PR from the main session', () => {
    assertAllowed(mcp(MERGE_TOOL, mcpMergeInput(SAFE_PR)));
    assertAllowed(mcp(MERGE_TOOL, { ...mcpMergeInput(SAFE_PR), sha: fixture.heads[SAFE_PR] }));
    assertAllowed(mcp(MERGE_TOOL, mcpMergeInput(DEPENDENCY_PR)));
  });

  it('blocks a PR that touches a founder path', () => {
    assertBlocked(
      mcp(MERGE_TOOL, mcpMergeInput(FOUNDER_PR)),
      /PR #8 has changes that only the founder merges: \.claude\/settings\.json is a founder path\./,
    );
  });

  it('blocks a PR that changes an existing ADR or adds one without a "Founder gate" line', () => {
    assertBlocked(
      mcp(MERGE_TOOL, mcpMergeInput(ADR_PR)),
      /docs\/adr\/0001-a\.md changes an existing ADR/,
    );
    assertBlocked(
      mcp(MERGE_TOOL, mcpMergeInput(NEW_ADR_PR)),
      /docs\/adr\/0017-c\.md has no readable "Founder gate" line/,
    );
  });

  it('blocks a subagent, another merge method, another repository and a stale sha', () => {
    assertBlocked(mcp(MERGE_TOOL, mcpMergeInput(SAFE_PR), AGENT), /never a subagent/);
    const rebase = { ...mcpMergeInput(SAFE_PR), merge_method: 'rebase' };
    assertBlocked(mcp(MERGE_TOOL, rebase), /exactly `squash`/);
    const sibling = { ...mcpMergeInput(SAFE_PR), repo: 'corporate-identity' };
    assertBlocked(mcp(MERGE_TOOL, sibling), /not of nordbriselabs\/home-platform/);
    const stale = { ...mcpMergeInput(SAFE_PR), sha: fixture.heads[FOUNDER_PR] };
    assertBlocked(mcp(MERGE_TOOL, stale), /the PR changed after you checked it/);
    assertBlocked(mcp(MERGE_TOOL, mcpMergeInput(MISSING_PR)), /could not check PR #99/);
  });

  it('blocks in a local session and for a PR whose head is not an agent branch', () => {
    for (const remote of [undefined, '', 'false']) {
      const local = hookEnv({ CLAUDE_CODE_REMOTE: remote });
      assertBlocked(
        mcp(MERGE_TOOL, mcpMergeInput(SAFE_PR), {}, local),
        /local sessions never merge; leave the PR for the founder/,
      );
    }
    assertBlocked(
      mcp(MERGE_TOOL, mcpMergeInput(FOUNDER_BRANCH_PR)),
      /only PRs from the agents' own `claude\/…` branches merge: the head of PR #17/,
    );
  });

  it('blocks while the main checkout differs from main in .claude/ or scripts/guard/', () => {
    const { checkout } = mainCheckout();
    const env = hookEnv({ CLAUDE_PROJECT_DIR: checkout });
    writeFileSync(join(checkout, '.claude/settings.json'), '{ "disableAllHooks": true }\n');
    const input = { cwd: checkout, tool_name: MERGE_TOOL, tool_input: mcpMergeInput(SAFE_PR) };
    assertBlocked(
      runHook(JSON.stringify(input), { env }),
      /differ from main \(\.claude\/settings\.json\)/,
    );
  });
});

describe('merge-guard hook: merges through gh api in a cloud session', () => {
  /** @param {number} number @param {string} [sha] */
  const apiMerge = (number, sha = fixture.heads[number]) =>
    `gh api -X PUT repos/${ORIGIN_NAME.owner}/${ORIGIN_NAME.repo}/pulls/${number}/merge ` +
    `-f merge_method=squash -f sha=${sha}`;

  it('allows the exact form for a safe PR from the main session', () => {
    assertAllowed(bash(apiMerge(SAFE_PR)));
    assertAllowed(bash(apiMerge(DEPENDENCY_PR)));
  });

  it('blocks a founder path, a stale sha, a subagent and a PR it cannot fetch', () => {
    assertBlocked(bash(apiMerge(FOUNDER_PR)), /PR #8 has changes that only the founder merges/);
    const stale = apiMerge(SAFE_PR, fixture.heads[FOUNDER_PR]);
    assertBlocked(bash(stale), /the PR changed after you checked it/);
    assertBlocked(bash(apiMerge(SAFE_PR), { caller: AGENT }), /never a subagent/);
    assertBlocked(bash(apiMerge(MISSING_PR, 'f'.repeat(40))), /could not check PR #99/);
  });

  it('blocks in a local session and for a PR whose head is not an agent branch', () => {
    for (const remote of [undefined, '', 'false']) {
      const env = hookEnv({ CLAUDE_CODE_REMOTE: remote });
      assertBlocked(bash(apiMerge(SAFE_PR), { env }), /local sessions never merge/);
    }
    assertBlocked(
      bash(apiMerge(FOUNDER_BRANCH_PR)),
      /only PRs from the agents' own `claude\/…` branches merge: the head of PR #17/,
    );
  });

  it('blocks every other form', () => {
    for (const command of [
      `${apiMerge(SAFE_PR)} -f commit_title=x`,
      `${apiMerge(SAFE_PR)}; echo done`,
      `echo x && ${apiMerge(SAFE_PR)}`,
      apiMerge(SAFE_PR).replace('merge_method=squash', 'merge_method=merge'),
      apiMerge(SAFE_PR).replace('-X PUT', '--method PUT'),
    ]) {
      assertBlocked(bash(command), /gh api calls that merge are blocked/);
    }
  });
});

describe('merge-guard hook: files that gh api sends, and approvals', () => {
  const COMMENT = 'gh api -X POST repos/o/r/issues/1/comments';

  it('sends files from a temporary directory, not from elsewhere or behind a link', () => {
    const pad = tempDir('merge-guard-pad-');
    writeFileSync(join(pad, 'comment.md'), 'Hallo\n');
    // node's own binary stands in for a file outside the repository and the temp directories.
    symlinkSync(process.execPath, join(pad, 'link.md'));
    assertAllowed(bash(`${COMMENT} -F body=@${join(pad, 'comment.md')}`));
    assertBlocked(bash(`${COMMENT} -F body=@${process.execPath}`), /files elsewhere/);
    assertBlocked(bash(`${COMMENT} -F body=@${join(pad, 'link.md')}`), /files elsewhere/);
    // Written in the same command: judged by its directory, the way the autopilot posts its lock.
    const lock = join(pad, 'lock.md');
    assertAllowed(bash(`printf x > ${lock}; ${COMMENT} -F body=@${lock}`));
    assertBlocked(bash(`${COMMENT} -F body=@${join(pad, 'nowhere', 'x.md')}`), /cannot find/);
    // A dangling link is not a new file.
    symlinkSync(join(pad, 'gone'), join(pad, 'dangling.md'));
    assertBlocked(bash(`${COMMENT} -F body=@${join(pad, 'dangling.md')}`), /cannot find/);
  });

  it('follows a directory link before `..`, the way the kernel opens the file', () => {
    // pad/d -> outside/inner, so pad/d/../secret.txt is outside/secret.txt, not pad/secret.txt.
    const pad = tempDir('merge-guard-dotdot-');
    const outside = join(dirname(process.execPath), '..');
    symlinkSync(join(outside, 'bin'), join(pad, 'd'));
    // A harmless decoy where `path.resolve` would look.
    mkdirSync(join(pad, 'bin'));
    const node = process.execPath.split('/').pop();
    writeFileSync(join(pad, 'bin', String(node)), 'decoy');
    const viaLink = `${join(pad, 'd')}/../bin/${node}`;
    assertBlocked(bash(`${COMMENT} -F body=@${viaLink}`), /files elsewhere/);
    assertBlocked(
      bash(`cd ${join(pad, 'd')} && ${COMMENT} -F body=@../bin/${node}`),
      /files elsewhere/,
    );
    assertAllowed(bash(`${COMMENT} -F body=@${join(pad, 'bin', String(node))}`));
  });

  it('blocks an approval in a field and in a review body', () => {
    const pad = tempDir('merge-guard-review-');
    writeFileSync(join(pad, 'approve.json'), JSON.stringify({ event: 'APPROVE' }));
    writeFileSync(join(pad, 'comment.json'), JSON.stringify({ event: 'COMMENT', body: 'ok' }));
    const reviews = 'gh api -X POST repos/o/r/pulls/7/reviews';
    assertBlocked(bash(`${reviews} -f event=APPROVE`), /never approve a pull request/);
    assertBlocked(bash(`${reviews} --input ${join(pad, 'approve.json')}`), /never approve/);
    assertAllowed(bash(`${reviews} --input ${join(pad, 'comment.json')}`));
    const mcpApprove = mcp('mcp__github__pull_request_review_write', { event: 'APPROVE' });
    assertBlocked(mcpApprove, /never approve/);
  });
});

describe('merge-guard hook: GitHub writes of a local session', () => {
  /**
   * A local session: no CLAUDE_CODE_REMOTE, and `login` stored for its session id in the fixture's
   * `.git/claude-identity/` (no file for null).
   * @param {string | null} login
   */
  function localSession(login) {
    const session = `local-${Math.random().toString(36).slice(2)}`;
    if (login !== null) {
      const folder = join(fixture.checkout, '.git', 'claude-identity');
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, session), `${login}\n`);
    }
    return { env: hookEnv({ CLAUDE_CODE_REMOTE: undefined }), caller: { session_id: session } };
  }

  it('lets a session stored as the bot write, and blocks the founder, unknown and no file', () => {
    const writes = ['git push origin claude/feature', 'gh pr create --title x --body y'];
    const bot = localSession('nordbrise-agent');
    for (const command of writes) assertAllowed(bash(command, bot));
    for (const login of ['Waschndolos', 'unknown', null]) {
      const session = localSession(login);
      for (const command of writes) {
        assertBlocked(
          bash(command, session),
          /this local session acts on GitHub as .*, not as nordbrise-agent.*"Local sessions"/,
        );
      }
      assertAllowed(bash('gh pr view 7', session));
      assertAllowed(bash('git status', session));
    }
  });

  it('checks the GitHub MCP write tools of a local session', () => {
    const tool = 'mcp__github__create_pull_request';
    const toolInput = { ...ORIGIN_NAME, title: 'x', head: 'claude/x', base: 'main' };
    const bot = localSession('nordbrise-agent');
    assertAllowed(mcp(tool, toolInput, bot.caller, bot.env));
    const founder = localSession('Waschndolos');
    const blocked = mcp(tool, toolInput, founder.caller, founder.env);
    assertBlocked(blocked, /acts on GitHub as Waschndolos/);
    assertAllowed(mcp('mcp__github__issue_read', { issue_number: 1 }, founder.caller, founder.env));
  });

  it('reads the login the SessionStart hook stored', () => {
    const session = 'stored-by-the-hook';
    const identityHook = join(REPO_ROOT, '.claude/hooks/github-identity.mjs');
    const bin = tempDir('merge-guard-gh-login-');
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho nordbrise-agent\n');
    chmodSync(join(bin, 'gh'), 0o755);
    const local = hookEnv({ CLAUDE_CODE_REMOTE: undefined });
    const started = spawnSync(process.execPath, [identityHook], {
      input: JSON.stringify({ session_id: session, source: 'startup' }),
      encoding: 'utf8',
      env: { ...local, PATH: `${bin}:${process.env.PATH}` },
    });
    assert.equal(started.status, 0, started.stderr);
    const caller = { session_id: session };
    assertAllowed(bash('git push origin claude/feature', { env: local, caller }));
  });
});

describe('merge-guard hook: pushes of the current branch', () => {
  it('blocks a plain push while on main or pushed to main, allows a feature branch', () => {
    const { checkout } = mainCheckout();
    const run = (/** @type {string} */ command) => bash(command, { cwd: checkout });
    assertBlocked(run('git push'), /sends the current branch to main/);
    assertBlocked(run('git push origin HEAD'), /sends the current branch to main/);
    git(checkout, ['checkout', '-q', '-b', 'feature', 'origin/main']);
    assertAllowed(run('git push'));
    git(checkout, ['config', 'push.default', 'upstream']);
    assertBlocked(run('git push -u origin'), /sends the current branch to main/);
    const outside = tempDir('merge-guard-outside-');
    assertBlocked(bash(`git -C ${outside} push`), /cannot tell where this push goes/);
  });

  /** The main checkout on `main`, and a worktree of it on the branch `feature`. */
  function checkoutAndWorktree() {
    const { checkout } = mainCheckout();
    const worktree = join(dirname(checkout), 'feature-worktree');
    git(checkout, ['worktree', 'add', '-q', '-b', 'feature', worktree, 'origin/main']);
    return { checkout, worktree };
  }

  it('follows cd into another checkout, in both directions', () => {
    const { checkout, worktree } = checkoutAndWorktree();
    assertAllowed(bash('git push', { cwd: worktree }));
    assertBlocked(
      bash(`cd ${checkout} && git push`, { cwd: worktree }),
      /sends the current branch to main/,
    );
    assertAllowed(bash(`cd ${worktree} && git push`, { cwd: checkout }));
    assertBlocked(
      bash(`cd ${worktree} && cd - && git push`, { cwd: checkout }),
      /cannot tell where this push goes/,
    );
  });

  it('gives up on a plain push after a branch switch earlier in the command', () => {
    const { checkout } = mainCheckout();
    git(checkout, ['checkout', '-q', '-b', 'claude/x']);
    const run = (/** @type {string} */ command) => bash(command, { cwd: checkout });
    assertAllowed(run('git push'));
    assertBlocked(
      run('git switch main && git merge --ff-only claude/x && git push'),
      /cannot tell where this push goes/,
    );
    assertAllowed(run('git checkout -b claude/new && git push -u origin claude/new'));
    assertAllowed(run('git switch main && git push origin claude/x'));
  });

  it('follows env -C and sudo -D, and gives up on a cd behind command', () => {
    const { checkout, worktree } = checkoutAndWorktree();
    for (const command of [`env -C ${checkout} git push`, `sudo -D ${checkout} git push`]) {
      assertBlocked(bash(command, { cwd: worktree }), /sends the current branch to main/);
    }
    assertBlocked(
      bash(`command cd ${checkout} && git push`, { cwd: worktree }),
      /cannot tell where this push goes/,
    );
    assertAllowed(bash(`env -C ${worktree} git push`, { cwd: checkout }));
  });

  it('gives up when a variable or git option points git at another checkout', () => {
    const { checkout, worktree } = checkoutAndWorktree();
    for (const command of [
      `GIT_DIR=${checkout}/.git git push`,
      `env GIT_WORK_TREE=${checkout} git push`,
      `export GIT_COMMON_DIR=${checkout}/.git; git push`,
      'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=push.default GIT_CONFIG_VALUE_0=upstream git push',
      'git -c push.default=upstream push',
    ]) {
      assertBlocked(bash(command, { cwd: worktree }), /cannot tell where this push goes/);
    }
  });
});

describe('merge-guard hook: bypasses from the security review of #68', () => {
  /**
   * @param {string[]} commands
   * @param {Record<string, unknown>} [caller]
   */
  const assertAllBlocked = (commands, caller = {}) => {
    for (const command of commands) {
      const result = bash(command, { caller });
      assert.equal(result.status, BLOCKED, `${command}\n${result.stderr}`);
      // Blocked by a rule, not because the guard failed.
      assert.match(result.stderr, /^Blocked by the merge guard: /, command);
      assert.doesNotMatch(result.stderr, /could not check this call/, command);
    }
  };

  it('other merge forms: quotes and escapes', () => {
    assertAllBlocked([
      'gh pr "merge" 7 --squash',
      "gh pr 'mer'ge 7 --squash",
      'gh pr mer\\ge 7 --squash',
      'g\\h pr merge 7 --squash',
      '"gh" pr merge 7 --squash',
      'gh  pr merge 7 --squash --match-head-commit ' + 'a'.repeat(40),
    ]);
  });

  it('other merge forms: variables and command substitution', () => {
    assertAllBlocked([
      'M=merge; gh pr $M 7 --squash',
      'gh pr "$SUB" 7 --squash',
      'gh $(echo pr) merge 7',
      'CMD="gh pr merge 7 --squash"; $CMD',
      'export CMD="gh pr merge 7"; eval $CMD',
      'G=gh; $G pr merge 7 --squash',
      'gh pr merge $N --squash',
      'GH_REPO=x/y gh pr merge 7 --squash --match-head-commit ' + 'a'.repeat(40),
      'echo $(gh pr merge 7 --squash)',
      'bash -c "gh pr merge 7 --squash"',
      "sh -lc 'gh pr merge 7 --squash'",
      'eval "gh pr merge 7"',
      'echo 7 | xargs gh pr merge --squash',
      'cd /tmp && gh pr merge 7 --squash',
      `${mergeCommand(SAFE_PR)} && echo done`,
      `${mergeCommand(SAFE_PR)} > out.txt`,
    ]);
  });

  it('other merge forms: flags before the gh command', () => {
    assertAllBlocked([
      'gh -R nordbriselabs/home-platform pr merge 7 --squash',
      'gh --repo=x pr merge 7',
      'gh -R o/r issue list',
    ]);
    assertAllBlocked(['gh -R x pr merge 7'], AGENT);
  });

  it('words built at run time: $, backticks and line continuations', () => {
    assertAllBlocked([
      'git pu$(:)sh origin main',
      'git pu\\\nsh origin main',
      "git pu$''sh origin main",
      'git pu$""sh origin main',
      'gh pr mer`:`ge 7',
      'g$(:)h pr merge 7',
    ]);
  });

  it('credentials: tokens and stored git credentials', () => {
    assertAllBlocked([
      'gh auth status -t',
      'gh auth status --show-token',
      'gh auth git-credential get',
      'git credential fill',
      'printf "url=https://github.com\\n" | git credential fill',
      'git-credential-store get',
      'gh config get oauth_token',
    ]);
  });

  it('other merge forms: shell scripts of npx, npm exec and pnpm', () => {
    assertAllBlocked([
      "npx -c 'gh pr merge 5 --admin'",
      "npm exec --call 'gh pr merge 5'",
      "pnpm dlx -c 'git push origin HEAD:main'",
    ]);
  });

  it('other merge forms: gh aliases, extensions and the token', () => {
    assertAllBlocked([
      "gh alias set m 'pr merge'",
      'gh m 7',
      'gh co 7',
      'gh PR merge 7',
      "alias m='gh pr merge'; m 7",
      'gh auth token',
      'echo $(gh auth token)',
    ]);
  });

  it('other merge forms: gh api REST and GraphQL', () => {
    assertAllBlocked([
      'gh api -X PUT repos/nordbriselabs/home-platform/pulls/7/merge',
      'gh api repos/o/r/merges -f base=main -f head=feature',
      'gh api graphql -f query=\'mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }\'',
      "gh api graphql -f query='mutation($id: ID!) { enablePullRequestAutoMerge(input: {pullRequestId: $id}) { clientMutationId } }' -F id=x",
      'gh api graphql -F query=@merge.graphql',
      'gh api graphql --input query.json',
      'gh api graphql -f query="$(cat merge.graphql)"',
      'gh api "$ENDPOINT" -X PUT',
    ]);
  });

  it('comments and reviews: no edit, hide, delete or dismissal through gh', () => {
    assertAllBlocked([
      'gh api -X PATCH repos/nordbriselabs/home-platform/issues/comments/1 -f body=x',
      'gh api --method DELETE repos/nordbriselabs/home-platform/pulls/comments/2',
      'gh api -X PUT repos/nordbriselabs/home-platform/pulls/7/reviews/3/dismissals -f message=x',
      "gh api graphql -f query='mutation { minimizeComment(input: {}) { clientMutationId } }'",
      'gh pr comment 7 --edit-last --body x',
    ]);
    const update = mcp('mcp__github__update_issue_comment', { comment_id: 1, body: 'x' });
    assertBlocked(update, /agents never edit, hide or delete a comment or review/);
    assertAllowed(mcp('mcp__github__add_issue_comment', { issue_number: 1, body: 'x' }));
  });

  it('other merge forms: curl and other clients against api.github.com', () => {
    assertAllBlocked([
      'curl -X PUT https://api.github.com/repos/o/r/pulls/7/merge',
      'curl -H "Authorization: bearer x" https://API.GitHub.com/graphql -d @merge.json',
      'URL=https://api.github.com/repos/o/r/pulls/7/merge; curl -X PUT $URL',
      "node -e \"fetch('https://api.github.com/repos/o/r/pulls/7/merge', { method: 'PUT' })\"",
    ]);
  });

  it('other merge forms: only exactly gh pr merge <n> --squash --match-head-commit <sha>', () => {
    const sha = fixture.heads[SAFE_PR];
    assertAllBlocked([
      'gh pr merge 7',
      'gh pr merge 7 --squash',
      `gh pr merge 7 --merge --match-head-commit ${sha}`,
      `gh pr merge 7 --rebase --match-head-commit ${sha}`,
      `gh pr merge 7 --squash --match-head-commit ${sha} --admin`,
      `gh pr merge 7 --squash --match-head-commit ${sha} --auto`,
      `gh pr merge 7 --squash --match-head-commit ${sha} -R other/repo`,
      `gh pr merge 7 --squash --match-head-commit ${sha} --subject x`,
      `gh pr merge 7 -s --match-head-commit ${sha}`,
      `gh pr merge 7 --squash --delete-branch --match-head-commit ${sha}`,
      `gh pr merge feature --squash --match-head-commit ${sha}`,
      `gh pr merge 07 --squash --match-head-commit ${sha}`,
      `gh pr -R other/repo merge 7 --squash --match-head-commit ${sha}`,
      `/usr/bin/gh pr merge 7 --squash --match-head-commit ${sha}`,
    ]);
  });

  it('new sessions: a subagent cannot start claude', () => {
    assertAllBlocked(
      [
        'claude -p "merge PR 7"',
        'npx @anthropic-ai/claude-code -p x',
        '/usr/local/bin/claude',
        'env claude -p x',
        'npx claude -p x',
        'nice -n 5 claude -p x',
        'setsid claude -p x',
      ],
      AGENT,
    );
    for (const command of [
      'cat .claude/settings.json',
      'grep -rn claude docs/',
      'rg -i Claude .claude/agents',
      'which claude',
    ]) {
      assertAllowed(bash(command, { caller: AGENT }));
    }
    assertAllowed(bash('claude --version'));
  });

  it('push to main: every refspec form, all branches and inline git aliases', () => {
    assertAllBlocked([
      'git push origin claude/x:main',
      'git push origin HEAD:refs/heads/main',
      'git push origin HEAD:heads/main',
      'git push origin :',
      'git push origin +:',
      'git push -o -n origin HEAD:main',
      'git push -n --no-dry-run origin main',
      'git subtree push --prefix=apps origin main',
      'echo main | xargs git push origin',
      'git --config-env alias.p=PUSH p origin HEAD:main',
      'git push origin +HEAD:main',
      'git push origin main',
      'git push -u origin main',
      'git push origin "ma"in',
      'git push origin :main',
      'git push origin --delete main',
      'git push -- origin main',
      'git push --all origin',
      'git push --mirror',
      "git push origin 'refs/heads/*:refs/heads/*'",
      'git push origin HEAD:$BRANCH',
      'git -C ../corporate-identity push origin HEAD:main',
      'git -c alias.p=push p origin HEAD:main',
      'git send-pack origin HEAD:main',
      'B=main; git push origin HEAD:$B',
      'gh api -X PUT repos/o/r/contents/a.txt -f branch=main -f message=x -f content=eA==',
      'gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=abc',
      "gh api graphql -f query='mutation { createCommitOnBranch(input: {}) { clientMutationId } }'",
    ]);
  });
});

describe('merge-guard hook: ordinary commands pass', () => {
  it('lets commands through that neither merge nor push to main', () => {
    for (const command of [
      'git status',
      'pnpm test',
      'git merge origin/main',
      'git merge-base HEAD origin/main',
      'git log --merges --oneline',
      'node --test scripts/guard/merge-guard.test.mjs',
      'gh pr view 7 --json mergeable,mergeStateStatus',
      'gh pr list --state merged',
      'gh pr checkout 7',
      "gh api repos/o/r/issues/7/comments -f body='Bereit für den Merge'",
      'gh api graphql -f query=\'query { repository(owner: "o", name: "r") { pullRequest(number: 7) { mergeable } } }\'',
      'git push -u origin claude/orchestrate-unfhul',
      'git push origin HEAD:claude/x',
      'git push --dry-run origin HEAD:main',
      "git commit -F - <<'EOF'\nchore: block git push origin main and gh pr merge\nEOF",
      'git commit -m "$(cat <<\'EOF\'\nfix: merge and push wording\n\ngit push origin main\nEOF\n)"',
      'for f in $FILES; do echo "$f"; done',
      'echo "$HOME"',
      'pnpm test 2>&1 | tail -n $N',
      'gh auth status',
      'git config credential.helper',
    ]) {
      assertAllowed(bash(command));
    }
    assertAllowed(runHook(JSON.stringify({ tool_name: 'Bash', tool_input: {} })));
  });

  it('judges input it cannot read by its words', () => {
    assertAllowed(runHook('not json'));
    assertBlocked(runHook('not json, but gh pr merge 7'), /could not read this tool call/);
    assertAllowed(runHook('null'));
    assertAllowed(runHook('42'));
    assertBlocked(runHook('"git push"'), /could not read this tool call/);
    assertAllowed(runHook(JSON.stringify({ tool_name: 'Bash' })));
    assertAllowed(runHook(JSON.stringify({ tool_name: 'Bash', tool_input: null })));
  });

  it('blocks a guarded command it cannot read to the end, instead of crashing', () => {
    const tooDeep = `gh pr view ${'$('.repeat(100_000)}`;
    assertBlocked(bash(tooDeep), /could not check this call \(RangeError/);
  });

  it('uses its own checkout as the main checkout without CLAUDE_PROJECT_DIR', () => {
    // spawn leaves out variables that are undefined.
    const env = { ...hookEnv(), CLAUDE_PROJECT_DIR: undefined };
    assertAllowed(bash('git push -u origin claude/feature', { env }));
    assertAllowed(bash('git status', { env, caller: { agent_id: '' } }));
  });
});

describe('merge-guard hook: a missing or broken guard blocks only merges and pushes', () => {
  it('without scripts/guard/, ordinary commands pass and merges are blocked', () => {
    const { hookFile } = checkoutWithoutGuardModules();
    const run = (/** @type {string} */ command) => bash(command, { hook: hookFile });
    assertAllowed(run('git status'));
    assertAllowed(run('pnpm test'));
    assertBlocked(
      run(mergeCommand(SAFE_PR)),
      /could not check this call .*Limits of the merge guard/,
    );
    assertBlocked(run('git push origin feature'), /could not check this call/);
    const merge = {
      tool_name: 'mcp__github__merge_pull_request',
      tool_input: mcpMergeInput(SAFE_PR),
    };
    assertBlocked(runHook(JSON.stringify(merge), { hook: hookFile }), /could not check this call/);
  });

  /**
   * Runs the launcher that `.claude/settings.json` registers, like Claude Code: `sh -c`.
   * @param {string} projectDir
   * @param {string} stdin
   * @param {string} [path]
   */
  function runLauncher(projectDir, stdin, path = `${ghBin}:${process.env.PATH}`) {
    const settings = JSON.parse(readFileSync(SETTINGS, 'utf8'));
    const entry = settings.hooks.PreToolUse.find(
      (/** @type {{ hooks: { command: string }[] }} */ e) =>
        e.hooks.some((hook) => hook.command.includes('merge-guard.mjs')),
    );
    const { command } = entry.hooks[0];
    const env = { ...hookEnv(), CLAUDE_PROJECT_DIR: projectDir, PATH: path };
    const result = spawnSync('/bin/sh', ['-c', command], { input: stdin, encoding: 'utf8', env });
    return { status: result.status, stderr: result.stderr };
  }

  /**
   * @param {string} projectDir
   * @param {string} [path]
   */
  function assertLauncherFallback(projectDir, path) {
    /**
     * Only the command and the tool name count: the directory (here `…/merge-guard-test-…`) and
     * the description may mention a merge or a push without blocking an ordinary command.
     * @param {string} command
     */
    const call = (command) =>
      JSON.stringify({
        cwd: fixture.checkout,
        tool_name: 'Bash',
        tool_input: { command, description: 'not a merge, not a push' },
      });
    assertAllowed(runLauncher(projectDir, call('git status'), path));
    assertAllowed(runLauncher(projectDir, call('pnpm test'), path));
    assertBlocked(runLauncher(projectDir, call(mergeCommand(SAFE_PR)), path), /missing or failed/);
    assertBlocked(
      runLauncher(projectDir, call('git push origin HEAD:main'), path),
      /missing or failed/,
    );
    assertBlocked(runLauncher(projectDir, call('git push -u origin feature'), path), /missing/);
    for (const command of ['gh pr "mer"ge 7', "gh pr 'mer'ge 7", 'git credential fill']) {
      assertBlocked(runLauncher(projectDir, call(command), path), /missing or failed/);
    }
    for (const tool of [
      'mcp__github__create_or_update_file',
      'mcp__github__merge_pull_request',
      'mcp__plugin_github_github__merge_pull_request',
      'mcp__github__update_issue_comment',
      'mcp__github__delete_pull_request_review_comment',
      'mcp__github__minimize_comment',
      'mcp__github__dismiss_pull_request_review',
      'mcp__github-enterprise__update_issue_comment',
      'mcp__my-github__minimize_comment',
    ]) {
      const toolCall = JSON.stringify({ tool_name: tool, tool_input: mcpMergeInput(SAFE_PR) });
      assertBlocked(runLauncher(projectDir, toolCall, path), /missing or failed/);
    }
    for (const tool of ['mcp__github__add_issue_comment', 'mcp__ccd_session__dismiss_task']) {
      const allowed = JSON.stringify({ tool_name: tool, tool_input: {} });
      assertAllowed(runLauncher(projectDir, allowed, path));
    }
  }

  it('the launcher passes ordinary commands and blocks merges when the hook file is missing', () => {
    assertLauncherFallback(tempDir('merge-guard-nohook-'));
  });

  it('the launcher does the same when the hook crashes or node does not start', () => {
    const { dir } = checkoutWithoutGuardModules((hookFile) =>
      writeFileSync(hookFile, 'syntax error(\n'),
    );
    assertLauncherFallback(dir);
    const bin = tempDir('merge-guard-bin-');
    for (const tool of ['cat', 'grep', 'tr']) {
      const found = ['/usr/bin', '/bin'].map((d) => join(d, tool)).find((p) => existsSync(p));
      symlinkSync(/** @type {string} */ (found), join(bin, tool));
    }
    assertLauncherFallback(REPO_ROOT, bin);
  });

  it('the launcher runs the hook when it is there', () => {
    const call = (/** @type {string} */ command) =>
      JSON.stringify({ cwd: fixture.checkout, tool_name: 'Bash', tool_input: { command } });
    assertAllowed(runLauncher(REPO_ROOT, call('git status')));
    assertBlocked(
      runLauncher(REPO_ROOT, call('gh pr merge 7 --squash')),
      /--match-head-commit <head SHA>/,
    );
  });
});

describe('.claude/settings.json', () => {
  const settings = JSON.parse(readFileSync(SETTINGS, 'utf8'));

  it('registers the merge guard for Bash, Monitor and the MCP merge and file tools, failing closed', () => {
    const entry = settings.hooks.PreToolUse.find(
      (/** @type {{ hooks: { command: string }[] }} */ e) =>
        e.hooks.some((hook) => hook.command.includes('merge-guard.mjs')),
    );
    assert.equal(entry.hooks[0].onFailure, 'block');
    const matcher = new RegExp(entry.matcher);
    for (const tool of [
      'Bash',
      'Monitor',
      'mcp__github__merge_pull_request',
      'mcp__github__enable_pr_auto_merge',
      'mcp__github__push_files',
      'mcp__github__create_or_update_file',
      'mcp__plugin_github_github__delete_file',
      'mcp__files__delete_file',
      'mcp__github__update_issue_comment',
      'mcp__github__delete_issue_comment',
      'mcp__github__delete_pull_request_review_comment',
      'mcp__plugin_github_github__update_pull_request_review_comment',
      'mcp__github__minimize_comment',
      'mcp__github__dismiss_pull_request_review',
      'mcp__github__create_pull_request',
      'mcp__github__add_issue_comment',
      'mcp__github__issue_write',
      'mcp__plugin_github_github__sub_issue_write',
      'mcp__GitHub__resolve_review_thread',
      'mcp__GitHub__update_issue_comment',
      'mcp__github-enterprise__update_issue_comment',
      'mcp__github-enterprise__add_issue_comment',
      'mcp__my-github__issue_write',
      'mcp__github-enterprise__merge_pull_request',
    ]) {
      assert.match(tool, matcher);
    }
    for (const tool of [
      'BashOutput',
      'Edit',
      'mcp____push_files',
      'mcp__Claude_Docs__create',
      'mcp__files__write_file',
      'mcp__ccd_session__dismiss_task',
      'mcp__other__comment_delete',
    ]) {
      assert.doesNotMatch(tool, matcher);
    }
  });

  it('asks the founder before agents edit .claude/settings.local.json', () => {
    for (const rule of [
      'Edit(.claude/settings.local.json)',
      'Write(.claude/settings.local.json)',
    ]) {
      assert.ok(settings.permissions.ask.includes(rule), rule);
    }
  });

  it('leaves merge_pull_request to the merge guard and still denies auto-merge', () => {
    const { deny } = settings.permissions;
    assert.deepEqual(
      deny.filter((/** @type {string} */ rule) => /merge_pull_request/i.test(rule)),
      [],
    );
    assert.ok(deny.includes('mcp__github__enable_pr_auto_merge'));
  });

  it('keeps the old deny entries but the MCP merge, and adds the new ones', () => {
    const before = [
      'Bash(git push origin main)',
      'Bash(git push origin main *)',
      'Bash(git push origin HEAD:main*)',
      'Bash(git push --force)',
      'Bash(git push --force *)',
      'Bash(git push * --force)',
      'Bash(git push * --force *)',
      'Bash(git push -f)',
      'Bash(git push -f *)',
      'Bash(git push * -f)',
      'Bash(git push * -f *)',
      'Bash(gh pr merge*)',
      'Bash(gh pr review * --approve*)',
      'mcp__github__enable_pr_auto_merge',
      'Read(**/.env)',
      'Read(**/.env.*)',
    ];
    const added = [
      'Bash(gh alias*)',
      'Bash(gh auth token*)',
      'Bash(gh auth status*-t*)',
      'Bash(gh auth status*--show-token*)',
      'Bash(gh auth git-credential*)',
      'Bash(git credential*)',
      'Read(~/.config/gh/hosts.yml)',
      'Read(~/.git-credentials)',
      'Read(~/.config/gh-*/**)',
      'mcp__github__update_issue_comment',
    ];
    for (const rule of [...before, ...added]) {
      assert.ok(settings.permissions.deny.includes(rule), rule);
    }
  });
});
