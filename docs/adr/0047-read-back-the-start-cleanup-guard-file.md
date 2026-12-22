# ADR-0047: Read back the guard file of the start cleanup

- **Status:** Proposed
- **Date:** 2026-12-22
- **Scope:** heimro (app start, crash guard of the start cleanup)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends:** [ADR-0025](0025-lazy-file-stat-in-the-start-cleanup.md) §5, the list of cases before
  the run's first `FileStat` use. ADR-0025 is not edited; marking it "amended by ADR-0047" is a
  founder edit.
- **Related:** #312, #303; [ADR-0046](0046-native-file-checks-in-the-start-repair.md) §3 (the same
  rule for `restore-recovery.started`)

## Context

ADR-0025 §5 counts an unreadable `start-cleanup.started` as one unfinished run: the run writes
counter 2 and goes on. If the new file cannot be read either, the next start does the same, and the
limit is never reached. If the native module also crashes in every run, the app crashes at every
start and the user cannot reach their data. Found in the code, not seen on a device.

## Decision

After writing `start-cleanup.started`, the run reads it back and compares the build and the counter
exactly. If the read fails or anything differs, the run is skipped for this start, as when the file
cannot be written, and the error is reported with the step `guard-read-back`, without a path.

The file then stays as it is. Deleting it could forget an earlier unfinished run. Every other case
of ADR-0025 §5 stays unchanged, as do the file's name and format.

## Alternatives

- **Skip at once when the old file is unreadable** – one write cut short would then stop the cleanup
  until the next backup or restore.
- **Only a code comment or the PR text** – ADR-0038 §2 (d) asks for an ADR when a decided ADR is
  amended.

## Consequences

- A crash in the module costs at most two starts per build, also with a file that can never be read.
- While the file cannot be read back, the start cleanup does not run on any start: support data and
  leftovers stay in the app's private storage, as ADR-0025 accepts for every skipped run.
- A start skipped this way leaves its counter behind. If the file is readable again later, that start
  counts as an unfinished run, so the limit can be reached early. A backup or restore whose cleanup
  ended `done`, or a new build, starts the count again (ADR-0025 §5).
