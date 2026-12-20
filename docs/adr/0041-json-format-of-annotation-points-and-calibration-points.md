# ADR-0041: JSON format of annotation points and calibration points

- **Status:** Proposed
- **Date:** 2026-12-20
- **Scope:** home-core (`annotation.points`, `calibration.point_a`, `calibration.point_b`; the
  write helpers, the repositories of milestone 13 and the backup check ADR-0012 R6)
- **Decided by:** planner (agent), 2026-12-20, after review by reviewer, security-reviewer
- **Founder gate:** no
- **Related:** [ADR-0011](0011-data-access-migrations-and-storage.md) (point 10, enum values and
  the schema version), [ADR-0012](0012-backup-format-and-restore.md) (R6 and its alternative
  "Every input validator in R6"), [ADR-0027](0027-camera-import-and-photo-processing.md) §2
  (stored pixels are upright), `packages/home-core/CLAUDE.md` → "Database", rules (a) and (b);
  issue #211, milestone 13 "Leitungen einzeichnen" (proposal #205)

## Context

Milestone 13 builds drawing on wall photos (spec F4): lines, polylines and points, measurements
and a reference measurement (calibration). Three JSON columns carry the geometry. They exist since
migration 0001 as `TEXT NOT NULL`, and no value has been written yet: `JSON_COLUMN_SCHEMAS` is
empty, so the write helpers refuse every value and R6 rejects every backup row of these tables
(default-reject, rule (a)). The first writer fixes the format, and from then on it lives on
devices and in backups for good ("Stored formats never change in place").

What must be fixed before that writer exists:

- the structure of each column, the coordinate system and the allowed numbers;
- how many points each kind may have;
- how a format evolves, and what reading and restoring do with a version they do not know;
- how this stays compatible with existing data and backups.

`measurement` has no JSON column (`reference`, `distance_cm`, `is_estimated` are covered by the
existing storage rules), and `photo_alignment.transform`/`control_points` belong to F7, a later
milestone. Neither is decided here.

## Decision

### 1. Coordinates

- A point is a JSON object `{"x": <number>, "y": <number>}`, normalised to the stored photo file:
  `x = pixelX / photo.width_px`, `y = pixelY / photo.height_px`, origin at the top left corner,
  `x` to the right, `y` downwards. `0` and `1` are the edges and are allowed.
- The reference is the stored file, whose pixels are upright and carry no orientation tag
  (ADR-0027 §2). The stored file is never replaced, cropped or rotated after import; a feature
  that does any of that needs a new ADR, because it would have to transform every stored point.
- Every number is a JSON number that parses to a finite value with `0 <= value <= 1`. `NaN` and
  `Infinity` cannot be written as JSON, but `1e400` parses to `Infinity`, so the check is on the
  parsed value (`Number.isFinite`). `-0` is accepted and written as `0`.
- Writers round each coordinate to 6 decimal places (`Math.round(v * 1e6) / 1e6`) before
  validation. That is about 0.003 px on the 3000 px long edge of ADR-0027, and keeps every number
  at most 8 characters. Readers never round: a value with more digits (only possible from a
  crafted backup) is read as it is, and changes only when the user saves new points for that row.

### 2. `annotation.points`

```json
{
  "v": 1,
  "points": [
    { "x": 0.125, "y": 0.5 },
    { "x": 0.75, "y": 0.5 }
  ]
}
```

- `v`: the format version, the integer `1`.
- `points`: an ordered array of 1 to 200 points; order is the drawing order (a polyline's path).
- The column schema (the one in `JSON_COLUMN_SCHEMAS`, used by the write helpers and by R6) checks
  only the column: `v` is `1`, `points` has 1–200 points, every number follows §1.
- The count per `annotation.kind` is a rule across columns, checked by the annotation repository
  on every write and every read:

| `kind`     | Points | Meaning                                  |
| ---------- | ------ | ---------------------------------------- |
| `point`    | 1      | socket, connection, valve                |
| `line`     | 2      | start and end of a straight utility line |
| `polyline` | 2–200  | a utility line with up to 198 corners    |

- Equal consecutive points are allowed (a double tap is harmless and changes no meaning).
- 200 points of 8-character numbers are about 6 KB, far below `TEXT_VALUE_MAX_BYTES` (1 MiB), so
  no value the schema accepts is refused as `valueTooLarge`.

### 3. `calibration.point_a` and `calibration.point_b`

```json
{ "v": 1, "x": 0.1, "y": 0.9 }
```

- Each column holds one point of §1 plus `v`, the integer `1`. This is the spec's `{x, y}` (#40)
  with a format version.
- The calibration repository refuses, on write, two points that are equal after rounding: the
  estimate divides by their distance. Code that estimates a distance treats a stored calibration
  with zero distance (only possible from a crafted backup) as no calibration and shows no value;
  it never divides by zero and never changes the row.

### 4. Validation in one place

- One Zod schema per column, registered in `JSON_COLUMN_SCHEMAS`, with `z.object` (unknown keys
  stripped, rules of `packages/home-core/CLAUDE.md` → "Untrusted input"), `z.literal(1)` for `v`,
  a finite number check with bounds for each coordinate and `z.minLength(1)` and
  `z.maxLength(200)` checks on the `points` array. The same schema serves the write helpers, the repository reads
  and R6, so home-core never writes a value that a later backup check rejects.
- Writers serialise from the typed value with `JSON.stringify` of an object whose keys are
  exactly those of the format (`v` first). They never store text they did not build themselves.
- Errors carry codes and locations, never a value or a Zod message.

### 5. Format versions

- `v` is part of every value from the first write; there is no unversioned form.
- A value of version 1 keeps its meaning forever. A change of keys, coordinate system, limits
  (also a higher point cap) or meaning is a new version `2`. Within version 1, no key is ever
  added.
- A new version comes with a migration that raises the schema version (`db:generate --custom`,
  comment-only if nothing else changes), like a new enum value (ADR-0011 point 10). So an older
  app treats a database or backup that may hold the new version as newer (`database-newer-than-app`,
  ADR-0012 §2) and never sees a version it does not know through a legitimate path.
- The app keeps the reader for every version it ever wrote. The column schema becomes a union of
  all known versions. Converting old values to a new version happens only in a data migration with
  a test over existing rows (`fillVersionN`), never on read and never on an unrelated save.
- The schema of a version is never tightened (ADR-0012, alternative "Every input validator in
  R6"): stricter rules go into the writer or into a new version, so every backup that once passed
  R6 still passes.

### 6. Unknown version or invalid value

- **Reading:** a row whose JSON does not parse, fails the column schema (an unknown `v`
  included), or breaks the count rule of §2 fails the read with the typed error
  `invalid-stored-value` (table, row ID, column; a `reason` code, never the value). It is never
  mapped to a default, cut to fit, or dropped from the result without an error, following the
  rule for unknown enum values (ADR-0011 point 10). An update of such a row is refused and writes
  nothing; moving the row to the trash, restoring it from the trash and the purge do not parse the
  JSON and keep working, so the user can always remove a broken marking.
- **Restore:** R6 checks every staged row, trashed ones included, against the column schema of
  the app's version. A value that fails it, an unknown `v` included, fails the restore as
  `backup-corrupted`, naming table, column and count; the live data stays untouched (R1–R7 work
  only on the staging copy). Nothing is corrected. The backup file is only read, never changed,
  so it stays readable by every app version that knows its format.
- **Backup:** B3 runs the same checks. Since the writers use the same schema, a stored value fails
  B3 only after damage outside home-core, which ADR-0012/ADR-0013 already report.
- The count rule of §2 is not part of R6: R6 checks columns, and reading relies on it only through
  the repository, which reports the error. A crafted backup with a wrong count restores and then
  shows that one marking as an error the user can delete; no other data is affected.

### 7. Compatibility and rollout

- No table or column changes: the columns exist since migration 0001.
- Today no device and no backup holds a row of `annotation`, `calibration` or `measurement`
  (default-reject, rule (a); `measurement` needs an `annotation`), so there is no old value to read or migrate.
- The PR that registers the schemas adds the comment-only migration of rule (b) that raises the
  schema version. An app without the schemas then rejects a backup from the new app as newer
  instead of `backup-corrupted`, and the new app restores every older backup unchanged.
- That PR adds a golden backup with drawing rows for the new schema version (ADR-0012 §12) and
  tests for: every bound (0, 1, just outside, `1e400`, `-0`), 0/1/200/201 points, each kind's
  count, an unknown `v`, a missing `v`, extra keys, non-JSON and deeply nested JSON (the
  `RangeError` of `JSON.parse`, rule in "Database").

## Alternatives

- **Pixel coordinates** – tie the data to one image size; the spec requires normalised values so
  markings fit at any size and in the PDF.
- **Arrays `[[x, y], …]` instead of objects** – about 40 % smaller, but differs from the spec's
  `{x, y}` for calibration and is easier to misread (order of `x` and `y`). 6 KB per annotation
  makes size irrelevant.
- **No version field, the schema version alone** – a value could not say what it is; a later
  version 2 in the same column would need the schema version of every row's history to read it,
  and a backup or exported row would lose that context.
- **Kind stored inside the JSON** – the count check would fit into R6, but `kind` would live in
  two places that can disagree; the column `annotation.kind` stays the single source.
- **Count rule in R6** – R6 checks columns one by one (`checkJsonColumnValue`); a cross-column
  check needs its own R6 step and would block a whole restore for one marking the user can delete.
- **No cap on points** – untrusted input needs a cap on every array (`packages/home-core/CLAUDE.md`
  → "Untrusted input"); 200 is far above a real polyline and keeps every value small.
- **Clamp out-of-range values on read** – a silent correction; a later save would overwrite the
  stored meaning.

## Consequences

- **Easier:** the first writer and its Zod schemas have a complete specification; reads, writes,
  B3 and R6 share one schema per column; a later format change has a fixed path.
- **Harder:** every format change costs a new version, a schema-version migration and a reader
  kept forever. A user who needs more than 200 points in one polyline must draw two.
- **Residual risk:** a crafted backup with a wrong point count per kind passes R6 and shows up
  as one unreadable marking (§6). Accepted: it affects only that row, and the user can delete it.
- **Re-examine** when photos can be cropped or rotated after import, when F7 transfers markings
  between photos (it writes `annotation.points` on other photos and may need its own rules), or
  when 200 points prove too few.

## Hard limits

- **Cost:** no new dependency, service or account; Zod is already in use.
- **User data:** the values stay in the local database and in user-made backups; this ADR adds no
  network traffic, no telemetry, no secret or token (ADR-0012 §11) and no file path (rule
  "No JSON column holds a stored file path"). Errors never contain coordinates.
- **Security:** every value is untrusted on read and restore: size cap before parsing, parse
  errors caught, caps on arrays, finite-number and range checks, no unknown key kept, no value in
  an error. Nothing is corrected silently.
- **No prompt injection:** the columns hold numbers and a version only; no free text from outside
  enters them.
