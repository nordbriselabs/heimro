# ADR-0020: Error code of the backup read-back B8, and failures after the rename

- **Status:** Accepted
- **Date:** 2026-12-01
- **Scope:** wallory (error code of B8 and the steps after its rename), with ADR-0012 §3 and the
  error table of ADR-0012 §9, and the safety backup in a restore (ADR-0013 §6)
- **Decided by:** architect (agent), 2026-12-01, after review by pr-reviewer, security-reviewer
- **Founder gate:** yes – amends the decided ADR-0017 §1–§3, which allows `step` `B5`–`B7` only
  and names extending it to `B8` as a change of its decision that needs a new ADR; the decided
  ADR-0012 §3 (B8, B9): a failure after B8's rename no longer counts as a failure of the backup;
  and the decided ADR-0013 §6 point 4: a failure of the safety backup after B8's rename no longer
  stops the restore
- **Amends:** ADR-0017 §1 (l. 40–51), §2 (l. 62–63, l. 68–69) and §3.1 (its new row for
  ADR-0012 §9); ADR-0012 §3, B8 (l. 157–162) and B9 (l. 163–164); ADR-0013 §6 point 4
  (l. 228–230) (section 4 below)
- **Related:** #220 (B8, founder decision of 2026-11-30 on the question of 2026-11-29: the
  recommendations, option (A) and "only a warning"); #161 (question of 2026-11-29, split into
  #219, #220, #221); #221 (backup service B1–B9); #61 (backup screen); ADR-0013 §5; ADR-0019 §2

## Context

B8 of a backup (ADR-0012 §3) reads the just-written `<name>.zip.partial` back with the restore
reader: `readBackupManifestBytes`, then `readBackupManifestAtSchemaVersion` at the snapshot's
`schemaVersion`, then `copyBackupEntries` with a sink that only hashes. Every name, size, CRC-32
and SHA-256 must equal what B6 and B7 wrote (`WrittenBackupArchive.entries`). Only then is the file
renamed to its final name. A manual backup then deletes the previous manual backup's folder and,
outside safe mode, writes `last_backup_at`; B9 deletes `backup-work/`.

No accepted ADR names the code of a B8 failure:

- **ADR-0017** gives `archive-failed` to B5–B7 only (`step` `B5`, `B6` or `B7`) and says that
  extending `step` to `B8` changes its decision and needs a new ADR (its "Consequences").
- **The reader's own codes do not fit.** On a bad archive it returns `backup-not-recognized` or
  `backup-corrupted`, whose next step in ADR-0012 §9 is "pick a Wallory backup file" or "use
  another copy of the backup". Both are wrong for a file the app wrote seconds ago, which the user
  never picked.
- **ADR-0013 §5** keeps home-core's `snapshot-failed` for B2–B4, and §6 point 4 stops a restore
  on "every other failure of the safety backup (B2–B9)" with a retry, and offers the ways out of
  ADR-0012 §9 for, among others, "the failures of B6–B8". That includes B9 after a verified
  rename.
- **After the rename**, ADR-0012 §3 does not say what a failure means. B9 reads "Any failure or
  cancel deletes the partial outputs", which would make a verified backup with its final name a
  failed one.

The founder chose the recommendations on #220: option (A), `archive-failed` with `step` `B8` and
`reason` `error`, without an extra reason (not variant A′) and without a new code (not (B)); and a
failure after the rename is only a warning.

## Decision

### 1. B8 fails with `archive-failed`, step `B8`, reason `error`

Every failure of B8 before and including the rename ends the backup with `archive-failed`, `step`
`B8`, `reason` `error`, and the original as hidden `cause` (ADR-0017 §1). That covers:

- a result of `readBackupManifestBytes`, `readBackupManifestAtSchemaVersion` or
  `copyBackupEntries` that is not `ok`, whatever its `code` (`backup-not-recognized`,
  `backup-corrupted` with any reason, any other code);
- a manifest read back whose entries differ from `WrittenBackupArchive.entries` in number, order,
  name or size, a CRC-32 that differs, and a SHA-256 of the hashing sink that differs;
- an error thrown by the reader, the `ZipByteSource` adapter over expo's `FileHandle`, the
  SHA-256 port or the sink (a read error, `RangeError`, `InvalidZipSourceReadError`, a bug);
- an archive size that differs from `WrittenBackupArchive.archiveSize`;
- a failed rename of `<name>.zip.partial` to its final name.

Rules:

- **Mapped by `code` (results) or by being thrown (errors), never by `resultCode`.** A result of
  the reader maps by its `code` alone, and a thrown error by being thrown, whatever its class. No
  SQLite result code is read: B8 opens no database, and a `resultCode` on a cause chain
  (ADR-0013 §3, §4; ADR-0014) never changes the outcome. `backup-corrupted` and
  `backup-not-recognized` never reach the backup's caller.
- **No `file-changed` in B8.** B8 reads the archive, not the data folder; a mismatch means the
  written file is wrong, so it is `error`. The reader's code and reason are part of the hidden
  `cause` only, never of `detail`.
- **No storage code.** B8 writes nothing (the sink only hashes) and a rename needs no space
  (ADR-0012 §7), so B8 never ends with `insufficient-storage`. A read error from a full disk is
  `error`.
- **Logs.** Only `name`, `code` and `step`, only when `__DEV__` is true; never `cause`, `message`,
  a path or a file name (ADR-0017 §1, ADR-0012 §11).
- The type `BackupArchiveStep` in the app (`apps/wallory/services/backup/backup-archive.ts`)
  gains `'B8'`. home-core's types and codes stay unchanged.

### 2. What the user sees after a B8 failure

Exactly what ADR-0017 §2 gives `archive-failed` with `reason` `error`: the title "Backup
fehlgeschlagen", the message `backupFailure.failed`, "Erneut versuchen" and the ways out of
ADR-0012 §9. No new i18n text, no new entry in `SUPPORT_DATA_STATES` (`archive-failed` is in it
already, ADR-0019 §2: "either reason", whatever the step). The message is decided by `code` and
`reason`, never by `step`; the support email draft carries `archive-failed`, `B8` and `error`.

The message's "no backup was saved, the data is unchanged" holds:

- the data folder is only read in B5–B8;
- the previous manual backup is deleted only after a successful rename (section 3), so a B8
  failure never leaves fewer verified backups than before; the ways out can still share it;
- B9 then deletes the partial outputs (`<name>.zip.partial`, `backup-work/`). If a rename reports
  a failure although the final name landed, B9 does not delete that ZIP; the leftover cleanup
  judges its folder like any other: it deletes "manual-backup folders without a finished ZIP and
  all but the newest finished one" (ADR-0012 §5), so of the manual backups exactly one stays
  (ADR-0012 §6). That ZIP is safe to keep: it was read back and verified before the rename.

A cancel before the rename is a cancel, not `archive-failed`: it gets no error code and deletes
the partial outputs, as ADR-0012 §3 B9 says. B8 checks for a cancel last directly before the
rename. A cancel that arrives while the rename runs counts as after the rename if the final name
landed (section 3), and as before it otherwise.

In a restore, R8 handles a B8 `archive-failed` as ADR-0013 §6 point 4 says for "the failures of
B6–B8": the restore stops with a retry and the ways out, before R9. B9 deletes
`pending.zip.partial`, and R9's rule deletes `pending.zip` if the rename landed. ADR-0013 §6 point
4 changes only for failures after the rename (section 4, amendment 6).

### 3. Failures after the rename are warnings

Once the rename succeeded, the backup is finished and verified: a final name means complete and
verified (ADR-0012 §3). What fails after it is a warning, not a failure of the backup:

- **Deleting the previous manual backup's folder.** Two manual-backup folders stay until the next
  leftover cleanup (normal start, B1, R0), which keeps the newest intact one and deletes the rest
  (`cleanManualBackups`). Never more data lost than before; at worst more storage used until then.
  To keep ADR-0012 §6's "exactly one, … kept until the next one is verified or the user deletes
  it", the backup screen's delete (#61) removes every `backups/manual/<ms>/` folder, not only the
  one it shows, so no older backup outlives a delete. The delete takes the data lock of B1, so it
  is not available while a backup or restore runs, and deletes only folders under
  `backups/manual/`. Its confirmation says that the manual backup on this device is deleted; a
  second folder is a leftover, never a backup the user was shown.
- **Writing `last_backup_at`** (outside safe mode only). The 30-day reminder may come early; the
  backup screen takes the date from `<ms>`, not from this key (ADR-0012 §6).
- **B9, deleting `backup-work/`.** The next leftover cleanup removes it; until then it uses
  storage. A leftover cleanup that cannot remove it keeps the existing rule: the next backup or
  restore does not start (ADR-0012 §4 R0, §5).

Rules:

- The backup reports success: the manual backup shows as done, and R8 goes on with R9. The steps
  after the rename each run even if one before failed, in the order of ADR-0012 §3.
- A warning gets no user-facing text, no i18n key, no entry in the support data and no error code
  of ADR-0012 §9. It is logged as in section 1 (`name`, `code`, `step`; dev builds only). The
  service may return the failed steps in its in-memory result, for tests and dev logs; that is not
  stored anywhere. That result holds only step names and codes; any `cause` is non-enumerable and
  never serialized, as in ADR-0017 §1.
- The data lock of B1 is released at the end, even if a step after the rename failed.
- From the rename on, a cancel no longer undoes the backup: the steps after the rename still run,
  and the backup reports success. In a restore, R9's rule stays: a cancel or failure before R9
  deletes `pending.zip`.
- In a restore (R8), only B9 runs after the rename; its failure is a warning, and the restore goes
  on with R9 (section 4, amendment 6).

### 4. Amendments

Each replaces or extends the quoted text of the accepted file (line numbers there). The rest stays.

1. **ADR-0017 §1** (l. 40–51), "every failure of B5–B7 other than `insufficient-storage` and
   `backup-too-large`" and "**`step`:** `B5`, `B6` or `B7`": every failure of B5–B8 other than
   `insufficient-storage` and `backup-too-large`; `step` is `B5`, `B6`, `B7` or `B8`. `reason` in
   `B8` is always `error` (ADR-0020 §1).
2. **ADR-0017 §2** (l. 62–63), "The data folder is only read in B5–B7": the data folder is only
   read in B5–B8.
3. **ADR-0017 §3.1** (l. 75–79), its new row of the ADR-0012 §9 table, data "step (B5, B6 or B7),
   reason (`file-changed`, `error`), cause (hidden)": step (B5, B6, B7 or B8), reason
   (`file-changed`, `error`; only `error` in B8), cause (hidden).
4. **ADR-0012 §3, B8** (l. 157–162), after "so a final name always means complete and verified":
   any failure up to and including the rename is `archive-failed` with step `B8` and reason
   `error` (ADR-0020 §1); a failure after the rename – deleting the previous folder, writing
   `last_backup_at`, B9 – is a warning, and the backup counts as done (ADR-0020 §3).
5. **ADR-0012 §3, B9** (l. 163–164), "Any failure or cancel deletes the partial outputs": any
   failure or cancel before B8's rename deletes the partial outputs; after the rename a failure of
   B9 is a warning (ADR-0020 §3).
6. **ADR-0013 §6 point 4** (l. 228–230), "Every other failure of the safety backup (B2–B9) stops
   the restore with a retry.": every other failure of the safety backup up to and including B8's
   rename stops the restore with a retry; a failure after it is a warning, and the restore goes on
   with R9 (ADR-0020 §3). The rest of point 4 stays. With it, ADR-0017 §2's sentence (l. 68–69)
   that ADR-0013 §6 point 4 "already covers every failure of the safety backup (B2–B9), so
   ADR-0013 needs no amendment" no longer holds for failures after the rename.

The founder marks ADR-0012, ADR-0013 and ADR-0017 "amended by ADR-0020".

### 5. Compatibility and data integrity

- **Database, `device_local`, `change_log`, sync:** no change. `archive-failed` and its `step`
  are in-memory values; no table, column, key or stored value is added or changed.
  `last_backup_at` keeps the format of ADR-0012 §3 (#219).
- **Files and backup format:** no change. Format v1, the manifest, the archive layout and the
  folder layout of ADR-0012 §6 stay as they are. B8 only reads, plus the one rename ADR-0012
  already has.
- **Support data:** no change. Its `state` keeps the six values of ADR-0019 §2; the step is not
  written into it.
- **home-core public API:** no change. The app uses the exported reader functions as they are.
- **Failure path:** a B8 failure leaves `data/` and the previous manual backup untouched and
  deletes only the partial outputs. A failure after the rename leaves a verified backup with its
  final name and at most leftovers the next leftover cleanup removes.
- **Tests that prove it** (#220 and #221): a flipped byte, a SHA-256 that differs, a reader
  result that is not `ok` and a thrown read error each end with `archive-failed` `B8` `error` and
  no `backup-corrupted`; a result carrying a `resultCode` on its cause maps the same; a failed
  rename keeps the previous manual backup; in safe mode the rename happens only after a passed
  read-back; a failure of each step after the rename still reports success, keeps the new backup,
  releases the data lock and leaves the leftovers to the cleanup; a cancel before the rename
  deletes the partial outputs and reports no `archive-failed`; in R8 a failed B9 after the rename
  lets the restore go on with R9; a cancel during a rename that landed reports success; the
  backup screen's delete (#61) removes every `backups/manual/<ms>/` folder and nothing outside
  `backups/manual/`.

## Alternatives

- **(A′) An extra reason `read-back-mismatch`** for support diagnostics – the screen, the retry and
  the ways out are the same; the support email draft already says `B8`. Not chosen by the founder.
- **(B) A new code `read-back-failed`** with its own text and entry in `SUPPORT_DATA_STATES` – more
  surface for the same next step.
- **(C) Pass `backup-corrupted` on** – its next step "use another copy of the backup" is wrong
  for a backup the user never picked.
- **A failure after the rename is a backup failure** – the user would see "Backup fehlgeschlagen"
  while a verified backup exists, and might delete it or retry for nothing.

## Consequences

- Every failure of B5–B8 is one code with one message; B8 adds no text, state or home-core type.
- A verified backup is never reported as failed; leftovers of a failed step after the rename cost
  storage until the next leftover cleanup.
- The backup screen's delete (#61) removes every manual-backup folder and takes the data lock;
  its confirmation speaks of the one manual backup, since a second folder is only a leftover.
- Readers of ADR-0012 §3, ADR-0013 §6 and ADR-0017 have to read this ADR as well until the
  founder marks them amended.
- Re-examine when support needs to tell read-back mismatches from read errors (then a reason of its
  own, variant A′, needs a new ADR), or when expo-file-system offers `fsync` and B8 adds it.

## Addendum 2026-12-29: a new backup whose end is not intact is named (#665)

Section 3 says that a warning gets no text and that the backup shows as done. One warning is different: it
is about the new ZIP itself. Before B8 deletes a previous backup, it reads the end record of the new ZIP
under its final name. If that end is not intact, the file may be unusable, and "Backup erstellt und geprüft"
would be wrong.

- **Warning codes of the step `previous-backup`:** `end-record-not-intact` as before, and
  `end-record-unreadable` if the end could not be read. A failed read was the code `error` until now, like a
  previous backup that could not be deleted, which says nothing against the new one.
- **The screen:** for both codes it calls the new backup possibly damaged, never checked or complete. It asks
  the user not to rely on it as the only copy and to create a new one. It does not offer to share the new
  file: the check before sharing refuses a ZIP without an intact end anyway (ADR-0012 §6).
- **Unchanged:** the outcome is still `done`, and no previous backup is replaced. The new file stays until the
  cleanup or a later backup judges it. B9 still runs. All other warnings of section 3 get no text. No stored
  format changes.
- **`last_backup_at` stays as it is for both codes** (#667; until then it was set as well). It feeds the 30-day
  reminder, which must not stay silent after a backup that may be unusable. At worst the reminder comes early.
  Skipping the write is no warning of its own: the one of `previous-backup` already names the doubt. With an
  intact end the value is set as before, also if deleting a previous backup failed.
