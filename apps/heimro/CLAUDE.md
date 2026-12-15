# CLAUDE.md – apps/heimro

Wallory Expo app. Direction: `LEITLINIE.md`; background: `docs/archiv/spec-heimro.md`.

## Rules

- Offline-first: every feature must work without network and without an account (ADR-0003).
- Access data only through the data model from `@nordbrise/home-core` – no tables of our own
  bypassing `home-core`.
- All UI texts go through i18n, no hard-coded strings (ADR-0005).
- A new text is a key with its German text in `i18n/de.ts`, used through `useTranslation()` and
  `t('…')` (README → "Internationalisation").
- Never write `{{- name}}` (unescaped interpolation) in `i18n/de.ts`, and never use user data as
  a key or `defaultValue` of `t()`: `escapeValue` is off (comment in `i18n/index.ts`).
- Format dates, numbers and money only with `format` from `i18n/format.ts` – never
  `toLocaleString()` or `Intl` with `undefined` – and never store or parse formatted strings.
- Photos and invoices stay on the device. No analytics or crash SDKs without an ADR.
- Components stay in the app. Move them to `packages/` only when a second product needs them.
- Native folders (`ios/`, `android/`) are not checked in – Expo prebuild / EAS generates them.
- Add Expo and React Native packages only with `npx expo install <package>` (picks the version
  that matches the SDK) and check with `npx expo install --check` afterwards.
- Tests go in `__tests__/`, never in `app/` – Expo Router treats every file in `app/` as a route.

## SQL on expo-sqlite (#127)

home-core's rule (`packages/home-core/CLAUDE.md` → "Database"), a bit stricter, for SQL the app
runs itself (backup and restore services, adapters):

- Never `db.get(sql)` of Drizzle, and never `.get()` on a Drizzle query: on expo-sqlite it leaves
  the statement active. Read rows with `.all()` and take `[0]`.
- Never `run` (`db.run`, a builder's `.run()`, `runAsync`, `runSync`) on a statement that returns
  a row: a `SELECT`, a write with `RETURNING`, the setter pragmas that answer with a row
  (`journal_mode`, `secure_delete`, `busy_timeout`, `wal_checkpoint`) and the check pragmas
  (`integrity_check`, `quick_check`, `foreign_key_check`). Read those with `all`, `getAllAsync` or
  `getFirstAsync`. expo's own `run*` finalize their statement, but a statement that returns rows
  is still read with `getAll*` or `getFirst*`, so one rule covers both Drizzle and expo.
- On expo's own `SQLiteDatabase`, use only its methods that finish the statement (`getAll*`,
  `getFirst*`, `run*` as above): no `prepare*` without `finalize`, no unfinished `getEach`
  iterator.
- An active statement fails `VACUUM INTO`, an active writer every `COMMIT`, and an active reader
  `DROP TABLE`.
- The Jest fakes never show an active statement, so a green test proves none of this: a new SQL
  path needs a check on a device (#115).

## Error messages

The spec's principle: never lose data, never leave the user in the dark, never a dead end without
a next step (`docs/archiv/spec-heimro.md` → "Edge cases and error handling"). Every error the
user sees answers three questions in plain German, through i18n:

1. **What happened?** In the user's words. No error codes, exception texts, stack traces or SQL.
2. **What was wrong?** Specific to what the user did or what is missing, without blaming them:
   "Das Garantieende liegt vor dem Kaufdatum", not "Ungültige Eingabe".
3. **What now?** A concrete way to fix it, as an action button where possible
   ("Erneut versuchen", "Zu den Einstellungen", "Speicher verwalten").

Example: "Foto nicht gespeichert. Auf dem Gerät sind weniger als 200 MB frei. Nicht mehr benötigte
Fotos oder Apps löschen und erneut versuchen." with the button "Speicher verwalten".

- An error never costs the user their input: forms keep their values, nothing is half-saved.
- Check input where it happens: next to the field, as early as possible, before saving.
- Map every typed error from `home-core` to an i18n key with message and fix. An unexpected error
  gets a general message that still offers a next step (try again, export the data), never the raw
  error text.
