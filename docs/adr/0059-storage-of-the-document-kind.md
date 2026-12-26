# ADR-0059: Storage of the kind of a document

- **Status:** Proposed
- **Date:** 2026-12-26
- **Scope:** home-core (`document.kind`, its value list, the migration of #468, the document
  repository of milestone 16 and the backup check ADR-0012 R6)
- **Decided by:** planner (agent), 2026-12-26, review by reviewer and security-reviewer in the PR
- **Founder gate:** no
- **Related:** [ADR-0011](0011-data-access-migrations-and-storage.md) (point 4, the schema version;
  point 10, enum values; point 11, additive changes),
  [ADR-0012](0012-backup-format-and-restore.md) (§2 version rules, R5, R6, §11, §12),
  [ADR-0014](0014-restore-check-failure-mapping.md) §4 (reason `enum`),
  `packages/home-core/CLAUDE.md` → "Database" and "Compatibility with data on devices"; issue #463,
  idea #174, milestone 16 "Dokumente, Garantien und Kontakte" (proposal #455); the migration is
  #468

## Context

Milestone 16 lets a user file quotes, contracts, invoices and manuals as a photo or a PDF (idea
#174). The app has to tell these apart: the document tab filters by kind, and the sum in a
contact's detail counts invoices only, never quotes or contracts (#455).

The table `document` exists since migration 0002 and has no column for this. `document.file_type`
(`image`, `pdf`) describes the stored file, not what the document is, and stays as it is.

The value becomes permanent with the first row written: it goes into the database on the device
and into every backup. No app version up to schema version 6 has a document repository, so no
device holds a `document` row the app wrote; rows of older schema versions exist in backups made
by tests (the golden backups) and could exist in a crafted backup. The decision still has to say
what such a row holds after the upgrade.

To be fixed before the migration of #468: the column, its values, what existing rows and new
documents without a choice hold, how older app versions react, and what happens to an unknown
value.

## Decision

### 1. Column and values

- The column is **`document.kind`**, added as `TEXT NOT NULL DEFAULT 'other'`. The Drizzle key is
  `kind`, as for `annotation.kind` and `event.kind`.
- The name contains no `path`, `uri`, `url` or `file_`, so the naming rule for file path columns
  (ADR-0012 §1) and the test in `src/schema/schema.test.ts` do not apply to it, and
  `NOT_A_FILE_REFERENCE` there stays unchanged.
- The values are fixed, English, lower case:

  | Stored value | Meaning                                  | German label (i18n) |
  | ------------ | ---------------------------------------- | ------------------- |
  | `quote`      | an offer for work or goods, not yet owed | Angebot             |
  | `contract`   | an agreement, e.g. with a contractor     | Vertrag             |
  | `invoice`    | a bill or receipt for something paid for | Rechnung            |
  | `manual`     | instructions for a device or a material  | Anleitung           |
  | `other`      | none of the above, or not stated         | Sonstiges           |

- The list lives in `src/entities/document.ts` as the frozen list `DOCUMENT_KINDS` with the type
  `DocumentKind`, next to `DOCUMENT_FILE_TYPES`. The column is declared with
  `text('kind', { enum: DOCUMENT_KINDS })`, which types it and writes no CHECK (ADR-0011 point 10).
- Values are never renamed or removed, and a value keeps its meaning. A new value comes with a
  migration that raises the schema version (ADR-0011 point 10). Labels are i18n texts and may
  change without a migration.
- The column is plain text, not JSON: it is classified in `PLAIN_TEXT_COLUMNS`. It gets no index;
  the existing indexes on property, room and date serve the lists, and an index can be added later
  as an additive change.

### 2. Rows that exist before the migration

- Every existing row, trashed ones included, reads `other` after the migration. SQLite takes the
  value from the column default; the migration contains no `UPDATE`.
- `other` says "none of the named kinds, or not stated". So the app never shows such a document as
  an invoice or a contract, and it never counts it in a sum of invoices. The app does not guess a
  kind from the title, the vendor, the amount or the file.
- The user can set the kind of such a document like any other field.

### 3. A new document without a kind

- Only the title is required. A create without a kind stores `other`.
- The repository writes the value explicitly in every create, `other` when the input leaves it
  out; it does not rely on the SQL default. The default exists for the rows of §2 and for the
  additive migration.
- The kind can be changed to any of the five values at any time. It cannot be cleared: the column
  is `NOT NULL`, and `other` is the value for "not stated".
- A write with a value outside the list is refused before any SQL: as a validation issue for input
  in the repository, and as `unknownEnumValue` by the write helpers. Nothing is written.

### 4. The migration

- One generated migration in #468 with the statement drizzle-kit writes for the new column:
  ``ALTER TABLE `document` ADD `kind` text DEFAULT 'other' NOT NULL``. No table rebuild, no
  `UPDATE`, no `DROP`, no `RENAME` (ADR-0011 point 11: a new column with a constant default).
- It raises the schema version by one (to 7, if no other migration is merged first). #468 picks
  the permanent file name. Once merged it never changes.
- The same migration carries the new contact trades of #468. They need no SQL and no decision
  here: ADR-0011 point 10 covers a new enum value, and the raised version covers both.
- The runner applies it in its transaction after the pre-migration copy (ADR-0011 points 4 and 6).
  If it fails, the transaction rolls back and the database stays at the previous version with
  every row unchanged.
- The format of `change_log` does not change. An update of the kind lists the column name `kind`
  in `changed_fields`, like any other column.

### 5. Older app versions

- An app without this migration meets a database with it only after a downgrade: the start ends
  with `database-newer-than-app` and safe mode (ADR-0011 points 4 and 7). It reads and writes no
  document.
- A backup made at the new schema version is refused by an older app as `backup-newer` before
  anything is extracted (ADR-0012 §2). Nothing on the device changes.
- So no app version reads a `document` row without knowing the column, and none has to guess a
  kind.

### 6. An unknown stored value

A value outside `DOCUMENT_KINDS` (also a known value in another case, such as `Invoice`) cannot
come from a legitimate path (§3, §5). It can come from damage outside home-core or from a crafted
backup.

- **Read:** the document repository checks the stored kind of every row it returns with
  `readEnumValue`. An unknown value fails the read with `DatabaseError` `unknown-enum-value`,
  naming table, row ID and column, never the value. It is never mapped to `other` or to any other
  value, so a later save cannot overwrite its meaning. An update of such a row is refused and
  writes nothing, even if the patch sets a known kind (as for `photo.stage`).
- **Restore:** R6 checks the staged copy, trashed rows included, against the current list. One
  unknown value fails the restore as `backup-corrupted` with reason `enum`, naming table, column
  and count. The live data stays untouched, and the backup file is never changed.
- **Backup:** B3 runs the same check on the working copy, so a live database with an unknown value
  fails every backup of it until the row is gone (`packages/home-core/CLAUDE.md` → "Database").
- R6 needs no code for the new column: `ENUM_COLUMNS` (`src/schema/column-kinds.ts`) is derived
  from the Drizzle tables and picks it up. `NULL` in the column is rejected by R6's storage-type
  check, since the column is `NOT NULL`.

### 7. Older backups, and the tests that prove it

- A backup of an older schema version stays restorable: R5 migrates the staged copy with the
  bundled migrations, every `document` row in it then reads `other` (§2), and R6 passes. The
  backup file itself is never rewritten.
- The backup format version stays 1. Format and schema versions are independent (ADR-0012 §2).
- #468 proves this with:
  - an **upgrade test** (pattern `src/schema/upgrade-0006.test.ts`): a file database at the
    previous version, filled through raw SQL with documents, devices, contacts and trashed rows,
    migrated with a pinned `targetVersion`. Afterwards every row, value and storage type is
    unchanged, every `document.kind` is the text `other`, and a failed run leaves the previous
    version untouched;
  - a **new golden backup** at the new schema version with at least one document of each of the
    five kinds, checked in and never changed (ADR-0012 §12);
  - the **existing golden backups** (schema versions 3 to 6), which keep restoring; any document
    row in them reads `other`;
  - R6 tests: a staged copy with every kind passes, one with an unknown value is rejected as
    `enum` with table, column and count;
  - the all-entities seed and `sqlite-schema.snapshot.txt` with the new column.
- The repository PR of milestone 16 tests the read of an unknown value (`unknown-enum-value`,
  single read and list), the refused update, a create without a kind (`other` stored) and a write
  with a value outside the list.

## Alternatives

- **Nullable column, `NULL` for existing rows and for "not stated"** – keeps "the user chose
  Sonstiges" apart from "the user chose nothing". Rejected: the app would show both the same way,
  so one meaning would have two stored forms; every filter, sum and list would need a rule for
  `NULL`; and the difference has no use in the guideline's scope. No device holds a document row
  yet, so no information is lost by the default. If a later feature needs "not yet classified"
  (e.g. a suggestion from on-device text recognition), it gets its own column or value through a
  new ADR.
- **A sixth value such as `unknown` or `unspecified`** – the same two-forms problem with a
  permanent value on top, since values are never removed.
- **Default `invoice`, because most filed documents are invoices** – would turn every existing and
  every unclassified document into an invoice and add it to the sums. This is exactly what the
  issue forbids.
- **Guess the kind in the migration from title or vendor** – a data migration over user text with
  wrong results that nobody can undo; the app does not guess.
- **Extend `document.file_type`** – it describes the stored file (`image`, `pdf`) and is
  independent of the kind: an invoice can be either. Mixing them would change the meaning of a
  stored enum.
- **Name `type`, `document_type` or `category`** – `type` and `document_type` read like
  `file_type`, which already exists in the same table; `category` is the word for materials.
  `kind` matches `annotation.kind` and `event.kind`.
- **A table of kinds with a foreign key, or kinds the user creates** – out of scope (#463), and it
  would make the invoice sum depend on user data. Fixed values keep the meaning stable across
  devices and backups.
- **A CHECK constraint on the column** – SQLite cannot alter a CHECK, so a sixth value would need a
  table rebuild (ADR-0011 point 10).
- **A comment-only migration with the value in a JSON or text field that exists** – no free column
  exists, and a hidden encoding would escape the enum check of R6.

## Consequences

- **Easier:** the document repository, the form, the filter by kind and the invoice sum have a
  fixed value set and never handle "no value". R6 and the write helpers check the column without
  new code.
- **Harder:** `other` cannot tell a deliberate "Sonstiges" from a document nobody classified. The
  default `'other'` is part of the table definition for good, since changing a default is a table
  rebuild (ADR-0011 point 11).
- **Residual risk:** a crafted backup can carry a valid but wrong kind (a quote stored as
  `invoice`). Effect: a wrong label, filter result or sum on the user's own device; no other data
  is affected, and the user can correct the kind.
- **Residual risk:** a single row with an unknown value, from damage outside home-core, fails the
  reads that return it and every backup until it is gone. This is the existing rule for every enum
  column (ADR-0011 point 10), not a new risk of this column; the way out is the restore of a sound
  backup.
- **Public API:** `DOCUMENT_KINDS` and `DocumentKind` become exports of home-core in the PR that
  needs them, listed there.
- **Rule file:** the list of enum value lists in `packages/home-core/CLAUDE.md` → "Database" does
  not name `DOCUMENT_KINDS` yet. Adding it is a founder edit; the PR of #468 supplies the text.
- **Re-examine** when users need kinds of their own, when a document may hold several files, or
  when a feature needs to know that a document was never classified.

## Hard limits

- **Cost:** no new dependency, service or account.
- **User data:** the value stays in the local database and in backups the user makes; no network
  traffic, no telemetry. It is one of five fixed words, no secret or token (ADR-0012 §11), and no
  file path. Errors name table, row ID, column and count, never a stored value.
- **Security:** the value is untrusted on read and on restore: checked byte for byte against the
  list, never mapped or repaired silently, and an unknown value never reaches the UI as a kind.
  The migration is additive and runs in the runner's transaction after the pre-migration copy.
- **No prompt injection:** the column holds a fixed word only; no free text enters it.
