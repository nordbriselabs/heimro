import { describe, expect, it } from '@jest/globals';

import {
  LeftoverCleanupFailedError,
  runLeftoverCleanup,
} from '../../../services/backup/leftover-cleanup';
import {
  judgeManualBackupFolders,
  keepNewest,
  keptManualBackupFolders,
  type JudgedManualBackupFolder,
  type ManualBackupFolder,
} from '../../../services/backup/manual-backup-folders';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

// Golden layouts of ADR-0034 §5: one table fixes the kept sets for named folder layouts in
// `backups/manual/` and runs every deletion path of the rule against each of them.
//
// Like the golden backups of ADR-0012 §12, the cases only grow: no case is removed or changed
// while the rule holds. A later rule PR adds its layouts and its runs here instead of building a
// table of its own. Still open from ADR-0034 §5:
// - #99: B8 in safe mode run against every layout, and B8 in normal mode against the layouts
//   with a refused entry (the linked `x.zip` folder is cleared: its regular ZIP goes, `x.zip`
//   stays and is reported, its target untouched).
// - #103: the sequence case – an older marked and a newer unmarked folder, a restore of the
//   marked backup in safe mode, then a normal-mode B8 (the unmarked folder's data is then in
//   `safety.zip`, or in `data.damaged-<ms>/`).
//
// Synthetic data only. A link or another entry type is simulated by a `kind` that throws, as the
// file adapter's `kind` does for one (#175), or by the fake's `addLink`, which `removeFile`,
// `removeDirectory` and clearing refuse as well.

const MANUAL = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual`;
const ZIP = 'Wallory-Backup.zip';
const MARKER = 'normal-mode.mark';

/** A named layout of `backups/manual/` and what the rule keeps of it. */
interface GoldenLayout {
  readonly name: string;
  readonly arrange: (files: FakeLeftoverFiles) => void;
  /** The `<ms>` of the folders in `keepMarked`, in listing order. */
  readonly keepMarked: readonly number[];
  /** The `<ms>` of the folders in `keepUnmarked`, in listing order. */
  readonly keepUnmarked: readonly number[];
  /** The `<ms>` of the folders in `keepUnjudged`, in listing order. */
  readonly keepUnjudged: readonly number[];
  /** How many failed reads the judgement reports: each unjudged folder or skipped entry once. */
  readonly reported: number;
  /**
   * How many failures the cleanup reports after the judgement (step `manual-backups`): each
   * entry it could not remove, which never makes it fail (ADR-0034 §3). None if left out.
   */
  readonly cleanupReported?: number;
  /** The entries in `backups/manual/` after the leftover cleanup, relative to it, in any order. */
  readonly afterCleanup: readonly string[];
}

function intactZip(files: FakeLeftoverFiles, takenAt: number, name = ZIP): void {
  files.addFile(`${MANUAL}/${takenAt}/${name}`, storedZip());
}

function cutShort(files: FakeLeftoverFiles, takenAt: number): void {
  files.addFile(`${MANUAL}/${takenAt}/${ZIP}`, cutShortZip());
}

function partial(files: FakeLeftoverFiles, takenAt: number): void {
  files.addFile(`${MANUAL}/${takenAt}/${ZIP}.partial`);
}

function mark(files: FakeLeftoverFiles, takenAt: number): void {
  files.addFile(`${MANUAL}/${takenAt}/${MARKER}`);
}

/** The marker sits there, but its `kind` throws (a link, another entry type, a failed lstat). */
function unreadableMarker(files: FakeLeftoverFiles, takenAt: number): void {
  mark(files, takenAt);
  files.failOn('kind', `${MANUAL}/${takenAt}/${MARKER}`);
}

const GOLDEN_LAYOUTS: readonly GoldenLayout[] = [
  {
    // Every folder on a device from before ADR-0034: the cleanup keeps exactly what it kept then.
    name: 'no marker at all',
    arrange: (files) => {
      intactZip(files, 900);
      intactZip(files, 1000);
      cutShort(files, 1500);
      intactZip(files, 2000);
      partial(files, 2000);
      cutShort(files, 3000);
      partial(files, 4000);
    },
    keepMarked: [],
    keepUnmarked: [2000, 3000],
    keepUnjudged: [],
    reported: 0,
    afterCleanup: ['2000', `2000/${ZIP}`, '3000', `3000/${ZIP}`],
  },
  {
    name: 'only marked',
    arrange: (files) => {
      for (const takenAt of [1000, 2000, 3000]) mark(files, takenAt);
      intactZip(files, 1000);
      intactZip(files, 2000);
      partial(files, 3000);
    },
    keepMarked: [2000],
    keepUnmarked: [],
    keepUnjudged: [],
    reported: 0,
    afterCleanup: ['2000', `2000/${MARKER}`, `2000/${ZIP}`],
  },
  {
    name: 'only unmarked',
    arrange: (files) => {
      intactZip(files, 1000);
      intactZip(files, 2000);
    },
    keepMarked: [],
    keepUnmarked: [2000],
    keepUnjudged: [],
    reported: 0,
    afterCleanup: ['2000', `2000/${ZIP}`],
  },
  {
    name: 'a newer unmarked next to an older marked',
    arrange: (files) => {
      mark(files, 1000);
      intactZip(files, 1000);
      intactZip(files, 2000);
    },
    keepMarked: [1000],
    keepUnmarked: [2000],
    keepUnjudged: [],
    reported: 0,
    afterCleanup: ['1000', `1000/${MARKER}`, `1000/${ZIP}`, '2000', `2000/${ZIP}`],
  },
  {
    // The clock ran ahead when the marked backup was taken: "newer" is only ever the larger <ms>,
    // and the cleanup still keeps the safe-mode backup the last attempt verified (ADR-0034 §3).
    name: 'a newer marked next to an older unmarked (clock ahead)',
    arrange: (files) => {
      intactZip(files, 1000);
      mark(files, 2000);
      intactZip(files, 2000);
    },
    keepMarked: [2000],
    keepUnmarked: [1000],
    keepUnjudged: [],
    reported: 0,
    afterCleanup: ['1000', `1000/${ZIP}`, '2000', `2000/${MARKER}`, `2000/${ZIP}`],
  },
  {
    name: 'several of each',
    arrange: (files) => {
      for (const takenAt of [1000, 3000, 5000]) mark(files, takenAt);
      intactZip(files, 1000);
      intactZip(files, 3000);
      cutShort(files, 5000);
      cutShort(files, 1500);
      intactZip(files, 2000);
      intactZip(files, 4000);
    },
    keepMarked: [3000, 5000],
    keepUnmarked: [4000],
    keepUnjudged: [],
    reported: 0,
    afterCleanup: [
      '3000',
      `3000/${MARKER}`,
      `3000/${ZIP}`,
      '4000',
      `4000/${ZIP}`,
      '5000',
      `5000/${MARKER}`,
      `5000/${ZIP}`,
    ],
  },
  {
    // The cut-short marked folder stays by the rule of today applied to its kind, although an
    // intact unmarked one is newer: the kinds never stand in for each other.
    name: 'marked but cut short',
    arrange: (files) => {
      mark(files, 1000);
      cutShort(files, 1000);
      intactZip(files, 2000);
    },
    keepMarked: [1000],
    keepUnmarked: [2000],
    keepUnjudged: [],
    reported: 0,
    afterCleanup: ['1000', `1000/${MARKER}`, `1000/${ZIP}`, '2000', `2000/${ZIP}`],
  },
  {
    // Kept on its own and reported once; only its `*.partial` files go.
    name: 'unreadable marker',
    arrange: (files) => {
      unreadableMarker(files, 1000);
      intactZip(files, 1000);
      partial(files, 1000);
      intactZip(files, 2000);
    },
    keepMarked: [],
    keepUnmarked: [2000],
    keepUnjudged: [1000],
    reported: 1,
    afterCleanup: ['1000', `1000/${MARKER}`, `1000/${ZIP}`, '2000', `2000/${ZIP}`],
  },
  {
    name: 'an unreadable marker on a newer folder next to an older intact marked folder',
    arrange: (files) => {
      mark(files, 1000);
      intactZip(files, 1000);
      unreadableMarker(files, 2000);
      intactZip(files, 2000);
    },
    keepMarked: [1000],
    keepUnmarked: [],
    keepUnjudged: [2000],
    reported: 1,
    afterCleanup: [
      '1000',
      `1000/${MARKER}`,
      `1000/${ZIP}`,
      '2000',
      `2000/${MARKER}`,
      `2000/${ZIP}`,
    ],
  },
  {
    // The folder of the linked `x.zip` is unjudged: kept, and the other folders are deleted as
    // they would be without it.
    name: 'a linked x.zip next to a regular ZIP',
    arrange: (files) => {
      intactZip(files, 1000);
      intactZip(files, 2000);
      intactZip(files, 3000);
      files.addFile(`${MANUAL}/3000/x.zip`);
      files.failOn('kind', `${MANUAL}/3000/x.zip`);
    },
    keepMarked: [],
    keepUnmarked: [2000],
    keepUnjudged: [3000],
    reported: 1,
    afterCleanup: ['2000', `2000/${ZIP}`, '3000', `3000/${ZIP}`, '3000/x.zip'],
  },
  {
    // The <ms>-named link is skipped and reported: no kept set holds it, it stays untouched, and
    // the other folders are handled as without it.
    name: 'a <ms>-named link in backups/manual/ next to real folders',
    arrange: (files) => {
      intactZip(files, 1000);
      intactZip(files, 2000);
      intactZip(files, 3000);
      partial(files, 3000);
      files.failOn('kind', `${MANUAL}/3000`);
    },
    keepMarked: [],
    keepUnmarked: [2000],
    keepUnjudged: [],
    reported: 1,
    afterCleanup: ['2000', `2000/${ZIP}`, '3000', `3000/${ZIP}`, `3000/${ZIP}.partial`],
  },
  {
    // The linked `*.partial` is reported per entry and stays, its target untouched; the other
    // `*.partial` files go, the other folders are still handled, and the cleanup ends `done`.
    name: 'a kept folder whose *.partial is a link',
    arrange: (files) => {
      intactZip(files, 1000);
      intactZip(files, 2000);
      files.addLink(`${MANUAL}/2000/a.zip.partial`);
      partial(files, 2000);
      cutShort(files, 3000);
      partial(files, 3000);
    },
    keepMarked: [],
    keepUnmarked: [2000, 3000],
    keepUnjudged: [],
    reported: 0,
    cleanupReported: 1,
    afterCleanup: ['2000', `2000/${ZIP}`, '2000/a.zip.partial', '3000', `3000/${ZIP}`],
  },
  {
    // A folder without a final-named ZIP is never kept, whatever its marking; only an unjudged
    // one stays, since its real state is unknown.
    name: 'unfinished',
    arrange: (files) => {
      partial(files, 1000);
      mark(files, 2000);
      partial(files, 2000);
      files.addDirectory(`${MANUAL}/3000`);
      files.addDirectory(`${MANUAL}/4000/${ZIP}`);
      unreadableMarker(files, 5000);
      partial(files, 5000);
    },
    keepMarked: [],
    keepUnmarked: [],
    keepUnjudged: [5000],
    reported: 1,
    afterCleanup: ['5000', `5000/${MARKER}`],
  },
];

/** Judges `backups/manual/` and returns the folders and how many reads failed. */
function judge(files: FakeLeftoverFiles): { folders: ManualBackupFolder[]; reported: number } {
  let reported = 0;
  const folders = judgeManualBackupFolders({
    files,
    manualFolder: MANUAL,
    reportReadError: () => {
      reported += 1;
    },
  });
  return { folders, reported };
}

function stepOf(error: unknown): string | undefined {
  return error instanceof LeftoverCleanupFailedError ? error.step : undefined;
}

function takenAtOf(folders: readonly ManualBackupFolder[]): number[] {
  return folders.map((folder) => folder.takenAt);
}

/** The entries in `backups/manual/`, relative to it, sorted. */
function manualEntries(files: FakeLeftoverFiles): string[] {
  const prefix = 'backups/manual/';
  return files
    .entries()
    .filter((entry) => entry.startsWith(prefix))
    .map((entry) => entry.slice(prefix.length));
}

function layoutOf(layout: GoldenLayout): FakeLeftoverFiles {
  const files = createFakeLeftoverFiles();
  layout.arrange(files);
  return files;
}

describe('golden layouts of backups/manual/ (ADR-0034 §5)', () => {
  describe.each(GOLDEN_LAYOUTS.map((layout) => [layout.name, layout] as const))(
    '%s',
    (_name, layout) => {
      it('has the kept sets of the rule', () => {
        const { folders, reported } = judge(layoutOf(layout));

        const sets = keptManualBackupFolders(folders);

        expect(takenAtOf(sets.keepMarked)).toEqual(layout.keepMarked);
        expect(takenAtOf(sets.keepUnmarked)).toEqual(layout.keepUnmarked);
        expect(takenAtOf(sets.keepUnjudged)).toEqual(layout.keepUnjudged);
        expect(reported).toBe(layout.reported);
      });

      it('the leftover cleanup keeps exactly the kept sets and reports each failure once', () => {
        const files = layoutOf(layout);
        const errors: unknown[] = [];

        const result = runLeftoverCleanup({
          files,
          now: () => 0,
          reportError: (error) => errors.push(error),
          snapshotWritesSettled: () => true,
        });

        expect(result).toBe('done');
        expect(errors).toHaveLength(layout.reported + (layout.cleanupReported ?? 0));
        for (const error of errors) expect(error).toBeInstanceOf(LeftoverCleanupFailedError);
        expect(errors.filter((error) => stepOf(error) === 'manual-backup-check')).toHaveLength(
          layout.reported,
        );
        expect(errors.filter((error) => stepOf(error) === 'manual-backups')).toHaveLength(
          layout.cleanupReported ?? 0,
        );
        expect(manualEntries(files)).toEqual([...layout.afterCleanup].sort());
      });

      // The rule may only keep more than before ADR-0034 (§3, §5): every judged folder that the
      // rule of today keeps among all judged folders is still there after the cleanup. An unjudged
      // folder is kept whatever its state; the pure test in `manual-backup-folders.test.ts` covers
      // its real state too.
      it('the leftover cleanup never deletes a folder that keepNewest of all folders keeps', () => {
        const files = layoutOf(layout);
        const judged = judge(files).folders.filter(
          (folder): folder is JudgedManualBackupFolder => folder.marking !== 'unjudged',
        );

        runLeftoverCleanup({
          files,
          now: () => 0,
          reportError: () => undefined,
          snapshotWritesSettled: () => true,
        });

        const remaining = manualEntries(files);
        for (const takenAt of takenAtOf(keepNewest(judged))) {
          expect(remaining).toContain(String(takenAt));
        }
      });
    },
  );
});
