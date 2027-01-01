import { describe, expect, it } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import { RestartRequiredError } from '../../../services/data-access/guarded-repositories';
import { isRollbackFailed } from '../../../services/database/rollback-failed';

describe('isRollbackFailed', () => {
  it('recognises a failed rollback', () => {
    expect(isRollbackFailed(new DatabaseError({ code: 'rollback-failed' }))).toBe(true);
  });

  it.each<[string, unknown]>([
    ['another database error', new DatabaseError({ code: 'read-failed', entity: 'room' })],
    ['a call refused after it', new RestartRequiredError()],
    ['an object that only looks like it', { detail: { code: 'rollback-failed' } }],
    ['no error', null],
  ])('is false for %s', (_name, error) => {
    expect(isRollbackFailed(error)).toBe(false);
  });
});
