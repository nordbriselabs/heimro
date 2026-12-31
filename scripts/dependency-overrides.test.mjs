// The security overrides in `pnpm-workspace.yaml` give some packages a dependency that is a major
// version newer than the one they ask for (#278, #532, #673). These tests run the calling packages
// on it, so an incompatible version fails here and not in an iOS prebuild. The input that triggered
// the advisory is included where the old version contained the vulnerable code. These newer versions
// are ES modules that a CommonJS package loads with `require`; glob and minimatch also ship a
// CommonJS build. The ws overrides stay within the major version (#677).
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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

test('css-select reads the tree with the overridden domutils as its default adapter', () => {
  const cssSelect = require('css-select');
  const text = { type: 'text', data: 'Hallo', parent: null, next: null, prev: null };
  const span = element('tspan', { id: 'one' }, [text]);
  const label = element('text', {}, [span]);
  const line = element('line');
  const svg = element('svg', {}, [label, line]);

  // The default export is `selectAll`; react-native-svg/css imports it.
  assert.deepEqual(cssSelect.default('text', svg), [label]);
  assert.deepEqual(cssSelect.selectAll(':contains("Hallo")', svg), [label, span]);
  assert.deepEqual(cssSelect.selectAll('line:last-child, text:first-child', svg), [label, line]);
  assert.deepEqual(cssSelect.selectAll('text ~ line, text + line', svg), [line]);
  // Nodes inside another given node are searched only once.
  assert.deepEqual(cssSelect.selectAll('[id="one"]', [svg, label]), [span]);
  assert.equal(cssSelect.selectOne('line', svg), line);
  assert.equal(cssSelect.is(span, 'text > #one'), true);
  assert.equal(cssSelect.is(line, 'text > #one'), false);
});

test('domutils walks deeply nested documents (GHSA-5pwf-qwq7-cwxj, GHSA-f3vc-4w2g-4762)', () => {
  const domutils = createRequire(require.resolve('css-select'))('domutils');
  const text = { type: 'text', data: 'x', parent: null, next: null, prev: null };
  const leaf = element('path', {}, [text]);
  let root = leaf;
  for (let depth = 0; depth < 20_000; depth++) root = element('g', {}, [root]);
  const isLeaf = (node) => node === leaf;

  // Compared with `===`: printing a tree this deep in a failure message would itself overflow.
  assert.ok(domutils.findOne(isLeaf, [root]) === leaf);
  assert.ok(domutils.existsOne(isLeaf, [root]));
  assert.equal(domutils.getText(root), 'x');
  assert.equal(domutils.textContent(root), 'x');
  assert.equal(domutils.innerText(root), 'x');
});

/**
 * Loads react-native-svg/css with a stub for `react-native`, whose Flow source Node cannot run.
 * XML parser, style code, adapter and css-select are the real ones.
 */
function loadSvgCss() {
  const url = 'heimro-stub:react-native';
  const source = `
    const stub = new Proxy(function () {}, {
      get: (target, key) => target[key] ?? (typeof key === 'symbol' ? undefined : stub),
      apply: () => stub,
    });
    module.exports = stub;`;
  const hooks = registerHooks({
    resolve: (specifier, context, next) =>
      specifier === 'react-native' ? { url, shortCircuit: true } : next(specifier, context),
    load: (loaded, context, next) =>
      loaded === url ? { format: 'commonjs', source, shortCircuit: true } : next(loaded, context),
  });
  try {
    const { parse } = require('react-native-svg');
    const { inlineStyles } = require('react-native-svg/css');
    // The same call as in SvgCss and SvgWithCss.
    return (xml) => parse(xml, inlineStyles);
  } finally {
    hooks.deregister();
  }
}

test('react-native-svg/css applies <style> with its own adapter on the overridden css-select', () => {
  const parseWithCss = loadSvgCss();
  const svg = parseWithCss(`<svg>
    <style>
      :root { --main: #123456 }
      path { fill: red; stroke-width: 2 }
      .a { fill: green }
      #one { fill: blue }
      g > circle { fill: yellow }
      path + rect[mask="m"] { fill: pink }
      g line { stroke: black }
      .own { fill: gray; stroke: gray !important }
      linearGradient { color: teal }
      lineargradient { color: navy }
    </style>
    <path class="a"/>
    <path class="a" id="one"/>
    <rect mask="m"/>
    <rect mask="m"/>
    <g><circle/><g><line/></g></g>
    <circle/>
    <path class="own" style="fill:orange;stroke:orange"/>
    <linearGradient/>
    <ellipse fill="var(--main)"/>
  </svg>`);
  // React elements; the first one is the `<style>`.
  const [, one, two, pink, plain, group, circle, own, gradient, ellipse] = svg.children;
  const [inner, nested] = group.props.children;

  assert.deepEqual(one.props.style, { fill: 'green', strokeWidth: '2' });
  assert.deepEqual(two.props.style, { fill: 'blue', strokeWidth: '2' });
  assert.deepEqual(pink.props.style, { fill: 'pink' });
  assert.equal(plain.props.style, undefined);
  assert.deepEqual(inner.props.style, { fill: 'yellow' });
  assert.deepEqual(nested.props.children[0].props.style, { stroke: 'black' });
  assert.equal(circle.props.style, undefined);
  // An inline style wins, except over `!important`.
  assert.deepEqual(own.props.style, { fill: 'orange', stroke: 'gray', strokeWidth: '2' });
  // `xmlMode`: tag names are case-sensitive.
  assert.deepEqual(gradient.props.style, { color: 'teal' });
  assert.equal(ellipse.props.fill, '#123456');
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

/** Runs `check` in a temporary folder that holds the given empty files. */
async function withFiles(files, check) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'heimro-overrides-')));
  try {
    for (const file of files) {
      mkdirSync(dirname(join(folder, file)), { recursive: true });
      writeFileSync(join(folder, file), '');
    }
    await check(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test('jest-config expands a project glob with the overridden glob', () =>
  // @jest/reporters and jest-runtime make the same call: `glob.sync(path, { windowsPathsNoEscape })`.
  withFiles(['packages/a/x.js', 'packages/b/x.js', 'other/x.js'], async (folder) => {
    const { normalize } = require('jest-config');
    const { options } = await normalize(
      { rootDir: folder, projects: ['<rootDir>/packages/*'] },
      { _: [], $0: '' },
    );
    assert.deepEqual(options.projects.toSorted(), [
      join(folder, 'packages/a'),
      join(folder, 'packages/b'),
    ]);
  }));

test('test-exclude finds files with the overridden glob and minimatch', () =>
  withFiles(
    ['src/a.js', 'src/.b.js', 'src/a.txt', 'src/skip/c.js', 'node_modules/d/index.js'],
    async (folder) => {
      const TestExclude = require('test-exclude');
      const files = new TestExclude({ cwd: folder, extension: ['.js'], exclude: ['src/skip'] });

      assert.deepEqual(files.globSync().toSorted(), ['src/.b.js', 'src/a.js']);
      assert.deepEqual((await files.glob()).toSorted(), ['src/.b.js', 'src/a.js']);
      assert.equal(files.shouldInstrument(join(folder, 'src/a.js')), true);
      assert.equal(files.shouldInstrument(join(folder, 'src/skip/c.js')), false);
    },
  ));

test('@expo/fingerprint ignores paths with the overridden minimatch', () => {
  const { isIgnoredPath } = require('@expo/fingerprint/build/utils/Path');
  const ignore = ['**/ios/Pods/**/*', '!**/ios/Pods/keep.txt'];

  assert.equal(isIgnoredPath('../app/ios/Pods/a/.b', ignore), true);
  assert.equal(isIgnoredPath('app/ios/Pods/keep.txt', ignore), false);
  assert.equal(isIgnoredPath('app/ios/Podfile', ignore), false);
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

test('the lockfile holds only fixed ws versions (GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525)', () => {
  const lockfile = readFileSync(new URL('../pnpm-lock.yaml', import.meta.url), 'utf8');
  // The `packages` section lists each version once, followed by its `resolution`.
  const versions = [...lockfile.matchAll(/^ {2}ws@(\d+)\.(\d+)\.(\d+):\n {4}resolution:/gm)].map(
    (match) => match.slice(1).map(Number),
  );
  const firstFixed = { 7: [5, 16], 8: [23, 4] };

  assert.deepEqual(versions.map(([major]) => major).toSorted(), [7, 8]);
  for (const [major, minor, patch] of versions) {
    const [fixedMinor, fixedPatch] = firstFixed[major];
    const fixed = minor > fixedMinor || (minor === fixedMinor && patch >= fixedPatch);
    assert.ok(fixed, `ws ${major}.${minor}.${patch} is vulnerable`);
  }
});

test("metro's server (ws 7) and jsdom's WebSocket (ws 8) exchange messages", async () => {
  const { default: createWebsocketServer } = require('metro/private/lib/createWebsocketServer');
  const { JSDOM } = require('jsdom');
  const sockets = createWebsocketServer({
    websocketServer: {
      onClientConnect: async (url) => ({ url }),
      onClientMessage: (client, message, send) => send(`${client.url} ${message}`),
    },
  });
  const server = createServer().on('upgrade', (request, socket, head) =>
    sockets.handleUpgrade(request, socket, head, (ws) => sockets.emit('connection', ws, request)),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { window } = new JSDOM();
  try {
    const client = new window.WebSocket(`ws://127.0.0.1:${server.address().port}/hot`);
    const answer = await new Promise((resolve, reject) => {
      client.onopen = () => client.send('Grüße');
      client.onmessage = (event) => resolve(event.data);
      client.onerror = () => reject(new Error('WebSocket failed'));
    });
    assert.equal(answer, '/hot Grüße');
  } finally {
    window.close();
    for (const ws of sockets.clients) ws.terminate();
    server.close();
  }
});
