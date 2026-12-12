# ADR-0016: Write transactions with their own BEGIN IMMEDIATE and COMMIT

- **Status:** Accepted
- **Date:** 2026-11-29
- **Scope:** home-core
- **Decided by:** architect (agent), 2026-11-29, after review by pr-reviewer, security-reviewer
- **Founder gate:** yes – amends the decided ADR-0011 point 2: replaces its transaction mechanism
  (`db.transaction`) with an own `BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK`
- **Amends:** ADR-0011 point 2, only the bullet "Writes that belong together use
  `db.transaction((tx) => …)`." (l. 76–78 of the accepted file); the rest of point 2 and of
  ADR-0011 stays
- **Related:** ADR-0011 points 2 and 4; ADR-0012 §10 amendment 1 (also amends point 2, its
  connection bullet); #47 (decision F1 of 2026-11-23); #86 (implementation); #88; #130

## Context

ADR-0011 point 2 says: "Writes that belong together use `db.transaction((tx) => …)`. With the sync
API the callback cannot await, so no unrelated query can slip into the transaction". The intent –
one synchronous transaction that no `await` can leave – is right. The mechanism is not what
`home-core` does since #86, and as long as the old wording stands, a later change could "correct"
the code back to `db.transaction`.

What `db.transaction` of drizzle-orm 0.45.4 (the catalog pin, ADR-0011 point 1) does, read from
the package code:

- **better-sqlite3** (`better-sqlite3/session.js`): delegates to the driver's native
  `client.transaction(…)`. Tests therefore run another transaction path than the app.
- **expo-sqlite** (`expo-sqlite/session.js`): runs `begin`, the callback, `commit`, and in its
  `catch` a plain `rollback`. If that `rollback` throws, its error replaces the callback's, so the
  first error – the one that says what went wrong – is lost.
- On both, a callback that catches a statement's error and returns normally gets a `COMMIT` of the
  writes before it. After some errors, such as `SQLITE_FULL`, SQLite ends the transaction itself
  [sqlite-autorollback]; writes the callback makes after catching such an error then run in
  autocommit, each committed on its own.
- A Drizzle query builder runs only when executed or awaited. One that the callback builds and
  returns unexecuted writes nothing inside the transaction, or runs later outside it.

The founder decided live on 2026-11-23 (F1 in #47) that the write transaction uses its own
`BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK` as `sql` templates, like the migration runner (ADR-0011
point 4, step 4), so that tests and app run through the same code and the first error is kept. #86
built it and closed the two gaps above (autocommit after a swallowed error, a builder without
execution). This ADR records that decision in the ADR set.

ADR-0012 §10 amendment 1 already amends point 2 (its "One connection for the app's lifetime."
bullet). This ADR amends another bullet of point 2 and does not touch amendment 1.

## Decision

The bullet of ADR-0011 point 2 quoted above is replaced by:

> Writes that belong together run in `writeTransaction` (`src/store/transaction.ts`), which runs
> its own `BEGIN IMMEDIATE`, `COMMIT` and `ROLLBACK` as `sql` templates on every driver, never
> Drizzle's `db.transaction`. The callback is synchronous and writes only through a sticky
> `Writer`. Other plain-SQL transactions of `home-core` (the device ID replacement) use the same
> steps (`src/store/sql-transaction.ts`).

`writeTransaction` and its `Writer` give these guarantees:

1. **One transaction, one time.** The clock is read once before `BEGIN IMMEDIATE`, which takes the
   write lock at once; every write of the transaction uses that `now`. A time out of range throws
   before `BEGIN`, so nothing is written. Nesting is not supported: a second `BEGIN` fails.
2. **Every statement through the Writer.** The Writer hands out no database; every statement of
   the transaction, reads included, goes through `Writer.run`.
3. **Sticky after the first error.** Once a statement failed, the Writer refuses every later one
   without running it (`writerFailed`). `writeTransaction` then rolls back and throws that first
   error, even if the callback caught it and returned normally. So no write lands in autocommit
   after SQLite ended the transaction itself.
4. **Closed after the end.** Once `writeTransaction` returned or threw, the Writer refuses every
   statement (`writerClosed`), e.g. one after an `await`.
5. **No builder without execution.** A statement that returns a thenable, such as an unexecuted
   query builder, is refused by the type of `run`; at runtime it fails the Writer and is not handed
   back, and the transaction rolls back. A callback that returns a thenable is refused by the type
   of `writeTransaction` (`SyncResult`); at runtime `writeTransaction` rolls back and throws
   `AsyncTransactionCallbackError`, and the Writer is closed (point 4).
6. **The first error is kept.** Only the first error is thrown. If the ROLLBACK fails too,
   `rollback-failed` is thrown with that error as its `cause` and the ROLLBACK's as its
   `cleanupError`. A ROLLBACK that finds no open transaction (SQLite already rolled back) is no
   `rollback-failed`.

The guarantees hold for writes through `Writer.run`. A statement that keeps its own reference to
the database, or a write that bypasses the Writer, has none. The `Writer.run` JSDoc in
`src/store/transaction.ts` requires that a statement keeps no reference to `db`;
`packages/home-core/CLAUDE.md` requires that repositories write synced tables only through the
write helpers (`src/store/entity-writes.ts`) inside one `writeTransaction`. Both are rules for
the code, not checked at runtime.

## Alternatives

- **Keep `db.transaction`, as ADR-0011 worded it** – two transaction paths (native in tests, plain
  SQL in the app), so tests do not prove what the app does; on expo-sqlite a failing ROLLBACK
  replaces the first error; a caught statement error still commits what came before it.
- **`db.transaction` with capturing the first error** (wrap the callback, keep its first error,
  rethrow it after Drizzle's ROLLBACK, with a second catch outside Drizzle for the case that its
  `rollback` throws) – can keep the first error, but the two driver paths stay, the Writer is
  still needed against autocommit and unexecuted builders, and telling a failed ROLLBACK from a
  clean one (or from one that found no open transaction) needs extra logic outside Drizzle. More
  layers for what the own steps give directly.
- **expo-sqlite's `withTransactionSync` or `withExclusiveTransactionAsync`** – Expo code in
  `home-core`, which it may not import; the exclusive variant opens a new connection without
  `PRAGMA foreign_keys = ON` (ADR-0011 point 2 already rejects it).

## Consequences

- **Compatibility and data:** none changes. No table, column, stored value, `change_log` entry,
  backup format or file is touched. `writeTransaction`, `Writer` and the helpers are not exported
  from `src/index.ts`, so the public API stays as it is. The code is already on `main` (#86, #130);
  this ADR only aligns the wording with it.
- **Easier:** one transaction path on every driver; its failure paths are tested on
  better-sqlite3 (`src/store/transaction.test.ts`), and happy-path writes also run on the
  expo-like stand-in (#127, `src/database/no-active-statements.test.ts`); a failed write reports
  its real cause; a swallowed error cannot commit part of a transaction.
- **Harder:** the transaction steps and the Writer are ours to maintain, and nested transactions
  (savepoints) do not exist; a need for them comes with its own ADR.
- **After the merge:** marking ADR-0011 "Accepted – amended by ADR-0016" is a founder edit.
- **Revisit when:** Drizzle 1.0 is adopted (its own ADR, ADR-0011), or the app needs an async
  driver.

## Sources

Read on 2026-11-29:

- drizzle-orm 0.45.4, `better-sqlite3/session.js` (`transaction` calls `this.client.transaction`)
  and `expo-sqlite/session.js` (`begin`, `commit`, `rollback` in its `catch`), in the installed
  package [drizzle-orm-code].
- `packages/home-core/src/store/transaction.ts` and `src/store/sql-transaction.ts` on `main`.

[drizzle-orm-code]: https://www.npmjs.com/package/drizzle-orm/v/0.45.4?activeTab=code
[sqlite-autorollback]: https://www.sqlite.org/lang_transaction.html#response_to_errors_within_a_transaction
