# ADR-0050: Write support data even if entries are missing, and say so

- **Status:** Proposed
- **Date:** 2026-12-23
- **Scope:** heimro (support data, backup screen)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends:** [ADR-0012](0012-backup-format-and-restore.md) §6, "Support data": the fields of its
  `manifest.json` and what happens to an entry that cannot be read. ADR-0012 is not edited; marking
  it "amended by ADR-0050" is a founder edit.
- **Related:** #339, #334, #337; [ADR-0015](0015-local-native-module-for-file-facts.md),
  [ADR-0026](0026-purge-and-orphaned-files.md) point 5 (the native `list`)

## Context

Support data is the last way out when backup and start fail. Since #334 it lists folders with the
native `list`, which examines every entry and throws at the first one it cannot, without saying
which. Photos lie in one flat folder, so one defective entry in `data/files/` means no support data
at all, not even an intact `home.db`. Leaving entries out silently is no option either: nobody would
know that the ZIP has gaps.

## Decision

Support data leaves out what it cannot read, counts it, and says so in the ZIP and on the screen.

**1. Manifest.** `manifest.json` gets one more field, always written:

```json
"missing": { "database_files": 0, "wal_files": 0, "stored_files": 1, "folders": 1 }
```

- `database_files`: `home.db` files that are there but not in the ZIP.
- `wal_files`: `home.db-wal` files that are there but not in the ZIP. Counted on their own, since
  without one only the latest changes may be missing.
- `stored_files`: known entries in `files/` that are not in the ZIP. An entry counts once, whatever
  it is.
- `folders`: folders whose content is not fully known, the document directory included. If it is not
  0, more may be missing than the other counts say.

Counts only, no path, name or error text. Which files are there is in the ZIP's central directory.
`format` and `format_version` 1 stay, as for the fields ADR-0028 and #167 added: the app never reads
support data, and older files stay readable. A file without `missing` is from an older version, which
ended at an unreadable entry but left out links and invalid names without saying so.

**2. What counts.** An entry whose `lstat`, `realpath` or content cannot be read; a link or another
type in place of a file or folder; a name in `files/` that breaks the path rule; a listed entry that
is not there; an entry whose reported size no file can have (negative or no safe integer); a stored
file whose size is not the one `lstat` reported. Files ADR-0012 §6 never packs, such as
`home.db-shm`, do not count, nor does a `home.db` that does not exist.

**3. Listing.** The native `list` stays first. If it throws, the folder counts in `folders`, and the
names come from `Directory.list()` of expo-file-system, which does not examine entries. Each name is
then examined with the native `lstat` and `realpath` as before, so no link is followed. The folder
stays counted even if that list looks complete. `home.db` and `home.db-wal` never depend on a list:
they are looked up by name, and so are the data folders with fixed names if the document directory
cannot be listed. An entry of the second list whose name cannot be decoded is left out alone.

What this covers without new native code, read from the source of both modules. What the second list
gives for a name that is no valid UTF-8 depends on how the platform decodes it, which is not
verified:

| Cause                                | Result                                                                                                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| One entry cannot be examined         | The others are packed; the entry and its folder count                                                                                                              |
| The folder cannot be opened          | Nothing of it is packed; the folder counts. Android reports it as empty, so only the native error tells                                                            |
| Reading the folder breaks off midway | What the second list still gives is packed; the folder counts. How many are missing is unknown                                                                     |
| A name is no valid UTF-8, Android    | The native `list` throws: its wrapper refuses a name with the replacement character U+FFFD. The folder counts, and the entry too if the second list gives its name |
| A name is no valid UTF-8, iOS        | The native `list` throws (`EILSEQ`). The folder counts, and the entry too if the second list gives its name. Whether that list still gives the others is unknown   |

**4. What still ends it.** A file whose real path lies outside its data folder; a `home.db` or
`home.db-wal` that changed while it was read, since trying again can still get it; a file that reads
for its checksum but not a second time for the ZIP; and not one readable file, since the ZIP would
hold the manifest alone.

So does a damaged entry that reports a valid but huge size. Heimro cannot tell it from a real file,
and the space check runs before any file is read, so the write ends with `insufficient-storage`, or
with `support-data-failed` if the archive would exceed a safe integer. This limit is accepted:
leaving out what does not fit would hide a real lack of storage.

**5. Screen.** As long as an incomplete file is there, the backup screen says that it is incomplete.
If a database file is missing, its own line says that entries or the latest changes may be missing.
Another line says how many photos or documents are missing, and, if `folders` is not 0, one says that
more may be missing.

**6. Not affected.** Backups and restores keep their rules. The size estimate of the safety backup
shares the walk through the data folder but still ends at the first error.

## Alternatives

- **A new native `list` that reports each entry's error** – the most exact, but it needs native code
  on both platforms and a device test. It can replace point 3 later without changing the format.
- **Only `Directory.list()`** – it reports an unreadable folder as empty on Android, so the gap would
  go unnoticed.
- **Names or paths of the missing entries in the manifest** – helps little, since a damaged name is
  often not readable, and it would put content into a file that holds codes and counts only.
- **`format_version` 2** – no reader decides by it, and no existing field changes.

## Consequences

- An intact `home.db` and all readable photos get out even if the file system is damaged.
- Support has to look at `missing` first: `home.db` without its `home.db-wal` can lack the latest
  entries.
- Unknown files in `files/` now make the support data count as incomplete. The app writes none.
- Not tested on a device: a defective entry cannot be produced there without a damaged file system.
- **Revisit** if support data often arrives with `folders` above 0; then the native `list` is worth
  changing.
