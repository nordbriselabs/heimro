# ADR-0048: Keep a manual backup that holds files missing now

- **Status:** Proposed
- **Date:** 2026-12-22
- **Scope:** heimro (backup steps, manual-backup folders, leftover cleanup, backup screen)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends:** [ADR-0012](0012-backup-format-and-restore.md) §3 B8, §5 (leftover cleanup), §6, §7, §12
  and [ADR-0034](0034-safe-mode-backup-keeps-the-last-normal-mode-backup.md) §2–§5, as listed in
  section 6. Neither file is edited; marking them "amended by ADR-0048" is a founder edit.
- **Related:** #314 (this ADR and its implementation), #290 (list of kept backups), #313

## Context

If a photo or document is gone from `data/files/`, a backup lists it in `missing_files`, ends `done`
and then deletes the previous manual backup (ADR-0012 B4, B8), which may hold the last copy. The
screen shows the count only afterwards. A crash after B8's rename has the same effect: the next
leftover cleanup keeps only the newest intact backup of each kind (`keepNewest`). In safe mode, only
the newest backup from normal mode is safe today (ADR-0034 §2).

What a previous backup holds can be read cheaply: its `manifest.json` is the first entry, stored, at
most 16 MiB, and lists every file under `entries`. No build has been published yet.

## Decision

Before a backup that misses files gets its final name, the app marks every manual backup that holds
one of those files, or might. The app never deletes a marked backup on its own; only the user does.

### 1. Which backups are marked

The check runs in `runBackupSteps`, so for a manual backup in normal and in safe mode and for the
safety backup of a restore (R8). It runs after B8's read-back passed and before the rename, and only
if `snapshot.missingFiles` is not empty. It judges the `<ms>` folders in `backups/manual/`
(`judgeManualBackupFolders`), except the new backup's own, and skips those where an entry of any type
already sits at `keep.mark` (section 2):

| Folder                                                     | Action                                                                |
| ---------------------------------------------------------- | --------------------------------------------------------------------- |
| intact ZIP, manifest readable                              | marked if an entry `files/<path>` exists for one of the missing paths |
| intact ZIP, manifest unreadable, refused or from newer app | marked                                                                |
| ZIP whose end cannot be read                               | marked                                                                |
| unjudged, with an entry named `*.zip`                      | marked                                                                |
| ZIP cut short, or no `*.zip`                               | not marked; handled as today, since the app cannot restore it         |

The manifest is read with `readBackupManifestBytes` and `readBackupManifest`. The test uses the files
the old backup **has**, not its `missing_files`: a file added after it is in neither list.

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

### 3. Order, failures and crashes

1. Read all manifests. A cancel is honoured one last time after this.
2. Write every marker, then rename the new ZIP, without a pause in between.
3. Delete the previous backups that are not protected, as today.

- If the judgement throws, a marker cannot be written, or the kind of a `<ms>` entry or of a
  `keep.mark` cannot be read, the backup fails before the rename as `archive-failed`, step `B8`,
  reason `error`. No previous backup is deleted, and the user can retry. A `<ms>` entry refused for
  its type (a link) is foreign and is skipped, as today; it must not block every backup. In R8 the
  restore stops with a retry before R9.
- A crash before the rename leaves the old backups as they were, some perhaps marked. A crash after it
  finds every marker in place, so the cleanup at the next start keeps them.
- A marker stays if the new backup then fails or the restore is cancelled. That is right: the files
  are missing, whatever became of that run.
- **Power loss:** expo-file-system has no `fsync`, so nothing guarantees that a marker reaches storage
  before the rename. This is the residual risk ADR-0012 §5 already accepts.

### 4. Several incomplete backups and full storage

- An incomplete backup without a file that is missing now is replaced as today. If the same photo stays
  missing, one marked backup (two if a normal-mode and a safe-mode backup both held it) stays next to
  those ADR-0034 keeps, however many follow.
- A folder is newly marked only if a file was lost after it was written, or if it cannot be checked.
  So storage grows with each such loss, not with each backup.
- A later complete backup does not delete marked ones. A file also leaves the missing list when an older
  backup is restored, so "nothing is missing" does not prove that the user gave the file up.
- With full storage the new backup fails with `insufficient-storage` as today, and nothing is deleted.
  An offer to delete a backup names marked ones last, after those of ADR-0034 §4, and says that they
  may hold the last copy of missing files.

### 5. What the user sees

- **After a backup with missing files**, the screen says how many are missing. If protected backups
  exist, it also names the newest one's date, says that it stays on the device because it may hold
  missing files and that Heimro does not delete it on its own, and offers to share it if its ZIP is
  intact. With more than one it says how many. If none exists, it does not claim that one was kept.
  The backup's result carries these folders, taken from the judgement before the rename.
- **The safe-mode confirmation** comes before B4 and may still say that a backup will be replaced which is
  then kept. That errs on the safe side; the result screen says what is true.
- **List of kept backups (#290):** shows `keepProtected` with share, restore and delete and the reason
  why it stays; an unjudged one appears as a further copy. The delete confirmation says that it may be
  the last copy. The user's delete works as in ADR-0034 §4 and never touches another shown backup.
- **Privacy text:** marked backups are further full copies of personal data, including entries deleted
  for good later, and stay until the user deletes them.
- **Restore** neither reads nor removes the marker. After restoring a marked backup it is still there.

#290 must therefore ship before or together with the first build that reaches users, or they could
not delete a marked backup.

### 6. Amendments and compatibility

- **ADR-0012 §3 B8, ADR-0034 §2:** B8 marks before the rename and never deletes or clears a protected
  folder, also in normal mode.
- **ADR-0012 §5 and §6, ADR-0034 §3:** the kept sets gain `keepProtected`. "At most two intact manual
  backups" applies to the unprotected ones.
- **ADR-0012 §7, ADR-0034 §4:** the order of the offer, the list and the texts (sections 4 and 5).
- **ADR-0012 §12, ADR-0034 §5:** `keep.mark`, its meaning and the rule of section 2 are permanent. A later
  version may keep more, never less.
- **Backups already on devices** have no marker and are treated as today until a backup misses files;
  then they are checked like any other. Only development builds exist, and their code ignores the
  marker, so this must ship before the first published build.
- The ZIP, the manifest, the database and the public API of home-core do not change.

### 7. Tests for the implementation

Each file with changed logic reaches at least 80 % line and branch coverage. The golden layouts of
ADR-0034 §5 stay unchanged; new ones are added.

- **Marking,** in normal mode, in safe mode and in R8: the file is newly missing and in the old backup
  (kept); it was already missing there (replaced); it was added after the old backup (replaced);
  nothing is missing (no manifest read, no marker, everything as today); each row of section 1.
- **Sequences:** the same file missing in three backups (two folders stay); a second file lost later
  (three stay); then a complete backup in either mode (marked ones stay); an older backup restored,
  then a complete backup (a newer marked one stays).
- **Failures:** a cancel before the marking (no marker); the judgement, the kind of a `<ms>` entry or of
  a `keep.mark`, or a marker write fails (`archive-failed`, no previous backup deleted, in R8 before
  R9); a `<ms>` link does not block; the rename fails (marker stays); a crash after each marker and
  after the rename, each followed by the cleanup; full storage (no previous backup deleted).
- **Judgement:** `keep.mark` as file, folder, link and with a failing check; without a `*.zip`; next to a
  marked, an unmarked and an unjudged folder, each through the cleanup and B8 in both modes; the user's
  delete of a protected folder and of another one.
- **Screen:** none, one and several protected backups; sharing the old one, also when its ZIP is not
  intact; texts through i18n.

## Alternatives

- **Ask before deleting** – the number is known only once the backup runs, the user may have left the
  screen by then, and a wrong tap would lose the photo. Keeping needs no answer.
- **Keep every previous backup while files are missing** – safe, but one lost photo would then add a
  full copy with every backup.
- **Mark the new backup as incomplete instead** – the cleanup would then have to work out which older
  backups it must not replace, by dates that a wrong clock can turn around, and a later complete
  backup would still delete them.
- **Drop the marked backup after a complete one** – frees storage without the user, but loses the photo
  if the row vanished through a restore of older data.

## Consequences

- A backup that misses files no longer costs the last copy in another manual backup, across app
  crashes, both modes and later runs. Only the power-loss risk of section 3 remains.
- Marked backups use storage until the user deletes them, even when the photo is back or given up.
- An incomplete backup reads the start of each old ZIP and can now fail on a marker.
- **Not covered:** a file that is there but damaged counts as present. The previous safety backup is
  still replaced by the next restore, after its confirmation names it and offers to share it (ADR-0012
  §6). A restore through the folder fallback (ADR-0029) has no list of missing files, so it marks
  nothing.
- Re-examine if users report many marked backups, or when files can be fetched back from an old backup.
