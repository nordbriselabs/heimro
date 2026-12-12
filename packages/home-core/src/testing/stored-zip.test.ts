import { describe, expect, it } from 'vitest';
import { planStoredZip } from '../backup/zip/plan';
import { assembleStoredZip, buildStoredZip, textBytes } from './stored-zip';

describe('assembleStoredZip', () => {
  const plan = planStoredZip([{ name: 'a', size: 2, crc32: 0 }]);

  it('refuses a data list of another length than the plan', () => {
    expect(() => assembleStoredZip(plan, [])).toThrow('one data array per planned entry');
  });

  it('refuses data of another size than planned', () => {
    expect(() => assembleStoredZip(plan, [textBytes('abc')])).toThrow('differs from its size');
  });

  it('returns a plain Uint8Array of the planned size', () => {
    const bytes = assembleStoredZip(plan, [textBytes('ab')]);

    expect(bytes.constructor).toBe(Uint8Array);
    expect(bytes.length).toBe(plan.archiveSize);
  });
});

describe('buildStoredZip', () => {
  it('plans each file with its size and CRC-32', () => {
    const { plan } = buildStoredZip([{ name: 'n', data: textBytes('123456789') }]);

    expect(plan.entries[0]).toMatchObject({ name: 'n', size: 9, crc32: 0xcbf43926 });
  });
});
