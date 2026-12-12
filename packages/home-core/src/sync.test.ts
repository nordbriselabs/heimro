import { describe, expect, it } from 'vitest';
import { createEntity, isDeleted, softDelete, touch, type Clock } from './sync';

const fixedClock = (iso: string): Clock => ({ now: () => new Date(iso) });
const ms = (iso: string): number => Date.parse(iso);

describe('sync fields', () => {
  const deps = { clock: fixedClock('2026-01-01T10:00:00.000Z'), newId: () => 'id-1' };

  it('creates an entity with id and timestamps', () => {
    const room = createEntity({ name: 'Küche' }, deps);
    expect(room).toEqual({
      name: 'Küche',
      id: 'id-1',
      createdAt: ms('2026-01-01T10:00:00.000Z'),
      updatedAt: ms('2026-01-01T10:00:00.000Z'),
      deletedAt: null,
    });
    expect(isDeleted(room)).toBe(false);
  });

  it('stores timestamps as integer milliseconds UTC', () => {
    const room = createEntity({ name: 'Küche' }, deps);
    expect(room.createdAt).toBe(1767261600000);
    expect(Number.isInteger(room.createdAt)).toBe(true);
  });

  it('touch only changes updatedAt', () => {
    const room = createEntity({ name: 'Küche' }, deps);
    const touched = touch(room, fixedClock('2026-01-02T10:00:00.000Z'));
    expect(touched.updatedAt).toBe(ms('2026-01-02T10:00:00.000Z'));
    expect(touched.createdAt).toBe(room.createdAt);
  });

  it('softDelete sets deletedAt and updatedAt', () => {
    const room = createEntity({ name: 'Küche' }, deps);
    const deleted = softDelete(room, fixedClock('2026-01-03T10:00:00.000Z'));
    expect(deleted.deletedAt).toBe(ms('2026-01-03T10:00:00.000Z'));
    expect(deleted.updatedAt).toBe(ms('2026-01-03T10:00:00.000Z'));
    expect(isDeleted(deleted)).toBe(true);
  });
});
