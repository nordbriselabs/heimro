import { describe, expect, it } from '@jest/globals';

import type { BackupReport } from '../../../services/backup/backup-service';
import {
  readSafetyBackups,
  readSafetyZipState,
  type SafetyBackupEntry,
  type SafetyBackupList,
} from '../../../services/backup/safety-backup-list';
import { createNobleSha256 } from '../../../services/backup/sha256';
import { fakeMarkerFiles } from '../../../test-support/fake-backup-step-files';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import {
  cutShortZip,
  storedZip,
  storedZipWithManifest,
  type StoredZipContent,
} from '../../../test-support/stored-zip';

// Synthetic data only. `readWithReports` compares the entries and their bytes before and after.

const BACKUPS = `${FAKE_DOCUMENT_DIRECTORY}/backups`;
const SAFETY = `${BACKUPS}/safety`;
const SAFETY_ZIP = `${SAFETY}/safety.zip`;
const DAY = 86_400_000;
const NOW = Date.UTC(2027, 5, 1);
const MADE_AT = NOW - 10 * DAY;
const KEPT_AT = NOW - 5 * DAY;
const KEPT_ZIP = `${SAFETY}/kept-${KEPT_AT}.zip`;

const madeAt = (createdAt: number, content: StoredZipContent = {}): Uint8Array =>
  storedZip({ ...content, createdAt });

function snapshotOf(files: FakeLeftoverFiles): (readonly [string, Uint8Array | undefined])[] {
  return files
    .entries()
    .map((entry) => [entry, files.bytesOf(`${FAKE_DOCUMENT_DIRECTORY}/${entry}`)] as const);
}

/** Reads the model and checks that nothing changed, no file stays open and no report has a path. */
async function readWithReports(
  files: FakeLeftoverFiles,
): Promise<{ readonly result: SafetyBackupList; readonly reports: BackupReport[] }> {
  const before = snapshotOf(files);
  const reports: BackupReport[] = [];
  const { openForReading, openCount } = fakeMarkerFiles(files);
  const { documentDirectory, kind, list, readEnd, readStart, size } = files;
  const result = await readSafetyBackups({
    files: { documentDirectory, kind, list, readEnd, readStart, size, openForReading },
    createSha256: createNobleSha256,
    now: () => NOW,
    report: (report) => reports.push(report),
  });
  expect(snapshotOf(files)).toEqual(before);
  expect(openCount()).toBe(0);
  expect(JSON.stringify(reports)).not.toContain('/');
  return { result, reports };
}

async function read(files: FakeLeftoverFiles): Promise<readonly SafetyBackupEntry[]> {
  const { result } = await readWithReports(files);
  if (result.status !== 'read') throw new Error('test: expected a list');
  return result.entries;
}

async function readOne(path: string, bytes: Uint8Array): Promise<SafetyBackupEntry> {
  const files = createFakeLeftoverFiles();
  files.addFile(path, bytes);
  const [entry, ...others] = await read(files);
  if (entry === undefined || others.length > 0) throw new Error('test: expected one entry');
  return entry;
}

describe('the list', () => {
  it('is empty without backups/, without backups/safety/ and with nothing in it', async () => {
    const files = createFakeLeftoverFiles();
    expect(await read(files)).toEqual([]);
    files.addDirectory(BACKUPS);
    expect(await read(files)).toEqual([]);
    files.addDirectory(SAFETY);
    expect(await read(files)).toEqual([]);
  });

  it('holds safety.zip, then every kept ZIP, the latest first', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${SAFETY}/kept-9.zip`, madeAt(MADE_AT));
    files.addFile(`${SAFETY}/kept-1000.zip`, madeAt(MADE_AT));
    files.addFile(SAFETY_ZIP, madeAt(MADE_AT));
    files.addFile(`${SAFETY}/kept-200.zip`, cutShortZip());

    const entries = await read(files);

    expect(entries.map(({ backup }) => backup)).toEqual([
      'safety',
      { keptAt: 1000 },
      { keptAt: 200 },
      { keptAt: 9 },
    ]);
  });

  it('never holds pending.zip, a partial or a foreign name', async () => {
    const files = createFakeLeftoverFiles();
    for (const name of [
      'pending.zip',
      'pending.zip.partial',
      'safety.zip.partial',
      'kept-007.zip',
      'kept-1.zip.partial',
      'other.zip',
    ]) {
      files.addFile(`${SAFETY}/${name}`, madeAt(MADE_AT));
    }
    expect(await read(files)).toEqual([]);
  });

  it('leaves out a link or a folder under a known name', async () => {
    const files = createFakeLeftoverFiles();
    files.addLink(SAFETY_ZIP);
    files.addDirectory(`${SAFETY}/kept-1.zip`);
    const { result, reports } = await readWithReports(files);
    expect(result).toEqual({ status: 'read', entries: [] });
    expect(reports).toEqual([
      { name: 'EntryTypeRefusedError', code: 'entryTypeRefused', step: 'safety-backup-list' },
    ]);
  });

  it('leaves out a ZIP that went away after the listing', async () => {
    const files = createFakeLeftoverFiles();
    files.addDirectory(SAFETY);
    const listed: FakeLeftoverFiles = {
      ...files,
      list: (path) => [...files.list(path), 'safety.zip'],
    };
    expect(await read(listed)).toEqual([]);
  });
});

describe('a folder that cannot be read', () => {
  it.each([
    ['kind', BACKUPS],
    ['kind', SAFETY],
    ['list', SAFETY],
  ] as const)('is a state of its own if %s of %s fails', async (operation, path) => {
    const files = createFakeLeftoverFiles();
    files.addFile(SAFETY_ZIP, madeAt(MADE_AT));
    files.failOn(operation, path);
    const { result, reports } = await readWithReports(files);
    expect(result).toEqual({ status: 'unreadable' });
    expect(reports).toEqual([{ name: 'Error', code: 'error', step: 'safety-backup-list' }]);
  });

  it('is a state of its own if a link or a file has its name', async () => {
    const withLink = createFakeLeftoverFiles();
    withLink.addLink(SAFETY);
    expect((await readWithReports(withLink)).result).toEqual({ status: 'unreadable' });
    const withFile = createFakeLeftoverFiles();
    withFile.addFile(BACKUPS);
    expect((await readWithReports(withFile)).result).toEqual({ status: 'unreadable' });
  });
});

describe('an intact ZIP', () => {
  it.each([
    ['safety.zip', SAFETY_ZIP, 'safety'],
    ['a kept ZIP', KEPT_ZIP, { keptAt: KEPT_AT }],
  ])('%s has its size, the date of its data and every action', async (_name, path, backup) => {
    const bytes = madeAt(MADE_AT);
    expect(await readOne(path, bytes)).toEqual({
      backup,
      date: { kind: 'data-from', at: MADE_AT },
      canShareAndRestore: true,
      sizeInBytes: bytes.length,
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it('has its date also with a schema newer than the app', async () => {
    const bytes = madeAt(MADE_AT, { schemaVersion: 999 });
    expect((await readOne(SAFETY_ZIP, bytes)).date).toEqual({ kind: 'data-from', at: MADE_AT });
  });

  it('shows when it was set aside if its manifest is no manifest', async () => {
    const bytes = storedZipWithManifest('{}');
    expect((await readOne(KEPT_ZIP, bytes)).date).toEqual({ kind: 'set-aside', at: KEPT_AT });
    expect(await readOne(SAFETY_ZIP, bytes)).toMatchObject({
      date: null,
      canShareAndRestore: true,
    });
  });

  it.each([0, -1, Date.UTC(2026, 10, 1) - 1, NOW + 1, 8.64e15])(
    'does not show the date %d of its manifest',
    async (createdAt) => {
      const bytes = madeAt(createdAt);
      expect((await readOne(SAFETY_ZIP, bytes)).date).toBeNull();
      expect((await readOne(KEPT_ZIP, bytes)).date).toEqual({ kind: 'set-aside', at: KEPT_AT });
    },
  );

  // The clock was wrong when it was set aside (#514).
  it.each([0, Date.UTC(2026, 10, 1) - 1, NOW + 1])(
    'has no date if its name says that it was set aside at %d',
    async (keptAt) => {
      const entry = await readOne(`${SAFETY}/kept-${keptAt}.zip`, madeAt(0));
      expect(entry).toMatchObject({ backup: { keptAt }, date: null, canShareAndRestore: true });
    },
  );

  it.each([Date.UTC(2026, 10, 1), NOW])('shows the date %d of its manifest', async (at) => {
    expect((await readOne(SAFETY_ZIP, madeAt(at))).date).toEqual({ kind: 'data-from', at });
  });

  it('stays without its date if the manifest cannot be read', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(SAFETY_ZIP, madeAt(MADE_AT));
    const { readEnd, readStart } = files;
    const { openForReading } = fakeMarkerFiles(files);
    const reports: BackupReport[] = [];
    let closed = 0;
    const result = await readSafetyBackups({
      files: {
        ...files,
        readEnd,
        readStart,
        openForReading: (path) => ({
          ...openForReading(path),
          readBytes: () => Promise.reject(new Error(`no ${path}`)),
          close: () => {
            closed += 1;
          },
        }),
      },
      createSha256: createNobleSha256,
      now: () => NOW,
      report: (report) => reports.push(report),
    });
    expect(result).toMatchObject({
      status: 'read',
      entries: [{ backup: 'safety', date: null, canShareAndRestore: true }],
    });
    expect(closed).toBe(1);
    expect(reports).toEqual([{ name: 'Error', code: 'error', step: 'safety-backup-list' }]);
  });
});

describe('a ZIP that can only be deleted', () => {
  it('is one without an intact end, an empty one included', async () => {
    const cut = cutShortZip(4, { createdAt: MADE_AT });
    expect(await readOne(KEPT_ZIP, cut)).toMatchObject({
      date: { kind: 'set-aside', at: KEPT_AT },
      canShareAndRestore: false,
      sizeInBytes: cut.length,
    });
    expect(await readOne(SAFETY_ZIP, new Uint8Array())).toMatchObject({
      date: null,
      canShareAndRestore: false,
      sizeInBytes: 0,
    });
  });

  it('is one whose end cannot be read, with its size', async () => {
    const files = createFakeLeftoverFiles();
    const bytes = madeAt(MADE_AT);
    files.addFile(SAFETY_ZIP, bytes);
    files.addFile(KEPT_ZIP, bytes);
    files.failOn('readEnd', SAFETY_ZIP);
    const { result, reports } = await readWithReports(files);
    expect(result).toMatchObject({
      status: 'read',
      entries: [
        {
          backup: 'safety',
          date: null,
          canShareAndRestore: false,
          sizeInBytes: bytes.length,
          fingerprint: null,
        },
        { backup: { keptAt: KEPT_AT }, canShareAndRestore: true },
      ],
    });
    expect(reports).toHaveLength(1);
  });

  it('is one that cannot be looked at at all', async () => {
    const files = createFakeLeftoverFiles();
    files.addFile(KEPT_ZIP, madeAt(MADE_AT));
    files.failOn('kind', KEPT_ZIP);
    files.failOn('size', KEPT_ZIP);
    files.failOn('readEnd', KEPT_ZIP);
    expect(await read(files)).toEqual([
      {
        backup: { keptAt: KEPT_AT },
        date: { kind: 'set-aside', at: KEPT_AT },
        canShareAndRestore: false,
        sizeInBytes: null,
        fingerprint: null,
      },
    ]);
  });
});

describe('the state a delete recognises', () => {
  const stateOf = (bytes: Uint8Array): { size: number | null; fingerprint: string | null } => {
    const files = createFakeLeftoverFiles();
    files.addFile(SAFETY_ZIP, bytes);
    const { sizeInBytes, fingerprint } = readSafetyZipState('safety', {
      files,
      createSha256: createNobleSha256,
      reportError: () => undefined,
    });
    return { size: sizeInBytes, fingerprint };
  };

  it('is the one of the entry, read again', async () => {
    const bytes = madeAt(MADE_AT);
    const { sizeInBytes, fingerprint } = await readOne(SAFETY_ZIP, bytes);
    expect(stateOf(bytes)).toEqual({ size: sizeInBytes, fingerprint });
  });

  it('differs for another backup of the same size, also if both are cut short', () => {
    const one = madeAt(MADE_AT);
    const other = madeAt(MADE_AT + 1);
    expect(one).toHaveLength(other.length);
    expect(stateOf(one).fingerprint).not.toBe(stateOf(other).fingerprint);
    expect(stateOf(one.slice(0, -4)).fingerprint).not.toBe(stateOf(other.slice(0, -4)).fingerprint);
  });

  it('differs for the same backup cut short, also where only the size tells', () => {
    const zeros = (length: number): Uint8Array => new Uint8Array(length);
    expect(stateOf(madeAt(MADE_AT)).fingerprint).not.toBe(
      stateOf(madeAt(MADE_AT).slice(0, -4)).fingerprint,
    );
    expect(stateOf(zeros(10_000)).fingerprint).not.toBe(stateOf(zeros(10_001)).fingerprint);
  });

  it('has no fingerprint and no intact end if the start cannot be read', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(SAFETY_ZIP, madeAt(MADE_AT));
    files.failOn('readStart', SAFETY_ZIP);
    const state = readSafetyZipState('safety', {
      files,
      createSha256: createNobleSha256,
      reportError: () => undefined,
    });
    expect(state).toEqual({
      sizeInBytes: madeAt(MADE_AT).length,
      endsIntact: false,
      fingerprint: null,
    });
  });
});
