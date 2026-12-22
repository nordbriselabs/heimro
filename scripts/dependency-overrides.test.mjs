// The security overrides in `pnpm-workspace.yaml` give three packages a dependency that is a major
// version newer than the one they ask for (#278). These tests run the calling packages on it, so
// an incompatible version fails here and not in an iOS prebuild. The input that triggered the
// advisory is included where the old version contained the vulnerable code. All three newer
// versions are ES modules that a CommonJS package loads with `require`.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);

/** A minimal DOM node as css-select's default adapter (domutils) reads it. */
function element(name, attribs = {}, children = []) {
  const node = { type: 'tag', name, attribs, children, parent: null, next: null, prev: null };
  children.forEach((child, index) => {
    child.parent = node;
    child.prev = children[index - 1] ?? null;
    child.next = children[index + 1] ?? null;
  });
  return node;
}

test('css-select selects with the overridden css-what', () => {
  const { selectAll } = require('css-select');
  const style = element('style');
  const path = element('path', { id: 'one', class: 'x', fill: 'red' });
  const circle = element('circle', { stroke: 'blue' });
  const group = element('g', {}, [circle]);
  const svg = element('svg', {}, [style, path, group]);

  assert.deepEqual(selectAll('style', svg), [style]);
  assert.deepEqual(selectAll('*[color], *[fill], *[stroke]', svg), [path, circle]);
  assert.deepEqual(selectAll('svg > g circle, #one.x', svg), [path, circle]);
  assert.deepEqual(selectAll('path + g:has(circle), path:not(.x)', svg), [group]);
});

test('css-what parses deeply nested selectors (GHSA-2xp8-p559-r942)', () => {
  const cssWhat = createRequire(require.resolve('css-select'))('css-what');
  const depth = 20_000;

  assert.doesNotThrow(() => cssWhat.parse(`${':not('.repeat(depth)}a${')'.repeat(depth)}`));
});

test('xcode and simple-plist read and write with the overridden plist', () => {
  const plist = require('simple-plist');
  const xcode = require('xcode');
  const folder = mkdtempSync(join(tmpdir(), 'heimro-overrides-'));
  try {
    const value = { _XCCurrentVersionName: 'B.xcdatamodel', n: 1, ok: true, list: ['a', 'ü'] };
    const model = join(folder, 'M.xcdatamodeld');
    mkdirSync(model);
    plist.writeFileSync(join(model, '.xccurrentversion'), value);
    assert.deepEqual(plist.readFileSync(join(model, '.xccurrentversion')), value);
    writeFileSync(join(model, 'A.xcdatamodel'), '');
    writeFileSync(join(model, 'B.xcdatamodel'), '');

    // The only place where xcode uses simple-plist.
    const project = xcode.project(join(folder, 'project.pbxproj'));
    project.hash = {
      project: {
        objects: {
          PBXGroup: { G: { children: [] }, G_comment: 'Resources' },
          PBXSourcesBuildPhase: { S: { files: [] }, S_comment: 'Sources' },
          PBXBuildFile: {},
          PBXFileReference: {},
          XCVersionGroup: {},
        },
      },
    };
    const file = project.addDataModelDocument(model, 'Resources');
    assert.equal(file.models.length, 2);
    assert.match(file.currentModel.path, /B[.]xcdatamodel/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('jsdom parses and serializes with the overridden parse5 (GHSA-wp8c-jm64-5g84)', () => {
  const { JSDOM } = require('jsdom');
  const html = '<p id="a">x &amp; y</p><template><b>t</b></template>';
  const { document } = new JSDOM(html).window;

  assert.equal(document.getElementById('a').textContent, 'x & y');
  assert.equal(document.documentElement.outerHTML.includes('<template><b>t</b></template>'), true);
  // Two consecutive low surrogates threw a RangeError before parse5 8.1.1.
  assert.doesNotThrow(() => new JSDOM('<p>\uDC00\uDC00</p>'));
});
