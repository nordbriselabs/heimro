#!/usr/bin/env node
// @ts-check
/**
 * Usage:
 *   node scripts/guard/cli.mjs guardrails [--base <ref>]
 *   node scripts/guard/cli.mjs adr [--base <ref>]
 *   node scripts/guard/cli.mjs gate [--base <ref>] [--head <ref>] [--pr <n>]
 *   node scripts/guard/cli.mjs founder-paths <branch>
 *
 * Compares HEAD with its merge base with `--base` (default `origin/main`). Without a base only
 * the whole-tree checks run (e.g. on pushes to `main`).
 *
 * `gate` prints one JSON line `{"phase", "founder", "liveSession"}` for the change from the merge
 * base of `--base` and `--head` (default `HEAD`) to `--head`: the reasons only the founder merges
 * it – scope changes in a spec included – and the changed paths that need a live session. With
 * `--pr <n>` (`--head` then the PR's head commit) it runs the merge guard's GitHub checks for
 * pull request `<n>` (ADR-0024) and prints `{"phase", "founder", "scope", "liveSession",
 * "decisions"}`: scope reasons move to `scope` only after a fully verified record of founder
 * decisions, whose links and `created_at` are in `decisions`; any failed read leaves them in
 * `founder`. It exits 0, or 2 when git fails or `<n>` is no PR number.
 *
 * `founder-paths <branch>` (also `pnpm guard:founder-paths <branch>`) fetches `main` and
 * `<branch>` from `origin` into the repository this script lives in, refuses to run if that
 * checkout's `scripts/guard/` differs from `origin/main`, and prints one JSON line
 * `{"phase", "founder", "liveSession", "branch", "head"}` for `origin/main...origin/<branch>`.
 * It exits 0 when both lists are empty, 1 with that JSON line when either is not, and 2 without
 * a JSON line on any error (guard code that fails to load, invalid branch name, failed fetch,
 * unknown branch, git failure).
 *
 * The guard modules load with `import()` inside each mode's `try`, so a module that fails to
 * load exits 2 like any other error – a static import would exit 1, which reads as a hit.
 */
import { fileURLToPath } from 'node:url';

/** `FOUNDER_PATHS_EXIT.failed`, also usable when `founder-paths.mjs` does not load. */
const FOUNDER_PATHS_FAILED = 2;
/** A pull request number as `gate --pr` takes it: digits, no leading zero. */
const PULL_NUMBER = /^[1-9]\d{0,8}$/;

const [mode, ...args] = process.argv.slice(2);
/** The checkout this script lives in: `founder-paths` checks with its rules, never a branch's. */
const OWN_CHECKOUT = fileURLToPath(new URL('../../', import.meta.url));

if (mode === 'founder-paths') {
  if (args.length !== 1) {
    console.error('Usage: cli.mjs founder-paths <branch>');
    process.exit(FOUNDER_PATHS_FAILED);
  }
  try {
    const { founderPathsExitCode, founderPathsReport } = await import('./founder-paths.mjs');
    const report = founderPathsReport({ dir: OWN_CHECKOUT, branch: args[0] });
    console.log(JSON.stringify(report));
    process.exit(founderPathsExitCode(report));
  } catch (error) {
    // Module loading, the branch-name check, git and file reads throw here, all as `Error`s.
    console.error(`founder-paths: ${/** @type {Error} */ (error).message}`);
    process.exit(FOUNDER_PATHS_FAILED);
  }
}

/** @param {string} flag */
const option = (flag) => {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
};
const base = (option('--base') ?? process.env.GUARD_BASE) || undefined;

if (mode === 'gate') {
  try {
    const { gateReport, pullRequestGateReport } = await import('./founder-paths.mjs');
    const cwd = process.cwd();
    const main = option('--base') || 'origin/main';
    const head = option('--head') || 'HEAD';
    const pr = option('--pr');
    if (pr === undefined && !args.includes('--pr')) {
      console.log(JSON.stringify(gateReport(cwd, main, head)));
      process.exit(0);
    }
    if (pr === undefined || !PULL_NUMBER.test(pr)) {
      throw new Error(`--pr needs a pull request number, not ${JSON.stringify(pr ?? '')}`);
    }
    const { createReader, specPullRequestCheck } = await import('./founder-decision.mjs');
    const report = pullRequestGateReport(cwd, {
      main,
      head,
      pullNumber: Number(pr),
      // One reader per check, like the merge guard: its caps and deadline cover all reads.
      check: (pullNumber, options) => specPullRequestCheck(pullNumber, createReader(), options),
    });
    console.log(JSON.stringify(report));
    process.exit(0);
  } catch (error) {
    // Module loading, git and file reads throw here, all as `Error`s.
    console.error(`gate: ${/** @type {Error} */ (error).message}`);
    process.exit(2);
  }
}

if (mode !== 'guardrails' && mode !== 'adr') {
  console.error('Usage: cli.mjs <guardrails|adr|gate|founder-paths> [--base <ref>]');
  process.exit(2);
}
const { runAdrGate, runGuardrails } = await import('./checks.mjs');
const checks = { guardrails: runGuardrails, adr: runAdrGate };

const { findings, base: mergeBase } = checks[mode]({ cwd: process.cwd(), base });
const inActions = process.env.GITHUB_ACTIONS === 'true';

/** @param {string} value */
const escape = (value) =>
  value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

for (const f of findings) {
  if (inActions) {
    const location = [f.file && `file=${f.file}`, f.line && `line=${f.line}`, `title=${f.rule}`]
      .filter(Boolean)
      .join(',');
    console.log(`::${f.level} ${location}::${escape(f.message)}`);
  } else {
    const where = f.file ? `${f.file}${f.line ? `:${f.line}` : ''}` : '';
    console.log(`${f.level === 'error' ? '✖' : '⚠'} [${f.rule}] ${where} ${f.message}`);
  }
}

const errors = findings.filter((f) => f.level === 'error').length;
const scope = mergeBase ? `changes since ${mergeBase.slice(0, 7)}` : 'whole tree only (no base)';
if (errors > 0) {
  console.log(`\n${mode}: ${errors} error(s) – ${scope}.`);
  if (mode === 'guardrails') {
    console.log('Fix the cause. If a rule is wrong, change scripts/guard/ in a separate PR.');
  }
  process.exit(1);
}
console.log(`${mode}: OK – ${scope}.`);
