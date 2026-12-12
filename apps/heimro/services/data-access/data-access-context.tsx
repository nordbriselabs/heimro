/**
 * The React context that hands the screens their data access (`data-access.ts`). The root layout
 * provides it once; a screen reads it with `useDataAccess()` and works with repositories only
 * when `kind` is `ready`.
 */
import { createContext, useContext, type ReactNode } from 'react';

import type { DataAccess } from './data-access';

const DataAccessContext = createContext<DataAccess | null>(null);

/** Props of `DataAccessProvider`. */
export interface DataAccessProviderProps {
  /** The data access every screen below gets; stable for the app's lifetime. */
  readonly value: DataAccess;
  readonly children: ReactNode;
}

/** Hands `value` to every screen below. */
export function DataAccessProvider({ value, children }: DataAccessProviderProps) {
  return <DataAccessContext.Provider value={value}>{children}</DataAccessContext.Provider>;
}

/**
 * The data access of the nearest `DataAccessProvider`.
 *
 * @throws {MissingDataAccessProviderError} outside a provider: a wiring error, which must fail
 *   loudly instead of looking like a database that did not start.
 */
export function useDataAccess(): DataAccess {
  const access = useContext(DataAccessContext);
  if (access === null) throw new MissingDataAccessProviderError();
  return access;
}

/** `useDataAccess` ran outside a `DataAccessProvider`. A programming error. */
export class MissingDataAccessProviderError extends Error {
  override readonly name = 'MissingDataAccessProviderError';
  readonly code = 'missingDataAccessProvider';

  constructor() {
    super('useDataAccess ran outside a DataAccessProvider');
  }
}
