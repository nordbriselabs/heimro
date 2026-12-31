# ADR-0034: Safe-mode backups keep the last normal-mode backup

- **Status:** Accepted
- **Date:** 2026-12-07
- **Scope:** heimro (manual backups on the device: backup service B8 and B9, leftover cleanup,
  backup screen, storage-full offer), with ADR-0012 §3, §5, §6, §7, §12 and ADR-0020 §2, §3, §5
- **Decided by:** architect (agent), 2026-12-13, after review by pr-reviewer, security-reviewer
- **Founder gate:** yes – privacy: keeps a second full copy of user data, including purged rows
  and files, on the device, and on iOS in the device/iCloud backup until the exclusion of
  `backups/` from ADR-0012 ships (it blocks the first user build, section 5)
- **Amends:** ADR-0012 §3 B8 (l. 159) and B9 (l. 163–164), §5 leftover cleanup (l. 296–297), §6
  layout and "Manual backup" (l. 317, l. 328–329), §7 (l. 370–371), §12 (l. 501–502); ADR-0020 §2
  (l. 99–101), §3 first bullet (l. 118–126) and §5 (l. 200–201); and it moves the iOS exclusion of
  `backups/` (`NSURLIsExcludedFromBackupKey`) out of ADR-0012's "Follow-up work outside M1"
  (l. 571–573): it now blocks the first build that reaches users' devices, the beta included
  (section 5). All amendments are listed in section 6. Marking ADR-0012
  and ADR-0020 "amended by ADR-0034" is a founder edit.
- **Related:** #55 (this ADR); nordbriselabs/home-platform#355 and PR
  nordbriselabs/home-platform#372 (confirmation before a manual backup in safe mode); PR
  nordbriselabs/home-platform#377 (`manual-backup-folders.ts`, one judgement of the manual-backup
  folders; today the leftover cleanup and `previous-manual-backup.ts` use the judgement and
  `backup-service.ts` only its name check `isManualBackupFolderName`; to be shared by B8 and the
  backup screen in the follow-ups); #4 (backup screen); ADR-0011
  §7 (safe mode); ADR-0033 (founder topics, superseding ADR-0031); PR
  nordbriselabs/home-platform#365 (ADR-0029, which also amends ADR-0012 §5, in the start table
  and the handling of `data.discard/`, not in the manual-backup part of the leftover cleanup
  amended here)

## Context

A manual backup deletes the previous manual backup once the new ZIP is verified (ADR-0012 §3 B8,
ADR-0020 §3), and the leftover cleanup keeps only the newest finished manual backup (ADR-0012 §5,
§6: "exactly one"). In normal mode that is safe: the new backup holds the same data, newer.

In safe mode (ADR-0011 §7) it is not. The app is in safe mode because it could not hand out a
migrated database: the database is newer than the app (`database-newer-than-app`), its migration
history does not match the bundled one (`migration-history-mismatch`), a migration or the copy
before it failed (`migration-failed`, `snapshot-failed`), or another start error. A backup in safe
mode snapshots that database as it is. This app version may then reject the new backup on restore
(`backup-newer` from ADR-0012 §2, `backup-corrupted` from R4 (c) or (e)), or fail the same
migration again in R5. The previous manual backup, written when the app still started normally, can
be the only way back. B8 deletes it today.

For #55, option B was chosen, as recorded by the team on #55 (live session, 2026-12-06): first the
confirmation of nordbriselabs/home-platform#355 (merged in PR nordbriselabs/home-platform#372:
before a manual backup in safe mode the app names the previous backup, says that it will be
replaced and offers to share it), then an ADR that decides a rule to keep the old backup. This is
that ADR. #55 asks it to settle two questions:

1. How a folder is recognised as restorable. The `schema_version` in the manifest does not catch a
   different migration history at an equal or lower version, and a marker file or a manifest field
   is itself a decision about format or storage.
2. How every later version is bound to honour the rule, so that no version deletes the kept
   folder in its own B8 or cleanup.

No build of Heimro has been published yet, so no device runs a version without the rule.

## Decision

A manual backup written in normal mode carries an empty marker file `normal-mode.mark` in its
`<ms>/` folder. A manual backup in safe mode never deletes the newest finished folder with that
marker, and the leftover cleanup keeps the newest finished folder with the marker and the newest
finished folder without it. So at most two intact manual backups stay on the device: the newest
from normal mode and the newest from safe mode, whichever of them is newer (folders cut short by a
power loss stay only where the rule of today, applied to each kind, keeps them; a folder whose
marker cannot be judged stays on its own and is reported; section 3).

### 1. What counts as a backup from normal mode (question 1)

- **The marker.** `backups/manual/<ms>/normal-mode.mark`, an empty regular file. Its existence is
  the whole signal; it has no content to parse and nothing a power loss can half-write.
- **What it asserts.** The backup was written from a database this app version had opened in
  normal mode: the start's runner had checked the migration history against the bundled one and
  migrated it to this version's latest schema (ADR-0011 points 4–7). Migrations are append-only
  and never changed (`pnpm guard`), so the history of every version is a prefix of every later
  version's. Such a backup passes the version check (ADR-0012 §2) and R4 (c), (e) of the version
  that wrote it and of every later version. It does not assert that an older version can restore
  it (a downgrade gives `backup-newer`, as for any backup), nor that a later migration succeeds on
  its data. When a later migration fails on the data, the new safe-mode backup is in the same
  position, since it holds the same history at the same or a newer point.
- **When it is written.** Only by a manual backup in normal mode (`mode.kind` is `normal` in
  `runManualBackup`), directly after `<ms>/` is created and before B2. The mode is fixed for the
  whole backup: B1 holds the data lock. A failure to write it fails the backup like a failure to
  create the folder (`snapshot-failed`, step `B2`, reason `error`); nothing is deleted. A backup
  that does not end `done` deletes its `<ms>/` folder if it holds nothing but the marker (B9,
  amendment 9; today it deletes only an empty folder). A safe-mode backup never writes it, and no
  other step writes, renames or deletes it except the deletion of its whole folder.
- **Not a restore marker.** `normal-mode.mark` is none of the markers of ADR-0012 §5 and §6
  (`restore.json`, `restore-rollback.json`, `restore-check.started`). It does not stop the leftover
  cleanup ("never with a marker" does not apply to it), and the start-up recovery ignores it.
- **How it is judged.** `judgeManualBackupFolders` (`manual-backup-folders.ts`) reports per folder
  whether the marker is there: `kind` of the marker path is `file` → marked; `missing` or
  `directory` → unmarked; `kind` throws (a link or another entry type,
  nordbriselabs/home-platform#175, which made the file adapter check entries with `lstat` and
  refuse links and other entry types instead of following them, or a failing `lstat`) → unjudged.
  The same holds for every `*.zip` entry in the folder: if its `kind` throws, the folder is
  unjudged too, whatever its marker. Both reads are caught per folder on purpose, so one
  foreign entry never makes the whole judgement throw (section "Alternatives"). Today a throwing
  `kind` on a `*.zip` does make it throw; the follow-up changes `folderState` in
  `manual-backup-folders.ts` (the `kind` filter on the folder's `*.zip` entries) to catch it per
  folder, and updates the `@throws` of `judgeManualBackupFolders` and the doc of its
  `reportReadError` to say so. The same holds one level up: an entry in `backups/manual/` with a
  `<ms>` name whose own `kind` throws (a link or another entry type) is skipped and reported,
  like an entry whose name is no `<ms>`. It stays untouched, its target is never followed, it is
  never shown, and it never takes part in a kept set. Today that `kind` makes the whole judgement
  throw (the folder filter of `judgeManualBackupFolders`); the follow-up catches it per entry. So
  the only failures that can still make the whole judgement throw are a throwing `kind` or `list`
  of `backups/manual/` itself and a throwing `list` of one folder; B8 then deletes nothing
  (section 2), the cleanup deletes nothing, and the screen shows an error (section 4). An
  unjudged folder counts as neither marked nor unmarked: the cleanup and B8 in safe mode keep it
  on its own, whatever its ZIP, and report it (section 3). It never competes with a marked or an
  unmarked folder, so it cannot push the real newest folder of either kind out of the kept sets.
  Its ZIP is still user data the user must be able to see and erase: the backup screen shows it
  and can clear it, and a normal-mode B8 clears it (sections 2 and 4).
- **Fail-safe direction.** A missing marker only means "not protected": the folder is then handled
  as today. A marker can only make the app keep more, and so can a marker that cannot be judged.
  That is why the marker is positive (on normal-mode backups), not negative (on safe-mode backups).

### 2. Which folders a manual backup deletes in B8

After the rename and after the new ZIP's end record reads back intact (unchanged from ADR-0020 §3
and `deletePreviousBackups`):

**Clearing a folder.** `removeDirectory` refuses a tree that holds a link or another entry type
(`EntryTypeRefusedError` from `planRemoval` in `expo-leftover-files.ts`) before it deletes
anything. A marker that cannot be judged is such an entry, and so is a foreign link under any other
name. When any path that erases a manual-backup folder – B8, the leftover cleanup (section 3), the
backup screen's delete (section 4), and ADR-0012's future "Delete all data", which removes
`backups/manual/` folder by folder rather than `backups/` as a whole, so that one link does not
block the others – gets `EntryTypeRefusedError` for a folder it is allowed to delete, it clears
that folder instead:
it confirms the folder is a directory (`kind`), lists it, and removes each entry directly in it
whose name ends in `.zip` or `.partial` and that `lstat` confirms as a regular file right before
its delete (the leftover cleanup's `removeFile`). An entry with such a name that is a link, a
directory or another type is refused, stays and is reported; so do the other refused entries and
the folder itself. Clearing never follows an entry and touches nothing outside the folder. So
every folder a delete may remove loses its ZIPs, whatever entry blocks the whole-folder delete.

- **Normal mode:** deletes every other judged `<ms>` folder in `backups/manual/` (an entry whose
  own `kind` throws is skipped, below), as today, and clears
  each one that `removeDirectory` refuses. It holds the live data, which the app opened in normal
  mode, so it replaces every kind, unjudged folders included. That data is not always the newest
  the user had. In safe mode the user can restore the kept marked backup (ADR-0012 R0: "Offered
  in normal and in safe mode"); the app is then back in normal mode with the older data,
  and its next manual backup deletes the unmarked safe-mode backup, which holds newer changes,
  without asking. Those changes are not lost by it: before that restore's commit point, R8 wrote
  the live data – the same database the safe-mode backup snapshotted, unchanged since, because
  safe mode hands out no database to write to – into `pending.zip`, which becomes the safety
  backup `safety.zip` at R12 (P2) (ADR-0012 §6: exactly one, shown on the backup screen with
  share, restore and delete, replaced only when the next restore completes or the user deletes
  it, also through the storage-full offer, section 4), or, if R8's B2 or B3 failed, the user
  confirmed the folder fallback and the old data stays as `data.damaged-<ms>/` until the user
  deletes it (ADR-0012 §6, ADR-0029; v1 cannot restore it, see "Consequences" for that residual
  risk). If the restore fails or is cancelled, the data is unchanged and the unmarked folder stays
  anyway. The restore confirmation already names the backup's date, says that changes after it
  are not in it (section 4), and names the safety backup that it replaces and offers to share it
  first (ADR-0012 §6). So the unmarked folder is a second copy of data the device still holds, and
  normal mode keeps deleting it ("Alternatives": keep it or confirm first). **Since 2026-12-24 it
  stays after such a restore:** see the addendum at the end.
- **Safe mode:** first judges every other `<ms>` folder (read-only, as the cleanup does), then
  deletes all of them except the folders `keepMarked` and `keepUnjudged` (section 3) keep among
  them, and clears each one it deletes that `removeDirectory` refuses. The new, verified backup
  replaces every other unmarked folder, whatever its `<ms>`. If the judgement throws, it deletes
  nothing; that is the warning `previous-backup` with code `error` (ADR-0020 §3), and the next
  cleanup judges again. An unjudged folder is reported only through `ReportBackup`, never as a
  `previous-backup` warning to the user: keeping it is the rule, not a failure, and the backup
  still ends `done`.
- **One folder at a time, in both modes.** B8 deletes (or clears) each folder on its own: a folder
  whose delete or clearing throws does not stop the others. If any of them threw, B8 reports once,
  as the warning `previous-backup` with code `error`; the backup still ends `done`. A refused
  entry that stays in a cleared folder is reported only through `ReportBackup`. Today B8 stops at
  the first `removeDirectory` that throws; trying every folder fails towards removing what the
  user's new backup replaces, and never removes more. The same holds for B8's folder filter (the
  `kind` check on each `<ms>` entry in `deletePreviousBackups`): an entry whose `kind` throws is
  skipped and reported through `ReportBackup`, stays untouched and never stops the loop, as in
  section 1.
- **Other names.** Entries whose name is no `<ms>` stay untouched, as today.

### 3. Which folders the leftover cleanup keeps

`keepNewest(folders)` is the rule of today (`keepsManualBackup`), applied to a given set of
folders: the newest intact folder, and every folder whose final-named ZIP is cut short or
unreadable and that is newer than it, or every such folder if none is intact. Unfinished folders
(no final-named ZIP) are never kept. `cleanManualBackups` keeps the union of three sets (the kept
sets) and deletes every other judged `<ms>` folder (an entry whose own `kind` throws is skipped,
section 1):

- **`keepMarked`** = `keepNewest(folders judged marked)`: the folders whose marker is there.
- **`keepUnmarked`** = `keepNewest(folders judged unmarked)`: the folders whose marker is missing.
- **`keepUnjudged`** = every folder whose marker or one of whose `*.zip` entries could not be
  judged (section 1), finished or not. These folders are not passed to `keepNewest` and take no
  part in `keepMarked` or `keepUnmarked`. Each is reported once per judgement through
  `reportReadError` of `judgeManualBackupFolders`, as an unreadable ZIP end is today, so a bug or
  a foreign entry shows up instead of hiding. The cleanup never deletes such a folder or its ZIPs;
  like in every kept folder, it removes its `*.partial` files (`removePartialFiles`). Its `*.zip`
  files are removed only by clearing (section 2): by a manual backup in normal mode in B8 (its
  new, verified, marked backup replaces every kind) and by the delete of the folder's own entry on
  the backup screen (section 4), together with its `*.partial` files. Neither can remove the
  folder itself or the refused entry (`EntryTypeRefusedError`); both stay, empty of user data, and
  are reported again at every judgement.

  The cleanup clears, by the rules of section 2, every folder outside the kept sets that
  `removeDirectory` refuses (for example a judged folder with a ZIP and a foreign link under
  another name): its regular `*.zip` and `*.partial` files go, refused entries and the folder
  stay and are reported. That is safe because the folder is outside every kept set. Such a folder,
  and a marked or unmarked folder that B8 or the screen cleared for the same reason, is then an
  unfinished folder: the cleanup tries to delete it at every start, is refused and reports it.
  That is expected and deletes nothing more. Like B8, the cleanup deletes or clears each folder on
  its own, so a refused folder never stops it from deleting the others. Today it stops at the
  first failure (the loop of `cleanManualBackups` in `leftover-cleanup.ts`); the follow-up changes
  that.

  **`*.partial` files in kept folders.** The cleanup removes them entry by entry: a `*.partial`
  whose `kind` or `removeFile` throws (a link or another entry type, or a failing `lstat`) is
  caught on its own, reported (step `manual-backups`) and left in place, its target never
  followed; the other entries and folders are still handled, and it fails neither the step nor
  the cleanup, so it never blocks a backup or a restore (R0). Today a throwing `kind` there
  (`removePartialFiles` in `leftover-cleanup.ts`) makes the whole `manual-backups` step fail and
  stops the loop; the follow-up catches it per entry.

  Unjudged folders do not pile up beyond what stays today. One that lasts holds an entry the app
  cannot delete today anyway: `kind` throws only for a link or another entry type
  (`entryKind` in `expo-leftover-files.ts`), which `removeDirectory` refuses as well, or for a
  failing `lstat`. A short `lstat` failure is judged again at the next cleanup, and the folder then
  falls into its kind.

The union contains `keepNewest(all folders)`, the set the cleanup keeps today: the newest intact
folder of all is either unjudged, and then kept, or the newest intact one of its kind; and a
cut-short folder newer than it is either unjudged or newer than the newest intact one of its kind
too. So the cleanup never deletes a folder it keeps today. "Newer" is always the larger `<ms>`; no
rule assumes that one kind is newer than the other.

All sets are computed by one exported function in `manual-backup-folders.ts`, which B8 (section
2), the cleanup and the safe-mode lookup of nordbriselabs/home-platform#355
(`previous-manual-backup.ts`) use; there is no second copy of the rule. Every folder is listed and
judged before anything is deleted, as today.
So at most two intact manual backups stay, one of each kind; folders cut short by a power loss stay
only where the rule of today, applied to their kind, keeps them; unjudged folders stay on their own.

The cleanup runs at every start, at B1 of every backup, before the new backup is verified, and at
R0 of every restore (ADR-0012 §5). That
is why it keeps the newest unmarked folder even when a marked folder has a larger `<ms>` (the clock
ran ahead when that one was taken): otherwise it would delete the safe-mode backup that the last
attempt had just verified, before the next attempt has verified its own.

### 4. What the user sees

- **Backup screen (#4).** It lists every kept manual backup with its date (from `<ms>`), size,
  share, restore and delete; normally one, in safe mode or right after it at most two. The texts
  use plain words, never the term "safe mode" ("abgesicherter Modus"). They go by two facts per
  backup, never by an assumed order of the kinds: its date (from `<ms>`), and whether it is marked.
  A marked one, when two are shown, is labelled, for example, "lässt sich sicher wiederherstellen";
  the final wording is settled in #4. Each names its date, and restoring the one with the earlier
  date first says that changes made after that date are not in it. The backups of `keepMarked` and
  `keepUnmarked` are shown as backups. The delete takes the data lock of B1, touches only
  `backups/manual/`, and judges the folders again under the lock. It decides by the folders the
  screen showed (by `<ms>`): it never deletes or clears one of them, except the folder of the
  backup it is shown for, which it deletes (clearing it if `removeDirectory` refuses it,
  section 2); besides them it deletes only leftovers – every `<ms>` folder that is outside the kept
  sets of the judgement under the lock and was not shown – clearing each one `removeDirectory`
  refuses. It never deletes or clears the other shown backup or a further copy, even when that
  backup's marker cannot be judged for a moment under the lock; a further copy is erased only
  through its own entry, since a short `lstat` failure can make a real backup appear as one. If
  the judgement under the lock throws, the delete removes only the folder of the chosen backup (by
  `<ms>`, cleared on refusal), and no leftovers. Its confirmation says, while a second backup
  stays, that another backup with the same personal data is still on the device, and, while
  further copies stay, how many; for the marked backup, while an unmarked one is kept, it also
  says that this version may not be able to restore the unmarked one. This replaces ADR-0020 §3's
  "removes every `backups/manual/<ms>/` folder".
- **When the folders cannot be read.** If the judgement throws as a whole (section 1), the screen
  lists nothing and shows an error that follows the error-message rules (`apps/heimro/CLAUDE.md`
  → "Error messages"), for example "Die Backups konnten nicht gelesen werden. Deine Daten in der
  App sind nicht betroffen.", with "Erneut versuchen". It offers no delete in that state. Only
  after "Erneut versuchen" has failed, never in the first message, it names the last resort: that
  uninstalling the app removes the backups on the device, but also deletes all data in the app for
  good, and that the user should first share a backup or export the data wherever the app still
  offers it. So the user always has a way to erase them without being pushed to lose data. The
  wording is settled in #4.

- **Unjudged folders on the screen.** While an unjudged folder holds a `*.zip` that is a regular
  file (never for `*.partial` alone), the screen shows it as a further copy that the app cannot
  check, with its date (from `<ms>`), its size and delete, but without share or restore. The
  entry's delete has its own confirmation: it says that this is a copy of personal data that the
  app cannot restore here, how big it is, and that deleting it cannot be undone. #4 gives a plain
  next step without pushing the user to delete, since a short `lstat` failure can show a real
  backup here, for example "Diese Kopie kann die App nicht wiederherstellen. Du kannst sie löschen
  oder die Seite später erneut öffnen." The delete takes the data lock and clears only its own
  folder, and only if that folder is still unjudged under the lock; otherwise, and when the
  judgement under the lock throws ("When the folders cannot be read"), it deletes nothing and the
  screen reloads. So the user can erase such a copy even when no other backup is shown. If
  a ZIP still stays after any delete (its removal threw), the screen keeps showing it, says that it
  could not be deleted and offers "Erneut versuchen". Only if that fails again it names the last
  resort with the same warning as above: uninstalling the app removes it, but also deletes all data
  in the app for good, so the user first shares a backup or exports the data. During a short
  `lstat` failure the screen may show only one backup and a further copy where it showed two; #4 words that state
  without alarm. Such a failure can also make a whole-folder `kind` of a `<ms>` entry throw for a
  moment; that entry is then skipped and not shown (section 1) until the screen reads again – the
  one case in which a ZIP the app keeps is not shown, and it does not outlast the failure.
- **Confirmation in safe mode (nordbriselabs/home-platform#355).** It asks only if the new backup
  would delete a folder that may hold a finished backup (intact or unreadable), and names the
  newest of those; the kept marked backup is never named as replaced. With nothing to delete there
  is no extra step.
- **Storage full (ADR-0012 §7, amendment 8).** The offer to delete a manual backup stays a user
  choice. With two kept manual backups it offers the unmarked one first, whatever the dates. It
  offers the marked one only as a second choice, and its text then names both dates and says that
  this is the backup this version can restore and that it may not be able to restore the other
  one, as the screen's delete does. With one kept manual backup the offer is as today. When it
  offers the safety backup, its text names the safety backup's date and says that it holds the
  data from before the last restore, which may be stored nowhere else on the device, and that
  deleting it cannot be undone; the screen's delete of the safety backup says the same.
- **Restore** is unchanged; it neither reads nor writes the marker. Sharing passes only the ZIP,
  never the marker (ADR-0012 §6).
- **Privacy text (#4).** It says that after the safe mode up to two full manual backups stay on
  the device until the user deletes them or a newer backup replaces them. It also names, with
  their number, any further copies the app cannot check (unjudged ZIPs) that stay on the device,
  and how the user deletes them. Until the exclusion of `backups/` from the iOS device backup
  ships (ADR-0012 follow-up, `NSURLIsExcludedFromBackupKey`; it blocks the first user build,
  section 5), these copies are also in the device and iCloud backup (ADR-0010); a build with the
  exclusion does not say so. It says that a kept older
  backup still holds what was finally deleted ("Endgültig löschen") after it was taken, and that
  restoring it brings that back (ADR-0026, "Residual risk – older copies").
- New texts go through i18n (ADR-0005) in #4 and in the follow-up of
  nordbriselabs/home-platform#355.

### 5. How later versions are bound to the rule (question 2)

- **Before the first published build.** The rule ships in M1, before any build leaves development
  (beta in April 2027). Every published version therefore writes the marker and keeps the marked
  folder, so neither an update nor a downgrade to a published version deletes it. Development
  builds from before the follow-ups may delete it; they hold only synthetic data. The follow-ups
  for sections 1–3 (judgement, cleanup, B8 with the marker) block the first build that reaches
  users' devices, the beta included, as in ADR-0028. So does the ADR-0012 follow-up that sets
  `NSURLIsExcludedFromBackupKey` on `backups/`, because this ADR keeps a second full copy of user
  data there (section 4 "Privacy text").
- **Permanent names and meaning.** `normal-mode.mark`, its meaning (section 1) and the keep rule
  (sections 2 and 3) join the permanent names of ADR-0012 §12 (amendment 7). A later version may
  keep more, never less: it never deletes the newest marked finished folder while no newer marked
  finished folder exists, except on the user's own delete, its cleanup never deletes the newest
  unmarked finished folder (only a verified new backup replaces it, in B8), and neither its cleanup
  nor its B8 in safe mode deletes or clears a folder whose marker cannot be judged, nor lets such a
  folder displace a marked or unmarked folder from its kept set. Every path that erases a
  manual-backup folder (its B8, the cleanup, the user's delete, "Delete all data", each folder by
  folder, so one refused folder never blocks the others) clears
  a folder it may delete and `removeDirectory` refuses by its regular `*.zip` and `*.partial`
  files, never more: a link or another refused entry is never followed or deleted, so the folder
  and that entry stay (sections 2 and 3). The user's delete never deletes or clears a folder the
  screen showed other than the one whose entry the user deletes, and a further copy's delete
  clears it only while it is still unjudged under the lock (section 4). A change to that needs a
  new ADR with a migration path, and the architect's compatibility review rejects any change to
  the deletion paths that breaks it.
- **Golden layouts.** One table-driven test fixes the kept set for named folder layouts (only
  marked, only unmarked, a newer unmarked next to an older marked, a newer marked next to an older
  unmarked (clock ahead), several of each, marked but cut short, unreadable marker, an unreadable
  marker on a newer folder next to an older intact marked folder (both kept, the marked one in
  `keepMarked`, the other in `keepUnjudged`), a linked `x.zip` next to a regular ZIP (the folder
  is unjudged: the cleanup and B8 in safe mode keep it and still delete the other folders they
  would delete; B8 in normal mode clears it: the regular ZIP is gone, `x.zip` stays and is
  reported, its target untouched), a `<ms>`-named link in `backups/manual/` next to real folders
  (skipped and reported; the other folders are judged and handled as without it; the link and its
  target stay untouched), a kept folder whose `*.partial` is a link (the cleanup reports it per
  entry, leaves it and its target untouched, removes the other `*.partial` files, still handles
  the other folders and does not end `failed` for it), unfinished) and runs both B8 in safe mode
  and the cleanup against it; the layouts with a refused entry also run B8 in normal mode. A
  follow-up case runs a sequence: an older marked and a newer unmarked folder, a restore of the
  marked backup in safe mode, then a normal-mode B8 – the unmarked folder is deleted (since
  2026-12-24 it stays: [ADR-0054](0054-keep-a-backup-made-from-other-data.md), addendum), and the
  safe-mode data it held is in `backups/safety/safety.zip` (or, when R8's B2 or B3 fail and the
  folder fallback is confirmed, in `data.damaged-<ms>/`). Like the golden backups
  of ADR-0012 §12, its cases only grow: a case is never removed or changed while the rule holds.
- **Older layouts.** A folder without the marker (all folders on development devices today) is
  unmarked: the cleanup keeps it exactly where it does today. Code from before this ADR, meeting a
  marked folder, ignores the marker: it judges only `*.zip` and deletes only `*.partial` inside a
  kept folder, and deletes whole folders.

### 6. Amendments

Each replaces or extends the quoted text of the accepted file (line numbers there). The rest stays.

1. **ADR-0012 §3 B8** (l. 159), "A manual backup then deletes the previous manual backup's
   folder": a manual backup then deletes the previous manual-backup folders as ADR-0034 §2 says;
   in safe mode it keeps the newest folder from normal mode.
2. **ADR-0012 §5** (l. 296–297), "manual-backup folders without a finished ZIP and all but the
   newest finished one": the manual-backup folders outside the kept sets of ADR-0034 §3.
3. **ADR-0012 §6** layout (l. 317), "the last verified manual backup, one folder per backup": the
   kept manual backups (ADR-0034), one folder per backup, with `normal-mode.mark` in those written
   in normal mode.
4. **ADR-0012 §6** (l. 328–329), "**Manual backup:** exactly one, … kept until the next one is
   verified or the user deletes it": at most two intact ones – the newest with `normal-mode.mark`
   and the newest without it (ADR-0034 §3), plus folders whose marker cannot be judged; each kept
   until a verified new backup replaces it under ADR-0034 §2 or the user deletes it (for a folder
   whose marker cannot be judged: until its `*.zip` and `*.partial` files are cleared under
   ADR-0034 §2 or §4).
5. **ADR-0020 §2** (l. 99–101), "it deletes 'manual-backup folders without a finished ZIP and all
   but the newest finished one' (ADR-0012 §5), so of the manual backups exactly one stays
   (ADR-0012 §6)": it deletes the manual-backup folders outside the kept sets of ADR-0034 §3, so of
   the manual backups at most two intact ones stay.
6. **ADR-0020 §3**, first bullet (l. 118–126), "which keeps the newest intact one and deletes the
   rest" and "the backup screen's delete (#61, archive numbering; now #4) removes every
   `backups/manual/<ms>/` folder, not only the one it shows, so no older backup outlives a
   delete … a second folder is a leftover, never a backup the user was shown": the cleanup keeps
   the kept sets of ADR-0034 §3; the screen's
   delete removes the folder of the backup it is shown for and every folder that is outside the
   kept sets of a judgement under the lock and was not shown, or, if that judgement throws, only
   the chosen folder (ADR-0034 §4). The delete's confirmation (l. 125, "Its confirmation says that
   the manual backup on this device is deleted") follows ADR-0034 §4. The same holds for the test
   named in ADR-0020 §5 (l. 200–201).
7. **ADR-0012 §12** (l. 501–502), "Every name in section 6 and the marker format": plus
   `normal-mode.mark`, its meaning and the keep rule of ADR-0034 §2, §3, which later versions may
   only widen (ADR-0034 §5).
8. **ADR-0012 §7** (l. 370–371), "For a backup or a restore it offers to delete the previous manual
   or safety backup, never for support data": with two kept manual backups, the offer names the
   unmarked one first, whatever the dates, and the marked one only as a second choice, with the
   warning of ADR-0034 §4 while the unmarked one is kept; an offer of the safety backup says that
   it holds the data from before the last restore, which may be stored nowhere else (ADR-0034
   §4). The rest of the sentence stays.
9. **ADR-0012 §3 B9** (l. 163–164), "Delete `backup-work/`. Any failure or cancel deletes the
   partial outputs; the data folder is only read": plus, a manual backup that does not end `done`
   deletes its `<ms>/` folder if it holds nothing but `normal-mode.mark` (an empty folder, as
   before); a folder that holds a ZIP stays for the leftover cleanup (ADR-0020 §2).
10. **ADR-0012 "Follow-up work outside M1"** (l. 571–573), "iOS: exclude `backups/`, …": the
    exclusion of `backups/` blocks the first build that reaches users' devices, the beta included
    (ADR-0034 §5); the rest of the item stays as it is. Likewise "Delete all data" (l. 576–577)
    removes the manual backups folder by folder, with the clearing fallback of ADR-0034 §2.

### 7. Compatibility and data integrity

- **Database, `device_local`, `change_log`, sync:** no change. No table, column, key or stored
  value is added. `last_backup_at` is still written only in normal mode.
- **Backup format and export:** no change. Format v1, the manifest and the archive stay as they
  are; the marker is never part of a ZIP and never shared. Older backups stay importable, newer
  ones are still rejected (ADR-0012 §2).
- **Files in app storage:** one new empty file per normal-mode manual-backup folder, inside the
  existing `backups/manual/<ms>/`. No new folder, no rename of an existing name. Folders written
  before it (development devices only) are read as unmarked and handled as today.
- **home-core public API:** no change. Everything lives in `apps/heimro/services/backup/`.
- **Failure path:** the marker is written before any snapshot, and a failure there deletes nothing.
  B8 and the cleanup judge every folder before they delete, and a judgement that fails deletes
  nothing. A folder whose marker cannot be judged is kept on its own and reported, and does not
  count in `keepMarked`, so it cannot cost the real marked folder its place. B8 deletes each old
  folder on its own, so one refused folder does not keep the others. So no failure or crash leaves
  fewer restorable backups than before; at worst a folder stays until a later cleanup.
- **Erasure:** while the folders can be read, every ZIP the app keeps is shown on the backup screen
  with a delete, the unjudged ones included (section 4); a foreign entry in one folder only makes
  that folder unjudged (section 1). The one exception is a `<ms>` entry whose own `kind` throws for
  a moment (a short `lstat` failure): it is skipped and not shown until the screen reads again.
  When the folders cannot be read as a whole, the screen says so and offers "Erneut versuchen"
  instead of an empty list. Because a refused whole-folder delete falls back to clearing (section
  2), only a ZIP whose removal throws can outlive a delete; the screen and the privacy text then
  say so. Uninstalling the app is named only as the last resort after "Erneut versuchen" failed,
  always with the warning that it also deletes all data in the app and the advice to share a
  backup or export the data first (section 4). A `*.zip` name that is a link, a directory or
  another type is not a file the app wrote; it stays and is reported, and its target is never
  touched.
- **Older copies of purged data:** the kept older normal-mode backup still holds the rows and
  files purged after it was taken; restoring it brings them back (ADR-0026, "Residual risk – older
  copies"; as ADR-0029 says for a kept `data.damaged-*` folder). This ADR keeps such a copy longer
  while the app is in safe mode; on iOS it is also in the device and iCloud backup (ADR-0010)
  until the exclusion of `backups/` from ADR-0012 ships, which blocks the first user build
  (section 5). The privacy text says so (section 4), and the user can delete it on the screen.
- **The user's choice holds:** the screen's delete re-judges under the lock but acts only on what
  its confirmation showed, so a marker that cannot be judged for a moment never costs the backup
  the user chose to keep.
- **Storage:** in safe mode, up to one more manual backup takes space. B5's space check already ran
  while the previous backup existed; the user can delete either one on the backup screen.
- **Clock:** "newest" is the largest `<ms>`, the clock at B1 (as today). Because the cleanup keeps
  the newest folder of each kind, a clock that ran ahead when the marked backup was taken no longer
  costs the later safe-mode backup: both stay until a verified new backup replaces one of them. In
  normal mode B8 deletes every other folder after verifying, as today. **Residual risk, accepted:**
  within one kind the order is still the clock's, as today. Two intact folders of one kind exist
  only after a verified backup whose B8 could not delete the other; the cleanup then keeps the
  larger `<ms>`, as it does today. And the dates the screen shows follow `<ms>`, so after a clock
  ahead it may call the backup with the newer data the older one; it still deletes nothing.
- **Tests that prove it** (follow-ups): the golden layouts of section 5; B8 in safe mode keeps the
  newest marked folder and deletes older marked and every unmarked folder; B8 in normal mode
  deletes every other folder; a failed marker write fails the backup with `snapshot-failed` `B2`
  and deletes no previous folder; a backup that fails after the marker removes a folder holding
  only the marker; a marker whose `kind` throws keeps its folder; **an unjudged marker never
  displaces the marked backup**: with an intact marked folder at a smaller `<ms>` and a folder
  whose marker `kind` throws at a larger `<ms>`, both the cleanup and B8 in safe mode keep both
  folders, `keepMarked` holds the marked one, and the unjudged folder is reported once; **an
  unjudged folder is cleared, not followed**: with an unjudged folder that holds a ZIP and a
  linked `normal-mode.mark`, the delete of its own entry on the backup screen and B8 in normal
  mode each remove the ZIP, leave the marker entry and the folder
  in place and report them, and touch nothing outside the folder (the link's target included); the
  same with a second `*.zip` that is a link and one that is a directory: each stays and is
  reported, and the link's target is untouched; **a foreign link clears by refusal**: a marked
  folder with a link under another name, deleted by B8 in normal mode or by the user's delete,
  loses its ZIP, and the link and the folder stay and are reported; **the user's choice holds**: a
  marked and an unmarked backup are shown, the marker `kind` of the one the user keeps throws only
  during the delete of the other, and the delete leaves the kept folder and its ZIP intact; **a
  shown backup's delete leaves further copies**: with a shown backup and a further copy, deleting
  the backup leaves the further copy's ZIP intact; **a linked ZIP stays per folder**: a folder with
  a linked `x.zip` is unjudged, the judgement does not throw, and the other folders are judged and
  shown; **the screen says when it cannot read**: a `list` of `backups/manual/` that throws shows
  the error with "Erneut versuchen" and no list and no delete; **a delete under an unreadable
  judgement**: if the judgement under the lock throws, the delete removes only the chosen backup's
  folder (cleared on refusal), no leftover and no further copy; **the further copy's delete
  re-checks**: an unjudged entry whose folder is judged marked or unmarked under the lock is not
  cleared, and neither is one whose judgement under the lock throws; in both cases the screen
  reloads; **a linked `<ms>` entry is skipped**: next to real folders, a `<ms>`-named link in
  `backups/manual/` does not make the judgement or B8 throw, the other folders are judged, shown
  and handled, it is reported, and the link and its target stay untouched; **the cleanup clears a
  refused leftover**: a judged folder outside the kept sets with a ZIP and a foreign link under
  another name loses its ZIP in the cleanup, and the link and the folder stay and are reported;
  **a further copy needs a ZIP**: an unjudged folder that holds only a `*.partial` is not shown;
  **B8 tries every folder**: with one old folder whose delete throws, B8 still deletes the other
  old folders it would delete, reports `previous-backup` with code `error` once, and ends `done`;
  **the cleanup tries every folder**: with one folder it deletes that is refused, it still deletes
  the others and reports the refused one; **a linked `*.partial` fails nothing**: in a kept
  folder, a `*.partial` whose `kind` throws is reported and left, its target untouched, the other
  `*.partial` files and folders are still handled, and the cleanup does not end `failed`; **a
  restore of the marked backup, then a normal-mode B8**: with an older marked and a newer
  unmarked folder, a restore of the marked backup in safe mode and a following normal-mode manual
  backup delete the unmarked folder (since 2026-12-24 it stays:
  [ADR-0054](0054-keep-a-backup-made-from-other-data.md), addendum), and its data is in `safety.zip` (or `data.damaged-<ms>/`
  after a confirmed folder fallback); a judgement that throws in B8 deletes nothing; the
  cleanup on a layout without any marker keeps exactly what it keeps today; the cleanup, at start
  and at B1, keeps a safe-mode folder next to a marked folder with a larger `<ms>`; the cleanup
  never deletes a folder that `keepNewest(all folders)` keeps; the nordbriselabs/home-platform#355
  lookup never names the kept marked folder as replaced; the screen's delete never removes the
  other shown backup; the storage-full offer names the unmarked backup before the marked one.

## Alternatives

- **Compare the manifest's `schema_version` with `APP_SCHEMA_VERSION`** (the proposal on #55) – it
  misses a different migration history at an equal or lower version, and after a failed migration
  both the old and the new backup are below the app's version, so it cannot tell them apart. The
  cleanup would also have to read and parse the manifest of every ZIP on every start.
- **A field in the manifest** – changes format v1, which is permanent, for a fact that only matters
  to the device that wrote it; the field would travel in every shared file, and the cleanup would
  have to read manifests.
- **A negative marker on safe-mode backups** – a missing marker (a bug, a crash, an older writer)
  would then make a safe-mode backup look restorable, and the cleanup would delete the backup it
  is meant to protect. The positive marker fails towards keeping.
- **The safe-mode reason decides** (keep only for `database-newer-than-app`,
  `migration-history-mismatch`, `migration-failed`) – the reasons and codes grow over time, an
  `unexpected` reason is unknown, and a wrong guess loses the backup. Keeping in every safe mode
  costs storage only.
- **A full restore check (R1–R6) of the new backup in safe mode** – roughly doubles the time and
  needs staging space, and still cannot predict a migration that fails on the data.
- **Encode the kind in the folder name** (e.g. a suffix) – renames a permanent name of ADR-0012
  §6, and code from before it treats unknown names as not the app's and would never clean them up.
- **Keep every safe-mode backup, or delete nothing in safe mode** – storage grows with every
  attempt, and the cleanup would still need a rule to tell the folders apart.
- **The cleanup keeps `keepNewest(all folders) ∪ keepMarked`** (this ADR's first draft) – simpler
  by one set, but if the clock ran ahead when the marked backup was taken, both sets are just that
  backup, and the cleanup (also at B1, before the next backup is verified) deletes the later
  safe-mode backup that was just verified. If the next attempt then fails, the only backup with the
  newest data is gone – a deletion path that does not exist today, where B8 leaves the safe-mode
  backup alone. Keeping the newest of each kind closes it at the cost of no extra intact backup.
- **A folder whose marker cannot be judged counts as marked** (this ADR's second draft) – it then
  competes in `keepNewest` with the real marked folder: with a marked folder at a smaller `<ms>`
  and an unjudged one at a larger `<ms>`, `keepMarked` holds only the unjudged one, and the
  cleanup and B8 in safe mode delete the real marked backup. Counting it as unmarked fails the
  same way against the safe-mode backup. Keeping it on its own costs at most the storage of a
  folder that should not exist until the user or a normal-mode backup clears it, and the report
  makes it visible.
- **A `kind` that throws on the marker or on a `*.zip` makes the whole judgement throw** (today's
  behaviour for a `*.zip`) – then, while such an entry exists, no cleanup and no safe-mode B8 would
  delete anything at all, every safe-mode backup would end with the `previous-backup` warning, and
  the backup screen would list nothing, so no ZIP could be erased. One foreign entry would stop
  the whole rule. Catching both reads per folder confines it to its folder, which becomes unjudged.
- **A shown backup's delete also clears the further copies** (this ADR's fourth draft) – a short
  `lstat` failure can make the user's other real backup appear as a further copy, so deleting one
  backup could erase the last restorable one. Each further copy stays visible with its own delete,
  so erasure stays complete without it.
- **Hide an unjudged folder from the screen and leave it to the delete of whole folders** (this
  ADR's third draft) – `removeDirectory` refuses a tree with a link or another entry type before
  deleting anything, so neither B8 nor the user's delete could remove it: a full copy of personal
  data would stay unseen until the app is uninstalled, against the user's right to erase it and
  the privacy text. Clearing its regular files and showing it closes that.
- **A normal-mode B8 also keeps the newest unmarked folder, or asks before deleting it** (after
  the user restored the older marked backup in safe mode, that folder holds newer changes) – the
  changes are already kept in the restore's safety backup or in `data.damaged-<ms>/` (section 2),
  which the user sees on the backup screen and was told about in the restore's confirmation.
  Keeping the unmarked folder would leave a second full copy of personal data, purged rows
  included, on the device after every safe mode until the user deletes it by hand, and the
  cleanup would need a rule for when it may go. A confirmation before every normal-mode backup
  that follows a safe mode would ask about a copy the device already holds, in the common case
  (an app update that fixed the start) about data older than the live data. Neither protects more
  than the safety backup does: it is lost only by a further restore, whose own confirmation names
  it and offers to share it, or by the user's own delete, on the backup screen or through the
  storage-full offer, whose texts say that it holds the data from before the last restore
  (section 4). The one case the safety backup does not cover, the folder fallback, is a residual
  risk ("Consequences").
- **A guardrail in `scripts/guard/` that pins the keep rule** – heavier than a test, and the tests
  plus the architect's compatibility review already catch a change to the deletion paths.

## Consequences

- In safe mode, a manual backup no longer removes the last backup from normal mode, so the way back
  through an older restorable backup survives even when this version cannot restore the new one.
- ADR-0012 §6's "exactly one manual backup" becomes "at most two"; the backup screen (#4) shows
  up to two and deletes them one by one.
- The confirmation of nordbriselabs/home-platform#355 asks less often: only when the new backup
  would delete a backup that may be finished.
- Up to one more backup takes storage while the app is in safe mode or until the next normal-mode
  backup; on iOS it is also part of the device and iCloud backup, as the manual backup already is
  (ADR-0010), until the ADR-0012 follow-up excludes `backups/` from it, which blocks the first user
  build (section 5). The privacy text (#4) says so (section 4).
- **Residual risk, accepted: restore of the marked backup after a folder fallback.** If the user
  restores the kept marked backup in safe mode and R8 cannot back up the live data (B2 or B3 fail
  for a reason other than storage or a B3 timeout), the user confirms the folder fallback and the
  newer data stays only as `data.damaged-<ms>/`, which v1 cannot restore (ADR-0012 §6). The
  unmarked safe-mode backup is then the only restorable copy of that data, and the next
  normal-mode manual backup deletes it without asking (section 2). **Closed since 2026-12-24:** it
  stays (addendum at the end). It is rare: R8's B2 and B3 run
  on the same unchanged database that the safe-mode backup's B2 and B3 just passed, so it needs a
  transient failure, and the folder fallback asks a second time first. A rule that keeps the
  unmarked folder while a `data.damaged-*` folder exists was not taken: it would tie the manual
  backups' keep rule to a second folder kind and keep a further full copy of personal data until
  the user deletes the damaged folder by hand. The folder stays and is listed with its size on the
  backup screen, so a later version can still repair it.
- iOS: the exclusion of `backups/` from the device backup, which ADR-0012 listed under "Follow-up
  work outside M1", now blocks the first build that reaches users' devices, the beta included
  (section 5, amendment 10).
- Readers of ADR-0012 §3, §5, §6, §7, §12 and ADR-0020 §2, §3, §5 have to read this ADR as well
  until the founder marks them amended.
- Re-examine when a third kind of manual backup appears, when the clock-ahead risk is seen in
  practice, or when the app gets a way to check restorability cheaply (then a new ADR may narrow
  the marker's meaning, never drop the folder it protects).

## Addendum 2026-12-31: the unmarked backup stays after a restore (#525)

Records what [ADR-0054](0054-keep-a-backup-made-from-other-data.md) (addendum of #402, points 1 and 3) changed on
2026-12-24. Where this ADR says that the next normal-mode backup deletes the unmarked folder after a restore of the
marked one (section 2, section 5 "Golden layouts", section 7 "Tests", "Alternatives", "Consequences"), ADR-0054 holds.

A manual backup deletes only a folder that it confirmed as made from the database that is open now. A restore gives the
database a number, so the unmarked backup counts as made from other data and stays until the user deletes it. ADR-0054
names the exception: the number is lost after a power loss (remaining risk 3). Without a restore in between, a
normal-mode backup still replaces the unmarked folder, if every condition of ADR-0054 holds.
