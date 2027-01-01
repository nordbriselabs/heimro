// What a form last read as stored. The forms' own tests show it through the screens.
import { describe, expect, it } from '@jest/globals';
import { act, renderHook } from '@testing-library/react-native';

import { useStoredInput } from '../../../features/ui/use-stored-input';

interface Input {
  readonly name: string;
  readonly note: string;
  /** Not among the compared fields. */
  readonly other: string;
}

const START: Input = { name: 'Heizung', note: '', other: 'a' };
const LANDED: Input = { ...START, name: 'Therme' };

/** The hook over a stored state the test sets. */
async function renderStored() {
  const store: { now: Input | null } = { now: START };
  const { result, rerender } = await renderHook(
    ({ start }: { readonly start: Input }) =>
      useStoredInput<Input>({ start, fields: ['name', 'note'], read: () => store.now }),
    { initialProps: { start: START } },
  );
  const readAgain = async (): Promise<Input | undefined> => {
    let returned: Input | undefined;
    await act(() => {
      returned = result.current.readAgain();
    });
    return returned;
  };
  return { store, result, rerender, readAgain };
}

describe('useStoredInput', () => {
  it('compares the given fields with the first start', async () => {
    const { result, rerender } = await renderStored();
    await rerender({ start: LANDED });

    expect(result.current.last).toEqual(START);
    expect(result.current.differsFrom({ ...START, other: 'b' })).toBe(false);
    expect(result.current.differsFrom({ ...START, note: 'Keller' })).toBe(true);
  });

  it('compares with what it read again', async () => {
    const { store, result, readAgain } = await renderStored();
    store.now = LANDED;

    expect(await readAgain()).toEqual(LANDED);

    expect(result.current.last).toEqual(LANDED);
    expect(result.current.differsFrom(LANDED)).toBe(false);
    expect(result.current.differsFrom(START)).toBe(true);
  });

  it('keeps the last state but differs from everything while nobody knows, until a read works', async () => {
    const { store, result, readAgain } = await renderStored();
    store.now = LANDED;
    await readAgain();
    store.now = null;

    expect(await readAgain()).toEqual(LANDED);
    expect(result.current.last).toEqual(LANDED);
    expect(result.current.differsFrom(LANDED)).toBe(true);

    store.now = LANDED;
    await readAgain();
    expect(result.current.differsFrom(LANDED)).toBe(false);
  });
});
