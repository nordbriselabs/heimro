// The save of a new document on fakes (#476): file first, then its row, and a retry by the table of
// ADR-0058 (ADR-0060 §9, guard 3, for a photo and for a PDF). What every save shares is also tested
// through the photo save (`save-photo.test.ts`). Synthetic data only.
import { beforeAll, describe, expect, it } from '@jest/globals';
import {
  DatabaseError,
  STORAGE_RESERVE_BYTES,
  type DatabaseErrorDetail,
  type Document,
  type DocumentInput,
  type EntityId,
} from '@nordbrise/home-core';

import { stripAndVerifyJpeg, type VerifiedJpeg } from '../../../domain/photos/verified-jpeg';
import { i18n } from '../../../i18n';
import { createFormatters } from '../../../i18n/format';
import { WritesBlockedError } from '../../../services/data-access/guarded-repositories';
import { documentSaveFailureMessage } from '../../../services/documents/document-save-message';
import {
  openNewDocumentSave,
  type NewDocumentDetails,
  type NewDocumentOutcome,
  type NewDocumentSave,
  type NewDocumentSaveDeps,
} from '../../../services/documents/save-new-document';
import type { VerifiedPdf } from '../../../services/documents/verified-pdf';
import { createFileSaveGuard } from '../../../services/files/file-save-guard';
import type { FileStat } from '../../../services/files/file-stat';
import { createCaptureLock } from '../../../services/photos/capture-lock';
import { createFakeFileStat } from '../../../test-support/fake-file-stat';
import { createFakeFileSync } from '../../../test-support/fake-file-sync';
import {
  addVerifiedPdf,
  fakePdfFiles,
  keptPdf,
  PDF_TEXT,
  PICKED_PDF_PATH,
} from '../../../test-support/fake-picked-pdf';
import { createFakeStoredFileWrites } from '../../../test-support/fake-stored-file-writes';
import { syntheticJpeg } from '../../../test-support/synthetic-jpeg';

const DATA = '/doc/data';
const PROPERTY = '019a0000-0000-7000-8000-0000000000a1';
const CONTACT = '019a0000-0000-7000-8000-0000000000b1';
const IDS = [
  '019a0000-0000-7000-8000-000000000001',
  '019a0000-0000-7000-8000-000000000002',
  '019a0000-0000-7000-8000-000000000003',
] as const;
const [FIRST_ID, SECOND_ID, THIRD_ID] = IDS;

/** What the document is made of. */
type FileKind = 'photo' | 'pdf';
const EXTENSIONS = { photo: 'jpg', pdf: 'pdf' } as const;

const filePathOf = (id: EntityId, kind: FileKind): string =>
  `${DATA}/files/document/${id}.${EXTENSIONS[kind]}`;
const pathOf = (id: EntityId): string => filePathOf(id, 'photo');

function verifiedJpeg(): VerifiedJpeg {
  const size = { widthPx: 12, heightPx: 9 };
  const result = stripAndVerifyJpeg(syntheticJpeg({ width: 12, height: 9 }), size);
  if (!result.ok) throw new Error('synthetic JPEG did not verify');
  return result.jpeg;
}

const JPEG = verifiedJpeg();
const DETAILS: NewDocumentDetails = {
  title: 'Rechnung Therme',
  kind: 'invoice',
  contactId: CONTACT,
  date: '2026-03-02',
  amountCents: 123_456,
  warrantyUntil: '2028-03-02',
};

const platformError = (): Error => new Error(`EIO: i/o error, open '${pathOf(FIRST_ID)}'`);
const databaseError = (detail: DatabaseErrorDetail): DatabaseError => new DatabaseError(detail);
const writeFailed = (step: 'begin' | 'statement' | 'commit'): DatabaseError =>
  databaseError({ code: 'write-failed', step, reason: 'error', entity: null });
const CONTACT_DELETED = databaseError({ code: 'entity-deleted', entity: 'contact', id: CONTACT });

let verifiedPdf: VerifiedPdf;

beforeAll(async () => {
  verifiedPdf = await addVerifiedPdf(createFakeFileStat());
});

/** What has to be free for one save. */
const neededFor = (kind: FileKind): number =>
  STORAGE_RESERVE_BYTES + (kind === 'pdf' ? PDF_TEXT.length : 0);

/** What the device says about the files; `null` passes the call on. */
type Unreadable = 'module' | 'lstat' | 'folder' | null;

function setUp(kind: FileKind = 'photo') {
  const tree = createFakeFileStat();
  tree.addDirectory(`${DATA}/files`);
  tree.addTextFile(PICKED_PDF_PATH, PDF_TEXT);
  const writes = createFakeStoredFileWrites(tree);
  const sync = createFakeFileSync();
  const guard = createFileSaveGuard();
  const lock = createCaptureLock();
  const log: string[] = [];
  const filesWritten: string[] = [];
  const picked = keptPdf(verifiedPdf);
  writes.onWrite((path) => {
    log.push('write');
    filesWritten.push(path);
  });
  sync.onCall(() => log.push('sync'));
  const device: { unreadable: Unreadable; free: number } = {
    unreadable: null,
    free: neededFor(kind),
  };

  /** The stored rows; like the table, never two with one ID. */
  const rows = new Map<EntityId, DocumentInput>();
  /** What the next creates do: throw, before or after the row is stored. */
  const plans: { readonly error: unknown; readonly lands: boolean }[] = [];
  const documents: NewDocumentSaveDeps['documents'] = {
    create: (id, input) => {
      log.push('create');
      const plan = plans.shift();
      if (plan !== undefined && !plan.lands) throw plan.error;
      if (rows.has(id)) throw databaseError({ code: 'entity-exists', entity: 'document', id });
      if (tree.lstat(filePathOf(id, kind)) === null) throw new Error('test: row without file');
      rows.set(id, input);
      if (plan !== undefined) throw plan.error;
      return { ok: true, value: { id, ...input } as unknown as Document };
    },
  };
  const fileStat: FileStat = {
    lstat: (path) => {
      if (device.unreadable === 'lstat' && path === filePathOf(FIRST_ID, kind)) {
        throw platformError();
      }
      if (device.unreadable === 'folder' && path === `${DATA}/files`) return { type: 'symlink' };
      return tree.lstat(path);
    },
    realpath: (path) => tree.realpath(path),
  };
  const ids: EntityId[] = [...IDS];
  const deps: NewDocumentSaveDeps = {
    guard,
    lock,
    files: {
      dataDirectory: DATA,
      loadFileStat: () => {
        if (device.unreadable === 'module') throw platformError();
        return fileStat;
      },
      loadFileSync: () => sync,
      writes,
    },
    availableDiskSpace: () => device.free,
    documents,
    pdfFiles: fakePdfFiles(tree),
    newId: () => {
      const id = ids.shift();
      if (id === undefined) throw new Error('test: no ID left');
      return id;
    },
  };
  return {
    tree,
    writes,
    sync,
    guard,
    lock,
    log,
    rows,
    device,
    deps,
    picked,
    open: (): NewDocumentSave => {
      const file = kind === 'pdf' ? { picked } : { photo: JPEG };
      const start = openNewDocumentSave({ ...file, propertyId: PROPERTY }, deps);
      if (start.kind !== 'open') throw new Error(`expected an open save, got ${start.kind}`);
      return start.save;
    },
    failCreate: (error: unknown, lands = false) => plans.push({ error, lands }),
    /** Every new file that was started. */
    filesWritten: () => filesWritten,
  };
}

type Test = ReturnType<typeof setUp>;

/** The whole message of a failed outcome, as the user reads it. */
function messageOf(outcome: NewDocumentOutcome): string {
  if (outcome.kind !== 'failed') throw new Error(`expected a failure, got ${outcome.kind}`);
  const deps = { t: i18n.t, formatNumber: createFormatters('de-DE').number };
  const { title, message } = documentSaveFailureMessage(outcome, deps);
  return `${title}. ${message}`;
}

describe('openNewDocumentSave', () => {
  it('writes and syncs document/<id>.jpg before it creates the row of an image', async () => {
    const test = setUp();
    const save = test.open();
    expect(test.log).toEqual([]);

    await expect(save.save(DETAILS)).resolves.toEqual({ kind: 'saved', documentId: FIRST_ID });

    expect(test.log).toEqual(['write', 'sync', 'create']);
    expect([...test.rows]).toEqual([
      [
        FIRST_ID,
        {
          ...DETAILS,
          propertyId: PROPERTY,
          filePath: `document/${FIRST_ID}.jpg`,
          fileType: 'image',
        },
      ],
    ]);
    expect(Array.from(test.writes.written.get(pathOf(FIRST_ID)) ?? [])).toEqual(
      Array.from(JPEG.bytes),
    );
  });

  it('stores one document for a double tap and for a tap after it is saved', async () => {
    const test = setUp();
    const save = test.open();

    const outcomes = [
      ...(await Promise.all([save.save(DETAILS), save.save(DETAILS)])),
      await save.save(DETAILS),
    ];

    expect(outcomes).toEqual(outcomes.map(() => ({ kind: 'saved', documentId: FIRST_ID })));
    expect(test.rows.size).toBe(1);
  });

  it('never takes the home, the path or the file type from the details', async () => {
    const test = setUp();
    const crafted = { ...DETAILS, propertyId: CONTACT, filePath: 'home.db', fileType: 'pdf' };

    await test.open().save(crafted);

    expect(test.rows.get(FIRST_ID)).toMatchObject({
      propertyId: PROPERTY,
      filePath: `document/${FIRST_ID}.jpg`,
      fileType: 'image',
    });
  });

  it('writes nothing for a refused detail, and saves once it is put right', async () => {
    const test = setUp();
    const save = test.open();

    await expect(save.save({ ...DETAILS, title: ' ' })).resolves.toMatchObject({
      kind: 'invalid',
      issues: [{ field: 'title', code: 'required' }],
    });
    expect(test.log).toEqual([]);

    await expect(save.save(DETAILS)).resolves.toMatchObject({ kind: 'saved' });
  });

  it('writes nothing below 200 MB, and saves the same photo once there is enough', async () => {
    const test = setUp();
    test.device.free = STORAGE_RESERVE_BYTES - 1;
    const save = test.open();

    const outcome = await save.save(DETAILS);

    expect(outcome).toEqual({ kind: 'failed', failure: 'low-storage', maybeSaved: false });
    expect(test.log).toEqual([]);
    test.device.free = STORAGE_RESERVE_BYTES;
    await expect(save.save(DETAILS)).resolves.toMatchObject({ kind: 'saved' });
  });

  it('creates no row after a failed sync, and retries with a new file', async () => {
    const test = setUp();
    test.sync.rejectNext(platformError());
    const save = test.open();

    await expect(save.save(DETAILS)).resolves.toEqual({
      kind: 'failed',
      failure: 'file-not-written',
      maybeSaved: false,
    });
    expect(test.rows.size).toBe(0);

    await expect(save.save(DETAILS)).resolves.toEqual({ kind: 'saved', documentId: SECOND_ID });
    // Left for the orphan cleanup.
    expect(test.tree.lstat(pathOf(FIRST_ID))).not.toBeNull();
  });
});

describe('a restore and the save of a document', () => {
  it('refuses the save while a restore runs, and writes nothing', () => {
    const test = setUp();
    test.guard.startRestore();

    expect(openNewDocumentSave({ photo: JPEG, propertyId: PROPERTY }, test.deps)).toEqual({
      kind: 'refused',
      failure: 'restore-running',
    });
    expect(test.log).toEqual([]);
  });

  it('refuses a restore until the document is saved', async () => {
    const test = setUp();
    test.failCreate(writeFailed('commit'));
    const save = test.open();
    const saveOpen = { started: false, reason: 'save-open' };
    expect(test.guard.startRestore()).toEqual(saveOpen);
    await save.save(DETAILS);
    expect(test.guard.startRestore()).toEqual(saveOpen);

    await save.save(DETAILS);

    expect(test.guard.startRestore()).toEqual({ started: true });
  });

  it('creates no row once the save has ended, also while the file is synced', async () => {
    const test = setUp();
    const held = test.sync.holdNext();
    const save = test.open();
    const attempt = save.save(DETAILS);
    await held.called;

    save.end();
    held.resolve();

    await expect(attempt).resolves.toEqual({ kind: 'ended' });
    await expect(save.save(DETAILS)).resolves.toEqual({ kind: 'ended' });
    expect(test.rows.size).toBe(0);
    expect(test.guard.startRestore()).toEqual({ started: true });
  });
});

// One case per cell of the table in ADR-0058, for `DocumentRepository.create`.
describe.each(['photo', 'pdf'] as const)('a retry after a failed create of a %s', (kindOfFile) => {
  const pathOf = (id: EntityId): string => filePathOf(id, kindOfFile);
  const noRow: [string, unknown][] = [
    ['blocked writes', new WritesBlockedError()],
    ['a contact in the trash', CONTACT_DELETED],
    ['a failed BEGIN', writeFailed('begin')],
    ['a failed statement', writeFailed('statement')],
  ];
  const maybeRow: [string, unknown, boolean][] = [
    ['a failed COMMIT that stored the row', writeFailed('commit'), true],
    ['a failed COMMIT that did not', writeFailed('commit'), false],
    ['a failed ROLLBACK', databaseError({ code: 'rollback-failed' }), true],
    ['an unknown error', platformError(), true],
  ];
  const changed: [string, (test: Test) => void][] = [
    ['has another size', ({ tree }) => tree.addFile(pathOf(FIRST_ID), 3)],
    [
      'is a folder',
      ({ tree }) => {
        tree.remove(pathOf(FIRST_ID));
        tree.addDirectory(pathOf(FIRST_ID));
      },
    ],
  ];
  const unreadable: [string, Exclude<Unreadable, null>][] = [
    ['the module does not load', 'module'],
    ['lstat throws', 'lstat'],
    ['data/files is not its folder', 'folder'],
  ];

  /** A save whose first create failed with `error`. */
  const failedOnce = async (error: unknown, lands: boolean) => {
    const test = setUp(kindOfFile);
    test.failCreate(error, lands);
    const save = test.open();
    const outcome = await save.save(DETAILS);
    expect(outcome.kind).toBe('failed');
    return { test, save };
  };

  it.each(noRow)('whole file, no row after %s: same ID, same file', async (_name, error) => {
    const { test, save } = await failedOnce(error, false);

    await expect(save.save(DETAILS)).resolves.toEqual({ kind: 'saved', documentId: FIRST_ID });

    expect(test.filesWritten()).toEqual([pathOf(FIRST_ID)]);
    expect([...test.rows.keys()]).toEqual([FIRST_ID]);
  });

  it.each(maybeRow)(
    'whole file, maybe a row after %s: same ID, same file',
    async (_name, error, lands) => {
      const { test, save } = await failedOnce(error, lands);

      await expect(save.save(DETAILS)).resolves.toEqual({ kind: 'saved', documentId: FIRST_ID });

      expect(test.filesWritten()).toEqual([pathOf(FIRST_ID)]);
      expect([...test.rows.keys()]).toEqual([FIRST_ID]);
    },
  );

  // The app deletes only files that no row names, so a stored row never misses its file.
  it.each([
    ['no row', new WritesBlockedError()],
    ['maybe a row', writeFailed('commit')],
  ])('missing file, %s: new ID, new file, and "not saved" is true again', async (_name, error) => {
    const { test, save } = await failedOnce(error, false);
    test.tree.remove(pathOf(FIRST_ID));
    test.device.free = 0;

    await expect(save.save(DETAILS)).resolves.toMatchObject({
      kind: 'failed',
      failure: 'low-storage',
      maybeSaved: false,
    });
    test.device.free = neededFor(kindOfFile);
    await expect(save.save(DETAILS)).resolves.toEqual({ kind: 'saved', documentId: SECOND_ID });
    expect([...test.rows.keys()]).toEqual([SECOND_ID]);
  });

  it.each(changed)('file that %s, no row: new ID, new file', async (_name, change) => {
    const { test, save } = await failedOnce(new WritesBlockedError(), false);
    change(test);

    await expect(save.save(DETAILS)).resolves.toEqual({ kind: 'saved', documentId: SECOND_ID });

    expect([...test.rows.keys()]).toEqual([SECOND_ID]);
  });

  it.each(changed)(
    'file that %s, maybe a row: new ID, new file, and the first ID stays remembered',
    async (_name, change) => {
      const { test, save } = await failedOnce(writeFailed('commit'), true);
      change(test);
      test.failCreate(new WritesBlockedError());

      const second = await save.save(DETAILS);

      expect(second).toEqual({ kind: 'failed', failure: 'writes-blocked', maybeSaved: true });
      expect(messageOf(second)).not.toContain('nicht gespeichert');
      await expect(save.save(DETAILS)).resolves.toEqual({ kind: 'saved', documentId: SECOND_ID });
      // The one case ADR-0058 leaves open: a whole second document next to the broken one.
      expect([...test.rows.keys()]).toEqual([FIRST_ID, SECOND_ID]);
    },
  );

  it.each(unreadable)('unknown file (%s), no row: gives the ID up', async (_name, kind) => {
    const { test, save } = await failedOnce(CONTACT_DELETED, false);
    test.device.unreadable = kind;
    const attempt = await save.save(DETAILS);
    test.device.unreadable = null;

    if (kind === 'lstat') {
      // Only the first file is unreadable, so the new one is saved at once.
      expect(attempt).toEqual({ kind: 'saved', documentId: SECOND_ID });
    } else {
      // Nothing can be written either; the second ID goes with that attempt, unless the picked PDF
      // could not be looked at before one was made.
      const nextId = kindOfFile === 'pdf' && kind === 'module' ? SECOND_ID : THIRD_ID;
      expect(attempt).toEqual({
        kind: 'failed',
        failure: 'storage-unavailable',
        maybeSaved: false,
      });
      await expect(save.save(DETAILS)).resolves.toEqual({ kind: 'saved', documentId: nextId });
    }
    expect(test.rows.has(FIRST_ID)).toBe(false);
    expect(test.rows.size).toBe(1);
  });

  it.each(
    unreadable.flatMap(([name, kind]) => [true, false].map((lands) => ({ name, kind, lands }))),
  )(
    'unknown file ($name), maybe a row (stored: $lands): fails and keeps the ID',
    async ({ kind, lands }) => {
      const { test, save } = await failedOnce(writeFailed('commit'), lands);
      test.device.unreadable = kind;

      const outcome = await save.save(DETAILS);

      expect(outcome).toEqual({
        kind: 'failed',
        failure: 'storage-unavailable',
        maybeSaved: true,
      });
      expect(messageOf(outcome)).not.toContain('nicht gespeichert');
      expect(messageOf(outcome)).toContain('zuerst unter „Dokumente“ nachsehen');
      expect(test.filesWritten()).toEqual([pathOf(FIRST_ID)]);
      expect(test.rows.size).toBe(lands ? 1 : 0);

      test.device.unreadable = null;
      await expect(save.save(DETAILS)).resolves.toEqual({ kind: 'saved', documentId: FIRST_ID });
      expect([...test.rows.keys()]).toEqual([FIRST_ID]);
      expect(test.filesWritten()).toEqual([pathOf(FIRST_ID)]);
    },
  );

  it.each(noRow)(
    'keeps a row an earlier try may have stored through %s with the same ID',
    async (_name, error) => {
      const { test, save } = await failedOnce(writeFailed('commit'), true);
      test.failCreate(error);

      await expect(save.save(DETAILS)).resolves.toMatchObject({ maybeSaved: true });
      test.device.unreadable = 'lstat';
      await expect(save.save(DETAILS)).resolves.toMatchObject({ failure: 'storage-unavailable' });

      expect([...test.rows.keys()]).toEqual([FIRST_ID]);
      expect(test.filesWritten()).toEqual([pathOf(FIRST_ID)]);
    },
  );
});

// Guard 3 of ADR-0060 §9; the steps of the write itself are in `stored-document-pdf.test.ts`.
describe('the save of a PDF', () => {
  const sourceGone = (maybeSaved: boolean) => ({
    kind: 'failed',
    failure: 'source-gone',
    maybeSaved,
  });

  it('writes and syncs document/<id>.pdf before it creates the row of a PDF', async () => {
    const test = setUp('pdf');

    await expect(test.open().save(DETAILS)).resolves.toEqual({
      kind: 'saved',
      documentId: FIRST_ID,
    });

    expect(test.log).toEqual(['write', 'sync', 'create']);
    expect(test.rows.get(FIRST_ID)).toEqual({
      ...DETAILS,
      propertyId: PROPERTY,
      filePath: `document/${FIRST_ID}.pdf`,
      fileType: 'pdf',
    });
    expect(test.tree.textAt(filePathOf(FIRST_ID, 'pdf'))).toBe(PDF_TEXT);
  });

  it('writes nothing below its size plus 200 MB, says so, and retries the same file', async () => {
    const test = setUp('pdf');
    test.device.free = neededFor('pdf') - 1;
    const save = test.open();

    const outcome = await save.save(DETAILS);

    expect(outcome).toEqual({
      kind: 'failed',
      failure: 'low-storage',
      maybeSaved: false,
      neededBytes: neededFor('pdf'),
    });
    expect(messageOf(outcome)).toContain('weniger als 201 MB frei');
    expect(test.log).toEqual([]);
    test.device.free += 1;
    await expect(save.save(DETAILS)).resolves.toMatchObject({ kind: 'saved' });
  });

  it('says that the copy is gone even if storage is low, and creates no row', async () => {
    const test = setUp('pdf');
    test.tree.remove(PICKED_PDF_PATH);
    test.device.free = 0;

    const outcome = await test.open().save(DETAILS);

    expect(outcome).toEqual(sourceGone(false));
    expect(messageOf(outcome)).toContain('Die Datei erneut wählen');
    expect(test.log).toEqual([]);
  });

  it('never reads a copy that was released', async () => {
    const test = setUp('pdf');
    const save = test.open();
    test.picked.release();

    await expect(save.save(DETAILS)).resolves.toEqual(sourceGone(false));
    expect(test.log).toEqual([]);
  });

  it('stores no document whose bytes are not the checked ones, and takes a new ID then', async () => {
    const test = setUp('pdf');
    test.tree.addTextFile(PICKED_PDF_PATH, PDF_TEXT.replace('synthetic', 'exchanged'));
    const save = test.open();

    await expect(save.save(DETAILS)).resolves.toEqual({
      kind: 'failed',
      failure: 'content-mismatch',
      maybeSaved: false,
    });
    expect(test.log).toEqual(['write']);

    test.tree.addTextFile(PICKED_PDF_PATH, PDF_TEXT);
    await expect(save.save(DETAILS)).resolves.toEqual({ kind: 'saved', documentId: SECOND_ID });
    expect([...test.rows.keys()]).toEqual([SECOND_ID]);
  });

  it('needs the copy no more once the file is stored: a retry only creates the row', async () => {
    const test = setUp('pdf');
    test.failCreate(new WritesBlockedError());
    const save = test.open();
    await save.save(DETAILS);
    test.tree.remove(PICKED_PDF_PATH);

    await expect(save.save(DETAILS)).resolves.toEqual({ kind: 'saved', documentId: FIRST_ID });
    expect(test.filesWritten()).toEqual([filePathOf(FIRST_ID, 'pdf')]);
  });

  it('never says "not saved" for a lost copy while an earlier try may have landed', async () => {
    const test = setUp('pdf');
    test.failCreate(writeFailed('commit'), true);
    const save = test.open();
    await save.save(DETAILS);
    test.tree.addFile(filePathOf(FIRST_ID, 'pdf'), 3);
    test.tree.remove(PICKED_PDF_PATH);

    const outcome = await save.save(DETAILS);

    expect(outcome).toEqual(sourceGone(true));
    expect(messageOf(outcome)).not.toContain('nicht gespeichert');
  });

  describe('with a file that was picked again', () => {
    const NEXT_PATH = PICKED_PDF_PATH.replace('961', '962');
    /** The PDF picked next, larger than the first. */
    const pickAgain = async (test: Test) => {
      const text = PDF_TEXT.replace('synthetic', 'picked again');
      return { text, picked: keptPdf(await addVerifiedPdf(test.tree, NEXT_PATH, text)) };
    };

    it('stores that file under the same save, and asks for its own size', async () => {
      const test = setUp('pdf');
      test.tree.remove(PICKED_PDF_PATH);
      const save = test.open();
      await save.save(DETAILS);
      const { text, picked } = await pickAgain(test);

      expect(save.replacePdf(picked)).toBe(true);

      // The whole time, no restore could start.
      expect(test.guard.startRestore()).toEqual({ started: false, reason: 'save-open' });
      await expect(save.save(DETAILS)).resolves.toMatchObject({
        failure: 'low-storage',
        neededBytes: STORAGE_RESERVE_BYTES + text.length,
      });
      test.device.free = STORAGE_RESERVE_BYTES + text.length;
      await expect(save.save(DETAILS)).resolves.toMatchObject({ kind: 'saved' });
      expect(test.tree.textAt(filePathOf(FIRST_ID, 'pdf'))).toBe(text);
      expect(save.replacePdf(picked)).toBe(false);
    });

    it('still knows that an earlier try may have stored the document', async () => {
      const test = setUp('pdf');
      test.failCreate(writeFailed('commit'), true);
      const save = test.open();
      await save.save(DETAILS);
      test.tree.addFile(filePathOf(FIRST_ID, 'pdf'), 3);
      test.tree.remove(PICKED_PDF_PATH);
      await save.save(DETAILS);
      const { picked } = await pickAgain(test);
      expect(save.replacePdf(picked)).toBe(true);

      test.device.free = 0;
      const outcome = await save.save(DETAILS);

      expect(outcome).toMatchObject({ failure: 'low-storage', maybeSaved: true });
      expect(messageOf(outcome)).not.toContain('nicht gespeichert');
    });

    it('is refused while a stored file waits for its row, during a try and after the end', async () => {
      const test = setUp('pdf');
      const { picked } = await pickAgain(test);
      test.failCreate(writeFailed('commit'));
      const save = test.open();
      const attempt = save.save(DETAILS);
      expect(save.replacePdf(picked)).toBe(false);
      await attempt;
      expect(save.replacePdf(picked)).toBe(false);

      save.end();
      expect(save.replacePdf(picked)).toBe(false);
    });

    it('never takes the place of a photo', async () => {
      const test = setUp();
      const { picked } = await pickAgain(test);
      expect(test.open().replacePdf(picked)).toBe(false);
    });
  });
});

describe('the details of a retry', () => {
  const WITHOUT_CONTACT: NewDocumentDetails = { ...DETAILS, contactId: null };

  it('can change after a create that certainly stored nothing, with the same photo', async () => {
    const test = setUp();
    test.failCreate(CONTACT_DELETED);
    const save = test.open();
    await expect(save.save(DETAILS)).resolves.toMatchObject({ failure: 'target-missing' });
    expect(save.areDetailsFixed).toBe(false);

    await expect(save.save(WITHOUT_CONTACT)).resolves.toMatchObject({ kind: 'saved' });

    expect(test.rows.get(FIRST_ID)).toMatchObject({ contactId: null });
    expect(test.filesWritten()).toEqual([pathOf(FIRST_ID)]);
  });

  it('stay what an unclear create may have stored, whatever is given', async () => {
    const test = setUp();
    test.failCreate(writeFailed('commit'));
    const save = test.open();
    const given = { ...DETAILS };
    await save.save(given);
    expect(save.areDetailsFixed).toBe(true);
    given.title = 'Danach geändert';

    // Not even checked: they are not used.
    await expect(save.save({ ...WITHOUT_CONTACT, title: '' })).resolves.toMatchObject({
      kind: 'saved',
    });

    expect(test.rows.get(FIRST_ID)).toMatchObject(DETAILS);
  });

  it.each([
    ['is missing', ({ tree }: Test) => tree.remove(pathOf(FIRST_ID))],
    ['has another size', ({ tree }: Test) => tree.addFile(pathOf(FIRST_ID), 3)],
  ])('stay the same when the file %s and is written anew', async (_name, change) => {
    const test = setUp();
    test.failCreate(writeFailed('commit'));
    const save = test.open();
    await save.save(DETAILS);
    change(test);
    expect(save.areDetailsFixed).toBe(true);

    // Unchecked, the empty title would leave a file whose row is refused.
    await expect(save.save({ ...WITHOUT_CONTACT, title: '' })).resolves.toEqual({
      kind: 'saved',
      documentId: SECOND_ID,
    });

    expect(test.rows.get(SECOND_ID)).toMatchObject(DETAILS);
  });

  it('are not checked while an attempt runs, nor once the document is saved', async () => {
    const test = setUp();
    const save = test.open();
    const refused = { ...DETAILS, title: '' };

    const outcomes = [
      ...(await Promise.all([save.save(DETAILS), save.save(refused)])),
      await save.save(refused),
    ];

    expect(outcomes).toEqual(outcomes.map(() => ({ kind: 'saved', documentId: FIRST_ID })));
    expect(test.rows.get(FIRST_ID)).toMatchObject(DETAILS);
  });

  it('are not checked once the save has ended', async () => {
    const save = setUp().open();
    save.end();

    await expect(save.save({ ...DETAILS, title: '' })).resolves.toEqual({ kind: 'ended' });
  });

  it('are free again for a new ID, once the unclear one was given up', async () => {
    const test = setUp();
    test.failCreate(writeFailed('commit'), true);
    const save = test.open();
    await save.save(DETAILS);
    test.tree.addFile(pathOf(FIRST_ID), 3);
    test.failCreate(CONTACT_DELETED);

    await expect(save.save(DETAILS)).resolves.toMatchObject({
      failure: 'target-missing',
      maybeSaved: true,
    });

    expect(save.areDetailsFixed).toBe(false);
    await expect(save.save(WITHOUT_CONTACT)).resolves.toMatchObject({ kind: 'saved' });
    expect(test.rows.get(SECOND_ID)).toMatchObject({ contactId: null });
  });
});
