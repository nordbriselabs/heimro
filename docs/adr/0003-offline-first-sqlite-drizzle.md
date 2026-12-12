# ADR-0003: Offline-first with SQLite and Drizzle

- **Status:** Accepted
- **Date:** 2026-11-19
- **Scope:** home-core

## Context

Wallory stores private data (wall photos with utility lines, invoices, warranties). Users should be
able to start without an account, and the app must also work in the basement without network.
Cloud sync is planned only for v1.1.

## Decision

All data lives **locally on the device** in **SQLite** (via `expo-sqlite`). Access and schema
go through **Drizzle ORM**, schema changes exclusively via migrations.
The schema is defined in `packages/home-core`; the app only supplies the driver.
Photos and PDFs are stored as files in app storage; the database holds only path and metadata.

## Alternatives

- **WatermelonDB / RxDB** – built-in sync, but more coupling to a sync protocol before we need it.
- **Realm** – future of the sync offering is uncertain.
- **Cloud only (e.g. Supabase)** – contradicts "no account, no network".

## Consequences

- No backend needed for the MVP, no running server costs, privacy is easy to explain.
- Backup is the user's responsibility until sync arrives → plan PDF and file export early.
- Migrations must be tested carefully, because data exists only on the device.
