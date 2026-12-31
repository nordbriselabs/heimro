# ADR-0019: Support data after `backup-too-large`

- **Status:** Accepted
- **Date:** 2026-11-29
- **Scope:** wallory (the ways out after a backup error and the support data's `state`), with the
  error table of ADR-0012 §9
- **Decided by:** architect (agent), 2026-11-29, after review by pr-reviewer, security-reviewer
- **Founder gate:** yes – amends the decided ADR-0012 §6, §9 and §13, ADR-0013 §6.4 and
  ADR-0017 §3.3 (adds `backup-too-large` to the dead ends that offer support data)
- **Amends:** ADR-0012 §6 (l. 341), §9 (l. 400 and l. 409–413, as amended by ADR-0014 §7.11 and
  ADR-0017 §3.3) and §13 (l. 525); ADR-0013 §6.4 (l. 234); ADR-0017 §3.3 (l. 84–88, its
  replacement sentence for ADR-0012 §9 l. 409–410) (section 3 below)
- **Related:** #216 (founder decision of 2026-11-29, option (a)); PR #210 (B5–B7); PR #214
  (support data, `SUPPORT_DATA_STATES`); #61 (backup and restore screen); ADR-0014 §7.11;
  ADR-0017 §3.3

## Context

A backup ends with `backup-too-large` when it would exceed a cap of format v1 (ADR-0012 §1): more
than 100,000 entries, too many missing files, or a manifest over 16 MiB. B5 finds it before
anything is written, both for the manual backup and for the safety backup of a restore (R8). The
accepted ADRs disagree on what the user can do then:

- **ADR-0013 §6.4 point 4** (l. 228–234) gives `backup-too-large` in R8 "the ways out of §9",
  and those include "Daten für den Support teilen".
- **ADR-0012 §6** (l. 341) offers support data "only in the dead ends of section 9". The list of
  dead ends in §9 (l. 409–410, as extended by ADR-0014 §7.11 and ADR-0017 §3.3) does not name
  `backup-too-large`.
- **ADR-0012 §9** (l. 400) gives `backup-too-large` only "empty the trash, or contact support",
  and the manual backup follows that row.
- **Code:** `backupFailureMessage` (`apps/wallory/services/backup/backup-failure-message.ts`)
  sets `waysOut: true` for `backup-too-large` in every context, but `SUPPORT_DATA_STATES`
  (`apps/wallory/services/backup/support-data.ts`, PR #214) does not contain it, so "Daten für den
  Support teilen" would end with `support-data-failed`. No data is lost that way, since no file is
  written, and no screen offers it yet (#61).

While a cap is in the way, no backup can be made at all. Emptying the trash does not help when the
live entries alone are over the cap, and a manifest over 16 MiB or too many missing files are not
fixed by the trash either. The support data is then the only way to get photos and invoices off
the device, which is what ADR-0012 §6 has it for ("so the user can always get photos and invoices
out"). The founder chose option (a) on #216: `backup-too-large` is a dead end with support data,
for the manual backup and in R8 alike.

## Decision

### 1. `backup-too-large` is a dead end with the ways out

We treat `backup-too-large`, with every `cap` (`entries`, `missing-files`, `manifest-bytes`), as a
dead end of ADR-0012 §9, the same in every context: the manual backup, a backup in safe mode and
the safety backup of a restore (R8).

- **Next step:** "Papierkorb leeren" and "Erneut versuchen" first, as today; then the ways out of
  §9: share every finished, verified backup ZIP on the device whose end record is intact,
  "Daten für den Support teilen" and "Support kontaktieren".
- Emptying the trash stays first, because it is the only step that can make a backup possible
  again. The message keeps its wording by `cap` and never shows byte counts.
- The support email draft carries `backup-too-large` and its `cap`, as for every code of §9.
- The support data keeps the share confirmation of ADR-0012 §6 unchanged: it is not a backup,
  cannot be restored, is unencrypted and holds everything in the app.

### 2. The dead ends that offer support data

After this ADR, the list in ADR-0012 §9 reads in full, with where each entry comes from. The
table says which `state` values the support data may carry; it does not say when the screen offers
the ways out.

| State                     | Values covered                                   | Source         |
| ------------------------- | ------------------------------------------------ | -------------- |
| `restore-recovery-failed` | every state found                                | ADR-0012 §9    |
| `snapshot-damaged`        | every check                                      | ADR-0012 §9    |
| `snapshot-failed`         | any cause other than `storage-full` or `timeout` | ADR-0012 §9    |
| `restore-check-failed`    | every step and reason                            | ADR-0014 §7.11 |
| `archive-failed`          | either reason                                    | ADR-0017 §3.3  |
| `backup-too-large`        | every `cap`                                      | this ADR       |

The screen offers the ways out at the point that each code's next step in ADR-0012 §9 as amended
names, not by this table: `snapshot-damaged` and `snapshot-failed` with any other cause at once
("the ways out below", ADR-0012 §9); `restore-recovery-failed` next to "retry" ("retry, or the
ways out below", ADR-0012 §9); `archive-failed` next to "retry" ("retry, and the ways out below",
ADR-0017 §3.3); `restore-check-failed` only after a failed retry, behind "Andere Kopie wählen",
which the message puts first (ADR-0014 §7.9, §7.10); `backup-too-large` after "Papierkorb leeren"
and "Erneut versuchen" (section 1). The screen (#61) offers support data no earlier than that.

ADR-0014 §7.11 and ADR-0017 §3.3 both extend the same sentence of ADR-0012 §9. ADR-0017 §3.3
quotes its text without ADR-0014's addition and calls the result "the four dead ends"; it only
adds `archive-failed` and does not take `restore-check-failed` out. This table is the list that
`SUPPORT_DATA_STATES` follows. `insufficient-storage`, `snapshot-failed` with `storage-full` or
`timeout`, and the restore codes with their own next step (`backup-not-recognized`,
`backup-corrupted`, `backup-newer`, `backup-migration-failed`) stay outside it.

### 3. Amendments

Each replaces or extends the quoted text of the accepted file (line numbers there). The rest stays.

1. **ADR-0012 §6, support data** (l. 341), "offered only in the dead ends of section 9": stays as
   worded; the dead ends are the list of ADR-0019 section 2, which includes `backup-too-large`.
2. **ADR-0012 §9, table, `backup-too-large`** (l. 400), next step "empty the trash, or contact
   support": empty the trash and retry, and the ways out below.
3. **ADR-0012 §9, ways out** (l. 409–410), "Ways out of the three dead ends, ..." (as extended by
   ADR-0014 §7.11 and ADR-0017 §3.3): the list also includes `backup-too-large`, with every cap,
   so it covers the six states of ADR-0019 section 2.
4. **ADR-0012 §13, "Principle: never a dead end without a next step"** (l. 525), "the three dead
   ends offer finished backups, the support data and an email draft": the dead ends of section 9
   (ADR-0019 section 2) offer finished backups, the support data and an email draft.
5. **ADR-0013 §6.4, last bullet** (l. 234), "`backup-too-large` also gets its own next step from
   §9: empty the trash, or contact support.": `backup-too-large` also gets its own next step from
   §9 as amended by ADR-0019: empty the trash and retry. The ways out of the bullet before,
   support data included, apply as for every other dead end.
6. **ADR-0017 §3.3, replacement sentence for ADR-0012 §9** (l. 84–88), "so it reads "Ways out of
   the four dead ends, `restore-recovery-failed`, `snapshot-damaged`, `archive-failed` and
   `snapshot-failed` with any cause other than `storage-full` or `timeout`"": the sentence covers
   the six states of ADR-0019 section 2, `restore-check-failed` (ADR-0014 §7.11) and
   `backup-too-large` included.

The founder marks ADR-0012, ADR-0013 and ADR-0017 "amended by ADR-0019".

### 4. What the code does

A separate pull request for #216, after this ADR is merged:

- `SUPPORT_DATA_STATES` gets `backup-too-large`, and `restore-check-failed`, which ADR-0014 §7.11
  already requires and the constant lacks. Its test lists exactly the six states of section 2.
- `backupFailureMessage` keeps `waysOut: true` and the actions `empty-trash`, `retry` for
  `backup-too-large`; a test pins `waysOut: true` for every `cap` and both values of
  `hasPreviousBackup`.
- The doc comment of `backup-too-large` in `packages/home-core/src/backup/errors.ts` ("empty the
  trash, or contact support") is updated to this ADR. The type and its values do not change.
- A test proves that writing support data with `state` `backup-too-large` succeeds for a data
  folder whose entry count is over `MAX_ENTRIES`, so the caps of format v1 never stop the support
  data (it is not part of format v1, ADR-0012 §6).

### 5. Compatibility and data integrity

- **Database, files, backups:** no change. `backup-too-large` is an in-memory error code; the
  backup format v1, its caps, the manifest and the files on devices stay as they are.
- **Support data:** its `manifest.json` gains one more allowed value of `state`. The support data
  format (`nordbrise-home-support-data`, `format_version` 1) is otherwise unchanged and stays at
  version 1: no app reads support data (v1 rejects it as `backup-not-recognized`), `state` is
  informational for support only, and no released app has written support data yet (#61 brings
  the first screen). Whoever reads support data reads `state` as a string and does not reject an
  unknown value.
- **`change_log`, sync:** not touched.
- **home-core public API:** no change; only a doc comment.
- **Failure path:** support data only reads the data folders and writes to
  `<cache>/support/<random name>/` behind the data lock; a failure or cancel deletes its partial
  ZIP and leaves the data untouched (ADR-0012 §6, §7). In R8 the restore has stopped before the
  commit point, so `data/` is unchanged when the support data is offered.

## Alternatives

- **(b) No support data after `backup-too-large`:** only "Papierkorb leeren", "Support kontaktieren"
  and sharing finished backups; `waysOut: false` in the code. Rejected by the founder on #216: when
  the live data alone is over a cap, the user would have no way at all to get photos and invoices
  off the device, against ADR-0012 §6 and the spec's principle "never a dead end without a next
  step".
- **Raise the caps of format v1:** needs a new `format_version` (ADR-0012 §1, §2) and does not
  remove the dead end, only moves it. Out of scope; a trigger for its own ADR if real users reach
  the caps.
- **Support data only in R8, not for the manual backup:** the same data is stuck in both cases, and
  one rule per code keeps the screen and the tests simple.

## Consequences

- Every error that stops all backups now offers the support data; a user over a cap can still get
  every photo and invoice out.
- The support data can be large in exactly this case. Its own space check (ADR-0012 §7) applies:
  too little storage gives `insufficient-storage` with "Speicher verwalten" only. Its share
  confirmation (ADR-0012 §6) stays unchanged for `backup-too-large`.
- Readers of ADR-0012 §6, §9, §13, ADR-0013 §6.4 and ADR-0017 §3.3 have to read this ADR as well
  until the founder marks them amended.
- The screen for backup and restore (#61) builds on section 2 as the list of dead ends, and on
  each code's next step for when it offers them.
- Re-examine when support asks for support data after `backup-too-large` in practice, or when the
  caps of format v1 are reached on real devices: then a format v2 with higher caps needs its own
  ADR.

## Addendum 2026-12-31: a restore without open data (#505)

Section 1 gives `backup-too-large` the same next steps in every context. One context differs: the
safety backup of a restore (R8) failed with it, and the app does not have its data open afterwards.

- **Rule:** the message then offers neither "Papierkorb leeren" nor "Erneut versuchen", for every
  `cap`. The ways out stay: share finished backups, "Daten für den Support teilen" and "Support
  kontaktieren".
- **Why:** the trash can only be emptied while the data is open. Without that, nothing makes the
  backup smaller, and a retry would meet the same cap.
- **Unchanged:** with open data, section 1 holds as it is, in R8 too. So do the list of section 2
  and all stored formats.
