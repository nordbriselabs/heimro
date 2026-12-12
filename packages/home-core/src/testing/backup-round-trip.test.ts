import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildBackupArchive, memorySource } from './backup-archive';
import {
  fileDigests,
  readNodeStagedHeader,
  sha256Hex,
  STAGED_DATABASE_NAME,
  stageBackupArchive,
  tableColumns,
  tableDigests,
} from './backup-round-trip';
import { textBytes } from './stored-zip';

// The Node stand-ins of the round trip's app side (#160): the branches the A-Q-1 test does not
// reach on its own. Synthetic data only.

const DATABASE = { name: 'database.sqlite', data: textBytes('synthetic database bytes') };
const PHOTO = { name: 'files/photo/a.jpg', data: textBytes('synthetic photo bytes') };

let stagingDir: string;

beforeEach(() => {
  stagingDir = mkdtempSync(join(tmpdir(), 'home-core-round-trip-helpers-'));
});

afterEach(() => {
  rmSync(stagingDir, { recursive: true, force: true });
});

describe('stageBackupArchive', () => {
  it('stages every entry under its staged name, byte for byte', async () => {
    const archive = buildBackupArchive([DATABASE, PHOTO]);

    const staged = await stageBackupArchive(
      memorySource(archive.bytes, { maxRead: 7 }),
      stagingDir,
    );

    expect(staged.ok && staged.value.stagedPath).toBe(join(stagingDir, STAGED_DATABASE_NAME));
    expect(readFileSync(join(stagingDir, STAGED_DATABASE_NAME))).toEqual(
      Buffer.from(DATABASE.data),
    );
    expect(readFileSync(join(stagingDir, 'files', 'photo', 'a.jpg'))).toEqual(
      Buffer.from(PHOTO.data),
    );
  });

  it('rejects a file that is no backup before staging anything', async () => {
    const staged = await stageBackupArchive(memorySource(textBytes('not a zip')), stagingDir);

    expect(staged).toEqual({ ok: false, error: { code: 'backup-not-recognized' } });
    expect(fileDigests(stagingDir)).toEqual({});
  });

  it('rejects an entry whose CRC-32 matches but whose SHA-256 differs from the manifest (R3)', async () => {
    const changed = { ...PHOTO, data: textBytes('synthetic photo bytez') };
    const archive = buildBackupArchive([DATABASE, PHOTO], { archiveFiles: [DATABASE, changed] });

    const staged = await stageBackupArchive(memorySource(archive.bytes), stagingDir);

    expect(staged).toEqual({ ok: false, error: { code: 'backup-corrupted', reason: 'hash' } });
  });

  it('never writes through a file that is already in the staging folder', async () => {
    writeFileSync(join(stagingDir, STAGED_DATABASE_NAME), 'left over');
    const archive = buildBackupArchive([DATABASE]);

    await expect(stageBackupArchive(memorySource(archive.bytes), stagingDir)).rejects.toThrow(
      /EEXIST/,
    );
    expect(readFileSync(join(stagingDir, STAGED_DATABASE_NAME), 'utf8')).toBe('left over');
  });
});

describe('readNodeStagedHeader', () => {
  it('reads at most the 100 header bytes, fewer of a shorter file', async () => {
    writeFileSync(join(stagingDir, 'long'), Buffer.alloc(150, 1));
    writeFileSync(join(stagingDir, 'short'), Buffer.alloc(10, 2));

    expect(await readNodeStagedHeader(join(stagingDir, 'long'))).toEqual(
      new Uint8Array(100).fill(1),
    );
    expect(await readNodeStagedHeader(join(stagingDir, 'short'))).toEqual(
      new Uint8Array(10).fill(2),
    );
  });
});

describe('tableDigests', () => {
  /** A database with one table `t` holding `values` in that order. */
  function digestOf(values: readonly (number | string)[]): string | undefined {
    const client = new Database(':memory:');
    try {
      client.exec('CREATE TABLE t (v)');
      for (const value of values) client.prepare('INSERT INTO t (v) VALUES (?)').run(value);
      return tableDigests(client)['t'];
    } finally {
      client.close();
    }
  }

  it('ignores the row order but not the values', () => {
    expect(digestOf([1, 'a'])).toBe(digestOf(['a', 1]));
    expect(digestOf([1, 'a'])).not.toBe(digestOf([2, 'a']));
  });

  it('tells a value that reads equal from one whose storage type changed', () => {
    const client = new Database(':memory:');
    try {
      client.exec('CREATE TABLE t (v); CREATE TABLE u (v)');
      client.exec('INSERT INTO t (v) VALUES (1); INSERT INTO u (v) VALUES (1.0)');
      const digests = tableDigests(client);
      expect(digests['t']).not.toBe(digests['u']);
    } finally {
      client.close();
    }
  });

  it('digests only the listed tables and columns, so a column added later does not count', () => {
    const client = new Database(':memory:');
    try {
      client.exec('CREATE TABLE t (v); CREATE TABLE u (v)');
      client.exec("INSERT INTO t (v) VALUES ('a'); INSERT INTO u (v) VALUES (1)");
      const before = tableColumns(client);
      const digestsBefore = tableDigests(client);
      client.exec("ALTER TABLE t ADD COLUMN w DEFAULT 'x'; CREATE TABLE z (v)");

      expect(before).toEqual({ t: ['v'], u: ['v'] });
      expect(tableColumns(client)).toEqual({ t: ['v', 'w'], u: ['v'], z: ['v'] });
      expect(tableDigests(client, before)).toEqual(digestsBefore);
      expect(tableDigests(client)['t']).not.toBe(digestsBefore['t']);
    } finally {
      client.close();
    }
  });

  it('throws if a listed table or column is missing', () => {
    const client = new Database(':memory:');
    try {
      client.exec('CREATE TABLE t (v)');
      expect(() => tableDigests(client, { t: ['gone'] })).toThrow();
      expect(() => tableDigests(client, { gone: ['v'] })).toThrow();
    } finally {
      client.close();
    }
  });
});

describe('sha256Hex', () => {
  it('is the lowercase hex SHA-256 of the bytes', () => {
    expect(sha256Hex(textBytes('a'))).toBe(
      'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb',
    );
  });
});

describe('fileDigests', () => {
  it('lists every regular file below the folder by its relative path, folders left out', () => {
    mkdirSync(join(stagingDir, 'photo', 'empty'), { recursive: true });
    writeFileSync(join(stagingDir, 'photo', 'a.jpg'), 'a');

    expect(fileDigests(stagingDir)).toEqual({
      'photo/a.jpg': 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb',
    });
  });
});
