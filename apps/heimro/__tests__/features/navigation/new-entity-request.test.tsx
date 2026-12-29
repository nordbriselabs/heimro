// "Neuer Kontakt" and "Neues Gerät" (#474, #475) without a navigator: which form gets the new entity.
// Since #479 the Home and the Documents tab can each have a form that waits.
import { describe, expect, it, jest } from '@jest/globals';
import { act, renderHook } from '@testing-library/react-native';

import { newEntityRequest } from '../../../features/navigation/new-entity-request';
import { refocus } from '../../../test-support/fake-focus';

jest.mock('expo-router', () => ({
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

function setUp() {
  const openForm = jest.fn();
  const { useRequest, deliver } = newEntityRequest<string>(openForm);
  /** A form that asks for a new entity. */
  const form = async (roomId?: string | null) => {
    const onCreated = jest.fn();
    const { result, unmount } = await renderHook(() => useRequest('house', onCreated, roomId));
    return { ask: () => act(() => result.current()), onCreated, unmount };
  };
  return { openForm, deliver, form };
}

describe('newEntityRequest', () => {
  it('delivers to each of two waiting forms its own entity, once', async () => {
    const { deliver, form } = setUp();
    const [first, second] = [await form(), await form()];
    await first.ask();
    await second.ask();

    deliver('1', 'for the first');
    deliver('2', 'for the second');
    deliver('2', 'again');

    expect(first.onCreated.mock.calls).toEqual([['for the first']]);
    expect(second.onCreated.mock.calls).toEqual([['for the second']]);
  });

  it('names the room only if there is one', async () => {
    const { openForm, form } = setUp();
    await (await form('kitchen')).ask();
    await (await form(null)).ask();

    expect(openForm.mock.calls).toEqual([
      [{ propertyId: 'house', requestId: '1', roomId: 'kitchen' }],
      [{ propertyId: 'house', requestId: '2' }],
    ]);
  });

  it('delivers nothing for an earlier request, an unknown one or a form that is gone', async () => {
    const { deliver, form } = setUp();
    const asking = await form();
    await asking.ask();
    await refocus();
    await asking.ask();

    deliver('1', 'late');
    deliver('9', 'unknown');
    deliver(undefined, 'none');
    await asking.unmount();
    deliver('2', 'gone');

    expect(asking.onCreated).not.toHaveBeenCalled();
  });
});
