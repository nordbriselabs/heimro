# Wallory

Digital home record for private home and apartment owners (iOS + Android, Expo).

Expo app (SDK 58, TypeScript, Expo Router) with the tab bar of the spec and a placeholder Home
screen that shows today's date from `@nordbrise/home-core`. Real screens follow from the spec.

## Running the app

Run from the repo root after `pnpm install`:

| Task                                           | Command                                     |
| ---------------------------------------------- | ------------------------------------------- |
| Start the dev server for the development build | `pnpm --filter @nordbrise/heimro start`     |
| Start the dev server for Expo Go               | `pnpm --filter @nordbrise/heimro start:go`  |
| Typecheck                                      | `pnpm --filter @nordbrise/heimro typecheck` |
| Tests (Jest with `jest-expo`)                  | `pnpm --filter @nordbrise/heimro test`      |

- `start` opens the development build (see "Building with EAS"). Until you have one, use
  `start:go` or press `s` to switch to Expo Go.
- With `start:go`, scan the QR code with **Expo Go built for SDK 58**. An Expo Go for another SDK
  reports the project as incompatible – update Expo Go instead of downgrading the app.
- Tests live in `__tests__/`, never in `app/`: Expo Router treats every file in `app/` as a route.
- No `metro.config.js` is needed: with `node-linker=hoisted` (root `.npmrc`) Metro detects the
  pnpm workspace by itself (checked against SDK 58 in #13).

## Internationalisation

All UI texts go through **i18next** with **react-i18next**; German is the only language at launch
(ADR-0005). Dates, numbers and money are formatted with `Intl` for German plus the device region
(`de-DE`, `de-AT`, `de-CH`, otherwise `de`; ADR-0009), which **expo-localization** reports. Chosen
in M0 (#14), as ADR-0005 asks.

Why i18next with react-i18next: widely used with React Native, plain JavaScript (no native code,
no build step), typed keys and `{{variables}}`, plurals built in, MIT. Cost: about 16 kB gzipped.
Alternatives considered:

- **Lingui** – smaller runtime, but needs a Babel macro plugin and an extract/compile step
  (`@lingui/cli`) in the Expo build.
- **Own dictionary** – no dependency, but plurals, interpolation, typed keys and the missing-key
  check would be ours to write and maintain.

Easy to reverse: the texts are a plain object and every use is a `t('key')` call, so no ADR.

**Where texts live**

- `i18n/de.ts` – all German texts, nested by screen (`home.placeholder.title`). It is the source of
  truth for the keys.
- `i18n/index.ts` – sets up i18next synchronously; `app/_layout.tsx` imports it before any screen.
- `i18n/format.ts` – the formatters for dates, numbers and money.

Texts used on more than one screen live under `common.*` (`common.actions.retry`). Error texts
live under `errors.<code>.{what,why,fix}` – the three questions in `CLAUDE.md` → "Error messages" –
so each `ValidationIssue` code from `home-core` maps one-to-one to a key. The variables in these
texts are display values, not raw issue fields: the app first converts the issue data, numbers
with `format.number`.

- `required` – no variables.
- `tooLong` – `{{max}}`, `{{actual}}`.
- `invalidCharacters` – `{{characters}}`, built from the issue's `codePoints`: visible characters
  quoted, invisible ones named in words ("Zeilenumbruch", "Tabulator", "unsichtbares
  Steuerzeichen", "unvollständiges Emoji"). Never the code point numbers themselves.
- `notInteger` – no variables.
- `outOfRange` – `{{min}}`, `{{max}}`.
- `invalidDay` – no variables.
- `dayOutOfRange` – `{{min}}`, `{{max}}`: the issue's `YYYY-MM-DD` days, shown with `format`.
- `beforeDay` – no variables: the text names both fields in words, picked by the issue's `field`
  and `otherField` ("Das Garantieende liegt vor dem Kaufdatum").
- `unknownValue` – no variables; `allowed` holds stored codes, not display texts.

A field that needs its own wording overrides this with `errors.<code>.<field>.*`, e.g. the
"Garantieende" example in `CLAUDE.md`.

To add a text: add the key and the German text to `i18n/de.ts`, then use
`const { t } = useTranslation();` and `t('screen.part.key')` in the component. Variables go into
the text as `{{name}}` and into the call as `t('screen.part.key', { name })`.

**Checks**

- `i18n/i18next.d.ts` types `t()` from `de.ts`: an unknown key or a missing `{{variable}}` fails
  `pnpm typecheck`.
- `jest.setup.ts` fails every test that renders a key missing from `de.ts` (what the types cannot
  see, e.g. casts). In the app a missing key shows the key itself.

**Formatting rules**

- Format only with `format` from `i18n/format.ts` (`dateLong`, `date`, `number`, `money`; a stored
  calendar day `YYYY-MM-DD` with `calendarDay`, never as a timestamp). Never `toLocaleString()` or `Intl` with `undefined`: on iOS, Hermes' default locale follows the app's
  own localizations, not the device, and would likely show English month names.
- Pass formatted values into texts as variables:
  `t('home.placeholder.today', { date: format.dateLong(now) })`. Do not use i18next's
  `{{x, datetime}}` or `{{x, number}}` – they format for the UI language, not the format locale
  from `i18n/format.ts`.
- Formatted strings are for display only: never compare, store or parse them. Timestamps stay ms
  (ADR-0007), money stays integer cents, always EUR in v1.0 (spec → "Field types").
- Hermes has no `Intl.PluralRules`; i18next then uses "one"/"other", which is right for German and
  English. `Intl.DateTimeFormat` and `Intl.NumberFormat` (also `style: 'currency'`) work; avoid
  `signDisplay`, compact notation and `formatToParts`.
- Sort names the user reads with `compareNames` from `i18n/compare-names.ts` (`Intl.Collator`, German
  order), never byte by byte. `Intl.Collator` and `timeZone: 'UTC'` (used by `calendarDay`) have not
  been checked on a device yet, so both are created on first use, not at app start.

**Revisit** when a second language comes (language setting, native `supportedLocales`, and a
region rule per language for the format locale, ADR-0009), when a language needs more plural forms
than "one"/"other", or when start-up time or bundle size matter.

## Database start

`app/_layout.tsx` calls `startLiveApp()` (`services/app-start/`) before any screen renders. It first
looks at the names in the document directory (ADR-0046 §1). If a restore was interrupted, the app
shows only a notice, repairs it, and then goes on without a restart (#304). Otherwise it runs
`startLiveDatabase()` (`services/database/`) at once (ADR-0011, amended by ADR-0012):

1. Check the document directory (ADR-0012 §5). A document path with `%`, `#` or `?` fails as
   `unexpected`, since expo-sqlite would misread it on Android. `data/` is created only on a
   first start; `snapshots/` without `data/` is none, since it is created after `data/`
   (ADR-0049). A normal start needs `data/` without `data.previous/` or a restore marker next to
   it, unless the start repair has just checked that rest and could not remove it (addenda of
   ADR-0012 on #430). `data.failed/`, `data.discard/` and `data.damaged-<ms>/` may stay.
   An empty `home.db` is opened, and a new one created in an empty `data/`, only if nothing
   shows earlier data (ADR-0053). Any other state ends in `failed` with `data-folder-unexpected`, and
   nothing is touched. Checked before the open, because expo-sqlite creates a
   missing folder itself.
2. Open `data/home.db` with `openDatabaseSync`, wrap it with `drizzle()`, then home-core's
   `setUpConnection`, `runMigrations` (a `VACUUM INTO` copy into `snapshots/` first) and
   `ensureDeviceId`.
3. The status (`ready` or `failed` with a reason, `restartRequired` and `storageFull`) stays in a
   `globalThis` slot, so Fast Refresh never opens `home.db` twice. For `data-folder-unexpected`,
   Home and the backup screen show the message and offer what is left on the device (ADR-0051); the
   other messages come with the safe-mode screen.

Android needs API 26 (8.0) or newer: `expo-build-properties` sets `minSdkVersion` 26 in
`app.json`, because below it expo-file-system renames a file by copying and deleting, which could
leave a half-written copy under its final name (ADR-0012 §5).

`startDatabase` is pure over its dependencies, so the tests run it with fakes
(`test-support/fake-database-files.ts`) and never load a native module.

## Data access for screens

Screens get their data only through `useDataAccess()` (`services/data-access/`), which the root
layout provides:

- `ready`: the repositories of home-core (`Repositories` lists them) over the started
  database, plus `newId` for the ID of a new entity (create it before the first try, reuse it on
  a retry).
- `unavailable`: the start failed (safe mode); there are no repositories, only the reason.
- While a restore (ADR-0012 R0–R12) or the writing of support data (§6) holds the data lock,
  every write throws `WritesBlockedError` before it reaches the database; reads keep working. A
  restore takes the lock with `runDataOperation({ kind: 'restore', … })`, support data with
  `writeSupportData`; both block writes. Every `runExclusive` call states `blocksWrites`.
- Once the database slot holds another start (after a restore or a retry of the start), the old
  repositories refuse every call with `DataReplacedError`. `renewLiveDataAccess()` then hands out
  new ones: every screen is unmounted and mounted anew, so it reads again and keeps nothing of the
  old data; the routes stay open. Unsaved input is dropped with it, so whoever starts such an
  operation asks the user first. With the same start in the slot it does nothing (#304).
  The app does not go to Home by itself, also not after a restore (#506): the backup screen, where a
  restore starts, stays open, and each tab keeps its stack. A screen whose entry is not in the new
  data says so and leads back.
- `repositoryErrorKeys(error)` maps what a repository call threw to the i18n keys of its message
  (title, message, button), never to raw error text.

## Navigation

Expo Router, the routes in `app/` (spec → "Screens and navigation", #305):

- `app/_layout.tsx`: the root, a plain slot that starts the app and provides the data access; while an
  interrupted restore is repaired, only a notice and no route.
- `app/(tabs)/_layout.tsx`: the four tabs of the spec, in its order – Home, Suche, Dokumente,
  Mehr. Home is the first tab, so the app opens on it. Tabs whose area is not built yet show a
  placeholder that says it comes later (`features/navigation/`; founder decision Q1 (b) on
  #204). No icons yet.
- `app/(tabs)/(home)/`: the stack of the Home tab – `index` (property overview; without a home the
  onboarding in its place: the form for the home, then the first room on a chosen floor, then
  `photo/new` with that room; every step can be skipped once the home is saved, and nothing but the
  home, its floors and rooms is stored, so the next start shows the overview, `features/onboarding/`),
  `property/edit?propertyId=…` (`features/property-edit/`), `floor/new?propertyId=…`,
  `floor/edit?propertyId=…` (sorting with up and down buttons, so a screen reader can do it) and
  `floor/rename?floorId=…` (`features/floors/`), `room/new?floorId=…` and `room/rename?roomId=…`
  (`features/rooms/`), `room/[roomId]` and `wall/[wallId]` (also adds a photo from the
  camera or the gallery: taken or picked, processed and saved on this route, never without
  "Speichern", and dropped only after "Foto verwerfen?", `features/photos/`; before "Speichern" the
  photo can go to another or a new wall, whose page then opens), `photo/new` (#297: the camera
  without a given wall, from the button "Foto aufnehmen" above the tab bar on the overview; the save
  step starts with the last used wall, and the page of the photo's wall then replaces this route, so
  back leads to the overview; a link opens the overview, never the camera), `photo/[photoId]`
  (full view) and
  `photo/edit?photoId=…` (note and stage, `features/photos/`), `photo/markings?photoId=…` (the
  photo editor with the stored markings, where a line or polyline of one of the eight utilities is
  drawn by tapping and saved after each stroke, and a point named Steckdose, Anschluss or Ventil is
  set and saved with one tap; in the mode "Auswählen" a marking is selected by tap, moved by
  dragging and saved when the finger lifts, or moved to the trash with its measurements after a
  confirmation; for the selected marking its distances to floor, ceiling or a wall edge are typed
  in centimetres and saved one at a time, and the stored ones are written next to the marking; in
  the mode "Referenzmaß" two taps and a length in cm set the photo's reference measure, which
  replaces the old one in one transaction, and from then on a selected line or polyline shows its
  estimated length as "ca. X cm"; one switch per utility under "Ebenen" hides its markings from
  view and from taps, only for as long as the editor is open, without writing anything; before the
  first drawing a notice has to be confirmed once, which is remembered on this device only,
  `features/photo-editor/`; drawn with `react-native-svg`
  within the allowlist of ADR-0042, enforced by `__tests__/config/svg-allowlist.test.ts`),
  `wall/overlay?wallId=…` (the before/after overlay of two photos of a wall, with a calm warning
  that blocks nothing when the stored alignment is beyond a threshold of ADR-0043 §5; fine-tuning
  shows the same warning live; with a usable stored alignment, "Markierungen übertragen" copies the
  overlay photo's markings to the base photo in one transaction after a confirmation, and the photo
  editor shows the copied distances with "ca."; a tip on taking shell photos head-on shows until it
  is closed, which is remembered on this device only),
  `wall/align?wallId=…&baseId=…&overlayId=…` (two control points per photo, set by tapping and
  moved by dragging; saving computes and stores the alignment, replacing an earlier one in one
  transaction, `features/overlay/`) and `wall/fine-tune` with the same parameters (moving, zooming
  and turning the overlay photo by hand; saving updates the transform and its error in one
  transaction). The static `room/new` and `room/rename` win over `room/[roomId]`, `wall/overlay`,
  `wall/align` and `wall/fine-tune` over `wall/[wallId]`, `photo/new`,
  `photo/edit` and `photo/markings` over `photo/[photoId]`. Its `unstable_settings.anchor` keeps the overview below a
  screen opened by a direct link, so back leads to Home. A route with an ID renders through
  `RouteEntityScreen` (`features/objects/`): an unknown, empty or repeated ID, safe mode or a
  failed read shows an error with the way back to Home ("Zu Home"; for a contact, device or document to its list), and a retry where reading
  again can help. The overview and every `RouteEntityScreen` read again when the user comes back
  to them (`useReloadOnReturn`), so a change saved on a screen above shows at once – except the
  forms `property/edit`, `room/new`, `room/rename`, `floor/new`, `floor/rename`, `photo/edit`,
  `wall/align` and `wall/fine-tune` (`reloadOnReturn={false}`): a failed read there would replace the form and lose its input.
  `floor/edit` switches it off too and reads its list again itself, so a failed read keeps the
  lock after an uncertain or broken save.
  The room detail also lists the documents and devices of the room (#479): `features/rooms/room-records.tsx`
  shows the first five of each and all after a tap; "+ Dokument" and "+ Gerät" there open the forms
  below with `roomId` as well, so they start with the room.
- `app/(tabs)/(documents)/`: the stack of the Documents tab with its lists, `documents/index`. The
  pages and forms of documents, contacts and devices lie in `app/(tabs)/(home,documents)/documents/`:
  a shared route of Expo Router, so the same `/documents/…` path exists in the stacks of both tabs. A
  push of it stays in the tab the user is in, and back from a document opened from its room leads to
  the room. A link from outside that starts the app opens the Documents tab; while the app runs, it
  opens in the Home tab unless the Documents tab is the open one. "Zurück zur Liste" on an error
  closes the page and then opens the Documents tab, from either stack
  (`features/navigation/leave-to-documents.ts`). Both layouts take the screens and their titles from
  `features/navigation/record-screens.tsx`. `documents/index` has the sections Dokumente (filtered by
  kind and room), Geräte and Kontakte (`features/documents/`). Only the open section is read, so an
  unreadable contact never hides the documents. "+ Kontakt" opens `contact/new?propertyId=…`, a tap
  on a contact its page `contact/[contactId]` with everything linked to it, and "Bearbeiten" there
  `contact/edit?contactId=…` (`features/contacts/`, one form for both, `reloadOnReturn={false}` as
  above). A phone number, e-mail address or website the app cannot open later only gets a hint. With
  a `requestId` in the route, `contact/new` hands the stored contact to the form below that opened it
  with "Neuer Kontakt" (`new-contact-request.ts`). Leaving the form with unsaved input asks first
  (`features/ui/use-discard-changes.ts`). The page calls, writes and opens the website after a tap
  only, and never opens a stored text: `contact-address.ts` builds the `tel:`, `mailto:` or `https:`
  address from checked parts, or none, and then the text stays without a button. The form's hint uses
  the same check. "+ Gerät" opens `device/new?propertyId=…`, a tap on a device, also on a contact's
  page, its page `device/[deviceId]` with its room, contact and documents, and "Bearbeiten" there
  `device/edit?deviceId=…` (`features/devices/`, one form for both). A tap on a document, also on a
  contact's or device's page, opens `document/[documentId]` with buttons to its contact, room and
  device, and "Bearbeiten" there `document/edit?documentId=…` (`reloadOnReturn={false}` as above). A
  document's photo shows there as a preview, and a tap opens it with zoom in
  `document/photo?documentId=…`, full screen as `photo/[photoId]`. `save-document.ts` hands only what
  differs from what is stored to one call, `document.change`, so fields, contact, room and device are
  stored together or not at all, and a link into the trash stays while other values change. A chosen
  contact brings its name, which stays as a text once the link is removed; a chosen device brings its
  room, and another room next to it is refused. Leaving a contact's, device's or document's form asks
  when the input differs from what was last read as stored, and always while the outcome of a save is
  open. `device/new` hands a new device back like `contact/new` ("Neues Gerät",
  `new-device-request.ts`; both over `features/navigation/new-entity-request.ts`). `amount-text.ts`
  reads "1.234,56" as cents and refuses "1.234" or "12.50" instead of guessing; `warranty-end.ts`
  counts 2, 3 or 5 years from the date. The three pages share `features/documents/detail-page.tsx`; a
  part that cannot be read never hides the rest. Changing a device is one call, `device.change`, so
  fields, room, contact and the documents that move along are stored together or not at all.
  "+ Dokument" opens `document/new?propertyId=…` (#476): a photo from camera or gallery with the steps
  of the wall page (`features/photos/`), or a PDF from the system's file dialog (#477,
  `use-picked-pdf.ts`), then the form with the photo or a line about the PDF above it, all in one
  route, so the file is never in a parameter. It shares its fields with `document/edit`
  (`document-fields.tsx`); file and row are stored together or not at all, and leaving asks "Dokument
  verwerfen?". The room, the contact and the day come from parts the document's form uses too:
  `features/documents/link-fields.tsx`, `features/ui/choice-field.tsx` and `features/ui/day-text.ts`
  (reads "3.2.2027" as a day; never the output of `format`).
- `documents/warranties` in the same stack (#480): every document with an end of its warranty, in the
  groups "ends in the next 30 days", "still runs" and "expired". The button above the documents leads
  there and says how many end soon. `features/documents/warranty-groups.ts` compares calendar days as
  text, with today passed in; `use-today.ts` reads the device's day again on every return to the
  screen or the app, so the groups are right after midnight. No notifications.
- `features/ui/theme.ts`: colours, font sizes, spacing and corners in one place, named after their
  task (#634). Its test checks the contrast of every text on every surface it may stand on; a new
  colour has to be added there. Screens still move over to it (#623).
- `features/ui/action-button.tsx`: the app's button (touch target of at least 48, AA contrast),
  used instead of React Native's `Button`, which is smaller and misses AA on Android. `kind` is
  `primary` (one per screen, the default), `secondary` or `destructive`; on a black screen use
  `secondary`.
- `__tests__/app/navigation.test.tsx` renders the real routes with `expo-router/testing-library`.

## Building with EAS

iOS and Android builds run on EAS (ADR-0002); there is no Mac. The profiles live in `eas.json`:

| Profile       | What it builds                                                                    |
| ------------- | --------------------------------------------------------------------------------- |
| `development` | Development client (`expo-dev-client`) for internal installs; loads JS from Metro |
| `preview`     | Release build for internal installs (testers), no dev tools                       |
| `production`  | Store build; `autoIncrement` raises the build number                              |

**First development build (Android)**

1. From `apps/heimro`, run `npx eas-cli@latest build --profile development --platform android`.
   If you are not logged in, run `npx eas-cli@latest login` first. The first build asks "Generate
   a new Android Keystore?" – answer Yes; EAS keeps the key.
2. Open the link EAS shows on the phone and install the APK. Android asks you to allow "install
   unknown apps" for the browser once.
3. Put the phone and the PC on the same Wi-Fi. Start Metro from the repo root with
   `pnpm --filter @nordbrise/heimro start`, then scan the QR code with the phone camera, or pick
   the server in the development build's launcher.

**Rules**

- Signing credentials are EAS-managed and stay on EAS, never in the repo. `credentials.json`
  (local credentials) is gitignored.
- The identifier `de.nordbriselabs.wallory` (iOS bundle identifier and Android package) is fixed:
  it decides the app's data sandbox, so changing it would leave every user's data behind
  (ADR-0010). `__tests__/config/app-config.test.ts` guards it.
- Android Auto Backup is off (`allowBackup: false`, ADR-0010); our own backup is the restore path.
- Build numbers are managed by EAS (`appVersionSource: remote`); the user-facing `version` stays
  in `app.json`. So `app.json` has no `buildNumber` or `versionCode`.
- EAS builds only from committed files (`requireCommit: true`), so local files such as test
  photos or invoices are never uploaded.

**Check the permissions** on a release variant: build a preview APK
(`npx eas-cli@latest build --profile preview --platform android`) and run
`aapt2 dump permissions <apk>`. Expect `INTERNET`, `VIBRATE` and what React Native and Expo core
merge in – no storage permissions and no `ACCESS_NETWORK_STATE`. A permission we do not need belongs
in `android.blockedPermissions` in `app.json`. The exception is `ACCESS_NETWORK_STATE`: the
development build needs it, so `plugins/with-camera-offline.js` blocks it in release builds only
(ADR-0045). Do not check the development APK: the dev launcher's
debug-only manifests add `CHANGE_WIFI_MULTICAST_STATE`, `ACCESS_NETWORK_STATE` and
`SYSTEM_ALERT_WINDOW`. That is expected there and no reason to change `blockedPermissions`.

## Device self-test of `stored-file-stat`

The device checks of ADR-0015 §6 (listed in #59) run as a self-test in the development build (#205), on
iOS and on Android:

1. Install a development build (`--profile development`) and connect it to Metro as above.
2. Open the dev menu (shake the device, or press `m` in the Metro terminal) and tap
   **Self-test: stored-file-stat**.
3. Read the report in the Metro terminal: a summary line, then `PASS` or `FAIL` per check, with a
   detail such as `diagnostic:EACCES`. It holds no paths.

- The Debug-only native code (`ios/StoredFileStatSelfTest.swift` inside `#if DEBUG`,
  `android/src/debug/`) creates links, a link loop, a folder without search permission, a
  mode-`000` file and a 3 MB file in `<cache>/stored-file-stat-self-test/`, never in `data/` or
  `snapshots/`. The self-test restores the modes and deletes that folder in a `finally` block after every run.
- Release builds hold none of it: the Swift functions are inside `#if DEBUG`, Android release
  builds get the empty stub in `android/src/release/`, and `app/_layout.tsx` requires the menu
  item only under `__DEV__`, so Metro leaves it out of release bundles. An Android
  `debugOptimized` build uses the release variant of the module and logs "not in this build".
- `realpath-data-folder` only reads `data/`. On iOS it passes only if the canonical path starts
  with `/private/var/`.

### Device checks of `syncToStorage` (ADR-0035 §4, #156)

The menu item **Self-test: stored-file-stat** runs the checks of `syncToStorage` after the ones
above, as a run of its own (`sync-setup` only if creating the cases failed, `sync-cleanup` last), in
the same report. Its cases are a link to a folder and a 3 MB file, next to the others in
`<cache>/stored-file-stat-self-test/`; the scratch folder is the top folder of every call, so
nothing outside it is synced.

1. Run it on iOS, on an Android **API 26 emulator** (the `minSdkVersion`, so a constant or function
   API 26 lacks fails there) and on Android of a current release.
2. Every `sync-*` check must pass:
   - `sync-file`: a regular file under the scratch folder syncs.
   - `sync-missing` (`ENOENT`), `sync-size-mismatch` (`SizeMismatch`), `sync-symlink-file` (`ELOOP`),
     `sync-directory-file` (`NotRegularFile`) and `sync-symlink-folder` (`ELOOP`, a link among the
     folders) are refused with that diagnostic.
   - `sync-native-error-without-path`: no native error names the scratch folder or a case.
3. Note the time of one call for the 3 MB file from `sync-large-file (ms:<n>)`.
4. Post device, OS version, build and the report as a comment on #156.
5. Check the privacy report of the new iOS EAS build: `fstat` falls under the existing reason
   `C617.1`, no new entry is needed (ADR-0035 §2).

Durability across a real power loss is not checked; it rests on the contracts of `fsync` and
`F_FULLFSYNC` (ADR-0035 §4).

### Write self-test of `createDirectory`, `writeNewFile` and `copyNewFile` (ADR-0040 §5, ADR-0060 §10)

The device checks of the writing functions run as a second dev-menu item, on iOS and on Android –
there on an **API 26 emulator** and on a current Android release:

1. Install a development build (`--profile development`) and connect it to Metro as above.
2. Open the dev menu and tap **Self-test: stored-file-stat writes**.
3. Read the report in the Metro terminal: `stored-file-stat write self-test (<platform>): N of N
passed`, then `PASS` or `FAIL` per check. It holds no paths.
4. Post the result as a comment on #157: device, OS version, build, the summary line and the
   detail of `write-3mb-duration` (`ms:<n>`, the time of writing 3 MB). Post the `copy-*` checks,
   with the detail of `copy-50mb-duration` (the time of copying 50 MiB), as a comment on #558.
5. For the peak memory of the copy (#558), watch the app's memory in Xcode's memory gauge or the
   Android Studio profiler while the self-test runs. The self-test cannot measure it itself.

What the checks prove:

- `write-new-file`, `write-3mb-duration`: `writeNewFile` creates a regular file of 1 000 bytes and
  of 3 MB whose bytes read back equal.
- `write-refuses-file`, `-folder`, `-file-link`, `-folder-link`, `-dangling-link`: `writeNewFile`
  rejects with `EEXIST` at a file, a folder, a link to a file, a link to a folder and a dangling
  link, and leaves each as it was: same type, a file's bytes unchanged, the linked folder still
  empty, nothing at the dangling link's target.
- `create-directory`, `create-directory-refuses-existing`: `createDirectory` creates one empty
  folder, and throws `EEXIST` at each of the five entries above, leaving them as they were.
- `native-error-without-path`: the raw native errors of the three functions name no path.
- `copy-new-file`, `copy-50mb-duration`: `copyNewFile` copies a small file and one of 50 MiB with
  equal bytes. The run needs about 105 MB of free storage for its scratch folder.
- `copy-refuses-file`, `-folder`, `-file-link`, `-folder-link`, `-dangling-link`: `copyNewFile`
  rejects with `EEXIST` at each entry above as the destination and leaves it as it was.
- `copy-refuses-source-link` (`ELOOP`), `-source-folder` (`NotRegularFile`), `-wrong-size` (a
  source shorter than the size given) and `-long-source` (a longer one; both `SizeMismatch`):
  `copyNewFile` rejects the source and creates nothing. A source that grows during the copy
  (`SourceTooLong`) cannot be timed on a device and is covered only by reading the code.

The Debug-only native code (`ios/StoredFileWriteSelfTest.swift` inside `#if DEBUG`,
`android/src/debug/…/StoredFileWriteSelfTest.kt`) creates the cases in
`<cache>/stored-file-write-self-test/`, never in `data/`; the self-test deletes that folder in a
`finally` block after every run. Release builds hold none of it (`android/src/release/` has an
empty stub). After the new EAS build, check its privacy report: ADR-0040 §4 expects no new entry.
The check of a link in a parent folder (ADR-0040 §5, last point) runs through the photo save and
belongs to #35.

### Restart latch (ADR-0046 §5, #325)

The latch lives in process memory: it survives a JavaScript reload and ends with the process. Two
dev-menu items show that on a device, without a restore and without touching a file:

- **Restore latch: take** logs `was FREE, is now held` or `was already HELD, nothing changed`.
- **Restore latch: release** logs `released`.

Read the result in the Metro terminal. The checks to run on iOS and Android are listed in #59.
`not in this build` means the build is older than #325: make a new development build.

### Earlier runtime (#351)

The native module counts the JavaScript runtimes of the process, in process memory. The dev-menu item
**Earlier runtime: show** logs what a restore will be told, and the count:

- `ruled-out (runtimes so far: 1)` after a real start: no earlier runtime can hold the database open.
- `possible (runtimes so far: 2)` after one reload, and higher after every further one.

Fast Refresh changes nothing. The checks to run on iOS and Android are listed in #59.

### Device checks of `list`, `unlink` and `mtimeMs` (ADR-0026 point 5, #48)

The self-test does not cover these yet; until it does, run them by hand on iOS and Android in a
development build, in a scratch folder under the cache directory, never in `data/`:

1. `list` of a folder holding a file, a folder, a link to a file and a link to a folder reports
   the links as `symlink` and lists nothing from inside the linked folder.
2. `list` of a link to a folder throws `ERR_FILE_STAT` (iOS `ELOOP`, Android `ENOTDIR`) instead of
   listing the target; `list` of a file and of a missing path throws too.
3. `lstat` reports `mtimeMs` (whole milliseconds, close to the time the file was written) on a
   `file` only, never on a folder, link or other entry.
4. `unlink` of an empty folder throws (iOS `EPERM`, Android `EISDIR`) and the folder still exists;
   `unlink` of a link removes the link and leaves its target; `unlink` of a missing path throws.
   `unlink` of a folder with a file in it throws the same, and the file is still there (#577).
5. No error message or diagnostic holds a path.
6. In the app (#577): make a manual backup, then a second one, and share the support data and leave the
   screen. Everything works as before; `backup-work/` and `<cache>/support/` are gone.

### Device checks of `removeEmptyDirectory` (ADR-0026 point 5, #572)

By hand like the ones above, on iOS and Android, in a scratch folder under the cache directory:

1. An empty folder is removed.
2. A folder with a file, and one with only an empty subfolder, throws (`ENOTEMPTY`), and everything in
   it is still there.
3. A link to an empty folder, a link to a folder with files and a broken link each throw (`ENOTDIR`);
   the link and its target are still there.
4. A file throws (`ENOTDIR`) and is still there; a missing path throws (iOS `ENOENT`, Android
   `NoSuchFileException`).
5. No error message or diagnostic holds a path.
6. In the app: share the support data and leave the screen; `<cache>/support/` is gone. Make a second
   manual backup; the folder of the one it replaces is gone.

### Document viewer (ADR-0060 §5, #551)

CI builds neither Swift nor Kotlin, so the local module `document-viewer` is proven only on a device.
Two dev-menu items use a synthetic one-page PDF in `<cache>/document-out/`, never a real document:

- **Document viewer: open test PDF** writes a new copy, opens it (Quick Look on iOS, a PDF app on
  Android) and logs `handed over`, or the fixed code: `no-viewer`, `cannot-preview`, `refused-path`
  or `failed`. `failed` is also logged by a build without the module.
- **Document viewer: revoke grants** ends the read access of the PDF app on Android and does nothing
  on iOS. The copy stays, so the PDF app must fail to open it again although it still exists.

Read the result in the Metro terminal; no line holds a path. The checks to run are listed in #558.

### Document picker (ADR-0044, #502)

The local module `document-picker` is proven only on a device, too. The dev-menu item **Document
picker: pick a test file** opens the file dialog; pick synthetic files only. It deletes its copy again
and logs:

- `picked and copied after … ms`, `cancelled after … ms`, or the fixed code: `no-picker`, `busy`,
  `unreadable`, `storage-full` or `failed`. `failed` is also logged by a build without the module.
- the number of files left in `<cache>/DocumentPicker/`, which must be 0;
- on iOS the number of files in the app's `tmp/` before and after. If it grows, the system's own copy
  may have stayed behind.

Read the result in the Metro terminal; no line holds a path, file name or size. The checks to run are
listed in #59.

## M0 – Creating the app (task for the agent team)

1. ~~Create the Expo app in this directory (TypeScript template, Expo Router), package name `@nordbrise/wallory`.~~ Done in #13.
2. ~~Check the Metro configuration against the current Expo monorepo docs and add `@nordbrise/home-core` as a dependency (`workspace:*`).~~ Done in #13.
3. ~~Let `tsconfig.json` extend `@nordbrise/config/tsconfig.base.json`.~~ Done in #13.
4. ~~Add `typecheck` (`tsc --noEmit`) and `test` scripts so Turbo and CI pick them up.~~ Done in #13.
5. ~~Set up the i18n skeleton with German as the only language (ADR-0005).~~ Done in #14.
6. ~~Create the EAS project (`eas.json` with `development`, `preview`, `production`) – iOS builds run via EAS because there is no Mac (ADR-0002).~~ Done in #15.

Direction: `LEITLINIE.md`; former specification: `docs/archiv/spec-heimro.md`.
