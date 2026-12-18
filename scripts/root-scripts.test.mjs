// Every root script that starts turbo must opt out of its telemetry. Sending telemetry breaks
// hard limit 2 (no telemetry, `.claude/harness/regeln.md`, CLAUDE.md "Project limits"), and
// `turbo telemetry disable` only changes the config of one machine, so the opt-out lives here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const rootDir = new URL('../', import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('package.json', rootDir), 'utf8'));
const npmrc = readFileSync(new URL('.npmrc', rootDir), 'utf8');

const OPT_OUT = ['TURBO_TELEMETRY_DISABLED=1', 'DO_NOT_TRACK=1'];

/** Splits a script into its commands at `&&`, `||` and `;`. */
function commands(script) {
  return script.split(/&&|\|\||;/).map((part) => part.trim());
}

/** The env assignments written in front of a command, e.g. `A=1 B=2 turbo run x`. */
function leadingAssignments(command) {
  const assignments = [];
  for (const word of command.split(/\s+/)) {
    if (!/^[A-Z_][A-Z0-9_]*=/.test(word)) break;
    assignments.push(word);
  }
  return assignments;
}

const turboCommands = Object.entries(pkg.scripts).flatMap(([name, script]) =>
  commands(script)
    .filter((command) => /(^|\s)turbo(\s|$)/.test(command))
    .map((command) => ({ name, command })),
);

test('the root package.json has scripts that start turbo', () => {
  const names = new Set(turboCommands.map(({ name }) => name));
  for (const name of ['build', 'typecheck', 'test']) {
    assert.ok(names.has(name), `script "${name}" should run turbo`);
  }
});

test('every turbo call in a root script disables turbo telemetry', () => {
  for (const { name, command } of turboCommands) {
    const assignments = leadingAssignments(command);
    for (const optOut of OPT_OUT) {
      assert.ok(
        assignments.includes(optOut),
        `script "${name}" must set ${optOut} before turbo: ${command}`,
      );
    }
    assert.match(
      command.slice(assignments.join(' ').length).trim(),
      /^turbo\s/,
      `script "${name}" must start turbo right after the opt-out: ${command}`,
    );
  }
});

test(".npmrc turns on pnpm's shell emulator so the assignments also work on Windows", () => {
  const lines = npmrc.split(/\r?\n/).map((line) => line.trim());
  assert.ok(lines.includes('shell-emulator=true'), '.npmrc must contain shell-emulator=true');
});

test('commands() and leadingAssignments() parse script strings', () => {
  assert.deepEqual(commands('A=1 turbo run x && node y'), ['A=1 turbo run x', 'node y']);
  assert.deepEqual(leadingAssignments('A=1 B_2=x turbo run x'), ['A=1', 'B_2=x']);
  assert.deepEqual(leadingAssignments('turbo run x'), []);
});
