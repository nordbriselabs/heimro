/**
 * The React context that hands the screens their data access (`data-access.ts`). The root layout
 * provides it, and provides a new one after a renewal (`renewLiveDataAccess`); a screen reads it
 * with `useDataAccess()` and works with repositories only when `kind` is `ready`.
 */
import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from 'react';

import type { DataAccess } from './data-access';
import { heldDataAccess, onDataAccessRenewed } from './data-access-slot';

const DataAccessContext = createContext<DataAccess | null>(null);

/** Props of `DataAccessProvider`. */
export interface DataAccessProviderProps {
  /**
   * The data access every screen below gets. The same object as long as the app holds the same
   * database: another object means other data, see below.
   */
  readonly value: DataAccess;
  readonly children: ReactNode;
}

/**
 * Hands `value` to every screen below. With another `value` it unmounts all of them and mounts them
 * anew, so each reads from the new database and none keeps a row, an ID, a saved-or-not state or
 * typed input of the old one: typed input belongs to an entry that may not exist any more, and
 * saving it later could overwrite restored data. The routes stay open, since the navigation state
 * lives above; an entry that is gone shows the usual "not found" with the way back to Home.
 */
export function DataAccessProvider({ value, children }: DataAccessProviderProps) {
  // Compared while rendering, not in an effect: no screen renders with the new value before it is
  // mounted anew. React drops this render and starts over with the new state at once.
  const [shown, setShown] = useState({ value, generation: 0 });
  if (shown.value !== value) setShown({ value, generation: shown.generation + 1 });
  return (
    <DataAccessContext.Provider key={shown.generation} value={value}>
      {children}
    </DataAccessContext.Provider>
  );
}

/**
 * The data access of this runtime for the root layout: `atStart` until a renewal, then always the
 * renewed one. Read from the slot, so a renewal before the layout is mounted is not missed.
 */
export function useRenewableDataAccess(atStart: DataAccess): DataAccess {
  return useSyncExternalStore(onDataAccessRenewed, () => heldDataAccess() ?? atStart);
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
