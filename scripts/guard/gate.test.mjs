// @ts-check
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RECORD_HEADING } from './decision-record.mjs';
import {
  FOUNDER,
  PHASE,
  adrFounderGate,
  founderGateReasons,
  isFounderPath,
  needsLiveSession,
} from './gate.mjs';
import { fileAtCommit, git } from './git.mjs';

const CLI = fileURLToPath(new URL('./cli.mjs', import.meta.url));

describe('isFounderPath', () => {
  it('starts before the beta', () => {
    assert.equal(PHASE, 'before-beta');
  });

  it('matches the always-founder paths in both phases, in any letter case', () => {
    for (const path of [
      '.claude/settings.json',
      '.Claude/settings.json',
      '.Claude/hooks/merge-guard.mjs',
      'apps/heimro/.claude/x',
      'packages/home-core/.Claude/agents/a.md',
      './.claude/agents/architect.md',
      'scripts/guard/gate.mjs',
      'scripts/Guard/x.mjs',
      'scripts/project-sync/run.mjs',
      '.github/workflows/ci.yml',
      '.github/CODEOWNERS',
      'docs/specs/heimro/notes.md',
      'Docs/Specs/wallory/spec.MD.bak',
      'packages/config/prettier.json',
      'packages\\config\\prettier.json',
      'CLAUDE.md',
      'apps/heimro/CLAUDE.md',
      'apps\\heimro\\Claude.md',
      'docs/claude.md',
      'CLAUDE.local.md',
      'apps/heimro/claude.local.md',
      '.mcp.json',
      '.npmrc',
      'apps/heimro/.npmrc',
      'pnpm-workspace.yaml',
      'turbo.json',
      '.prettierignore',
      'tsconfig.json',
      'apps/heimro/tsconfig.json',
      'packages/home-core/tsconfig.build.json',
      'packages/home-core/vitest.config.ts',
      'apps/heimro/jest.config.js',
      'apps/heimro/jest.setup.ts',
      'apps/heimro/app.json',
      'apps/heimro/app.config.ts',
      'apps/heimro/App.Config.js',
      'apps/heimro/eas.json',
      'docs/adr/0000-template.md',
      'patches/zod@4.0.0.patch',
      'apps/heimro/patches/expo+1.0.0.patch',
      'Patches/x.patch',
      'patches',
    ]) {
      assert.equal(isFounderPath(path, 'before-beta'), true, `before-beta ${path}`);
      assert.equal(isFounderPath(path, 'beta'), true, `beta ${path}`);
    }
  });

  it('matches the data-critical paths from the beta on only', () => {
    for (const path of [
      'packages/home-core/drizzle/0007_x.sql',
      'packages/home-core/drizzle/meta/_journal.json',
      'packages/home-core/src/backup/zip.ts',
      'apps/heimro/services/backup/run.ts',
      'docs/adr/0016-x.md',
      'Docs/ADR/README.md',
    ]) {
      assert.equal(isFounderPath(path, 'before-beta'), false, `before-beta ${path}`);
      assert.equal(isFounderPath(path, 'beta'), true, `beta ${path}`);
    }
  });

  it('matches a .claude or founder folder as the last segment too, such as a link', () => {
    for (const path of [
      '.claude',
      '.Claude',
      'apps/heimro/.claude',
      'packages/home-core/.Claude',
      'scripts/guard',
      'scripts/project-sync',
      '.github',
      'docs/specs',
      'packages/config',
    ]) {
      assert.equal(isFounderPath(path, 'before-beta'), true, `before-beta ${path}`);
      assert.equal(isFounderPath(path, 'beta'), true, `beta ${path}`);
    }
    for (const path of ['docs/adr', 'packages/home-core/drizzle', 'apps/heimro/services/backup']) {
      assert.equal(isFounderPath(path, 'before-beta'), false, `before-beta ${path}`);
      assert.equal(isFounderPath(path, 'beta'), true, `beta ${path}`);
    }
  });

  it('leaves a spec.md or README.md one folder below docs/specs/ to the content check', () => {
    for (const path of [
      'docs/specs/heimro/spec.md',
      'docs/specs/heimro/README.md',
      'Docs/Specs/Wallory/SPEC.md',
      'docs/specs/new-product/readme.md',
    ]) {
      assert.equal(isFounderPath(path, 'before-beta'), false, `before-beta ${path}`);
      assert.equal(isFounderPath(path, 'beta'), false, `beta ${path}`);
    }
  });

  it('keeps every other file under docs/specs/ and every other depth with the founder', () => {
    for (const path of [
      'docs/specs/README.md',
      'docs/specs/spec.md',
      'docs/specs/heimro/a/spec.md',
      'docs/specs/heimro/screens.md',
      'docs/specs/heimro/spec.md/x',
      'docs/specs/heimro',
      'docs/specs/.claude/spec.md',
      'docs/specs/patches/README.md',
    ]) {
      assert.equal(isFounderPath(path, 'before-beta'), true, `before-beta ${path}`);
      assert.equal(isFounderPath(path, 'beta'), true, `beta ${path}`);
    }
  });

  it('throws on an unknown phase, such as an array index from filter', () => {
    for (const phase of [0, 1, 'later', null]) {
      assert.throws(() => isFounderPath('a.ts', /** @type {any} */ (phase)), TypeError);
    }
    assert.throws(() => ['a.ts'].filter(/** @type {any} */ (isFounderPath)), TypeError);
  });

  it('defaults to the current phase', () => {
    assert.equal(isFounderPath('docs/adr/0016-x.md'), false);
    assert.equal(isFounderPath('docs/specs/a.md'), true);
  });

  it('does not match near-misses in either phase', () => {
    for (const path of [
      'apps/heimro/app/index.tsx',
      'packages/home-core/src/schema/room.ts',
      'docs/architecture.md',
      'package.json',
      'pnpm-lock.yaml',
      'docs/CLAUDE.md.bak',
      'docs/CLAUDE.local.md.bak',
      'docs/claude-notes/x.md',
      'docs/adr-notes.md',
      'packages/home-core/drizzle.config.ts',
      'packages/home-core/src/drizzle.ts',
      'apps/heimro/.claude-notes.md',
      'docs/patches.md',
      'apps/heimro/src/patches-list.ts',
      'scripts/guardian/x.mjs',
      'apps/heimro/src/app.json',
      'apps/heimro/tsconfig.json.bak',
      'apps/heimro/my-jest.setup.ts',
    ]) {
      assert.equal(isFounderPath(path, 'before-beta'), false, `before-beta ${path}`);
      assert.equal(isFounderPath(path, 'beta'), false, `beta ${path}`);
    }
  });
});

/** The app folder after the rename of ADR-0023. */
const APP_FOLDER = 'apps/heimro';
/** Its name before the rename: no longer gated since ADR-0023, step 6. */
const OLD_APP_FOLDER = 'apps/wallory';

describe('isFounderPath for the app folder after the rename (ADR-0023)', () => {
  it('matches every always-founder path of the app', () => {
    for (const file of [
      'app.json',
      'app.config.ts',
      'App.Config.js',
      'eas.json',
      'CLAUDE.md',
      'CLAUDE.local.md',
      '.npmrc',
      'tsconfig.json',
      'jest.config.js',
      'jest.setup.ts',
      'patches/expo+1.0.0.patch',
      '.claude/settings.json',
      '.claude',
    ]) {
      const path = `${APP_FOLDER}/${file}`;
      assert.equal(isFounderPath(path, 'before-beta'), true, `before-beta ${path}`);
      assert.equal(isFounderPath(path, 'beta'), true, `beta ${path}`);
    }
  });

  it('matches the backup service of the app from the beta on', () => {
    for (const path of [`${APP_FOLDER}/services/backup/run.ts`, `${APP_FOLDER}/services/backup`]) {
      assert.equal(isFounderPath(path, 'before-beta'), false, `before-beta ${path}`);
      assert.equal(isFounderPath(path, 'beta'), true, `beta ${path}`);
    }
  });

  it('does not match near-misses in the app folder, nor other app folders', () => {
    for (const path of [
      `${APP_FOLDER}/app/index.tsx`,
      `${APP_FOLDER}/src/app.json`,
      `${APP_FOLDER}/src/app.config.ts`,
      `${APP_FOLDER}/eas.json.bak`,
      `${APP_FOLDER}/services/backup-notes.md`,
      'apps/other/app.json',
      'apps/heimro-old/eas.json',
    ]) {
      assert.equal(isFounderPath(path, 'before-beta'), false, `before-beta ${path}`);
      assert.equal(isFounderPath(path, 'beta'), false, `beta ${path}`);
    }
  });

  it('no longer gates the app identity and backup paths under the old folder name', () => {
    for (const path of [
      `${OLD_APP_FOLDER}/app.json`,
      `${OLD_APP_FOLDER}/app.config.ts`,
      `${OLD_APP_FOLDER}/eas.json`,
      `${OLD_APP_FOLDER}/services/backup/run.ts`,
      `${OLD_APP_FOLDER}/services/backup`,
    ]) {
      assert.equal(isFounderPath(path, 'before-beta'), false, `before-beta ${path}`);
      assert.equal(isFounderPath(path, 'beta'), false, `beta ${path}`);
    }
  });
});

describe('.github/CODEOWNERS and the gate', () => {
  const codeowners = readFileSync(
    fileURLToPath(new URL('../../.github/CODEOWNERS', import.meta.url)),
    'utf8',
  );
  /** The rules of CODEOWNERS, without comments and blank lines. */
  const rules = codeowners
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => line.split(/\s+/));
  /** The path patterns that have an owner. */
  const patterns = rules.filter((rule) => rule.length > 1).map(([pattern]) => pattern);
  /** The path patterns without an owner: a later match that takes the owner away. */
  const ownerless = rules.filter((rule) => rule.length === 1).map(([pattern]) => pattern);

  /**
   * A repository path that the CODEOWNERS pattern covers: `*` filled in, a folder given a file.
   * @param {string} pattern
   */
  const samplePath = (pattern) => {
    const path = pattern.replace(/^\//, '').replaceAll('*', 'x');
    return path.endsWith('/') ? `${path}x` : path;
  };

  it('lists only paths that the gate treats as founder paths in the current phase', () => {
    assert.ok(patterns.length > 0, 'CODEOWNERS has patterns');
    for (const pattern of patterns) {
      assert.equal(isFounderPath(samplePath(pattern)), true, pattern);
    }
  });

  it('takes the owner only from the spec files the gate checks by content (ADR-0024)', () => {
    assert.deepEqual(ownerless, ['/docs/specs/*/spec.md', '/docs/specs/*/README.md']);
    const specs = rules.findIndex(([pattern]) => pattern === '/docs/specs/');
    for (const pattern of ownerless) {
      assert.ok(rules.findIndex(([p]) => p === pattern) > specs, `${pattern} after /docs/specs/`);
      assert.equal(isFounderPath(samplePath(pattern)), false, pattern);
      assert.equal(founderGateReasons([samplePath(pattern)], versions('a\n', 'b\n')).length, 1);
    }
    // The last match wins: the founder segments come back after the owner-less lines.
    const last = Math.max(...ownerless.map((pattern) => rules.findIndex(([p]) => p === pattern)));
    const after = rules.slice(last + 1).map(([pattern]) => pattern);
    for (const pattern of ['.claude/', '.claude', 'patches/']) {
      assert.ok(after.includes(pattern), `${pattern} after the owner-less lines`);
    }
    for (const path of ['docs/specs/.claude/spec.md', 'docs/specs/patches/README.md']) {
      assert.equal(isFounderPath(path), true, path);
    }
  });

  it('lists the app identity paths under apps/heimro/ only', () => {
    const appPatterns = patterns.filter((pattern) => pattern.startsWith('/apps/'));
    assert.deepEqual(appPatterns.sort(), [
      `/${APP_FOLDER}/app.config.*`,
      `/${APP_FOLDER}/app.json`,
      `/${APP_FOLDER}/eas.json`,
    ]);
  });
});

describe('needsLiveSession', () => {
  it('is true for the agent rules only', () => {
    for (const path of [
      '.claude/skills/x/SKILL.md',
      'apps/heimro/.Claude/settings.json',
      '.claude',
      'CLAUDE.md',
      'CLAUDE.local.md',
      'docs/CLAUDE.md',
      'apps/heimro/src/CLAUDE.md',
      'scripts/guard/gate.mjs',
      'scripts/guard',
      'scripts/project-sync/sync.mjs',
      '.github/CODEOWNERS',
      '.github/workflows/ci.yml',
      '.mcp.json',
      '.npmrc',
      'apps/heimro/.npmrc',
      'pnpm-workspace.yaml',
      'patches/zod@4.0.0.patch',
      'apps/heimro/patches/x.patch',
    ]) {
      assert.equal(needsLiveSession(path), true, path);
    }
  });

  it('is false for quality gates and app identity: founder-gated, prepared unattended', () => {
    for (const path of [
      'turbo.json',
      '.prettierignore',
      'tsconfig.json',
      'apps/heimro/tsconfig.json',
      'packages/home-core/vitest.config.ts',
      'apps/heimro/jest.config.js',
      'apps/heimro/jest.setup.ts',
      'packages/config/prettier.json',
      'apps/heimro/app.json',
      'apps/heimro/app.config.ts',
      'apps/heimro/eas.json',
      'docs/adr/0000-template.md',
    ]) {
      assert.equal(isFounderPath(path), true, path);
      assert.equal(needsLiveSession(path), false, path);
    }
  });

  it('is false for the spec, the data-critical paths and a local CLAUDE.md', () => {
    for (const path of [
      'packages/home-core/CLAUDE.md',
      'apps/heimro/CLAUDE.md',
      'apps/heimro/CLAUDE.local.md',
      'docs/specs/heimro/spec.md',
      'docs/adr/0016-x.md',
      'packages/home-core/drizzle/0007.sql',
      'packages/home-core/src/backup/zip.ts',
      'apps/heimro/services/backup/run.ts',
      'apps/heimro/app/index.tsx',
    ]) {
      assert.equal(needsLiveSession(path), false, path);
    }
  });
});

describe('adrFounderGate', () => {
  it('reads the classification line', () => {
    assert.equal(adrFounderGate('# ADR\n\n- **Founder gate:** no\n'), 'no');
    assert.equal(adrFounderGate('- **Founder gate:** yes – supersedes ADR-0011'), 'yes');
    assert.equal(adrFounderGate('- **founder gate:** YES'), 'yes');
  });

  it('treats everything else as missing', () => {
    assert.equal(adrFounderGate('**Founder gate**: no'), 'missing');
    assert.equal(adrFounderGate('- **Founder gate:** maybe'), 'missing');
    assert.equal(adrFounderGate('- **Founder gate:** nope'), 'missing');
    assert.equal(adrFounderGate('# ADR\n\n- **Status:** Proposed\n'), 'missing');
    assert.equal(adrFounderGate(''), 'missing');
  });

  it('counts no only when it stands alone, so an unedited template line fails closed', () => {
    assert.equal(adrFounderGate('- **Founder gate:** no | yes – <reason>\n'), 'missing');
    assert.equal(adrFounderGate('- **Founder gate:** no, but see ADR-0012\n'), 'missing');
    assert.equal(adrFounderGate('- **Founder gate:** No  \r\n- **Status:** Proposed'), 'no');
    const template = '- **Founder gate:** no | yes – <reason>\n- **Founder gate:** no\n';
    assert.equal(adrFounderGate(template), 'missing', 'the first Founder gate line decides');
  });
});

/**
 * @param {string | null} before
 * @param {string | null} after
 */
const versions = (before, after) => () => ({ before, after });
const noRead = () => assert.fail('no read expected');

describe('founderGateReasons', () => {
  it('does not gate an ordinary file', () => {
    assert.deepEqual(founderGateReasons(['apps/heimro/app/index.tsx'], noRead), []);
    assert.deepEqual(founderGateReasons([], noRead), []);
  });

  it('gates a founder path with one reason naming it', () => {
    const reasons = founderGateReasons(['docs/specs/heimro/notes.md'], noRead);
    assert.equal(reasons.length, 1);
    assert.match(reasons[0], /docs\/specs\/heimro\/notes\.md/);
  });

  it('gives one reason per gated file', () => {
    const reasons = founderGateReasons(['.claude/x', 'apps/a.ts', 'turbo.json'], noRead);
    assert.equal(reasons.length, 2);
  });

  it('gates a package.json whose scripts or jest settings change', () => {
    const was = JSON.stringify({ scripts: { test: 'vitest' }, dependencies: { a: '1' } });
    const scripts = JSON.stringify({ scripts: { test: 'true' }, dependencies: { a: '1' } });
    const jest = JSON.stringify({ scripts: { test: 'vitest' }, jest: { x: 1 } });
    for (const after of [scripts, jest, '{}']) {
      const reasons = founderGateReasons(['apps/a/package.json'], versions(was, after));
      assert.equal(reasons.length, 1, after);
      assert.match(reasons[0], /apps\/a\/package\.json/);
    }
  });

  it('gates a package.json whose keys other than the dependencies and the version change', () => {
    const was = JSON.stringify({ name: 'a', scripts: { a: '1' }, dependencies: {} });
    for (const other of [
      { name: 'b' },
      { pnpm: { overrides: { x: '1' } } },
      { pnpm: { patchedDependencies: { x: 'patches/x.patch' } } },
      { type: 'module' },
      { engines: { node: '>=20' } },
      { packageManager: 'pnpm@9.0.0' },
      { exports: './x.js' },
    ]) {
      const after = JSON.stringify({ ...JSON.parse(was), ...other });
      const reasons = founderGateReasons(['apps/a/package.json'], versions(was, after));
      assert.equal(reasons.length, 1, after);
      assert.match(reasons[0], /apps\/a\/package\.json changes .*other than the dependencies/);
      assert.match(reasons[0], new RegExp(Object.keys(other)[0]));
    }
    const removed = founderGateReasons(['package.json'], versions(was, '{"scripts":{"a":"1"}}'));
    assert.match(removed[0], /\(name\)/);
  });

  it('lets changes of the dependencies and the version through', () => {
    const was = JSON.stringify({ scripts: { a: '1', b: '2' }, dependencies: {} });
    for (const after of [
      JSON.stringify({ scripts: { a: '1', b: '2' }, dependencies: { x: '1' } }),
      JSON.stringify({ dependencies: {}, scripts: { b: '2', a: '1' } }),
      JSON.stringify({
        scripts: { a: '1', b: '2' },
        version: '1.2.0',
        devDependencies: { y: '2' },
        peerDependencies: { z: '3' },
        optionalDependencies: { w: '4' },
      }),
    ]) {
      assert.deepEqual(founderGateReasons(['package.json'], versions(was, after)), [], after);
    }
    assert.deepEqual(founderGateReasons(['package.json'], versions('{}', '{"version":"1"}')), []);
  });

  it('gates a package.json that is unreadable, not an object, or removed with scripts', () => {
    const good = '{"scripts":{"a":"1"}}';
    assert.equal(founderGateReasons(['package.json'], versions(good, '{')).length, 1);
    assert.equal(founderGateReasons(['package.json'], versions('{', good)).length, 1);
    assert.equal(founderGateReasons(['package.json'], versions(good, '[]')).length, 1);
    assert.equal(founderGateReasons(['package.json'], versions(good, 'null')).length, 1);
    assert.equal(founderGateReasons(['package.json'], versions(good, null)).length, 1);
    assert.equal(founderGateReasons(['package.json'], versions(null, good)).length, 1);
    assert.equal(founderGateReasons(['package.json'], versions(null, '{"name":"a"}')).length, 1);
    const dependenciesOnly = '{"dependencies":{"a":"1"}}';
    assert.deepEqual(founderGateReasons(['package.json'], versions(null, dependenciesOnly)), []);
    assert.match(
      founderGateReasons(['package.json'], versions(good, '{'))[0],
      /package\.json is not readable as JSON/,
    );
  });

  it('lets an ADR through before the beta only when it says no', () => {
    const adr = (/** @type {string | null} */ after) =>
      founderGateReasons(['docs/adr/0016-x.md'], versions(null, after));
    assert.deepEqual(adr('- **Founder gate:** no\n'), []);
    for (const after of ['- **Founder gate:** yes – reason\n', '# no line\n', '', null]) {
      const reasons = adr(after);
      assert.equal(reasons.length, 1, String(after));
      assert.match(reasons[0], /docs\/adr\/0016-x\.md/);
    }
  });

  it('gates every change to an ADR that exists at the merge base, whatever its line says', () => {
    const existing = '# ADR-0012\n\n- **Status:** Accepted\n';
    for (const after of [
      `${existing}- **Founder gate:** no\n`,
      `${existing}- **Founder gate:** yes – x\n`,
      `${existing}More.\n`,
    ]) {
      const reasons = founderGateReasons(['docs/adr/0012-x.md'], versions(existing, after));
      assert.deepEqual(reasons, ['docs/adr/0012-x.md changes an existing ADR'], after);
    }
    const proposed = '- **Status:** Proposed\n- **Founder gate:** no\n';
    assert.deepEqual(founderGateReasons(['docs/adr/0016-x.md'], versions(proposed, proposed)), [
      'docs/adr/0016-x.md changes an existing ADR',
    ]);
    assert.deepEqual(founderGateReasons(['docs/adr/0001-x.md'], versions(existing, null)), [
      'docs/adr/0001-x.md is deleted',
    ]);
  });

  it('does not classify the README and the template as ADRs', () => {
    assert.deepEqual(founderGateReasons(['docs/adr/README.md'], noRead), []);
    assert.equal(founderGateReasons(['docs/adr/0000-template.md'], noRead).length, 1);
  });

  it('gates every ADR from the beta on without reading it', () => {
    assert.equal(founderGateReasons(['docs/adr/0016-x.md'], noRead, 'beta').length, 1);
    assert.equal(founderGateReasons(['docs/adr/README.md'], noRead, 'beta').length, 1);
  });
});

/** @type {string[]} */
const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/** @param {string} cwd @param {Record<string, string | null>} changes */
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

/** A checkout with a local bare `origin` whose `main` has one commit. */
function checkout() {
  const root = mkdtempSync(join(tmpdir(), 'gate-test-'));
  roots.push(root);
  const origin = join(root, 'origin.git');
  mkdirSync(origin);
  git(origin, ['init', '-q', '--bare', '-b', 'main']);
  const dir = join(root, 'work');
  mkdirSync(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.name', 'Tester']);
  git(dir, ['config', 'user.email', 'tester@example.com']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  git(dir, ['remote', 'add', 'origin', origin]);
  const initial = commit(dir, { 'apps/a.ts': 'a\n', 'package.json': '{"scripts":{"a":"1"}}\n' });
  git(dir, ['push', '-q', 'origin', 'main']);
  return { dir, initial };
}

describe('fileAtCommit', () => {
  it('reads a file, tells an absent one from a failure', () => {
    const { dir, initial } = checkout();
    assert.equal(fileAtCommit(dir, initial, 'apps/a.ts'), 'a\n');
    assert.equal(fileAtCommit(dir, initial, 'apps/missing.ts'), null);
    assert.equal(fileAtCommit(dir, initial, 'missing-dir/x.ts'), null);
    assert.equal(fileAtCommit(dir, initial, 'apps'), null);
    assert.equal(fileAtCommit(dir, initial, 'package.json'), '{"scripts":{"a":"1"}}\n');
    assert.equal(fileAtCommit(join(dir, 'apps'), initial, 'apps/a.ts'), 'a\n');
    const french = { ...process.env, LC_ALL: 'fr_FR.UTF-8', LANGUAGE: 'fr' };
    const saved = process.env;
    process.env = french;
    try {
      assert.equal(fileAtCommit(dir, initial, 'apps/missing.ts'), null);
    } finally {
      process.env = saved;
    }
    assert.throws(() => fileAtCommit(dir, 'f'.repeat(40), 'apps/a.ts'));
    assert.throws(() => fileAtCommit(dir, 'no-such-ref', 'apps/a.ts'));
    assert.throws(() => fileAtCommit(join(dir, 'nowhere'), initial, 'apps/a.ts'));
  });
});

/**
 * @param {string} cwd
 * @param {string[]} [args]
 */
function runGate(cwd, args = []) {
  try {
    const stdout = execFileSync('node', [CLI, 'gate', ...args], { cwd, encoding: 'utf8' });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const e = /** @type {{ status: number, stdout: string, stderr: string }} */ (error);
    return { status: e.status, stdout: e.stdout, stderr: e.stderr };
  }
}

describe('cli gate', () => {
  it('reports founder reasons and live-session paths of a branch', () => {
    const { dir } = checkout();
    git(dir, ['checkout', '-q', '-b', 'feature']);
    commit(dir, {
      'docs/specs/a.md': 'spec\n',
      '.claude/x': 'x\n',
      'apps/b.ts': 'b\n',
      'package.json': '{"scripts":{"a":"2"}}\n',
    });
    const result = runGate(dir);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim().split('\n').length, 1);
    const report = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(report), ['phase', 'founder', 'liveSession']);
    assert.equal(report.phase, 'before-beta');
    assert.equal(report.founder.length, 3);
    assert.match(report.founder.join('\n'), /docs\/specs\/a\.md/);
    assert.match(report.founder.join('\n'), /\.claude\/x/);
    assert.match(report.founder.join('\n'), /package\.json/);
    assert.deepEqual(report.liveSession, ['.claude/x']);
  });

  it('reports empty lists for a clean branch, and takes --base and --head', () => {
    const { dir, initial } = checkout();
    git(dir, ['checkout', '-q', '-b', 'feature']);
    commit(dir, { 'apps/b.ts': 'b\n' });
    const clean = runGate(dir);
    assert.deepEqual(JSON.parse(clean.stdout), {
      phase: 'before-beta',
      founder: [],
      liveSession: [],
    });
    commit(dir, { '.github/x.yml': 'x\n' });
    const head = git(dir, ['rev-parse', 'HEAD']).trim();
    const second = runGate(dir, ['--base', initial, '--head', head]);
    assert.equal(JSON.parse(second.stdout).founder.length, 1);
    const first = runGate(dir, ['--base', 'origin/main', '--head', 'HEAD~1']);
    assert.deepEqual(JSON.parse(first.stdout).founder, []);
  });

  it('reads a deleted package.json from the merge base', () => {
    const { dir } = checkout();
    git(dir, ['checkout', '-q', '-b', 'feature']);
    commit(dir, { 'package.json': null });
    assert.equal(JSON.parse(runGate(dir).stdout).founder.length, 1);
  });

  it('exits 2 with a message when git fails', () => {
    const { dir } = checkout();
    const result = runGate(dir, ['--base', 'no-such-ref']);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /gate:/);
  });
});

describe('cli gate --pr (ADR-0024)', () => {
  const SPEC = 'docs/specs/heimro/spec.md';
  const BEFORE = '# Spec\n\n## Decisions\n\nA.\n\n## Core flows\n\nAdd a room.\n';
  const REPO = 'repos/nordbriselabs/home-platform';
  const DECISION_URL = 'https://github.com/nordbriselabs/home-platform/issues/5#issuecomment-101';
  const DECISION = {
    id: 101,
    html_url: DECISION_URL,
    issue_url: 'https://api.github.com/repos/nordbriselabs/home-platform/issues/5',
    user: { id: FOUNDER.id, login: FOUNDER.login, type: 'User' },
    performed_via_github_app: null,
    created_at: '2026-12-05T10:00:00Z',
    updated_at: '2026-12-05T10:00:00Z',
    body: 'Entscheidung: B statt A.',
  };
  /** @param {string} endpoint */
  const page = (endpoint) => `${endpoint}?per_page=100&page=1`;

  /**
   * A checkout whose feature branch changes the spec to `after`, and a fake `gh` first on `PATH`
   * that answers `gh api … <endpoint>` from `answers(head)` and fails every other call.
   * @param {string} after
   * @param {(head: string) => Record<string, unknown>} answers
   * @param {Record<string, string>} [extra] more files the branch changes
   */
  function prSetup(after, answers, extra = {}) {
    const { dir } = checkout();
    commit(dir, { [SPEC]: BEFORE });
    git(dir, ['push', '-q', 'origin', 'main']);
    git(dir, ['fetch', '-q', 'origin']);
    git(dir, ['checkout', '-q', '-b', 'feature']);
    const head = commit(dir, { [SPEC]: after, ...extra });
    const bin = join(dir, '..', 'bin');
    mkdirSync(bin);
    const answersFile = join(dir, '..', 'answers.json');
    writeFileSync(answersFile, JSON.stringify(answers(head)));
    const fakeGh = [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      'const answers = JSON.parse(fs.readFileSync(process.env.FAKE_GH_ANSWERS, "utf8"));',
      'const endpoint = process.argv.at(-1);',
      'if (endpoint in answers) { process.stdout.write(JSON.stringify(answers[endpoint])); }',
      'else { process.stderr.write("gh: Not Found (HTTP 404)\\n"); process.exit(1); }',
      '',
    ].join('\n');
    writeFileSync(join(bin, 'gh'), fakeGh, { mode: 0o755 });
    const env = {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
      FAKE_GH_ANSWERS: answersFile,
    };
    /** @param {string[]} args */
    const run = (args) => {
      try {
        const stdout = execFileSync('node', [CLI, 'gate', ...args], {
          cwd: dir,
          encoding: 'utf8',
          env,
        });
        return { status: 0, stdout, stderr: '' };
      } catch (error) {
        const e = /** @type {{ status: number, stdout: string, stderr: string }} */ (error);
        return { status: e.status, stdout: e.stdout, stderr: e.stderr };
      }
    };
    return { run, head };
  }

  /**
   * What GitHub answers for PR 12 at `head` that closes issue 5 and records `DECISION`.
   * @param {string} head
   */
  const verified = (head) => ({
    [`${REPO}/pulls/12`]: {
      title: 'docs(wallory): record the decision',
      body: `Closes #5\n\n${RECORD_HEADING}\n\n- ${DECISION_URL}\n`,
      commits: 1,
      head: { sha: head },
    },
    [page(`${REPO}/pulls/12/commits`)]: [{ commit: { message: 'docs: decision' } }],
    [page(`${REPO}/issues/12/timeline`)]: [],
    [`${REPO}/issues/5`]: { state: 'open', labels: [] },
    [`${REPO}/issues/comments/101`]: DECISION,
    [page(`${REPO}/issues/12/comments`)]: [],
    [page(`${REPO}/issues/5/comments`)]: [DECISION],
    [page(`${REPO}/pulls/12/reviews`)]: [],
    [page(`${REPO}/pulls/12/comments`)]: [],
  });
  const scope = BEFORE.replace('A.', 'B.');
  const scopeReason = `${SPEC} changes the scope section "## Decisions"`;

  it('keeps scope reasons in founder without --pr', () => {
    const { run } = prSetup(scope, verified);
    const report = JSON.parse(run([]).stdout);
    assert.deepEqual(report, { phase: 'before-beta', founder: [scopeReason], liveSession: [] });
  });

  it('moves scope reasons to scope with --pr and a verified record, with its links', () => {
    const { run } = prSetup(scope, verified);
    const result = run(['--pr', '12']);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      phase: 'before-beta',
      founder: [],
      scope: [scopeReason],
      liveSession: [],
      decisions: [{ url: DECISION_URL, createdAt: '2026-12-05T10:00:00Z' }],
    });
  });

  it('keeps scope reasons in founder with --pr when the check fails', () => {
    const failing = (/** @type {string} */ head) => {
      const answers = verified(head);
      delete answers[page(`${REPO}/pulls/12/reviews`)];
      return answers;
    };
    const { run } = prSetup(scope, failing);
    const report = JSON.parse(run(['--pr', '12']).stdout);
    assert.deepEqual(report.scope, []);
    assert.deepEqual(report.decisions, []);
    assert.equal(report.founder.length, 2);
    assert.equal(report.founder[0], scopeReason);
    assert.match(report.founder[1], /^PR #12: the guard could not read it on GitHub .*HTTP 404/);
  });

  it('keeps scope reasons in founder when GitHub reports another head', () => {
    const { run } = prSetup(scope, () => verified('f'.repeat(40)));
    const report = JSON.parse(run(['--pr', '12']).stdout);
    assert.match(report.founder[1], /^PR #12: GitHub reports head f{40}, not [0-9a-f]{40}/);
  });

  it('reports an idea issue of a team-only spec PR, and nothing for a clean one', () => {
    const elaboration = BEFORE.replace('Add a room.', 'Add a room, then a photo.');
    const idea = (/** @type {string} */ head) => ({
      ...verified(head),
      [`${REPO}/issues/5`]: { state: 'open', labels: [{ name: 'idea' }] },
    });
    const flagged = JSON.parse(prSetup(elaboration, idea).run(['--pr', '12']).stdout);
    assert.deepEqual(flagged.founder, ['PR #12: it refers to the `idea` issue #5']);
    const clean = JSON.parse(prSetup(elaboration, verified).run(['--pr', '12']).stdout);
    assert.deepEqual(clean, {
      phase: 'before-beta',
      founder: [],
      scope: [],
      liveSession: [],
      decisions: [],
    });
  });

  it('reads nothing next to a founder finding, or for a PR outside docs/specs/', () => {
    const none = () => ({});
    const founder = prSetup(scope, none, { '.github/x.yml': 'x\n' }).run(['--pr', '12']);
    assert.deepEqual(JSON.parse(founder.stdout).founder, [
      '.github/x.yml is a founder path',
      scopeReason,
    ]);
    const outside = prSetup(BEFORE, none, { 'apps/b.ts': 'b\n' }).run(['--pr', '12']);
    assert.deepEqual(JSON.parse(outside.stdout).founder, []);
  });

  it('exits 2 for --pr without a pull request number', () => {
    const { run } = prSetup(scope, verified);
    for (const args of [['--pr'], ['--pr', '0'], ['--pr', '12a'], ['--pr', '--head']]) {
      const result = run(args);
      assert.equal(result.status, 2, args.join(' '));
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /^gate: --pr needs a pull request number/);
    }
  });
});
