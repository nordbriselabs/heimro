# ADR-0062: Storage of label photos and new material categories

- **Status:** Proposed
- **Date:** 2027-01-02
- **Scope:** home-core (`photo.stage`, `material.category`, `material.label_photo_id`, the migration
  of #606, the cascade and restore of materials) and the screens of milestone 17 that show them
- **Decided by:** planner (agent), 2027-01-02, review by reviewer and security-reviewer in the PR
- **Founder gate:** no
- **Amends:** [ADR-0026](0026-purge-and-orphaned-files.md) points 1 (which rows form a group), 2 and
  6, for one reference only: `material.label_photo_id` to a label photo (§5 and §6 below). The purge
  rules stay unchanged.
- **Related:** [ADR-0011](0011-data-access-migrations-and-storage.md) (points 4, 7, 8, 10, 11),
  [ADR-0012](0012-backup-format-and-restore.md) (§2, R5, R6),
  [ADR-0027](0027-camera-import-and-photo-processing.md),
  [ADR-0035](0035-durable-stored-file-before-its-row.md),
  [ADR-0059](0059-storage-of-the-document-kind.md); issue #604, proposal #595, points 5 and 6 of #6

## Context

Milestone 17 lets a user record materials with a photo of their label, and adds three categories.
What exists today (read in the code at `49ffc16`):

- `photo.stage` knows `shell`, `before_plaster` and `finished` (`PHOTO_STAGES`); it is `NOT NULL`.
  `material.category` knows `paint`, `tile`, `flooring`, `wallpaper` and `other`.
- `material.label_photo_id` exists since migration 0002: nullable, a foreign key to `photo`, with
  an index that is not unique. There is no material repository and no material screen, so no app
  version has written a `material` row. Such rows exist only in test data and could exist in a
  crafted backup.
- A `photo` always names its property, and optionally a room and a wall. No normal change moves it
  to another one; only a restore and a final delete can clear `room_id` and `wall_id` (ADR-0026
  points 2 and 6).
- `material.label_photo_id` is a `link` in `PURGE_REFERENCE_RULES`, and the soft-delete cascade
  never follows a link. With today's engine:
  - deleting a material, or the wall it is on, would leave its label photo active, without an
    active material;
  - deleting a room takes both, since both carry its `room_id`;
  - deleting a label photo on its own leaves `label_photo_id` as it is until the photo is purged,
    which then sets it to NULL.
- Nothing points from a photo to its material.

To be fixed before code: the stored values, where label photos are left out, how older app versions
react, whom a label photo belongs to, and what happens to it on every delete, restore and replace.

## Decision

### 1. Stored values

- `photo.stage` gets **`label`**, German label "Etikett". It is the only stage that is not a
  building stage: the photo documents a material, not a wall.
- `material.category` gets three values:

  | Stored value    | Meaning                                       | German label (i18n)  |
  | --------------- | --------------------------------------------- | -------------------- |
  | `grout_sealant` | grout, silicone, acrylic and other joint fill | Fugen und Silikon    |
  | `plaster`       | plaster and filler on walls and ceilings      | Putz                 |
  | `wood_finish`   | wood preservative, glaze, oil and varnish     | Holzschutz und Lasur |

- The values are permanent (ADR-0011 point 10). Labels are i18n texts and may change. The order of
  choices in the app is the app's; `other` is shown last.
- `PHOTO_STAGES` holds all four stages, since R6, the write helpers and the reads check against it.
  A second frozen list holds the three building stages. Everything that offers or groups stages for
  a wall photo uses that second list.

### 2. Migration and older app versions

- One **comment-only migration** (`db:generate --custom`, as 0006) raises the schema version by
  one, to 8 unless another migration is merged first. No table, default or row changes, so every
  existing row keeps its value. There is no `CHECK` to change.
- **A backup with the new schema version in an older app:** R1 reads the manifest, finds
  `schema_version` higher than its own and answers `backup-newer` ("update the app") before
  anything is extracted. Nothing on the device changes. This holds for every backup of that version,
  also one that uses none of the new values.
- **A database with the new version in an older app** (after a downgrade): `database-newer-than-app`
  and safe mode. No repository runs, so nothing is misread or overwritten.
- **Why the version must rise:** without it, an older app would extract the backup and then reject
  it in R6 as `backup-corrupted` (reason `enum`), which tells the user that a sound backup is
  broken. On a live database, its reads would fail with `unknown-enum-value`.
- **An older backup in the new app:** R5 migrates the staged copy, R6 passes, every value is as
  before. The backup format version stays 1. #606 proves it with an upgrade test, a new golden
  backup holding every new value, and the existing golden backups.
- An unknown stored value is handled as in ADR-0059 §6: a typed error on read, `backup-corrupted`
  on restore, never mapped to another value.

### 3. A label photo belongs to exactly one material

- **Invariant: every active photo with stage `label` is the label of exactly one active material.**
  A material has at most one label photo.
- The pointer stays `material.label_photo_id`; no new column.
- The photo carries the property and the room of its material, and **`wall_id` is always NULL**,
  also when the material is on a wall. So a material can change its wall without its photo
  changing, and no wall query can find the photo. `note` stays NULL.
- Only one home-core operation creates a label photo: **set the label of a material**. In one write
  transaction it checks that the material and its chain are active, moves the previous label photo
  to the trash if it is active, inserts the new photo and points `label_photo_id` to it. A material
  is therefore created without a label photo; its input does not accept a photo ID.
- `PhotoRepository.create` refuses stage `label`, and `update` refuses a change to or from it. A
  label never becomes a wall photo, nor the other way round.
- The file goes the same way as every photo: processed without GPS data (ADR-0027), durable before
  its row (ADR-0035). The repository operation takes the place of the plain create there. If it
  fails, the transaction rolls back and the previous label photo stays active and linked.
- A link to a photo of another stage (only test data or a crafted backup) reads as "no label photo".
  The photo belongs to its wall or room and is never taken along. Setting a label then only
  repoints the link.
- A link to a label photo in the trash also reads as "no label photo", although `label_photo_id` is
  still set.

### 4. Where label photos do not appear

- **Wall photos:** `listByWall`, `listByRoom`, `listByProperty` and `listWallSummariesByRoom` leave
  out stage `label`, so the number of photos on a wall and its newest photo never contain one. Only
  the exact value is left out: an unknown stage still fails the read.
- **Before/after:** alignments need two photos with the same wall that is not NULL. A label photo
  has none, so it can be neither base nor overlay.
- **Cover photo:** `setCoverPhoto` refuses a label photo as `assignment-mismatch` (`property`,
  `cover_photo_id`) and writes nothing.
- **Choices:** saving and editing a wall photo offer the building stages only. No markings,
  measurements or calibration are offered on a label photo.
- **Counts in delete dialogs:** a label photo is never counted under "Fotos". Dialogs for a room,
  floor, wall or property, the final delete of one group and "Papierkorb leeren" name them on their
  own, e.g. "5 Fotos, 3 Materialien, 2 Etikettfotos", so the user still learns about every photo that
  goes. The dialog of a single material says that its label photo goes along. The engine keeps
  counting rows per table, since the final delete compares those counts with what the user
  confirmed; the number of label photos comes in addition.
- It appears on its material's page, and in the trash as "Etikett" with its date.

### 5. Delete and final delete

- **The cascade takes the label photo with its material**, whether the material is the root or goes
  along with a wall, room, floor or property: after the cascade has collected its rows, it adds
  every active photo with stage `label` that a collected material names, unless an active material
  outside the cascade names it too (only in damaged data), and then whatever hangs on that photo.
  All rows carry the same `trash_group_id`, in one transaction. `label_photo_id` stays as it is.
- `material` becomes a cascade root.
- A label photo that is already in the trash on its own keeps its own group (ADR-0026 point 1).
- **Final delete of a material:** material and label photo are members of one group and go together.
  The purge rules need no change. The photo's file is deleted afterwards by the rules of ADR-0026
  points 4 and 5, so only if no other row names it. If a label photo is purged on its own,
  `label_photo_id` becomes NULL as today.

What each action does:

| Action                                 | Label photo                                                                  |
| -------------------------------------- | ---------------------------------------------------------------------------- |
| Delete the material                    | goes to the trash in the material's group                                    |
| Delete the wall, room, floor, property | goes to the trash in the same group as the material                          |
| Restore such a group                   | comes back with the material, still linked                                   |
| Delete such a group for good           | row goes with the material, then its file                                    |
| Remove the label photo                 | to the trash as its own group; `label_photo_id` stays, so restore reattaches |
| Replace the label photo                | the old one to the trash as its own group; the link names the new one        |

### 6. Restore

- **A group with the material in it** follows ADR-0026 point 6. If the room is still in the trash,
  the restore is blocked and names it. If only the wall is, the material comes back without a wall
  and the app says so. The label photo comes back in both cases exactly when its material does.
- **A label photo that is its own group** (removed or replaced) must not come back without a
  material. Before any write the restore checks which material names it:
  - an **active** material: the photo comes back and is its label again;
  - a material **in the trash**: `restore-blocked`, naming `material.label_photo_id` and the root of
    the material's group. The existing dialog offers to restore that first;
  - **none** (it was replaced, or its material was deleted for good): the plain restore is refused
    with the new typed error `label-photo-without-material`, and nothing is written. The photo stays
    in the trash until its normal deadline.
- For that last case home-core offers **restore to a material**: the user picks an active material
  of the photo's room. In one transaction the photo is restored, linked to it, and that material's
  current label photo goes to the trash as its own group. So replacing by mistake can be undone, and
  the undo can be undone too. If the photo's room is in the trash, it has to be restored first. If
  the room has been deleted for good, no material can match, and only the final delete is left; the
  trash says so.
- The check applies only when the label photo is the **root** of the group. A larger group with an
  inconsistent label photo (damaged data) is restored as it is, so one bad row never keeps a whole
  room in the trash.

## Alternatives

- **One of the existing stages for labels** – needs no new value, but label photos would show up
  between wall photos, in the comparison and in every count, and could not be told apart later.
- **A column `material.label_file_path`** – no photo row at all. It would need its own size, date,
  processing and missing-file handling, and a replaced label could not go to the trash, since the
  trash holds rows, not files.
- **A new column `photo.material_id` instead of `label_photo_id`** – the cascade would work without
  a special rule, and a replaced photo would know its material. Rejected: `label_photo_id` is in
  every database and cannot be dropped soon, so the same fact would have two places that can
  disagree. As an `assignment`, a restore would clear it and create exactly the loose photo this ADR
  rules out; as a `parent` it cannot be nullable.
- **Classify `label_photo_id` as `assignment` or `parent`** – the cascade runs from the referenced
  row to the referencing one. Deleting a label photo would then delete its material.
- **Give the label photo the material's `wall_id`** – deleting a wall would take it without a new
  rule, but deleting only the material would not, changing the wall would have to change the photo,
  and every wall query would find it.
- **Delete a replaced photo for good at once** – simplest, but one wrong tap would destroy a photo
  that exists nowhere else.
- **Restore a replaced photo without a material and list such photos somewhere** – needs a new place
  in the app that is empty for almost everyone, and a state every later feature has to handle.
- **Let several materials share one label photo** – each delete and replace would have to ask who
  else uses it. The user takes a second photo instead; #617 does not copy the label photo either.
- **A unique index on `label_photo_id`** – would fail the migration on a database or backup with a
  duplicate. The repository operations already keep the rule.
- **Names:** `grout` or `silicone` names only half of its category; `varnish` and `stain` name only
  one product of theirs; `sticker` for `label` is not what the column is called.

## Consequences

- **Easier:** wall screens, comparison and cover never meet a label photo. The app can rely on one
  rule: an active label photo has an active material.
- **Harder:** the cascade gets its first rule that follows a link, and the restore its first check
  of a link. Both are limited to this one reference and stage `label`. Every later way to delete or
  restore must go through the same engine.
- **Moving a material to another room** is not possible today. A feature that adds it must also
  move the label photo, and change the rule that a photo never changes its room.
- **Order:** no label photo can be taken (#612) before the cascade and restore rules (#608) are
  merged.
- **Older app versions** reject every backup of the new version, even one without a new value. This
  is the price of every schema version.
- **Residual risk – damaged or crafted data:** R6 checks values and foreign keys, not the invariant
  of §3. A crafted backup can hold an active label photo without a material. No screen lists it, but
  it is not lost: it stays in backups with its file and goes with its room, where the dialog counts
  it. One without a room goes only with its property. No path of the app creates this state.
- **Residual risk – categories:** materials in `other` are not moved to the new categories; the app
  does not guess. The user can change the category.
- **Tests:** #606 covers §1, §2 and §4. #607 and #608 test every row of the table in §5 and every
  case of §6, each with a check of the invariant over all rows, a failure in the middle that leaves
  everything as it was, and a wall deleted with a material on it.
- **Rule file:** `packages/home-core/CLAUDE.md` asks that `label_photo_id` is active and in the same
  Property. §3 is stricter (same room, stage `label`, one material). Adding this there is a founder
  edit.
- **Re-examine** when a material may have several photos, when materials can change rooms, or when
  partner sharing merges rows from two devices, since a merge can break the invariant.

## Hard limits

- **Cost:** no new dependency, service or account.
- **User data:** photos and values stay in the local database, in `files/` and in backups the user
  makes. No network traffic, no telemetry. Label photos lose their GPS data like every photo.
  Errors name tables, columns and IDs, never a value or a path.
- **No data loss:** the migration changes no row. Replacing and removing go to the trash, never
  straight to deletion, and each action is one transaction.
- **Security:** stored values are untrusted on read and on restore and are checked against the fixed
  lists. Files are still deleted only by the rules of ADR-0026 point 4.
- **No prompt injection:** the new values are fixed words; no text on a label is read.
