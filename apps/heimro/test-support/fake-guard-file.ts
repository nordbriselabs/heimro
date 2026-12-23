/**
 * An in-memory guard file for Jest (`start-cleanup-guard.ts`), whose operations a test can make
 * fail. Outside `__tests__/`, because Jest runs every file there as a test file. Import it from
 * tests only.
 */
import type { GuardFile } from '../services/backup/start-cleanup-guard';

/** A `GuardFile` whose text tests set and read. */
export interface FakeGuardFile extends GuardFile {
  text: string | null;
  /** The operations that changed something or tried to. */
  readonly changes: string[];
  readonly failing: Set<keyof GuardFile>;
}

/** A guard file holding `text`, or none for null. */
export function createFakeGuardFile(text: string | null = null): FakeGuardFile {
  const failIfAsked = (operation: keyof GuardFile): void => {
    if (fake.failing.has(operation)) throw new Error('/private/secret/path: EIO');
  };
  const fake: FakeGuardFile = {
    text,
    changes: [],
    failing: new Set(),
    read: () => {
      failIfAsked('read');
      return fake.text;
    },
    create: (content) => {
      fake.changes.push('create');
      failIfAsked('create');
      if (fake.text !== null) throw new Error('exists');
      fake.text = content;
    },
    remove: () => {
      fake.changes.push('remove');
      failIfAsked('remove');
      fake.text = null;
    },
  };
  return fake;
}

/** The text of a guard file of `build` with this counter. */
export function guardRecord(build: string, attempts: number): string {
  return JSON.stringify({ build, attempts });
}
