import { describe, expect, it } from 'vitest';
import { CALENDAR_DAY_MAX, CALENDAR_DAY_MIN } from './calendar-day';
import { checkDeviceInput, checkDevicePatch, type DeviceInput, type DevicePatch } from './device';

// Synthetic data only. Every non-ASCII character is an escape.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const CONTACT_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000c1';

/** Bidi override, which no text field accepts. */
const RLO = '\u202e';

describe('checkDeviceInput', () => {
  it('cleans every text and keeps the IDs and the day as given', () => {
    const result = checkDeviceInput({
      propertyId: PROPERTY_ID,
      roomId: ROOM_ID,
      contactId: CONTACT_ID,
      name: ' Heizung\n',
      manufacturer: ' Beispielwerk ',
      model: 'B\r\n200',
      serialNumber: ' SN-0001 ',
      installedAt: '2024-02-29',
      note: ' Wartung\nim Herbst ',
    });

    expect(result).toStrictEqual({
      ok: true,
      value: {
        propertyId: PROPERTY_ID,
        roomId: ROOM_ID,
        contactId: CONTACT_ID,
        name: 'Heizung',
        manufacturer: 'Beispielwerk',
        model: 'B 200',
        serialNumber: 'SN-0001',
        installedAt: '2024-02-29',
        note: 'Wartung\nim Herbst',
      },
    });
  });

  it('stores every left-out or blank optional field as null', () => {
    const leftOut = checkDeviceInput({ propertyId: PROPERTY_ID, name: 'Waschmaschine' });
    const blank = checkDeviceInput({
      propertyId: PROPERTY_ID,
      roomId: null,
      contactId: null,
      name: 'Waschmaschine',
      manufacturer: ' ',
      model: '\n',
      serialNumber: '',
      installedAt: '',
      note: ' \n ',
    });

    const expected = {
      ok: true,
      value: {
        propertyId: PROPERTY_ID,
        roomId: null,
        contactId: null,
        name: 'Waschmaschine',
        manufacturer: null,
        model: null,
        serialNumber: null,
        installedAt: null,
        note: null,
      },
    };
    expect(leftOut).toStrictEqual(expected);
    expect(blank).toStrictEqual(expected);
  });

  it('names every invalid field at once, in field order', () => {
    const result = checkDeviceInput({
      propertyId: ' ',
      roomId: '',
      contactId: ' ',
      name: ' \n ',
      manufacturer: 'a'.repeat(121),
      model: `B${RLO}200`,
      serialNumber: 'b'.repeat(121),
      installedAt: '2023-02-29',
      note: 'c'.repeat(5_001),
    });

    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'propertyId', code: 'required' },
          { field: 'roomId', code: 'required' },
          { field: 'contactId', code: 'required' },
          { field: 'name', code: 'required' },
          { field: 'manufacturer', code: 'tooLong', max: 120, actual: 121 },
          { field: 'model', code: 'invalidCharacters', codePoints: [0x202e] },
          { field: 'serialNumber', code: 'tooLong', max: 120, actual: 121 },
          { field: 'installedAt', code: 'invalidDay' },
          { field: 'note', code: 'tooLong', max: 5_000, actual: 5_001 },
        ],
      },
    });
  });

  it.each([
    ['a day that is no ISO text', '29.02.2024', { field: 'installedAt', code: 'invalidDay' }],
    [
      'a day before 1800',
      '1799-12-31',
      { field: 'installedAt', code: 'dayOutOfRange', min: CALENDAR_DAY_MIN, max: CALENDAR_DAY_MAX },
    ],
  ])('refuses %s as the day of installation', (_case, installedAt, issue) => {
    const result = checkDeviceInput({ propertyId: PROPERTY_ID, name: 'Heizung', installedAt });

    expect(result).toStrictEqual({ ok: false, error: { kind: 'validation', issues: [issue] } });
  });

  it('drops properties that are no field of a device', () => {
    const input = {
      propertyId: PROPERTY_ID,
      name: 'Heizung',
      deletedAt: 1,
      trashGroupId: 'x',
    } as DeviceInput;

    const result = checkDeviceInput(input);

    expect(result.ok && Object.keys(result.value)).toEqual([
      'propertyId',
      'roomId',
      'contactId',
      'name',
      'manufacturer',
      'model',
      'serialNumber',
      'installedAt',
      'note',
    ]);
  });
});

describe('checkDevicePatch', () => {
  it('cleans the given fields and leaves the others undefined', () => {
    expect(checkDevicePatch({ name: ' Therme\n', note: ' ' })).toStrictEqual({
      ok: true,
      value: {
        name: 'Therme',
        manufacturer: undefined,
        model: undefined,
        serialNumber: undefined,
        installedAt: undefined,
        note: null,
      },
    });
  });

  it('clears every optional field with null or a blank text', () => {
    expect(
      checkDevicePatch({
        manufacturer: null,
        model: ' ',
        serialNumber: null,
        installedAt: null,
        note: null,
      }),
    ).toStrictEqual({
      ok: true,
      value: {
        name: undefined,
        manufacturer: null,
        model: null,
        serialNumber: null,
        installedAt: null,
        note: null,
      },
    });
    expect(checkDevicePatch({ installedAt: '' })).toMatchObject({
      ok: true,
      value: { installedAt: null },
    });
  });

  it('names every invalid field at once, a cleared name as required', () => {
    const result = checkDevicePatch({
      name: null as unknown as string,
      manufacturer: `A${RLO}`,
      model: 'a'.repeat(121),
      serialNumber: `S${RLO}`,
      installedAt: '2024-13-01',
      note: `N${RLO}`,
    });

    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'name', code: 'required' },
          { field: 'manufacturer', code: 'invalidCharacters', codePoints: [0x202e] },
          { field: 'model', code: 'tooLong', max: 120, actual: 121 },
          { field: 'serialNumber', code: 'invalidCharacters', codePoints: [0x202e] },
          { field: 'installedAt', code: 'invalidDay' },
          { field: 'note', code: 'invalidCharacters', codePoints: [0x202e] },
        ],
      },
    });
  });

  it('drops the parents and the contact: a patch never moves or links a device', () => {
    const patch = {
      name: 'Therme',
      propertyId: PROPERTY_ID,
      roomId: ROOM_ID,
      contactId: CONTACT_ID,
    } as DevicePatch;

    const result = checkDevicePatch(patch);

    expect(result.ok && Object.keys(result.value)).toEqual([
      'name',
      'manufacturer',
      'model',
      'serialNumber',
      'installedAt',
      'note',
    ]);
  });
});
