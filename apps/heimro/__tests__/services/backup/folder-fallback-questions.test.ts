// The second question of a running restore (#511): the dialogs, and the wiring on real files while the
// data lock is held (`test-support/node-expo-platform.ts`). Synthetic data only.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { shareAsync } from 'expo-sharing';
import { Alert } from 'react-native';

import { momentOf } from '../../../features/backup/moment';
import { i18n } from '../../../i18n';
import { appDataLock } from '../../../services/backup/data-lock';
import {
  askFolderFallback,
  type FolderFallbackOffer,
} from '../../../services/backup/restore-folder-fallback';
import type { UnreadableKind } from '../../../services/backup/unreadable-database';
import {
  makeFolder,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';
import { storedZip } from '../../../test-support/stored-zip';

type Platform = typeof import('../../../test-support/node-expo-platform');
type Questions = typeof import('../../../services/backup/expo-folder-fallback-questions');

/** The container of the running test; the module mocks below read it on every call. */
const mockCurrent: { container: NodeContainer | null } = { container: null };

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name !== 'StoredFileStat' && name !== 'BackupExclusion') {
        return actual.requireNativeModule(name);
      }
      const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
      if (mockCurrent.container === null) throw new Error('test: no container');
      return platform.createNodeNativeModules(mockCurrent.container)(name);
    },
  };
});
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeFileSystem(mockCurrent.container);
});
jest.mock('expo-sqlite', () =>
  jest.requireActual<Platform>('../../../test-support/node-expo-platform').createNodeSqlite(),
);
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(() => Promise.resolve(true)),
  shareAsync: jest.fn(() => Promise.resolve()),
}));

const { liveFolderFallbackQuestions } = jest.requireActual<Questions>(
  '../../../services/backup/expo-folder-fallback-questions',
);

const NO_HANDLE: FolderFallbackOffer = { status: 'folder-fallback-offered', reason: 'no-handle' };
const unreadable = (kind: UnreadableKind): FolderFallbackOffer => ({
  status: 'folder-fallback-offered',
  reason: 'unreadable',
  unreadable: { kind, bytesAvailable: 9_000_000_000 },
  failure: { code: 'archive-failed', step: 'B7', reason: 'error' },
});
const DATABASE = 'Heimro kann die Datenbank mit den jetzigen Einträgen';
const FILES = 'Heimro kann einzelne Dateien von Fotos oder Dokumenten';
const OFFERS: [string, FolderFallbackOffer, string, boolean][] = [
  ['no-handle', NO_HANDLE, DATABASE, false],
  ['unreadable files', unreadable('stored-files'), FILES, true],
  ['an unreadable database', unreadable('open'), DATABASE, true],
];

// Noon UTC on 1 November and 1 December 2026.
const OLDER = 1_793_534_400_000;
const NEWER = 1_796_126_400_000;
/** No date can show this folder name. */
const NO_DATE = 8.64e15 + 1;

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

function addManualBackup(takenAt: number): string {
  const folder = `${container().documents}/backups/manual/${takenAt}`;
  makeFolder(folder);
  const path = `${folder}/Heimro-Backup.zip`;
  writeBytes(path, storedZip());
  return path;
}

interface ShownAlert {
  readonly title: string;
  readonly message: string;
  readonly labels: readonly string[];
}

/** Presses the buttons with `labels` in order; null closes the dialog. Returns what was shown. */
function pressing(...labels: (string | null)[]): ShownAlert[] {
  const shown: ShownAlert[] = [];
  jest.spyOn(Alert, 'alert').mockImplementation((title, message, buttons = [], options) => {
    shown.push({
      title: title ?? '',
      message: message ?? '',
      labels: buttons.map(({ text }) => text ?? ''),
    });
    const label = labels.shift();
    if (label === undefined) throw new Error('test: no answer left');
    if (label === null) options?.onDismiss?.();
    else buttons.find(({ text }) => text === label)?.onPress?.();
  });
  return shown;
}

/** Asks as the restore does: while it holds the data lock. */
function askUnderTheLock(offer: FolderFallbackOffer, signal = { aborted: false }) {
  const texts = { t: i18n.t, formatMoment: (ms: number) => momentOf(ms, i18n.t) };
  return appDataLock().runExclusive(
    () =>
      askFolderFallback({
        offer,
        questions: liveFolderFallbackQuestions(signal, texts),
        signal,
        report: () => undefined,
      }),
    { blocksWrites: true },
  );
}

beforeEach(() => {
  for (const folder of ['backups', 'backups/manual']) {
    makeFolder(`${container().documents}/${folder}`);
  }
});

afterEach(() => {
  removeTree(`${container().documents}/backups`);
  jest.restoreAllMocks();
  jest.mocked(shareAsync).mockReset();
  jest.mocked(shareAsync).mockResolvedValue(undefined);
});

afterAll(() => {
  removeTree(container().root);
});

describe.each(OFFERS)('the question for %s', (_name, offer, cause, afterRestart) => {
  it('says what cannot be read and what becomes of the data, never "beschädigt"', async () => {
    const shown = pressing(null);

    expect(await askUnderTheLock(offer)).toEqual({ status: 'declined' });

    const message = shown[0]?.message ?? '';
    expect(message).toContain(cause);
    expect(message.includes('auch nach einem Neustart nicht lesen')).toBe(afterRestart);
    // Nothing asked for a restart before `no-handle`, and it can help.
    expect(message.includes('zuerst abbrechen, Heimro neu starten')).toBe(!afterRestart);
    expect(message).toContain('bleiben die jetzigen Daten als Ordner auf diesem Gerät');
    expect(message).toContain('Diese Version von Heimro kann sie aber nicht wieder öffnen');
    expect(message).toContain('wer die App löscht, löscht auch diesen Ordner');
    expect(JSON.stringify(shown)).not.toMatch(/beschädigt/i);
  });

  it('names the way to share if nothing can be shared from here', async () => {
    const shown = pressing('Abbrechen');

    expect(await askUnderTheLock(offer)).toEqual({ status: 'declined' });

    expect(shown[0]?.labels).toEqual(['Abbrechen', 'Trotzdem ersetzen']);
    expect(shown[0]?.message).toContain(
      'abbrechen, auf dem Backup-Bildschirm teilen und die Wiederherstellung danach erneut starten',
    );
  });

  it('goes on only after "Trotzdem ersetzen"', async () => {
    pressing('Trotzdem ersetzen');

    expect(await askUnderTheLock(offer)).toEqual({ status: 'confirmed', offer });
  });

  it('offers to share the newest manual backup first, without waiting for the lock', async () => {
    addManualBackup(OLDER);
    const newest = addManualBackup(NEWER);
    const shown = pressing('Backup teilen', 'Erneut teilen', 'Trotzdem ersetzen');

    expect(await askUnderTheLock(offer)).toEqual({ status: 'confirmed', offer });

    expect(shown[0]?.labels).toEqual(['Backup teilen', 'Abbrechen', 'Trotzdem ersetzen']);
    expect(shown[0]?.message).toContain('1. Dezember 2026');
    // The backup screen, which says so too, lies below the running restore (ADR-0044).
    expect(shown[0]?.message).toContain('Es ist nicht verschlüsselt');
    expect(shown[1]?.title).toBe('Backup sicher abgelegt?');
    expect(shown[1]?.message).toContain('löscht auch diesen Ordner');
    expect(jest.mocked(shareAsync).mock.calls.map(([uri]) => uri)).toEqual([
      `file://${encodeURI(newest)}`,
      `file://${encodeURI(newest)}`,
    ]);
  });
});

it('explains a failed share, and stays a no without a yes', async () => {
  addManualBackup(NEWER);
  jest.mocked(shareAsync).mockRejectedValue(new Error('/secret/path'));
  const shown = pressing('Backup teilen', 'Zurück', null);

  expect(await askUnderTheLock(NO_HANDLE)).toEqual({ status: 'declined' });

  expect(shown.map(({ title }) => title)).toEqual([
    'Ohne Sicherheits-Backup ersetzen?',
    'Backup nicht geteilt',
    'Ohne Sicherheits-Backup ersetzen?',
  ]);
  expect(JSON.stringify(shown)).not.toContain('secret');
});

it('says so if the name of the backup is no date', async () => {
  addManualBackup(NO_DATE);
  const shown = pressing(null);

  await askUnderTheLock(NO_HANDLE);

  expect(shown[0]?.message).toContain('Backup vom unbekannten Datum');
});

it('asks nothing more after a cancel during the share', async () => {
  addManualBackup(NEWER);
  const signal = { aborted: false };
  jest.mocked(shareAsync).mockImplementation(() => {
    signal.aborted = true;
    return Promise.resolve();
  });
  const shown = pressing('Backup teilen');

  expect(await askUnderTheLock(NO_HANDLE, signal)).toEqual({ status: 'cancelled' });
  expect(shown).toHaveLength(1);
});
