import { describe, expect, it } from 'vitest';
import { checkPropertyWithFloorsInput, type NewPropertyFloor } from './property-with-floors';

// Synthetic IDs only.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const OTHER_FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000012';

describe('checkPropertyWithFloorsInput', () => {
  it('returns the cleaned rows, each Floor below the Property with its index as sortOrder', () => {
    const result = checkPropertyWithFloorsInput(PROPERTY_ID, {
      property: { name: ' Haus ', address: ' ' },
      floors: [
        { id: FLOOR_ID, name: ' Keller ' },
        { id: OTHER_FLOOR_ID, name: 'Erd\ngeschoss' },
      ],
    });

    expect(result).toEqual({
      ok: true,
      value: {
        property: { name: 'Haus', address: null, coverPhotoId: null },
        floors: [
          { id: FLOOR_ID, propertyId: PROPERTY_ID, name: 'Keller', sortOrder: 0 },
          { id: OTHER_FLOOR_ID, propertyId: PROPERTY_ID, name: 'Erd geschoss', sortOrder: 1 },
        ],
      },
    });
  });

  it('drops extra fields of a Floor, so they never reach a stored row', () => {
    const floor = { id: FLOOR_ID, name: 'Keller', sortOrder: 7, deletedAt: 1 } as NewPropertyFloor;

    const result = checkPropertyWithFloorsInput(PROPERTY_ID, {
      property: { name: 'Haus' },
      floors: [floor],
    });

    expect(result.ok && result.value.floors).toEqual([
      { id: FLOOR_ID, propertyId: PROPERTY_ID, name: 'Keller', sortOrder: 0 },
    ]);
  });

  it('reports only the Property when every Floor passes', () => {
    const result = checkPropertyWithFloorsInput(PROPERTY_ID, {
      property: { name: '' },
      floors: [{ id: FLOOR_ID, name: 'Keller' }],
    });

    expect(result).toEqual({
      ok: false,
      error: { kind: 'validation', property: [{ field: 'name', code: 'required' }], floors: [] },
    });
  });
});
