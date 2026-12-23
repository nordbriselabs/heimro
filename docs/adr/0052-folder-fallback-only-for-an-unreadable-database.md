# ADR-0052: Folder fallback only for an unreadable database

- **Status:** Proposed
- **Date:** 2026-12-23
- **Scope:** heimro (R8 of a restore), home-core (data of `connection-setup-failed`)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends** (none of them is edited for it; marking them is a founder edit):
  - [ADR-0013](0013-backup-check-failure-mapping.md) §6 point 0 ("If there is still no handle …"),
    its summary under "Decision" ("there is no handle on the database even after a second try"), §7
    amendment 4 for the case without a handle, the "No handle" tests of §8 and the "No handle" bullet
    of "Consequences"
  - [ADR-0012](0012-backup-format-and-restore.md) §6 "Folder fallback", as amended there
- **Related:** #385, #384, #362, #289, #57

## Context

If the app has no connection to `data/home.db`, R8 opens it once more. ADR-0013 §6 point 0 offers the
folder fallback after every failure of that: the user confirms, `data/` is kept as
`data.damaged-<ms>/`, and the backup replaces it. v1 cannot restore that folder.

So a full disk, a locked file or a failed look at the file would offer to set intact data aside,
although freeing storage or trying again helps. ADR-0013 rules that out for B2 and B3, not for the
opening before them.

What a failure can say (expo-sqlite 58.0.19, SQLite 3.53.3):

- expo's own open throws without a result code (`SQLiteModule.swift` l. 138, `SQLiteModule.kt`
  l. 161). SQLite reads the file only with the first statement, so damage shows in the connection
  setup, whose errors carry the code.
- Full storage is not always `SQLITE_FULL`. Creating or growing the `-shm` file can end as
  `SQLITE_CANTOPEN` or `SQLITE_IOERR` (`SQLITE_IOERR_SHMSIZE`; `sqlite3.c` l. 45237, 45381), and so
  can creating another file (l. 46904). The same codes have other causes.

## Decision

**1. Only `SQLITE_CORRUPT` and `SQLITE_NOTADB` from the connection setup offer the folder fallback.**
With them SQLite itself says that it cannot read the file. It is the rule ADR-0013 §1 has for B2,
which reads the same file. The second confirmation stays.

**2. `SQLITE_FULL` ends R8 as `failed`** with `snapshot-failed`, step `B2`, reason `storage-full`: free
storage and try again. `bytesNeeded` is `STORAGE_RESERVE_BYTES`, a lower bound, as in B2 before its
estimate is known.

**3. Every other failure ends R8 as `failed`** with `snapshot-failed`, step `B2`, reason `error` and the
primary result code, or null: a retry and the ways out, `data/` unchanged. That covers

- every other result code, `SQLITE_BUSY`, `SQLITE_IOERR` and `SQLITE_CANTOPEN` among them. The last two
  are not reported as `storage-full`, since that would often be wrong. The result code is passed on, so
  the message for a restore (#289) can name freeing storage as one thing to try;
- a failure without a result code: expo's open, the file facts, a setup value that did not read back;
- a `home.db` that is missing, empty, a folder or a link. SQLite never saw it, so what to do is left to
  the next start; a missing one it reports as `data-folder-unexpected`, where ADR-0051 point 6 refuses
  a restore.

**4. home-core names the code.** `connection-setup-failed` with reason `error` gets `resultCode`, read
with `sqliteErrorCode`, or null. The reason stays `error`: a new reason `storage-full` would change the
message of the normal start, which shares this error. The start and the backup checks do not read the
new field. Nothing of it is stored or exported.

## Alternatives

- **Exclude only `SQLITE_FULL`** – storage can run out as `SQLITE_IOERR` or `SQLITE_CANTOPEN`, and a
  locked file would still set intact data aside.
- **Fallback for every code off the list of ADR-0013 §3**, as in B3 – B3 checks the content of a copy.
  Opening only reads the file, so an unexpected code there is no evidence about the data.
- **Tell full storage from the free storage after the failure** – ADR-0013 rejected it: the value
  changes, and on a nearly full device damage would read as lack of space.
- **Offer the fallback after several failed tries** – repeating says nothing new about the data, and
  the user would learn to retry until the app offers to set it aside.

## Consequences

- A restore never offers to set data aside for a reason that says nothing about the data.
- **Dead end, accepted:** if opening fails for good without one of the two codes, no restore is
  possible, although ADR-0013 had meant the fallback for that. Damage that SQLite reports with another
  code (`SQLITE_NOMEM`, `SQLITE_READONLY`; ADR-0013 §3) is part of it. Trying again, restarting the
  phone, sharing finished backups and support data remain, and `data/` stays as it is. Losing sight of
  intact data weighs more than a restore that has to wait.
- **The fallback without a handle becomes rare.** If the setup already failed at the start, the app
  still holds the connection, and R8 ends with `snapshot-damaged` in B2 (#57). The fallback is left for
  a start whose open failed, or that never got to it, while reopening then finds the file unreadable.
- **Residual risk:** a passing `EIO` can read as `SQLITE_CORRUPT` (ADR-0013 §3), and reopening is not
  repeated. The second confirmation and the kept folder limit the harm.
- Compatibility: no stored data, schema, backup format or file layout changes. `resultCode` is a new
  required field of an error in memory.
- Revisit if support sees the dead end on devices, or with an expo-sqlite upgrade that adds a result
  code to its open.
