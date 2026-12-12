# ADR-0004: Sync-ready data model

- **Status:** Accepted
- **Date:** 2026-11-19
- **Scope:** home-core

## Context

Cloud sync and sharing (e.g. with a partner or tradesperson) should be possible from v1.1 on,
without having to migrate all existing data at that point.

## Decision

Every entity gets these fields from the start (TypeScript camelCase / SQLite snake_case):

| Field       | Column       | Meaning                           |
| ----------- | ------------ | --------------------------------- |
| `id`        | `id`         | UUID, generated on the device     |
| `createdAt` | `created_at` | ISO-8601 UTC                      |
| `updatedAt` | `updated_at` | ISO-8601 UTC, set on every change |
| `deletedAt` | `deleted_at` | Soft delete; `null` = active      |

In addition, the app keeps a local **change log** (`change_log`: entity type, ID,
operation, timestamp). Clock and ID generation are passed in as a dependency (`SyncDeps`),
so that `home-core` stays platform-independent and testable.

## Alternatives

- **Autoincrement IDs** – collide when merging multiple devices.
- **Hard deletes** – deletions could not be synchronized.
- **CRDTs from the start** – too complex for the MVP.

## Consequences

- Queries must filter `deleted_at IS NULL` – centrally in `home-core`, not in every view.
- Conflict resolution (for now "last write wins" via `updatedAt`) will be defined with sync in its own ADR.
- Deleted rows accumulate; cleanup (purge) will be decided together with sync.
