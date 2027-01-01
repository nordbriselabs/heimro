// Who releases the copy when a PDF is picked again in the form (#477, #648). The way through the screen
// is tested in new-document-screen.test.tsx. Synthetic data only.
import { describe, expect, it, jest } from '@jest/globals';
import { act, renderHook } from '@testing-library/react-native';

import { usePickedPdf, type PickPdf } from '../../../features/documents/use-picked-pdf';
import type { PickedPdf } from '../../../services/documents/picked-pdf';

const TARGET = 'home';

/** A picked file whose `release` is counted; its content does not matter here. */
function pickedPdf() {
  const release = jest.fn<PickedPdf['release']>();
  return { release, picked: { release } as Partial<PickedPdf> as PickedPdf };
}

/** The hook with `first` as its file; the next pick brings `second`. */
async function renderWithFile() {
  const first = pickedPdf();
  const second = pickedPdf();
  const pickPdf = jest
    .fn<PickPdf>()
    .mockResolvedValueOnce({ kind: 'picked', picked: first.picked })
    .mockResolvedValueOnce({ kind: 'picked', picked: second.picked });
  const { result, unmount } = await renderHook(() => usePickedPdf<string>(pickPdf));
  await act(async () => result.current.start(TARGET));
  expect(result.current.file).toEqual({ picked: first.picked, target: TARGET });
  return { first, second, pickPdf, result, unmount };
}

describe('pickAgain', () => {
  it('deletes the new copy and keeps the current one when the save refuses it', async () => {
    const { first, second, result, unmount } = await renderWithFile();
    const replace = jest.fn(() => false);

    await act(async () => result.current.pickAgain(replace));

    expect(replace.mock.calls).toEqual([[second.picked]]);
    expect(second.release).toHaveBeenCalledTimes(1);
    expect(first.release).not.toHaveBeenCalled();
    expect(result.current.file?.picked).toBe(first.picked);
    expect(result.current.step).toEqual({ kind: 'idle' });

    // The current copy still belongs to the hook, and the new one is not deleted twice.
    await unmount();
    expect(first.release).toHaveBeenCalledTimes(1);
    expect(second.release).toHaveBeenCalledTimes(1);
  });

  it('deletes the current copy and keeps the new one when the save takes it', async () => {
    const { first, second, result } = await renderWithFile();

    await act(async () => result.current.pickAgain(() => true));

    expect(first.release).toHaveBeenCalledTimes(1);
    expect(second.release).not.toHaveBeenCalled();
    expect(result.current.file).toEqual({ picked: second.picked, target: TARGET });
  });

  it('opens no dialog without a file', async () => {
    const pickPdf = jest.fn<PickPdf>();
    const { result } = await renderHook(() => usePickedPdf<string>(pickPdf));

    await act(async () => result.current.pickAgain(() => true));

    expect(pickPdf).not.toHaveBeenCalled();
  });
});
