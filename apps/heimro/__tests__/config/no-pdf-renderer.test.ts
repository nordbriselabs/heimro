// Guard 7 of ADR-0060 §9: Heimro never parses, renders or executes a PDF itself. A PDF goes to the
// system's viewer (`modules/document-viewer`), so the app lists no WebView and no PDF package. A
// package that belongs on this list needs a new ADR, not a change of this test.
import { describe, expect, it } from '@jest/globals';

import packageJson from '../../package.json';

/** The packages the app must not list. */
const REFUSED_PACKAGES: readonly string[] = [
  // WebViews
  'react-native-webview',
  '@react-native-community/webview',
  'react-native-wkwebview-reborn',
  '@expo/dom-webview',
  // PDF views and renderers for React Native
  'react-native-pdf',
  'react-native-pdf-jsi',
  'react-native-pdf-light',
  'react-native-pdf-renderer',
  'react-native-pdf-viewer',
  'react-native-view-pdf',
  'react-native-pdf-thumbnail',
  'rn-pdf-reader-js',
  '@kishannareshpal/expo-pdf',
  'react-native-pspdfkit',
  '@nutrient-sdk/react-native',
  '@pdftron/react-native-pdf',
  // PDF engines in JavaScript or WebAssembly
  'pdfjs-dist',
  'pdfjs',
  'react-pdf',
  '@react-pdf-viewer/core',
  'mupdf',
  '@hyzyla/pdfium',
];

type DependencyLists = Readonly<Record<string, unknown>>;

/** The refused packages that `manifest` lists under any kind of dependency. */
function refusedIn(manifest: DependencyLists): string[] {
  const listed = [
    manifest.dependencies,
    manifest.devDependencies,
    manifest.peerDependencies,
    manifest.optionalDependencies,
  ].flatMap((list) => Object.keys(list ?? {}));
  return REFUSED_PACKAGES.filter((name) => listed.includes(name));
}

describe('the packages of the app (ADR-0060, guard 7)', () => {
  it('hold no WebView and nothing that renders a PDF', () => {
    expect(refusedIn(packageJson)).toEqual([]);
  });

  it.each(REFUSED_PACKAGES)('would fail on %s', (name) => {
    expect(refusedIn({ dependencies: { [name]: '1.0.0' } })).toEqual([name]);
    expect(refusedIn({ devDependencies: { [name]: '1.0.0' } })).toEqual([name]);
  });
});
