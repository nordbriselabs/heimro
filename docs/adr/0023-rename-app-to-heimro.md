# ADR-0023: Rename the app to Heimro

- **Status:** Accepted
- **Amended by:** ADR-0032 (point 2: license and licensor). The MIT terms were never published.
- **Date:** 2026-12-04
- **Scope:** org (the app, its spec, the repository structure and the license holder)
- **Decided by:** architect (agent), 2026-12-04, after review by pr-reviewer, security-reviewer
- **Founder gate:** yes – a naming decision the founder made; it amends the decided ADR-0021
  (copyright holder and brand names), departs from the spec (product name "Wallory"), and the
  follow-up steps change founder paths (spec, app config, agent rules, guard scripts, CODEOWNERS)
- **Amends:** [ADR-0021](0021-mit-license.md) (copyright holder, brand names excluded from MIT)
- **Related:** founder decision in a live session, 2026-12-04; #225 (name collision with an iOS
  app); [ADR-0010](0010-app-identifier-and-device-backup.md),
  [ADR-0012](0012-backup-format-and-restore.md)

## Context

The app has been called "Wallory" since the first spec. #225 reports an iOS app in the App Store
named "Widget & Icon Themes – Wallory". Two apps of that name in the same store confuse users and
store search, and the older listing makes a trademark conflict more likely. The founder decided in
a live session on 2026-12-04 to rename the app to **Heimro**. A public web search found no app,
trademark or software company named Heimro (risk low to medium). The founder then checked the
trademark registers (DPMA, TMview) and the domains on 2026-12-04 and found no conflict (answer in
the live session, 2026-12-04). The spec's open point "App name … secure domains and check
trademark" is answered for the new name; securing the domains stays a founder step.

The app has not been released. Development and test builds may still hold data on the founder's
devices. The name appears in four kinds of places, and they differ in what a change can break:

1. **The visible name** – `expo.name` in `apps/wallory/app.json` (the name under the app icon),
   UI texts in `apps/wallory/i18n/de.ts`, the spec, README and the license holder. Changing them
   touches no stored data.
2. **Repository structure and package names** – the folder `apps/wallory`, the package
   `@nordbrise/wallory`, the spec folder `docs/specs/wallory`, the ADR scope `wallory`, the issue
   prefix `wallory:`, and every path to them in `CLAUDE.md` files, agent definitions, skills, guard
   scripts, `.github/CODEOWNERS`, `.gitignore` and `pnpm-lock.yaml`. Nothing on a device holds them;
   but the founder gate (`scripts/guard/gate.mjs`) and CODEOWNERS protect founder paths by these
   names, so a careless move could drop that protection.
3. **Identifiers that data or builds depend on** – they stay (see Decision).
4. **History** – decided ADRs (immutable for agents), and plans under `docs/superpowers/`.

The founder decided that the rename covers the repository structure too ("Auch Repo-Struktur"),
and that every technical identifier whose change would lose or orphan data stays unchanged.

## Decision

1. The app's name is **Heimro**, everywhere a person reads it: under the app icon, in UI texts,
   store texts, the spec, docs and agent instructions. The repository structure follows: the app
   folder becomes `apps/heimro`, the package `@nordbrise/heimro`, the spec folder
   `docs/specs/heimro`, the ADR scope and issue prefix `heimro`.
2. The copyright line in `LICENSE` becomes `Copyright (c) 2026 The Heimro contributors`. This
   amends ADR-0021, which named "The Wallory contributors"; the holder still covers `home-core`
   and all other code in the repository, as ADR-0021 said. The license stays MIT. The names
   excluded from MIT as brand assets are "Heimro" and "Nordbrise Labs"; "Wallory" stays excluded
   too, for the code already published under it.
3. These identifiers **stay unchanged**, although they contain "wallory":
   - **The iOS bundle identifier and Android package `de.nordbriselabs.wallory`** (ADR-0010,
     `apps/wallory/app.json`, pinned by `apps/wallory/__tests__/config/app-config.test.ts`). The
     operating system keys the app's sandbox – the database `home.db`, photos, documents and
     backups – by it. A new identifier would be a new app that cannot see the data of every
     installed build; ADR-0010 says a change needs its own ADR and a data migration. It is not
     user-visible.
   - **The backup manifest's `app.id`** (ADR-0012 §1). The writer takes it from the bundle
     identifier (`apps/wallory/services/backup/backup-app.ts`), so it stays
     `de.nordbriselabs.wallory`. No decision reads it and the v1 reader accepts any id, so backups
     written before and after the rename stay restorable either way. The golden backup
     `packages/home-core/src/backup/golden/format-v1-schema-v3.zip` and the manifest tests keep it.
     The backup `format` is `nordbrise-home-backup` and contains no app name.
   - **The EAS `slug` `wallory`** with its `projectId`. EAS matches the slug against the project on
     expo.dev, and the signing credentials hang off that project. Users never see the slug.
     `app-config.test.ts` pins it next to the identifier.
   - **Names of files already written to app storage, and their cleanup keys.** The support data
     file name `Wallory-Supportdaten-kein-Backup` is in `SUPPORT_FILE_BASE_NAMES`
     (`apps/wallory/services/backup/support-data.ts`), which the start uses to delete leftover
     support data; that list is append-only (ADR-0012 §6). Step 2 below appends the new name
     `Heimro-Supportdaten-kein-Backup` and switches the UI text to it; the old name stays in the
     list forever, so leftovers written under it are still deleted.
   - **The Gradle group `de.nordbriselabs.wallory`** of the local module `StoredFileStat`
     (ADR-0015), which mirrors the Android package.
   - **The runtime globals `__nordbriseWalloryLiveDatabase`
     (`apps/wallory/services/database/live-database-slot.ts`) and `__nordbriseWalloryDataLock`
     (`apps/wallory/services/backup/data-lock.ts`).** They live only in the running JavaScript
     process and are never stored, so a rename would be safe across app updates; but it gains
     nothing a person sees, and during a development reload a renamed slot would sit next to the
     old one with a second open database. They are left as they are, also in step 7.

   Storage paths (`data/`, `backups/`, `snapshots/`), the database file name `home.db`, the
   migrations, `change_log` values, the backup format and the sync fields contain no app name and
   are not touched.

4. **The URL scheme changes from `wallory` to `heimro`**, in its own small pull request (step 8)
   before the first build that reaches external testers (founder decision in the live session,
   2026-12-04). No code and no stored value uses the scheme (no deep links, no `Linking`), and the
   app is unreleased, so no link a user holds breaks; the change also avoids a clash on iOS with a
   `wallory` scheme the other app might register. Prebuild keeps registering the bundle identifier
   as the second scheme (ADR-0010), and that one stays.
5. Decided ADRs are not edited. In ADRs decided before this one, read "Wallory" as the app now
   called Heimro, `apps/wallory` as `apps/heimro`, `docs/specs/wallory` as `docs/specs/heimro` and
   the scope `wallory` as `heimro`. Plans under `docs/superpowers/` are history and stay as written.

## Alternatives

- **Keep "Wallory"** – keeps the collision with the existing App Store app and the trademark risk;
  the founder decided against it.
- **Rename only the visible name, keep the repository structure** – less churn, but the repository
  would carry two names for the same product, which confuses contributors and agents. The founder
  chose the full rename.
- **Also change the bundle identifier to `de.nordbriselabs.heimro`** – before the first release
  no user would lose data, but development and test builds on the founder's devices would, the EAS
  credentials would have to be recreated, and nobody sees the identifier. The founder decided that
  identifiers whose change orphans data stay.
- **Rename the support data file without keeping the old name** – leftover support data written
  under the old name would no longer be deleted on start and would stay as an unencrypted full copy
  in the cache (ADR-0012 §6).
- **One large rename pull request** – moves, path rules and text in one diff cannot be reviewed in
  15 minutes, and moving the app folder before the guard knows the new paths would leave the
  founder paths unprotected for a while.

## Consequences

- **Compatibility and data integrity:** no database table, column, stored value, migration,
  `change_log` entry, sync field, storage path, backup format or `home-core` export changes. The
  bundle identifier stays, so every installed build updates in place and keeps its data. Backups
  made before the rename restore after it: the reader decides by `format`, `format_version` and
  `schema_version`, never by `app.id` or the file name, and the manual-backup cleanup judges ZIPs
  by their end record, not their name. Support data under the old name is still deleted on start
  because the old name stays in `SUPPORT_FILE_BASE_NAMES`. Tests that prove it: the existing
  `app-config.test.ts` (identifier pinned), the golden backup test in `home-core` (a backup with
  `app.id` `de.nordbriselabs.wallory` restores), and the support data test, which checks every
  `supportData.fileName` against the list and, after step 2, that leftovers under both names are
  deleted.
- **What a user sees:** the new name under the icon after updating. Prebuild regenerates the native
  projects (`ios/`, `android/` are not checked in), so the iOS project name follows `expo.name`
  without a manual step.
- **Founder steps outside this repository:** securing the domains for "Heimro" (the trademark
  and domain checks were done on 2026-12-04, see Context); store listings, the expo.dev project display name, the GitHub
  labels and milestone titles that say "wallory" (agents rename labels only on the founder's
  request); the sibling repositories `corporate-identity`, `nordbriselabs/hq` and
  `nordbriselabs/marketing`. Marking ADR-0021 "amended by ADR-0023" is a founder edit as well;
  agents never edit a decided ADR.
- **Order of the pull requests** (each small, one topic; later ones depend on earlier ones;
  tracking issue #274, one issue per step):
  1. (#266) This ADR, `LICENSE` holder, root `README.md`, `expo.name` "Heimro" and the UI texts in
     `i18n/de.ts` that name the app (not the support data file name), with their tests.
  2. (#267) Support data file name: append `Heimro-Supportdaten-kein-Backup` to `SUPPORT_FILE_BASE_NAMES`
     and switch `supportData.fileName` to it; a test that leftovers under the old and the new name
     are both deleted on start. Depends on 1.
  3. (#268) Spec: move `docs/specs/wallory` → `docs/specs/heimro`, rename the product in it, and update
     every link to the spec path (`CLAUDE.md` files, agents, skills, `docs/`, the issue template,
     comments). Founder merge. Depends on 1.
  4. (#269) Guard expand: `scripts/guard/gate.mjs` and `.github/CODEOWNERS` protect the founder paths
     under both `apps/wallory/` and `apps/heimro/`, with tests. Founder merge. Depends on 1.
  5. (#270) Move `apps/wallory` → `apps/heimro` and `@nordbrise/wallory` → `@nordbrise/heimro`: a pure
     move plus path updates (`.gitignore`, `.npmrc` comment, `pnpm-lock.yaml`, `CLAUDE.md` files,
     README, agents, skills, `home-core` comments). No logic changes. Before merging, the founder
     checks that no EAS or expo.dev setting names the old folder. Depends on 3 and 4.
  6. (#271) Guard contract: drop the `apps/wallory/` paths from `gate.mjs` and CODEOWNERS and move the
     test sample paths to `apps/heimro/`. Founder merge. Depends on 5.
  7. (#272) Remaining wording: "Wallory" in `docs/architecture.md`, `docs/agent-team.md`, the ADR scope
     convention in `docs/adr/README.md`, agent definitions, skills and the issue prefix. Founder
     merge. Depends on 5.
  8. (#273) URL scheme `wallory` → `heimro` in `app.json`, with a test that pins it (Decision point 4).
     Founder merge (app config). Must be merged before the first build that reaches external
     testers. Depends on 1.
- **Harder:** decided ADRs keep the old name and paths, so readers need item 5 of the Decision.
- **Re-examine** if a trademark or domain conflict with "Heimro" comes up later (then a new ADR
  before the next rename step), or if the bundle identifier ever has to change (ADR-0010).
