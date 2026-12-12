// @ts-check
/**
 * The content check for a product spec (ADR-0024, point 2): which changes to an existing
 * `docs/specs/<product>/spec.md` or `README.md` are elaborations the team merges, and which are
 * scope changes that wait for the founder.
 *
 * `README.md` is scope as a whole. `spec.md` is split into sections by its ATX headings; the
 * team may change only the bodies of the features (`### F<n> <title>` under `## MVP features`) and
 * the sections in {@link TEAM_SECTIONS} (`## Data model` only before the beta), and only with plain
 * text: every Markdown construct with which a renderer could show other headings than this line
 * parser sees – or hide later text – makes the change a scope change. Anything the check cannot
 * place fails closed to scope.
 *
 * Pure: no file system, no network. `gate.mjs` decides which files come here.
 */

/** @typedef {import('./gate.mjs').Phase} Phase */
/**
 * What a change to a spec file needs: the founder outright, or – as a scope change – the founder
 * unless a verified decision record carries it (ADR-0024, point 3; `decision-record.mjs`).
 * @typedef {{ kind: 'founder' | 'scope', reason: string }} SpecFinding
 */
/**
 * @typedef {{ heading: string | null, level2: string | null, text: string }} Section `heading`:
 *   the structure line that starts the section, trailing whitespace removed, or null for the text
 *   before the first one; `level2`: the nearest level-2 heading above it, or its own
 */

/** Every CRLF and every lone CR: a renderer reads both as a line break. */
const LINE_BREAK = /\r\n?/g;
/** An ATX heading: up to three spaces, one to six `#`, then a space, a tab or the end of line. */
const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]|$)/;
/** A level-3 heading that names a feature: a structure line wherever it stands. */
const FEATURE_HEADING = /^ {0,3}###[ \t]+F\d/;
/** The heading of a feature whose body the team may elaborate. */
const FEATURE_BODY_HEADING = /^### F\d+ \S/;
const MVP_FEATURES = '## MVP features';
const DATA_MODEL = '## Data model';
/** Sections the team may elaborate in every phase, each with all its subsections. */
const TEAM_SECTIONS = new Set([
  '## Screens and navigation',
  '## Core flows',
  '## Edge cases and error handling',
  '## Detailed acceptance criteria',
]);
const TRAILING_WHITESPACE = /[ \t]+$/;
/** Leading list and quote markers; stripped repeatedly for checks 2 and 3. */
const CONTAINER_MARKER = /^[ \t]*(?:>[ \t]?|[-*+][ \t]|\d{1,9}[.)][ \t])/;
const LEADING_WHITESPACE = /^[ \t]+/;
/** A Setext underline – and a thematic break written as `---`, which is stricter than needed. */
const SETEXT_UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
/** Raw HTML: a line whose first non-space character is `<`. */
const HTML_LINE = /^[ \t]*</;
/** Raw HTML anywhere in the text that can hide or restyle later text. */
const HTML_ANYWHERE = /<!--|-->|<h[1-6]|<details|<summary/i;
/**
 * The end of a link label followed by a colon, anywhere: a link reference definition, also one
 * whose label spans several lines.
 */
const LINK_LABEL_END = /\]:/;
const FENCE_OPENER = /^ {0,3}(`{3,}|~{3,})/;
/**
 * A backtick run of three or more with another backtick later on the line: CommonMark (§4.5)
 * does not read it as a fence opener, but a renderer may disagree with this parser on what
 * follows, so it is never plain.
 */
const BACKTICK_RUN_WITH_BACKTICK = /^ {0,3}`{3,}[^`]+`/;
const FENCE_CLOSER = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const PREAMBLE = 'the text before the first heading';

/** @param {string} text */
const normalizeLineBreaks = (text) => text.replace(LINE_BREAK, '\n');

/** @param {string} line */
const withoutTrailingWhitespace = (line) => line.replace(TRAILING_WHITESPACE, '');

/**
 * The level of the ATX heading on `line`, or 0 if it is none.
 * @param {string} line
 */
const headingLevel = (line) => ATX_HEADING.exec(line)?.[1].length ?? 0;

/**
 * Whether `line` starts a section: a heading of level 1 or 2, a level-3 heading of a feature, or
 * any level-3 heading directly under `## MVP features`.
 * @param {string} line
 * @param {string | null} level2 the nearest level-2 heading above the line
 */
function isStructureLine(line, level2) {
  const level = headingLevel(line);
  if (level === 1 || level === 2) return true;
  return level === 3 && (FEATURE_HEADING.test(line) || level2 === MVP_FEATURES);
}

/**
 * Splits a spec into its sections, in order. A level-1 heading ends the reach of the level-2
 * heading above it, so nothing after it counts as under `## MVP features`.
 * @param {string} text
 * @returns {Section[]}
 */
function specSections(text) {
  /** @type {Section[]} */
  const sections = [];
  /** @type {Section} */
  let current = { heading: null, level2: null, text: '' };
  /** @type {string[]} */
  let lines = [];
  /** @type {string | null} */
  let level2 = null;
  for (const line of normalizeLineBreaks(text).split('\n')) {
    if (isStructureLine(line, level2)) {
      sections.push({ ...current, text: lines.join('\n') });
      const heading = withoutTrailingWhitespace(line);
      const level = headingLevel(line);
      if (level === 1) level2 = null;
      if (level === 2) level2 = heading;
      current = { heading, level2, text: '' };
      lines = [];
    }
    lines.push(line);
  }
  sections.push({ ...current, text: lines.join('\n') });
  return sections;
}

/**
 * Whether the team may change `section` (with plain text), in `phase`.
 * @param {Section} section
 * @param {Phase} phase
 */
function isTeamSection({ heading, level2 }, phase) {
  if (heading === null) return false;
  if (heading === DATA_MODEL) return phase === 'before-beta';
  if (TEAM_SECTIONS.has(heading)) return true;
  return level2 === MVP_FEATURES && FEATURE_BODY_HEADING.test(heading);
}

/**
 * Strips the leading list and quote markers of `line`, repeatedly.
 * @param {string} line
 */
function withoutContainerMarkers(line) {
  let stripped = line;
  while (CONTAINER_MARKER.test(stripped)) stripped = stripped.replace(CONTAINER_MARKER, '');
  return stripped;
}

/**
 * Whether a code fence is still open at the end of `lines`, by the CommonMark rule: a closer is
 * the opener's character at least as many times, with nothing but whitespace after it.
 * @param {string[]} lines
 */
function hasUnclosedFence(lines) {
  /** @type {{ character: string, length: number } | null} */
  let open = null;
  for (const line of lines) {
    if (open === null) {
      const opener = FENCE_OPENER.exec(line);
      if (opener) open = { character: opener[1][0], length: opener[1].length };
      continue;
    }
    const closer = FENCE_CLOSER.exec(line);
    if (closer && closer[1][0] === open.character && closer[1].length >= open.length) open = null;
  }
  return open !== null;
}

/**
 * The first construct in `lines` (one view of the text) that is not plain, or null.
 * @param {string[]} lines
 */
function lineProblem(lines) {
  for (const [index, line] of lines.entries()) {
    const where = `on line ${index + 1}`;
    if (SETEXT_UNDERLINE.test(line)) return `a Setext underline or \`---\` ${where}`;
    if (HTML_LINE.test(line)) return `a line starting with \`<\` ${where}`;
    if (LINK_LABEL_END.test(line)) return `\`]:\` (a link reference definition) ${where}`;
    if (BACKTICK_RUN_WITH_BACKTICK.test(line)) {
      return `a backtick fence with a backtick in its info string ${where}`;
    }
  }
  return hasUnclosedFence(lines) ? 'a code fence that is not closed' : null;
}

/**
 * The first construct in `text` that can make a renderer show something other than what the
 * section parser split, or hide later text; null if the text is plain. Each line is checked as it
 * is, without its leading list and quote markers, and without those markers and all leading
 * whitespace – so headings and underlines inside list items, quotes and their continuation lines
 * are seen too. Inside code fences as well, which is stricter than needed.
 * @param {string} text
 * @returns {string | null}
 */
export function plainTextProblem(text) {
  const normalized = normalizeLineBreaks(text);
  if (HTML_ANYWHERE.test(normalized)) {
    return 'raw HTML (`<!--`, `-->`, `<h1`–`<h6`, `<details`, `<summary`)';
  }
  const asIs = normalized.split('\n');
  const unmarked = asIs.map(withoutContainerMarkers);
  const unindented = unmarked.map((line) => line.replace(LEADING_WHITESPACE, ''));
  for (const [index, line] of asIs.entries()) {
    const hidden = headingLevel(unmarked[index]) > 0 || headingLevel(unindented[index]) > 0;
    if (headingLevel(line) === 0 && hidden) {
      return `a heading inside a list item, a quote or an indented line on line ${index + 1}`;
    }
  }
  for (const view of [asIs, unmarked, unindented]) {
    const problem = lineProblem(view);
    if (problem !== null) return problem;
  }
  return null;
}

/**
 * The text of every section under `## Data model` – each such heading and every structure line
 * below it, such as an `### F<n>` – joined in order.
 * @param {Section[]} sections
 */
const dataModelText = (sections) =>
  sections
    .filter(({ level2 }) => level2 === DATA_MODEL)
    .map(({ heading, text }) => `${heading}\n${text}`)
    .join('\n');

/**
 * The finding for an existing `spec.md` that changes from `before` to `after`, or null if the
 * change is an elaboration the team merges.
 * @param {string} path
 * @param {{ before: string, after: string }} versions
 * @param {Phase} phase
 * @returns {SpecFinding | null}
 */
function specMdFinding(path, { before, after }, phase) {
  const was = specSections(before);
  const now = specSections(after);
  if (phase === 'beta' && dataModelText(was) !== dataModelText(now)) {
    return {
      kind: 'founder',
      reason: `${path} changes the section "${DATA_MODEL}", which only the founder merges from the beta on`,
    };
  }
  const headings = (/** @type {Section[]} */ sections) => sections.map(({ heading }) => heading);
  const [wasHeadings, nowHeadings] = [headings(was), headings(now)];
  const length = Math.max(wasHeadings.length, nowHeadings.length);
  for (let index = 0; index < length; index += 1) {
    if (wasHeadings[index] !== nowHeadings[index]) {
      const first = nowHeadings[index] ?? wasHeadings[index];
      return {
        kind: 'scope',
        reason:
          `${path} changes the structure of its features and sections (first difference: ` +
          `"${first}")`,
      };
    }
  }
  for (const [index, section] of now.entries()) {
    if (section.text === was[index].text) continue;
    const name = section.heading ?? PREAMBLE;
    if (!isTeamSection(section, phase)) {
      return { kind: 'scope', reason: `${path} changes the scope section "${name}"` };
    }
    const problem = plainTextProblem(section.text);
    if (problem !== null) {
      return {
        kind: 'scope',
        reason: `${path} changes the section "${name}" with text that is not plain: ${problem}`,
      };
    }
  }
  return null;
}

/**
 * The finding for a change to a spec file that exists before and after it: `README.md` (the
 * scope summary) or `spec.md`, at `docs/specs/<product>/`. Null if the team merges the change.
 * The caller handles new, deleted and renamed files and every other path.
 * @param {string} path as the PR names it, for the reason
 * @param {'readme' | 'spec'} kind
 * @param {{ before: string, after: string }} versions
 * @param {Phase} phase
 * @returns {SpecFinding | null}
 */
export function specFileFinding(path, kind, versions, phase) {
  if (versions.before === versions.after) return null;
  if (kind === 'readme') {
    return {
      kind: 'scope',
      reason: `${path} changes the scope summary, which is scope as a whole`,
    };
  }
  return specMdFinding(path, versions, phase);
}
