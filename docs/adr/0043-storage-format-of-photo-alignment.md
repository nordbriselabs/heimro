# ADR-0043: Storage format of photo alignment

- **Status:** Proposed
- **Date:** 2026-12-21
- **Scope:** home-core (`photo_alignment.transform`, `photo_alignment.control_points`,
  `photo_alignment.error_px`; the write helpers, the alignment repository, the transfer of
  markings and the backup check ADR-0012 R6 of milestone 14)
- **Decided by:** planner (agent), 2026-12-21, review by reviewer and security-reviewer in the PR
- **Founder gate:** no
- **Related:** [ADR-0041](0041-json-format-of-annotation-points-and-calibration-points.md)
  (coordinates, versions, broken values; this ADR follows it wherever it does not say otherwise),
  [ADR-0011](0011-data-access-migrations-and-storage.md) (point 10, the schema version),
  [ADR-0012](0012-backup-format-and-restore.md) (R6),
  [ADR-0027](0027-camera-import-and-photo-processing.md) §2 (stored pixels are upright),
  `packages/home-core/CLAUDE.md` → "Database", rules (a) and (b); issue #246,
  milestone 14 "Vorher/Nachher-Überlagerung" (proposal #242)

## Context

F7 lays an overlay photo (usually the shell) over a base photo (usually the finished wall) of the
same wall. The user sets the same two control points on both photos, the app derives translation,
rotation and scale, the user can fine-tune by pinch, rotate and pan, and the markings of the
overlay can be transferred to the base photo (spec F7, A-F7-1, A-F7-2).

The table `photo_alignment` exists since migration 0001 with `transform TEXT NOT NULL`,
`control_points TEXT NOT NULL` and `error_px REAL NOT NULL`; at most one active row per ordered
pair (`base_photo_id`, `overlay_photo_id`). No value has been written yet: the two JSON columns
have no entry in `JSON_COLUMN_SCHEMAS`, so the write helpers refuse every value and R6 rejects
every backup row of the table (default-reject, rule (a)). The first writer fixes the format for
good, and it goes into backups.

To be fixed before that writer exists: the model of the transform, the structure and bounds of
both JSON columns, what `error_px` measures, the warning thresholds, versions and broken values,
and compatibility with existing data and backups.

## Decision

### 1. Model: a two-point similarity transform in pixels of the stored files

- The alignment maps a point of the overlay photo to a point of the base photo by translation,
  rotation and a uniform scale (similarity transform, no mirroring, no perspective).
- It is defined in **pixels of the stored files** (upright, never changed after import; ADR-0027
  §2, ADR-0041 §1), not in normalised coordinates: `x` and `y` are normalised separately on width
  and height, so a rotation in normalised space would shear any photo that is not square, and the
  two photos may differ in size and aspect ratio.
- With `Wb`, `Hb` the `width_px`, `height_px` of the base photo and `Wo`, `Ho` those of the
  overlay photo, an overlay point `(xo, yo)` (normalised, ADR-0041 §1) maps to the base point
  `(xb, yb)` (normalised) as follows:

  ```text
  px = xo * Wo                      py = yo * Ho                  (overlay pixels)
  θ  = rotation * π / 180
  bx = scale * (cos θ * px - sin θ * py) + tx * Wb               (base pixels)
  by = scale * (sin θ * px + cos θ * py) + ty * Hb
  xb = bx / Wb                      yb = by / Hb
  ```

- Before any use of the formula, the geometry, the warning check of §5, the transfer of §7 and
  the repository on every create and update (§3, §4) verify that `Wb`, `Hb`, `Wo`, `Ho` are
  positive finite numbers (a number, `Number.isFinite` and `> 0`, as `isPositiveFinite` in
  `packages/home-core/src/entities/length-estimate.ts`). `photo.width_px` and `height_px` are
  `integer NOT NULL`, and R6 checks them only for `typeof = 'integer'` within ±(2^53−1)
  (`packages/home-core/src/backup/checks/storage-types.ts`), not for `>= 1`. So a crafted backup
  can bring only `0` or a negative size. A non-finite size can come only from damage outside
  home-core: SQLite keeps `±Infinity` in these INTEGER-affinity columns as a REAL (it cannot be
  converted to an integer without loss), which R6 rejects; `NaN` can never be stored, since SQLite
  stores a bound `NaN` as NULL, which `NOT NULL` refuses. The check still refuses non-finite
  values and `NaN`, since the pure functions also take sizes from callers.
- If the check fails in the geometry, the warning check or the transfer, the alignment counts as
  faulty, like a broken row (§6): no overlay placement, no warning check, no transfer. It returns
  a typed result, never throws at runtime and never divides by such a size.
- If the check fails in the repository, create and update are refused with a typed error
  (`invalid-photo-size`, without the size) and nothing is written. So setting the alignment again
  stays refused as long as one of the two photos has an invalid size; the UI says so once and
  offers no retry, so there is no loop. The user can pick another photo, or bring back a valid
  size by restoring a sound backup. Moving the alignment to the trash stays possible (§6).
- `y` points downwards, so a positive `rotation` turns the overlay clockwise on screen.
- The inverse exists for every stored value, since `scale > 0`; display and transfer may use
  either direction, both computed from the stored four numbers.

### 2. `photo_alignment.transform`

```json
{ "v": 1, "tx": 0.031, "ty": -0.0125, "scale": 1.042, "rotation": -2.35 }
```

- `v`: the format version, the integer `1`.
- `tx`, `ty`: where the overlay's top left corner lands, normalised to the **base** photo
  (`tx * Wb`, `ty * Hb` are the translation in base pixels). Finite, `-100 <= value <= 100`.
- `scale`: base pixels per overlay pixel, unitless. Finite, `0.01 <= scale <= 100`.
- `rotation`: degrees, finite, `-180 <= rotation <= 180`. Writers normalise to `(-180, 180]`
  after rounding, so the stored value lies exactly in that range (a value rounded to `-180`
  becomes `180`); readers accept `-180` (same meaning as `180`).
- Writers round `tx`, `ty`, `scale` to 6 decimal places and `rotation` to 4 decimal places
  (`Math.round(v * 10 ** n) / 10 ** n`), then normalise `rotation`, then validate; readers never
  round. At the bounds of ADR-0027 (3000 px long edge) the rounding moves a point by well under
  1 px.
- Degrees instead of radians: the bounds are exact numbers, and a value rounded to 4 places never
  leaves them (a rounded `π` would be `3.141593 > Math.PI`).
- A transform the two control points yield outside these bounds (points almost on top of each
  other, photos of wildly different size) is refused by the repository with a typed error and
  nothing is written; the UI asks for points further apart. Fine-tuning gestures are clamped to
  the bounds in the UI, so they never produce such a value.

### 3. `photo_alignment.control_points`

```json
{
  "v": 1,
  "pairs": [
    { "base": { "x": 0.12, "y": 0.4 }, "overlay": { "x": 0.1, "y": 0.42 } },
    { "base": { "x": 0.88, "y": 0.35 }, "overlay": { "x": 0.9, "y": 0.33 } }
  ]
}
```

- `v`: the integer `1`. `pairs`: exactly 2 pairs, in the order the user set them.
- Each point follows ADR-0041 §1 (finite, `0 <= value <= 1`, origin top left, 6 decimal places
  when written), normalised to **its own** photo: `base` to the base photo, `overlay` to the
  overlay photo.
- On create and update the repository first runs the size check of §1 for both photos (refused
  with `invalid-photo-size`, nothing written), then refuses two points of the same photo that are
  less than 1 % of that photo's long edge apart in pixels: the transform divides by their distance
  and becomes unstable below that. It is implemented as an accept check
  `distance >= 0.01 * max(W, H)`, never as a refuse check `distance < 0.01 * max(W, H)`, which is
  false for `NaN` and would let it through. A stored pair closer than that (only from a crafted
  backup) is read as it is; the transform is never recomputed on read.
- Four-point perspective correction would be a version `2` with 4 pairs and a different
  `transform`, through a new ADR (see Alternatives).

### 4. `photo_alignment.error_px`

- `error_px` is the larger of the two distances, in pixels of the **stored base file**, between a
  base control point and its overlay control point mapped by the stored (rounded) transform:
  `max(|T(overlay1) - base1|, |T(overlay2) - base2|)`, distances in base pixels as in ADR-0041 §3.
- Two pairs determine a similarity transform exactly, so right after setting the points the
  error is only rounding (well below 1 px). It grows when the user **fine-tunes by hand**: it then
  says how far the hand alignment has moved away from the control points. It is no measure of the
  photos' perspective difference, which two points cannot detect; that is what the scale and
  rotation warnings of §5 are for.
- The repository computes `error_px` in the same transaction from the values it writes (rounded
  transform, control points, both photos' `width_px`/`height_px`, checked as in §1 and §3), on
  every create and update; callers never pass it. It is rounded to 2 decimal places and then
  checked NaN-safe as `Number.isFinite(value) && value >= 0`; if that is false, the write is
  refused with the typed error `invalid-computed-error-px` (a new code, without the value) and
  nothing is written, so the repository never creates a broken row itself.
- Readers use the stored value. A negative or non-finite `error_px` makes the row broken (§6),
  with `reason` `invalid-error-px`. It can come only from damage outside home-core or from a
  crafted backup: R6 checks REAL columns only for `typeof = 'real'`
  (`packages/home-core/src/backup/checks/storage-types.ts`), so `-1`, `Infinity` and `-Infinity`
  pass it. R6 gets no extra rule for it in this ADR; the read check above catches such a value,
  and a wrong but valid number only changes whether a warning shows (residual risk, see
  Consequences).

### 5. Warning thresholds

The app shows a calm warning (i18n, no "safe" wording, LEITLINIE) when any of these holds;
transferring stays possible, and transferred measurements count as "approx." anyway:

| Check    | Warning when                                                           | Why                                    |
| -------- | ---------------------------------------------------------------------- | -------------------------------------- |
| Error    | `error_px > 0.02 * Wb`                                                 | A-F7-1: deviation ≤ 2 % of image width |
| Scale    | relative scale `scale * max(Wo, Ho) / max(Wb, Hb)` is `< 0.5` or `> 2` | not taken from a similar spot          |
| Rotation | `abs(rotation) > 15`                                                   | tilted camera or wrong photo pairing   |

- The relative scale compares the photos as the user sees them (long edge against long edge), so a
  smaller stored file (e.g. a small gallery import) does not trigger the warning by itself.
- The check runs only after the size check of §1; with an invalid `Wb`, `Hb`, `Wo` or `Ho` it
  shows no warning result but the faulty alignment of §1.
- The thresholds are app constants in home-core, computed from stored values on every read, never
  stored. Changing them later changes no stored data and needs no new ADR, only a PR that says so.

### 6. Versions, broken values, restore

ADR-0041 §4–§6 apply unchanged to both columns: one Zod schema per column with `z.object`,
`z.literal(1)` for `v`, finite and bounded numbers, a length check of exactly 2 on `pairs`; the
same schema for the write helpers, repository reads, B3 and R6; writers build the text with
`JSON.stringify` from the typed value (`v` first); unknown keys ignored on read; errors without
values or Zod messages. In particular:

- **Versions:** `v` is in every value from the first write. Version 1 keeps its meaning forever;
  any change of keys, bounds, model or meaning is a version `2` with a migration that raises the
  schema version. So an older app never meets an unknown version by a legitimate path: a newer
  database fails the start with `database-newer-than-app`, a newer backup fails the restore with
  `backup-newer`.
- **Broken value:** JSON that does not parse, fails the column schema (unknown `v` included), or a
  broken `error_px` (§4). It is never mapped to a default, clamped or recomputed.
- **Reads:** an alignment is read per ordered pair or per id, as one row. A broken row fails that
  read with `invalid-stored-value` (table, row id, column, `reason` code). The overlay screen then
  shows the alignment as faulty (no overlay placement, no transfer) and offers to set it again,
  which moves the broken row to the trash and creates a new one in one transaction. List queries
  (e.g. all alignments of a photo) do not fail as a whole for a broken row: as in ADR-0041 §6,
  each entry is either a valid alignment or a typed broken entry
  `{ status: 'invalid', id, reason }` without any stored value, so one broken row never hides the
  others; errors not about one row's value (a driver error) still fail the query. An `update`
  of a broken row is refused and writes nothing. Moving to the trash, restoring from it and the
  purge never parse the JSON, so a broken alignment can always be removed.
- **Restore with an unknown version or invalid value:** R6 checks every staged row, trashed ones
  included, against the column schemas of the app's version. A failure, an unknown `v` included,
  fails the restore as `backup-corrupted`, naming table, column and count; the live data stays
  untouched and the backup file is never changed. Nothing is corrected.

### 7. Using the transform for transferred markings

- A transferred marking's points are the overlay marking's points mapped by §1, rounded and
  validated as in ADR-0041 §1, then written as a new `annotation` of the base photo.
- The transfer first runs the size check of §1; if it fails, nothing is transferred.
- Each mapped coordinate is checked NaN-safe, as `!(value >= 0 && value <= 1)` or after
  `Number.isFinite(value)`, never as `value < 0 || value > 1`, which lets `NaN` through.
- If any mapped point lies outside `0–1` or is not finite, that marking is not transferred: it is
  never clamped or cut, which would change its geometry. The transfer reports how many markings
  it skipped; the others are transferred in the same transaction.

### 8. Compatibility and rollout

- No table or column change: the columns exist since migration 0001, and this ADR only fills them.
- No device and no backup holds a `photo_alignment` row today (the helpers refuse every value, R6
  rejects every row), so there is no old value to read or migrate, and every existing backup,
  the golden backups included, restores unchanged.
- The PR that registers the two schemas adds the comment-only migration of rule (b) that raises
  the schema version, so an app without the schemas rejects a backup with alignments as
  `backup-newer` instead of `backup-corrupted`.
- That PR adds a golden backup with alignment rows at the new schema version (ADR-0012 §12) and
  tests for every bound (just inside, just outside, `1e400`, `-0`), `rotation` of `-180` and
  `180`, 1, 2 and 3 pairs, an unknown and a missing `v`, extra keys, non-JSON and deeply nested
  JSON. The repository PR tests the 1 % minimum distance; `error_px` after setting points (below
  1 px) and after a hand change; create and update with a base or overlay photo of
  `width_px = 0` and of `-1` (brought in by a restore through R6) and of `Infinity` (written by
  raw SQL into the live database, as damage outside home-core), each refused with
  `invalid-photo-size`, no row written or changed; a broken row as in §6; and a restored row
  (through R6) with `error_px` of `-1` and of `Infinity` that reads as `invalid-stored-value`
  (single read and list entry) and can be moved to the trash.
- A photo with `width_px = 0`, a negative and a non-finite size yields the faulty alignment of §1
  without throwing; each PR tests this for the part it builds. `NaN` sizes are tested only in the
  pure-function tests of the size check, the geometry, the warning check and the transfer (as in
  `packages/home-core/src/entities/length-estimate.test.ts`), since no stored size can be `NaN`
  (§1). The geometry PR (#248) tests A-F7-1 and the size check of the geometry; the warning check
  PR (#256) tests the thresholds of §5 and the size check of the warning check; the transfer PR
  (#251) tests the size check of the transfer and a mapped `NaN` coordinate that is skipped.

## Alternatives

- **Four-point perspective correction (homography)** – would also fix photos taken from a
  different angle, but needs four points the user finds on both photos (more work on a phone,
  against "under 60 seconds"), has 8 parameters that can fold the image, and its
  error at the points is zero only with exactly four points as well. The spec asks for two
  points, and the team decided two points plus warnings for this MVP (#242). If device tests show
  that oblique photos often do not fit, a version `2` comes through a new ADR.
- **Transform in normalised coordinates** – simpler numbers, but a rotation there shears every
  non-square photo and depends on both aspect ratios; pixels of the stored files are exact.
- **Store a 2×3 matrix** – one general form, but it can hold shear and mirroring that the model
  forbids, so the schema would need cross-field checks; the spec's `tx, ty, scale, rotation`
  cannot hold an invalid transform.
- **Rotation in radians** – the usual unit in code, but the bound `π` is not exactly
  representable after rounding; degrees keep the bounds exact.
- **Recompute the transform from the control points on read** – would lose the user's
  fine-tuning; the transform is the source, the points are kept for re-editing and the error.
- **RMS instead of the maximum error** – with two points the maximum is the stricter and simpler
  reading of A-F7-1 ("deviation at the points").
- **Clamp transferred points to the photo** – a silent change of the marking's geometry.

## Consequences

- **Easier:** the schemas, the geometry, the repository and R6 of milestone 14 have a complete
  specification, and the warning has fixed thresholds.
- **Harder:** `error_px` grows when the user fine-tunes because a control point was set
  imprecisely, so the error warning can show although the hand alignment is better than the
  points. Accepted: the warning only informs and the user can set the points again; two points
  give no better measure without image analysis.
- **Residual risk:** a crafted backup can store a valid but wrong `error_px` or a transform that
  does not match its points. Effect: a warning shown or not shown, or a misplaced overlay; no other
  data is affected, and setting the alignment again fixes it.
- **Residual risk:** R6 checks `error_px` and the photos' `width_px`/`height_px` only for their
  storage type, so a crafted backup can restore a negative or non-finite `error_px`, or a size of
  `0` or a negative size; a non-finite size can come only from damage outside home-core, and a
  `NaN` size never (§1). Effect: the alignment reads as broken (§4, §6) or faulty
  (§1); nothing throws, no other data is affected, and the user can move it to the trash. Setting
  it again works for a broken `error_px`, but is refused while a photo size is invalid (§1). A
  range rule in R6 for these columns would be its own change.
- **Residual risk:** unknown keys survive in the stored text after a restore, as in ADR-0041
  (Consequences), bounded by `TEXT_VALUE_MAX_BYTES`.
- **Public API:** the alignment entity, its errors (`invalid-stored-value` reasons for these
  columns, `invalid-photo-size`, `invalid-computed-error-px`, the refusal of an out-of-range
  transform or too-close points) and the warning check
  are new exports of the PRs that build them, listed there.
- **Re-examine** when photos can be cropped or rotated after import, when perspective correction
  is needed, or when device tests show the thresholds of §5 warn too often or too rarely.

## Hard limits

- **Cost:** no new dependency, service or account; Zod is already in use.
- **User data:** the values stay in the local database and in user-made backups; no network
  traffic, no telemetry, no secret or token (ADR-0012 §11), no file path in a JSON column. Errors
  never contain coordinates or numbers from the row.
- **Security:** every value is untrusted on read and restore: size cap before parsing, parse
  errors caught, a fixed array length, finite-number and range checks (NaN-safe), positive finite
  photo sizes before any division, no division by a stored distance on read, nothing corrected
  silently, no value in an error.
- **No prompt injection:** the columns hold numbers and a version only; no free text enters them.
