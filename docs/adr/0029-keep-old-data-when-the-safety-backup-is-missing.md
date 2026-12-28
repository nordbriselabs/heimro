# ADR-0029: Keep the old data when the restore's safety backup is missing

- **Status:** Accepted
- **Date:** 2026-12-06
- **Scope:** heimro (restore pass P2 and start-up recovery)
- **Decided by:** architect (agent), 2026-12-09, after review by pr-reviewer, security-reviewer
- **Founder gate:** no
- **Amends:** [ADR-0012](0012-backup-format-and-restore.md) R11, R12 (P2), §5 (start-up table,
  "finish the pass") and §6 (folder layout) – see section 6 below. ADR-0012 is not edited.
- **Builds on:** [ADR-0012](0012-backup-format-and-restore.md) R8, R9 and §5 (unreadable marker,
  leftover cleanup, no `fsync`); [ADR-0025](0025-lazy-file-stat-in-the-start-cleanup.md) §1 (the
  cleanup runs only on the normal-start row)
- **Related:** #364; #59 (start-up recovery, comment of 2026-12-06 on the reviews of PR #362);
  PR #362 (R11–R12, `apps/heimro/services/backup/restore-swap.ts`)

## Context

ADR-0012 R12 finishes a passed restore with three steps: (P1) rename `data.previous/` →
`data.discard/` (folder fallback: `data.damaged-<created_at>/`); (P2) if `pending.zip` exists,
delete `safety.zip` and rename `pending.zip` → `safety.zip`; (P3) delete the marker, then
`restore-check.started`. "The next leftover cleanup removes `data.discard/`" – and ADR-0012 §5
lets it do so only if `safety.zip`'s end record is intact; otherwise it renames the folder to
`data.damaged-<ms>/`. The intent is plain: the old data goes only when a safety backup of it
exists (spec, "Restoring a backup while data exists": "a safety backup is created automatically
first").

expo-file-system has no `fsync` (ADR-0012 §5). After a power loss – not an app kill – the file
system may have kept `restore.json` (written at R9) but not `pending.zip` (written at R8, before
it). ADR-0012 covers a _truncated_ `pending.zip`: P2 installs it as `safety.zip`, its end record is
broken, and the cleanup keeps `data.discard/` as `data.damaged-<ms>/`. It does not cover a
_missing_ `pending.zip`:

1. The next start finds `restore.json` and, depending on how far the restore got, runs R11, R12
   or "finish the pass" (ADR-0012 §5). P1 renames the old data to `data.discard/`.
2. P2 finds no `pending.zip` and does nothing. The `safety.zip` of an _earlier_ restore stays, with
   an intact end record – or there is none.
3. P3 deletes the marker. The next normal start's cleanup sees an intact `safety.zip` and deletes
   `data.discard/`, the old data. No safety backup of exactly that data exists. If there was no
   `safety.zip` at all, the cleanup keeps the folder, so only the case with an older `safety.zip`
   loses data.

While the app runs this cannot happen: R8 verified `pending.zip` (B8) in the same process, so P2
always sees it. It needs a power loss after R9. On the journaling and copy-on-write file systems of
current phones it is unlikely, since they keep metadata changes in order; but ADR-0012 assumes no
order without `fsync`, and data integrity is priority A+.

The difficulty is that a missing `pending.zip` in the "finish the pass" row looks the same as a
finished P2: in both, `pending.zip` is gone and `safety.zip` exists. Nothing on the device tells
an older `safety.zip` from the one this restore just installed, short of a new stored field.
So a rule that keeps the old data when `pending.zip` is missing also keeps it after a finished P2
(a) whenever the pass stopped before P3. That needs no power loss: a P3 that fails at run time
asks for a restart, and the next start runs "finish the pass" (section 4). ADR-0012 R12 decides
that this case removes `data.discard/`; this ADR changes that outcome to keep it, which can mean a
full second copy of the user's photos and invoices on the device until the user deletes it.

## Decision

We add a second branch to P2. When `pending.zip` is absent and `data.discard/` exists, P2 renames
`data.discard/` → `data.damaged-<created_at>/` instead of leaving it for the cleanup. When in doubt
between "P2 already ran" and "the safety backup was lost", the old data is kept.

### 1. P2, new wording

P2 runs in this order, at run time and in every start-up row that reaches it:

- **(a)** If `backups/safety/pending.zip` exists: delete `safety.zip` and rename `pending.zip` →
  `safety.zip` – unchanged from ADR-0012.
- **(b)** Otherwise, if `data.discard/` exists: rename it to `data.damaged-<created_at>/`, with
  `created_at` from the marker. `created_at` goes into the name only if it is a non-negative safe
  integer (`Number.isSafeInteger`, `>= 0`) no greater than the reader's bound `CREATED_AT_MAX`
  (8.64e15 ms, the latest `Date`; `apps/heimro/services/backup/restore-marker.ts`), which the
  marker reader already enforces; any other value makes the marker unreadable. If the marker is unreadable (ADR-0012 §5), the name takes the
  current time in ms UTC instead, as the leftover cleanup does.
- **(c)** Otherwise nothing.

P1, P3, the rollback and the leftover cleanup do not change. (b) is one rename that never
overwrites. If its target exists, the step fails like any recovery step: at run time the app asks
for a restart, and at start the state ends in `restore-recovery-failed`. Nothing is deleted, and
both data sets stay complete (`data/` and `data.discard/`), as for an occupied P1 target (#59).

### 2. R11 checks the second target too

R11 already confirms that P1's target is free before anything moves (`restore-swap.ts`,
`renameIntoPlace`), so P1 cannot fail on an occupied name after the swap. For `safety: 'zip'` it
now also confirms that `data.damaged-<created_at>/` is free, the target of (b). Both checks run
before the first rename of R11, at run time and in the start-up R11 row (since the addendum on #396 in
[ADR-0012](0012-backup-format-and-restore.md) a start undoes that row instead). A name taken at that
point means a folder from the very same millisecond, so this is a consistency check, not a new
case a user will meet.

### 3. Every start-up row, checked

Rows of ADR-0012 §5 (marker, `data/`, `data.previous/`, `restore-staging/`):

| Row                                | What happens with `pending.zip` missing                                                                                                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| none, yes, no, any (normal start)  | No marker, so P2 does not run; the cleanup is unchanged. See "Residual risk" below.                                                                                                              |
| none, no, no, no (first start)     | Not reached by a restore.                                                                                                                                                                        |
| `restore.json`, yes, no, yes (R11) | R11 (with section 2), R12. Pass: P1 → `data.discard/`, P2 (b) → `data.damaged-<created_at>/`. Fail: rollback, old data back in `data/`. Unreadable marker: undone as before, (b) not reached.    |
| `restore.json`, no, yes, yes       | Second rename of R11, then as the row above. Unreadable marker: undone as before.                                                                                                                |
| `restore.json`, yes, yes, no (R12) | Pass: as above. Fail, or an unreadable marker: rollback; `data.previous/` → `data/`, the old `safety.zip` is untouched.                                                                          |
| `restore.json`, yes, no, no        | "Finish the pass": P1 is done. (b) renames `data.discard/` if it is there; if an earlier attempt already did, (c). Then P3. With an unreadable marker, (b) names the folder by the current time. |
| `restore-rollback.json`, all rows  | The rollback moves the old data back into `data/` and deletes `pending.zip`; `data.discard/` does not exist. Not affected.                                                                       |
| anything else                      | `restore-recovery-failed`, nothing renamed or deleted. An occupied target of (b) ends here as well.                                                                                              |

Since the addendum on #396 in [ADR-0012](0012-backup-format-and-restore.md), a start always undoes the
R11 row, with a valid marker too, and sets `restore-staging/` aside. Only the running restore still goes
through R11 from there.

With `safety: 'folder'`, R8 wrote no `pending.zip` and P1 already moved the old data to
`data.damaged-<created_at>/`, so `data.discard/` does not exist and (b) never applies. R0's
cleanup and R11's check keep `data.discard/` from existing before a restore, so in a legal state
(b) only ever finds this restore's old data.

**Leftover cleanup** (normal start, B1, R0; never with a marker): unchanged. After (b) there is no
`data.discard/` for it; it never deletes `data.damaged-*/` (ADR-0012 §6, only the user does). After
(a) it keeps its end-record check, so a truncated `pending.zip` still keeps the old data as
`data.damaged-<ms>/`.

### 4. One case keeps the old data although a safety backup exists

If P2 (a) ran and the app or the device stopped before P3 (a crash in that short window, a power
loss, or a P3 that fails at run time and asks for a restart), the next start runs "finish the
pass" with `pending.zip` gone and the new `safety.zip` in place. (b) cannot tell this from a lost
`pending.zip` and keeps the old data as `data.damaged-<created_at>/`.

This case is reachable without any power loss: a runtime P3 failure followed by the restart the
app asks for is enough. ADR-0012 R12 decides that here P2 is skipped, P3 runs and the leftover
cleanup removes `data.discard/`; this ADR changes that outcome. The kept folder is the complete
old data set, so it can mean a full second copy of the user's photos and invoices next to the new
`safety.zip`. That costs storage, not data: the backup screen lists the folder with its size and
a delete action (ADR-0012 §6), and support data includes it. This is the price of deciding on the
safe side without a new stored field.

**Privacy:** in this case the old data stays on the device – including rows and files the user
had purged before the restore (ADR-0026) – until the user deletes the folder. Today that is the
folder's delete action on the backup screen (ADR-0012 §6); "Delete all data" does not exist yet
and removes the folder too once it exists (ADR-0012, follow-up work). ADR-0026's purge note on
`data.damaged-*` folders applies to it as to the other ways in. `data.damaged-*` stays in the iOS
device and iCloud backup (ADR-0010; ADR-0012, follow-up work: only `backups/`, `backup-work/`,
`restore-staging/` and `snapshots/` are excluded), so a kept copy, purged rows included, can also
land in the user's device backup and leaves it only by the operating system's own rules, separately
from the delete on the device. On Android the device backup is off (`android.allowBackup: false`,
ADR-0010).

### 5. Name and meaning of `data.damaged-*`

The folder reuses the existing name. ADR-0012 §6 introduced `data.damaged-<ms>/` for the folder
fallback, and §5 already uses it for old data whose `safety.zip` has a broken end record – data
that is not damaged either. So the name stands for "old data kept on the device without a verified
safety backup of it", and this ADR adds a third way in. A new name would add a folder to the
layout, the start-up check (`apps/heimro/services/database/data-folder.ts`), support data, the
device backup (ADR-0010), the purge note of ADR-0026 and "Delete all data", for no gain.

### 6. Relation to ADR-0012

ADR-0012 stays as decided and is not edited; this ADR amends it. Marking ADR-0012 "amended by
ADR-0029" is a founder edit. What changes against ADR-0012:

- **R12, P2:** ADR-0012 says only "if `pending.zip` exists"; this ADR adds (b), which renames the
  old data to `data.damaged-<created_at>/` instead of leaving `data.discard/` for the cleanup.
- **§5, "finish the pass" after P2 (a) ran:** ADR-0012 decides that P2 is skipped, P3 runs and the
  leftover cleanup removes `data.discard/`. Under this ADR (b) keeps the old data as
  `data.damaged-<created_at>/` (section 4). This changes a decided outcome.
- **R11:** refuses to start the swap in one more case, an occupied `data.damaged-<created_at>/`
  for `safety: 'zip'` (section 2).
- **§6:** `data.damaged-<ms>/` gets a further way in (section 5); the folder layout itself does
  not change.

**Founder gate `no` (ADR-0031):** changing what happens to the old data in ADR-0012's "finish the
pass" row, and adding a refusal to R11, amend parts of a decided decision; under ADR-0031 an
amendment is no founder topic by itself. None of the three topics applies:

- **Data location:** no new place for user data. The old data stays in `data.damaged-<ms>/`, a
  folder ADR-0012 §6 already has, inside the app's storage. What the operating system's device
  backup copies is ADR-0010's rule and does not change; the same old data set was already in
  `data/` and then `data.discard/`, both inside that backup, before this ADR keeps it longer. No
  data leaves the device in a way it could not before.
- **Network and third parties:** none – no network traffic, service, SDK, account, cost or
  dependency.
- **Spec scope:** it changes no founder-merged scope section. It follows the "Edge cases and error
  handling" row "Restoring a backup while data exists" ("a safety backup is created automatically
  first") and the "Data safety" requirement, and narrows no feature; the suggestion for the backup
  screen (#61, "Consequences") is screen wording in a team section.

The change goes the safe way – no case that kept data now deletes it, no new name, marker field,
format, error code or dependency – and it makes ADR-0012's own rule (the old data goes only when a
safety backup of it exists) hold where `pending.zip` was lost. The trade-off of section 4 – extra
storage and a longer-kept copy, including purged data (ADR-0026, "Residual risk – older copies"),
in a case ADR-0012 cleans up – is accepted here: storage can be freed on the backup screen, a lost
old data set cannot be brought back. It relies on no team-merged spec text.

### 7. Compatibility and data integrity

- **Database, backup format v1, `change_log`, `home-core` API:** no change.
- **Files in app storage:** no new name. One more way into the existing `data.damaged-<ms>/`. An
  older app version handles such a folder as today: the normal start allows it, the cleanup never
  deletes it, the backup screen lists it.
- **Marker:** unchanged (`marker_version` 1). (b) reads only `created_at`, which the marker already
  holds, and works without it.
- **Failure path:** (b) is one rename that never overwrites; a failure leaves both data sets
  complete and ends in a restart or `restore-recovery-failed`, never in a delete.
- **Released apps:** none yet (before the beta), so no device holds a state this ADR reads
  differently.

### 8. Tests (#59, acceptance criterion 2 of #364)

In the start-up recovery PR of #59 and the pass in `restore-swap.ts`, with the fake file system:

- "Finish the pass" row, `safety: 'zip'`, `pending.zip` missing, an older intact `safety.zip` and
  `data.discard/` present: after the start, `data.damaged-<created_at>/` holds the old data, the
  older `safety.zip` is unchanged, the marker is gone; a following normal start's cleanup deletes
  neither.
- The same with no `safety.zip` at all.
- R12 row and both R11 rows (since the addendum on #396 in ADR-0012 only the second one) with
  `pending.zip` missing: pass → `data.damaged-<created_at>/`; R12 failing → rollback, old data in `data/`.
- Unreadable marker in the "finish the pass" row with `pending.zip` missing: the folder is named by
  the injected clock.
- Unreadable marker in the "finish the pass" row with `pending.zip` and `data.discard/` both
  absent: (c), nothing is renamed or deleted.
- Marker whose `created_at` is negative, not an integer, between `CREATED_AT_MAX` + 1 and
  `Number.MAX_SAFE_INTEGER`, or above `Number.MAX_SAFE_INTEGER`: it is treated as unreadable, and
  no folder name is built from it. `created_at` equal to `CREATED_AT_MAX` is readable.
- "Finish the pass" row with a readable marker and `safety: 'folder'`: (b) is not taken, the old
  data stays in `data.damaged-<created_at>/` from P1, no other folder is created.
- `pending.zip` present: (a) as before, `data.discard/` left for the cleanup, which deletes it with
  an intact `safety.zip` (regression test for ADR-0012's path).
- Crash after (a) and before P3: the next start keeps the old data as `data.damaged-<created_at>/`
  and keeps the new `safety.zip`.
- Crash after (b) and before P3: the next start runs (c) and P3; nothing is deleted.
- (b)'s target occupied: at run time a restart is required, at start `restore-recovery-failed`;
  `data/` and `data.discard/` are both unchanged.
- R11 refuses to start the swap when `data.damaged-<created_at>/` exists for `safety: 'zip'`.
- Runtime pass with `pending.zip` present: no `data.damaged-*` folder is created.

## Alternatives

- **Choose P1's target by `pending.zip` as well** (P1 → `data.damaged-<created_at>/` when
  `pending.zip` is absent). Needed anyway in P2 for the "finish the pass" row, where P1 is already
  done; doing it in both places adds a second rule for the same case. P2 alone covers every row.
- **Undo the restore at start when `pending.zip` is missing** (like the unreadable marker before
  R11). Works only in the two R11 rows; after P1 there is no rollback. It would also discard a
  restore the user confirmed, while the restored data itself is fine. Rejected.
- **Tell an older `safety.zip` from the new one by a new marker field** (for example the
  `pending.zip` manifest's `created_at`, compared with `safety.zip`'s at P2). Removes the false
  keep of section 4, but adds a marker field and a manifest read to a recovery step, for a case
  that costs only storage. Not now; revisit if section 4 shows up on devices.
- **Treat a truncated `pending.zip` (end record broken) like a missing one in P2**, so the older
  `safety.zip` is not replaced by a broken file. The old data is already kept in that case by the
  cleanup's end-record check; only the older safety generation is lost, which ADR-0012 replaces on
  every completed restore anyway. Changing (a) would change a decided step. Not now.
- **`fsync` through the local native module** (ADR-0015) after B8 and R9. Fixes the cause for
  every file, including the residual risk below, but widens the module's native surface (a new ADR
  that amends ADR-0015) and needs the device tests of nordbriselabs/heimro#83. The rule here
  stays useful as a second line. A candidate follow-up, not part of this decision.
- **Leave it as accepted residual risk** (ADR-0012 §5). The fix is one rename, and the loss would
  be the user's only copy of their old data. Rejected.

## Consequences

- A restore never leads to the deletion of the old data while the marker is still on the device
  and the safety backup of this restore is missing.
- In rare cases (section 4, also without power loss) an old data set is kept that a safety backup
  also holds – possibly a full second copy of photos and invoices, including data the user had
  purged; the user deletes it on the backup screen (or with "Delete all data" once it exists).
- **Residual risk, accepted as in ADR-0012 §5:** if a power loss keeps P3's deletion of the marker
  but loses `pending.zip`, the start finds no marker, P2 does not run, and the cleanup deletes
  `data.discard/` next to an older intact `safety.zip`. That needs the file system to keep a later
  delete while losing an earlier, finished file – the same reordering as the case above, plus the
  loss of the marker. Without a marker or a stored identity of the safety backup, nothing on the
  device tells it apart. Only `fsync` or a new stored field (Alternatives) closes it.
- The backup screen (#61) should describe `data.damaged-*` folders as older data kept on this
  device, not as damaged data, since two of their three ways in hold intact data: in plain German,
  with the date and size, without folder names and without the word "damaged". After a restore
  that kept such a folder, #61 should show a one-time notice that older data was kept on the
  device and can be deleted on the backup screen.
- Follow-up work, after this ADR is merged: #59 implements sections 1 and 2 in `restore-swap.ts`
  and in start-up recovery, with the tests of section 8.
- **Re-examine** when expo-file-system or the local module offers `fsync`, or if device reports
  show kept `data.damaged-*` folders after successful restores.
