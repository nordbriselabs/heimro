# ADR-0058: Keep the photo's ID while its file cannot be checked

- **Status:** Proposed
- **Date:** 2026-12-26
- **Scope:** heimro (photo save, retry after a failed create)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends:** [ADR-0035](0035-durable-stored-file-before-its-row.md) §1, "A failed
  `PhotoRepository.create`", second case, and Consequences → "Failure path". ADR-0035 is not edited;
  marking it "amended by ADR-0058" is a founder edit.
- **Related:** #293; [ADR-0026](0026-purge-and-orphaned-files.md) D3 (the orphan cleanup)

## Context

After a failed `PhotoRepository.create`, a retry looks at the file it synced. ADR-0035 §1 reuses the
ID only if a regular file of the written size is there. For "missing, or anything else" it writes a
new file under a new ID, since no row with the old ID exists.

"Anything else" also covers a file whose state the device does not tell: the native module does not
load, `lstat` fails, or `data/files/` is not the folder it should be. That says nothing about the
row. If the create failed at its `COMMIT`, the row may be stored, and a new ID then makes a second
photo of the same shot. Found in the code, not seen on a device.

## Decision

A retry after a failed create decides by the file and by what the failed creates with this file's ID
can have stored:

| The file                       | No create can have stored a row | A create may have stored a row    |
| ------------------------------ | ------------------------------- | --------------------------------- |
| whole                          | same ID, same file              | same ID, same file                |
| missing                        | new ID, new file                | new ID, new file                  |
| other size, or no regular file | new ID, new file                | new ID, new file                  |
| cannot be determined           | new ID, new file                | attempt fails; the ID stays as is |

After the failed attempt the save stays open, and the next one looks at the file again.

**A create certainly stored nothing** when the app's guard refused it (writes blocked, restart
required, data replaced), when `home-core` refused it before its first write (validation, a missing or
trashed parent, a mismatch), or when it ended with `write-failed` at `begin` or `statement`, which is
rolled back. **It may have stored the row** after `write-failed` at `commit`, after `rollback-failed`,
which can follow a failed `COMMIT`, and after every error not listed here.

The save remembers each ID whose row may exist, and says so with every later failure while there is
at least one. The message then does not claim that the photo is not saved, and asks the user to look
for it before taking it again. A missing file ends this for its own ID only: the app deletes only
files that no row names, so no row has that ID. It says nothing about an earlier ID of the same save.
An ID given up for a new one because its file changed is not looked at again, so it stays remembered
until the save ends.

## Alternatives

- **A new ID whenever the file is not whole** (ADR-0035 as written) – can store the photo twice
  without telling the user.
- **Keep the ID whenever the file cannot be checked** – one file that stays unreadable would make the
  photo unsaveable, even after a create that certainly stored nothing.
- **Ask the database for the row first** – `PhotoRepository.findById` leaves out the trash, so it needs
  a new `home-core` read, and a read can fail in the same moment. Possible later.

## Consequences

- If a row may exist and its file stays unreadable, the photo cannot be saved from this save. The
  user can only give up, look for the photo, and take or pick it again if it is not there.
- **One case can still store the photo twice:** the row was committed, and its file then has another
  size or is no regular file. The retry saves the photo anew, next to one whose file is broken. The
  app never changes a stored file, so this needs damage from outside. A whole second photo is the
  smaller harm: with the old ID, `entity-exists` would report a broken photo as saved.
- Every new file leaves the one before to the orphan cleanup, as ADR-0035 has it.
- No change to stored data, the backup format or `home-core`.
