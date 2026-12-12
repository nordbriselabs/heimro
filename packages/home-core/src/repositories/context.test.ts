import { describe, expectTypeOf, it } from 'vitest';
import type { WriteContext } from '../store/transaction';
import type { RepositoryContext } from './context';

describe('RepositoryContext', () => {
  it('is assignable to the write transaction context, which the repositories hand it to', () => {
    expectTypeOf<RepositoryContext>().toExtend<WriteContext>();
  });

  it('has exactly the fields of the write transaction context', () => {
    expectTypeOf<keyof RepositoryContext>().toEqualTypeOf<keyof WriteContext>();
  });
});
