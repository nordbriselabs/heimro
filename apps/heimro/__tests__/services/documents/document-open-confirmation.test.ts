// The confirmation that a PDF may go to another app on Android (ADR-0060 §5, §9 guard 6): only the
// notice the user confirmed creates one, and it is good for one use. Synthetic data.
import { describe, expect, it, jest } from '@jest/globals';

import type { AskDialog, Dialog } from '../../../services/dialog';
import {
  confirmOpeningDocument,
  takeOpenConfirmation,
  type DocumentOpenConfirmation,
} from '../../../services/documents/document-open-confirmation';

const ID = '01890a5d-ac96-774b-bcce-b302099a8057';
const TEXTS = { title: 'Titel', message: 'Hinweis', confirm: 'Öffnen', cancel: 'Abbrechen' };

/** Answers the notice with its cancel or confirm button, or closes it without one. */
function answering(
  answer: 'cancel' | 'default' | 'dismissed',
  shown: Dialog<string>[] = [],
): AskDialog {
  return (dialog) => {
    shown.push(dialog);
    const button = dialog.buttons.find(({ style }) => style === answer);
    return Promise.resolve(button?.choice ?? dialog.dismissChoice);
  };
}

describe('confirmOpeningDocument', () => {
  it('shows the notice with the given texts', async () => {
    const shown: Dialog<string>[] = [];

    await confirmOpeningDocument(ID, TEXTS, answering('default', shown));

    expect(shown).toEqual([
      {
        title: 'Titel',
        message: 'Hinweis',
        buttons: [
          { choice: 'cancel', label: 'Abbrechen', style: 'cancel' },
          { choice: 'open', label: 'Öffnen', style: 'default' },
        ],
        dismissChoice: 'cancel',
      },
    ]);
  });

  it.each([
    ['cancelled', 'cancel'],
    ['closed without a button', 'dismissed'],
  ] as const)('gives no confirmation when the notice is %s', async (_case, answer) => {
    expect(await confirmOpeningDocument(ID, TEXTS, answering(answer))).toBeNull();
  });

  it('gives no confirmation when the notice cannot be shown', async () => {
    const ask = jest.fn(() => Promise.reject(new Error('synthetic')));

    await expect(confirmOpeningDocument(ID, TEXTS, ask)).rejects.toThrow('synthetic');
  });

  it('asks again for every confirmation', async () => {
    const shown: Dialog<string>[] = [];

    const first = await confirmOpeningDocument(ID, TEXTS, answering('default', shown));
    const second = await confirmOpeningDocument(ID, TEXTS, answering('default', shown));

    expect(shown).toHaveLength(2);
    expect(second).not.toBe(first);
  });
});

describe('takeOpenConfirmation', () => {
  it('gives the ID of the document once', async () => {
    const confirmation = await confirmOpeningDocument(ID, TEXTS, answering('default'));

    expect(takeOpenConfirmation(confirmation)).toBe(ID);
    expect(takeOpenConfirmation(confirmation)).toBeNull();
  });

  it('knows no value that the notice did not create, not even a copy of a real one', async () => {
    const real = await confirmOpeningDocument(ID, TEXTS, answering('default'));

    for (const forged of [null, undefined, true, ID, {}, { documentId: ID }, { ...real }]) {
      expect(takeOpenConfirmation(forged as DocumentOpenConfirmation | null)).toBeNull();
    }
    expect(takeOpenConfirmation(real)).toBe(ID);
  });
});
