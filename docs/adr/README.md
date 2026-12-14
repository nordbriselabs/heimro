# Architecture Decision Records

All architecture decisions of Nordbrise Labs live here – for all products and packages in one folder.

## Conventions

- File name: `NNNN-short-title.md`, numbered consecutively, template: `0000-template.md`.
- The **Scope** field says what the ADR applies to: `org`, `home-core` or a product name such as `wallory`.
- Status: `Proposed` → `Accepted` → possibly `Superseded by ADR-NNNN` or `Rejected`.
- The `architect` drafts an ADR as `Proposed`. Once the reviews (`pr-reviewer` and
  `security-reviewer` – an ADR is never review tier `docs`, ADR-0038) have no open must-fix findings, it sets `Accepted` or `Rejected` in the same pull request and
  fills **Decided by**. The founder's gate is the merge. This applies from ADR-0012 on; ADR-0001
  to ADR-0011 were decided by the founder. From ADR-0012 on, CI fails if a decided ADR has no
  filled **Decided by** line.
- The CI check `adr-approval` stays red while a pull request contains a `Proposed` ADR and fails
  if an agent commit edits, renames or deletes an ADR that is decided on `main`.
- Keep the status column of the table below in sync with the ADR files; CI warns when they differ.
- Decided ADRs are not rewritten. If a decision changes, a new ADR supersedes the old one; marking
  the old one `Superseded by ADR-NNNN` or "amended by ADR-NNNN" is a founder edit.
- An ADR that affects code goes into the same pull request as the code.

## Overview

| No.  | Title                                                                                                                           | Scope     | Status     |
| ---- | ------------------------------------------------------------------------------------------------------------------------------- | --------- | ---------- |
| 0001 | [Repo structure and monorepo](0001-repo-struktur-und-monorepo.md)                                                               | org       | Accepted   |
| 0002 | [React Native with Expo and EAS](0002-react-native-expo-eas.md)                                                                 | wallory   | Accepted   |
| 0003 | [Offline-first with SQLite and Drizzle](0003-offline-first-sqlite-drizzle.md)                                                   | home-core | Accepted   |
| 0004 | [Sync-ready data model](0004-sync-faehiges-datenmodell.md)                                                                      | home-core | Accepted   |
| 0005 | [i18n from the start](0005-i18n-von-anfang-an.md)                                                                               | org       | Accepted   |
| 0006 | [One repo per domain, monorepo renamed to home-platform](0006-ein-repo-pro-bereich.md)                                          | org       | Accepted   |
| 0007 | [Timestamp and ID format for sync fields](0007-zeitstempel-und-id-format.md)                                                    | home-core | Accepted   |
| 0008 | [Wallory is the owner side of a platform with a later contractor tool](0008-wallory-eigentuemerseite-handwerker-tool.md)        | org       | Accepted   |
| 0009 | [Formatting locale is German plus the device region](0009-formatting-locale.md)                                                 | wallory   | Accepted   |
| 0010 | [App identifier and device backup for Wallory](0010-app-identifier-and-device-backup.md)                                        | wallory   | Accepted   |
| 0011 | [Data access, migrations and storage layout in home-core](0011-data-access-migrations-and-storage.md)                           | home-core | Accepted   |
| 0012 | [Backup file format and restore procedure](0012-backup-format-and-restore.md)                                                   | home-core | Accepted   |
| 0013 | [Storage and tooling failures in a backup snapshot are not damage](0013-backup-check-failure-mapping.md)                        | home-core | Accepted   |
| 0014 | [Storage and tooling failures in the pre-restore backup check are not corruption](0014-restore-check-failure-mapping.md)        | home-core | Accepted   |
| 0015 | [Local native module for file facts in Wallory](0015-local-native-module-for-file-facts.md)                                     | wallory   | Accepted   |
| 0016 | [Write transactions with their own BEGIN IMMEDIATE and COMMIT](0016-write-transaction-with-own-begin-commit.md)                 | home-core | Accepted   |
| 0017 | [Error code `archive-failed` for backup steps B5–B7](0017-archive-failed-code-for-backup-steps-b5-b7.md)                        | wallory   | Accepted   |
| 0018 | [Residual risk of the synchronous restore checks R4 (d) and R6](0018-residual-risk-of-synchronous-restore-checks.md)            | home-core | Accepted   |
| 0019 | [Support data after `backup-too-large`](0019-support-data-after-backup-too-large.md)                                            | wallory   | Accepted   |
| 0020 | [Error code of the backup read-back B8, and failures after the rename](0020-archive-failed-for-read-back-b8.md)                 | wallory   | Accepted   |
| 0021 | [License the repository under MIT](0021-mit-license.md)                                                                         | org       | Superseded |
| 0022 | [Consumer apps only, without servers](0022-consumer-apps-without-servers.md)                                                    | org       | Accepted   |
| 0023 | [Rename the app to Heimro](0023-rename-app-to-heimro.md)                                                                        | org       | Accepted   |
| 0024 | [Only scope changes in the spec wait for the founder](0024-spec-scope-stays-with-founder.md)                                    | org       | Accepted   |
| 0025 | [Load `FileStat` lazily in the start cleanup](0025-lazy-file-stat-in-the-start-cleanup.md)                                      | heimro    | Accepted   |
| 0026 | [Rules for the purge and for deleting orphaned files](0026-purge-and-orphaned-files.md)                                         | home-core | Accepted   |
| 0027 | [Camera, gallery import and photo processing in Heimro](0027-camera-import-and-photo-processing.md)                             | heimro    | Accepted   |
| 0028 | [Secure delete and WAL checkpoint before support data](0028-secure-delete-and-wal-checkpoint.md)                                | home-core | Accepted   |
| 0029 | [Keep the old data when the restore's safety backup is missing](0029-keep-old-data-when-the-safety-backup-is-missing.md)        | heimro    | Accepted   |
| 0030 | [Error code `restore-staging-failed` for app failures in R1–R3](0030-restore-staging-failed-code-for-r1-r3.md)                  | heimro    | Accepted   |
| 0031 | [The team merges ADRs outside the founder topics](0031-team-merges-adrs-outside-founder-topics.md)                              | org       | Accepted   |
| 0032 | [License Heimro under PolyForm Noncommercial 1.0.0 in a new repository without history](0032-polyform-noncommercial-license.md) | org       | Accepted   |
| 0033 | [Reduce founder gates to five topics](0033-reduce-founder-gates-to-five-topics.md)                                              | org       | Accepted   |
| 0034 | [Safe-mode backups keep the last normal-mode backup](0034-safe-mode-backup-keeps-the-last-normal-mode-backup.md)                | heimro    | Accepted   |
| 0035 | [Make a stored file durable before its row is created](0035-durable-stored-file-before-its-row.md)                              | heimro    | Accepted   |
| 0037 | [Camera and gallery without Google scanners or Play services downloads](0037-camera-without-google-scanner-modules.md)          | heimro    | Accepted   |
| 0038 | [Review tiers and leaner ADRs](0038-review-tiers-and-leaner-adrs.md)                                                            | org       | Accepted   |
| 0039 | [Exclude the backup folders from the iOS device backup](0039-exclude-backup-folders-from-the-ios-device-backup.md)              | heimro    | Proposed   |
