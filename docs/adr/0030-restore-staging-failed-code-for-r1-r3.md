# ADR-0030: Error code `restore-staging-failed` for app failures in restore steps R1–R3

- **Status:** Accepted
- **Date:** 2026-12-06
- **Scope:** heimro (error code of R1–R3 for failures that are not the backup file's), with the
  error table of ADR-0012 §9 and the dead ends of ADR-0019 §2
- **Decided by:** architect (agent), 2026-12-09, after review by pr-reviewer, security-reviewer
- **Founder gate:** no
- **Amends:** ADR-0012 §9; ADR-0014 §7.10, for `restore-staging-failed` only (the order of the
  next steps after a second failure); ADR-0019 §2 and §4 (section 5 below)
- **Complements:** ADR-0014 ("Not changed": the app's own failures in R1–R3 are left to #59;
  §7.9–§7.11), ADR-0017 (`archive-failed` as the model of an app code)
- **Related:** #358; PR #354 (`stageBackup`, `RestoreStagingError`) and its pre-review comment of
  2026-12-06 (the `architect`'s choice of option A); #59 (restore in heimro); #61 (the screen)

## Context

PR #354 implements R1–R3 of a restore (ADR-0012 §4, §7) in
`apps/heimro/services/backup/restore-staging.ts`: read and check the manifest of the picked
backup, check the space, stage every entry into a new `restore-staging/` and verify every SHA-256.

What the backup file causes already has a code of ADR-0012 §9, which `stageBackup` returns as a
`failed` outcome: `backup-not-recognized`, `backup-corrupted`, `backup-newer` and
`insufficient-storage`. Everything else it throws as the internal `RestoreStagingError` with a
`step` (`R1`, `R2`, `R3`) and a `source`:

- `picked-file` – opening, reading or closing the app's cache copy of the picked file failed;
- `staging` – creating or writing `restore-staging/` or a target in it failed;
- `free-storage` – the platform reported no usable free storage (`FreeStorageUnknownError`);
- `internal` – home-core, the SHA-256 port, the progress callback or another bug.

No code of ADR-0012 §9 covers these. ADR-0014 decided the same question for R4–R7
(`restore-check-failed`) and left R1–R3 open: "How the app maps its own file failures there
(reading the picked file, writing the staging) is #59's" ("Consequences", "Not changed"). The
merged class carries the placeholder `code = 'restoreStagingFailed'`, which only reaches dev logs
through `report`, and its doc comment points to this ADR. The screen PR that maps `stageBackup` to
messages waits for it.

Three options were on the table when the `architect` reviewed PR #354:

- **A** – a new app code in its own ADR, following ADR-0017;
- **B** – widen home-core's `restore-check-failed.step` to `R1`–`R3`, which changes a public
  home-core type and ADR-0014 §6;
- **C** – `backup-corrupted`, which contradicts ADR-0014: a storage or tooling failure is no
  evidence against the file, and its next step points to another copy.

The `architect` chose A on PR #354. This ADR records it.

In every one of these failures the data folder is untouched: R1–R3 write only to
`restore-staging/`, which `stageBackup` deletes again (or leaves for the leftover cleanup of
ADR-0012 §5), and they only read the picked file. The code decides only which next step the user
sees, never whether data is lost.

## Decision

We add the error code `restore-staging-failed` for every failure of R1–R3 that the backup file did
not cause. It comes from the app (`restore-staging.ts`), not from home-core; home-core's
`BackupErrorDetail`, its `restore-check-failed` and its step type stay unchanged. Its message
says that data and file are unchanged and never says the backup is damaged. It offers
"Erneut versuchen" (or, when the picked file could not be read, "Datei erneut wählen" first).
When the code comes a second time on the same restore screen, the ways out of ADR-0012 §9 join;
"Andere Kopie wählen" comes first only when the picked file could not be read, otherwise
"Erneut versuchen" stays first.

### 1. The code and its data

```ts
{
  readonly code: 'restore-staging-failed';
  readonly step: 'R1' | 'R2' | 'R3';
  readonly source: 'picked-file' | 'staging' | 'free-storage' | 'internal';
}
```

- **`step`:** the step that was running. It goes into the support email draft and the dev report;
  it never decides the message.
- **`source`:** where the failure came from, as `RestoreStagingSource` defines it today. The four
  values are fixed identifiers.
- **`cause`:** the original error, hidden: non-enumerable, never serialized, never in a message,
  a report, the support data or the support email draft, since it can name a path. Logged only
  when `__DEV__` is true, as for `archive-failed` (ADR-0017 §1).
- The code covers only failures `stageBackup` throws today as `RestoreStagingError`. A failure
  that the file causes keeps its code of ADR-0012 §9 (as amended by ADR-0014), and the space check
  of R1 keeps `insufficient-storage`. A write that fails in R2 although R1's space check passed is
  `restore-staging-failed` with `staging`: the app does not guess a full disk from an error text
  (ADR-0013, "Alternatives"; ADR-0012 §7, "A write that fails anyway aborts like any other
  error").
- Not covered: a failure before R1 (the document picker, its copy into the cache, R0's data lock
  and leftover cleanup) and after R3 (R4–R7 have `restore-check-failed`). Those keep their own
  handling.

### 2. What the user sees

The message is decided by `code`, by `source` only to tell `picked-file` from the rest, and by
whether it is the first or a later failure (point 3); never by `step`. No message holds a path, a
file name, an error text or a byte count (`apps/heimro/CLAUDE.md` → "Error messages").

**Actions.** The restore screen has three actions for this code, each with exactly one label:

- **"Erneut versuchen"** restarts the restore from R1 with the same picked file without a new
  pick (ADR-0014 §7.10), inside a new `runDataOperation` whose R0 cleanup removes a staging left
  behind.
- **"Datei erneut wählen"** opens the document picker to pick the same backup again, since a new
  pick makes a new cache copy. It is offered only for `source: 'picked-file'` and only on the
  first failure.
- **"Andere Kopie wählen"** opens the same document picker, to pick another copy (or the same
  file again). It is offered only from the second failure on. So the picker appears on any one
  message under one label: "Datei erneut wählen" on the first failure, "Andere Kopie wählen"
  from the second on, never both.

1. **What happened:** the backup could not be prepared for the restore. Data and the backup file
   are unchanged. The message never says or suggests that the backup is damaged, and never offers
   to delete it. For `staging`, `free-storage` and `internal` it says the app could not prepare
   the restore on this device; it does not suggest that the file is at fault.
2. **First failure:**
   - `picked-file`: "Datei erneut wählen" first, then "Erneut versuchen". This applies ADR-0014
     §7.10: "Only if the file can no longer be read does the app ask to pick it again."
   - `staging`, `free-storage`, `internal`: "Erneut versuchen" only.
3. **What counts as "the same code again".** The restore screen keeps, in memory only, a count of
   `restore-staging-failed` outcomes in a row. Every `restore-staging-failed` after "Erneut
   versuchen", after "Datei erneut wählen" or after "Andere Kopie wählen" on the same restore
   screen counts, whatever its `step` and `source`. From the second one on, the message of
   point 4 is shown, and it stays so for every later one: the user never falls back to a first
   failure message without ways out, so there is no loop without an exit. The count resets only
   when the user leaves the restore screen or a restore attempt ends with any other outcome
   (another code, or R3 passed). The `source` of the latest failure decides point 4.
4. **Second and later failure:** the ways out of ADR-0012 §9 are offered – share every finished,
   verified backup ZIP on the device whose end record is intact, "Daten für den Support teilen"
   and "Support kontaktieren" – no earlier than this, as for `restore-check-failed`
   (ADR-0019 §2). The order depends on where the failure came from:
   - `picked-file` – the picked file or its cache copy could not be read twice, so another copy
     may help: "Andere Kopie wählen" first, then "Erneut versuchen", then the ways out. This is
     ADR-0014 §7.10 unchanged.
   - `staging`, `free-storage`, `internal` – the device or the app is at fault, not the file, and
     another copy would fail the same way: "Erneut versuchen" first, then the ways out, then
     "Andere Kopie wählen", which stays available but never first. This departs from ADR-0014
     §7.10 for this code (section 5.4): putting another copy first here would steer the user
     away from what may be their only good backup, the reason this ADR rejects option C.
5. The support email draft carries `restore-staging-failed`, its `step` and its `source`, and no
   `cause`. The support data carries `restore-staging-failed` as its `state` (section 5).

### 3. Why not one of the existing codes

- `restore-check-failed` has the same next step, but it is a home-core type for R4–R7 with
  SQLite result codes; R1–R3 run in the app and open no database. Widening it is option B above.
- `archive-failed` is the backup's code; its message says a backup could not be created, which is
  wrong in a restore before R8.
- `backup-corrupted` would tell the user to use another copy of a file that may be fine
  (option C above, ADR-0014 "Context").

### 4. What the code does

A separate pull request, the one that maps `stageBackup` to the screen (#59, #61), or a small one
before it:

- `RestoreStagingError` gains the detail of section 1 (as `BackupArchiveError.detail` does), and
  its `code` becomes `restore-staging-failed` in place of the placeholder `restoreStagingFailed`.
  Its doc comment points to this ADR instead of "decided in its own ADR, #358". The `report` calls
  keep `name`, `code` and `step` only.
- `SUPPORT_DATA_STATES` (`support-data.ts`) gains `restore-staging-failed`; its test lists exactly
  the seven states of section 5.
- The restore's message function maps the code as section 2 says. Tests pin:
  - every `source` and `step` gives a message without "beschädigt", and no message text holds a
    path or the `cause`;
  - on the first failure, "Datei erneut wählen" is offered for `source: 'picked-file'` only, and
    first; the other sources offer only "Erneut versuchen"; no first failure offers the ways out
    or "Andere Kopie wählen";
  - the counter: a `restore-staging-failed` after "Erneut versuchen", after "Datei erneut wählen"
    and after "Andere Kopie wählen" each gives the second-failure message, also when `step` or
    `source` differ from the first; a third one still does; leaving the screen or another
    outcome in between resets it;
  - on the second failure, `picked-file` puts "Andere Kopie wählen" first; `staging`,
    `free-storage` and `internal` put "Erneut versuchen" first and "Andere Kopie wählen" after
    the ways out; every second failure offers the ways out and never "Datei erneut wählen".
- The i18n texts live in `apps/heimro/i18n/de.ts`.

### 5. Amendments

Each replaces or extends the quoted text of the accepted file (line numbers there). The rest
stays.

1. **ADR-0012 §9, table** (l. 394–404): a new row after `restore-recovery-failed`:

   | Code                     | Data                                                                                   | Next step for the user                                                                                                                                                                                                                   |
   | ------------------------ | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `restore-staging-failed` | step (`R1`–`R3`), source (`picked-file`, `staging`, `free-storage`, `internal`), cause | data and file unchanged; "Erneut versuchen" (`picked-file`: "Datei erneut wählen" first); if it fails again, the ways out below, with "Andere Kopie wählen" first for `picked-file` and "Erneut versuchen" first otherwise (ADR-0030 §2) |

2. **ADR-0012 §9, origin** (l. 391–392), "All but the last two come from home-core", as amended
   by ADR-0014 §7.6 and ADR-0017 §3.2, reads in full: "All but `restore-recovery-failed`,
   `archive-failed` and `restore-staging-failed` can come from home-core; `insufficient-storage`
   comes from the app's space checks and, after `SQLITE_FULL` in R4–R7, from home-core;
   `archive-failed`, `restore-staging-failed` and `restore-recovery-failed` come from the app."
   The sentence on the `timeout` cases of `backup-corrupted` and `snapshot-failed` that follows
   stays.
3. **ADR-0012 §9, ways out** (l. 409–410), "Ways out of the three dead ends, …", as extended by
   ADR-0014 §7.11, ADR-0017 §3.3 and ADR-0019 §3.3: the list also includes
   `restore-staging-failed`, with every step and source.
4. **ADR-0014 §7.10** (its last sentence), "If the retry fails again with the same code, the
   message puts 'Andere Kopie wählen' first": stays for every code but `restore-staging-failed`;
   for that code ADR-0030 §2 decides the order – "Andere Kopie wählen" first only for
   `source: 'picked-file'`, "Erneut versuchen" first for `staging`, `free-storage` and
   `internal`.
5. **ADR-0019 §2, table** (l. 67–74), "After this ADR, the list in ADR-0012 §9 reads in full": a
   new row `restore-staging-failed` | every step and source | ADR-0030. Its ways out are offered
   like those of `restore-check-failed`: only from the second failure in a row on (ADR-0030 §2.3).
6. **ADR-0019 §4** (l. 122), "Its test lists exactly the six states of section 2": the seven
   states, `restore-staging-failed` included.

The founder marks ADR-0012, ADR-0014 and ADR-0019 "amended by ADR-0030".

**Founder gate `no` (ADR-0031).** This ADR amends the decided ADR-0012 §9 (a new error code, its
next step and the list of dead ends), as ADR-0017 did for `archive-failed`; changes the complete
list of the decided ADR-0019 §2 and the six states its §4 pins, so the support data's `state`
field gains a seventh value; and departs on purpose from ADR-0014 §7.10 for this code
(amendment 4). Under ADR-0031 amending a decided ADR is no founder topic by itself, and none of
the three topics applies:

- **Data location:** nothing is stored in a new place. The code lives in memory; the support data
  gains one allowed value of `state`, an error code that holds no user data, and leaves the device
  only as before, when the user shares it (ADR-0019).
- **Network and third parties:** none – no network traffic, service, SDK, account, cost or
  dependency.
- **Spec scope:** it changes no founder-merged scope section. Which message and next step an
  error shows belongs to "Edge cases and error handling", a team section; the spec's rows there
  ("Backup file corrupted": abort without changing existing data) and "Data safety" stay as they
  are, and no feature gains, loses or narrows what it does.

### 6. Compatibility and data integrity

- **Database, `change_log`, `device_local`, sync:** none. `restore-staging-failed` is an
  in-memory error code; it is not written to the database or any marker. R1–R3 run before
  `restore.json` exists (R9).
- **Backup format v1, files on devices:** none. The manifest, the archive and the folder layout of
  ADR-0012 §6 do not change; the code is not written into a backup.
- **Support data:** its `manifest.json` gains one more allowed value of `state`, as ADR-0019 §5
  did for `backup-too-large`. The format (`nordbrise-home-support-data`, `format_version` 1) stays
  at version 1: no app reads support data (v1 rejects it as `backup-not-recognized`), and `state`
  is informational for support only. The change only adds a value; no existing value changes.
- **Dev reports:** the reported `code` changes from `restoreStagingFailed` to
  `restore-staging-failed`. Reports go to dev logs only (`reportInDevelopment`) and are not
  stored.
- **home-core public API:** no change.
- **Failure path:** unchanged from PR #354. Every failure deletes `restore-staging/` if this run
  created it, or leaves it for the leftover cleanup (ADR-0012 §5), which runs before any later
  restore; the data folder is never touched and the picked file only read. Writing support data
  after this code only reads the data folders (ADR-0012 §6).

## Alternatives

- **(B) Widen home-core's `restore-check-failed` to `R1`–`R3`** – one code for every app-side
  restore failure, but it changes the public `BackupErrorDetail` type and ADR-0014 §6, whose
  `resultCode` and `not-closed` mean nothing in R1–R3, for steps that run in the app.
- **(C) `backup-corrupted`** – contradicts ADR-0014: a storage or tooling failure is no evidence
  against the file, and "use another copy" may lead the user to give up a good backup.
- **One code per source** – the screen, the retry and the ways out are the same for all four
  apart from "Datei erneut wählen", so a `source` under one code is enough, as `reason` is for
  `archive-failed`.
- **Second failure: "Andere Kopie wählen" first for every source** (ADR-0014 §7.10 unchanged,
  option (b) of the review of PR #369) – one order for all sources, and no departure from a
  decided ADR. Rejected: for `staging`, `free-storage` and `internal` the device or the app is at
  fault, another copy fails the same way, and putting it first steers the user away from what may
  be their only good backup – the argument against option C. ADR-0014 §7.10 was written for
  `restore-check-failed`, where the copy itself may be at fault. If a later ADR chooses this
  option, section 2.4 puts "Andere Kopie wählen" first for every source, the message still never
  suggests that the file is at fault, and amendment 5.4 falls away.
- **"Datei erneut wählen" also on the second failure** – it would be a second label for the same
  picker as "Andere Kopie wählen" on one message. From the second failure on, "Andere Kopie
  wählen" covers picking the same file again.
- **Ways out at the first failure** – a single read or write error is often passing; the retry
  comes first, as for `restore-check-failed` (ADR-0014 §7.9).

## Consequences

- Every failure of R1–R3 has a code with a next step; the screen PR can map `stageBackup`
  completely, and no app-side failure tells the user their backup is damaged.
- ADR-0012 §9 gains a second code from the app in the restore; the support data gains a seventh
  `state`.
- Readers of ADR-0012 §9 and ADR-0019 §2 and §4 have to read this ADR as well until the founder
  marks them amended.
- Re-examine:
  - when a failure in R2 should tell a full disk apart from other write errors (for example by
    measuring free storage again after a failed write): a new `reason` or a mapping to
    `insufficient-storage` changes this decision and needs a new ADR;
  - when the document picker's own copy (before R1) needs a code;
  - whether a `restore-staging-failed` that repeats on every copy needs another way out, as
    ADR-0014 asks for `restore-check-failed`.

## References

- ADR-0012 §4 (R0–R3, R9), §5, §6, §7, §9, §11; ADR-0013 "Alternatives"; ADR-0014 §7.6, §7.9–§7.11,
  "Consequences"; ADR-0017 §1–§4; ADR-0019 §2–§5.
- `apps/heimro/services/backup/restore-staging.ts` (`stageBackup`, `RestoreStagingError`,
  `RestoreStagingSource`); `apps/heimro/services/backup/support-data.ts`
  (`SUPPORT_DATA_STATES`); `apps/heimro/services/backup/backup-archive.ts`
  (`BackupArchiveError`, the model for the detail).
- PR #354, pre-review comment of 2026-12-06; issue #358.

## Addendum 2026-12-23: a failed estimate of the safety backup (#383)

Part of the addendum of [ADR-0052](0052-folder-fallback-only-for-an-unreadable-database.md).

Before R1, `prepareRestore` estimates the size of the safety backup from the files in `data/`. One entry
that cannot be read makes the estimate fail, and the restore ends with `restore-staging-failed` (R1,
`internal`). This ADR did not name that case. If the entry stays unreadable, no restore is ever possible.

**Decision: the estimate becomes a lower bound.** An entry whose facts or list cannot be read, that leads
outside `data/`, or whose size is no safe integer ≥ 0 counts as 0 bytes, and the walk goes on. (Such a
size could make `restoreBytesNeeded` throw.) `safetyBackupBytes` is the sum of what could be measured. R1
runs with it, and R8 decides whether a safety backup is possible.

- **The code stays `restore-staging-failed`, step `R1`, source `internal`,** for the cases that are left:
  `data/` itself cannot be examined, does not lead where it names or is no folder, and a bug. No new
  source: the message and the next steps would be the same. So section 1 also covers this failure, which
  comes before `stageBackup`.
- **A deliberate change:** a link or a file in place of `data/` gives 0 bytes today, and the restore goes
  on. R11 refuses such an entry, but only after the marker is written. So the restore now ends at R1. A
  missing `data/` still gives 0.
- **Too little storage is still found,** and nothing is changed:
  - R1 ends with `insufficient-storage` if even the lower bound does not fit. `bytesNeeded` can be too low
    then, so a message says "at least".
  - What the bound leaves out is found later. B2 measures again before the copy and B5 before the
    archive; if a size cannot be read there, the backup fails instead of writing. A write that fails
    anyway ends the backup. All of this comes before R9.
  - The folder ways of ADR-0052 write no safety backup, and their renames need no storage.
- **An incomplete estimate is reported** with a fixed name, code and step, never a path. The user sees
  nothing of it.
- **A failure that passes** costs only the exact check at R1. If R8 can read everything, the restore runs
  with a normal safety backup.

**Alternatives:** repeat the estimate – does not help with an entry that stays unreadable. Skip the space
check – would let a restore start that cannot fit. Go straight to a folder way – gives up a safety backup
that may still be possible, for example if only a file without a row is unreadable.

**Tests:** one unreadable entry, `home.db` among them; a size that is negative, `NaN` or no safe integer;
`data/files/` unreadable; `data/` itself unreadable, a link, a file or missing; a failure only at the
first try; too little storage for the lower bound; enough for the lower
bound but not for B2 or B5. In each case the content of `data/` is unchanged until R9.

## Addendum 2027-01-01: a backup of the lists that cannot be read (#723)

Since #517 a restore can also read a backup of the backup screen's lists. If it cannot be read, or is gone
once the restore has the data lock, the failure has the source `picked-file` as well. Section 2 would then
open the document picker, which does not show the app's own backups.

**Decision:** for a backup of the lists, "Zur Liste der Backups" takes the place of "Datei erneut wählen" and
of "Andere Kopie wählen" in the message of `picked-file`, at the first and at every later failure. It leads to
the lists on the backup screen, which were read again when the restore ended. From the second failure on, the
text also names "Backup wiederherstellen" for a copy that lies elsewhere. The order, "Erneut versuchen", the
ways out and the count stay as in section 2. Nothing changes for a picked file, for the other sources and for
the other codes.
