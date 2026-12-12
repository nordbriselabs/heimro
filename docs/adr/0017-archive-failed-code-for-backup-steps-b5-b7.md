# ADR-0017: Error code `archive-failed` for backup steps B5–B7

- **Status:** Accepted
- **Date:** 2026-11-29
- **Scope:** wallory (error code of B5–B7), with the error table of ADR-0012 §9
- **Decided by:** architect (agent), 2026-11-29, after review by pr-reviewer, security-reviewer
- **Founder gate:** yes – amends the decided ADR-0012 §9 (new error code) and replaces text in two
  places of the decided ADR-0015 §3 (`ERR_FILE_STAT` message, B6 read error and size check)
- **Amends:** ADR-0012 §9; ADR-0015 §3, l. 139–140 and l. 146–149 (section 3 below)
- **Related:** #159 and PR #210 (B5–B7); founder decision of 2026-11-29 on PR #210 (option B);
  #161 (B8, B9); ADR-0013 §5–§7

## Context

PR #210 implements B5–B7 of a backup (ADR-0012 §3: exact space check and caps, hash pass, writing
`<name>.zip.partial`). Besides `insufficient-storage` and `backup-too-large`, these steps can fail
because a file changed between B4 and B7, or because of an I/O error, an unsafe path or a bug. The
accepted ADRs disagree on the code for those failures:

- **ADR-0015 §3** (l. 145–149) says that reading an unreadable file in B6 "fails and ends the
  backup with `snapshot-failed` `error`", and that a size difference between B4's `lstat` and B6
  ends with `snapshot-failed` `error` as well. Its l. 139–140 say that the user sees the message
  of `snapshot-failed` for an `ERR_FILE_STAT`, while B5 of #210 also calls `lstat`.
- **ADR-0013 §7.5** gives `snapshot-failed` from a backup the step "B2, B3 or B4", and §5 limits
  `createBackupSnapshot`, which owns that code, to B2 → B3 → B4. home-core's step type allows only
  B2–B4.
- **ADR-0012 §9** (l. 388–413) lists every backup error code with its data and next step. These
  codes also go into the support email draft. No code there covers B5–B7 apart from storage and
  caps.

Mapping B5–B7 to `snapshot-failed` would widen a public home-core type for steps that run in the
app, and contradict ADR-0013 §7.5. ADR-0013 §6.4 already names "the failures of B6–B8" apart from
`snapshot-failed`. The founder chose option (B) on PR #210: keep the app code `archive-failed` and
record it in an ADR.

## Decision

### 1. The code

We add the error code `archive-failed` for every failure of B5–B7 other than
`insufficient-storage` and `backup-too-large`. It comes from the app
(`apps/wallory/services/backup/backup-archive.ts`, `BackupArchiveError`), not from home-core;
home-core's `snapshot-failed` and its step type (B2–B4) stay unchanged.

- **`step`:** `B5`, `B6` or `B7`, the step that was running.
- **`reason`:**
  - `file-changed` – a file's size or content differed between B4, B6 and B7: B6's size differs
    from B4's `lstat` size, the file got shorter while read, or B7's size or CRC-32 differs from
    B6's;
  - `error` – any other failure: a read or write error, an unsafe path in B5, unknown free storage,
    an `ERR_FILE_STAT` of the file facts module (ADR-0015), a broken port, a bug.
- **`cause`:** the original error, hidden: non-enumerable, never serialized, never in a message,
  a report or the support email draft, since it can name a path. Dev logs only, as for home-core's
  errors: it is logged only when `__DEV__` is true, and release builds never log it.

### 2. What the user sees

- Next step for both reasons: "Erneut versuchen" (retry), and the ways out of ADR-0012 §9 (share a
  finished, verified backup ZIP, "Daten für den Support teilen", "Support kontaktieren").
  `archive-failed` joins the failures that get the ways out.
- The message is decided by `code` and `reason`, never by `step`. No message holds a path, a file
  name, an error text or a byte count. The data folder is only read in B5–B7, so the message says
  that the data is unchanged; B9 deletes the partial outputs (ADR-0012 §3).
- The support email draft (ADR-0012 §9) carries `archive-failed`, its `step` and its `reason`, and
  no `cause`.
- In a restore, R8 treats `archive-failed` as ADR-0013 §6.4 says for the failures of B6–B8: the
  restore stops with a retry and the ways out; a B5 `archive-failed` is handled the same way.
  ADR-0013 §6.4 point 4 already covers every failure of the safety backup (B2–B9), so ADR-0013
  needs no amendment.

### 3. Amendments

Each replaces or extends the quoted text of the accepted file (line numbers there). The rest stays.

1. **ADR-0012 §9, table** (l. 394–404): a new row after `backup-too-large`:

   | Code             | Data                                                                  | Next step for the user        |
   | ---------------- | --------------------------------------------------------------------- | ----------------------------- |
   | `archive-failed` | step (B5, B6 or B7), reason (`file-changed`, `error`), cause (hidden) | retry, and the ways out below |

2. **ADR-0012 §9, origin** (l. 391–392), "All but the last two come from home-core": all but
   `archive-failed` and the last two (`insufficient-storage`, `restore-recovery-failed`) come from
   home-core.
3. **ADR-0012 §9, ways out** (l. 409–410), "Ways out of the three dead ends,
   `restore-recovery-failed`, `snapshot-damaged` and `snapshot-failed` with any cause other than
   `storage-full` or `timeout`": the list also includes `archive-failed`, with either reason, so it
   reads "Ways out of the four dead ends, `restore-recovery-failed`, `snapshot-damaged`,
   `archive-failed` and `snapshot-failed` with any cause other than `storage-full` or `timeout`".
4. **ADR-0015 §3, `ERR_FILE_STAT`** (l. 139–140), "The adapter lets it end the backup; the user
   sees the message of `snapshot-failed` with its ways out (ADR-0013).": It ends the backup. When
   it comes from B4 (the adapter), the user sees the message of `snapshot-failed` with its ways out
   (ADR-0013); when it comes from B5–B7, the message of `archive-failed` with its ways out
   (ADR-0017).
5. **ADR-0015 §3, B6** (l. 146–149), "reading it in B6 fails and ends the backup with
   `snapshot-failed` `error`. B6 should also compare the size it reads with B4's `lstat` size and
   end with `snapshot-failed` `error` on a difference; it costs almost nothing and catches a change
   between B4 and B6. #152 implements it.": reading it in B6 fails and ends the backup with
   `archive-failed` (step `B6`, reason `error`). B6 compares the size it reads with B4's `lstat`
   size and ends with `archive-failed` (step `B6`, reason `file-changed`) on a difference; B7
   compares size and CRC-32 with B6 the same way (ADR-0017). #159 implements it.

The founder marks ADR-0012 and ADR-0015 "amended by ADR-0017".

### 4. Data compatibility

None. `archive-failed` is an in-memory error code: it is not written to the database, to
`change_log`, to `device_local`, to the backup manifest or archive, or to the support data. Format
v1 and the files on devices do not change. home-core's public API does not change for this
decision (PR #210 only adds `measureBackupManifest`, which is not part of it).

## Alternatives

- **(A) Map B5–B7 to `snapshot-failed`** and widen home-core's step type to B5–B7 – follows
  ADR-0015 §3, but contradicts ADR-0013 §5 and §7.5 and widens a public home-core type for steps
  that run in the app. Rejected by the founder on PR #210.
- **One code per reason** (`file-changed` and `archive-failed` as separate codes) – the screen,
  the retry and the ways out are the same for both, so a reason under one code is enough.

## Consequences

- home-core's `snapshot-failed` stays the code of B2–B4 alone; R8 and the backup screen still
  decide by code.
- ADR-0012 §9 gains a code from the app; the i18n texts for it live in `apps/wallory/i18n/de.ts`
  (PR #210).
- Readers of ADR-0012 §9 and ADR-0015 §3 have to read this ADR as well until the founder marks
  them amended.
- Re-examine when B8 (#161) needs a code of its own for a read-back failure: extending `step` to
  `B8` or a new code changes this decision and needs a new ADR.
