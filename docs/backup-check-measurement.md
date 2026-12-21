# Measuring the synchronous backup checks on a device

ADR-0018 §3 accepts that the restore checks R4 (b)–R7 and B3 of a backup block the JS thread, and
sets a threshold for how long: every uninterrupted synchronous block stays under 5 s on the
spec's reference devices. This guide says how that measurement runs. The measurement itself is a
device test (#9); this guide and the data generator are its tools.

## The data set

The data set is synthetic. It is created by
`packages/home-core/src/testing/measurement-data.ts`, with the row counts of ADR-0018 §3 as
default (`REFERENCE_COUNTS`). The same counts and seed always create the same rows, IDs,
timestamps and files, so every run measures the same data.

| Table                                               | Rows                          |
| --------------------------------------------------- | ----------------------------- |
| `property` / `floor` / `room` / `wall`              | 1 / 4 / 60 / 300              |
| `photo` (each with a stored file)                   | 80,000                        |
| `document` (each with a stored file)                | 15,000                        |
| `event`                                             | 10,000                        |
| `event_photo` / `event_material` / `event_document` | 30,000 / 5,000 / 10,000       |
| `material` / `contact` / `device` / `reminder`      | 2,000 / 500 / 500 / 1,000     |
| `device_local`                                      | `device_id`, `last_backup_at` |
| `change_log`                                        | 300,000, then more (below)    |

- In every table with `deleted_at`, a tenth of the rows is in the trash; a row whose parent is in
  the trash is in the trash too, in the parent's trash group.
- Text columns hold synthetic German words of realistic length; every stored file is 256
  synthetic bytes, since R4 (d) and R6 read the database, not the files.
- Not generated yet: `annotation` (200,000), `measurement` (50,000), `calibration` (300),
  `photo_alignment` (20,000) and `setting`. The drawing columns of `annotation` and
  `calibration` have their schemas since schema version 5 (ADR-0041), the columns of
  `photo_alignment` since schema version 6 (ADR-0043), so R6 accepts valid rows there; the
  generator does not write them yet (#80). `setting.value` (M4 or M5) has no schema yet, and R6
  rejects every row in it until then (`packages/home-core/CLAUDE.md`). Until #80 adds these
  tables to the generator, a measurement
  measures a backup without these rows: its result is **preliminary and does not meet the
  criterion of ADR-0018 §3**, which asks for the full data set. Only a
  measurement with all tables, after #80, counts for the threshold.
- ADR-0018 §3 asks for a database of at least 256 MiB (`page_count` × `page_size`). The generator
  adds `change_log` entries until the database reaches it and reports how many it used.

## Prerequisites

Not everything the measurement needs exists yet. Until it does, only step 1 can run:

| Missing                                                                                                  | Delivered by          |
| -------------------------------------------------------------------------------------------------------- | --------------------- |
| The measurement build's timing of R4 (d), R6 and B3 (step 2)                                             | #81                   |
| The app's restore flow (step 3)                                                                          | #2 (service), #4 (UI) |
| Rows for `annotation`, `measurement`, `calibration`, `photo_alignment` and `setting` (for a full result) | #80                   |

## 1. Create the backup on a computer

From `packages/home-core`, after `pnpm install`:

```bash
pnpm exec tsx src/testing/measurement-backup.ts --out ~/heimro-measurement.zip
```

The command fills a fresh database in a temporary folder, runs the real backup steps B2–B7 on it
(B3's checks included) and writes the archive. It never overwrites an existing file. It prints
the schema version, the rows and trashed rows per table, the number of stored files, the database
size and the archive size; copy these lines into the record. With the defaults it takes well
under a minute on a laptop and ends at about 1.4 million `change_log` entries, a database of
about 270 MB and an archive of about 320 MB. `--seed <n>` gives another data set
of the same size; the record names the seed if it is not the default (1).

The archive is synthetic, but it is never committed and never attached to an issue (ADR-0018 §3,
"What is published"); delete it after the measurement.

## 2. Prepare the devices

- iPhone 12 and Pixel 6, each with a release build of the app.
- On mains power; Low Power Mode (iOS) and battery saver (Android) off.
- The measurement build (#81) logs the times taken in JavaScript around the calls: the whole
  synchronous block after R4 (a) and, within it, R4 (d) and R6 of the restore; the same for B3 of
  the backup. It logs only times, sizes and counts, never row contents, stored file paths or URIs.
- Copy the archive to the device (iOS: the Files app; Android: `adb push` to `Download/`).

## 3. Measure

Three runs per device and operation, each after a cold start of the app:

1. **Restore:** restore the archive through the app's restore flow (#2, #4). Record the time of the whole
   synchronous block, of R4 (d) and of R6, and whether Android's "app not responding" dialog
   appeared.
2. **Backup:** right after the restore the device holds the data set; start a manual backup and
   record the time of B3 (the whole synchronous block, R4 (d), R6), and whether the dialog
   appeared. The safety backup a restore makes (R8) runs the same B3; record it too if the build
   logs it.

The longest of the three runs counts. The threshold is met when every block is shorter than 5 s.

## 4. Record the result

Write into the device test issue (#9): device, OS version, build, the printed lines of step 1
(rows per table, database size), every run's times and whether the dialog appeared. As long as
the data set lacks the tables of #80, mark the record "preliminary, without `annotation`,
`measurement`, `calibration`, `photo_alignment` and `setting`": it does not meet the ADR-0018 §3
criterion, and the measurement is repeated with the full data set. If a block
takes 5 s or longer, ADR-0018 §4 applies: the measurement does not pass, and a new issue with
`needs-decision` and an ADR proposal follows.
