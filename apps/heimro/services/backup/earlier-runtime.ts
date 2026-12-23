/**
 * Whether an earlier JavaScript runtime of this process may still have `data/home.db` open (#351;
 * ADR-0046, "Residual risk – an old connection after a reload"). If expo-sqlite fails to close a
 * connection on a reload, the new runtime does not learn of it, and a restore could rename `data/`
 * under that connection. A restore that gets `possible` asks for a real restart instead.
 *
 * Nobody reports "the database is open": a runtime that is reloaded before it could report would be
 * missed. Instead native code counts the runtimes themselves. Expo creates all native modules for
 * each runtime, expo-sqlite and ours, before that runtime's JavaScript can use any of them. So a
 * runtime that opened the database has been counted, whatever it did afterwards, and no JavaScript
 * has to load our module for that. The price: after a reload the answer is `possible` even if the
 * old connection was closed, since nobody can tell.
 */

/**
 * The number of JavaScript runtimes this process has had, the current one included. It lives in
 * process memory: a reload raises it, Fast Refresh does not, the end of the process ends it, and it
 * is never stored. The implementation is `loadRuntimeCount` of the local Expo module
 * `modules/stored-file-stat`.
 */
export interface RuntimeCount {
  /** At least 1. A throw means "not known". */
  read(): number;
}

/** `ruled-out` only if this runtime is known to be the only one the process has had. */
export type EarlierRuntime = 'possible' | 'ruled-out';

/**
 * Asks the count of the current runtime. Never throws: whatever cannot be found out is `possible`.
 * So after a failed load it stays `possible` over a restart too; a caller that asks for a restart
 * makes sure first that the native module loads.
 *
 * Loads the native module. Never call it before the first screen (ADR-0025 §2, ADR-0046 §1).
 */
export function earlierRuntime(load: () => RuntimeCount): EarlierRuntime {
  try {
    return load().read() === 1 ? 'ruled-out' : 'possible';
  } catch {
    return 'possible';
  }
}
