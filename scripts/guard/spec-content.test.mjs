// @ts-check
/**
 * The content check for product specs (ADR-0024, points 1 and 2), through the gate's split and
 * reasons, with a synthetic spec in the shape of `docs/specs/<product>/spec.md`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { founderGateReasons, founderGateSplit } from './gate.mjs';
import { plainTextProblem } from './spec-content.mjs';

const SPEC = 'docs/specs/heimro/spec.md';
const README = 'docs/specs/heimro/README.md';

/** A spec with every kind of section, in the order of the real one. */
const BASE = [
  '# Wallory – Specification (MVP)',
  '',
  'Status: draft',
  '',
  '## Overview',
  '',
  'Goals and non-goals.',
  '',
  '## Decisions',
  '',
  '| Topic | Decision |',
  '',
  '## MVP features',
  '',
  'Intro to the features.',
  '',
  '### F1 Properties and rooms',
  '',
  'A property has rooms.',
  '',
  '#### Acceptance',
  '',
  '- a room has a name',
  '',
  '### F2 Capturing photos',
  '',
  'Photos per room.',
  '',
  '### Cross-cutting',
  '',
  'Offline first.',
  '',
  '## Screens and navigation',
  '',
  'Home screen.',
  '',
  '## Core flows',
  '',
  'Add a room.',
  '',
  '## Edge cases and error handling',
  '',
  'Full storage.',
  '',
  '## Detailed acceptance criteria',
  '',
  'A-1.',
  '',
  '## Data model',
  '',
  'Property, Room.',
  '',
  '### Indexes',
  '',
  'By room.',
  '',
  '## Roadmap after the MVP',
  '',
  '### Versions',
  '',
  'v1.1.',
  '',
  '## Open questions',
  '',
  '1. Sync?',
  '',
  '## Notes for the agent team',
  '',
  'Milestone order.',
  '',
].join('\n');

/**
 * `BASE` with `old` replaced by `replacement` (exactly once).
 * @param {string} old
 * @param {string} replacement
 */
function edited(old, replacement) {
  assert.equal(BASE.split(old).length, 2, `"${old}" occurs once`);
  return BASE.replace(old, replacement);
}

/**
 * The gate's split for a change of the spec from `before` to `after`.
 * @param {string} after
 * @param {{ before?: string, phase?: import('./gate.mjs').Phase, path?: string }} [options]
 */
function split(after, { before = BASE, phase = 'before-beta', path = SPEC } = {}) {
  return founderGateSplit([path], () => ({ before, after }), phase);
}

/**
 * @param {string} after
 * @param {{ before?: string, phase?: import('./gate.mjs').Phase }} [options]
 */
function assertTeam(after, options) {
  assert.deepEqual(split(after, options), { founder: [], scope: [] });
}

/**
 * @param {string} after
 * @param {RegExp} [reason]
 * @param {{ before?: string, phase?: import('./gate.mjs').Phase }} [options]
 */
function assertScope(after, reason = /./, options = {}) {
  const result = split(after, options);
  assert.deepEqual(result.founder, [], 'no founder finding');
  assert.equal(result.scope.length, 1, 'one scope finding');
  assert.match(result.scope[0], reason);
}

/**
 * Inserts `lines` into the body of the team section "## Core flows".
 * @param {string[]} lines
 */
const inCoreFlows = (lines) => edited('Add a room.\n', `Add a room.\n${lines.join('\n')}\n`);

describe('spec paths (ADR-0024, point 1)', () => {
  it('keeps new, deleted and renamed spec files with the founder', () => {
    for (const [before, after] of [
      [null, BASE],
      [BASE, null],
    ]) {
      for (const path of [SPEC, README]) {
        const result = founderGateSplit([path], () => ({ before, after }));
        assert.deepEqual(result.scope, []);
        assert.deepEqual(result.founder, [
          `${path} is a new, deleted or renamed spec file, which only the founder merges`,
        ]);
      }
    }
    // A rename lists both paths, each missing on one side.
    const renamedFiles = ['docs/specs/wallory/spec.md', 'docs/specs/heimro/spec.md'];
    const renamed = founderGateSplit(renamedFiles, (path) =>
      path.includes('wallory') ? { before: BASE, after: null } : { before: null, after: BASE },
    );
    assert.equal(renamed.founder.length, 2);
  });

  it('keeps other files and depths under docs/specs/ with the founder without reading them', () => {
    const noRead = () => assert.fail('no read expected');
    for (const path of [
      'docs/specs/heimro/notes.md',
      'docs/specs/README.md',
      'docs/specs/a/b/spec.md',
    ]) {
      assert.deepEqual(founderGateSplit([path], noRead), {
        founder: [`${path} is a founder path`],
        scope: [],
      });
    }
  });

  it('lets an unchanged spec file through', () => {
    assertTeam(BASE);
    assert.deepEqual(split(BASE, { path: README }), { founder: [], scope: [] });
  });
});

describe('founderGateSplit and founderGateReasons', () => {
  it('reports a scope change in spec.md as a reason too, so every caller stays fail-closed', () => {
    const after = edited('Goals and non-goals.', 'Goals.');
    const read = () => ({ before: BASE, after });
    const reasons = founderGateReasons([SPEC], read);
    assert.deepEqual(reasons, [`${SPEC} changes the scope section "## Overview"`]);
    assert.deepEqual(founderGateSplit([SPEC], read), { founder: [], scope: reasons });
  });

  it('separates founder and scope reasons and keeps the file order in the reasons', () => {
    const after = edited('Goals and non-goals.', 'Goals.');
    /** @param {string} path */
    const read = (path) => (path === SPEC ? { before: BASE, after } : { before: null, after: 'x' });
    const files = [SPEC, '.claude/x', 'apps/a.ts'];
    assert.deepEqual(founderGateSplit(files, read), {
      founder: ['.claude/x is a founder path'],
      scope: [`${SPEC} changes the scope section "## Overview"`],
    });
    assert.deepEqual(founderGateReasons(files, read), [
      `${SPEC} changes the scope section "## Overview"`,
      '.claude/x is a founder path',
    ]);
  });
});

describe('team changes (ADR-0024, point 2)', () => {
  it('lets the team elaborate a feature body, its #### subsections included', () => {
    assertTeam(edited('A property has rooms.', 'A property has rooms and a floor plan.'));
    assertTeam(edited('- a room has a name', '- a room has a name\n\n#### Errors\n\nNone.'));
    assertTeam(edited('Photos per room.', 'Photos per room, at most 50.'));
  });

  it('lets the team change the team sections, each with all its subsections', () => {
    assertTeam(edited('Home screen.', 'Home screen with tabs.\n\n### Tabs\n\nThree.'));
    assertTeam(inCoreFlows(['Delete a room.']));
    assertTeam(edited('Full storage.', 'Full storage and no camera.'));
    assertTeam(edited('A-1.', 'A-1. A-2.'));
  });

  it('lets the team change the data model before the beta, a new ### included', () => {
    assertTeam(edited('Property, Room.', 'Property, Room, Photo.\n\n### Photo\n\nA file.'));
    assertTeam(edited('By room.', 'By room and by date.'));
  });

  it('accepts a balanced fence and tables', () => {
    assertTeam(inCoreFlows(['```ts', 'const a = 1;', '```']));
    assertTeam(inCoreFlows(['~~~~', 'x', '~~~~~']));
    assertTeam(inCoreFlows(['| a | b |', '| --- | --- |', '| 1 | 2 |']));
  });
});

describe('scope changes (ADR-0024, point 2)', () => {
  it('treats every change of README.md as scope', () => {
    const before = '# Wallory\n\nM1.\n';
    const result = split('# Wallory\n\nM1 moved.\n', { before, path: README });
    assert.deepEqual(result, {
      founder: [],
      scope: [`${README} changes the scope summary, which is scope as a whole`],
    });
  });

  it('names the scope section that changes', () => {
    for (const [old, replacement, heading] of [
      ['| Topic | Decision |', '| Topic | Decision |\n| Sync | none |', '## Decisions'],
      ['Goals and non-goals.', 'Goals.', '## Overview'],
      ['Intro to the features.', 'Intro.', '## MVP features'],
      ['Offline first.', 'Offline only.', '### Cross-cutting'],
      ['1. Sync?', '1. Sync? Answered: no.', '## Open questions'],
      ['Milestone order.', 'New milestone order.', '## Notes for the agent team'],
      ['v1.1.', 'v1.2.', '## Roadmap after the MVP'],
    ]) {
      assertScope(edited(old, replacement), new RegExp(`the scope section "${heading}"$`));
    }
    // The preamble: the title section, and any text above the title.
    assertScope(edited('Status: draft', 'Status: final'), /"# Wallory – Specification \(MVP\)"/);
    assertScope(`Draft.\n${BASE}`, /"the text before the first heading"/);
  });

  it('treats a new, renamed or reordered section or feature as a structure change', () => {
    const structure = /changes the structure of its features and sections/;
    assertScope(edited('## Overview', '## Overview\n\n## Pricing\n\nFree.'), structure);
    assertScope(edited('## Core flows', '## Main flows'), structure);
    const f12 = edited('Photos per room.', 'Photos per room.\n\n### F12 Sharing\n\nShare.');
    assertScope(f12, structure);
    const reordered = BASE.replace('### F1 Properties and rooms', '### F9 Properties and rooms');
    assertScope(reordered, structure);
    const swapped = edited(
      '### F1 Properties and rooms\n\nA property has rooms.\n\n#### Acceptance\n\n- a room has a name\n\n### F2 Capturing photos\n\nPhotos per room.\n',
      '### F2 Capturing photos\n\nPhotos per room.\n\n### F1 Properties and rooms\n\nA property has rooms.\n\n#### Acceptance\n\n- a room has a name\n',
    );
    assertScope(swapped, structure);
  });

  it('sees an F heading moved out of the MVP features or added in another section', () => {
    const structure = /changes the structure/;
    assertScope(inCoreFlows(['### F3 Flows of F3', 'x']), structure);
    const moved = edited('### F2 Capturing photos\n\nPhotos per room.\n\n', '').replace(
      'Add a room.\n',
      'Add a room.\n\n### F2 Capturing photos\n\nPhotos per room.\n',
    );
    assertScope(moved, structure);
  });

  it('treats an unnamed section, also of another product, as scope', () => {
    const before = '# Other\n\n## Pricing\n\nFree.\n\n## Core flows\n\nA.\n';
    const after = before.replace('Free.', 'Paid.');
    const path = 'docs/specs/other/spec.md';
    const result = founderGateSplit([path], () => ({ before, after }));
    assert.deepEqual(result.scope, [`${path} changes the scope section "## Pricing"`]);
    assertTeam(before.replace('A.', 'B.'), { before });
  });

  it('keeps a feature body team only directly under ## MVP features', () => {
    // A level-1 heading ends the reach of "## MVP features".
    const before = '## MVP features\n\n# Part two\n\n### F1 Rooms\n\nA.\n';
    assertScope(before.replace('A.', 'B.'), /the scope section "### F1 Rooms"/, { before });
  });
});

describe('the data model from the beta on (ADR-0024, point 5)', () => {
  it('is founder outright, not a scope change', () => {
    const after = edited('Property, Room.', 'Property, Room, Photo.');
    assert.deepEqual(split(after, { phase: 'beta' }), {
      founder: [
        `${SPEC} changes the section "## Data model", which only the founder merges from the beta on`,
      ],
      scope: [],
    });
    const renamed = edited('## Data model', '## Data');
    assert.equal(split(renamed, { phase: 'beta' }).founder.length, 1);
  });

  it('covers every section under it: an ### F<n> there, and a second ## Data model', () => {
    const before = edited('By room.', 'By room.\n\n### F3 Photo table\n\nColumns.');
    const feature = before.replace('Columns.', 'Columns and an index.');
    assert.equal(split(feature, { before, phase: 'beta' }).founder.length, 1);
    assert.equal(split(feature, { before }).scope.length, 1, 'before the beta: scope');
    const second = `${BASE}\n## Data model\n\nMore.\n`;
    const changed = second.replace('More.', 'Less.');
    assert.equal(split(changed, { before: second, phase: 'beta' }).founder.length, 1);
    assert.equal(split(second, { phase: 'beta' }).founder.length, 1, 'a second ## Data model');
  });

  it('leaves the other team sections with the team from the beta on', () => {
    assertTeam(inCoreFlows(['Delete a room.']), { phase: 'beta' });
  });
});

describe('the plain-text rule (ADR-0024, point 2)', () => {
  const notPlain = /with text that is not plain/;

  it('normalises CR and CRLF before splitting, so a hidden heading is a structure change', () => {
    assertScope(edited('Add a room.', 'Add a room.\r## Decisions\rx'), /structure/);
    assertScope(edited('Add a room.', 'Add a room.\r\n## Decisions\r\nx'), /structure/);
    const crlf = BASE.replaceAll('\n', '\r\n');
    assertTeam(crlf.replace('Add a room.', 'Add a room, then a photo.'), { before: crlf });
  });

  it('treats an ATX heading with a tab as a heading', () => {
    assertScope(inCoreFlows(['##\tDecisions']), /structure/);
  });

  it('rejects Setext underlines, also after list and quote markers', () => {
    for (const lines of [
      ['Title', '==='],
      ['Title', '---'],
      ['Title', '  ===  '],
      ['> ==='],
      ['- ==='],
      ['1. foo', '    ==='],
    ]) {
      assertScope(inCoreFlows(lines), notPlain);
    }
  });

  it('rejects headings inside list items, quotes and continuation lines', () => {
    for (const lines of [
      ['- ## Decisions'],
      ['1. ## X'],
      ['> ## X'],
      ['>    ## X'],
      ['>\t## X'],
      ['- foo', '    ## X'],
      ['    # indented'],
    ]) {
      assertScope(inCoreFlows(lines), /a heading inside a list item/);
    }
  });

  it('rejects raw HTML', () => {
    for (const lines of [
      ['<!-- hidden'],
      ['a <!-- hidden --> b'],
      ['-->'],
      ['text <h2>X</h2>'],
      ['text <details>'],
      ['text <SUMMARY>'],
      ['<div>'],
      ['<?php'],
      ['  <x'],
      ['- <span>'],
    ]) {
      assertScope(inCoreFlows(lines), notPlain);
    }
  });

  it('rejects code fences that do not balance', () => {
    for (const lines of [
      ['```', 'code'],
      ['~~~', 'code'],
      ['````', 'code', '```'],
      ['```', 'code', '``` js'],
      ['```', 'code', '    ```'],
      ['```', 'code', '~~~'],
      ['- x', '  - ```', 'code', '```', '```'],
    ]) {
      assertScope(inCoreFlows(lines), /a code fence that is not closed/);
    }
  });

  it('rejects link reference definitions, also in a continuation line', () => {
    for (const lines of [['[a]: /u'], ['   [a]: /u'], ['- x', '    [a]: /u']]) {
      assertScope(inCoreFlows(lines), /a link reference definition/);
    }
  });

  it('rejects `]:` anywhere, so a label over several lines is seen too', () => {
    for (const lines of [['[a', 'b]: /u'], ['see [x]: here'], ['- [ ]: task']]) {
      assertScope(inCoreFlows(lines), /`\]:` \(a link reference definition\)/);
    }
  });

  it('rejects a backtick run with a backtick in its info string, which is no fence opener', () => {
    for (const lines of [['``` a`b', '```'], ['```a```'], ['- ```` x ` y'], ['>   ``` `']]) {
      assertScope(inCoreFlows(lines), /a backtick fence with a backtick in its info string/);
    }
    assertTeam(inCoreFlows(['~~~ a`b', 'x', '~~~']));
  });

  it('applies to a feature body and the data model too', () => {
    assertScope(edited('A property has rooms.', 'A property has rooms.\n- ## Decisions'), notPlain);
    assertScope(edited('Property, Room.', 'Property, Room.\n<!--'), notPlain);
  });
});

describe('plainTextProblem', () => {
  it('is null for plain text', () => {
    const plain = '## Core flows\n\n- a\n- b\n\n#### Sub\n\n1. x\n> quote\n';
    assert.equal(plainTextProblem(plain), null);
    assert.equal(plainTextProblem('Use `a` and **b**, see [F1](#f1-properties).'), null);
  });

  it('names the construct and its line', () => {
    assert.match(plainTextProblem('a\n\n- ## X') ?? '', /line 3/);
    assert.match(plainTextProblem('a\n---') ?? '', /Setext underline or `---` on line 2/);
    assert.match(plainTextProblem('a\n<p>') ?? '', /line starting with `<` on line 2/);
  });
});
