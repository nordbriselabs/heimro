# ADR-0049: `snapshots/` without `data/` is no first start

- **Status:** Proposed
- **Date:** 2026-12-23
- **Scope:** heimro (app start)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends:** [ADR-0012](0012-backup-format-and-restore.md) §5 (row "first start" of the start
  table). It is not edited; marking it "amended by ADR-0049" is a founder edit.
- **Related:** #338, #335, #287;
  [ADR-0046](0046-native-file-checks-in-the-start-repair.md) §1,
  [ADR-0039](0039-exclude-backup-folders-from-the-ios-device-backup.md)

## Context

ADR-0012 §5 creates `data/` on a first start: no marker, no `data/`, no `restore-staging/`, no
`data.*` folder. The listing of the document directory may be incomplete without an error (#335).
Fixed names are therefore looked up as well, but `data.damaged-<ms>/` has no fixed name. If `data/`
is lost and the listing lacks that folder, the user gets an empty app over old data that is still
there.

`snapshots/` has a fixed name. Every start creates it if it is missing, right after the check of
`data/`; so does the check of a restore (R12), with the restored `data/` in place. Nothing deletes
it. The question is whether it can be there without `data/` in a valid state, because then
refusing would lock the user out of a working app:

| State                                           | `data/`                                | `snapshots/`              |
| ----------------------------------------------- | -------------------------------------- | ------------------------- |
| First start ended before, between or after both | created first, never deleted           | created second            |
| First start failed at the open or the migration | stays                                  | stays                     |
| Restore up to R10, after R11, and its pass      | there                                  | R12 creates it if missing |
| Between the two renames of R11, or its undo     | missing, `restore.json` is there       | untouched                 |
| Between the two renames of the rollback         | missing, `restore-rollback.json` there | untouched                 |
| Leftover cleanup, retention of old copies       | untouched                              | files in it only          |
| iOS device backup and restore                   | included (ADR-0010)                    | excluded (0039)           |
| iOS, backed up before the exclusion was set     | included                               | included                  |
| Android, system backup                          | off (`allowBackup`)                    | off                       |
| Android, device transfer by some manufacturers  | copied, no rule excludes it            | copied                    |
| App deleted, or its data cleared by the user    | gone                                   | gone                      |

So `snapshots/` never outlives `data/` in a valid state. In the two swap states without `data/`, the
marker makes the start repair the restore before this check (ADR-0046 §1).

## Decision

The row "first start" of ADR-0012 §5 also requires that nothing sits at `snapshots/`. If `data/` is
missing and `snapshots/` is there, the state is "anything else": the start creates and opens nothing
and ends as `data-folder-unexpected`, with the message that exists for it.

- `prepareDataFolder` looks `snapshots/` up instead of trusting the listing. A normal start does not
  need this lookup.
- The trigger of the repair (ADR-0046 §1, `restoreRecoveryNeed`) does not change. There is no
  restore to finish, so the repair could do nothing; the check of the start refuses the state.
- From now on this order is a rule: `snapshots/` is created only while `data/` is in place. A later
  "delete all data" (ADR-0012, Consequences) removes `snapshots/` before `data/`, or a crash in
  between would lock the user out.

## Alternatives

- **Search the listing again for `data.damaged-<ms>/`** – a second listing can lack it too.
- **Refuse only if `snapshots/` holds a copy** – a user whose app never migrated has an empty one, so
  the case above would stay open.
- **Start the repair for this state** – loads a native module at start, for a state it does not know.

## Consequences

- The start no longer creates an empty database over old data whose folder it could not see. It also
  no longer hides the loss of `data/` alone: the copies in `snapshots/` stay for support.
- **Remaining gap:** if `snapshots/` is missing too, for example on the first start after an iOS
  device restore, an unlisted `data.damaged-<ms>/` next to a missing `data/` still looks like a first
  start. Nothing is deleted then.
- **Residual risk – refused although nothing is left to protect:** this needs a fault outside the
  app, such as a phone that loses power while Android clears the app's data, or an iOS backup that
  holds `snapshots/` but wrongly not `data/`. The message then has no button. Clearing the data again
  or reinstalling helps, but the message advises against it. Accepted, because the app cannot tell
  this from data that is still there.
- The table rests on the code, on ADR-0010 and on ADR-0039; the behaviour of the systems was not
  tested on a device. That a power loss cannot keep `snapshots/` but lose the `data/` created just
  before it is an assumption about the file systems.
- Re-examine if anything else creates or deletes one of the two folders.
