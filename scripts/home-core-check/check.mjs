#!/usr/bin/env node
// @ts-check
/**
 * The home-core check: product rules that protect the user's stored data and the package's
 * boundaries. The shared harness guardrails do not cover them.
 *
 * Usage: node scripts/home-core-check/check.mjs [--base <ref>]
 *
 * Always: no React, React Native, Expo or UI imports in `packages/home-core` (tests included), and
 * no test code, `node:` built-ins or Drizzle's Node-only migrator in its non-test code.
 * Against the merge base of HEAD and `--base` (default `origin/main`; skipped when it is missing):
 * merged SQL migrations and Drizzle snapshots never change, `drizzle/meta/_journal.json` only
 * gets entries appended, and new or changed migrations contain no destructive statements.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedFiles, resolveBase, showFile, trackedFiles } from './git.mjs';
import {
  checkChanges,
  checkCoreImports,
  checkDrizzleJournal,
  checkMigrationStatements,
  DRIZZLE_JOURNAL,
  isCodeFile,
} from './rules.mjs';

/**
 * @param {{ cwd: string, base?: string }} options
 * @returns {{ findings: import('./rules.mjs').Finding[], base: string | null }}
 */
export function runHomeCoreCheck({ cwd, base }) {
  /** @type {import('./rules.mjs').Finding[]} */
  const findings = [];
  for (const file of trackedFiles(cwd, ['packages/home-core/src'])) {
    if (!isCodeFile(file) || !existsSync(join(cwd, file))) continue;
    findings.push(...checkCoreImports(file, readFileSync(join(cwd, file), 'utf8')));
  }
  const mergeBase = resolveBase(cwd, base);
  if (mergeBase) {
    const changes = changedFiles(cwd, mergeBase);
    findings.push(...checkChanges(changes));
    findings.push(...checkMigrationStatements(changes, (path) => showFile(cwd, 'HEAD', path)));
    findings.push(
      ...checkDrizzleJournal(
        showFile(cwd, mergeBase, DRIZZLE_JOURNAL),
        showFile(cwd, 'HEAD', DRIZZLE_JOURNAL),
      ),
    );
  }
  return { findings, base: mergeBase };
}

/** @param {string} value */
const escape = (value) =>
  value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const index = args.indexOf('--base');
  const base = (index >= 0 ? args[index + 1] : process.env.CHECK_BASE) || undefined;
  const { findings, base: mergeBase } = runHomeCoreCheck({ cwd: process.cwd(), base });
  const inActions = process.env.GITHUB_ACTIONS === 'true';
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
    console.log(`\nhome-core check: ${errors} error(s) – ${scope}.`);
    process.exit(1);
  }
  console.log(`home-core check: OK – ${scope}.`);
}
