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
  - The addendum below also amends ADR-0013 §6 point 4 and its Consequences ("Deterministic
    `error`"), ADR-0012 §4 (R1, R8), §6 and §7, and ADR-0030 (its own addendum)
- **Related:** #385, #384, #362, #289, #57; #388 and #383 (addendum)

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
- **Dead end, accepted** (no longer: see the addendum): if opening fails for good without one of the
  two codes, no restore is possible, although ADR-0013 had meant the fallback for that. Damage that
  SQLite reports with another code (`SQLITE_NOMEM`, `SQLITE_READONLY`; ADR-0013 §3) is part of it.
  Trying again, restarting the phone, sharing finished backups and support data remain, and `data/`
  stays as it is. Losing sight of intact data weighs more than a restore that has to wait.
- **The fallback without a handle becomes rare.** If the setup already failed at the start, the app
  still holds the connection, and R8 ends with `snapshot-damaged` in B2 (#57). The fallback is left for
  a start whose open failed, or that never got to it, while reopening then finds the file unreadable.
- **Residual risk:** a passing `EIO` can read as `SQLITE_CORRUPT` (ADR-0013 §3), and reopening is not
  repeated. The second confirmation and the kept folder limit the harm.
- Compatibility: no stored data, schema, backup format or file layout changes. `resultCode` is a new
  required field of an error in memory.
- Revisit if support sees the dead end on devices, or with an expo-sqlite upgrade that adds a result
  code to its open.

## Addendum 2026-12-23: a way out if the data stays unreadable (#388, #383)

Where this addendum and the text above differ, the addendum holds. It is implemented in later PRs.

### Why

The dead end above keeps the user from their own backup. The only step left to them is reinstalling,
and that deletes `data/` and everything next to it. ADR-0013 introduced the folder fallback to
avoid exactly this. Setting `data/` aside keeps it on the device, so it is the smaller harm. The
objection above still holds: intact data must not be set aside for a fault that passes. So the way out
comes late, only by the user's choice, and never claims damage.

A file in `data/files/` that cannot be read leads to the same dead end, although the database opens: B2
or B4 cannot get its size, or B6 or B7 cannot read it, and every try stops the restore.

### Corrections

- **"Repeating says nothing new about the data" is wrong for a failed read.** The same bytes give the
  same answer, but a read that fails with `EIO` or `ENXIO` says nothing about the bytes. SQLite turns
  it into `SQLITE_CORRUPT` when it runs a statement (`sqlite3.c` l. 43753–43767, 105896), and it does so
  while loading the schema too (l. 148271). A second open can therefore tell a passing fault from an
  unreadable file. "A retry cannot help" in `safety-backup.ts` is wrong for the same reason.
- **"SQLite reads the file only with the first statement" is not exact.** `sqlite3_open` already reads
  the first 100 bytes (l. 75911), and any read error but a short read fails the open. The same bad
  storage thus shows without a code in the open, as `SQLITE_IOERR` for page 1 (l. 148159), or as
  `SQLITE_CORRUPT` later. The code alone does not say whether the data is lost.

### 1. `SQLITE_CORRUPT` and `SQLITE_NOTADB` have to come twice

After one of the two codes, R8 opens `data/home.db` exactly once more, but only after the first
connection was closed and shown closed (`closeConfirmed`). Otherwise R8 ends with `restart-required`,
as today.

- One of the two codes again, either one: R8 offers the folder fallback, as decided above.
- It opens: R8 goes on with the safety backup.
- Any other failure: that one counts, and points 2 and 3 apply to it.

No other failure is tried again within the same R8.

### 2. The chosen folder way

If something in `data/` cannot be read for good, R8 offers to keep the old data as a folder and to
restore the backup without a safety backup. All of this must hold:

1. The failure is one of point 3.
2. Free storage is known and at least `STORAGE_RESERVE_BYTES`, measured right after the failure and
   before `deletePartialOutputs` frees storage again. A lack of storage can show as another code. The
   value only withholds the offer; it never says what the cause was, which is what ADR-0013 rejected.
3. The same kind of failure also ended the last R8 before, in an earlier process of the app, and its
   note could be deleted (point 4).
4. `data/` itself is a folder at its own path, checked with `lstat` and `realpath` as R11 does.
   Otherwise R11 could not set it aside.

At the first failure R8 ends as `failed`, and its outcome says that a full restart comes next. The
message asks the user to close the app completely and try again, and warns against deleting it. If
condition 2 or 4 does not hold, the last note cannot be deleted, the new one cannot be written, or the build
is `unknown`, the outcome does not promise that a restart helps (added on 2026-12-24).

The offer is a step of its own with its own reason, not the text of the fallback after damage. It says
what cannot be read (the database, or single files), that the old data stays on the device, that this
version cannot open it again, and that deleting the app would delete it. It never says "damaged". It
offers sharing first and never makes replacing the preselected button. Without the user's explicit yes the
restore ends, and `data/` is unchanged.

After the yes everything is as in the folder fallback: ADR-0048 protects the manual backups, the marker
gets `safety: 'folder'`, and P1 renames the old data to `data.damaged-<created_at>/`. The marker format
does not change. Right before R9 `pending.zip` and `pending.zip.partial` are looked at once more (added on
2026-12-24): the failed backup may have left a partial file that could not be deleted. If either name is
taken or cannot be looked up, no marker is written and the restore ends. If the check in R12 fails, the
rollback brings the old data back.

A fault of the app or of expo-sqlite itself rarely gets this far: R4 has just opened and set up the
staged database with the same code in the same process.

### 3. Which failures count

| Kind           | Failure                                                                                       |
| -------------- | --------------------------------------------------------------------------------------------- |
| `file-facts`   | `lstat` or `realpath` of `data/home.db` failed (`FileStatFailedError`)                        |
| `open`         | expo-sqlite's own open failed; it names no code                                               |
| `setup:<code>` | the connection setup failed with any result code of SQLite but `SQLITE_FULL`                  |
| `stored-files` | B2, B4, B6 or B7 could not look up or read something in `data/files/`, or it leads outside it |

- **`home.db` itself unreadable** is one of the first three kinds, or point 1.
- **A setup that fails without a result code never counts** (changed on 2026-12-24; it was a kind
  `setup:none`): an SQLite that is too old, a pragma that reads back another value or a bug in the setup
  says nothing about the file and outlives every restart, so it would offer to set healthy data aside.
- **`stored-files` is decided by the call that failed.** The error codes do not tell: `snapshot-failed`
  and `archive-failed` with reason `error` also stand for a folder that cannot be created, unknown free
  storage, the working copy or the archive. So the adapters note it at the call. Only `lstat`, `realpath`,
  opening and reading below `data/files/` count. Writing never counts, also not in B7, which reads and
  writes in turns, and neither does anything in `backup-work/`.
- **R8 reads the failed file once more** from the start before `stored-files` counts. If that works, the
  fault passed: no note, no offer. The path stays in memory.
- **A `data/files/` that is a file or a link counts too** (`StoredFilesUnsafeError`, both reasons). No
  backup is possible over it, a restart does not change it, and the folder keeps it as it is.
- **These never count** and end as `failed`: `SQLITE_FULL`, too little storage, a timeout, a file that
  changed during the backup, a failure of B3 or B8, a native module that does not load
  (`FileStatUnavailableError`, also below `data/files/`), a wiring error. Damage that B2 or B3 finds in a
  database that opens stays with #57.
- **A `home.db` that is missing, empty, a folder or a link** never counts either. It is not unreadable,
  and the check of the start decides about it (ADR-0051). Today the start accepts an empty `home.db`
  next to photos and opens it as a new database. That is a bug with an issue of its own.

### 4. How the app knows that it was restarted

R8 writes a note, the kind of point 3 and the build identifier, to `<cache>/restore-blocked.json`. It
holds no path, no user data and no time.

- **An earlier process:** a restore starts only in the first JavaScript runtime of its process
  (`earlierRuntime`, ADR-0046). So a note that this runtime did not write comes from an earlier process.
  The runtime remembers in `globalThis`, before it reads, writes or ends a note, that it did: from then
  on no note counts for it, so neither its own nor one it could not delete does.
- **The same failure:** the same kind and the same build. A note that does not match is replaced, and the
  restart is asked for again.
- **A note is used up by the next R8.** Before anything else R8 reads the note, deletes it, whatever it
  holds, and confirms that nothing is left at its name. If that fails, there is no offer and no new note.
  So one that cannot be deleted never counts, and an R8 that is cut short leaves none.
- **R8 writes the note anew at the failure**, so also before an offer. After a "yes" and before R9 the note
  has to be deleted and shown to be gone. Otherwise R9 writes no marker and the restore ends: a note left
  over would count against the restored data.
- **After a "no"** the note is still there for the next process. If the restore ends after a "yes" and
  before R9, the note is written anew if it was deleted by then. In both cases this runtime still knows
  that the failure outlived a restart and may offer again. What the runtime knows ends whenever the note
  would, at the latest with R9. `marker-may-exist` from R9 does not count as an end before R9: no note is
  written then, and this runtime offers nothing more. The same holds if R9 wrote no marker but needs a
  restart (added on 2026-12-24): an earlier restore then holds the latch or left its marker, so the next
  start may change `data/`, and a note would count against other data.
- **It counts for the next R8 only.** Every R8 that ends without a failure of point 3 deletes it, whatever
  its end. So does one with such a failure but too little or unknown storage. If the delete fails, the
  residual risk below applies.
- **It also ends earlier:** whatever its kind, when B2 to B7 of a manual backup got through the database
  and all referenced files; for every kind but `stored-files`, when `data/home.db` opened and was set up
  at a start (then in the start cleanup), in a retry of safe mode or after the start repair. Also,
  whatever its kind, when a restore is finished (added on 2026-12-25, #364): by the running restore, or by
  the start repair, there also for `repaired`, where the restored data may have won. The note speaks of
  the data that was replaced. After `undone` it stays.
- **Rules for the file:** a regular file at its own path (`lstat`, `realpath`), at most 1 KiB, never
  through a link. The kind and its code come from fixed lists. The build `unknown` never matches. It is
  deleted, created and read back as in `start-cleanup-guard.ts`. Whatever breaks a rule does not count.
- **The build is a weak sign on Android:** `installedBuild()` is only the app version there, so two builds
  of one version count as the same.
- **Why the cache:** if the system empties it, the user restarts once more. It is in no device backup.

### 5. A start that failed in the connection setup

Such a start keeps its connection, so R8 has one and never opens the file again. For a file that SQLite
cannot read at all, this is the usual case. New rule, only for a start that failed with
`connection-setup-failed`:

- R8 first tries the safety backup on that connection, as today. A real safety backup is always better.
- If B2 then ends with `snapshot-damaged`, or with `snapshot-failed` and reason `error` for anything but
  a file in `data/files/`, R8 closes the connection, shows it closed and takes it out of the slot. Then
  it goes on as if the start had none: it opens the file again, and points 1 to 4 apply.
- If the connection cannot be shown closed, R8 ends with `restart-required`.

The fallback then rests on the connection setup failing, never on B2 or B3. So the precondition of
ADR-0013 ("Work", #127) does not hold it back, as for a start without a connection.

### 6. A failed size estimate (#383)

It no longer ends the restore: R1 goes on with a lower bound. The rule, the error code and the storage
checks are in the addendum of [ADR-0030](0030-restore-staging-failed-code-for-r1-r3.md). R8 then finds
out whether a safety backup is possible, and point 2 applies if it is not.

### 7. The old data is never lost

| State before R9                      | What happens to `data/`                                           |
| ------------------------------------ | ----------------------------------------------------------------- |
| Safety backup complete and read back | `data.discard/`, deleted only next to an intact `safety.zip`      |
| Fallback or chosen way, confirmed    | `data.damaged-<created_at>/`; only the user deletes it            |
| Everything else, any error or cancel | no restore; no entry of `data/` is replaced, renamed or set aside |

Opening and closing `home.db` can make SQLite move committed content from the WAL into it, as at every
start. If that fails, the WAL stays (`sqlite3WalClose`, l. 70025).

### Alternatives

- **Leave the dead end and wait for an update** – no update repairs bad storage, and the user would
  reinstall.
- **Offer the chosen way at the first failure** – open files, memory and locks of the process are common
  passing causes, and a restart clears them.
- **Ask the user whether they restarted** – swiping the app away does not always end it on Android.
- **Keep the note in the document directory** – a new permanent name in the layout of ADR-0012 §6, and
  it would travel in the iOS device backup.
- **A safety backup without the unreadable files** – P2 would then let the old data be deleted, and with it
  files that a later try might read. Keeping both needs a new marker field. Revisit if single unreadable
  files show up on devices, because this backup could be restored and the folder cannot.
- **Treat an unreadable file as missing** – against ADR-0015 §3, for the same reason.

### Consequences

- If `home.db` cannot be opened for good, or files in `data/files/` cannot be read, the user reaches their
  backup without reinstalling, at the price of a second run with a restart. The cases below remain.
- `data.damaged-*` can hold intact data in one more case (ADR-0029 §5). It takes storage until the user
  deletes it, and v1 cannot open it.
- **Still no restore, accepted.** `data/` stays as it is in all of these cases:
  - `home.db` opens, but a later page cannot be read. B2 then ends with `snapshot-damaged` (`EIO` becomes
    `SQLITE_CORRUPT`), which waits for #57, or with another code as `snapshot-failed`;
  - `home.db` can be listed but never looked up. The start then takes it for missing
    (`data-folder-unexpected`), and the restore is refused before R8. So is one over a data folder that
    neither the start nor the look before R0 can check (#390);
  - storage that stays full or unknown, a native module that never loads, a `data/` that cannot be
    confirmed as a folder, a note that cannot be written or deleted, or a failure that changes its kind
    every time;
  - a connection setup that never works and never names a result code (point 3).
- **Residual risk – intact data is set aside.** It needs an explicit yes, and the folder stays. Two ways
  lead there: a fault that outlives the restart, or two separate faults of the same kind in two R8 in a
  row, for `stored-files` also in two different files. The second also happens if a note that should have
  ended could not be deleted then, but can be deleted later, or if the start cleanup never got to it: its
  crash guard skipped the run, or the app ended first. So a note about `home.db` can outlive starts that
  opened it. The delete stays behind that guard all the same, because it loads the native `FileStat`.
  The delete is not synced either (added on 2026-12-24): a power loss can bring the note back while the
  restored data stays. A `stored-files` note then outlives the start, and the offer comes at the first
  read error of the next restore. That, too, needs the explicit yes, and the folder is kept.
- **Residual risk – the rename fails after R9.** With bad storage, `data/` may not be renamed either. If it
  never works, every start ends in `restore-recovery-failed`: an app that still opened before the restore
  no longer does. Both data sets stay complete, but the user reaches neither. This holds for every restore
  today and gets an issue of its own. **Closed for `data/` by the addendum on #396 in
  [ADR-0012](0012-backup-format-and-restore.md).**
- Compatibility: no change to the database, the backup format, `restore.json` or the layout of the
  document directory. The new file is in the cache and counts for one build only.

### Verified and not verified

Read in the installed sources (expo-sqlite 58.0.19, SQLite 3.53.3): the lines named above; that expo's
open drops the result code on both platforms; and that SQLite closes the file itself if the open fails
(l. 76020), so no connection to it stays open then.

Not verified, because it needs a device:

- which of these errors iOS and Android report for failing storage, and whether a second open reads the
  storage again instead of repeating a cached failure;
- that a folder can be renamed although an entry in it cannot be read;
- that the start of the app after a full restart counts one runtime (#59, #115).

### Tests for the implementation

- **Point 1:** each code twice, mixed, once and then open, once and then another failure; no second open
  if the first connection could not be shown closed.
- **Points 2 to 4:** each kind first in one process, then in the next; no offer in the same runtime, with
  another kind, another build, the build `unknown`, too little or unknown storage, or a `data/` that is a
  link; the offer again after a "no", in the same and in the next process.
- **No offer from an old note:** at the first read error after a completed folder way; after a manual
  backup, a `done` R8 or an R8 without a fault in between; if the note cannot be deleted; for a note that
  is a link, a folder, too large, cut short or names an unknown kind.
- **No note and no offer:** full storage in B7, a failed write to the archive or `backup-work/`, a module
  that does not load, and a file that can be read at the second try. Free storage is measured before the
  partial files are deleted.
- **Point 5:** a real safety backup on the held connection wins; else closed, shown closed and opened
  again; not for a start that failed later than the setup.
- **Point 7:** over real files, for every failure and cancel before the yes: the content of `data/` is the
  same afterwards.
