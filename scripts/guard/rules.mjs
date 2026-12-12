// @ts-check
/**
 * Pure guardrail rules. `checks.mjs` feeds them with data from git; tests feed them directly.
 *
 * Changing a rule here is a change to the quality bar: it goes into its own pull request and
 * the founder reviews it.
 */
import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

/** The guard's own sources and tests contain the patterns it looks for. */
export const GUARD_DIR = 'scripts/guard/';

const CODE_FILE = /\.[cm]?[jt]sx?$/;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)__tests__\//;
const MIGRATION_FILE = /^packages\/home-core\/.+\.sql$/;
const DRIZZLE_SNAPSHOT_FILE = /^packages\/home-core\/drizzle\/meta\/[^/]+_snapshot\.json$/;
const FORBIDDEN_FILE =
  /(?:^|\/)(?:\.env(?:\.(?!example$)[^/]+)?|[^/]+\.(?:pem|p8|p12|key|jks|keystore|mobileprovision)|google-services\.json|GoogleService-Info\.plist)$/;

/** @param {string} path */
export const isCodeFile = (path) => CODE_FILE.test(path);
/** @param {string} path */
export const isTestFile = (path) => TEST_FILE.test(path);
/** @param {string} path */
export const isMigrationFile = (path) => MIGRATION_FILE.test(path);
/** @param {string} path */
export const isForbiddenFile = (path) => FORBIDDEN_FILE.test(path);
/** @param {string} path */
const isDrizzleSnapshot = (path) => DRIZZLE_SNAPSHOT_FILE.test(path);

const TEST_WEAKENING = [
  /\.(?:only|skip|skipIf|runIf)\s*\(/,
  /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/,
];
const SUPPRESSION = /@ts-(?:ignore|nocheck|expect-error)\b|eslint-disable/;
const SECRETS = [
  { pattern: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/, what: 'a private key' },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/, what: 'an AWS access key' },
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}/, what: 'a GitHub token' },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{22,}/, what: 'a GitHub token' },
  { pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/, what: 'an Anthropic API key' },
  { pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/, what: 'a Slack token' },
  { pattern: /\bAIza[0-9A-Za-z_-]{35}/, what: 'a Google API key' },
];
// A quoted specifier in every import form (group 2), or a template literal without `${` in
// `import()` and `require()` (group 3) – only those take one. Matched on source with its comments
// blanked out (`maskComments`).
const IMPORT_SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)(['"])([^'"\n]+)\1|\b(?:import|require)\s*\(\s*`((?:[^`$\n]|\$(?!\{))+)`/gm;
const FORBIDDEN_IN_CORE =
  /^(?:react|react-dom|react-native|expo)(?:\/|$)|^(?:expo-|react-native-|@expo\/|@react-native\/|@react-native-|@react-navigation\/|@shopify\/react-native)/;
/**
 * Drizzle's Expo entries. In drizzle-orm 0.45.4, `drizzle-orm/expo-sqlite` and `…/query` load
 * `expo-sqlite` and `react`, `…/migrator` loads `react`, and the types of `…/driver` and
 * `…/session` import `expo-sqlite`.
 */
const DRIZZLE_EXPO_ENTRY = /^drizzle-orm\/expo(?:[-/]|$)/;
/** home-core's test helpers. Like the test drivers they run on Node only (ADR-0011, point 3). */
const CORE_TESTING_DIR = 'packages/home-core/src/testing/';
/** home-core's public API: what it exports, the app bundles. */
const CORE_INDEX = 'packages/home-core/src/index.ts';
/**
 * The test drivers of ADR-0011 point 3 – better-sqlite3, and sql.js as the fallback – and their
 * Drizzle entries.
 */
const TEST_ONLY_PACKAGE =
  /^(?:better-sqlite3|sql\.js|drizzle-orm\/better-sqlite3|drizzle-orm\/sql-js)(?:\/|$)/;
/**
 * Drizzle's own migrator. In drizzle-orm 0.45.4 it imports `node:fs` and `node:crypto`: `tsc`
 * passes, Metro fails. Tests may use it; home-core migrates with its own runner (ADR-0011, point 4).
 */
const DRIZZLE_MIGRATOR = /^drizzle-orm\/migrator(?:\/|$)/;
/**
 * Node.js built-ins in their `node:` form, such as `node:fs` or `node:sqlite`. Metro cannot load
 * them, and `tsc` only notices because home-core sets `types: []`. Test doubles in `src/testing/`
 * use them (#134).
 */
const NODE_BUILTIN = /^node:/;
/** Drizzle's migrator for Expo, one of Drizzle's Expo entries, with or without extension. */
const DRIZZLE_EXPO_MIGRATOR = /^drizzle-orm\/expo-sqlite\/migrator(?:[./]|$)/;
/** Drizzle's Expo driver and session: no Expo code at runtime, but types from `expo-sqlite`. */
const DRIZZLE_EXPO_TYPED = /^drizzle-orm\/expo-sqlite\/(?:driver|session)(?:[./]|$)/;
/** A module path, with or without extension, that names a test file or lies in `__tests__/`. */
const TEST_MODULE = /\.(?:test|spec)(?:\.[cm]?[jt]sx?)?$|(?:^|\/)__tests__(?:\/|$)/;
/** Where a finding sends the reader instead of a Drizzle migrator. */
const OWN_RUNNER = 'home-core applies migrations with its own runner (ADR-0011, point 4).';

/** drizzle-kit's list of the migrations it generated: one entry per migration, in order. */
export const DRIZZLE_JOURNAL = 'packages/home-core/drizzle/meta/_journal.json';
/** How to recover when another PR merged a migration first (ADR-0011, point 4). */
const REGENERATE_AFTER_RACE =
  "If main got a migration while yours was open: take main's drizzle/meta/, delete your " +
  'unmerged .sql file and run pnpm --filter @nordbrise/home-core db:generate --name <name> again.';

/** File mode git records for a symbolic link. */
const SYMLINK_MODE = '120000';

/**
 * @typedef {{ level: 'error' | 'warning', rule: string, file?: string, line?: number, message: string }} Finding
 * @typedef {{ status: string, path: string, oldPath?: string }} Change
 * @typedef {{ status: string, path: string, oldMode: string, newMode: string }} ModeChange A
 *   changed file with its git modes before and after (`000000` where it does not exist)
 * @typedef {{ line: number, text: string }} AddedLine
 */

/**
 * @param {string} rule
 * @param {string | undefined} file
 * @param {string} message
 * @param {number} [line]
 * @returns {Finding}
 */
export const error = (rule, file, message, line) => ({ level: 'error', rule, file, line, message });

/**
 * @param {string} rule
 * @param {string | undefined} file
 * @param {string} message
 * @returns {Finding}
 */
export const warning = (rule, file, message) => ({ level: 'warning', rule, file, message });

/**
 * Added lines per file from `git diff -U0` output.
 * @param {string} diff
 * @returns {Map<string, AddedLine[]>}
 */
export function addedLinesByFile(diff) {
  /** @type {Map<string, AddedLine[]>} */
  const result = new Map();
  /** @type {AddedLine[] | null} */
  let current = null;
  let lineNo = 0;
  let inHeader = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = null;
      inHeader = true;
    } else if (inHeader && line.startsWith('+++ ')) {
      const target = line.slice(4);
      if (target === '/dev/null') {
        current = null;
      } else {
        const path = target.replace(/^b\//, '');
        current = result.get(path) ?? [];
        result.set(path, current);
      }
    } else if (line.startsWith('@@')) {
      inHeader = false;
      const match = /\+(\d+)/.exec(line);
      lineNo = match ? Number(match[1]) : 0;
    } else if (!inHeader && current && line.startsWith('+')) {
      current.push({ line: lineNo, text: line.slice(1) });
      lineNo += 1;
    } else if (!inHeader && line.startsWith(' ')) {
      lineNo += 1;
    }
  }
  return result;
}

/**
 * Rules on added lines: weakened tests, suppressed checks, secrets.
 * @param {Map<string, AddedLine[]>} added
 * @returns {Finding[]}
 */
export function checkAddedLines(added) {
  /** @type {Finding[]} */
  const findings = [];
  for (const [file, lines] of added) {
    const ownSource = file.startsWith(GUARD_DIR);
    for (const { line, text } of lines) {
      if (!ownSource && isTestFile(file) && TEST_WEAKENING.some((re) => re.test(text))) {
        findings.push(
          error(
            'test-weakening',
            file,
            'Focused or skipped test. Make the test pass or fix it; do not skip it.',
            line,
          ),
        );
      }
      if (!ownSource && isCodeFile(file) && SUPPRESSION.test(text)) {
        findings.push(
          error(
            'suppression',
            file,
            'Suppressed type or lint check. Fix the cause instead of silencing the checker.',
            line,
          ),
        );
      }
      const secret = SECRETS.find(({ pattern }) => pattern.test(text));
      if (secret) {
        findings.push(
          error(
            'secret',
            file,
            `Looks like ${secret.what}. Remove it and rotate it – it is leaked once pushed.`,
            line,
          ),
        );
      }
    }
  }
  return findings;
}

/**
 * @param {string} path
 * @returns {string}
 */
const stem = (path) => path.replace(/\.[cm]?[jt]sx?$/, '');

/**
 * Source files a test file most likely covers, without extension.
 * `src/a.test.ts` → `src/a`, `src/__tests__/a.test.ts` → `src/__tests__/a` and `src/a`.
 * @param {string} testPath
 * @returns {string[]}
 */
export function coveredStems(testPath) {
  const base = stem(testPath.replace(/\.(?:test|spec)(\.[cm]?[jt]sx?)$/, '$1'));
  const stems = new Set([base]);
  if (/(?:^|\/)__tests__\//.test(base)) stems.add(base.replace(/(^|\/)__tests__\//, '$1'));
  return [...stems];
}

/**
 * Rules on the list of changed files: migrations and Drizzle snapshots are append-only, tests are
 * only deleted together with the code they cover.
 * @param {Change[]} changes
 * @returns {Finding[]}
 */
export function checkChanges(changes) {
  /** @type {Finding[]} */
  const findings = [];
  const deletedStems = new Set(
    changes
      .filter((c) => c.status === 'D' && isCodeFile(c.path) && !isTestFile(c.path))
      .map((c) => stem(c.path)),
  );
  for (const change of changes) {
    const original = change.oldPath ?? change.path;
    const touchesExisting = change.status === 'M' || change.status === 'D' || change.status === 'R';
    if (touchesExisting && isMigrationFile(original)) {
      findings.push(
        error(
          'migration-changed',
          original,
          'Existing migrations are never changed, renamed or deleted. Add a new migration instead.',
        ),
      );
    }
    if (touchesExisting && isDrizzleSnapshot(original)) {
      findings.push(
        error(
          'drizzle-snapshot-changed',
          original,
          'Merged Drizzle snapshots are never changed, renamed or deleted: drizzle-kit diffs the ' +
            'next migration against them. Restore the file from main; a schema change gets a new ' +
            `migration with its own snapshot. ${REGENERATE_AFTER_RACE}`,
        ),
      );
    }
    if (change.status === 'D' && isTestFile(change.path)) {
      const coversDeletedCode = coveredStems(change.path).some((s) => deletedStems.has(s));
      if (!coversDeletedCode) {
        findings.push(
          error(
            'test-deleted',
            change.path,
            'Test file deleted while the code it covers stays. Keep the test or delete the code.',
          ),
        );
      }
    }
  }
  return findings;
}

/**
 * Rule on file modes: a change adds no symbolic link, anywhere – neither a new one nor a file that
 * becomes one. A link can stand where a founder path or a checked file is expected (`.claude`,
 * `docs/adr`) and point elsewhere, so the guards and `CODEOWNERS` would judge another file than
 * the one in use. Links that the base already has stay.
 * @param {ModeChange[]} changes
 * @returns {Finding[]}
 */
export function checkSymlinks(changes) {
  return changes
    .filter(({ oldMode, newMode }) => newMode === SYMLINK_MODE && oldMode !== SYMLINK_MODE)
    .map(({ path }) =>
      error(
        'symlink-added',
        path,
        `${path} is a new symbolic link. A link can stand where a founder path or a checked ` +
          'file is expected and point elsewhere, so the guards and CODEOWNERS would see another ' +
          'file than the one in use. Commit the file or folder itself instead of a link.',
      ),
    );
}

/**
 * The entries of a drizzle-kit journal, or null if `text` is not JSON with an `entries` list.
 * @param {string} text
 * @returns {unknown[] | null}
 */
function journalEntries(text) {
  /** @type {unknown} */
  let journal;
  try {
    journal = JSON.parse(text);
  } catch {
    // Not JSON: the caller reports it, as for a journal without entries.
    return null;
  }
  const entries =
    typeof journal === 'object' && journal !== null && 'entries' in journal
      ? journal.entries
      : null;
  return Array.isArray(entries) ? entries : null;
}

/**
 * How a finding names a journal entry: its position, plus its tag (the migration's file name).
 * @param {unknown} entry
 * @param {number} index
 */
function journalEntryName(entry, index) {
  const tag = typeof entry === 'object' && entry !== null && 'tag' in entry ? entry.tag : null;
  return typeof tag === 'string' ? `${index} ("${tag}")` : `${index}`;
}

/**
 * Rule on drizzle-kit's journal: the entries merged at the base stay unchanged and in place, new
 * ones are only appended – as drizzle-kit does on every `generate`. Without a journal at the base
 * there is nothing to protect yet.
 * @param {string | null} before the journal at the merge base, null if missing
 * @param {string | null} after the journal at HEAD, null if missing
 * @returns {Finding[]}
 */
export function checkDrizzleJournal(before, after) {
  if (before === null || before === after) return [];
  const rule = 'drizzle-journal-changed';
  const merged = journalEntries(before);
  if (merged === null) {
    return [
      warning(
        rule,
        DRIZZLE_JOURNAL,
        'The journal at the merge base is not JSON with an "entries" list, so the guard cannot ' +
          'tell which entries were merged. Check by hand that every merged migration keeps its ' +
          'entry.',
      ),
    ];
  }
  if (after === null) {
    return [
      error(
        rule,
        DRIZZLE_JOURNAL,
        'The Drizzle journal was deleted or moved, but it lists the merged migrations. ' +
          'Restore it from main.',
      ),
    ];
  }
  const current = journalEntries(after);
  if (current === null) {
    return [
      error(
        rule,
        DRIZZLE_JOURNAL,
        'The Drizzle journal is no longer JSON with an "entries" list, so its merged entries ' +
          'cannot be checked. Restore it from main and let drizzle-kit append to it.',
      ),
    ];
  }
  return merged.flatMap((entry, index) => {
    if (isDeepStrictEqual(entry, current[index])) return [];
    const what = index < current.length ? 'was changed' : 'is missing';
    return [
      error(
        rule,
        DRIZZLE_JOURNAL,
        `Merged journal entry ${journalEntryName(entry, index)} ${what}. Merged entries never ` +
          'change; drizzle-kit only appends new ones. Restore the entry from main. ' +
          REGENERATE_AFTER_RACE,
      ),
    ];
  });
}

/** @type {Record<string, string>} */
const CLOSING_QUOTE = { "'": "'", '"': '"', '`': '`', '[': ']' };

/**
 * End (exclusive) of the comment, string or quoted identifier that starts at `i`, or -1 if none
 * starts there. Unterminated ones run to the end, as SQLite reads them.
 * @param {string} sql
 * @param {number} i
 * @returns {number}
 */
function maskedEnd(sql, i) {
  const opener = sql.slice(i, i + 2);
  if (opener === '--' || opener === '/*') {
    const closer = opener === '--' ? '\n' : '*/';
    const end = sql.indexOf(closer, i + 2);
    return end === -1 ? sql.length : end + (opener === '--' ? 0 : 2);
  }
  const close = CLOSING_QUOTE[sql[i]];
  if (!close) return -1;
  let from = i + 1;
  for (;;) {
    const end = sql.indexOf(close, from);
    if (end === -1) return sql.length;
    if (close !== ']' && sql[end + 1] === close) from = end + 2;
    else return end + 1;
  }
}

/**
 * `sql` with comments, strings and quoted identifiers blanked out, so keywords inside them do
 * not count. Offsets and line breaks stay where they were.
 * @param {string} sql
 */
function maskSql(sql) {
  let out = '';
  for (let i = 0; i < sql.length;) {
    const end = maskedEnd(sql, i);
    if (end === -1) {
      out += sql[i];
      i += 1;
    } else {
      out += sql.slice(i, end).replace(/[^\n]/g, ' ');
      i = end;
    }
  }
  return out;
}

/**
 * @typedef {'DROP TABLE' | 'DROP COLUMN' | 'RENAME' | 'DELETE without WHERE' | 'NOT NULL without DEFAULT'} DestructiveKind
 */

/**
 * Statements in a migration that lose data on devices or fail on data already there, with the
 * line each one starts on. SQLite's `ALTER TABLE` takes `RENAME`, `DROP` and `ADD`, each with or
 * without `COLUMN`.
 * @param {string} sql
 * @returns {{ line: number, kind: DestructiveKind }[]}
 */
export function destructiveStatements(sql) {
  const masked = maskSql(sql);
  /** @type {{ offset: number, kind: DestructiveKind }[]} */
  const found = [];
  let start = 0;
  for (const statement of masked.split(';')) {
    if (/^\s*ALTER\s+TABLE\b/i.test(statement)) {
      const offset = start + statement.search(/\S/);
      if (/\bRENAME\b/i.test(statement)) {
        found.push({ offset, kind: 'RENAME' });
      } else if (/\bDROP\b/i.test(statement)) {
        found.push({ offset, kind: 'DROP COLUMN' });
      } else if (/\bNOT\s+NULL\b/i.test(statement) && !/\bDEFAULT\b/i.test(statement)) {
        found.push({ offset, kind: 'NOT NULL without DEFAULT' });
      }
    }
    for (const match of statement.matchAll(/\bDROP\s+TABLE\b/gi)) {
      found.push({ offset: start + match.index, kind: 'DROP TABLE' });
    }
    for (const match of statement.matchAll(/\bDELETE\s+FROM\b/gi)) {
      if (!/\bWHERE\b/i.test(statement.slice(match.index))) {
        found.push({ offset: start + match.index, kind: 'DELETE without WHERE' });
      }
    }
    start += statement.length + 1;
  }
  return found
    .sort((a, b) => a.offset - b.offset)
    .map(({ offset, kind }) => ({ line: masked.slice(0, offset).split('\n').length, kind }));
}

const CONTRACT_STEP =
  ' Schema changes are additive first: expand → migrate → contract (packages/home-core/CLAUDE.md).' +
  ' An intended contract step needs a founder decision.';

/**
 * What each destructive statement does to the data on devices, and the safe way instead.
 * @type {Record<DestructiveKind, string>}
 */
const DESTRUCTIVE_MESSAGES = {
  'DROP TABLE':
    'DROP TABLE deletes the table and its data on every device. Drop it only in a later release, ' +
    'after a migration has moved its data.' +
    CONTRACT_STEP,
  'DROP COLUMN':
    'DROP COLUMN deletes the column and its data on every device. Drop it only in a later ' +
    'release, after a migration has moved its data.' +
    CONTRACT_STEP,
  RENAME:
    'RENAME breaks whatever still uses the old name, such as backups and change_log entries ' +
    'from older app versions. Add the new name, copy the data, drop the old one in a later release.' +
    CONTRACT_STEP,
  'DELETE without WHERE':
    'DELETE without WHERE deletes every row of the table on every device. Limit it with a WHERE, ' +
    'or move the rows first.' +
    CONTRACT_STEP,
  'NOT NULL without DEFAULT':
    'A NOT NULL column without DEFAULT passes on an empty test database but fails on every ' +
    'device whose table already has rows. Make the column nullable or give it a DEFAULT.',
};

/**
 * Rule on the content of new and changed migrations: no statement that loses data on devices or
 * fails on data already there. Deleted migrations are `checkChanges`' business.
 * @param {Change[]} changes
 * @param {(path: string) => string | null} read content of a file in the change, null if missing
 * @returns {Finding[]}
 */
export function checkMigrationStatements(changes, read) {
  /** @type {Finding[]} */
  const findings = [];
  for (const change of changes) {
    if (change.status === 'D' || !isMigrationFile(change.path)) continue;
    const sql = read(change.path);
    if (sql === null) continue;
    for (const { line, kind } of destructiveStatements(sql)) {
      findings.push(error('migration-destructive', change.path, DESTRUCTIVE_MESSAGES[kind], line));
    }
  }
  return findings;
}

/**
 * End (exclusive) of the line or block comment that starts at `i` in JavaScript `source`, or -1
 * if none starts there. A line comment ends before its line break; an unterminated block comment
 * runs to the end.
 * @param {string} source
 * @param {number} i
 * @returns {number}
 */
function jsCommentEnd(source, i) {
  if (source.startsWith('//', i)) {
    const end = source.indexOf('\n', i);
    return end === -1 ? source.length : end;
  }
  if (source.startsWith('/*', i)) {
    const end = source.indexOf('*/', i + 2);
    return end === -1 ? source.length : end + 2;
  }
  return -1;
}

/**
 * End (exclusive) of the `'…'` or `"…"` string that starts at `i`. JavaScript strings cannot
 * span lines, so an unterminated one ends at the line break.
 * @param {string} source
 * @param {number} i
 * @returns {number}
 */
function quotedStringEnd(source, i) {
  for (let j = i + 1; j < source.length; j += 1) {
    if (source[j] === '\\') j += 1;
    else if (source[j] === source[i]) return j + 1;
    else if (source[j] === '\n') return j;
  }
  return source.length;
}

/**
 * End (exclusive) of the template text that starts at `i` – after an opening backtick or after
 * the `}` of a `${…}`: just after the closing backtick, or just after the next `${`.
 * @param {string} source
 * @param {number} i
 * @returns {{ end: number, opensExpression: boolean }}
 */
function templateTextEnd(source, i) {
  for (let j = i; j < source.length; j += 1) {
    if (source[j] === '\\') j += 1;
    else if (source[j] === '`') return { end: j + 1, opensExpression: false };
    else if (source.startsWith('${', j)) return { end: j + 2, opensExpression: true };
  }
  return { end: source.length, opensExpression: false };
}

/**
 * End (exclusive) of the regular expression literal that starts at `i`. A `/` inside `[…]` does
 * not end it; it cannot span lines.
 * @param {string} source
 * @param {number} i
 * @returns {number}
 */
function regexLiteralEnd(source, i) {
  let inClass = false;
  for (let j = i + 1; j < source.length; j += 1) {
    const char = source[j];
    if (char === '\n') return j;
    if (char === '\\') j += 1;
    else if (char === '[') inClass = true;
    else if (char === ']') inClass = false;
    else if (char === '/' && !inClass) return j + 1;
  }
  return source.length;
}

/** Characters after which a `/` starts a regular expression literal rather than a division. */
const BEFORE_REGEX = new Set('(,=:[!&|?{};+-*%<>~^');
/** Keywords after which a `/` starts a regular expression literal rather than a division. */
const KEYWORDS_BEFORE_REGEX = new Set(
  'await case delete do else in instanceof new of return throw typeof void yield'.split(' '),
);

/**
 * True if a `/` that does not start a comment starts a regular expression literal, judged by the
 * code before it (index `previous`, -1 at the start): the start, a character of `BEFORE_REGEX` or
 * a keyword of `KEYWORDS_BEFORE_REGEX`. Anything else – `)`, `]`, an identifier, a number, the end
 * of a string – means division.
 *
 * A wrong guess can blank code without any warning. Known misses, all in unusual code:
 * - A division taken for a regex – after a postfix `++` or `--` or TypeScript's `!` (`i++ / 2`,
 *   `a! / 2`) – is skipped up to the next `/` or the line end. If that skips the opening backtick
 *   of a template that spans lines, the template text is read as code.
 * - A regex taken for a division – right after the `)` of `if (…)`, `while (…)` or `for (…)`, or
 *   after `export default` (`if (p) /^\/*$/.test(p);`) – is read as code. A backtick in it starts
 *   a template there, so later template text is read as code.
 *
 * In text read as code, a `/*` blanks everything up to the next end of a block comment, and a
 * `//` (say inside the `[…]` of a regex) blanks the rest of its line.
 * @param {string} source
 * @param {number} previous
 */
function startsRegex(source, previous) {
  if (previous === -1 || BEFORE_REGEX.has(source[previous])) return true;
  let wordStart = previous + 1;
  while (wordStart > 0 && /[\w$]/.test(source[wordStart - 1])) wordStart -= 1;
  return KEYWORDS_BEFORE_REGEX.has(source.slice(wordStart, previous + 1));
}

/**
 * `source` (JavaScript or TypeScript) with its comments blanked out, so module names mentioned in
 * comments do not count as imports. Strings, template literals and regular expressions stay as
 * they are: the `//` of a URL in a string is no comment. Offsets and line breaks stay where they
 * were. Telling a regular expression from a division is a guess; `startsRegex` lists its misses.
 * @param {string} source
 */
export function maskComments(source) {
  let out = '';
  /** @type {number[]} open `{` inside each enclosing `${…}`, innermost last */
  const braceDepths = [];
  /** Index of the last character that is neither white space nor part of a comment. */
  let previous = -1;
  for (let i = 0; i < source.length;) {
    const char = source[i];
    const commentEnd = jsCommentEnd(source, i);
    if (commentEnd !== -1) {
      out += source.slice(i, commentEnd).replace(/[^\n]/g, ' ');
      i = commentEnd;
      continue;
    }
    let end = i + 1;
    if (char === '`' || (char === '}' && braceDepths.at(-1) === 0)) {
      if (char === '}') braceDepths.pop();
      const text = templateTextEnd(source, i + 1);
      if (text.opensExpression) braceDepths.push(0);
      end = text.end;
    } else if (char === "'" || char === '"') {
      end = quotedStringEnd(source, i);
    } else if (char === '/' && startsRegex(source, previous)) {
      end = regexLiteralEnd(source, i);
    } else if (braceDepths.length > 0 && (char === '{' || char === '}')) {
      braceDepths[braceDepths.length - 1] += char === '{' ? 1 : -1;
    }
    out += source.slice(i, end);
    if (/\S/.test(source[end - 1])) previous = end - 1;
    i = end;
  }
  return out;
}

/**
 * Module specifiers in `source`, from `import … from`, `export … from`, `import '…'`, `import()`
 * and `require()`, in source order. Comments do not count.
 * @param {string} source
 * @returns {string[]}
 */
const importSpecifiers = (source) =>
  [...maskComments(source).matchAll(IMPORT_SPECIFIER)].map((match) => match[2] ?? match[3]);

/**
 * Module specifiers in `source` that `home-core` must not import, tests included: React, React
 * Native, Expo and UI libraries, and Drizzle's Expo entries.
 * @param {string} source
 * @returns {string[]}
 */
export function forbiddenCoreImports(source) {
  return importSpecifiers(source).filter(
    (specifier) => FORBIDDEN_IN_CORE.test(specifier) || DRIZZLE_EXPO_ENTRY.test(specifier),
  );
}

/**
 * @typedef {'drizzle-migrator' | 'node-builtin' | 'test-driver' | 'test-helper' | 'test-file'} TestOnlyKind
 * @typedef {{ specifier: string, kind: TestOnlyKind }} TestOnlyImport
 */

/**
 * Which kind of module that only tests may import `specifier`, imported from `file`, names:
 * Drizzle's migrator, a `node:` built-in, a test driver, or a relative path into `src/testing/` or
 * at a test file (also one in `__tests__/`). Null for every other module.
 * @param {string} file path from the repository root
 * @param {string} specifier
 * @returns {TestOnlyKind | null}
 */
function testOnlyKind(file, specifier) {
  if (DRIZZLE_MIGRATOR.test(specifier)) return 'drizzle-migrator';
  if (NODE_BUILTIN.test(specifier)) return 'node-builtin';
  if (TEST_ONLY_PACKAGE.test(specifier)) return 'test-driver';
  if (!specifier.startsWith('.')) return null;
  const target = posix.join(posix.dirname(file), specifier);
  if (`${target}/`.startsWith(CORE_TESTING_DIR)) return 'test-helper';
  return TEST_MODULE.test(target) ? 'test-file' : null;
}

/**
 * The imports in the `home-core` file `file` that only tests may make, with what each one names.
 * Tests and `src/testing/` itself may make them.
 * @param {string} file path from the repository root
 * @param {string} source
 * @returns {TestOnlyImport[]}
 */
function testOnlyImports(file, source) {
  if (isTestFile(file) || file.startsWith(CORE_TESTING_DIR)) return [];
  return importSpecifiers(source).flatMap((specifier) => {
    const kind = testOnlyKind(file, specifier);
    return kind === null ? [] : [{ specifier, kind }];
  });
}

/**
 * Module specifiers in the `home-core` file `file` that only tests may import: Drizzle's
 * migrator, `node:` built-ins, the test drivers, the helpers in `src/testing/` and test files.
 * They run on Node only;
 * imported from source code, they would first fail when Metro bundles the app. Tests and
 * `src/testing/` itself may import them.
 * @param {string} file path from the repository root
 * @param {string} source
 * @returns {string[]}
 */
export function testOnlyCoreImports(file, source) {
  return testOnlyImports(file, source).map(({ specifier }) => specifier);
}

const INJECT_DATABASE =
  'Type the database as BaseSQLiteDatabase from drizzle-orm/sqlite-core and let the app inject ' +
  'it; tests use openInMemoryDatabase() from src/testing/.';

/**
 * Why `home-core` must not import `specifier`, and what to do instead. For Drizzle's Expo entries
 * the reason names what the entry loads (see `DRIZZLE_EXPO_ENTRY`).
 * @param {string} specifier
 */
function forbiddenImportMessage(specifier) {
  const forbidden = `home-core must not import "${specifier}"`;
  if (!DRIZZLE_EXPO_ENTRY.test(specifier)) {
    return `${forbidden}. Inject platform code as a dependency.`;
  }
  if (DRIZZLE_EXPO_MIGRATOR.test(specifier)) {
    return `${forbidden}: it imports react (ADR-0011, point 2). ${OWN_RUNNER}`;
  }
  const reason = DRIZZLE_EXPO_TYPED.test(specifier)
    ? 'its types import expo-sqlite, and the app builds the Expo database'
    : 'it pulls in expo-sqlite and react';
  return `${forbidden}: ${reason} (ADR-0011, point 2). ${INJECT_DATABASE}`;
}

const TEST_CODE =
  'test drivers, src/testing/ and test files are test code that the app bundle cannot load.';
const MOVE_TEST_HELPER = 'If this file is a test helper, move it into src/testing/;';

/**
 * Why only tests may import each kind of module, and what source code does instead.
 * @type {Record<TestOnlyKind, { why: string, fix: string }>}
 */
const TEST_ONLY_MESSAGES = {
  'drizzle-migrator': {
    why: 'it imports node:fs and node:crypto, which the app bundle cannot load.',
    fix: `${OWN_RUNNER} A build script that reads the .sql files belongs outside src/.`,
  },
  'node-builtin': {
    why: 'it is a Node.js built-in, which the app bundle cannot load.',
    fix:
      'Define an interface in home-core and let the app inject the platform code; ' +
      'Node-backed test doubles belong in src/testing/.',
  },
  'test-driver': {
    why: TEST_CODE,
    fix: `${MOVE_TEST_HELPER} source code gets the database injected.`,
  },
  'test-helper': {
    why: TEST_CODE,
    fix: `${MOVE_TEST_HELPER} source code gets what it needs injected, such as the database.`,
  },
  'test-file': {
    why: TEST_CODE,
    fix:
      `${MOVE_TEST_HELPER} if it needs something from a test file, move that into src/testing/ ` +
      'and import it only from tests.',
  },
};

/**
 * Why the source file `file` must not make the import, and what to do instead.
 * @param {string} file path from the repository root
 * @param {TestOnlyImport} testOnlyImport
 */
function testOnlyImportMessage(file, { specifier, kind }) {
  const { why, fix } = TEST_ONLY_MESSAGES[kind];
  const instead =
    file === CORE_INDEX
      ? 'Remove the export: everything src/index.ts exports goes into the app.'
      : fix;
  return `Only tests may import "${specifier}": ${why} ${instead}`;
}

/**
 * Rules on the imports of a `home-core` source file: no platform code anywhere, tests included,
 * and no test code, `node:` built-in or Node-only Drizzle migrator outside tests.
 * @param {string} file path from the repository root
 * @param {string} source
 * @returns {Finding[]}
 */
export function checkCoreImports(file, source) {
  return [
    ...forbiddenCoreImports(source).map((specifier) =>
      error('home-core-import', file, forbiddenImportMessage(specifier)),
    ),
    ...testOnlyImports(file, source).map((testOnlyImport) =>
      error('home-core-test-import', file, testOnlyImportMessage(file, testOnlyImport)),
    ),
  ];
}
