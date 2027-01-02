/**
 * What a form last read as stored (#600, #603), shared by the forms that ask before they drop input
 * (`use-discard-changes.ts`). A save that reported an error may have landed, so what is stored can
 * differ from what the form started with: the form reads it again after every save that did not
 * succeed and compares the input with that, not with its start.
 */
import { useState } from 'react';

/** Options of `useStoredInput`. */
export interface StoredInputOptions<Input> {
  /** What the form starts with; only the value of the first render counts. */
  readonly start: Input;
  /** The fields to compare. */
  readonly fields: readonly (keyof Input)[];
  /** What is stored now as the form would show it, or null if nobody can say. Never throws. */
  readonly read: () => Input | null;
}

/** What a form reads and calls; see `useStoredInput`. */
export interface StoredInput<Input> {
  /** What was last read as stored; outdated if the last read could not say. */
  readonly last: Input;
  /** Whether leaving would lose `input`: it differs, or nobody knows what is stored. */
  readonly differsFrom: (input: Input) => boolean;
  /** Reads again, after a save that did not succeed; returns the new `last`. */
  readonly readAgain: () => Input;
}

/** The last known stored state of a form (see the file comment). */
export function useStoredInput<Input>({
  start,
  fields,
  read,
}: StoredInputOptions<Input>): StoredInput<Input> {
  const [{ last, known }, setStored] = useState({ last: start, known: true });
  return {
    last,
    differsFrom: (input) => !known || fields.some((field) => input[field] !== last[field]),
    readAgain: () => {
      const found = read();
      const next = found ?? last;
      setStored({ last: next, known: found !== null });
      return next;
    },
  };
}
