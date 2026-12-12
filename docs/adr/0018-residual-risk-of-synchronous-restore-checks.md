# ADR-0018: Residual risk of the synchronous restore checks R4 (d) and R6

- **Status:** Accepted
- **Date:** 2026-11-29
- **Scope:** home-core (the checks), with the measurement and the screen in wallory
- **Decided by:** architect (agent), 2026-11-29, after review by pr-reviewer and security-reviewer
- **Founder gate:** no
- **Builds on:** ADR-0011 point 2 and "Consequences" (synchronous driver, "Revisit when: sync calls
  measurably slow the UI"); ADR-0012 R4 (a), (d), R6, R9 and section 5; ADR-0014; ADR-0015
  section 1 (progress indicator before a synchronous step)
- **Related:** #201; PR #200 (#157), open question 1, answered with option B; #58 (measurement);
  #59 (restore service and screen)

## Context

ADR-0011 types `home-core` against Drizzle's synchronous SQLite driver. ADR-0012 R4 (a) makes one
exception: the staged copy's schema is loaded with `getFirstAsync`, off the JS thread and with a
timeout that `interruptSync()` can enforce, because a crafted schema is parsed there before R4 (c)
can reject it.

Everything after that load runs synchronously on the JS thread, without a timeout. Since PR #200,
`checkStagedBackup` runs R4 (b)–(e), R5, R6 and R7 in one synchronous block (`checkOpenedCopy` in
`packages/home-core/src/backup/staged-backup.ts`). Two of its steps grow with the size of the
backup:

- **R4 (d)** `PRAGMA integrity_check` reads every page of the copy.
- **R6** reads every row, trashed ones included: storage types, `foreign_key_check`, enum and JSON
  checks, the path rule and the file references.

B3 runs the same checks on the snapshot of every backup, and R8 runs B3 on the live data.

A synchronous SQLite call cannot be interrupted from JavaScript: `interruptSync()` would have to
run on the JS thread that the call blocks. So these steps cannot have a timeout without moving
them off the JS thread (option A below). Once R4 (c) has passed, the schema is the app's own, so
their run time is bounded by the size of the copy, not by a crafted schema. The size of the copy
is limited only by the space check (ADR-0012 section 7), so a crafted, very large database can
still block the JS thread for long.

This is a risk to usability, not to data integrity:

- Every one of these steps runs before the commit point R9 (restore) or before B9 (backup). Until
  then the data folder is only read; R7 writes only to the staged copy.
- If the app is ended while a step runs (the user closes it, or Android's "app not responding"
  dialog closes it), no marker exists. The next normal start runs the leftover cleanup, which
  deletes `restore-staging/`, `backup-work/`, `*.partial` and `pending.zip`, and tells the user
  that the restore was interrupted and the data is unchanged (ADR-0012 section 5).

What is not known is how long the block lasts on a real device with a large, honest data set.
ADR-0011 already names "sync calls measurably slow the UI" as a trigger to revisit. This ADR sets
a threshold only for the block described here and for B3 (section 3), not a general meaning of
that trigger.

## Decision

We accept that R4 (d), R6 and the rest of the synchronous block after R4 (a) run on the JS thread
without a timeout, in the restore and in B3, and we measure the block on the spec's reference
devices with the threshold below.

### 1. What is accepted

- No timeout and no interrupt for R4 (b)–(e), R5, R6 and R7, nor for the same checks in B3. The
  R4 (a) schema load keeps its asynchronous call, timeout and interrupt loop exactly as in
  ADR-0012 and ADR-0014.
- A crafted backup whose database is very large can block the JS thread until the checks finish
  or the app is ended. The data folder stays untouched, and the next start cleans up as above.
- Nothing in this ADR changes the order of the steps, an error code, a reason, the backup format,
  the schema or the `home-core` API.

### 2. How the app presents the block

- #59 shows the state "Backup wird geprüft" before R4 starts, with a natively animated progress
  indicator, and starts the synchronous block only after the indicator has rendered (one frame
  yielded), as ADR-0015 section 1 says for B4. A state update right before the block would not be
  drawn until the JS thread is free.
- The text goes through i18n (ADR-0005) and asks the user to keep the app open, as the progress
  screen of ADR-0012 R0 already does.
- The same holds for B3 in the manual backup (#58): its screen shows the natively animated
  indicator of ADR-0015 section 1 before B3 starts, one frame yielded. R8 runs B3 for the safety
  backup inside the restore: #59 keeps the natively animated indicator on screen through R8, and
  if it changes the state text before B3, it yields one frame before B3 starts.

### 3. Measurement and threshold

- **Where:** the spec's reference devices for timings, iPhone 12 and Pixel 6, release builds
  (spec, "Detailed acceptance criteria").
- **Data set:** synthetic only (`CLAUDE.md` → Security), built by a generator that is committed
  with the measurement and holds the numbers below, so the run can be repeated. The 100,000-entry
  cap of ADR-0012 section 1 bounds only the files; rows without a file are not capped, so their
  counts are fixed here as well:

  | Table                                               | Rows                      |
  | --------------------------------------------------- | ------------------------- |
  | `property` / `floor` / `room` / `wall`              | 1 / 4 / 60 / 300          |
  | `photo` (each with a referenced file)               | 80,000                    |
  | `document` (each with a referenced file)            | 15,000                    |
  | `annotation` / `measurement`                        | 200,000 / 50,000          |
  | `calibration` / `photo_alignment`                   | 300 / 20,000              |
  | `event`                                             | 10,000                    |
  | `event_photo` / `event_material` / `event_document` | 30,000 / 5,000 / 10,000   |
  | `material` / `contact` / `device` / `reminder`      | 2,000 / 500 / 500 / 1,000 |
  | `setting`                                           | every key the app defines |
  | `device_local`                                      | the keys the app sets     |
  | `change_log` (a 90-day state, before the next trim) | 300,000                   |

  That is 95,000 of the 100,000 entries as files. In every table with `deleted_at`, 10 % of the
  rows are trashed, consistently with their parents. Text and JSON columns hold values of
  realistic length (notes, annotation geometry, change payloads). The target size of the database
  is at least 256 MiB; if the counts above give less, the generator scales `annotation` and
  `change_log` up until it is reached and records the counts it used. R4 (d) and R6 read the
  database, not the file contents, so small synthetic files are enough.

- **What:** in a restore of that backup, the duration of the whole synchronous block after R4 (a),
  and within it R4 (d) and R6 on their own; in the backup that creates it, the same for B3. Times
  are taken in JavaScript around the calls.
- **Protocol:** three runs per device and operation, each after a cold start of the app, on mains
  power with battery saver (Android) and Low Power Mode (iOS) off. The longest of the three runs
  counts.
- **Threshold:** every uninterrupted synchronous block is shorter than 5 s. That is the input
  dispatch timeout after which Android shows its "app not responding" dialog [android-anr]. The
  dialog belongs to the main thread, which a blocked JS thread does not necessarily block, so the
  5 s also serve as the limit of what a user waits without input before they assume the app hangs.
  The record also notes whether the dialog appeared.
- **Scope of the threshold:** the 5 s apply only to the synchronous block R4 (b)–R7 of the
  restore and to B3 (in the manual backup and in R8). They do not define what "sync calls
  measurably slow the UI" in ADR-0011 means for any other synchronous call; that trigger stays as
  ADR-0011 states it.
- The result goes into #58 (ADR-0012, "Consequences": "#58 measures") with device, OS version,
  build, the row counts used, the database size as `page_count` × `page_size` (logged by the
  measurement), every run's times and whether the dialog appeared.
- **What is published:** only the generator script and the numbers above. The generator and the
  measurement log never print row contents, file paths or URIs. The generated database and backup
  are not committed and not attached to #58.

### 4. If the threshold is missed

- The measurement does not change any data path, so a miss is no data-integrity finding.
- On a miss, the measurement criterion of #58 does not count as passed.
- A miss opens its own issue, labelled `needs-decision`, with an ADR for option A or another way
  to shorten the block. Option A changes the synchronous model of ADR-0011 for these checks, so
  its ADR goes to the founder (`Founder gate: yes`). Until it is decided, this ADR's acceptance
  stands.

## Alternatives

- **Option A: run R4 (d) and R6 off the JS thread, with interrupt and timeout.** Needs
  asynchronous ports for the checks in `home-core`, which ADR-0011 types against the synchronous
  driver, and a second, asynchronous code path in tests. That is a change to a decided ADR and is
  not needed unless the measurement shows it.
- **Split the block into chunks with a yield between them** (per table, per check). Keeps the UI
  responsive but needs asynchronous orchestration in `home-core` as well, so it is the same
  decision as option A in a smaller form.
- **`PRAGMA quick_check` instead of `integrity_check` in R4 (d).** O(N) instead of O(N log N),
  but it verifies neither UNIQUE constraints nor that index content matches table content
  [sqlite-quick-check]. A crafted file could then pass with an index that disagrees with its
  table. It would narrow the decided check of ADR-0012 R4 (d).
- **Leave the risk unrecorded.** The block exists since PR #200; without a recorded threshold for
  it there is no pass mark for #58, and a later change could add a timeout that cannot work.

## Consequences

- Easier: the checks stay one synchronous code path in `home-core`, tested on real SQLite, as
  ADR-0011 intends.
- Harder: on a very large or crafted backup the app can stop responding to input for a while,
  with a moving progress indicator. The user can wait or close the app; neither loses data. A
  manual backup ended this way leaves only work files, which the leftover cleanup removes on the
  next start without a message, since no data changed. The `device_local` key `last_backup_at`
  stays unchanged, since only B8 sets it after the read-back (ADR-0012), so the 30-day backup
  reminder still sees the previous backup.
- #58 gets the measurement as an acceptance criterion; #59 gets the state "Backup wird geprüft"
  before R4.
- Revisit when: the measurement misses the threshold; the caps of ADR-0012 section 1 grow (a new
  format version); a new check is added to R4 or R6 that reads every row or page; or the driver
  or SQLite version changes in a way that affects these checks.

## Sources

Read on 2026-11-29.

- [android-anr]: Android Developers, "ANRs": an ANR is triggered when the app "has not responded
  to an input event (such as a key press or screen touch) within 5 seconds"; the dialog appears
  for an app in the foreground and lets the user close it.
- [sqlite-quick-check]: SQLite pragmas: `quick_check` "is like integrity_check except that it
  does not verify UNIQUE constraints and does not verify that index content matches table
  content"; it runs in O(N), `integrity_check` in O(N log N).

[android-anr]: https://developer.android.com/topic/performance/vitals/anr
[sqlite-quick-check]: https://www.sqlite.org/pragma.html#pragma_quick_check
