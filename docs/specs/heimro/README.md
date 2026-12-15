# Heimro – Specification

Superseded by [`LEITLINIE.md`](../../../LEITLINIE.md), which is binding. The former
specification is archived as background in
[`docs/archiv/spec-heimro.md`](../../archiv/spec-heimro.md). The milestone list below is no longer
binding: the team plans GitHub milestones within the LEITLINIE.

## MVP scope (summary)

v1.0 covers F1–F11 (F9–F11 since #195; before, they were planned as updates after release):

- **F1** Create property (house or apartment) → floors → rooms → walls
- **F2** Capture wall photos with stage tag (shell, before plastering, finished)
- **F3** Materials and colors per room (manufacturer, color code, batch)
- **F4** Draw utility lines (electrical, water, heating, network …) and measurements on wall photos – core feature
- **F5** Invoices, warranties and devices with local reminders
- **F6** PDF export of the home record
- **F7** Before/after overlay: align a shell photo with the finished wall and transfer markings
- **F8** Drill check: all of the user's own markings on a wall with a user-defined safety margin (no norms, no "safe" indicator)
- **F9** Contractors and contacts
- **F10** Renovation timeline with costs
- **F11** Maintenance plan with reminders
- Offline-first, no account, no server; from v1.2 sharing with a partner's device nearby (ADR-0022)

## Milestones

- **M0 – Foundation:** monorepo, CI, Expo app skeleton, `home-core` with the first entity types (property/floor/room/wall)
- **M1 – Data** (scope confirmed in #40): Drizzle schema incl. tables for F9/F10 and Setting, migrations, `change_log` with device ID, repositories for the hierarchy, Photo and the soft-delete cascade, backup and restore with tests (safety backup before restore, database copy before every migration, safe mode) incl. the backup and restore screen as the last task
- **M2 – Properties and photos:** F1, F2, housekeeping on start (30-day purge, orphan files, `change_log` truncation)
- **M3 – Drawing:** F4, F7 (highest risk, so early; overlay alignment spike first), drawing repositories
- **M4 – Materials and documents:** F3, F5 incl. reminders, material/device/document/reminder repositories, Setting repository with its first user (warranty reminder), settings screen
- **M5 – Export and search:** F6, F8, global search incl. the FTS5 search index
- **M6 – Contacts:** F9, contact repository
- **M7 – Timeline:** F10, event repository (tables already exist; additive migration for `Event.vendor` first)
- **M8 – Maintenance plan:** F11, additive MaintenanceTask migration
- **M9 – Release:** backup reminders, store listings, TestFlight, Google Play closed test (at least 12 Android testers for 14 days)

Until #195, F9–F11 came after release as M7–M9 and monetization and release was M6; older issues,
ADRs and comments may still use those numbers.

Scope: Heimro is a non-commercial consumer app, local only, without servers; sharing with a
partner happens directly between devices nearby (ADR-0022, spec section "Partner sharing (v1.2)").

Screens, flows, edge cases, acceptance criteria, data model details and the roadmap are in
[`docs/archiv/spec-heimro.md`](../../archiv/spec-heimro.md).
