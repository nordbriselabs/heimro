import { describe, expect, it, jest } from '@jest/globals';

import {
  foldersReplacedInSafeMode,
  isManualBackupFolderName,
  judgeManualBackupFolders,
  intactZipPathOf,
  keepPossiblyRestorable,
  keptManualBackupFolders,
  type JudgedManualBackupFolder,
  type ManualBackupFolder,
  type ManualBackupFolderState,
} from '../../../services/backup/manual-backup-folders';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { keepNewestBeforeAddendum } from '../../../test-support/keep-rule-before-addendum';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

// Synthetic data only. The judgement only reads: every test checks that the entries stay as they
// were.

const MANUAL = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual`;

/** Judges `backups/manual/`, checks that nothing changed and returns the folders and errors. */
function judge(files: FakeLeftoverFiles): { folders: ManualBackupFolder[]; errors: unknown[] } {
  const before = files.entries();
  const errors: unknown[] = [];
  const folders = judgeManualBackupFolders({
    files,
    manualFolder: MANUAL,
    reportReadError: (error) => errors.push(error),
  });
  expect(files.entries()).toEqual(before);
  return { folders, errors };
}

/** The state of a judged folder; fails the test for an unjudged one. */
function stateOf(folder: ManualBackupFolder): ManualBackupFolderState {
  if (folder.marking === 'unjudged') throw new Error('test: judged folder expected');
  return folder.state;
}

describe('isManualBackupFolderName', () => {
  it.each(['0', '5', '1798761600000', '9007199254740991'])('accepts %s', (name) => {
    expect(isManualBackupFolderName(name)).toBe(true);
  });

  it.each(['', '0100', '-5', '+5', '1.5', 'notes', '99999999999999999', '9007199254740993'])(
    'rejects "%s"',
    (name) => {
      expect(isManualBackupFolderName(name)).toBe(false);
    },
  );
});

describe('judgeManualBackupFolders', () => {
  it('finds nothing without backups/manual/', () => {
    expect(judge(createFakeLeftoverFiles())).toEqual({ folders: [], errors: [] });
  });

  it('finds nothing when backups/manual is a file', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(MANUAL);

    expect(judge(files)).toEqual({ folders: [], errors: [] });
  });

  it('judges each <ms> directory by its final-named ZIPs, in listing order', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());
    files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, cutShortZip());
    files.addFile(`${MANUAL}/2000/Wallory-Backup-2.zip.partial`, storedZip());
    files.addFile(`${MANUAL}/3000/Wallory-Backup.zip.partial`, storedZip());
    // A folder named `*.zip` is no finished backup.
    files.addDirectory(`${MANUAL}/4000/Wallory-Backup.zip`);
    // Not the app's: no `<ms>` name, or no directory.
    files.addFile(`${MANUAL}/0100/Wallory-Backup.zip`, storedZip());
    files.addFile(`${MANUAL}/5000`, storedZip());

    expect(judge(files)).toEqual({
      folders: [
        {
          path: `${MANUAL}/1000`,
          takenAt: 1000,
          marking: 'unmarked',
          state: { kind: 'intact', zipPath: `${MANUAL}/1000/Wallory-Backup.zip` },
        },
        {
          path: `${MANUAL}/2000`,
          takenAt: 2000,
          partial: 'next-to-zip',
          marking: 'unmarked',
          state: { kind: 'not-intact' },
        },
        {
          path: `${MANUAL}/3000`,
          takenAt: 3000,
          partial: 'alone',
          marking: 'unmarked',
          state: { kind: 'unfinished' },
        },
        {
          path: `${MANUAL}/4000`,
          takenAt: 4000,
          marking: 'unmarked',
          state: { kind: 'unfinished' },
        },
      ],
      errors: [],
    });
  });

  it('counts a folder as intact at its first intact ZIP and reads no further', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/a.zip`, cutShortZip());
    files.addFile(`${MANUAL}/1000/b.zip`, storedZip());
    files.addFile(`${MANUAL}/1000/c.zip`, storedZip());
    const readEnd = jest.spyOn(files, 'readEnd');

    const { folders, errors } = judge(files);

    expect(folders.map(stateOf)).toEqual([{ kind: 'intact', zipPath: `${MANUAL}/1000/b.zip` }]);
    expect(errors).toEqual([]);
    expect(readEnd.mock.calls.map(([path]) => path)).toEqual([
      `${MANUAL}/1000/a.zip`,
      `${MANUAL}/1000/b.zip`,
    ]);
  });

  it('counts a folder as unreadable, and reports it, when no ZIP is intact and one cannot be read', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/a.zip`, storedZip());
    files.addFile(`${MANUAL}/1000/b.zip`, cutShortZip());
    files.failOn('readEnd', `${MANUAL}/1000/a.zip`);

    const { folders, errors } = judge(files);

    expect(folders.map(stateOf)).toEqual([{ kind: 'unreadable' }]);
    expect(errors).toEqual([new Error('fake: readEnd failed')]);
  });

  it('still counts a folder as intact when another of its ZIPs cannot be read', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/a.zip`, storedZip());
    files.addFile(`${MANUAL}/1000/b.zip`, storedZip());
    files.failOn('readEnd', `${MANUAL}/1000/a.zip`);

    const { folders, errors } = judge(files);

    expect(folders.map(stateOf)).toEqual([{ kind: 'intact', zipPath: `${MANUAL}/1000/b.zip` }]);
    expect(errors).toHaveLength(1);
  });

  it.each([
    ['checking backups/manual/', 'kind', MANUAL],
    ['listing backups/manual/', 'list', MANUAL],
  ] as const)('throws when %s fails', (_label, operation, path) => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/a.zip`, storedZip());
    files.failOn(operation, path);

    expect(() =>
      judgeManualBackupFolders({ files, manualFolder: MANUAL, reportReadError: () => undefined }),
    ).toThrow(`fake: ${operation} failed`);
  });

  // ADR-0054, addendum point 4.
  it('skips and reports a folder that cannot be listed, and judges the others', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/a.zip`, storedZip());
    files.addFile(`${MANUAL}/2000/a.zip`, storedZip());
    files.failOn('list', `${MANUAL}/1000`);
    const skipped = jest.fn();
    const reported = jest.fn();

    const folders = judgeManualBackupFolders({
      files,
      manualFolder: MANUAL,
      reportReadError: reported,
      onSkippedEntry: skipped,
    });

    expect(folders.map(({ takenAt }) => takenAt)).toEqual([2000]);
    const error = new Error('fake: list failed');
    expect(reported.mock.calls).toEqual([[error]]);
    expect(skipped.mock.calls).toEqual([[`${MANUAL}/1000`, error]]);
  });

  describe('the marker normal-mode.mark (ADR-0034 §1)', () => {
    it('counts a folder as marked when the marker is a regular file', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());
      files.addFile(`${MANUAL}/1000/normal-mode.mark`);

      expect(judge(files)).toEqual({
        folders: [
          {
            path: `${MANUAL}/1000`,
            takenAt: 1000,
            marking: 'marked',
            state: { kind: 'intact', zipPath: `${MANUAL}/1000/Wallory-Backup.zip` },
          },
        ],
        errors: [],
      });
    });

    it('counts a folder as unmarked when the marker is missing', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());

      expect(judge(files).folders.map((folder) => folder.marking)).toEqual(['unmarked']);
    });

    it('counts a folder as unmarked when a directory sits at the marker name', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());
      files.addDirectory(`${MANUAL}/1000/normal-mode.mark`);

      expect(judge(files)).toEqual({
        folders: [
          {
            path: `${MANUAL}/1000`,
            takenAt: 1000,
            marking: 'unmarked',
            state: { kind: 'intact', zipPath: `${MANUAL}/1000/Wallory-Backup.zip` },
          },
        ],
        errors: [],
      });
    });

    it('counts a folder as unjudged, without a state, and reports it once when the marker cannot be checked', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());
      files.addFile(`${MANUAL}/1000/normal-mode.mark`);
      files.failOn('kind', `${MANUAL}/1000/normal-mode.mark`);
      const readEnd = jest.spyOn(files, 'readEnd');

      expect(judge(files)).toEqual({
        folders: [{ path: `${MANUAL}/1000`, takenAt: 1000, marking: 'unjudged', hasZip: true }],
        errors: [new Error('fake: kind failed')],
      });
      // Its ZIP is not read: an unjudged folder is kept whatever its ZIP.
      expect(readEnd).not.toHaveBeenCalled();
    });
  });

  // This case used to be a row of "throws when … fails" above ("checking a ZIP"): a throwing
  // `kind` of one `*.zip` made the whole judgement throw, so the cleanup deleted nothing at all.
  // ADR-0034 §1 changes that on purpose: the read is caught per folder, so one foreign entry (a
  // link named `*.zip`) can no longer block the cleanup of every other folder for good. The folder
  // itself becomes unjudged, and every caller keeps it (see the cleanup and lookup tests).
  it('makes only the folder of a ZIP whose kind throws unjudged, judges the others and does not throw', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/a.zip`, storedZip());
    files.addFile(`${MANUAL}/1000/normal-mode.mark`);
    files.addFile(`${MANUAL}/1000/b.zip`, storedZip());
    files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, cutShortZip());
    files.failOn('kind', `${MANUAL}/1000/b.zip`);

    expect(judge(files)).toEqual({
      folders: [
        { path: `${MANUAL}/1000`, takenAt: 1000, marking: 'unjudged', hasZip: true },
        {
          path: `${MANUAL}/2000`,
          takenAt: 2000,
          marking: 'unmarked',
          state: { kind: 'not-intact' },
        },
      ],
      errors: [new Error('fake: kind failed')],
    });
  });

  it('reports an unjudged folder once even when its marker and a ZIP both fail', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/a.zip`, storedZip());
    files.failOn('kind', `${MANUAL}/1000/normal-mode.mark`);
    files.failOn('kind', `${MANUAL}/1000/a.zip`);

    expect(judge(files)).toEqual({
      folders: [{ path: `${MANUAL}/1000`, takenAt: 1000, marking: 'unjudged', hasZip: true }],
      errors: [new Error('fake: kind failed')],
    });
  });

  it('skips and reports a <ms> entry whose own kind throws, and judges the others as without it', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());
    files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, storedZip());
    files.failOn('kind', `${MANUAL}/2000`);
    const list = jest.spyOn(files, 'list');

    expect(judge(files)).toEqual({
      folders: [
        {
          path: `${MANUAL}/1000`,
          takenAt: 1000,
          marking: 'unmarked',
          state: { kind: 'intact', zipPath: `${MANUAL}/1000/Wallory-Backup.zip` },
        },
      ],
      errors: [new Error('fake: kind failed')],
    });
    // Never followed: the skipped entry is not listed.
    expect(list.mock.calls.map(([path]) => path)).not.toContain(`${MANUAL}/2000`);
  });

  // ADR-0054, addendum point 5: only a *.partial that is provably cut short proves nothing is lost.
  describe('a *.partial that may be a finished backup', () => {
    it.each([
      ['ends intact', storedZip(), () => undefined, 'alone', 0],
      [
        'has an end that cannot be read',
        storedZip(),
        (files: FakeLeftoverFiles, path: string) => files.failOn('readEnd', path),
        'alone',
        1,
      ],
      [
        'has a type that cannot be read',
        storedZip(),
        (files: FakeLeftoverFiles, path: string) => files.failOn('kind', path),
        'alone',
        1,
      ],
      ['is cut short', cutShortZip(), () => undefined, undefined, 0],
      ['is empty', new Uint8Array(), () => undefined, undefined, 0],
      [
        'is a link',
        storedZip(),
        (files: FakeLeftoverFiles, path: string) => files.addLink(path),
        undefined,
        0,
      ],
    ] as const)('sees one that %s', (_case, bytes, arrange, partial, reported) => {
      const files = createFakeLeftoverFiles();
      const path = `${MANUAL}/1000/a.zip.partial`;
      files.addFile(path, bytes);
      arrange(files, path);

      const { folders, errors } = judge(files);

      expect(folders.map((folder) => folder.partial)).toEqual([partial]);
      expect(errors).toHaveLength(reported);
    });

    it('tells whether a regular *.zip is next to it, also in an unjudged folder', () => {
      const files = createFakeLeftoverFiles();
      for (const takenAt of [1000, 2000, 3000, 4000, 5000]) {
        files.addFile(`${MANUAL}/${takenAt}/a.partial`, storedZip());
      }
      files.addFile(`${MANUAL}/1000/a.zip`, storedZip());
      files.addFile(`${MANUAL}/2000/a.zip`, storedZip());
      files.addLink(`${MANUAL}/2000/normal-mode.mark`);
      // No backup the user could share: only the *.partial keeps these.
      files.addDirectory(`${MANUAL}/3000/a.zip`);
      files.addLink(`${MANUAL}/4000/a.zip`);
      files.addLink(`${MANUAL}/5000/normal-mode.mark`);
      const { folders } = judge(files);

      expect(folders.map(({ partial }) => partial)).toEqual([
        'next-to-zip',
        'next-to-zip',
        'alone',
        'alone',
        'alone',
      ]);
      const sets = keptManualBackupFolders(folders);
      expect(takenAtOf(sets.keepUnmarked)).toEqual([1000]);
      expect(takenAtOf(sets.keepUnjudged)).toEqual([2000]);
      expect(takenAtOf(sets.keepForPartial)).toEqual([3000, 4000, 5000]);
      expect(sets.kept).toEqual(folders);
      expect(foldersReplacedInSafeMode(folders)).toEqual([]);
    });
  });

  it('checks keep.mark only next to a *.zip and leaves marking and state alone (ADR-0048 §2)', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${MANUAL}/1000/normal-mode.mark`);
    files.addFile(`${MANUAL}/1000/a.zip`, cutShortZip());
    files.addLink(`${MANUAL}/1000/keep.mark`);
    files.addFile(`${MANUAL}/2000/a.zip`, cutShortZip());
    files.failOn('kind', `${MANUAL}/2000/keep.mark`);
    files.addFile(`${MANUAL}/3000/a.zip.partial`);
    files.failOn('kind', `${MANUAL}/3000/keep.mark`);

    const { folders, errors } = judge(files);

    expect(folders).toEqual([
      {
        path: `${MANUAL}/1000`,
        takenAt: 1000,
        keepMark: 'present',
        marking: 'marked',
        state: { kind: 'not-intact' },
      },
      {
        path: `${MANUAL}/2000`,
        takenAt: 2000,
        keepMark: 'unchecked',
        marking: 'unmarked',
        state: { kind: 'not-intact' },
      },
      {
        path: `${MANUAL}/3000`,
        takenAt: 3000,
        marking: 'unmarked',
        state: { kind: 'unfinished' },
      },
    ]);
    expect(errors).toHaveLength(2);
  });
});

describe('intactZipPathOf', () => {
  const place = { path: `${MANUAL}/1000`, takenAt: 1000 };

  it('gives the ZIP of an intact judged folder', () => {
    const zipPath = `${MANUAL}/1000/a.zip`;
    expect(
      intactZipPathOf({ ...place, marking: 'marked', state: { kind: 'intact', zipPath } }),
    ).toBe(zipPath);
  });

  it.each([{ kind: 'unreadable' }, { kind: 'not-intact' }, { kind: 'unfinished' }] as const)(
    'gives null for a judged folder that is $kind',
    (state) => {
      expect(intactZipPathOf({ ...place, marking: 'unmarked', state })).toBeNull();
    },
  );

  it('gives null for an unjudged folder', () => {
    expect(intactZipPathOf({ ...place, marking: 'unjudged', hasZip: true })).toBeNull();
  });
});

/** A judged folder `<ms>` in a given state, for the pure keep rule. */
function judgedFolder(
  takenAt: number,
  marking: JudgedManualBackupFolder['marking'],
  state: ManualBackupFolderState,
): JudgedManualBackupFolder {
  return { path: `${MANUAL}/${takenAt}`, takenAt, marking, state };
}

const INTACT = (takenAt: number): ManualBackupFolderState => ({
  kind: 'intact',
  zipPath: `${MANUAL}/${takenAt}/Wallory-Backup.zip`,
});
const NOT_INTACT: ManualBackupFolderState = { kind: 'not-intact' };
const UNREADABLE: ManualBackupFolderState = { kind: 'unreadable' };
const UNFINISHED: ManualBackupFolderState = { kind: 'unfinished' };

function takenAtOf(folders: readonly ManualBackupFolder[]): number[] {
  return folders.map((folder) => folder.takenAt);
}

describe('keepPossiblyRestorable (ADR-0054, addendum point 2)', () => {
  it('keeps nothing of nothing', () => {
    expect(keepPossiblyRestorable([])).toEqual([]);
  });

  it('keeps every intact and every unreadable folder, whatever its age, in input order', () => {
    const folders = [
      judgedFolder(3000, 'unmarked', INTACT(3000)),
      judgedFolder(20000, 'unmarked', UNFINISHED),
      judgedFolder(900, 'unmarked', INTACT(900)),
      judgedFolder(500, 'unmarked', UNREADABLE),
      judgedFolder(4000, 'unmarked', UNREADABLE),
    ];

    expect(takenAtOf(keepPossiblyRestorable(folders))).toEqual([3000, 900, 500, 4000]);
  });

  it('drops a cut-short folder only if an intact one is newer by <ms>, not by listing order or text', () => {
    const folders = [
      judgedFolder(900, 'unmarked', NOT_INTACT),
      judgedFolder(3000, 'unmarked', NOT_INTACT),
      judgedFolder(2000, 'unmarked', INTACT(2000)),
      judgedFolder(1000, 'unmarked', INTACT(1000)),
      judgedFolder(1500, 'unmarked', NOT_INTACT),
      judgedFolder(4000, 'unmarked', UNREADABLE),
    ];

    expect(takenAtOf(keepPossiblyRestorable(folders))).toEqual([3000, 2000, 1000, 4000]);
  });

  it('keeps every final-named ZIP and no unfinished folder when none is intact', () => {
    const folders = [
      judgedFolder(1000, 'marked', NOT_INTACT),
      judgedFolder(2000, 'marked', UNREADABLE),
      judgedFolder(3000, 'marked', UNFINISHED),
    ];

    expect(takenAtOf(keepPossiblyRestorable(folders))).toEqual([1000, 2000]);
  });
});

describe('keptManualBackupFolders (ADR-0034 §3)', () => {
  it('keeps nothing of nothing', () => {
    expect(keptManualBackupFolders([])).toEqual({
      keepMarked: [],
      keepUnmarked: [],
      keepUnjudged: [],
      keepForPartial: [],
      keepProtected: [],
      kept: [],
    });
  });

  it('applies the rule to each kind on its own and keeps every unjudged folder', () => {
    const unjudged: ManualBackupFolder = {
      path: `${MANUAL}/6000`,
      takenAt: 6000,
      marking: 'unjudged',
      hasZip: true,
    };
    const folders: ManualBackupFolder[] = [
      judgedFolder(1000, 'marked', INTACT(1000)),
      judgedFolder(2000, 'unmarked', INTACT(2000)),
      judgedFolder(3000, 'marked', INTACT(3000)),
      judgedFolder(4000, 'unmarked', NOT_INTACT),
      judgedFolder(5000, 'marked', UNFINISHED),
      unjudged,
      // An intact marked folder is newer, but none of its own kind.
      judgedFolder(2500, 'unmarked', NOT_INTACT),
      judgedFolder(2600, 'marked', NOT_INTACT),
    ];

    const sets = keptManualBackupFolders(folders);

    expect(takenAtOf(sets.keepMarked)).toEqual([1000, 3000]);
    expect(takenAtOf(sets.keepUnmarked)).toEqual([2000, 4000, 2500]);
    expect(sets.keepUnjudged).toEqual([unjudged]);
    expect(takenAtOf(sets.kept)).toEqual([1000, 2000, 3000, 4000, 6000, 2500]);
  });

  // B8 (`previous-backup-deletion.ts`) builds on these lists: each keeps the order of its input,
  // also when the kinds are mixed and the input is not sorted by <ms>.
  it('keeps the input order in kept, keepMarked and keepUnjudged with mixed, unsorted input', () => {
    const unjudged = (takenAt: number): ManualBackupFolder => ({
      path: `${MANUAL}/${takenAt}`,
      takenAt,
      marking: 'unjudged',
      hasZip: true,
    });
    const folders: ManualBackupFolder[] = [
      unjudged(9000),
      judgedFolder(7000, 'marked', NOT_INTACT),
      judgedFolder(2000, 'unmarked', INTACT(2000)),
      unjudged(1000),
      judgedFolder(5000, 'marked', INTACT(5000)),
      judgedFolder(8000, 'marked', UNREADABLE),
      unjudged(4000),
      judgedFolder(3000, 'marked', INTACT(3000)),
    ];

    const sets = keptManualBackupFolders(folders);

    expect(takenAtOf(sets.keepMarked)).toEqual([7000, 5000, 8000, 3000]);
    expect(takenAtOf(sets.keepUnjudged)).toEqual([9000, 1000, 4000]);
    expect(takenAtOf(sets.kept)).toEqual([9000, 7000, 2000, 1000, 5000, 8000, 4000, 3000]);
    expect(takenAtOf(keptManualBackupFolders([...folders].reverse()).kept)).toEqual([
      3000, 4000, 8000, 5000, 1000, 2000, 7000, 9000,
    ]);
  });

  // ADR-0034 §3 and §5 ("keep more, never less") and ADR-0054, addendum point 2: whatever the
  // markers say, and whichever folder is unjudged, the union holds every folder that may be
  // restorable, and every folder that the first rule kept among all folders at their real state.
  // Every combination of three folders is tried: a marking and a real state each. An unjudged
  // folder has a real state too, which the judgement could not see.
  it('always contains what may be restorable and what the first rule kept', () => {
    const markings = ['marked', 'unmarked', 'unjudged'] as const;
    const states = (takenAt: number): ManualBackupFolderState[] => [
      INTACT(takenAt),
      NOT_INTACT,
      UNREADABLE,
      UNFINISHED,
    ];
    const variants = (takenAt: number) =>
      markings.flatMap((marking) => states(takenAt).map((state) => ({ takenAt, marking, state })));
    let layouts = 0;
    for (const a of variants(1000)) {
      for (const b of variants(2000)) {
        for (const c of variants(3000)) {
          const real = [a, b, c].map(({ takenAt, state }) =>
            judgedFolder(takenAt, 'unmarked', state),
          );
          const seen: ManualBackupFolder[] = [a, b, c].map(({ takenAt, marking, state }) =>
            marking === 'unjudged'
              ? { path: `${MANUAL}/${takenAt}`, takenAt, marking, hasZip: true }
              : judgedFolder(takenAt, marking, state),
          );

          const kept = takenAtOf(keptManualBackupFolders(seen).kept);

          const restorable = real.filter(({ state }) =>
            ['intact', 'unreadable'].includes(state.kind),
          );
          expect(kept).toEqual(expect.arrayContaining(takenAtOf(restorable)));
          expect(kept).toEqual(expect.arrayContaining(takenAtOf(keepNewestBeforeAddendum(real))));
          layouts += 1;
        }
      }
    }
    expect(layouts).toBe(12 ** 3);
  });
});

describe('foldersReplacedInSafeMode (ADR-0034 §2)', () => {
  it('replaces nothing of nothing', () => {
    expect(foldersReplacedInSafeMode([])).toEqual([]);
  });

  it('replaces every folder outside keepMarked and keepUnjudged, in input order', () => {
    const unjudged: ManualBackupFolder = {
      path: `${MANUAL}/6000`,
      takenAt: 6000,
      marking: 'unjudged',
      hasZip: true,
    };
    const folders: ManualBackupFolder[] = [
      judgedFolder(4000, 'unmarked', UNREADABLE),
      judgedFolder(1000, 'marked', INTACT(1000)),
      unjudged,
      judgedFolder(3000, 'marked', INTACT(3000)),
      judgedFolder(2000, 'unmarked', INTACT(2000)),
      judgedFolder(5000, 'marked', UNFINISHED),
      judgedFolder(1500, 'marked', UNREADABLE),
      judgedFolder(2500, 'marked', NOT_INTACT),
    ];

    // Of the marked ones only what cannot be restored goes (ADR-0054, addendum point 3).
    expect(takenAtOf(foldersReplacedInSafeMode(folders))).toEqual([4000, 2000, 5000, 2500]);
  });

  it('replaces every unmarked folder, also the ones the cleanup keeps', () => {
    const folders = [
      judgedFolder(1000, 'unmarked', INTACT(1000)),
      judgedFolder(2000, 'unmarked', NOT_INTACT),
    ];

    expect(takenAtOf(foldersReplacedInSafeMode(folders))).toEqual([1000, 2000]);
  });
});
