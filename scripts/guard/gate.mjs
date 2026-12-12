// @ts-check
/**
 * The founder gate: which changes only the founder merges. Path rules depend on the phase –
 * before the first beta build the team merges data-critical paths itself, from the beta on the
 * founder does. `.github/CODEOWNERS` lists the same always-founder paths; keep both in step.
 *
 * Besides paths there are content checks (`founderGateReasons`): every top-level key of any
 * `package.json` but the dependencies and the version, before the beta every ADR that exists
 * at the merge base or whose `Founder gate` line is not `no`, and every scope change in an
 * existing `docs/specs/<product>/spec.md` or `README.md` (ADR-0024, `spec-content.mjs`). Like the
 * merge guard, they protect against accidents: the boundary is the ruleset on `main` and
 * `CODEOWNERS`, which know only paths – and leave those two spec files without an owner.
 *
 * Of the founder paths only the agent rules need a live session (`needsLiveSession`); quality
 * gates, app identity and the plan wait for the founder's merge but may be prepared unattended.
 */
import { isDeepStrictEqual } from 'node:util';
import { specFileFinding } from './spec-content.mjs';

/** @typedef {'before-beta' | 'beta'} Phase */
/**
 * The founder gate's verdict on a change, split (ADR-0024): `founder` only the founder merges;
 * `scope` are scope changes in a spec, which a verified record of founder decisions may carry –
 * only the merge guard and `cli.mjs gate --pr <n>` check one; without it they wait for the
 * founder as well.
 * @typedef {{ founder: string[], scope: string[] }} GateSplit
 */

/**
 * The current phase. The beta-switch PR, merged by the founder, sets `'beta'` and adds the
 * data-critical lines to `.github/CODEOWNERS` in the same PR:
 *
 * ```
 * /packages/home-core/drizzle/ @Waschndolos
 * /packages/home-core/src/backup/ @Waschndolos
 * /apps/heimro/services/backup/ @Waschndolos
 * /docs/adr/ @Waschndolos
 * ```
 */
export const PHASE = /** @type {Phase} */ ('before-beta');

/**
 * The founder's GitHub account (ADR-0024, point 3). A founder decision must match both the
 * numeric ID and the login; for later founder activity, either one counts. The ID comes from the
 * founder's comments and from `merged_by` of #278 in this repository.
 */
export const FOUNDER = Object.freeze({ id: 22710627, login: 'Waschndolos' });

/** Founder comments count as decisions only from this moment on (`CLAUDE.md`). */
export const DECISION_CUTOFF = '2026-11-28T00:00:00Z';

/** The app folder whose founder paths the gate protects (named `apps/wallory` before ADR-0023). */
const APP_FOLDER = 'apps/heimro';

/** Agent-rule directories: founder-only in every phase, and a change needs a live session. */
const AGENT_RULE_DIRECTORIES = ['scripts/guard/', 'scripts/project-sync/', '.github/'];
/** The product specs: founder, except the files {@link SPEC_FILE} matches (ADR-0024). */
const SPECS_DIRECTORY = 'docs/specs/';
/**
 * `spec.md` and `README.md` exactly one folder below `docs/specs/`: not founder paths by their
 * path alone, the content check decides. `.github/CODEOWNERS` leaves them without an owner.
 */
const SPEC_FILE = /^docs\/specs\/[^/]+\/(spec|readme)\.md$/;
/** Directories whose files only the founder merges, in every phase: agent rules, spec, config. */
const ALWAYS_DIRECTORIES = [...AGENT_RULE_DIRECTORIES, SPECS_DIRECTORY, 'packages/config/'];
/** Directories that only the founder merges from the beta on; see `PHASE` for CODEOWNERS. */
const BETA_DIRECTORIES = [
  'packages/home-core/drizzle/',
  'packages/home-core/src/backup/',
  `${APP_FOLDER}/services/backup/`,
  'docs/adr/',
];
/**
 * A path segment with this name is founder-only at any depth, the last one included: Claude Code
 * reads its settings there, also through a link of that name.
 */
const AGENT_CONFIG_DIRECTORY = '.claude';
/**
 * Like `.claude`, at any depth: `pnpm patch` and `patch-package` keep the patches they apply to
 * installed packages there, which can change what any check runs.
 */
const PATCHES_DIRECTORY = 'patches';
/** Agent-rule file names, in every directory. */
const AGENT_RULE_FILE_NAMES = [
  'claude.md',
  'claude.local.md',
  '.mcp.json',
  '.npmrc',
  'pnpm-workspace.yaml',
];
/** File names that are founder-only in every directory: the agent rules and two quality gates. */
const FOUNDER_FILE_NAMES = [...AGENT_RULE_FILE_NAMES, 'turbo.json', '.prettierignore'];
/** File name patterns that are founder-only in every directory. */
const FOUNDER_FILE_PATTERNS = [
  /^tsconfig[^/]*\.json$/,
  /^(vitest|jest)\.config\.[^/]+$/,
  /^jest\.setup\.[^/]+$/,
];
/** Single founder-only files; `apps/heimro/app.config.*` is matched by `APP_CONFIG`. */
const FOUNDER_FILES = [
  `${APP_FOLDER}/app.json`,
  `${APP_FOLDER}/eas.json`,
  'docs/adr/0000-template.md',
];
/** `app.config.*` directly in `APP_FOLDER`. */
const APP_CONFIG = new RegExp(`^${APP_FOLDER}/app\\.config\\.[^/]+$`);
/**
 * The top-level `package.json` keys the team may change: what a package depends on, and its
 * version. A change to any other key – `scripts`, `jest`, `pnpm` (overrides, patches), `engines`,
 * `type`, … – waits for the founder.
 */
const TEAM_PACKAGE_KEYS = new Set([
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
  'version',
]);
/** A numbered ADR; 0000 is the template. */
const ADR_FILE = /^docs\/adr\/(\d{4})-[^/]*\.md$/;
/** The first `Founder gate` line of an ADR, with its value. */
const ADR_FOUNDER_GATE = /^- \*\*Founder gate:\*\*(.*)$/im;
/**
 * `no` counts only on its own: the template's `no | yes – <reason>` copied unchanged is no
 * classification, so the merge guard fails closed on it.
 */
const GATE_NO = /^no$/i;
const GATE_YES = /^yes\b/i;
/**
 * `CLAUDE.md` or `CLAUDE.local.md` directly in `packages/<name>/` or `apps/<name>/`: local rules
 * that change in routine work, so an unattended run may prepare them.
 */
const LOCAL_CLAUDE_MD = /^(?:packages|apps)\/[^/]+\/claude(?:\.local)?\.md$/;
/**
 * `#<n>`, `GH-<n>`, or the URL of an issue or pull request of this repository – `http` or
 * `https`, with or without `www.`, or `www.` without a scheme; owner and name in any case.
 */
const ISSUE_REFERENCE =
  /(?:#|\bgh-)(\d+)|(?:https?:\/\/(?:www\.)?|www\.)github\.com\/nordbriselabs\/home-platform\/(?:issues|pull)\/(\d+)/gi;
const LEADING_ZEROS = /^0+(?=\d)/;

/** @param {string} path */
const normalize = (path) =>
  path
    .replaceAll('\\', '/')
    .replace(/^(?:\.\/)+/, '')
    .toLowerCase();

/**
 * `path` is `directory` itself or lies in it. A path equal to the folder's name is a symbolic
 * link or a submodule in its place, which the team must not merge either.
 * @param {string} normalized
 * @param {string} directory with a trailing slash
 */
const inDirectory = (normalized, directory) =>
  normalized.startsWith(directory) || normalized === directory.slice(0, -1);

/**
 * Whether a pull request that changes `path` (repository-relative) waits for the founder's merge
 * by its path alone. Compared case-insensitively, so `.Claude/settings.json` and `docs/claude.md`
 * count too. A `.claude` segment counts anywhere, the last one included: a link named `.claude`
 * is read like the folder. A spec's `spec.md` and `README.md` are not founder paths by path, so
 * no gate decision may rest on this function alone: use {@link founderGateReasons} or
 * {@link founderGateSplit}.
 * @param {string} path
 * @param {Phase} [phase]
 */
export function isFounderPath(path, phase = PHASE) {
  if (phase !== 'before-beta' && phase !== 'beta') {
    throw new TypeError(`Unknown phase: ${String(phase)}`);
  }
  const normalized = normalize(path);
  const name = normalized.split('/').at(-1) ?? '';
  const directories =
    phase === 'beta' ? [...ALWAYS_DIRECTORIES, ...BETA_DIRECTORIES] : ALWAYS_DIRECTORIES;
  const specFile = SPEC_FILE.test(normalized);
  return (
    isAgentRule(normalized) ||
    directories.some(
      (directory) =>
        inDirectory(normalized, directory) && !(directory === SPECS_DIRECTORY && specFile),
    ) ||
    FOUNDER_FILE_NAMES.includes(name) ||
    FOUNDER_FILE_PATTERNS.some((pattern) => pattern.test(name)) ||
    FOUNDER_FILES.includes(normalized) ||
    APP_CONFIG.test(normalized)
  );
}

/**
 * The agent-rule group: `.claude` and `patches` at any depth, `scripts/guard/`,
 * `scripts/project-sync/`, `.github/`, and every `CLAUDE.md`, `CLAUDE.local.md`, `.mcp.json`,
 * `.npmrc` and `pnpm-workspace.yaml`.
 * @param {string} normalized
 */
function isAgentRule(normalized) {
  const segments = normalized.split('/');
  return (
    AGENT_RULE_DIRECTORIES.some((directory) => inDirectory(normalized, directory)) ||
    segments.includes(AGENT_CONFIG_DIRECTORY) ||
    segments.includes(PATCHES_DIRECTORY) ||
    AGENT_RULE_FILE_NAMES.includes(segments.at(-1) ?? '')
  );
}

/**
 * Whether a change to `path` needs a live session with the founder: an unattended run does not
 * start or tend a PR that touches it. That is the agent-rule group, in every phase, except a
 * `CLAUDE.md` or `CLAUDE.local.md` directly in a package or app folder. The other founder paths
 * – quality gates, app identity, the plan, the data-critical paths – wait for the founder's merge
 * but may be prepared unattended.
 * @param {string} path
 */
export function needsLiveSession(path) {
  const normalized = normalize(path);
  return isAgentRule(normalized) && !LOCAL_CLAUDE_MD.test(normalized);
}

/**
 * The classification in an ADR's header, from its first `- **Founder gate:**` line:
 * `yes – <reason>` or exactly `no`. Anything else is `missing`.
 * @param {string} content
 * @returns {'yes' | 'no' | 'missing'}
 */
export function adrFounderGate(content) {
  const value = ADR_FOUNDER_GATE.exec(content)?.[1].trim() ?? '';
  if (GATE_NO.test(value)) return 'no';
  return GATE_YES.test(value) ? 'yes' : 'missing';
}

/**
 * The top-level keys of a `package.json`, or null if it is not a JSON object. A file that does
 * not exist counts as an empty one.
 * @param {string | null} content
 * @returns {Record<string, unknown> | null}
 */
function packageKeys(content) {
  if (content === null) return {};
  try {
    const parsed = JSON.parse(content);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * @param {string} path
 * @param {{ before: string | null, after: string | null }} versions
 * @returns {string | null} why only the founder merges a change to this `package.json`
 */
function packageJsonReason(path, { before, after }) {
  const was = packageKeys(before);
  const now = packageKeys(after);
  if (was === null || now === null) {
    return `${path} is not readable as JSON, so the keys it changes cannot be checked`;
  }
  /** @param {string} key */
  const same = (key) =>
    Object.hasOwn(was, key) === Object.hasOwn(now, key) && isDeepStrictEqual(was[key], now[key]);
  const changed = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter(
    (key) => !TEAM_PACKAGE_KEYS.has(key) && !same(key),
  );
  if (changed.length === 0) return null;
  return (
    `${path} changes keys other than the dependencies and the version (${changed.join(', ')}), ` +
    'which can change what the checks run or how packages install'
  );
}

/**
 * Before the beta the team merges only new ADRs that say `Founder gate: no`. An ADR that exists
 * at the merge base – decided or not – changes only through the founder: a decided one is
 * immutable for agents, and an edit could turn its line to `no` after the founder saw `yes`.
 * @param {string} path
 * @param {{ before: string | null, after: string | null }} versions
 * @returns {string | null} why only the founder merges this ADR
 */
function adrReason(path, { before, after }) {
  if (after === null) return `${path} is deleted`;
  if (before !== null) return `${path} changes an existing ADR`;
  const gate = adrFounderGate(after);
  if (gate === 'no') return null;
  return gate === 'yes'
    ? `${path} is classified as a plan change (Founder gate: yes)`
    : `${path} has no readable "Founder gate" line`;
}

/**
 * A change to `docs/specs/<product>/spec.md` or `README.md`: a new, deleted or renamed one is
 * founder (a rename lists both paths, each missing on one side); an existing one goes through
 * the content check.
 * @param {string} path
 * @param {'spec' | 'readme'} kind
 * @param {{ before: string | null, after: string | null }} versions
 * @param {Phase} phase
 * @returns {import('./spec-content.mjs').SpecFinding | null}
 */
function specReason(path, kind, { before, after }, phase) {
  if (before === null || after === null) {
    return {
      kind: 'founder',
      reason: `${path} is a new, deleted or renamed spec file, which only the founder merges`,
    };
  }
  return specFileFinding(path, kind, { before, after }, phase);
}

/**
 * A founder finding for `reason`, or null for none.
 * @param {string | null} reason
 * @returns {import('./spec-content.mjs').SpecFinding | null}
 */
const founder = (reason) => (reason === null ? null : { kind: 'founder', reason });

/**
 * The finding for one changed file, or null if the team merges it.
 * @param {string} path
 * @param {(path: string) => { before: string | null, after: string | null }} read
 * @param {Phase} phase
 * @returns {import('./spec-content.mjs').SpecFinding | null}
 */
function fileFinding(path, read, phase) {
  const normalized = normalize(path);
  if (isFounderPath(path, phase)) return founder(`${path} is a founder path`);
  const spec = SPEC_FILE.exec(normalized);
  if (spec) return specReason(path, spec[1] === 'spec' ? 'spec' : 'readme', read(path), phase);
  if (normalized.split('/').at(-1) === 'package.json') {
    return founder(packageJsonReason(path, read(path)));
  }
  const adr = phase === 'before-beta' ? ADR_FILE.exec(normalized) : null;
  return adr && adr[1] !== '0000' ? founder(adrReason(path, read(path))) : null;
}

/**
 * The findings for `files`, in file order.
 * @param {string[]} files
 * @param {(path: string) => { before: string | null, after: string | null }} read
 * @param {Phase} phase
 */
const fileFindings = (files, read, phase) =>
  files.flatMap((path) => fileFinding(path, read, phase) ?? []);

/**
 * Whether `path` lies under `docs/specs/` (or is that folder's name): such a PR also gets the
 * merge guard's check for `idea` issues (ADR-0024, point 4).
 * @param {string} path
 */
export const touchesSpecs = (path) => inDirectory(normalize(path), SPECS_DIRECTORY);

/**
 * The founder gate's verdict on a pull request that changes `files`, split into what only the
 * founder merges and the scope changes in a spec, one reason per gated file, in file order. Both
 * empty if the team may merge it.
 * @param {string[]} files
 * @param {(path: string) => { before: string | null, after: string | null }} read the file
 *   before and after the change, null where it does not exist
 * @param {Phase} [phase]
 * @returns {GateSplit}
 */
export function founderGateSplit(files, read, phase = PHASE) {
  /** @type {GateSplit} */
  const split = { founder: [], scope: [] };
  for (const { kind, reason } of fileFindings(files, read, phase)) split[kind].push(reason);
  return split;
}

/**
 * The reasons a pull request that changes `files` waits for the founder, one per gated file, in
 * file order; empty if the team may merge it. Scope changes in a spec count here too, so every
 * caller stays fail-closed.
 * @param {string[]} files
 * @param {(path: string) => { before: string | null, after: string | null }} read the file
 *   before and after the change, null where it does not exist
 * @param {Phase} [phase]
 * @returns {string[]}
 */
export function founderGateReasons(files, read, phase = PHASE) {
  return fileFindings(files, read, phase).map(({ reason }) => reason);
}

/**
 * The issues of this repository that `texts` refer to, as `#<n>` or as an issue or pull request
 * URL, each once, without leading zeros – for the `idea` check of the merge guard (ADR-0024,
 * point 4). Over-inclusive on purpose: `owner/other#3` counts as `#3`.
 * @param {string[]} texts
 * @returns {string[]}
 */
export function issueReferences(texts) {
  const references = new Set();
  for (const text of texts) {
    for (const match of text.matchAll(ISSUE_REFERENCE)) {
      references.add((match[1] ?? match[2]).replace(LEADING_ZEROS, ''));
    }
  }
  return [...references];
}
