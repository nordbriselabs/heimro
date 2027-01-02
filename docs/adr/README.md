# Architecture Decision Records

All architecture decisions of Nordbrise Labs live here – for all products and packages in one folder.

## Conventions

- File name: `NNNN-short-title.md`, numbered consecutively, template: `0000-template.md`.
- The **Scope** field says what the ADR applies to: `org`, `home-core` or a product name such as `wallory`.
- Status: `Proposed` → `Accepted` → possibly `Superseded by ADR-NNNN` or `Rejected`.
- Since the switch to the shared agent harness, the team writes, reviews and merges ADRs itself
  (rules in `.claude/harness/regeln.md` → "ADRs"); there is no ADR approval gate in CI any more.
  ADR-0001 to ADR-0011 were decided by the founder; older ADRs that describe the former gates
  stay as written.
- Keep the status column of the table below in sync with the ADR files.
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
| 0039 | [Exclude the backup folders from the iOS device backup](0039-exclude-backup-folders-from-the-ios-device-backup.md)              | heimro    | Accepted   |
| 0040 | [The native module creates and writes stored files itself](0040-native-exclusive-write-of-stored-files.md)                      | heimro    | Proposed   |
| 0041 | [JSON format of annotation points and calibration points](0041-json-format-of-annotation-points-and-calibration-points.md)      | home-core | Proposed   |
| 0042 | [`react-native-svg` as the drawing layer of the photo editor](0042-react-native-svg-as-the-photo-editor-drawing-layer.md)       | heimro    | Proposed   |
| 0043 | [Storage format of photo alignment](0043-storage-format-of-photo-alignment.md)                                                  | home-core | Proposed   |
| 0044 | [Document picker and sharing for the backup screen](0044-document-picker-and-sharing-for-the-backup-screen.md)                  | heimro    | Proposed   |
| 0045 | [Block the network state permission in release builds only](0045-block-network-state-in-release-builds-only.md)                 | heimro    | Proposed   |
| 0046 | [Native file checks and crash protection in the start repair](0046-native-file-checks-in-the-start-repair.md)                   | heimro    | Proposed   |
| 0047 | [Read back the guard file of the start cleanup](0047-read-back-the-start-cleanup-guard-file.md)                                 | heimro    | Proposed   |
| 0048 | [Keep a manual backup that holds files missing now](0048-keep-a-backup-that-holds-missing-files.md)                             | heimro    | Proposed   |
| 0049 | [`snapshots/` without `data/` is no first start](0049-snapshots-without-data-is-no-first-start.md)                              | heimro    | Proposed   |
| 0050 | [Write support data even if entries are missing, and say so](0050-support-data-with-missing-entries.md)                         | heimro    | Proposed   |
| 0051 | [Ways out when the data folder looks unexpected at the start](0051-ways-out-when-the-data-folder-looks-unexpected.md)           | heimro    | Proposed   |
| 0052 | [Folder fallback only for an unreadable database](0052-folder-fallback-only-for-an-unreadable-database.md)                      | heimro    | Proposed   |
| 0053 | [An empty `home.db` next to earlier data is no first start](0053-an-empty-database-next-to-earlier-data-is-no-first-start.md)   | heimro    | Proposed   |
| 0054 | [Keep a manual backup that was made from other data](0054-keep-a-backup-made-from-other-data.md)                                | heimro    | Proposed   |
| 0055 | [Mark a restored database before the app uses it](0055-mark-a-restored-database-before-it-is-used.md)                           | heimro    | Proposed   |
| 0056 | [Stay closed when the complete data cannot get to `data/`](0056-stay-closed-when-the-data-cannot-get-to-its-place.md)           | heimro    | Proposed   |
| 0057 | [Restore a backup when `snapshots/` is there but `data/` is missing](0057-restore-a-backup-without-existing-data.md)            | heimro    | Proposed   |
| 0058 | [Keep the photo's ID while its file cannot be checked](0058-keep-the-photo-id-while-its-file-cannot-be-checked.md)              | heimro    | Proposed   |
| 0059 | [Storage of the kind of a document](0059-storage-of-the-document-kind.md)                                                       | home-core | Proposed   |
| 0060 | [Take in, open and share documents as a photo or a PDF](0060-documents-as-photo-or-pdf.md)                                      | heimro    | Proposed   |
| 0061 | [Recognise, share and delete the copies from before a restore](0061-copies-from-before-a-restore.md)                            | heimro    | Proposed   |
| 0062 | [Storage of label photos and new material categories](0062-label-photos-and-material-categories.md)                             | home-core | Proposed   |
| 0063 | [Search without a stored index](0063-search-without-a-stored-index.md)                                                          | home-core | Proposed   |
