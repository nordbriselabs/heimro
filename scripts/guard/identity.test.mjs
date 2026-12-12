// @ts-check
/**
 * The GitHub identity notice (`scripts/guard/identity.mjs`) and the SessionStart hook that prints
 * it (`.claude/hooks/github-identity.mjs`), run end to end with a fake `gh` first on `PATH`.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { git } from './git.mjs';
import {
  AGENT_LOGIN,
  identityNotice,
  isSessionId,
  readSessionLogin,
  writeSessionLogin,
} from './identity.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const HOOK = join(REPO_ROOT, '.claude/hooks/github-identity.mjs');
const SETTINGS = join(REPO_ROOT, '.claude/settings.json');

const ALLOW = 'GitHub identity: nordbrise-agent. Agents in this session may write to GitHub.';
const denyFor = (/** @type {string} */ who) =>
  `GitHub identity: ${who}, not nordbrise-agent. Agents in this session must not write to GitHub – no pull requests, comments, labels or pushes. Tell the founder to set up the local bot login (docs/agent-team.md → "Local sessions").`;

describe('identityNotice', () => {
  it('exports the bot login', () => {
    assert.equal(AGENT_LOGIN, 'nordbrise-agent');
  });

  it('prints nothing in cloud sessions, whatever the login', () => {
    assert.equal(identityNotice({ remote: true, login: null }), null);
    assert.equal(identityNotice({ remote: true, login: 'Waschndolos' }), null);
  });

  it('allows writing locally as the bot', () => {
    assert.equal(identityNotice({ remote: false, login: 'nordbrise-agent' }), ALLOW);
  });

  it('forbids writing locally as anyone else', () => {
    assert.equal(identityNotice({ remote: false, login: 'Waschndolos' }), denyFor('Waschndolos'));
  });

  it('forbids writing locally when the login is unknown', () => {
    assert.equal(identityNotice({ remote: false, login: null }), denyFor('unknown'));
  });
});

/** @type {string[]} */
const checkouts = [];
after(() => checkouts.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A git checkout with no commits, as a main checkout. */
function checkout() {
  const dir = mkdtempSync(join(tmpdir(), 'identity-checkout-'));
  checkouts.push(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  return dir;
}

const SESSION = '3f6a1c2e-7b4d-4e8f-9a0b-1c2d3e4f5a6b';

describe('the login stored per session', () => {
  it('accepts session ids without separators or dots only', () => {
    for (const id of [SESSION, 'abc', 'A_b-9']) assert.equal(isSessionId(id), true, id);
    const bad = ['', '..', '.', 'a/b', 'a\\b', '../x', '-x', 'a.b', 'x'.repeat(129), 1, null];
    for (const id of bad) assert.equal(isSessionId(id), false, String(id));
  });

  it('writes the login into .git/claude-identity/<session> and reads it back', () => {
    const dir = checkout();
    assert.equal(readSessionLogin(dir, SESSION), null);
    assert.equal(writeSessionLogin(dir, SESSION, 'nordbrise-agent'), true);
    const file = join(dir, '.git', 'claude-identity', SESSION);
    assert.equal(readFileSync(file, 'utf8'), 'nordbrise-agent\n');
    assert.equal(readSessionLogin(dir, SESSION), 'nordbrise-agent');
    assert.equal(writeSessionLogin(dir, SESSION, 'unknown'), true);
    assert.equal(readSessionLogin(dir, SESSION), 'unknown');
    assert.equal(readSessionLogin(dir, 'other-session'), null);
  });

  it('uses the main repository of a worktree', () => {
    const dir = checkout();
    const author = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
    git(dir, [...author, 'commit', '-q', '--allow-empty', '-m', 'x']);
    const worktree = join(dir, 'wt');
    git(dir, ['worktree', 'add', '-q', worktree]);
    assert.equal(writeSessionLogin(worktree, SESSION, 'nordbrise-agent'), true);
    assert.equal(readSessionLogin(dir, SESSION), 'nordbrise-agent');
  });

  it('refuses a bad session id or a folder without git, and never throws', () => {
    const dir = checkout();
    assert.equal(writeSessionLogin(dir, '../escape', 'nordbrise-agent'), false);
    assert.equal(readSessionLogin(dir, '../escape'), null);
    const plain = mkdtempSync(join(tmpdir(), 'identity-plain-'));
    checkouts.push(plain);
    assert.equal(writeSessionLogin(plain, SESSION, 'nordbrise-agent'), false);
    assert.equal(readSessionLogin(plain, SESSION), null);
    mkdirSync(join(dir, '.git', 'claude-identity', SESSION), { recursive: true });
    assert.equal(readSessionLogin(dir, SESSION), null, 'a folder in place of the file');
    assert.equal(writeSessionLogin(dir, SESSION, 'nordbrise-agent'), false);
  });
});

describe('github-identity hook', () => {
  /** @type {string} */
  let root;
  /** @type {string} */
  let bin;
  before(() => {
    root = mkdtempSync(join(tmpdir(), 'identity-'));
    bin = join(root, 'bin');
    mkdirSync(bin);
    const script = [
      '#!/usr/bin/env node',
      "if (process.env.FAKE_GH_FAIL) { process.stderr.write('not logged in\\n'); process.exit(1); }",
      "if (process.env.GH_PROMPT_DISABLED !== '1') process.exit(3);",
      "if (process.argv.slice(2).join(' ') !== 'api user --jq .login') process.exit(4);",
      'process.stdout.write(`${process.env.FAKE_GH_LOGIN}\\n`);',
    ].join('\n');
    writeFileSync(join(bin, 'gh'), `${script}\n`);
    chmodSync(join(bin, 'gh'), 0o755);
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  /**
   * @param {Record<string, string>} extra
   * @param {string} [input] the hook input on stdin
   */
  function runHook(extra, input = '') {
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...extra };
    delete env.CLAUDE_CODE_REMOTE;
    if (extra.CLAUDE_CODE_REMOTE) env.CLAUDE_CODE_REMOTE = extra.CLAUDE_CODE_REMOTE;
    return spawnSync('node', [HOOK], { env, encoding: 'utf8', input });
  }

  /**
   * Runs the hook for SESSION in a fresh checkout and returns the stored login, or null.
   * @param {Record<string, string>} extra
   * @param {string} [input]
   */
  function storedLogin(extra, input = JSON.stringify({ session_id: SESSION, source: 'startup' })) {
    const dir = checkout();
    const run = runHook({ ...extra, CLAUDE_PROJECT_DIR: dir }, input);
    assert.equal(run.status, 0, run.stderr);
    return readSessionLogin(dir, SESSION);
  }

  it('stores the login it found for the session, unknown when gh fails', () => {
    assert.equal(storedLogin({ FAKE_GH_LOGIN: 'nordbrise-agent' }), 'nordbrise-agent');
    assert.equal(storedLogin({ FAKE_GH_LOGIN: 'Waschndolos' }), 'Waschndolos');
    assert.equal(storedLogin({ FAKE_GH_FAIL: '1' }), 'unknown');
    assert.equal(storedLogin({ FAKE_GH_LOGIN: '' }), 'unknown');
  });

  it('stores nothing in a cloud session or without a usable session id', () => {
    const cloud = { FAKE_GH_LOGIN: 'nordbrise-agent', CLAUDE_CODE_REMOTE: 'true' };
    assert.equal(storedLogin(cloud), null);
    const bot = { FAKE_GH_LOGIN: 'nordbrise-agent' };
    for (const input of ['', 'not json', '[]', JSON.stringify({ session_id: '../x' })]) {
      assert.equal(storedLogin(bot, input), null, input);
    }
  });

  /** @param {string} notice */
  const output = (notice) =>
    `${JSON.stringify({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: notice },
    })}\n`;

  it('prints the allow notice for the bot login', () => {
    const run = runHook({ FAKE_GH_LOGIN: 'nordbrise-agent' });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, output(ALLOW));
  });

  it('prints the deny notice for the founder login', () => {
    const run = runHook({ FAKE_GH_LOGIN: 'Waschndolos' });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, output(denyFor('Waschndolos')));
  });

  it('prints the deny notice when gh fails', () => {
    const run = runHook({ FAKE_GH_FAIL: '1' });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, output(denyFor('unknown')));
  });

  it('prints the deny notice when gh prints no login', () => {
    const run = runHook({ FAKE_GH_LOGIN: '' });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, output(denyFor('unknown')));
  });

  it('prints the deny notice when gh is not installed', () => {
    const env = { ...process.env, PATH: '/nonexistent' };
    delete env.CLAUDE_CODE_REMOTE;
    const run = spawnSync(process.execPath, [HOOK], { env, encoding: 'utf8' });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, output(denyFor('unknown')));
  });

  it('prints nothing in a cloud session', () => {
    const run = runHook({ FAKE_GH_LOGIN: 'Waschndolos', CLAUDE_CODE_REMOTE: 'true' });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, '');
  });
});

describe('SessionStart entry in .claude/settings.json', () => {
  it('runs the hook with a 10 second timeout', () => {
    const settings = JSON.parse(readFileSync(SETTINGS, 'utf8'));
    assert.deepEqual(settings.hooks.SessionStart, [
      {
        hooks: [
          {
            type: 'command',
            command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/github-identity.mjs"',
            timeout: 10,
          },
        ],
      },
    ]);
  });
});
