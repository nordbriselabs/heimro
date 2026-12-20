// The calm note on files that stay on the device for now (ADR-0026 §4; #167): its German plural
// forms, and that it shows nothing for no files.
import { describe, expect, it } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

import { KeptFilesNote } from '../../../features/trash/kept-files-note';
import { format } from '../../../i18n/format';

describe('KeptFilesNote', () => {
  it('speaks of one file in the singular', async () => {
    await render(<KeptFilesNote count={1} />);

    expect(
      screen.getByText(
        '1 Datei bleibt vorerst auf dem Gerät, deine Einträge sind gelöscht. Es ist nichts zu tun.',
      ),
    ).toBeOnTheScreen();
  });

  it('formats a large count with the app format', async () => {
    await render(<KeptFilesNote count={1200} />);

    expect(
      screen.getByText(
        `${format.number(1200)} Dateien bleiben vorerst auf dem Gerät, deine Einträge sind gelöscht. Es ist nichts zu tun.`,
      ),
    ).toBeOnTheScreen();
  });

  it.each([[0], [-1], [1.5], [Number.NaN]])('shows nothing for %p', async (count) => {
    await render(<KeptFilesNote count={count} />);

    expect(screen.toJSON()).toBeNull();
  });
});
