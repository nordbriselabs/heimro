import { describe, expect, it, jest } from '@jest/globals';
import type { DeviceId, MigratedDatabase, SyncDatabase } from '@nordbrise/home-core';

import {
  LeftoverCleanupFailedError,
  runLeftoverCleanup,
} from '../../../services/backup/leftover-cleanup';
import {
  judgeManualBackupFolders,
  keptManualBackupFolders,
  type JudgedManualBackupFolder,
  type ManualBackupFolder,
} from '../../../services/backup/manual-backup-folders';
import {
  deletePreviousManualBackups,
  type PreviousBackupDeletionMode,
} from '../../../services/backup/previous-backup-deletion';
import {
  dataFilesIn,
  folderOf,
  intactBackupsIn,
  runDeviceBackup,
  type DeviceBackupRun,
  type DeviceBackupStart,
} from '../../../test-support/fake-device-backup';
import { runDeviceRestore, type LiveConnection } from '../../../test-support/fake-device-restore';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import {
  ADDED_ENTRY,
  createDeviceState,
  DEVICE_NOW,
  filesOf,
  has,
  openedIn,
  textOf,
  type DeviceState,
} from '../../../test-support/fake-restore-device';
import {
  CREATED_AT,
  DAMAGED,
  DATA,
  ENTRY_IDS,
  INVOICE,
  markerFor,
  PHOTO,
  real,
  SAFETY,
} from '../../../test-support/fake-restore-swap';
import { keepNewestBeforeAddendum } from '../../../test-support/keep-rule-before-addendum';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

// Only the sequence cases open a database, and theirs runs no SQL (`fake-device-restore.ts`).
jest.mock('@nordbrise/home-core', () => ({
  ...jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core'),
  setUpConnection: () => undefined,
  runMigrations: (database: SyncDatabase) => ({
    fromVersion: 2,
    toVersion: 2,
    appliedVersions: [],
    snapshotPath: null,
    database: database as MigratedDatabase,
  }),
  ensureDeviceId: () => '019a0000-0000-7000-8000-0000000000aa' as DeviceId,
}));

// Golden layouts of ADR-0034 §5: one table fixes the kept sets for named folder layouts in
// `backups/manual/` and runs every deletion path of the rule against each of them. The addendum of
// ADR-0054 (points 2 and 3) changed some expectations, each from "deleted" to "kept".
//
// Like the golden backups of ADR-0012 §12, the cases only grow: no case is removed or changed
// while the rule holds. A later rule PR adds its layouts and its runs here instead of building a
// table of its own. B8 runs in safe mode against every layout, and in normal mode against the
// layouts with a refused entry (#99, #101). `GOLDEN_SEQUENCES` at the end holds the
// sequence case of ADR-0034 §5: a whole restore, then a whole backup.
//
// Synthetic data only. A link or another entry type is simulated by a `kind` that throws, as the
// file adapter's `kind` does for one (#175), or by the fake's `addLink`, which `removeFile`,
// `removeDirectory` and clearing refuse as well.

const MANUAL = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual`;
const ZIP = 'Wallory-Backup.zip';
const MARKER = 'normal-mode.mark';
const KEEP_MARK = 'keep.mark';
/** Origin markers of two states of the data: before and after a restore (ADR-0054). */
const ORIGIN_A = 'origin-01900000-0000-7000-8000-000000000001.mark';
const ORIGIN_B = 'origin-01900000-0000-7000-8000-000000000001-1700000000000.mark';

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
  /** The `<ms>` of the folders in `keepProtected` (ADR-0048 §2), in listing order; none if left out. */
  readonly keepProtected?: readonly number[];
  /** The `<ms>` of the folders in `keepForPartial` (ADR-0054, point 5); none if left out. */
  readonly keepForPartial?: readonly number[];
  /** How many failed reads the judgement reports: each unjudged folder or skipped entry once. */
  readonly reported: number;
  /**
   * How many failures the cleanup reports besides the judgement (step `manual-backups`): each
   * entry it could not remove and each `*.partial` it could not give its final name, which never
   * makes it fail (ADR-0034 §3). None if left out.
   */
  readonly cleanupReported?: number;
  /** The entries in `backups/manual/` after the leftover cleanup, relative to it, in any order. */
  readonly afterCleanup: readonly string[];
  /** What B8 of a new backup in safe mode leaves of the layout (ADR-0034 §2). */
  readonly safeModeB8: B8Run;
  /** What B8 of a new backup in normal mode leaves, for the layouts with a refused entry. */
  readonly normalModeB8?: B8Run;
}

/**
 * B8 of a new, verified backup in `backups/manual/<NEW_MS>/`, run on the layout as it is: the
 * entries it leaves besides the new folder and how many errors it reports. It never warns for a
 * golden layout: every folder it may erase is deleted or cleared.
 */
interface B8Run {
  /** The entries in `backups/manual/` besides the new folder, relative to it, in any order. */
  readonly after: readonly string[];
  /** Each failed read of the judgement, each refusal and each entry clearing refused, once. */
  readonly reported: number;
}

/** A file outside `backups/manual/` that no B8 run may touch, like the safety backup. */
const OUTSIDE_FILE = `${FAKE_DOCUMENT_DIRECTORY}/backups/safety/safety.zip`;

/** The `<ms>` of the new backup in a B8 run, larger than every folder of the layouts. */
const NEW_MS = 90000;

function intactZip(files: FakeLeftoverFiles, takenAt: number, name = ZIP): void {
  files.addFile(`${MANUAL}/${takenAt}/${name}`, storedZip());
}

function cutShort(files: FakeLeftoverFiles, takenAt: number): void {
  files.addFile(`${MANUAL}/${takenAt}/${ZIP}`, cutShortZip());
}

function partial(files: FakeLeftoverFiles, takenAt: number): void {
  files.addFile(`${MANUAL}/${takenAt}/${ZIP}.partial`);
}

/** A `*.partial` with an intact end, as `partial` is one that is provably cut short (empty). */
function finishedPartial(files: FakeLeftoverFiles, takenAt: number, name = `${ZIP}.partial`): void {
  files.addFile(`${MANUAL}/${takenAt}/${name}`, storedZip());
}

function mark(files: FakeLeftoverFiles, takenAt: number): void {
  files.addFile(`${MANUAL}/${takenAt}/${MARKER}`);
}

/** The protection of ADR-0048 §2. */
function keep(files: FakeLeftoverFiles, takenAt: number): void {
  files.addFile(`${MANUAL}/${takenAt}/${KEEP_MARK}`);
}

/** The marker sits there, but its `kind` throws (a link, another entry type, a failed lstat). */
function unreadableMarker(files: FakeLeftoverFiles, takenAt: number): void {
  mark(files, takenAt);
  files.failOn('kind', `${MANUAL}/${takenAt}/${MARKER}`);
}

/** Everything in the layout whose folders all have a `keep.mark` in doubt. */
const ALL_IN_DOUBT: readonly string[] = [
  '1000',
  `1000/${KEEP_MARK}`,
  `1000/${ZIP}`,
  '2000',
  `2000/${KEEP_MARK}`,
  `2000/${ZIP}`,
  '3000',
  `3000/${ZIP}`,
  '4000',
  `4000/${KEEP_MARK}`,
  `4000/${MARKER}`,
  `4000/${ZIP}`,
];

/** The folders of the first layout with a finished `*.partial`, before a cleanup. */
const FINISHED_PARTIALS: readonly string[] = [
  '1000',
  `1000/${ZIP}.partial`,
  '2000',
  `2000/${MARKER}`,
  `2000/${ORIGIN_A}`,
  `2000/${ZIP}.partial`,
];

/** The folders whose finished `*.partial` cannot get a final name. */
const STUCK_PARTIALS: readonly string[] = [
  '1000',
  `1000/${ZIP}`,
  `1000/${ZIP}.partial`,
  '2000',
  '2000/x.partial',
  '3000',
  `3000/${ZIP}`,
  `3000/${ZIP}.partial`,
  '4000',
  `4000/${MARKER}`,
  '4000/x.partial',
  '5000',
  `5000/${KEEP_MARK}`,
  `5000/${ZIP}`,
  `5000/${ZIP}.partial`,
];

const GOLDEN_LAYOUTS: readonly GoldenLayout[] = [
  {
    // Every folder on a device from before ADR-0034: only the ZIP cut short that is older than an
    // intact one, and the interrupted attempt, go.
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
    keepUnmarked: [900, 1000, 2000, 3000],
    keepUnjudged: [],
    reported: 0,
    afterCleanup: [
      '900',
      `900/${ZIP}`,
      '1000',
      `1000/${ZIP}`,
      '2000',
      `2000/${ZIP}`,
      '3000',
      `3000/${ZIP}`,
    ],
    safeModeB8: { after: [], reported: 0 },
  },
  {
    name: 'only marked',
    arrange: (files) => {
      for (const takenAt of [1000, 2000, 3000]) mark(files, takenAt);
      intactZip(files, 1000);
      intactZip(files, 2000);
      partial(files, 3000);
    },
    keepMarked: [1000, 2000],
    keepUnmarked: [],
    keepUnjudged: [],
    reported: 0,
    afterCleanup: [
      '1000',
      `1000/${MARKER}`,
      `1000/${ZIP}`,
      '2000',
      `2000/${MARKER}`,
      `2000/${ZIP}`,
    ],
    safeModeB8: {
      after: ['1000', `1000/${MARKER}`, `1000/${ZIP}`, '2000', `2000/${MARKER}`, `2000/${ZIP}`],
      reported: 0,
    },
  },
  {
    name: 'only unmarked',
    arrange: (files) => {
      intactZip(files, 1000);
      intactZip(files, 2000);
    },
    keepMarked: [],
    keepUnmarked: [1000, 2000],
    keepUnjudged: [],
    reported: 0,
    afterCleanup: ['1000', `1000/${ZIP}`, '2000', `2000/${ZIP}`],
    safeModeB8: { after: [], reported: 0 },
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
    safeModeB8: { after: ['1000', `1000/${MARKER}`, `1000/${ZIP}`], reported: 0 },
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
    safeModeB8: { after: ['2000', `2000/${MARKER}`, `2000/${ZIP}`], reported: 0 },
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
    keepMarked: [1000, 3000, 5000],
    keepUnmarked: [2000, 4000],
    keepUnjudged: [],
    reported: 0,
    afterCleanup: [
      '1000',
      `1000/${MARKER}`,
      `1000/${ZIP}`,
      '2000',
      `2000/${ZIP}`,
      '3000',
      `3000/${MARKER}`,
      `3000/${ZIP}`,
      '4000',
      `4000/${ZIP}`,
      '5000',
      `5000/${MARKER}`,
      `5000/${ZIP}`,
    ],
    safeModeB8: {
      after: [
        '1000',
        `1000/${MARKER}`,
        `1000/${ZIP}`,
        '3000',
        `3000/${MARKER}`,
        `3000/${ZIP}`,
        '5000',
        `5000/${MARKER}`,
        `5000/${ZIP}`,
      ],
      reported: 0,
    },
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
    safeModeB8: { after: ['1000', `1000/${MARKER}`, `1000/${ZIP}`], reported: 0 },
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
    // B8 leaves a kept folder as it is, its `*.partial` files included.
    safeModeB8: {
      after: ['1000', `1000/${MARKER}`, `1000/${ZIP}`, `1000/${ZIP}.partial`],
      reported: 1,
    },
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
    safeModeB8: {
      after: ['1000', `1000/${MARKER}`, `1000/${ZIP}`, '2000', `2000/${MARKER}`, `2000/${ZIP}`],
      reported: 1,
    },
  },
  {
    // The folder of the linked `x.zip` is unjudged: kept, and the other folders are handled as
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
    keepUnmarked: [1000, 2000],
    keepUnjudged: [3000],
    reported: 1,
    afterCleanup: [
      '1000',
      `1000/${ZIP}`,
      '2000',
      `2000/${ZIP}`,
      '3000',
      `3000/${ZIP}`,
      '3000/x.zip',
    ],
    safeModeB8: { after: ['3000', `3000/${ZIP}`, '3000/x.zip'], reported: 1 },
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
    keepUnmarked: [1000, 2000],
    keepUnjudged: [],
    reported: 1,
    afterCleanup: [
      '1000',
      `1000/${ZIP}`,
      '2000',
      `2000/${ZIP}`,
      '3000',
      `3000/${ZIP}`,
      `3000/${ZIP}.partial`,
    ],
    safeModeB8: { after: ['3000', `3000/${ZIP}`, `3000/${ZIP}.partial`], reported: 1 },
    normalModeB8: { after: ['3000', `3000/${ZIP}`, `3000/${ZIP}.partial`], reported: 1 },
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
    keepUnmarked: [1000, 2000, 3000],
    keepUnjudged: [],
    reported: 0,
    cleanupReported: 1,
    afterCleanup: [
      '1000',
      `1000/${ZIP}`,
      '2000',
      `2000/${ZIP}`,
      '2000/a.zip.partial',
      '3000',
      `3000/${ZIP}`,
    ],
    // Every folder is unmarked, so B8 erases all of them: the refused one is cleared, its linked
    // `*.partial` stays (the refusal and the entry reported), the other files go.
    safeModeB8: { after: ['2000', '2000/a.zip.partial'], reported: 2 },
    normalModeB8: { after: ['2000', '2000/a.zip.partial'], reported: 2 },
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
    safeModeB8: { after: ['5000', `5000/${MARKER}`, `5000/${ZIP}.partial`], reported: 1 },
  },
  {
    // An unjudged folder with real links (ADR-0034 §7 "an unjudged folder is cleared, not
    // followed"): the cleanup and B8 in safe mode keep it whole; B8 in normal mode clears it, so
    // only its regular ZIP goes, and the linked marker, the linked `y.zip`, the folder `z.zip`
    // and the folder itself stay and are reported.
    name: 'an unjudged folder with a linked marker, a linked y.zip and a folder z.zip',
    arrange: (files) => {
      intactZip(files, 2000);
      intactZip(files, 3000);
      files.addLink(`${MANUAL}/3000/${MARKER}`);
      files.addLink(`${MANUAL}/3000/y.zip`);
      files.addDirectory(`${MANUAL}/3000/z.zip`);
    },
    keepMarked: [],
    keepUnmarked: [2000],
    keepUnjudged: [3000],
    reported: 1,
    afterCleanup: [
      '2000',
      `2000/${ZIP}`,
      '3000',
      `3000/${MARKER}`,
      `3000/${ZIP}`,
      '3000/y.zip',
      '3000/z.zip',
    ],
    safeModeB8: {
      after: ['3000', `3000/${MARKER}`, `3000/${ZIP}`, '3000/y.zip', '3000/z.zip'],
      reported: 1,
    },
    // The judgement, the refused delete, and the three entries clearing refused.
    normalModeB8: { after: ['3000', `3000/${MARKER}`, '3000/y.zip', '3000/z.zip'], reported: 5 },
  },
  {
    // A judged folder with a foreign link under another name (ADR-0034 §7 "a foreign link clears by
    // refusal"). Its ZIP is intact, so since the addendum of ADR-0054 it is in the kept sets, unlike
    // its name says: the cleanup takes only its `foo.zip.partial`, and safe mode leaves it whole. B8
    // in normal mode clears it: its ZIP and `foo.zip.partial` go, while the marker (no clearable
    // name), the link and the folder stay. The next case holds what the cleanup clears.
    name: 'a refused marked folder outside the kept sets with a ZIP, foo.zip.partial and a link',
    arrange: (files) => {
      mark(files, 1000);
      intactZip(files, 1000);
      files.addFile(`${MANUAL}/1000/foo.zip.partial`);
      files.addLink(`${MANUAL}/1000/notes`);
      mark(files, 2000);
      intactZip(files, 2000);
    },
    keepMarked: [1000, 2000],
    keepUnmarked: [],
    keepUnjudged: [],
    reported: 0,
    afterCleanup: [
      '1000',
      `1000/${MARKER}`,
      `1000/${ZIP}`,
      '1000/notes',
      '2000',
      `2000/${MARKER}`,
      `2000/${ZIP}`,
    ],
    safeModeB8: {
      after: [
        '1000',
        `1000/${MARKER}`,
        `1000/${ZIP}`,
        '1000/foo.zip.partial',
        '1000/notes',
        '2000',
        `2000/${MARKER}`,
        `2000/${ZIP}`,
      ],
      reported: 0,
    },
    normalModeB8: { after: ['1000', `1000/${MARKER}`, '1000/notes'], reported: 2 },
  },
  {
    // ADR-0034 §7 "the cleanup clears a refused leftover": the ZIP is cut short and a newer backup
    // of its kind is intact, so every path clears the folder. The marker, the link and the folder
    // stay.
    name: 'a refused marked folder with a cut-short ZIP, foo.zip.partial and a link',
    arrange: (files) => {
      mark(files, 1000);
      cutShort(files, 1000);
      files.addFile(`${MANUAL}/1000/foo.zip.partial`);
      files.addLink(`${MANUAL}/1000/notes`);
      mark(files, 2000);
      intactZip(files, 2000);
    },
    keepMarked: [2000],
    keepUnmarked: [],
    keepUnjudged: [],
    reported: 0,
    cleanupReported: 2,
    afterCleanup: ['1000', `1000/${MARKER}`, '1000/notes', '2000', `2000/${MARKER}`, `2000/${ZIP}`],
    safeModeB8: {
      after: ['1000', `1000/${MARKER}`, '1000/notes', '2000', `2000/${MARKER}`, `2000/${ZIP}`],
      reported: 2,
    },
    normalModeB8: { after: ['1000', `1000/${MARKER}`, '1000/notes'], reported: 2 },
  },
  {
    // ADR-0054, addendum point 2: a ZIP whose end cannot be read may be restorable, so a newer
    // intact backup of its kind does not replace it in the cleanup.
    name: 'unreadable ZIPs older than an intact one of their kind',
    arrange: (files) => {
      mark(files, 1000);
      intactZip(files, 1000);
      files.failOn('readEnd', `${MANUAL}/1000/${ZIP}`);
      intactZip(files, 2000);
      files.failOn('readEnd', `${MANUAL}/2000/${ZIP}`);
      mark(files, 3000);
      intactZip(files, 3000);
      intactZip(files, 4000);
    },
    keepMarked: [1000, 3000],
    keepUnmarked: [2000, 4000],
    keepUnjudged: [],
    reported: 2,
    afterCleanup: [
      '1000',
      `1000/${MARKER}`,
      `1000/${ZIP}`,
      '2000',
      `2000/${ZIP}`,
      '3000',
      `3000/${MARKER}`,
      `3000/${ZIP}`,
      '4000',
      `4000/${ZIP}`,
    ],
    safeModeB8: {
      after: ['1000', `1000/${MARKER}`, `1000/${ZIP}`, '3000', `3000/${MARKER}`, `3000/${ZIP}`],
      reported: 2,
    },
    normalModeB8: { after: [], reported: 2 },
  },
  {
    // ADR-0054, addendum point 2: the cleanup needs no origin and no `keep.mark`, so a power loss
    // that took one of them costs no backup.
    name: 'intact backups with the same, another and no origin, one with a keep.mark',
    arrange: (files) => {
      intactZip(files, 1000);
      intactZip(files, 2000);
      files.addFile(`${MANUAL}/2000/${ORIGIN_A}`);
      intactZip(files, 3000);
      files.addFile(`${MANUAL}/3000/${ORIGIN_B}`);
      keep(files, 3000);
      intactZip(files, 4000);
      files.addFile(`${MANUAL}/4000/${ORIGIN_B}`);
      intactZip(files, 5000);
      files.addFile(`${MANUAL}/5000/${ORIGIN_B}`);
    },
    keepMarked: [],
    keepUnmarked: [1000, 2000, 4000, 5000],
    keepUnjudged: [],
    keepProtected: [3000],
    reported: 0,
    afterCleanup: [
      '1000',
      `1000/${ZIP}`,
      '2000',
      `2000/${ORIGIN_A}`,
      `2000/${ZIP}`,
      '3000',
      `3000/${KEEP_MARK}`,
      `3000/${ORIGIN_B}`,
      `3000/${ZIP}`,
      '4000',
      `4000/${ORIGIN_B}`,
      `4000/${ZIP}`,
      '5000',
      `5000/${ORIGIN_B}`,
      `5000/${ZIP}`,
    ],
    // B8 does not know the origin here: before the rename, `planProtection` marks what must stay and
    // leaves it off the list.
    safeModeB8: {
      after: ['3000', `3000/${KEEP_MARK}`, `3000/${ORIGIN_B}`, `3000/${ZIP}`],
      reported: 0,
    },
  },
  {
    // The linked `x.zip` of ADR-0034 §5 as a real link, which `removeDirectory` refuses (#101).
    // The case 'a linked x.zip next to a regular ZIP' only makes its `kind` throw, which the fake's
    // `removeDirectory` does not refuse, so it cannot show the clearing. The judgement, the cleanup
    // and B8 in safe mode treat both alike; B8 in normal mode clears the folder: its regular ZIP
    // goes, `x.zip` and the folder stay and are reported, and nothing follows the link.
    name: 'a linked x.zip (a real link) next to a regular ZIP',
    arrange: (files) => {
      intactZip(files, 1000);
      intactZip(files, 2000);
      intactZip(files, 3000);
      files.addLink(`${MANUAL}/3000/x.zip`);
    },
    keepMarked: [],
    keepUnmarked: [1000, 2000],
    keepUnjudged: [3000],
    reported: 1,
    afterCleanup: [
      '1000',
      `1000/${ZIP}`,
      '2000',
      `2000/${ZIP}`,
      '3000',
      `3000/${ZIP}`,
      '3000/x.zip',
    ],
    safeModeB8: { after: ['3000', `3000/${ZIP}`, '3000/x.zip'], reported: 1 },
    // The judgement, the refused delete, and `x.zip` clearing refused.
    normalModeB8: { after: ['3000', '3000/x.zip'], reported: 3 },
  },
  {
    // The unreadable marker of ADR-0034 §5 as a real link, which `removeDirectory` refuses
    // (ADR-0034 §2: "A marker that cannot be judged is such an entry"). The case 'unreadable
    // marker' only makes its `kind` throw, which the fake's `removeDirectory` does not refuse.
    // The cleanup and B8 in safe mode keep the folder; B8 in normal mode clears it: its ZIP and
    // `*.partial` go, the linked marker and the folder stay and are reported.
    name: 'an unreadable marker (a real link)',
    arrange: (files) => {
      files.addLink(`${MANUAL}/1000/${MARKER}`);
      intactZip(files, 1000);
      partial(files, 1000);
      intactZip(files, 2000);
    },
    keepMarked: [],
    keepUnmarked: [2000],
    keepUnjudged: [1000],
    reported: 1,
    afterCleanup: ['1000', `1000/${MARKER}`, `1000/${ZIP}`, '2000', `2000/${ZIP}`],
    safeModeB8: {
      after: ['1000', `1000/${MARKER}`, `1000/${ZIP}`, `1000/${ZIP}.partial`],
      reported: 1,
    },
    // The judgement, the refused delete, and the marker clearing refused.
    normalModeB8: { after: ['1000', `1000/${MARKER}`], reported: 3 },
  },
  {
    // The newer unjudged folder of the case 'an unreadable marker on a newer folder next to an
    // older intact marked folder', with its marker as a real link. B8 in normal mode deletes the
    // marked folder whole and clears the unjudged one.
    name: 'a linked marker on a newer folder next to an older intact marked folder',
    arrange: (files) => {
      mark(files, 1000);
      intactZip(files, 1000);
      files.addLink(`${MANUAL}/2000/${MARKER}`);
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
    safeModeB8: {
      after: ['1000', `1000/${MARKER}`, `1000/${ZIP}`, '2000', `2000/${MARKER}`, `2000/${ZIP}`],
      reported: 1,
    },
    // The judgement, the refused delete, and the marker clearing refused.
    normalModeB8: { after: ['2000', `2000/${MARKER}`], reported: 3 },
  },
  {
    // The unjudged folder of the case 'unfinished' with its marker as a real link: no ZIP, only a
    // `*.partial`. The cleanup removes the `*.partial` of the kept folder, B8 in safe mode leaves
    // the folder whole, and B8 in normal mode clears it: the `*.partial` goes, the linked marker
    // and the folder stay and are reported. The unmarked unfinished folder goes in every run.
    name: 'unfinished, with a linked marker',
    arrange: (files) => {
      partial(files, 1000);
      files.addLink(`${MANUAL}/5000/${MARKER}`);
      partial(files, 5000);
    },
    keepMarked: [],
    keepUnmarked: [],
    keepUnjudged: [5000],
    reported: 1,
    afterCleanup: ['5000', `5000/${MARKER}`],
    safeModeB8: { after: ['5000', `5000/${MARKER}`, `5000/${ZIP}.partial`], reported: 1 },
    // The judgement, the refused delete, and the marker clearing refused.
    normalModeB8: { after: ['5000', `5000/${MARKER}`], reported: 3 },
  },
  {
    // ADR-0048 §2: the protected folders are the newest of their kind and still push nothing out.
    // Every path keeps them, B8 in normal mode included; only the cleanup removes a `*.partial`.
    name: 'a protected marked, unmarked and cut-short folder next to older unprotected ones',
    arrange: (files) => {
      mark(files, 1000);
      intactZip(files, 1000);
      intactZip(files, 2000);
      mark(files, 3000);
      intactZip(files, 3000);
      keep(files, 3000);
      partial(files, 3000);
      intactZip(files, 4000);
      keep(files, 4000);
      cutShort(files, 5000);
      keep(files, 5000);
    },
    keepMarked: [1000],
    keepUnmarked: [2000],
    keepUnjudged: [],
    keepProtected: [3000, 4000, 5000],
    reported: 0,
    afterCleanup: [
      '1000',
      `1000/${MARKER}`,
      `1000/${ZIP}`,
      '2000',
      `2000/${ZIP}`,
      '3000',
      `3000/${KEEP_MARK}`,
      `3000/${MARKER}`,
      `3000/${ZIP}`,
      '4000',
      `4000/${KEEP_MARK}`,
      `4000/${ZIP}`,
      '5000',
      `5000/${KEEP_MARK}`,
      `5000/${ZIP}`,
    ],
    safeModeB8: {
      after: [
        '1000',
        `1000/${MARKER}`,
        `1000/${ZIP}`,
        '3000',
        `3000/${KEEP_MARK}`,
        `3000/${MARKER}`,
        `3000/${ZIP}`,
        `3000/${ZIP}.partial`,
        '4000',
        `4000/${KEEP_MARK}`,
        `4000/${ZIP}`,
        '5000',
        `5000/${KEEP_MARK}`,
        `5000/${ZIP}`,
      ],
      reported: 0,
    },
    normalModeB8: {
      after: [
        '3000',
        `3000/${KEEP_MARK}`,
        `3000/${MARKER}`,
        `3000/${ZIP}`,
        `3000/${ZIP}.partial`,
        '4000',
        `4000/${KEEP_MARK}`,
        `4000/${ZIP}`,
        '5000',
        `5000/${KEEP_MARK}`,
        `5000/${ZIP}`,
      ],
      reported: 0,
    },
  },
  {
    // In doubt a folder is protected: a folder, a link or a failing check at `keep.mark` (the last
    // two reported once each), also in an unjudged folder, which reports its marker as well.
    name: 'keep.mark as a folder, as a link, with a failing check and in an unjudged folder',
    arrange: (files) => {
      intactZip(files, 1000);
      files.addDirectory(`${MANUAL}/1000/${KEEP_MARK}`);
      intactZip(files, 2000);
      files.addLink(`${MANUAL}/2000/${KEEP_MARK}`);
      intactZip(files, 3000);
      files.failOn('kind', `${MANUAL}/3000/${KEEP_MARK}`);
      unreadableMarker(files, 4000);
      intactZip(files, 4000);
      keep(files, 4000);
    },
    keepMarked: [],
    keepUnmarked: [],
    keepUnjudged: [],
    keepProtected: [1000, 2000, 3000, 4000],
    reported: 3,
    afterCleanup: ALL_IN_DOUBT,
    safeModeB8: { after: ALL_IN_DOUBT, reported: 3 },
    normalModeB8: { after: ALL_IN_DOUBT, reported: 3 },
  },
  {
    // Without an entry named `*.zip`, `keep.mark` protects nothing: the rules of ADR-0034 decide.
    name: 'keep.mark without a ZIP',
    arrange: (files) => {
      keep(files, 1000);
      partial(files, 1000);
    },
    keepMarked: [],
    keepUnmarked: [],
    keepUnjudged: [],
    reported: 0,
    afterCleanup: [],
    safeModeB8: { after: [], reported: 0 },
    normalModeB8: { after: [], reported: 0 },
  },
  {
    // ADR-0054, addendum point 5: a power loss undid B8's rename. The cleanup renames the finished
    // ones and deletes the one cut short. B8 leaves what the cleanup before it could not rename.
    name: 'a finished *.zip.partial, alone and with markers, next to one cut short',
    arrange: (files) => {
      finishedPartial(files, 1000);
      mark(files, 2000);
      files.addFile(`${MANUAL}/2000/${ORIGIN_A}`);
      finishedPartial(files, 2000);
      intactZip(files, 3000);
      files.addFile(`${MANUAL}/4000/${ZIP}.partial`, cutShortZip());
    },
    keepMarked: [],
    keepUnmarked: [3000],
    keepUnjudged: [],
    keepForPartial: [1000, 2000],
    reported: 0,
    afterCleanup: [
      '1000',
      `1000/${ZIP}`,
      '2000',
      `2000/${MARKER}`,
      `2000/${ORIGIN_A}`,
      `2000/${ZIP}`,
      '3000',
      `3000/${ZIP}`,
    ],
    safeModeB8: { after: FINISHED_PARTIALS, reported: 0 },
    normalModeB8: { after: FINISHED_PARTIALS, reported: 0 },
  },
  {
    // Neither the cleanup nor B8 touches a folder with a *.partial that has no final name to get,
    // whatever else is in it: next to an intact ZIP, next to one cut short that a newer backup of its
    // kind would replace, alone, unjudged, and protected.
    name: 'a finished *.partial that cannot get a final name',
    arrange: (files) => {
      intactZip(files, 1000);
      finishedPartial(files, 1000);
      finishedPartial(files, 2000, 'x.partial');
      cutShort(files, 3000);
      finishedPartial(files, 3000);
      files.addLink(`${MANUAL}/4000/${MARKER}`);
      finishedPartial(files, 4000, 'x.partial');
      intactZip(files, 5000);
      keep(files, 5000);
      finishedPartial(files, 5000);
      intactZip(files, 6000);
    },
    keepMarked: [],
    keepUnmarked: [1000, 6000],
    keepUnjudged: [],
    keepForPartial: [2000, 3000, 4000],
    keepProtected: [5000],
    reported: 1,
    cleanupReported: 5,
    afterCleanup: [...STUCK_PARTIALS, '6000', `6000/${ZIP}`],
    safeModeB8: { after: STUCK_PARTIALS, reported: 1 },
    normalModeB8: { after: STUCK_PARTIALS, reported: 1 },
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

/**
 * Runs B8 of a new, verified backup in `mode` on the layout and checks what it leaves: the new
 * folder untouched, the other entries as `expected` says, its reports, and no warning. Every folder
 * counts as confirmed by the plan before the rename, so this shows what B8's own judgement keeps; what
 * the plan confirms is in `manual-backup-protection.test.ts`.
 */
function expectB8Run(
  layout: GoldenLayout,
  mode: PreviousBackupDeletionMode,
  expected: B8Run,
): void {
  const files = layoutOf(layout);
  const newFolder = `${MANUAL}/${NEW_MS}`;
  intactZip(files, NEW_MS);
  if (mode === 'normal') mark(files, NEW_MS);
  files.addFile(OUTSIDE_FILE, storedZip());
  const newEntries = manualEntries(files).filter((entry) => isInNewFolder(entry));
  const outsideEntries = entriesOutsideManual(files);
  const reported: unknown[] = [];

  deletePreviousManualBackups({
    files,
    manualFolder: MANUAL,
    newFolder,
    mode,
    replaceable: judge(files).folders.map(({ path }) => ({
      path,
      confirmed: true,
      mayHoldBackup: true,
    })),
    reportError: (error) => reported.push(error),
  });

  const remaining = manualEntries(files);
  expect(remaining.filter((entry) => !isInNewFolder(entry))).toEqual([...expected.after].sort());
  expect(remaining.filter((entry) => isInNewFolder(entry))).toEqual(newEntries);
  expect(files.bytesOf(`${newFolder}/${ZIP}`)).toEqual(storedZip());
  expect(entriesOutsideManual(files)).toEqual(outsideEntries);
  expect(files.bytesOf(OUTSIDE_FILE)).toEqual(storedZip());
  expect(reported).toHaveLength(expected.reported);
}

/** Every entry below the document directory that is not inside `backups/manual/`, sorted. */
function entriesOutsideManual(files: FakeLeftoverFiles): string[] {
  return files.entries().filter((entry) => !entry.startsWith('backups/manual/'));
}

function isInNewFolder(entry: string): boolean {
  return entry === String(NEW_MS) || entry.startsWith(`${NEW_MS}/`);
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
        expect(takenAtOf(sets.keepProtected)).toEqual(layout.keepProtected ?? []);
        expect(takenAtOf(sets.keepForPartial)).toEqual(layout.keepForPartial ?? []);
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
      // rule of that time keeps among all judged folders is still there after the cleanup. An
      // unjudged folder is kept whatever its state; the pure test in
      // `manual-backup-folders.test.ts` covers its real state too.
      it('the leftover cleanup never deletes a folder that the first rule keeps of all folders', () => {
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
        for (const takenAt of takenAtOf(keepNewestBeforeAddendum(judged))) {
          expect(remaining).toContain(String(takenAt));
        }
      });

      it('B8 in safe mode keeps keepMarked and keepUnjudged and erases every other folder', () => {
        expectB8Run(layout, 'safe', layout.safeModeB8);
      });

      const { normalModeB8 } = layout;
      if (normalModeB8 !== undefined) {
        it('B8 in normal mode erases every other folder, clearing each refused one', () => {
          expectB8Run(layout, 'normal', normalModeB8);
        });
      }
    },
  );
});

/**
 * The sequence of ADR-0034 §5: an older marked and a newer unmarked backup, a restore of the marked one
 * in safe mode, then a manual backup in normal mode. Since the addendum of ADR-0054 the unmarked backup
 * stays, as it was made from other data than the new one.
 */
interface GoldenSequence {
  readonly name: string;
  readonly live: Extract<LiveConnection, 'held-in-safe-mode' | 'unreadable'>;
  readonly safety: 'zip' | 'folder';
  /** Fails unless the data from before the restore, as it was in `before`, is still in `after`. */
  readonly expectOldData: (after: DeviceState, before: DeviceState) => void;
}

const MARKED_MS = 1000;
const UNMARKED_MS = 2000;
/** After the restore, which runs at `DEVICE_NOW`. */
const NEXT_MS = DEVICE_NOW + 60_000;

const GOLDEN_SEQUENCES: readonly GoldenSequence[] = [
  {
    name: 'with a safety backup, the data from before the restore is in safety.zip',
    live: 'held-in-safe-mode',
    safety: 'zip',
    expectOldData: (after, before) => {
      const { fileStat } = filesOf(after);
      expect(fileStat.tagAt(real(SAFETY)).id).toBe(ENTRY_IDS.pending);
      expect(fileStat.textAt(real(SAFETY))).toBe(textOf(storedZip({ files: dataFilesIn(before) })));
    },
  },
  {
    // Without a connection: with one, damage does not lead to the folder fallback (#57).
    name: 'with the confirmed folder fallback, that data is in data.damaged-<ms>/',
    live: 'unreadable',
    safety: 'folder',
    expectOldData: (after, before) => {
      const { fileStat } = filesOf(after);
      expect(fileStat.tagAt(real(DAMAGED)).id).toBe(ENTRY_IDS.old);
      expect(entriesBelow(after, DAMAGED)).toEqual(entriesBelow(before, DATA));
      // The restore made no safety backup, so the one of an earlier restore stays.
      expect(fileStat.tagAt(real(SAFETY)).id).toBe(ENTRY_IDS.safety);
    },
  },
];

/** Every entry below `folder`, by its path relative to it. */
function entriesBelow(state: DeviceState, folder: string): unknown[] {
  const prefix = `${real(folder)}/`;
  return state.files
    .filter(([path]) => path.startsWith(prefix))
    .map(([path, entry]) => [path.slice(prefix.length), entry]);
}

/** A device that was never restored, with the files that `markerFor` names, and an older safety backup. */
function neverRestored(): DeviceState {
  return createDeviceState(({ fileStat }) => {
    fileStat.addFile(real(`${DATA}/home.db`), 1);
    for (const path of [PHOTO, INVOICE]) fileStat.addFile(real(`${DATA}/files/${path}`), 1);
    fileStat.setTag(real(DATA), { id: ENTRY_IDS.old, used: true });
    fileStat.addFile(real(SAFETY), 1);
    fileStat.setTag(real(SAFETY), { id: ENTRY_IDS.safety });
  }, '');
}

/** The user adds a photo. */
function withAddedEntry(state: DeviceState): DeviceState {
  const { fileStat } = filesOf(state);
  fileStat.addFile(real(ADDED_ENTRY), 1);
  return { ...state, files: fileStat.snapshot() };
}

/** A whole backup that has to end `done` without a warning or a report. */
async function backUp(state: DeviceState, start: DeviceBackupStart): Promise<DeviceBackupRun> {
  const run = await runDeviceBackup(state, start);
  expect(run.outcome).toMatchObject({ status: 'done', value: { status: 'done', warnings: [] } });
  expect(run.reports).toEqual([]);
  return run;
}

describe('golden sequence: a restore of the marked backup in safe mode, then a normal backup', () => {
  it.each(GOLDEN_SEQUENCES.map((sequence) => [sequence.name, sequence] as const))(
    '%s',
    async (_name, { live, safety, expectOldData }) => {
      const marked = await backUp(neverRestored(), { takenAt: MARKED_MS });
      const unmarked = await backUp(withAddedEntry(marked.after), {
        takenAt: UNMARKED_MS,
        mode: 'safe',
      });
      const isMarked = (takenAt: number) => has(unmarked.after, `${folderOf(takenAt)}/${MARKER}`);
      expect([isMarked(MARKED_MS), isMarked(UNMARKED_MS)]).toEqual([true, false]);
      const before = { ...unmarked.after, openConnections: live === 'held-in-safe-mode' ? 1 : 0 };

      const restore = await runDeviceRestore(before, markerFor(safety), { live });

      expect([restore.outcome?.status, restore.violations]).toEqual(['restored', []]);
      expect(restore.started?.status.kind).toBe('ready');
      expect(openedIn(restore.after)).toBe(ENTRY_IDS.restored);
      // The fake stages fixed files, which are those of the marked backup.
      expect(dataFilesIn(restore.after).sort()).toEqual([...marked.backup.files].sort());

      const next = await backUp(restore.after, { takenAt: NEXT_MS });

      expect([unmarked.backup.number, next.backup.number]).toEqual([null, CREATED_AT]);
      expect(next.outcome).toMatchObject({
        value: { fromOtherData: [folderOf(MARKED_MS), folderOf(UNMARKED_MS)] },
      });
      const made = [marked, unmarked, next].map(({ backup }) => backup.id);
      expect(intactBackupsIn(next.after).sort()).toEqual(made.sort());
      for (const takenAt of [MARKED_MS, UNMARKED_MS]) {
        expect(has(next.after, `${folderOf(takenAt)}/${KEEP_MARK}`)).toBe(true);
      }
      expectOldData(next.after, before);
    },
  );
});
