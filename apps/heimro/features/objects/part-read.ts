/**
 * Reading a page part by part (#473, #474): a part that cannot be read, such as a document of a
 * kind this version does not know, never hides the rest of the page.
 */

/** One part of a page: what was read, or the error, which the screen explains in its place. */
export type PartRead<Value> =
  | { readonly kind: 'read'; readonly value: Value }
  | { readonly kind: 'failed'; readonly error: unknown };

/** Runs `read`; an error it throws comes back as `failed`. */
export function readPart<Value>(read: () => Value): PartRead<Value> {
  try {
    return { kind: 'read', value: read() };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}
