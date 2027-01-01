# ADR-0048: Keep a manual backup that holds files missing now

- **Status:** Proposed
- **Date:** 2026-12-22
- **Scope:** heimro (backup steps, manual-backup folders, leftover cleanup, backup screen, restore)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends:** [ADR-0012](0012-backup-format-and-restore.md) §3 B8, §4 R8, §5 (leftover cleanup), §6,
  §7, §12; [ADR-0013](0013-backup-check-failure-mapping.md) §6 (folder fallback);
  [ADR-0020](0020-archive-failed-for-read-back-b8.md) §1, §2; and
  [ADR-0034](0034-safe-mode-backup-keeps-the-last-normal-mode-backup.md) §2–§5, as listed in
  section 6. None of them is edited; marking them "amended by ADR-0048" is a founder edit.
- **Related:** #314 (this ADR and its implementation), #290 (list of kept backups), #313,
  [ADR-0035](0035-durable-stored-file-before-its-row.md) §2 (`syncToStorage`)

## Context

If a photo or document is gone from `data/files/`, a backup lists it in `missing_files`, ends `done`
and then deletes the previous manual backup (ADR-0012 B4, B8), which may hold the last copy. The
screen shows the count only afterwards. A crash after B8's rename has the same effect: the next
leftover cleanup keeps only the newest intact backup of each kind (`keepNewest`). In safe mode, only
the newest backup from normal mode is safe today (ADR-0034 §2).

What a previous backup holds can be read cheaply: its `manifest.json` is the first entry, stored, at
most 16 MiB, and lists every file under `entries`. No build has been published yet.

## Decision

Before a backup that misses files gets its final name, the app protects every manual backup that
holds one of those files, or might, with a file `keep.mark`. The app never deletes a protected backup
on its own; only the user does.

"Protected" always means `keep.mark`. "Marked" keeps its meaning from ADR-0034: a backup from normal
mode, with `normal-mode.mark`. A backup can be both.

### 1. Which backups are protected

The check runs in `runBackupSteps`, so for a manual backup in normal and in safe mode and for the
safety backup of a restore (R8). It runs after B8's read-back passed and before the rename, and only
if `snapshot.missingFiles` is not empty. It judges the `<ms>` folders in `backups/manual/`
(`judgeManualBackupFolders`), except the new backup's own, and skips those where an entry of any type
already sits at `keep.mark` (section 2):

| Folder                                                           | Action                                                                   |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------ |
| intact ZIP, manifest readable, also with a newer schema          | protected if an entry `files/<path>` exists for one of the missing paths |
| intact ZIP, manifest unreadable, invalid or in an unknown format | protected                                                                |
| ZIP whose end cannot be read                                     | protected                                                                |
| unjudged, with an entry named `*.zip`                            | protected                                                                |
| ZIP cut short, or no `*.zip`                                     | not protected; handled as today, since the app cannot restore it         |

- The test uses the files the old backup **has**, not its `missing_files`: a file added after it is
  in neither list.
- **Reading the manifest:** `readBackupManifestBytes`, then `readBackupManifest`. In safe mode with a
  database newer than the app, the app's own backups give `backup-newer` there. The manifest is then
  read again with `readBackupManifestAtSchemaVersion`, at the `schemaVersion` that the `backup-newer`
  result names; only if that fails too is the backup protected. It is the old backup's own version,
  not the snapshot's, because the two can differ and the file list does not depend on it. The
  function's comment "Only for B8, never for a picked file" changes with the implementation: it may
  also list the files of a backup on the device, never decide on a restore.
- **Folder fallback:** if R8 writes no safety backup (ADR-0013 §6), there is no list of missing files.
  After the second confirmation and before R9, the restore then protects every folder of the table
  that has a `*.zip`, except one cut short, without reading a manifest.

### 2. The marker

- `backups/manual/<ms>/keep.mark` is an empty regular file, written like `normal-mode.mark`. Its
  existence is the whole signal. It is never removed on its own, only with its folder.
- A folder is **protected** if it has an entry named `*.zip` and `keep.mark` is not confirmed missing.
  A failing check, a link or a folder at that name also protects: in doubt, keep. A failing check is
  reported, and does not make the folder unjudged.
- Protected folders form a fourth kept set, `keepProtected`. They take no part in the other three, so
  they never push another backup out. Neither B8 (in any mode, complete or incomplete) nor the
  cleanup deletes or clears them; the cleanup only removes their `*.partial` files. Everything else
  follows ADR-0034, so `foldersReplacedInSafeMode` and B8 in normal mode leave them out.
- A marked backup that becomes protected leaves `keepMarked`. Whatever ADR-0034 §4 ties to the marked
  backup (its label, the warning before its delete) therefore depends on `normal-mode.mark` itself,
  in `keepProtected` too.

### 3. Order, failures and crashes

1. Read all manifests. A cancel is honoured one last time after this.
2. Write every `keep.mark` and confirm each with `kind` = `file`. Then rename the new ZIP, without a
   pause in between.
3. Delete the previous backups as today, except the protected ones: those found or made protected in
   steps 1 and 2, which are handed over, and any the new judgement finds.

- **Failures:** if the judgement throws, or a `keep.mark` cannot be checked, written or confirmed, the
  backup fails before the rename as `archive-failed`, step `B8`, reason `error`; full storage while
  writing one too. No previous backup is deleted. In R8 and in the folder fallback, the restore stops
  with a retry before R9.
- **`<ms>` entries that cannot be judged:** a link or special entry (`EntryTypeRefusedError`) is
  foreign and is skipped. Any other error may hide a real backup, so it fails the backup as above.
  Today `judgeManualBackupFolders` skips and reports both, so it has to tell the caller which it was.
- **A failure that stays** would block every incomplete backup and every such restore. The failure
  therefore says, in memory only, that protecting failed, and the `<ms>` of the folder if there is
  one. The screen offers "Erneut versuchen" and sharing every intact backup, as the ways out of
  ADR-0012 §9 do. If the folder is shown in the list (#290), it also offers to delete that backup,
  after the warning of section 5; the next try then no longer needs it. If it cannot be shown, the
  screen asks the user to close and reopen the app, then to contact support.
- **Crashes:** before the rename, the old backups are as they were, some perhaps protected. After it,
  every `keep.mark` is in place, so the cleanup at the next start keeps them.
- A `keep.mark` stays if the new backup then fails or the restore is cancelled. That is right: the
  files are missing, whatever became of that run.
- **Power loss:** without `fsync`, nothing guarantees that a `keep.mark` reaches storage before the
  rename. This is the residual risk ADR-0012 §5 already accepts. `syncToStorage` (ADR-0035 §2) can
  close it, but is not on `main` yet (#159).

### 4. Several incomplete backups and full storage

- An incomplete backup without a file that is missing now is replaced as today. If the same photo
  stays missing, one protected backup (two if a normal-mode and a safe-mode backup both held it) stays
  next to those ADR-0034 keeps, however many follow, also with a database newer than the app.
- A folder is newly protected only if a file was lost after it was written, if it cannot be checked,
  or by the folder fallback. So storage grows with each such event, not with each backup.
- A later complete backup does not delete protected ones. A file also leaves the missing list when an
  older backup is restored, so "nothing is missing" does not prove that the user gave the file up.
- With full storage the new backup fails with `insufficient-storage` as today, and nothing is deleted.
  An offer to delete a backup names protected ones last, after those of ADR-0034 §4, with the
  warnings of section 5.

### 5. What the user sees

- **After a backup with missing files**, the screen says how many are missing. If protected backups
  exist, it also names the newest one's date, says that it stays on the device because it may hold
  missing files and that Heimro does not delete it on its own, and offers to share it if its ZIP is
  intact. With more than one it says how many. If none exists, it does not claim that one was kept.
  The backup's result carries these folders, taken from step 2 of section 3.
- **List of kept backups (#290):** shows `keepProtected` with share, restore and delete and the reason
  why it stays; an unjudged one appears as a further copy. The delete confirmation warns that it may
  be the last copy of missing files. If the backup is also marked, both this warning and that of
  ADR-0034 §4 appear. The user's delete works as in ADR-0034 §4 and never touches another shown backup.
- **Privacy text:** protected backups are further full copies of personal data, including entries
  deleted for good later, and stay until the user deletes them.
- **Restore** neither reads nor removes `keep.mark` in the backup it restores. The confirmation before
  it replaces `safety.zip` (ADR-0012 §6) adds that this backup may hold files missing on the device
  now; it gives no number, since only R8 finds out.
- **Texts in `i18n/de.ts`** that promise a replacement or deletion and become wrong or too absolute:
  `backup.replaces`, `backup.created.waitForArrival`; in `safeMode.message`: `databaseNewerThanApp`,
  `migrationHistoryMismatch`, `migrationFailed`, `snapshotFailed`, `unexpected`; and
  `safeModeBackupConfirmation` (`message`, `afterShare`). That confirmation comes before B4, so it can
  only say that a backup is replaced unless it may hold missing files.

#290 must ship before or together with the first build that reaches users, or they could not delete a
protected backup.

### 6. Amendments and compatibility

- **ADR-0012 §3 B8, ADR-0034 §2:** B8 protects before the rename and never deletes or clears a
  protected folder, also in normal mode.
- **ADR-0012 §4 R8, ADR-0013 §6:** the safety backup and the folder fallback protect manual backups
  before R9; a failure there stops the restore.
- **ADR-0020 §1:** "B8 writes nothing" no longer holds: it may write empty `keep.mark` files. "No
  storage code" stays: full storage while writing one is `archive-failed` with `error`. The list of
  failures gains those of section 3.
- **ADR-0020 §2:** the last check for a cancel moves from directly before the rename to directly
  before the first `keep.mark`.
- **ADR-0012 §5 and §6, ADR-0034 §3:** the kept sets gain `keepProtected`. "At most two intact manual
  backups" applies to the unprotected ones.
- **ADR-0012 §7, ADR-0034 §4:** the order of the offer, the list and the texts (sections 4 and 5).
- **ADR-0012 §12, ADR-0034 §5:** `keep.mark`, its meaning and the rule of section 2 are permanent. A
  later version may keep more, never less.
- **Ports:** R8 uses `BackupStepFiles`, which has no `createEmptyFile` today; it moves there from
  `ManualBackupFiles`. Both backups also need a way to read an old backup's manifest.
- **Backups already on devices** have no `keep.mark` and are treated as today until a backup misses
  files; then they are checked like any other. Only development builds exist, and their code ignores
  the file, so this must ship before the first published build.
- The ZIP, the manifest, the database and the public API of home-core do not change.

### 7. Tests for the implementation

Each file with changed logic reaches at least 80 % line and branch coverage. The golden layouts of
ADR-0034 §5 stay unchanged; new ones are added.

- **Protecting,** in normal mode, in safe mode and in R8: the file is newly missing and in the old
  backup (kept); it was already missing there (replaced); it was added after the old backup
  (replaced); nothing is missing (no manifest read, no `keep.mark`, everything as today); each row of
  section 1; the folder fallback, confirmed and declined.
- **Sequences:** the same file missing in three backups (two folders stay); the same in safe mode with
  a database newer than the app, also when the old backup's schema version differs from the snapshot's
  (no growth); a second file lost later (three stay); then a complete backup in either mode (protected
  ones stay); an older backup restored, with a safety backup and with the folder fallback, then a
  complete backup (a newer protected one stays).
- **Failures:** a cancel before the first `keep.mark` (none written); each failure of section 3, full
  storage while writing included (`archive-failed`, no previous backup deleted, in a restore before
  R9); a `keep.mark` that is not there after writing; one that B8's new judgement no longer finds (the
  folder still stays); a `<ms>` link does not block, an unreadable `<ms>` entry does; deleting the
  affected backup lets the next try pass; the rename fails (`keep.mark` stays); a crash after each
  `keep.mark` and after the rename, each followed by the cleanup.
- **Judgement:** `keep.mark` as file, folder, link and with a failing check; without a `*.zip`; next to
  a marked, an unmarked and an unjudged folder, each through the cleanup and B8 in both modes; the
  user's delete of a protected folder and of another one.
- **Screen:** none, one and several protected backups; a backup that is marked and protected (label
  and both warnings); sharing the old one, also when its ZIP is not intact; texts through i18n.

## Alternatives

- **Ask before deleting** – the number is known only once the backup runs, the user may have left the
  screen by then, and a wrong tap would lose the photo. Keeping needs no answer.
- **Keep every previous backup while files are missing** – safe, but one lost photo would then add a
  full copy with every backup.
- **Mark the new backup as incomplete instead** – the cleanup would then have to work out which older
  backups it must not replace, by dates that a wrong clock can turn around, and a later complete
  backup would still delete them.
- **Drop the protected backup after a complete one** – frees storage without the user, but loses the
  photo if the row vanished through a restore of older data.

## Consequences

- A backup that misses files no longer costs the last copy in another manual backup, across app
  crashes, both modes, restores and later runs. The power-loss risk of section 3 and the cases under
  "Not covered" remain.
- Protected backups use storage until the user deletes them, even when the photo is back or given up.
  The folder fallback protects without checking, so it can keep a copy that holds nothing special.
- An incomplete backup reads the start of each old ZIP and can now fail on a `keep.mark`.
- **Not covered:** a file that is there but damaged counts as present. The previous safety backup is
  still replaced by the next restore, after its confirmation names it and offers to share it.
- Re-examine if users report many protected backups, or when files can be fetched back from an old
  backup. Once `syncToStorage` is on `main` and accepts files in `backups/`, sync each `keep.mark`
  before the rename.

## Addendum 2027-01-01: the order of the offer when storage is full (#291)

Section 4 and [ADR-0034](0034-safe-mode-backup-keeps-the-last-normal-mode-backup.md) §4 say which backup the app offers
to delete first. Within the manual backups that are not protected, two rules now come before "the unmarked one first,
whatever the dates":

1. **One that may hold the last copy of a missing file comes after those that do not,** marked or not. A file can go
   missing after the last backup, and then no backup has a `keep.mark` for it yet (#692).
2. **One that was read and provably does not end intact comes before the intact ones,** marked or not. The app cannot
   restore it, and the mark never says that the ZIP was checked (ADR-0054, addendum of #402, remaining risk 5).

The protected ones stay last, after the safety backups, and the two rules order them among themselves too. A backup whose
delete failed counts as protected if its question warned of missing files or other data: its `keep.mark` may be gone while
the ZIP is still there. A backup that cannot be read right now is not offered, nor is one next to a
`*.partial` that may be a finished backup (ADR-0054, addendum point 5; added for a damaged one with #719, for an intact one
with #741, since a delete takes both files), and the offer never names one that the app
cannot read as the one that stays. This changes only the order of an offer; what the app keeps on its own stays as decided.
