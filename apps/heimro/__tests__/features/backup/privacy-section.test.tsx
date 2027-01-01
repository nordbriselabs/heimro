// The privacy text of the backup screen (#292): what it says, and that its numbers are those of the lists.
// Synthetic data only.
import { describe, expect, it } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

import { PrivacySection, type PrivacySectionProps } from '../../../features/backup/privacy-section';
import { dataFoldersOf } from '../../../test-support/data-folders';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import { safetyBackupsOf } from '../../../test-support/safety-backups';

const MS = Date.UTC(2026, 11, 1);
const UNREADABLE = { status: 'unreadable' } as const;

const READING = /^Heimro sucht noch nach Backups/;
const ON_DEVICE = 'Auf diesem Gerät liegen gerade:';
const NONE =
  'In den Listen auf dieser Seite stehen gerade weder Backups noch beiseitegelegte Daten.';
const HIDDEN = /^Vielleicht liegen auf diesem Gerät weitere/;

const EMPTY: PrivacySectionProps = {
  kept: keptBackupsOf([]),
  safety: safetyBackupsOf([]),
  folders: dataFoldersOf([]),
};

/** `count` of everything the lists can show. */
function listsWith(count: number): PrivacySectionProps {
  const times = Array.from({ length: count }, (_, index) => MS + index);
  return {
    kept: keptBackupsOf(
      times.map((takenAt) => ({ takenAt, shareablePath: `/${takenAt}.zip` })),
      { furtherCopies: times.map((at) => ({ takenAt: at + 1000, sizeInBytes: 1 })) },
    ),
    safety: safetyBackupsOf(times.map((keptAt) => ({ backup: { keptAt } }))),
    folders: dataFoldersOf(
      times.flatMap((at) => [
        { deletableName: `data.damaged-${at}` },
        { deletableName: `data.damaged-${at}-unused` },
      ]),
    ),
  };
}

async function show(props: Partial<PrivacySectionProps> = {}): Promise<void> {
  await render(<PrivacySection {...EMPTY} {...props} />);
}

describe('what it says', () => {
  it.each([
    [
      'what is in a backup and that anyone can read it',
      /nicht verschlüsselt.*Fotos.*Einträge.*Papierkorb.*Änderungsverlauf.*Wer die Datei hat, kann alles lesen/,
    ],
    [
      'that backups leave the device only if shared, or in an Android device transfer (ADR-0056)',
      /lädt nichts selbst hoch\. Selbst erstellte Backups und Sicherheits-Backups verlassen dieses Gerät nur, wenn sie geteilt werden oder wenn ein Android-Gerät sie beim Einrichten eines neuen Telefons dorthin überträgt/,
    ],
    [
      'that the iOS device backup holds the data, but none of the backup folders (ADR-0010, ADR-0039)',
      /iPhone.*Gerätebackup.*die Daten in Heimro.*iCloud.*[Bb]eiseitegelegte Daten und unbenutzte Backups.*Nicht darin sind selbst erstellte Backups, Sicherheits-Backups und die Kopien.*Updates/,
    ],
    [
      'that the Google backup holds no data and no backups, but a device transfer can copy both (ADR-0010, ADR-0056)',
      /^Auf Android.*die Daten in Heimro und alle Backups nicht im Google-Backup.*neuen Telefons.*übertragen, zusammen mit allen Kopien/,
    ],
    [
      'how long copies stay and where to delete them',
      /Nach jeder Wiederherstellung bleiben .*früheren.*Backups.*bis es weiter oben auf dieser Seite gelöscht/,
    ],
    [
      'that a restore brings back what was deleted for good',
      /endgültig gelöscht.*wiederhergestellt, sind sie wieder in Heimro/,
    ],
    [
      'which copies it does not count',
      /^Nicht mitgezählt.*Sicherheits-Backup.*Erstellen und Teilen.*kurzzeitig.*danach oder bei einem späteren Start/,
    ],
    [
      'what the copies made at updates hold, and which of them the user can delete (ADR-0061 §4)',
      /Updates.*mit Papierkorb, Änderungsverlauf und Kontaktdaten anderer.*Löschen lassen sich nur die, die Heimro als Kopien aus der Zeit vor einer Wiederherstellung erkennt.*Manche erscheinen dort erst, wenn beiseitegelegte Daten gelöscht sind[.] Bei allen anderen geht das in Heimro nicht, auch nicht bei denen der heutigen Daten[.].*höchstens drei/,
    ],
    [
      'what holds for support data',
      /Support.*alles, was Heimro auf diesem Gerät von den Daten findet.*Kontaktdaten anderer.*Reste endgültig gelöschter Einträge.*nicht verschlüsselt.*verschickt sie nie selbst: Sie müssen von Hand geteilt werden.*spätestens nach 30 Tagen/,
    ],
    [
      'that the copies from before a restore have a file of their own, also with a working app (ADR-0061 §4)',
      /Kopien aus der Zeit vor einer Wiederherstellung, lassen sich auch diese .* teilen, selbst wenn Heimro normal funktioniert[.] Die Datei dafür enthält nur solche Kopien.*Kontaktdaten anderer.*endgültig gelöschte Einträge/,
    ],
  ])('%s', async (_what, text) => {
    await show();
    expect(screen.getByRole('header', { name: 'Datenschutz' })).toBeOnTheScreen();
    expect(screen.getByText(text)).toBeOnTheScreen();
  });

  // The Android device transfer copies everything (ADR-0056).
  it('never says that sharing is the only way off the device', async () => {
    await show(listsWith(2));
    expect(screen.queryByText(/nur, wenn sie geteilt werden(?! oder wenn ein Android)/)).toBeNull();
  });

  it('has no word about the "abgesicherter Modus"', async () => {
    await show(listsWith(2));
    expect(screen.queryByText(/abgesichert/i)).toBeNull();
  });
});

describe('the numbers', () => {
  it('names one of each in the singular', async () => {
    await show(listsWith(1));
    expect(screen.getByText(ON_DEVICE)).toBeOnTheScreen();
    for (const line of [
      '1 selbst erstelltes Backup',
      '1 weitere Kopie, die Heimro nicht prüfen kann',
      '1 Sicherheits-Backup',
      '1 Eintrag mit beiseitegelegten Daten',
      '1 unbenutztes Backup aus einer unterbrochenen Wiederherstellung',
    ]) {
      expect(screen.getByText(line)).toBeOnTheScreen();
    }
    for (const other of [READING, NONE, HIDDEN]) expect(screen.queryByText(other)).toBeNull();
  });

  // More than two manual backups can stay (ADR-0054).
  it('names several of each in the plural', async () => {
    await show(listsWith(3));
    for (const line of [
      '3 selbst erstellte Backups',
      '3 weitere Kopien, die Heimro nicht prüfen kann',
      '3 Sicherheits-Backups',
      '3 Einträge mit beiseitegelegten Daten',
      '3 unbenutzte Backups aus unterbrochenen Wiederherstellungen',
    ]) {
      expect(screen.getByText(line)).toBeOnTheScreen();
    }
  });

  it('leaves out what there is none of', async () => {
    await show({ safety: safetyBackupsOf([{ backup: 'safety' }]) });
    expect(screen.getByText('1 Sicherheits-Backup')).toBeOnTheScreen();
    expect(screen.queryByText(/^[0-9]+ (?!Sicherheits)/)).toBeNull();
  });

  it('says that there is none only if every list was read completely', async () => {
    await show();
    expect(screen.getByText(NONE)).toBeOnTheScreen();
    for (const other of [ON_DEVICE, READING, HIDDEN]) {
      expect(screen.queryByText(other)).toBeNull();
    }
  });

  it.each<[string, Partial<PrivacySectionProps>]>([
    ['the manual backups', { kept: UNREADABLE }],
    ['one manual backup', { kept: keptBackupsOf([], { mayHideCopies: true }) }],
    ['the safety backups', { safety: UNREADABLE }],
    ['the data set aside', { folders: UNREADABLE }],
  ])('says that there may be more if it could not read %s', async (_what, props) => {
    await show(props);
    expect(screen.getByText(HIDDEN)).toBeOnTheScreen();
    expect(screen.queryByText(NONE)).toBeNull();
  });

  it.each<[string, Partial<PrivacySectionProps>]>([
    ['the manual backups', { kept: null }],
    ['the safety backups', { safety: null }],
    ['the data set aside', { folders: null }],
  ])('gives no number before it has read %s', async (_what, props) => {
    await show({ ...listsWith(1), ...props });
    expect(screen.getByText(READING)).toBeOnTheScreen();
    for (const other of [ON_DEVICE, NONE, /^1 /]) expect(screen.queryByText(other)).toBeNull();
  });
});
