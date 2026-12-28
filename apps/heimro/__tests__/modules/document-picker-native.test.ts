// The native files of `document-picker` read as text. CI builds neither Swift nor Kotlin, so the rules
// of ADR-0044 "Allowed use" and "Fallback" are checked on the sources. This proves neither that they
// compile nor how they behave; the device checks in #59 do. Each rule is also run on a broken line,
// so it is known to catch it.
import { describe, expect, it, jest } from '@jest/globals';
import { STORAGE_RESERVE_BYTES } from '@nordbrise/home-core';

/** The parts of Node's `fs` the test uses; the app's types leave Node out (`tsconfig.json`). */
interface NodeFs {
  readdirSync(path: string, options: { recursive: true }): string[];
  readFileSync(path: string, encoding: 'utf8'): string;
}

const { readdirSync, readFileSync } = jest.requireActual<NodeFs>('node:fs');

declare const __dirname: string;
const MODULE_ROOT = `${__dirname}/../../modules/document-picker`;

const KOTLIN_FILE = 'android/src/main/java/expo/modules/documentpicker/DocumentPickerModule.kt';
const SWIFT_FILE = 'ios/DocumentPickerModule.swift';

const read = (path: string): string => readFileSync(`${MODULE_ROOT}/${path}`, 'utf8');

/** What native source may not name at all, comments included. */
const FORBIDDEN: readonly RegExp[] = [
  // A lasting read permission.
  /takePersistableUriPermission|PERSISTABLE/i,
  /bookmark/i,
  /startAccessingSecurityScopedResource/,
  // The name, type or size another app reports.
  /DISPLAY_NAME|OpenableColumns|contentResolver\.(?:query|getType)|getType\(/,
  /lastPathComponent(?!\(\))|pathExtension|suggestedFilename/,
  // A type filter or more than one file.
  /EXTRA_MIME_TYPES|EXTRA_ALLOW_MULTIPLE|allowsMultipleSelection = true/,
  // Another dialog than the one ADR-0044 names.
  /ACTION_GET_CONTENT/,
  // The network, permissions and logs.
  /URLSession|HttpURLConnection|openConnection|java\.net|okhttp|NWConnection/i,
  /requestPermissions|askForPermissions|Manifest\.permission/,
  /\bLog\.|\bprint(?:ln)?\(|NSLog|os_log|logger/,
];

const violations = (source: string): string[] =>
  FORBIDDEN.filter((pattern) => pattern.test(source)).map(String);

// The lines of the Kotlin file that #635 rests on.
const OPEN_DOCUMENT = 'val input = openDocument(context, uri)';
const OWN_PROVIDER_CHECK =
  'if (isOwnAuthority(context.packageName, authority)) throw DocumentPickerException(UNREADABLE)';
const RESERVE_CHECK = 'requireFreeSpace(output, count)';
const WRITE = 'writeAll(output, buffer, count)';

/** Whether `source` holds every one of `parts`, the first occurrences in this order. */
function holdsInOrder(source: string, parts: readonly string[]): boolean {
  const positions = parts.map((part) => source.indexOf(part));
  return positions.every(
    (position, index) => position >= 0 && position > (positions[index - 1] ?? -1),
  );
}

/** Whether a URI of Heimro's own providers, also one with a user id, is refused before the open. */
const refusesOwnProviders = (source: string): boolean =>
  holdsInOrder(source, [OWN_PROVIDER_CHECK, OPEN_DOCUMENT]) &&
  holdsInOrder(source, [
    "val provider = authority.substringAfterLast('@')",
    'return provider == packageName || provider.startsWith("$packageName.")',
  ]);

/** Whether every write is preceded by the check of the free space, with the reserve of the app. */
const keepsReserve = (source: string): boolean =>
  holdsInOrder(source, [
    RESERVE_CHECK,
    WRITE,
    'val space = Os.fstatvfs(output)',
    'val freeBytes = space.f_bavail * space.f_frsize',
    'if (freeBytes - count < STORAGE_RESERVE_BYTES) throw DocumentPickerException(STORAGE_FULL)',
  ]) &&
  Number(/STORAGE_RESERVE_BYTES = ([\d_]+)L/.exec(source)?.[1]?.replaceAll('_', '')) ===
    STORAGE_RESERVE_BYTES;

describe('the native files of document-picker', () => {
  it('are one Kotlin and one Swift file, without a manifest that could ask for anything', () => {
    const files = readdirSync(MODULE_ROOT, { recursive: true });

    expect(files.filter((file) => /\.(?:kt|java)$/.test(file))).toEqual([KOTLIN_FILE]);
    expect(files.filter((file) => /\.(?:swift|m|mm|h)$/.test(file))).toEqual([SWIFT_FILE]);
    expect(files.filter((file) => file.endsWith('.xml'))).toEqual([]);
  });

  it.each([KOTLIN_FILE, SWIFT_FILE])('%s names nothing that ADR-0044 rules out', (file) => {
    expect(violations(read(file))).toEqual([]);
  });

  it.each([
    'resolver.takePersistableUriPermission(uri, flags)',
    'intent.addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)',
    'let data = try url.bookmarkData()',
    'url.startAccessingSecurityScopedResource()',
    'context.contentResolver.query(uri, null, null, null, null)',
    'context.contentResolver.getType(uri)',
    'let name = url.lastPathComponent',
    'let ending = url.pathExtension',
    'intent.putExtra(Intent.EXTRA_MIME_TYPES, types)',
    'intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)',
    'dialog.allowsMultipleSelection = true',
    'Intent(Intent.ACTION_GET_CONTENT)',
    'URLSession.shared.dataTask(with: url)',
    'java.net.URL(uri.toString()).openStream()',
    'Manifest.permission.READ_EXTERNAL_STORAGE',
    'Log.w(TAG, uri.toString())',
    'print(url)',
  ])('would fail on %s', (code) => {
    expect(violations(code)).not.toEqual([]);
  });

  it('open the dialog of ADR-0044 for one file of any type', () => {
    expect(read(KOTLIN_FILE)).toContain(
      'Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")',
    );
    expect(read(SWIFT_FILE)).toContain(
      'UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)',
    );
    expect(read(SWIFT_FILE)).toContain('dialog.allowsMultipleSelection = false');
  });

  it('use the same folder, ending and function name', () => {
    for (const file of [KOTLIN_FILE, SWIFT_FILE]) {
      const source = read(file);

      expect(source).toContain('Name("DocumentPicker")');
      expect(source).toContain('AsyncFunction("pickDocument")');
      expect(/(?:COPIES_FOLDER|copiesFolder) = "([^"]*)"/.exec(source)?.[1]).toBe('DocumentPicker');
      expect(/(?:COPY_ENDING|copyEnding) = "([^"]*)"/.exec(source)?.[1]).toBe('.bin');
    }
  });

  it('refuse the own providers of the app before the document is opened (Android)', () => {
    expect(refusesOwnProviders(read(KOTLIN_FILE))).toBe(true);
  });

  it.each([
    ['is missing', OWN_PROVIDER_CHECK, ''],
    ['comes after the open', OWN_PROVIDER_CHECK, `${OPEN_DOCUMENT}\n${OWN_PROVIDER_CHECK}`],
    ['keeps the user id', "authority.substringAfterLast('@')", 'authority'],
    ['also matches a longer package name', '"$packageName."', 'packageName'],
  ])('would fail if the check of the own providers %s', (_case, code, broken) => {
    const source = read(KOTLIN_FILE);
    expect(source).toContain(code);

    // A function, because `$` has a meaning in a replacement string.
    expect(refusesOwnProviders(source.replace(code, () => broken))).toBe(false);
  });

  it('keep the reserve of ADR-0012 §7 free before every write (Android)', () => {
    expect(keepsReserve(read(KOTLIN_FILE))).toBe(true);
  });

  it.each([
    ['is missing', RESERVE_CHECK, ''],
    ['comes after the write', `${RESERVE_CHECK}\n      ${WRITE}`, `${WRITE}\n${RESERVE_CHECK}`],
    ['is smaller', '200_000_000L', '200_000L'],
    ['ignores the bytes to write', 'freeBytes - count <', 'freeBytes <'],
  ])('would fail if the reserve %s', (_case, code, broken) => {
    const source = read(KOTLIN_FILE);
    expect(source).toContain(code);

    expect(keepsReserve(source.replace(code, () => broken))).toBe(false);
  });

  it('throw only codes that index.ts knows', () => {
    const known = [...read('index.ts').matchAll(/'(ERR_DOCUMENT_PICKER_\w+)'/g)].map(
      ([, code]) => code,
    );
    for (const file of [KOTLIN_FILE, SWIFT_FILE]) {
      const codes = [...read(file).matchAll(/"(ERR_\w+)"/g)].map(([, code]) => code);

      expect(codes.length).toBeGreaterThan(0);
      expect([...known, 'ERR_DOCUMENT_PICKER_FAILED']).toEqual(expect.arrayContaining(codes));
    }
  });
});
