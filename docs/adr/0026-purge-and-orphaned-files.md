# ADR-0026: Rules for the purge and for deleting orphaned files

- **Status:** Accepted
- **Date:** 2026-12-05
- **Scope:** home-core (purge, group marker, reference rules); heimro (file deletion, orphan
  cleanup)
- **Decided by:** architect (agent), 2026-12-06, after review by pr-reviewer, security-reviewer
- **Founder gate:** yes – it decides how user data is deleted for good; it adds a stored column
  (`trash_group_id`) to every synced table that the spec's data model does not name; it departs
  from three spec lines (`docs/specs/heimro/spec.md` l. 466 "the trash view is derived from
  `deleted_at`", l. 627 a group as the rows with the same `deleted_at`, l. 670 a restore lists
  `deleted_at`) and from "After 30 days in the trash, records are deleted permanently" (the clock
  guard of point 3 can hold trashed records longer), from l. 627's "restore restores exactly that
  group" (the restore of point 6 leaves some link rows in the trash and clears assignments to a
  trashed Room, Wall or – for a Contact – Property, so a restored Contact can become global),
  from l. 628–629 "deleting a single item … only removes its link (foreign key set to NULL)"
  (under #104 (b) the link stays while the item is in the trash and is cleared by the purge,
  point 2), from l. 631 "and their files removed" (D1 can keep a purged row's files, point 4), and
  from l. 633 "Files without a record (orphans) are cleaned up" (D4 and D5 keep some orphans for
  good,
  founder choice 3a, point 5); it amends the decided ADR-0004 (a new column next to its sync
  fields; purge decided before, not "together with", sync); and it amends the decided ADR-0015
  (the `stored-file-stat` module gains a modification time, a directory listing and an unlink,
  additively, point 5 "Module change")
- **Amends:** ADR-0004 (adds the column `trash_group_id` next to the sync fields of every entity);
  ADR-0015 (additive functions and an additive field in the `stored-file-stat` module). Marking
  ADR-0004 and ADR-0015 "amended by ADR-0026" is a founder edit.
- **Related:** ADR-0007; ADR-0011 points 5, 7, 8 and 11; ADR-0012 §1, B1, B3, R0, R6; ADR-0015;
  ADR-0016; ADR-0022; #105 (this design), #55 (soft-delete cascade and restore), #129 (file
  service rules), #104 (unlinking a Device or Contact), #112 (setting keys), #119/#135
  (`readReferencedFilePaths`), #241 (housekeeping round on start), #294 (offering kept orphans
  back, later), #61 (privacy text)
- **Founder choices:** made by the founder in the live session on 2026-12-06. Recorded in the PR
  #293 comments of 2026-12-06: 1a (stored marker), 2c with a 14-day threshold (clock guard), 3a
  (kept orphans silent, counted in the support data), 4b plus "restore without room or wall"
  (points 2 and 6), and the Contact choice – restoring a Contact whose Property lies in another
  trash group clears `contact.property_id`, the Contact becomes global as #104 question 2 (c)
  allows, instead of blocking (point 6). Recorded on issue #104 (comment of 2026-12-06): #104
  question 1 (b) and question 2 (c) re-confirmed.

## Context

After 30 days in the trash, records are deleted permanently and their files removed; files
without a record are cleaned up on start (spec → "Deletion behavior"). The user's data exists only
on the device (ADR-0003), so a purge that deletes one row or file too many cannot be repaired.
Two drafts of a purge rule for `packages/home-core/CLAUDE.md` in #101 each had errors that would
have deleted user data later; #105 collects the open points. Facts the design starts from:

- **Groups.** A soft-delete cascade gives every row the same `deleted_at` (spec; #55). Two delete
  actions in the same millisecond, or after the clock jumped back, share a `deleted_at` too. Link
  rows (`event_photo`, `event_material`, `event_document`, `photo_alignment`) have two NOT NULL
  parents and can reach the trash through either. So a group cannot be "all rows with this
  `deleted_at`", and restore (#55) needs the same anchoring as the purge.
- **References.** The single source is the schema at version 3
  (`packages/home-core/src/schema/sqlite-schema.snapshot.txt`); every foreign key is `NO ACTION`.
  It holds 35 references:
  - 15 nullable: `annotation.source_annotation_id`, `contact.property_id`, `device.room_id`,
    `device.contact_id`, `document.room_id`, `document.device_id`, `document.contact_id`,
    `event.room_id`, `event.wall_id`, `event.contact_id`, `material.wall_id`,
    `material.label_photo_id`, `photo.room_id`, `photo.wall_id`, `property.cover_photo_id`;
  - 20 NOT NULL: `annotation.photo_id`, `calibration.photo_id`, `device.property_id`,
    `document.property_id`, `event.property_id`, `event_document.event_id`,
    `event_document.document_id`, `event_material.event_id`, `event_material.material_id`,
    `event_photo.event_id`, `event_photo.photo_id`, `floor.property_id`, `material.room_id`,
    `measurement.annotation_id`, `photo.property_id`, `photo_alignment.base_photo_id`,
    `photo_alignment.overlay_photo_id`, `reminder.document_id`, `room.floor_id`, `wall.room_id`.
- **A cycle.** `property.cover_photo_id` → `photo` and `photo.property_id` → `property`: a
  Property with its own cover photo cannot be deleted in any order with immediate foreign key
  checks (checked in #105).
- **Today.** No repository soft-deletes a row yet (`softDeleteEntity` is used only by tests), so
  no device holds a trashed row. A stored marker added now needs no backfill; added after #55, it
  would leave every earlier group without one.
- **Settings.** The spec forbids entity IDs in setting keys ("Settings: keys and values", #112),
  so no setting row refers to an entity.
- **Files.** `readReferencedFilePaths` (#135) returns the stored paths of every file path column
  (naming rule of ADR-0012 §1), trashed rows included, and `invalid` for values that break the
  path rule. A database with the schema but no rows returns no paths, so every file would count
  as unreferenced – exactly the case of a database created empty again while `files/` survived,
  where the photos are all that is left.
- **Clocks.** `deleted_at` and the purge's `now` both come from the device's wall clock
  (ADR-0007), which can be wrong in either direction.

## Decision

### 1. A purge group is anchored by a stored marker

- Every synced table gets a nullable column `trash_group_id TEXT` (no default, no foreign key, no
  index), added by the next migration, before the first cascade code (#55). Only the write
  helpers set or clear it; `insertEntity` and `updateEntity` never accept it.
- **Soft delete:** every delete action has one root row. The root and every row its cascade takes
  to the trash get `deleted_at = writer.now` and `trash_group_id = <root id>`, in one transaction.
  A single-row delete is a group of one. A cascade still selects only active rows, so a row
  belongs to the first group that took it – also a link row reachable through two parents.
- **Group G:** its root is the one trashed row whose `id` and `trash_group_id` are both G; its
  members are the trashed rows (`deleted_at IS NOT NULL`) with `trash_group_id = G`, in any synced
  table. `deleted_at` never decides membership.
- **Robust reading** (foreign or damaged data, e.g. a restored or later a received row): a trashed
  row with `trash_group_id` NULL, or whose G has no root as above (none, active, or the ID in more
  than one table), is a group of its own. An active row's `trash_group_id` is ignored by every rule
  and overwritten by its next soft delete. So an inconsistency can only make a group smaller,
  never pull in a row that was not deleted with it.
- **Trash view:** the trash lists group roots only. Which root tables it shows, and how, is
  decided in #55 and the trash screen; `setting` rows never appear (they are preferences, purged
  as groups of one, point 3). The trash screen never promises a fixed date of final deletion: a
  group can stay longer (clock guard, a block, an app not opened), so it says "frühestens" with
  the date and offers "Endgültig löschen" (final texts in #55, through i18n).
- **Due:** a group is due when its root's `deleted_at ≤ now − 30 days` (30 × 86,400,000 ms). A
  `deleted_at` in the future (clock moved back) is not due. Clearing references (point 2) changes
  `updated_at`, never `deleted_at`, so it never moves a due date.

### 2. References from outside the group

Rows inside the group are deleted together (point 3). For a reference from a row **outside** the
group – active, or trashed in another group – to a member, the purge does one of three things,
fixed per reference in one classification list in home-core (`PURGE_REFERENCE_RULES`):

- **parent** – the 20 NOT NULL references: the outside row **blocks** the purge, active or
  trashed.
- **assignment** – `contact.property_id`, `device.room_id`, `document.room_id`, `event.room_id`,
  `event.wall_id`, `material.wall_id`, `photo.room_id`, `photo.wall_id` (8): an active outside row
  **blocks**; a trashed one is **cleared**.
- **link** – `annotation.source_annotation_id`, `device.contact_id`, `document.contact_id`,
  `document.device_id`, `event.contact_id`, `material.label_photo_id`, `property.cover_photo_id`
  (7): **cleared**, active or trashed.

Rules:

- **Blocks:** the group is not purged and nothing is written. The purge returns the typed
  `DatabaseError` `purge-blocked`, naming the blocked group's root (table, id), the reference
  (table, column) and the blocking row's group root (table, id), or that the blocking row is
  active. The app's dialog names the other item in plain words (e.g. "Foto im Papierkorb vom
  Dienstag"), never by table or ID. If that item is trashed, the dialog says when it is deleted
  automatically (at the earliest, point 1 "Trash view") and offers to open it in the trash. If it
  is active, the dialog opens it where it lives (e.g. the Room's screen), or says how to move it
  elsewhere, and never points to the trash. It never offers to purge the other item or its group:
  nothing is deleted for good that the user did not pick for itself.
- **Blocked by an active row:** an active row with a parent or assignment reference into a
  trashed group means the cascade missed it; clearing it would silently move the row. The purge
  refuses, the support data count blocked groups (by the case "active" or "trashed", no IDs), and
  the case is treated as a signal of a cascade bug.
- **Blocked by an unrelated item:** a link row with two parents (or an assignment) can tie two
  groups the user deleted separately. Example: photo A is deleted, then photo B; the alignment
  A↔B went to the trash with A, so it sits in A's group. Restoring A is then blocked while B is in
  the trash (the alignment's other parent), and purging B is blocked until A is purged (the
  alignment still references B); restoring B and purging A are not blocked. The automatic purge
  resolves the purge side in the normal case, because A is due first. Founder choice 4b: the
  restore side does not block – restoring A leaves the alignment in the trash and moves it to B's
  group (point 6). The purge side stays blocked: a manual purge of B waits until A's group is
  purged, and the dialog of "Blocks" names A and offers to open it in the trash. The purge never
  deletes a row outside the group to resolve a block (see Alternatives, "Deleting rows outside the
  group"). Nothing is purged or restored that the user did not choose.
- **Cleared:** set to NULL in the purge transaction, by a home-core helper that also writes trashed
  rows (`updateEntity` refuses them): `updated_at = writer.now` and an `update` entry listing the
  column. Text that stays (`document.vendor`, `event.vendor`) is untouched; this is how A-F10-2 and
  #104 option (b) end (founder choice, re-confirmed 2026-12-06: the link stays while its target
  is in the trash and is cleared on the final delete). A link that is already NULL writes
  nothing.
- `document.device_id` and `device.contact_id` are links, not assignments: deleting a Device or
  Contact never takes the referencing rows along (spec → "Edge cases").
- A schema test reads `pragma_foreign_key_list` of every table and fails while a reference is not
  in `PURGE_REFERENCE_RULES`, or is a parent but nullable, or an assignment or link but NOT NULL.
  So every migration that adds a reference (e.g. `event.maintenance_task_id`, M8, a link) must
  classify it.

### 3. Deleting a group

- One group per write transaction (ADR-0016), so a blocked or failing group stops no other. The
  first statement is `PRAGMA defer_foreign_keys = ON`: SQLite then checks every foreign key at
  `COMMIT` instead of per statement, and resets the pragma at `COMMIT` or `ROLLBACK`
  [sqlite-defer]. This resolves the cover photo cycle and `source_annotation_id` within a group;
  no reference inside the group is cleared first.
- Order inside the transaction: (1) read the members and check point 2 – a block ends here with
  nothing written; (2) read the members' stored file paths (file path columns by the naming rule
  in the members' tables); (3) clear the outside references of point 2; (4) delete the members
  leaves first, in a fixed table order (event links, `measurement`, `annotation`, `calibration`,
  `photo_alignment`, `reminder`, `event`, `document`, `device`, `material`, `photo`, `wall`,
  `room`, `floor`, `contact`, `property`, `setting`), each with one `purge` entry
  (`changed_fields` NULL, `changed_at = writer.now`); (5) `COMMIT`. A foreign key that still fails
  at `COMMIT` rolls the whole group back (a `write-failed` with nothing changed); the check of
  point 2 makes that a backstop, not a path.
- Each `DELETE` is bound to the `id` of a member and repeats the member condition as a second
  safeguard: `AND deleted_at IS NOT NULL AND trash_group_id IS ?`, bound to the marker value read
  in step (1) (G, or for a group of its own its read value, NULL included). Never a `DELETE` by
  `deleted_at`. The count deleted must equal the count read, or the transaction rolls back.
- **Automatic purge** (housekeeping on start, #241): due groups oldest first (root `deleted_at`,
  then root `id`); a blocked group is skipped and tried on the next run. The housekeeping round
  and the start-up write no synced row and no `change_log` entry before the purge has read the
  newest stored time (clock guard below).
- **Clock guard for the automatic purge:** a run skips the automatic purge entirely when its `now`
  is more than 14 days after the newest stored time on the device – the largest `updated_at` of
  any synced table and `changed_at` of `change_log`. A clock jumped far forward would otherwise make
  the whole trash due at once, and the first start would delete all of it for good. A skipped
  run deletes nothing; the purge resumes once a write has happened under the current clock. The
  90-day `change_log` truncation of the same housekeeping round follows the same guard: a run
  that skips the automatic purge skips the truncation too, so a clock jumped forward cannot
  remove deletion markers early either. The newest stored time is read at the start of the run,
  before the run writes anything (the purge's own `update` and `purge` entries, the `change_log`
  truncation), so a run cannot lift its own guard. This needs no new stored value. The threshold
  is 14 days (14 × 86,400,000 ms; founder choice 2c, 2026-12-06); "more than" means strictly
  greater, so a gap of exactly 14 days still purges. If the newest stored time cannot be read, or
  no row and no `change_log` entry exists, the automatic purge is skipped as well (an empty trash
  has nothing to purge anyway). The guard does not help against a clock that was in the past at
  deletion, or after a write under the wrong clock (see Consequences). Skips are counted in the
  support data: the count, the time of the last skip and its reason (`clock` or `unreadable`), no
  IDs.
- **Manual purge** ("delete permanently", "empty trash"): the same function without the due check
  and without the clock guard, after the user confirmed it. The confirmation names how many photos
  and documents will be deleted for good, and says that backups made earlier still contain them
  (Consequences, "Residual risk – older copies"; since #499 also that older data on the device may
  still contain them); a long "Papierkorb leeren" shows its progress.
  On `purge-blocked` the app shows the dialog of point 2 ("Blocks"), never an offer to purge the
  blocking group.
- **"Empty trash"** takes all groups oldest first (root `deleted_at`, then root `id`), each in its
  own transaction. A group blocked by another trashed group may be freed once that one is purged,
  so it repeats passes over the still-blocked groups until a full pass purges nothing. It then
  reports only the groups that are still blocked (e.g. by an active row), with the dialog of
  point 2.
- Either kind runs only in normal mode, under the app-wide data lock (ADR-0012 B1, R0), and never
  while `restore.json`, `restore-rollback.json` or `data.previous/` exists, except one that this start tolerates
  (addenda of ADR-0012 on #430).
- **Settings:** a `setting` row is never in a cascade, so it is purged as a group of one. The purge
  never parses `setting.key`: the spec's rule that no key names an entity (#112) is what keeps
  personal data from surviving in a key; the Setting repository enforces it with its key list.
  Any later table or index that copies entity data (the FTS5 `search_index`, M5) removes the
  purged rows' entries in the same transaction. There is no `search_index`:
  [ADR-0063](0063-search-without-a-stored-index.md) searches the entries themselves. The rule stays
  for any other copy.
- **What errors and logs carry:** `purge-blocked`, `restore-blocked` and every purge or cleanup
  log line or support data entry carry only table names, column names, UUIDs and counts – never a
  field value, vendor text, file path or file content.

### 4. Deleting the purged rows' files

- After the last `COMMIT` of a run (or of a manual purge), still under the data lock, the purge
  reads the referenced paths once with `readReferencedFilePaths` and deletes a path p from step (2)
  only if: `checkSchemaObjects` passes on the live database; `invalid` is null; every file path
  column of the reference schema at the database's version is among the columns found (ASCII
  lower case compare); p passes `isStoredFilePath`; and p is exactly not in `paths` (no case
  folding or normalisation on either side). These are D1's conditions (point 5); while one fails,
  no file of the run is deleted. A path still named by any row, active or trashed, stays: one
  stored path may be shared, so a file is deleted by "no column names it", not by ownership.
- The file service deletes it under #129's rules: resolved against `data/files/` only, contained
  by realpath, and a regular file by `lstat` without following links (ADR-0015) – never a
  directory, never recursively. It unlinks the stored relative path resolved under `files/`,
  never the path `realpath` returned. Requirements for the #129 follow-up: the delete primitive
  is `unlink(2)` through the `stored-file-stat` module (point 5, "Module change"), which cannot
  remove a directory (it fails with `EISDIR`/`EPERM`) and never recurses – not a general "delete"
  of a file library that also removes folders; and right before the unlink, the file service
  `lstat`s every folder from `data/files/` down to the file's parent again and the file itself,
  and deletes nothing unless each folder is a `directory` and the file a `file`.
- **Derived copies:** a thumbnail, share copy or other cached copy of a stored file is deleted
  with its source in the purge's file step, or swept by a rule of its own for its folder; no
  derived copy of a purged photo or invoice outlives it by design. Derived copies never live
  under `files/` (Follow-ups).
- A crash or failure between the `COMMIT` and the delete leaves an orphan for point 5; the purge
  never scans `files/`.
- A manual purge tells the user how many files could not be removed (e.g. while D1 holds), as a
  calm note, not an error – nothing needs doing (e.g. "N Dateien bleiben vorerst auf dem Gerät,
  deine Einträge sind gelöscht"; final text in the heimro follow-up, through i18n). The count goes
  into the support data too.
- The automatic purge counts the purged rows' files it could not remove (e.g. while D1 holds) the
  same way, in the support data and as a pending count. The app shows the same calm note once, on
  the next visit to the trash or the settings, and then resets the pending count. Orphans that D4
  or D5 keep (point 5) are not the purge's files and stay silent.
- **Counters** (this pending count, the clock guard's skips, kept orphans): device-local only,
  never in a synced table, the `change_log` or a backup, and carrying no IDs or paths. Where they
  live (in memory for the session, or `device_local`) is decided with the support data and #241;
  a lost counter loses only a note, never data.

### 5. Orphan cleanup (D1–D6)

The cleanup deletes a file under `files/` only when every rule holds; in doubt it keeps the file.
Keeping one costs storage, deleting one may cost the only copy of a photo.

- **D1 – nothing in doubt:** no file is deleted while `invalid` of `readReferencedFilePaths` is
  not null, while a file path column of the reference schema at the database's version is
  missing among the found columns, or while `checkSchemaObjects` fails on the live database. The
  same conditions gate the purge's file step (point 4). D1 can hold for as long as one stored path
  stays invalid; the support data record since when D1 has held (first and latest run it held,
  by condition, no paths), and a follow-up tracks a way out (e.g. a repair or an export that
  names the invalid row to the user), so D1 does not keep files forever unnoticed.
- **D2 – only our own names, exact match:** only files whose relative path has the file service's
  own form `<kind>/<uuidv7>.<ext>` – a kind the file service writes, a lowercase UUID v7, an
  extension from its fixed list (#129 rule 1) – passes `isStoredFilePath`, and is exactly absent
  from `paths`. Nothing else under `files/` (other names, directories, links) is ever touched.
- **D3 – order and locks:** list the files, then read the references with no `await` between,
  all under the data lock and the capture lock (no capture runs or starts; ADR-0011 point 8),
  after the purge's commit, never in safe mode. The listing is the module's `list` (below, "Module
  change"): it reports each entry with its `lstat` type and never follows or descends into an
  entry that `lstat` reports as a symbolic link. If `list` throws for any folder, the cleanup
  deletes nothing in that run.
- **D4 – an empty database deletes nothing:** if no row of any table holds a non-null file path,
  no file is deleted.
- **D5 – files older than the database are kept:** the database's birth is `applied_at` of its
  lowest `schema_migration` version; if it cannot be read, no file is deleted. A file whose
  modification time (`mtimeMs` of the module's `lstat`, below) is before the birth, or cannot be
  read, is never deleted. An orphan this database caused is always younger than it; a file older
  than it belongs to an earlier database, e.g. one recreated empty while `files/` survived. A
  restore keeps the backup's birth – R5 (ADR-0012) only adds `schema_migration` rows and keeps the
  backup's lowest one – and writes its files after that birth, so it is unaffected. A move that
  copies files (instead of renaming them) resets their mtime; then D4 is the only protection left.
  D5 trusts the clock at the database's birth: a database created again while the clock was in
  the past gets a birth that is too early, so the earlier database's files look younger than it.
  While the clock stays in the past, D6 keeps them (their mtime lies in the future); once it is
  corrected and a row holds a file path again (D4 lifted), they can be deleted. No other stored
  time helps here – every row of the new database is stamped by the same wrong clock – so this
  stays a named residual risk (Consequences).
- **D6 – minimum age:** only files modified at least 24 hours before the cleanup's start; a
  modification time in the future is too young.
- **Module change (amends ADR-0015, additive):** the `stored-file-stat` module gains (a) a field
  `mtimeMs` (modification time in whole milliseconds since the epoch, as `lstat` reports it) on
  `EntryStat` entries of type `file` only; (b) `list(path)`, the names of a folder's entries with
  each entry's `lstat` type, which never follows a link (neither the folder's entries nor into
  them) and throws on every error, as `realpath` does; (c) `unlink(path)` on a plain absolute
  path, which never removes a folder and throws on every error. Both are synchronous, like `lstat`
  (ADR-0015 §1). The path rules of ADR-0015 §1 apply to all three, and so do ADR-0015 §2 and §3:
  no `FileManager` or `java.io.File`, the fixed `ERR_FILE_STAT` error with a fixed message, no path
  in any error, no `cause`, no native `message`, and never a logged path. Native calls, in the form
  of ADR-0015's table:

  | Function | iOS (Swift)                                                                   | Android (Kotlin)                                                                                            |
  | -------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
  | `list`   | `opendir`/`readdir`, each entry's type by `lstat(2)` (never a following call) | `Files.newDirectoryStream(path)`, each entry's type by `Files.readAttributes(…, LinkOption.NOFOLLOW_LINKS)` |
  | `unlink` | `unlink(2)`                                                                   | `android.system.Os.unlink(path)`                                                                            |

  `unlink` never uses `Files.delete`, `Files.deleteIfExists` or `File.delete`, which also remove
  an empty folder. Existing callers (the backup adapter of #152) keep working: the field and the
  functions are new, nothing is renamed or removed.

- **Addendum (#572, additive): `removeEmptyDirectory(path)`.** expo-file-system's
  `Directory.delete()` deletes recursively, and on Android it follows links (`deleteRecursively()`,
  read in 58.0.18). A folder that was checked and found empty, but is filled or swapped for a link to
  `data/` right before the delete, would lose that content. So the module gains a synchronous call
  that removes one empty folder, under the path and error rules above:

  | Function               | iOS (Swift) | Android (Kotlin)                                                                    |
  | ---------------------- | ----------- | ----------------------------------------------------------------------------------- |
  | `removeEmptyDirectory` | `rmdir(2)`  | a non-following `lstat` must report a folder, then `android.system.Os.remove(path)` |
  - A folder with entries throws (`ENOTEMPTY`) and keeps them all.
  - A link at the path is never followed, and its target is never touched. iOS throws (`ENOTDIR`) and
    the link stays. Android throws the same from its `lstat`. That check is needed because `Os.remove`
    also removes a file or a link (`android.system.Os` has no `rmdir`). If a link takes the folder's
    place between the two calls, the link itself is removed and the call returns; a file that does
    so is removed too. Only our own process can write there, all calls are synchronous, and the
    data lock is held, so nothing of ours can do that.
  - Every folder the app deletes goes through it: the user's delete of a folder with links (#495),
    `removeDirectory` of the leftover cleanup, and the cache folders of `expo-support-data.ts`. The
    checks before each delete stay. `Directory.delete()` is not used any more.
  - Not covered: a parent folder swapped for a link between the last check and the delete. That needs
    `openat`/`unlinkat`, on Android with NDK code of our own (ADR-0040).

- **Addendum (#577): single files go through `unlink` too.** `File.delete()` of expo-file-system also
  deletes a folder at the path recursively. So `expo-leftover-files.ts`, `expo-support-data.ts` and
  the working copy of a backup (`expo-backup-snapshot-files.ts`) delete with `unlink`, after the same
  checks as before. In the app's services, three places keep `File.delete()`, because they must work
  without the module (outside them, only the development menu of the document picker uses it): the
  database start, which may not load it (ADR-0025 §2, ADR-0046 §1), the guard files against a crash of
  this very module (ADR-0025 §5) and the photo pipeline's cache files.

- Deletion follows point 4's file service rules. The cleanup deletes only through the listed
  relative path, never through a path built from a row.
- **Kept orphans** (founder choice 3a, 2026-12-06): files the cleanup keeps by D1, D4 or D5 stay
  on disk silently (a purge's own files that D1 keeps get the note of point 4). The app shows no
  note; the cleanup only counts them in the support data (by the rule that kept them, no paths).
  Offering them back to the user is #294, for later.

### 6. Restore uses the same anchor (#55)

- Restoring group G restores exactly its members as defined in point 1, never rows selected by
  `deleted_at`: `deleted_at` and `trash_group_id` become NULL, each with an `update` entry whose
  `changed_fields` lists, in canonical order (sorted, spec → `changed_fields`), every column that
  really changed – `deleted_at`, `trash_group_id` unless it was already NULL (a group of its own),
  and any column cleared below (e.g. `["deleted_at","room_id","trash_group_id","wall_id"]`) – in
  one transaction. Every write below happens in that same transaction, after all checks; a
  refusal writes nothing.
- **Link rows with a parent in another group** (founder choice 4b, 2026-12-06): a member of G in
  `event_photo`, `event_material`, `event_document` or `photo_alignment` whose one parent is a
  member of G or active, and whose other parent is trashed in another group H with a root as in
  point 1, is not restored. It stays in the trash with its `deleted_at` unchanged and gets
  `trash_group_id = H`, with `updated_at = writer.now` and an `update` entry listing
  `["trash_group_id"]` (written by the helper that may write trashed rows, point 2). It is then
  restored or purged with H. If H has no root (robust reading, point 1), or both parents are
  trashed outside G, the restore refuses with `restore-blocked` as below; the restore never
  writes the marker of a row that is not a member of G or such a link row. A missing root of H
  cannot occur with data the app wrote itself (every soft delete writes its root), and a cascade
  takes a link row only through a parent in its own group. Both parents lie outside G only if the
  link row was itself trashed as a root (if #55 allows deleting a link alone) and both parents
  were trashed later – then restoring it alone has nothing to attach to. Otherwise only foreign
  or damaged data reaches these cases. The `restore-blocked` dialog names that link row's other
  item in plain words.
- **Restore without room, wall or Property** (founder choices, 2026-12-06): a member's assignment
  reference that points to a trashed row outside G is cleared to NULL and listed in the member's
  `update` entry, instead of blocking the restore. This covers all 8 assignments of point 2, all
  nullable: to a Room `device.room_id`, `document.room_id`, `event.room_id`, `photo.room_id`; to a
  Wall `event.wall_id`, `material.wall_id`, `photo.wall_id`; to a Property `contact.property_id`
  – a restored Contact whose Property lies in another trash group becomes global (#104 question
  2 (c)). The restored item is then unassigned (e.g. a photo without a wall, a global Contact);
  the trashed Room, Wall or Property is not touched. It does not cover parents: a Material whose
  Room is trashed outside G (`material.room_id`, NOT NULL) and any row whose Property is
  (`device.property_id`, `document.property_id`, `event.property_id`, `photo.property_id`) stay
  blocked by the rule below. The restore returns the assignments it cleared (member table and id,
  column, the trashed target's group root), so the app can tell the user (e.g. "Foto
  wiederhergestellt – ohne Wand, die Wand liegt im Papierkorb", or "Kontakt wiederhergestellt –
  gilt jetzt für alle Objekte, weil das Objekt im Papierkorb liegt"; final texts in #55, through
  i18n) and offer to restore that Room, Wall or Property as well, as its own action.
- Before writing, the restore refuses with a typed `restore-blocked` (naming the blocking group's
  root, or the conflicting active row) only when a member's parent reference (NOT NULL) points to
  a trashed row outside G and the link row rule above does not apply, or a partial unique index
  would conflict. The app may offer to restore the blocking group, as its own action the user
  confirms by name. Link references to trashed rows stay as they are (#104 option (b)), except
  `property.cover_photo_id`, which is cleared with an `update` entry so the cover invariant (#132)
  holds.

## Alternatives

- **Group derived from the parent chain plus `deleted_at`** – no migration, but two actions in the
  same millisecond or after a clock jump merge into one group, and a link row reachable from two
  trashed parents fits both. A restore would bring back rows the user deleted on their own, a
  purge could delete them early. Rejected.
- **Group derived from `change_log`** – entries have no transaction ID, and the 90-day truncation
  can remove them before a long-unopened app purges. Rejected.
- **A separate table of group members** – a second place to keep consistent with every row,
  with its own sync, backup and orphan rules. The column travels with the row it describes.
  Rejected.
- **A fresh UUID per delete action instead of the root's ID** – the root would then need a second
  marker or a derivation. Rejected; the root's ID names the root directly.
- **Clearing `cover_photo_id` before deleting** (instead of deferred foreign keys) – solves only
  this cycle, writes an `update` for a row deleted a statement later, and does not cover
  `source_annotation_id` chains. Rejected.
- **Deleting rows outside the group that block it** (cascade at purge time) – deletes rows the
  user did not delete together. Rejected; a narrow form that deletes only trashed link rows tying
  two groups together was not chosen by the founder either, who picked "restore moves the link
  row to the other group, the purge waits" (4b).
- **Blocking a restore on a link row or assignment into another group** – safe, but blocks
  restoring an item because of an unrelated one, and its offer to purge or restore the other group
  pushes the user towards acting on something they never chose. Rejected in favour of point 6's
  link row and assignment rules; for the purge side, which still blocks, the dialog of point 2
  only names the other item and opens it in the trash.
- **No clock guard, accept the risk of a forward jump** – simplest, but one start with a clock
  far ahead deletes the whole trash for good, with no way back. Rejected (founder choice 2c).
- **A device-local "in trash since" stamp per group** – a new stored format that comes from the
  same wall clock and so does not help against a forward jump. Not taken; it can be added later
  additively.
- **The clock guard with a 60-day threshold** – keeps trashed items past 30 days less often, but
  lets a jump of up to 60 days purge the trash early, i.e. everything trashed in the last month
  could go at once. Not taken; the founder chose 14 days, which still covers a normal holiday
  without a save.
- **Offering kept orphans back to the user now** (#294) – would let the user recover photos D4 or
  D5 kept, but needs its own screen, texts and a rule for what "taking back" writes (rows, paths,
  a Property to attach to). Not taken for this design (founder choice 3a); kept orphans stay on
  disk, so #294 can still offer them later.
- **Orphan cleanup only for files newer than the last backup, or after a user confirmation** – the
  backup date says nothing about whether a file is an orphan, and the user cannot judge a file
  list. Rejected in favour of D4–D6.
- **A format check of `trash_group_id` in R6** – ADR-0012 rejects input validators in R6, and one
  damaged marker must never make the last backup unrestorable. The robust reading of point 1
  makes it unnecessary. Rejected.

## Consequences

### Compatibility and data integrity

- **Stored data:** the next migration adds `trash_group_id TEXT` (nullable, no default) to all 19
  synced tables – `ADD COLUMN` only (ADR-0011 point 11), no data change, no backfill (no trashed
  row exists before #55; a NULL marker means "group of its own"). The guard's rules hold (no NOT
  NULL column without default, no rebuild). It raises the schema version.
- **Older data:** a database or backup at an older schema version migrates with every value
  unchanged and NULL markers. A backup at the new version is rejected as newer by an older app
  (ADR-0012 §2); an older app opening such a database goes to safe mode (ADR-0011 point 7).
- **Failure path:** the migration runs in the runner's one transaction after the `VACUUM INTO`
  copy; a failure rolls back and leaves the old version untouched. A purge rolls back a whole group
  on any error, including a foreign key failing at `COMMIT`. Files are deleted only after the
  `COMMIT`, so a crash leaves an orphan file, never a row without its file.
- **`change_log`:** no new format. A purge writes `purge` and `update` entries in the existing
  format; a restore's `update` lists, in canonical order, `deleted_at`, `trash_group_id` unless it
  was already NULL, and any assignment it cleared, and a link row moved to another group gets an
  `update` listing `trash_group_id`.
- **Backup:** format v1 and R6 unchanged. R6 checks the new column like every other: nullable
  TEXT, within the 1 MiB ceiling. It checks neither the value's form nor group consistency, so a
  backup with odd markers stays restorable (point 1, robust reading).
- **Sharing (ADR-0022):** the marker travels as a column of its row; `purge` entries are the
  deletion markers. How a received group is merged is for the merge ADR.
- **`home-core` public API:** unchanged by this ADR. `trash_group_id` stays internal: it is not
  added to the exported `SyncFields` or the entity interfaces (an active row's marker is always
  NULL, so it carries nothing there), and it stays out of insert and patch types. #55 adds its own
  trash read functions with a read type that carries the group root; those are new, additive
  exports listed in that PR.
- **Tests that prove it:** an upgrade test from `fillVersion3` with active and hand-trashed rows
  (all survive, markers NULL); a golden backup at version 3 restores; the classification test of
  point 2; purge tests for: a Property with its own cover photo; a Material whose label photo was
  trashed alone; a crafted, damaged fixture with a Device in Property B linked to a Contact
  purged with Property A (the link is cleared; under #104 question 2 (c) a Contact linked across
  Properties is made global, so only damaged data reaches this case); a Photo trashed before its
  Room (its `room_id` and `wall_id` are cleared); a Wall trashed before its Room (the Room's group
  is blocked until the Wall's is purged); photo A trashed, then photo B, with an alignment A↔B
  (purging B is blocked with nothing written; restoring A restores A, leaves the alignment in the
  trash with `trash_group_id` = B and an `update` entry, and a later restore of B brings the
  alignment back; restoring B and purging A succeed); the same with B's group lacking a root
  (restoring A is blocked with nothing written); a photo restored while its Room and Wall are in
  another group (`room_id` and `wall_id` cleared and listed in its `update` entry in canonical
  order, the Room and Wall untouched, the cleared assignments returned); a Contact trashed alone,
  then its Property, and the Contact restored (`contact.property_id` cleared, the Contact global,
  the Property untouched); a Device restored while its Property is in another group (blocked,
  nothing written); a restore of a group of its own with a NULL marker (`trash_group_id` not
  listed); a restore that fails mid-way (nothing changed, markers included); "empty trash" with
  B's group blocked by A's (A purged in the first pass, B in the second, nothing reported) and
  with a group blocked by an active row (reported, nothing written for it); the clock guard's
  boundary (exactly 14 days purges, one millisecond more skips); the clock guard (now far ahead
  of the newest stored time: nothing purged, the skip counted with reason `clock`, and the
  `change_log` truncation skipped too); two groups with the same `deleted_at`; a link row trashed
  through its second parent; a `NOT NULL` block (nothing written); the `DELETE` safeguard (a
  `DELETE` whose member condition no longer holds deletes nothing, and the group rolls back); a
  commit-time foreign key failure (nothing changed, on `openExpoLikeDatabase()`); file deletion
  skipped for a shared path and for `invalid` (counted for the note); orphan cleanup for D1–D6,
  including a schema-only database with files, a file older than the database's birth, an
  unreadable birth, a name outside the file service's form, and a symbolic link in `files/`
  (listed as `symlink`, never followed,
  never deleted); and, in the module's device tests, that `list` reports a symbolic link (to a
  file and to a folder) as `symlink` without following it, that `mtimeMs` is present only for
  type `file`, and that `unlink` of an empty folder throws and leaves it in place.

### Other consequences

- **Easier:** restore and purge agree on one definition of a group; each reference has a written,
  tested rule, and a new reference cannot slip in unclassified.
- **Harder:** 19 tables get one more column; every soft delete names its root. #55 waits for the
  migration. The `stored-file-stat` module grows from two functions to four, plus a field (point
  5); its PR changes native code, so it costs one more iOS EAS build (a new development build,
  ADR-0015 §5; native code cannot ship over the air) and a run of the module's device tests on
  both platforms. Orphans kept by D1, D4 or D5 stay on disk and use storage until a later feature
  offers them back.
- **Residual risk – wrong clock**, both directions:
  - a `deleted_at` stamped while the clock was in the past makes the group due too early;
  - a database created again while the clock was in the past gets an `applied_at` that is too
    early, so D5 no longer protects the earlier database's files once the clock is corrected and
    D4 is lifted (point 5, D5);
  - a clock far in the future at purge time makes the whole trash due at once, and the purge
    cannot be undone. The clock guard of point 3 stops the automatic purge on the first starts
    after such a jump, but not after a write made under the wrong clock. A second wall-clock
    stamp ("in trash since") would not help against a forward jump either.
- **Cost of the clock guard – trash kept past 30 days:** a user who does not open the app for more
  than the threshold and then only reads in it gets no automatic purge until the next save, so
  deleted photos and invoices can stay in the trash well past 30 days. This departs from the
  spec's "After 30 days in the trash, records are deleted permanently"; manual purge stays
  possible, and a larger threshold makes the case rarer.
- **Cost of "restore without room, wall or Property":** an item restored while its Room or Wall
  is still in the trash comes back unassigned, and a Contact restored while its Property is in
  the trash comes back global; restoring the Room, Wall or Property later does not put the
  assignment back. The app names what was cleared right after the restore (point 6); the user
  reassigns it by hand. No record or file is lost, only the assignment.
- **Residual risk – erasure:** while D1 holds (an invalid stored path, a missing column), a purged
  row's photos and invoices stay on disk; the manual purge tells the user how many, the automatic
  purge once on the next visit to the trash or the settings (point 4). This departs from the
  spec's "and their files removed" (l. 631): keeping a file in doubt wins over removing it.
- **Departure – single item delete:** the spec says deleting a single item sets the foreign key to
  NULL (l. 628–629); under #104 (b) the link stays while the item is in the trash and only the
  purge clears it (point 2), so a restore brings it back.
- **Residual risk – free pages:** purged rows may remain in free pages of `home.db` and in the
  WAL until overwritten. A backup made after the purge does not carry these free pages
  (`VACUUM INTO` writes only live pages); support data that ships the raw `home.db` and `-wal`
  can. `PRAGMA secure_delete = FAST` on the live connection, with `wal_checkpoint(TRUNCATE)` after
  a manual purge, would close this, but it changes the connection setup of ADR-0011 point 5 and
  the write cost of every delete; it is left to its own issue and decision (follow-up, high
  priority), not taken here.
- **Residual risk – older copies:** the purge reaches only the live `data/` folder. Backups made
  before the purge, and kept data folders (`data.previous/`, `data.failed/`, `data.discard/`,
  `data.damaged-*/`), still hold the purged rows and files; restoring one brings them back. The
  privacy text (#61) and the "Endgültig löschen" confirmation say that older backups still
  contain the item. Since #499 the confirmations of "Endgültig löschen" and "Papierkorb leeren" also
  say that older data on this device may still contain it.
- **Follow-ups once accepted:**
  - `packages/home-core/CLAUDE.md`: the purge and file bullets, including the foreign key
    bullet's "clearing `property.cover_photo_id` too", the rule "never a row outside the group"
    (l. 183–185) stays as it is (deleting blocking rows outside the group was not chosen), and the
    wording that no code deletes files (which means single stored files, not a restore's folders);
  - the invariant "`files/` holds only files a file path column names; derived or cached files
    (thumbnails, share copies) live elsewhere and are deleted with their source on purge or swept
    by a rule of their own", in `packages/home-core/CLAUDE.md` and `apps/heimro/CLAUDE.md`;
  - the `stored-file-stat` module change of point 5 (`mtimeMs`, `list`, `unlink`) in
    `apps/heimro/modules/stored-file-stat/` and the `FileStat` interface, with device tests that
    a symbolic link is listed as `symlink` but never followed and that `unlink` of an empty folder
    throws; the module PR checks that the privacy manifest entry of ADR-0015 (file timestamp,
    `C617.1`) still covers it;
  - #129: the file service's delete under point 4 (the `unlink` primitive, the `lstat` re-check
    of every parent folder right before it);
  - D1 held for long: the support data's "D1 held since", and an issue for a way out (repair or
    an export that names the invalid row);
  - the head comments of `src/schema/tables.ts`, `drawing.ts`, `records.ts` and `timeline.ts`;
  - the spec: "Deletion behavior" and the data model notes at l. 466, 627, 628–629, 631 and 670
    (the marker, the group, links kept while in the trash, files kept in doubt, the restore's
    `changed_fields`);
  - #55 and the trash screen: no fixed final-deletion date ("frühestens", "Endgültig löschen"),
    the `purge-blocked` dialog of point 2 (an active blocker opened where it lives), the restore
    returning the assignments it cleared so the app tells the user ("Foto wiederhergestellt –
    ohne Wand, die Wand liegt im Papierkorb", "Kontakt wiederhergestellt – gilt jetzt für alle
    Objekte, weil das Objekt im Papierkorb liegt", through i18n) and offers to restore the Room,
    Wall or Property too, the manual purge confirmation naming the count of photos and documents
    and that older backups still contain them, progress for a long "Papierkorb leeren", and a
    Material whose Room is still in the trash, which cannot be restored on its own
    (`material.room_id` is NOT NULL, a parent): the trash screen explains that its Room has to be
    restored first;
  - #61 (privacy text): a purge does not reach older backups or kept data folders;
  - `docs/architecture.md`;
  - high priority, before support data ships `home.db`: an issue with the label `security` for
    `secure_delete` and the WAL checkpoint (`wal_checkpoint(TRUNCATE)`, see above).
- **Revisit** when partner sharing (merge ADR) or a feature that offers kept orphans back (#294)
  arrives, or when the clock guard's cost (trash kept past 30 days) shows up in support data.

## Sources

[sqlite-defer]: https://www.sqlite.org/pragma.html#pragma_defer_foreign_keys
