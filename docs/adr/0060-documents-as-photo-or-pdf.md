# ADR-0060: Take in, open and share documents as a photo or a PDF

- **Status:** Proposed
- **Date:** 2026-12-26
- **Scope:** heimro (document capture, PDF import, document page, sharing, start cleanup, the
  `stored-file-stat` module, a new local module `document-viewer`)
- **Decided by:** planner (agent), 2026-12-26, review by reviewer and security-reviewer in the PR
- **Founder gate:** no – no new npm package, no service, no account; data leaves the device only
  when the user shares one document and picks the target, or, on Android, opens one PDF after
  confirming that it goes to another app (§5; the export `CLAUDE.md` allows)
- **Amends** (none of them is edited; marking them "amended by ADR-0060" is a founder edit):
  - [ADR-0044](0044-document-picker-and-sharing-for-the-backup-screen.md) "Allowed use" →
    "Sharing": `shareAsync` may also get the one-time copy of **one** document (§6). Everything else
    there stays, the ban on sharing a wall photo included. "Picking": the cache folder can hold
    more than one copy in use (§7). Guard 4 and "Clean-up at start: step 1b" are extended (§8, §9).
  - [ADR-0025](0025-lazy-file-stat-in-the-start-cleanup.md) §1 and §6: step 1b empties one more
    folder and has one more fixed code (§8).
  - [ADR-0040](0040-native-exclusive-write-of-stored-files.md) §1–§2 and
    [ADR-0015](0015-local-native-module-for-file-facts.md): one more, additive function
    `copyNewFile` in the `stored-file-stat` module (§3).
  - [ADR-0035](0035-durable-stored-file-before-its-row.md) §1: one more step for a PDF, the
    comparison of the stored bytes with the picked ones, between its steps 2 and 3 (§3).
  - [ADR-0058](0058-keep-the-photo-id-while-its-file-cannot-be-checked.md): its scope is the photo
    save; its table, the remembered IDs and its message apply to `DocumentRepository.create` too
    (§1, §3).
  - [ADR-0026](0026-purge-and-orphaned-files.md) §4: the purge's file step gets one more step, the
    emptying of `document-out/`, with the fixed code `documentCopiesCleanupFailed` (§8).
  - [ADR-0012](0012-backup-format-and-restore.md) §4 (R11, the swap by renames, as amended by
    [ADR-0029](0029-keep-old-data-when-the-safety-backup-is-missing.md)): the step that swaps the
    data folder also empties `document-out/`, with the same fixed code (§8).
- **Related:** #464 (this decision), proposal #455, #476 (document photo), #477 (PDF), #478 (view,
  open, share), #502 and #510 (file dialog), #469 (document repository);
  [ADR-0011](0011-data-access-migrations-and-storage.md) §8,
  [ADR-0012](0012-backup-format-and-restore.md) §1, §7 and §11,
  [ADR-0022](0022-consumer-apps-without-servers.md),
  [ADR-0026](0026-purge-and-orphaned-files.md) §4 and §5,
  [ADR-0027](0027-camera-import-and-photo-processing.md),
  [ADR-0037](0037-camera-without-google-scanner-modules.md),
  [ADR-0058](0058-keep-the-photo-id-while-its-file-cannot-be-checked.md) (the retry after a failed
  create),
  [ADR-0059](0059-storage-of-the-document-kind.md)

## Context

Milestone 16 lets the user file a quote, contract, invoice or manual as a photo or as a PDF, look
at it without a network and pass a single one on. The table `document` has `file_path` and
`file_type` (`image`, `pdf`) since migration 0002; the file service already knows the folder
`document` and the extensions `jpg` and `pdf` (`services/files/stored-file-path.ts`). What is not
decided:

- A PDF comes from another app through the file dialog. Its name, type and size are untrusted
  (ADR-0044), and its content can be anything: not a PDF at all, cut off, 2 GB, or a PDF with
  scripts, links and attachments.
- The stored-file write of ADR-0040 takes all bytes as one array. That fits a 3 MB photo, not a
  large PDF.
- The app has nothing that shows a PDF. Whatever does must work offline and must not let a PDF run
  code or open a connection inside Heimro.
- ADR-0044 forbids sharing "a single photo or invoice". Passing an invoice to a contractor or an
  insurer is the reason to file it, so this needs a narrow, explicit change.
- ADR-0026 §4 demands that no derived copy of a purged file outlives it by design, and that none
  lies under `files/`.

The file dialog is the local module `document-picker` of #502 (the fallback of ADR-0044), or
`expo-document-picker` if its open condition is met by then. Both give a copy in
`<cache>/DocumentPicker/<uuid>.<extension>`. Nothing below depends on which of the two it is.

Everything said here about platform APIs comes from their documentation and was not run on a
device; the device checks are listed in §10.

## Decision

A document has exactly one stored file, a JPEG or a PDF, under `data/files/document/`. A photo goes
through the photo pipeline unchanged; a PDF is recognised by its own bytes, limited to 50 MiB,
copied in pieces by native code and stored byte for byte. Heimro never parses, renders or runs a
PDF: the system shows it, from a one-time copy in the cache; on Android that is another app, and
the user confirms it first. One document can be shared, after a tap, as such a copy. No stored or exported format changes.

### 1. Photos of documents

- A document photo from the camera or the gallery runs through the pipeline of ADR-0027 without any
  change or option: the same sources and permissions (§1 there), conversion to a JPEG with at most
  3000 px on the long edge, upright (§2), stripped by the allow-list and verified (§3). The result
  is a `VerifiedJpeg`; it holds no EXIF, XMP or GPS. No original is kept (ADR-0027 §7).
- It is stored as `document/<id>.jpg` in the order of ADR-0035 §1: exclusive native write
  (ADR-0040), `lstat` and size check, `syncToStorage`, and only then the row, with `file_type`
  `image`. The file service gets a write for it that accepts only a `VerifiedJpeg`, next to
  `writeStoredPhoto`; the shared steps are not copied.
- Every rule of the photo save applies: each attempt is a save phase under the capture lock; a
  failed path is never used again; the save keeps its `VerifiedJpeg` in memory until the row
  exists; a deliberate leave asks first.
- **A retry after a failed `DocumentRepository.create`** follows ADR-0035 §1 as amended by
  ADR-0058. ADR-0058 names only the photo save; this ADR applies it to a document save, photo or
  PDF, unchanged:
  - The table of ADR-0058 decides by the state of the synced file (whole, missing, other size or no
    regular file, cannot be determined) and by whether a failed create with this ID may have stored
    a row. The ID is reused only for a whole file. If the file cannot be checked and a create may
    have stored the row, the attempt fails and the ID stays as it is; a new ID there could store
    the document twice.
  - "Certainly stored nothing" and "may have stored the row" are told apart for
    `DocumentRepository.create` exactly as ADR-0058 lists them for `PhotoRepository.create`
    (`write-failed` at `commit`, `rollback-failed` and every unlisted error count as "may have").
  - The save remembers each ID whose row may exist, until the save ends or that ID's file is found
    missing. While it remembers one, no failure message claims that the document is "nicht
    gespeichert"; it asks the user to look for the document before taking or picking it again. The open-save guard is the same one (ADR-0035 §5 point 5): no restore starts
    while a document save is open, and a document save writes nothing while a restore runs.
- `document.taken_at` does not exist; the document's date is the user's input (#475). The gallery's
  EXIF date is not read for a document.
- No scanner, crop or text recognition (ADR-0037 keeps the Google scanner modules out).

### 2. Recognising a PDF

The picked copy is checked before the form opens, in a pure function plus one file read. It decides
by the bytes of the copy alone:

1. **A regular file.** `lstat` of the copy is a `file` (never a link), its real path lies directly
   in `realpath(<cache>)/DocumentPicker/`, and its name begins with the picker's UUID (§3, "The
   source path"). What follows the UUID is not checked.
2. **Size.** The size `lstat` reports is at least 1 byte and at most the limit of §3.
3. **Header.** Bytes 0–4 are `%PDF-`, byte 5 is `1` or `2`, byte 6 is `.`, byte 7 is a digit.
   Nothing may stand before the header.
4. **End.** The last 1024 bytes (or the whole file, if shorter) contain `%%EOF`.
5. **Digest.** The app reads the copy once in chunks and keeps its SHA-256 and the number of bytes
   read, which must equal the size of point 2.

- The result is a branded `VerifiedPdf` (the cache path, the size, the SHA-256) that only this
  check creates. The PDF write of the file service accepts nothing else, as the photo write accepts
  only a `VerifiedJpeg`. It lives in memory with the form: in no state store, navigation parameter
  or log.
- **`name`, `mimeType`, `size` and `lastModified` of the file dialog decide nothing**, and neither
  does the extension in the copy's name, which comes from the other app. They appear in no log, no
  error and no message. The stored extension is always `pdf`, from the app's own result.
- The check does not parse the PDF: no cross-reference table, no objects, no page count. A parser
  for hostile input would be the largest risk in this feature, and the app does not need what it
  would find. So an encrypted PDF, one with forms, scripts or attachments, and one that a viewer
  later cannot show all pass. They are stored as inert bytes.
- **Failures** are a closed set of kinds without any data from the file: `not-a-pdf` (points 1, 3),
  `incomplete` (point 4), `too-large` (point 2, with the limit as the only value), `empty`,
  `read-failed`. The German texts (#477) say what the app takes (a PDF of up to 50 MB, or a photo)
  and the next step: pick another file, or take a photo of the paper. For `incomplete` the text
  says the file seems to be cut off and to load or export it again.
- **Limit we state:** a PDF with bytes before its header, or with more than 1024 bytes after
  `%%EOF`, is refused although some viewers open it. Such files are rare. The strict rule reduces
  how many files that are a PDF and something else at once get into the store; it does not keep
  them out, since a file can satisfy the header and end rule and still be valid in another format.
  No security property of this ADR rests on the check (see "Consequences").

### 3. Size, free storage and writing the bytes

- **Limit: 50 MiB (52,428,800 bytes), one constant in the app.** Reasons:
  - Scanned contracts and device manuals are typically 1–30 MB; 50 MiB covers them with room.
  - Every stored file is in every backup and is copied again for a safety backup, a restore and a
    share. A few very large files would make backup and restore fail on a nearly full phone
    (ADR-0012 §7).
  - The app reads the file with a SHA-256 in plain JavaScript twice for a save (check, stored
    file) and twice for each later open or share (source, copy), the latter under the data lock.
    How long that takes at 50 MiB is **not measured**; we expect seconds and show a progress
    indicator. §10 measures it and "Re-examine" names the threshold.
  - The limit is no stored format. It can be raised later without a migration. **It is never
    lowered:** the same constant bounds what §6 copies for opening and sharing, so a lower value
    would lock the user out of a document an earlier version stored. An intake limit below it would
    need a new ADR and a separate read constant that stays at the highest limit ever shipped.
- **Free storage.** A save does not start unless the free storage is at least the size of the PDF
  plus the 200 MB reserve (`STORAGE_RESERVE_BYTES`, ADR-0012 §7), read right before the write. The
  message names the next step ("Speicher verwalten"), and the form keeps its input. The file dialog
  has already made its own copy before any check can run (ADR-0044 "Large backups"); the limit
  cannot prevent that copy, only refuse to keep it. A copy that failed the check is deleted at
  once.
- **Writing without holding the file in memory.** `writeNewFile` of ADR-0040 takes the whole file
  as one array, which crosses the bridge and is copied again. For a PDF the `stored-file-stat`
  module gets one more asynchronous function:

  ```ts
  /**
   * Creates a new regular file at `destinationPath` and copies the regular file at `sourcePath`,
   * whose size must be `expectedSize` bytes, into it. Rejects if any entry, a link included, is at
   * `destinationPath`, and never reads or writes through a link. A partial file may remain.
   */
  copyNewFile(sourcePath: string, destinationPath: string, expectedSize: number): Promise<void>;
  ```
  - Native steps, each descriptor closed on every way out: open the source with
    `O_RDONLY | O_NOFOLLOW`, `fstat` it (a regular file of `expectedSize`, else throw); open the
    destination with `O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW`, mode `0600`, exactly as
    `writeNewFile` does (ADR-0040 §2 step 1, with the same limits for parent folders); copy in a
    loop through one buffer of 64 KiB, continuing after a short write and retrying on `EINTR`;
    stop with an error if more than `expectedSize` bytes come; `fstat` the destination (a regular
    file of `expectedSize`); close both. No `fsync`: `syncToStorage` stays the one step that makes
    the file durable.
  - The same calls as ADR-0040's table (`open`, `read`, `write`, `fstat`, `close`; on Android
    `android.system.Os`, no `FileInputStream`, `FileOutputStream` or `java.io.File`; in Swift no
    `FileManager`). No new required-reason API for the privacy manifest.
  - Path and size rules, error contract and tests as ADR-0040 §1, §3 and §5: `index.ts` refuses a
    bad path or size as a rejected promise before any native call; native code throws only
    `ERR_FILE_STAT` with a fixed message; no path, no `cause`. `FileStatOperation` gains
    `'copyNewFile'`. The `StoredFileWrites` port gets the function; its fakes follow.
  - **The source path is checked like the destination.** `index.ts` refuses a `sourcePath` that is
    not absolute, holds a NUL, or has a `.` or `..` segment, before any native call. The file
    service passes a source only if it comes from a `VerifiedPdf` and its real path lies directly
    in `realpath(<cache>)/DocumentPicker/` (no subfolder). The name check covers only the UUID at
    the start of the copy's name, in upper or lower case, as in ADR-0044 "Picking": the extension
    comes from another app, so a name with any extension or with none is accepted, and a valid PDF
    is never refused for it (§2). A name that does not begin with a UUID is not the picker's; it
    ends the check of §2 with `not-a-pdf` and never reaches a native call. The name carries no
    security: that rests on `lstat` showing a regular file, on the real path directly in the
    folder, on the path rules of `index.ts` above and on `O_NOFOLLOW`.
  - So the memory a PDF save needs is one 64 KiB buffer in native code plus one chunk at a time in
    JavaScript for the digests, whatever the size of the file.

- **The order of a PDF save**, each attempt a save phase under the capture lock with the open-save
  guard (ADR-0035 §1):
  1. `lstat` the cache copy again: a regular file of the `VerifiedPdf`'s size. If it is gone (the
     system may evict cache files), the save ends with `source-gone`: no retry, the user picks the
     file again, the form keeps its input.
  2. Free storage as above.
  3. `copyNewFile(<cache copy>, <data/files>/document/<id>.pdf, size)`, after the folder checks the
     file service already makes.
  4. `lstat`: a regular file of that size, its real path inside `realpath(data/files)`.
  5. **Compare:** read the stored file once in chunks; its SHA-256 must equal the `VerifiedPdf`'s.
     So what is stored is what was checked, even if the cache copy changed in between or the copy
     went wrong. A difference fails the save like a size mismatch.
  6. `syncToStorage`.
  7. `DocumentRepository.create` with `file_type` `pdf`.

  A failure in steps 3–6 leaves at most an orphan for the orphan cleanup (ADR-0026 §5), never a
  row, and the path is never used again: a retry takes a new ID. A failed create (step 7) is retried
  as ADR-0035 §1, amended by ADR-0058, says: the table of ADR-0058 applies to
  `DocumentRepository.create`, with the remembered IDs and the message that does not claim "nicht
  gespeichert" (§1). A reused ID means the same stored file; steps 1–6 are not run again for it.
  "Erneut versuchen" uses the same `VerifiedPdf` and the same input and creates no second
  document, except in the one case ADR-0058 leaves open: the row was stored, and its file then has
  another size or is no regular file. The retry then takes a new ID (see "Residual risks").

  **Addition of 2027-01-01 (#648): the save after `source-gone` and after a difference in step 5**, as
  built with #477:
  - `source-gone` ends the attempt, not the save. The save stays open, so no restore starts, and it
    goes on with the file the user picks again ("Datei erneut wählen"). IDs whose row may exist stay
    remembered (§1).
  - A difference in step 5 is a failure kind of its own, `content-mismatch`, and not the one of a size
    mismatch. It offers "Datei erneut wählen" instead of "Erneut versuchen": the copy in the cache is
    probably no longer the checked file, so a retry could only fail again and leave another orphan.

- **The cache copy** is only read. It stays while the form or a save of it is open, and is deleted
  when the row exists, when the user discards or leaves, when a check fails, and at every start
  (§7, §8).

### 4. A PDF is stored unchanged

The stored file is byte for byte the picked file (§3 step 5). Heimro removes or rewrites nothing in
it: no metadata, no scripts, no attachments.

- A PDF is a document somebody else made: the quote from the roofer, the signed contract. Changing
  one byte breaks a digital signature, and the user files it as evidence.
- Removing metadata means parsing and rewriting a PDF. That needs a PDF library (a new dependency
  with its own risks) or own code that can damage the user's only copy without anyone noticing.
- The case differs from photos. A photo's GPS is added by the user's own phone, silently, and
  shows where they live; ADR-0027 removes it. A PDF's metadata (author, program, dates) were put
  there by whoever wrote it and usually describe the sender.
- **What follows, stated openly:** a stored PDF can hold metadata, and a PDF the user made
  themselves (a scan app, "print to PDF") can hold their name or device. It stays on the device and
  goes into the user's backups; it leaves only when the user shares or opens it (§5, §6). The text
  shown before sharing says that the file goes out as it is.
- Scripts and links in a stored PDF are inert bytes. Nothing in Heimro interprets them (§5).

### 5. Looking at a document

**A photo** is shown in the app like a wall photo: the stored file, read-only, in the zoomable
view. No copy is made, and the content is **not** checked before it is shown: the system's image
decoder gets the file as it does for every wall photo. A file it cannot decode gives the message
of "A missing or wrong file" below. The content check of §6 guards only what leaves Heimro.

**Addition of 2027-01-01 (#648): for showing a photo, the decoder's error is enough.** The app checks
that the path lies under `document/`, but does not call `locateStoredFile`, so it would show a link
there although it never shares one. Heimro itself cannot bring such a link in: the document save
creates its file exclusively and as a regular file (§1, §3). A restore ignores the attributes in the
ZIP, creates each entry new, confirms by `lstat` and `realpath` that it is a regular file in its place
(`staging-entry-sink.ts`), and checks by `lstat` that each stored file is a regular file of its size:
normally after the swap (ADR-0012 §4 R12), and without existing data before it, still in
`restore-staging/` (ADR-0057 §2).

**A PDF is shown by the system, never by Heimro's own code:**

- **iOS:** Quick Look (`QLPreviewController`), presented over the document page. The copy stays in
  Heimro's cache and goes to no other app unless the user uses Quick Look's own share button.
- **Android:** an `ACTION_VIEW` intent with the type `application/pdf` for a PDF app on the device.
  Android has no PDF view that is part of every system.
- **On Android, opening is leaving Heimro, and the user confirms it first.** `startActivity` with
  `ACTION_VIEW` shows a choice only if several PDF apps are installed and none is the default. With
  a default app, or with exactly one PDF app, the system starts that app at once: the user picked
  nothing. So:
  - the button on Android reads "In anderer App öffnen" (on iOS "Öffnen"), through i18n;
  - before `openPdf` is called, the page shows the same short text as before sharing (§6): the file
    leaves Heimro, unencrypted and as it is, and the app that opens it can read it, with the added
    sentence that Android decides which app that is if one is set as default or only one is
    installed. `openPdf` is called only after the user confirmed, every time, with no "do not ask
    again";
  - never without the tap: no automatic open, none from a list, a notification or a background
    task.

  **Why not `Intent.createChooser` instead:** a chooser can start a single matching app without
  showing itself (the system's auto-launch of a single choice; `EXTRA_AUTO_LAUNCH_SINGLE_CHOICE`
  to switch that off exists only from API 29, and we support API 26). It would give the consent in
  the common case of several apps and miss the case of one, which is the one that matters. The
  notice is Heimro's own screen, works the same on every release and can be tested in Jest. A
  chooser on top of it would be a second dialog for the same question.

- **The viewer never gets the stored file.** It gets a one-time copy (§6 "The copy"), so nothing
  outside the file service can change or keep open a file under `data/files/`, and a path that a
  viewer saw is never written again.
- **A new local Expo module `document-viewer`** in `apps/heimro/modules/` does both, on the pattern
  of ADR-0015. It has two functions, `openPdf(path)` and, on Android, `revokeGrants()`. **This is
  native code of its own and needs its own issue and PR before #478.**
  - **Dependencies:** `ExpoModulesCore` and QuickLook from the iOS SDK, and on Android
    `androidx.core:core`, for `androidx.core.content.FileProvider`. The first draft said that
    `expo-sharing`'s provider "already uses" it as checked in ADR-0044. That was wrong: the table
    of ADR-0044 lists only `com.facebook.react:react-android` as a Gradle dependency of
    `expo-sharing` and says nothing about `androidx.core`. We expect it in the app through React
    Native, but that is not checked. So `androidx.core:core` becomes a **direct Gradle dependency
    of the module**, recorded here: license Apache-2.0, free, from Google's Maven repository the
    build already uses; the classes the module uses (`FileProvider`, and nothing else from the
    library) hold no network code. The check that Heimro is in front (`RESUMED`) before an app is
    started also uses `Lifecycle` and `LifecycleOwner` of `androidx.lifecycle`, which only tell the
    state of the activity. We expect them transitively through `androidx.core:core`, so they are no
    direct dependency; a build has yet to prove it (#558; added with #478). **Duty of the module PR:** it states the version of
    `androidx.core:core` the app resolves before and after the change, read from Gradle's
    dependency report of a development build. The module declares no version higher than the one
    already resolved; if the two values differ, or the library is not in the app before, the PR
    stops and the `security-reviewer` decides on the new version first.
  - **The native path check of `openPdf`,** before anything else: `path` is absolute, without NUL
    and without a `.` or `..` segment; its folder has the real path
    `realpath(<cache>)/document-out/<32 lower-case hex>`, and `lstat` shows that folder and
    `document-out` as directories, not links; the file name is one of the fixed list of §6, ends
    in `.pdf` and never in `.partial`; the file is opened with `O_RDONLY | O_NOFOLLOW` and `fstat`
    shows a regular file (where the platform API needs a path and not a descriptor, `lstat` of the
    path shows a regular file right before the hand-over). Everything else is `refused-path`.
  - **Android, the provider:** the module declares in its library manifest its **own subclass** of
    `FileProvider` (so it cannot merge with another library's entry) under its **own authority**
    `${applicationId}.documentviewer`, with `exported="false"` and `grantUriPermissions="true"`.
    Its paths XML has exactly one entry, one `<cache-path>` for `document-out/`. The module gets
    its URI only from `FileProvider.getUriForFile` with this authority. **It never uses the
    provider of `expo-sharing`** (`SharingFileProvider`) or of any other package, whose paths are
    wider. `app.json` stays unchanged.
  - **Android, the intent:** it carries the one `content://` URI as its data and
    `FLAG_GRANT_READ_URI_PERMISSION` as its only grant flag: never the write flag, never
    `FLAG_GRANT_PERSISTABLE_URI_PERMISSION`, never `FLAG_GRANT_PREFIX_URI_PERMISSION`, and no
    `ClipData` with further URIs. The module calls `startActivity` and maps
    `ActivityNotFoundException` to `no-viewer`; it does not query installed apps and does not call
    `grantUriPermission` for a package, so its manifest has no `<queries>` entry and no
    `<uses-permission>`.
  - **Android, taking the read access back:** `revokeGrants()` calls
    `Context.revokeUriPermission(<root URI of the provider's one path>, FLAG_GRANT_READ_URI_PERMISSION)`.
    By the documentation this ends every grant for that URI and for all URIs below it, so it needs
    no memory of the last URI and works after a restart of the app. The app calls it before
    **every** emptying of `document-out/` (§8), and in step 1b at every start. A failure is a fixed code and never stops the emptying. What it cannot do: an app that
    already holds the file open, or copied it, keeps what it has. `expo-sharing` grants and never
    revokes (ADR-0044); for shared copies that stays as it is, since their URIs belong to its
    provider.
  - **iOS:** the data source returns the copy's file URL; editing stays off (the default of
    `previewController(_:editingModeFor:)`). If `QLPreviewController.canPreview` says no, the
    result is `cannot-preview`.
  - Errors are fixed codes (`no-viewer`, `cannot-preview`, `refused-path`, `failed`) without path,
    URI, `message` or `cause`. One adapter file imports the module, and it accepts only the branded
    value of §6. On Android the adapter's open function also takes a branded confirmation value
    that only the confirmed notice creates, so no code path reaches `openPdf` without it. The value
    is good for one call and for one document: it holds that document's ID, the adapter refuses it
    for another document, and the call uses it up, so the same value opens nothing a second time.
- **What a PDF never may do in Heimro:**
  - Heimro's own code never parses, renders or executes it: no WebView, no pdf.js, no PDF
    library, no JavaScript engine, in any version without a new ADR. **In which process Quick Look
    renders is an unchecked assumption:** we expect a system process outside the app, as Apple
    describes for previews, but did not verify it, and `QLPreviewController` is presented by
    Heimro. If the check of §10 finds that the PDF is rendered inside Heimro's process, this
    decision is re-examined before a build with the viewer goes to testers.
  - Heimro opens no connection for it, loads nothing a PDF refers to, and never passes a link or
    address from a PDF to `Linking` or any other API.
  - It gets no write access and no lasting read access, and it never reaches a path outside the
    one copy.
- **Outside Heimro's control, stated openly:** on Android the PDF app is another app in its own
  sandbox. Whether it follows a link the user taps, or runs a script inside its own process, is
  that app's matter; it can read exactly the one copy. Which app it is, Android decides when a
  default is set or only one PDF app is installed; that is why the user confirms first (above).
  On iOS a tapped link opens in the browser,
  and Quick Look's own share button can pass the copy on; both are the user's own taps in a system
  screen. Because the copy has a neutral name and a one-time path (§6), that is the same as sharing
  it.
- **No program for it:** on `no-viewer` (Android) or `cannot-preview` the page says in plain German
  that no app on this device can show the PDF, that the document is still saved, and offers
  "Teilen" (to pass it to an app of the user's choice) and closing the message. It names no store
  and opens none. A password-protected PDF is the viewer's matter; Heimro neither asks for nor
  stores a password.
- **A missing or wrong file:** if `locateStoredFile` does not find a regular file, if a photo
  cannot be decoded for display, or if on opening a PDF or sharing the content does not fit
  `file_type` (§6 "The copy", step 3), the page says so calmly, keeps every field
  visible and editable, and deletes nothing.
- Everything works in flight mode: copy, check and the hand-over are local.

### 6. Sharing one document

ADR-0044 says under "Allowed use" that `shareAsync` never gets "a single photo or invoice". **This
ADR changes that sentence for exactly one case:** the file of **one document**, as a one-time
copy, **after the user tapped "Teilen" on that document's page.** Everything else in ADR-0044
stays in force:

- Never a wall photo, never several documents in one call, never a folder, a database path, a
  `*.partial` file, a URL that is not `file://`, and never the stored file under `data/files/`
  itself.
- Never without the tap: no automatic share, no share from a list or a background task.
- Before the dialog opens, the page says in one short text that the file leaves Heimro, unencrypted
  and as it is, and that the app the user picks can read it. Sharing starts only after the user
  confirmed.
- The receiving side of `expo-sharing` stays forbidden; the app calls only `shareAsync` and
  `isAvailableAsync`, from the one adapter file.

**The copy** (for sharing and for opening a PDF alike), made under the data lock like the one-time
copy of a safety backup, so that neither a purge nor a restore runs meanwhile:

1. Delete every earlier copy (§8); at most one exists.
2. `locateStoredFile` for the document's `file_path`; free storage of its size plus the 200 MB
   reserve, else the page offers "Speicher verwalten" and shares nothing. A file over the limit of
   §3 is not copied. Because that limit is never lowered (§3), this can only be a file from a
   crafted backup, never one the app stored itself.
3. Copy in chunks to `<cache>/document-out/<random 128-bit name>/<base name>.<ext>.partial`, read
   it back, and compare size and SHA-256 with the source's. Then check the copy's content against
   `file_type`: for `pdf` the header and end rule of §2; for `image` the verification pass of
   ADR-0027 §3 without the target size (a JPEG whose only metadata segments are the allowed ones,
   so nothing with EXIF or GPS goes out, even if a restored backup brought such a file in).
4. Rename it to its final name. Only a checked copy ever has a final name.

- The result is a branded `DocumentCopy` that only these steps create. The share adapter takes a
  `ShareableZip` or a `DocumentCopy`, the viewer adapter a `DocumentCopy` of a PDF; neither takes a
  string.
- **A shared or opened path is never written again:** every copy gets a new random folder. Sharing
  twice gives two different paths. The reason is ADR-0044's: on Android the read access belongs to
  the URI and outlives the file.
- **The name** is one of a fixed, append-only list, chosen by the document's kind (ADR-0059):
  `Heimro-Angebot`, `Heimro-Vertrag`, `Heimro-Rechnung`, `Heimro-Anleitung`, `Heimro-Dokument`,
  with `.pdf` or `.jpg`. It never holds the title, a vendor, a contact, an amount, a date or an ID.
  The list is append-only because the clean-up finds copies by these names.
- **Options:** on Android `mimeType` (`application/pdf` or `image/jpeg`, from the app's own check)
  and `dialogTitle`; on iOS `dialogTitle` and `anchor` only, never `mimeType` or `UTI` (ADR-0044
  fact 9).
- The copy is not deleted when `shareAsync` resolves (ADR-0012 §6); §8 says when.
- If sharing is not available or rejects, the page shows a fixed German message with a next step
  and no library text.

### 7. The file dialog for PDFs

These rules of ADR-0044 "Picking" apply to a PDF unchanged:

- One adapter file opens the dialog, for backups and for PDFs. No type filter and one file only: a
  provider may report a PDF under another type, and the content decides (§2).
- The dialog opens only after the start cleanup has settled, and the data lock is not held while
  it is open.
- Cancelling changes nothing and shows no error. A rejection (for example a cloud file without a
  network) becomes a fixed code and a German message with a next step; no native text is passed
  on.
- The copy is only read and treated as a crafted file. No lasting read permission is stored.
- A result that arrives after the user left the form is deleted at once.
- The limits about cloud providers and large files hold for PDFs too.
- **The limit "iOS: a second copy" of ADR-0044 holds for PDFs, with its condition.** With
  `asCopy: true` the system makes its own copy of the picked file, and `expo-document-picker` does
  not delete it; where it lies and for how long is not checked. For a PDF that would be a copy of
  the user's document outside every clean-up of §8, and one that outlives the final deletion of
  the document (ADR-0026 §4). So, as ADR-0044 demands for backups: if the device check (§10)
  finds that it stays behind, the picker must delete it reliably, or iOS uses the local module
  `document-picker`, which works on the system's copy and deletes it itself. **No build that
  takes in PDFs goes to testers before this is settled**, whichever picker is used.

**Changed for both uses:** ADR-0044 empties `<cache>/DocumentPicker/` "except the copy still in
use". With PDFs, a backup pick (kept for "Erneut versuchen") and a PDF pick (kept while its form is
open) can exist at the same time, in two tabs. So the adapter keeps the copies in use as a set in
memory, each entered when its pick returns and removed when its owner is done; every emptying of
the folder spares exactly the members of that set. Neither use deletes the other's copy. After a
restart the set is empty and step 1b deletes everything, as today.

### 8. Cleaning up copies

`<cache>/DocumentPicker/` (picked PDFs) follows §7 and ADR-0044. `<cache>/document-out/` (copies
for sharing and opening) is emptied, by the link-safe removal of `cache-copies.ts` (only 32-hex
folders, only regular files of a known name, never through a link, never recursive).

**The set of names must grow first.** Today `cacheCopyKind` in
`apps/heimro/services/backup/cache-copies.ts` builds only `<base name>.zip` and
`<base name>.zip.partial`, so it would leave every document copy behind as an unknown entry. The
PR that adds the copy extends it so that the kind of `document-out/` knows, for every base name of
the list in §6, exactly `<base name>.pdf`, `<base name>.pdf.partial`, `<base name>.jpg` and
`<base name>.jpg.partial`, and nothing else; the kinds of `support/` and `shared-backup/` keep
their two ZIP names. Guard 8 covers these names one by one.

On Android each emptying is preceded by `revokeGrants()` (§5). The folder is emptied:

- **before each new copy** is made (§6 step 1);
- **when the user leaves the document page**, under the data lock, so after a copy still being
  made;
- **at every start, with or without a restore marker:** step 1b of the start cleanup (ADR-0044)
  empties this folder too. A failure is reported as `DocumentCopiesCleanupFailedError` with the
  fixed code `documentCopiesCleanupFailed` and step `'document-out'` (added to the codes of
  ADR-0025 §6), and skips no other folder and no other step;
- **when a document is deleted for good** (ADR-0026 §4, "Derived copies"): every run of the purge's
  file step whose purged rows named at least one path under `document/` empties the folder, still
  under the data lock, whether or not the stored file itself could be removed. The folder is
  emptied as a whole, because a copy's name says nothing about which document it came from. **If
  the emptying fails there,** the purge goes on: the failure is recorded with the fixed code
  `documentCopiesCleanupFailed`, removes no row from the purge's work and undoes nothing, and step
  1b of the next start empties the folder. Until then the copy can outlive its document; that is
  the one gap, stated under "What remains";
- **when a restore swaps the data:** the copies come from the data that is replaced, so the step
  that swaps the data folder empties `document-out/` too, under the data lock the restore holds.
  A failure there never fails or undoes the restore; it gets the same fixed code, and step 1b of
  the start that follows a restore empties the folder anyway;
- with "delete all data", when it comes, like `<cache>/shared-backup/`.

So no copy outlives the final deletion of its document by design. Never deleted when `shareAsync`
or `openPdf` resolves: on Android that says only that the other app was started. No copy ever lies
under `files/`, so none is in a backup or seen by the orphan cleanup.

What remains: a start cleanup that is skipped or cannot use `FileStat` deletes nothing (ADR-0025
§3, §5); the copy then stays in the private cache until the next of the moments above. The same
holds after a failed emptying in the purge or the restore. A copy another app has already read or
still holds open is outside Heimro's reach, also after `revokeGrants()`. Whether Quick Look keeps
thumbnails or working copies of its own that this clean-up does not reach is not known (§10). The
system's own copy of a picked file on iOS is the matter of §7.

### 9. Guards

Jest tests, added by the PR that adds the code they guard:

1. **File dialog (extends ADR-0044 guard 1):** still exactly one adapter file names the picker
   module or package. The PDF feature imports the adapter only.
2. **PDF check:** a table test with synthetic byte arrays (no real document): a valid header for
   each accepted version, bytes before the header, a wrong version, no `%%EOF`, `%%EOF` earlier
   than the last 1024 bytes, 0 bytes, one byte over the limit, a link in place of the file. The
   untrusted fields set to misleading values change no result and appear in no failure or log line.
3. **PDF save:** the recorded order is copy, `lstat`, compare, sync, create; a digest that differs,
   a missing cache copy and too little storage each leave no row; nothing but a `VerifiedPdf`
   reaches the write; a source path outside `DocumentPicker/`, in a subfolder of it, or whose name
   does not begin with a UUID reaches no native call; a name with a UUID and an unusual extension
   (a space, a second dot, a `~`) or with none is accepted. **Retry after a failed create, for a
   photo and for a PDF:** one case per cell of ADR-0058's table. In particular, a create that
   failed at its commit followed by a file that cannot be checked (the module does not load,
   `lstat` throws, `data/files/` is not its folder) fails the attempt, keeps the ID, writes no
   second file and creates no second document, and the message does not say "nicht gespeichert";
   the same file state after a create that certainly stored nothing takes a new ID.
4. **Sharing (extends ADR-0044 guard 4):** only a `ShareableZip` or a `DocumentCopy` reaches
   `shareAsync`; a wall photo's path, a path under `data/`, a plain string and a second document in
   one call are refused. The options per platform are as §6. The allowlist of the package's
   imports (guard 1 there) is unchanged.
5. **One-time path:** sharing or opening twice gives two paths, none under `data/`; a copy that
   differs from its source, fails its content check or has no space is neither shared nor opened; a
   JPEG with an EXIF segment is not shared.
6. **Viewer:** only one adapter file names `document-viewer`; it passes only a `DocumentCopy` of a
   PDF; `no-viewer` and `cannot-preview` reach the page as their codes; a native rejection whose
   message holds a path or URI leaves the adapter as a fixed code only. **No `openPdf` without the
   confirmation on Android:** the page calls the module only after the notice was confirmed, on
   every open; cancelling the notice calls nothing and makes no copy; the adapter refuses a call
   without the branded confirmation value, with a value already used for one call, and with a
   value made for another document; the Android button's text is the key of "In anderer App
   öffnen". **The module's manifest, read as text:** a Jest test reads the module's
   `AndroidManifest.xml` and its paths XML and fails unless the provider has `exported="false"`
   and the authority `${applicationId}.documentviewer`, the paths XML has exactly one path entry
   (a `<cache-path>` for `document-out/`), and the manifest has no `<uses-permission>` and no
   `<queries>`. A second test reads the module's Kotlin source as text and fails if it names
   the write, persistable or prefix grant flag, `ClipData`, or another provider's authority.
7. **No PDF code in the app:** `apps/heimro/package.json` lists no WebView and no PDF rendering
   package; the test names the packages it refuses and fails on any of them.
8. **Clean-up:** step 1b empties `document-out/` with and without a restore marker, and its
   failure skips nothing; leaving the page, the purge's file step and the restore's swap empty it;
   a failed emptying stops neither the purge nor the restore and shows up as its fixed code; a
   second pick spares a copy that is in the set of §7, for both owners. **Names:** for every base
   name of §6 the removal deletes `.pdf`, `.pdf.partial`, `.jpg` and `.jpg.partial` and leaves a
   file of any other name (a `.zip` included) as an unknown entry; the ZIP kinds still delete only
   their two names. On Android `revokeGrants()` is called before each emptying, and its failure
   does not stop the emptying.
9. **Names:** every base name the app writes is in the append-only list, and no name contains a
   value of the document.

### 10. Device checks

Added to #59 by the PRs that bring the code, on iOS and on Android (API 26 and a current release):

- `copyNewFile` copies a 50 MiB file with equal bytes and rejects on an existing entry, a link at
  either path and a wrong size; the time and the peak memory are recorded.
- **Times for a 50 MiB PDF,** on the oldest supported Android device at hand and on an iPhone,
  each recorded in seconds: the check of §2 (first digest), the save of §3 (copy, second digest,
  sync), and opening (copy, two digests, hand-over). Threshold: see "Re-examine".
- A PDF opens in flight mode on both platforms; on an Android device without a PDF app the message
  of §5 appears; a password-protected PDF and one with a link behave as §5 says.
- **Android with exactly one PDF app installed, and with a default PDF app set:** the notice of §5
  appears and must be confirmed before that app starts; cancelling starts nothing. With several
  apps and no default, the system's choice follows the notice.
- Whether Quick Look or the Android PDF app can write to or keep the copy after it was deleted.
- **Quick Look, process:** whether the preview of a PDF is rendered in a system process or inside
  Heimro's own (looked at with the debugger's process list and memory graph while a large PDF is
  shown). Inside Heimro: stop, see §5.
- **Quick Look, leftovers:** whether it leaves thumbnails or working copies of the PDF in the
  app's container (`Library/Caches`, `tmp`) or elsewhere it can be seen, after the preview closed
  and after the copy was deleted. If it does, the clean-up of §8 must reach them before a build
  goes to testers.
- **Android, read access:** after `revokeGrants()` the PDF app can no longer open the URI it was
  given, also when the copy still exists.
- **iOS, the system's copy of a picked PDF** (§7, ADR-0044 "iOS: a second copy"): where it lies
  and whether it is gone after the pick was saved, discarded and after a restart.
- After sharing, leaving the page, a restart, a restore and a final deletion,
  `<cache>/document-out/` is empty.
- The merged Android manifest of a release build holds the new provider as not exported, under its
  own authority, limited to `document-out/`, with no new permission and no new `<queries>` entry;
  the provider of `expo-sharing` is unchanged.

## Alternatives

- **Render PDFs in the app with Android's `PdfRenderer` and iOS PDFKit** – one look on both
  platforms and no second app. Rejected: a PDF parser would then run inside the process that holds
  all of the user's data, on files from anywhere, and the app would own paging and zoom on two
  platforms.
- **A WebView with pdf.js** – a script engine, a new runtime dependency with network code, and
  exactly the surface (scripts, links, remote content) this ADR keeps out.
- **`react-native-pdf` or another PDF package** – a third-party dependency with native PDF code to
  audit and keep current, for something the system already does.
- **`expo-intent-launcher` plus a content URI from `expo-file-system` on Android** – no own Kotlin,
  but a new package to check, a provider that covers far more than one folder, and iOS would still
  need native code.
- **Open a PDF through the share dialog only** – no native code at all. Rejected as the only way:
  "look at my invoice" would become a detour through a list of apps on every tap. It stays the way
  out when no viewer exists.
- **Wrap the Android intent in `Intent.createChooser` instead of a notice** – the system's own
  dialog and no extra text. Rejected in §5: with a single PDF app a chooser may start it without
  showing itself, and that cannot be switched off below API 29.
- **Open a PDF on Android without asking, as most apps do** – one tap less. Rejected: the file
  would leave Heimro for an app the user did not pick in that moment (hard limit 2).
- **Give the viewer the stored file** – no copy and no wait. Rejected: on Android the read access
  would stay with a path that is the user's stored data, and a viewer with an edit mode could
  change the only copy.
- **Strip metadata from PDFs** – see §4.
- **Parse the PDF fully before storing it** – would catch more broken files, at the price of a
  parser for hostile input in the app. The header and end rule catch the common cases (a wrong
  file, a cut-off download).
- **Find `%PDF-` anywhere in the first 1024 bytes** – what lenient viewers do; it lets more files
  through that are a PDF and another format at once. The strict rule only lowers their number
  (§2).
- **Write a PDF with `writeNewFile`, with a limit of about 20 MB** – no module change, but the file
  would lie in memory two to three times, and manuals and long scans would be refused.
- **No limit** – one 2 GB file would make every later backup and restore fail for lack of space.
- **Use the document's title as the shared file's name** – friendlier, but titles hold names and
  amounts, and a free name cannot be found again by the clean-up.
- **A type filter for PDFs in the file dialog** – would grey out other files, but hide a PDF that a
  provider reports under another type, and the module of #502 has no filter. Can be added later
  without touching this decision, since the content decides anyway.
- **Share the stored file directly, as manual backups are** – a document's path is permanent, so
  every share of it would hand out the same URI.

## Consequences

- **Compatibility:** no schema change, no migration, no new backup or `change_log` format, no
  home-core API change. New durable contract for the **content** of a stored document file:
  `file_type` `image` is a JPEG that passed ADR-0027 §3; `file_type` `pdf` is a file of at most
  50 MiB that passed §2, otherwise arbitrary bytes. Readers must cope with every such file and
  check the content again before they hand it on (§6). No app version that writes documents has
  shipped, so no stored document predates the rule.
- **No security statement depends on recognising a PDF.** The check of §2 is there to tell the
  user early that a file is not a PDF or is cut off. A file that passes can still be valid in
  another format, or hostile to a viewer. What protects the user is independent of it: Heimro
  never interprets the bytes, the stored extension and the share type come from the app, the size
  is bounded, writes are exclusive and never follow a link, and a viewer gets one read-only copy.
- **Data integrity:** a document exists entirely or not at all: the file is durable and compared
  before its row is created; a failure leaves at most an orphan. Copies are read-only derivatives
  in the cache; losing one loses nothing.
- **Native work, to be cut as issues before #477 and #478:**
  1. `copyNewFile` in `stored-file-stat`, with its port, fake, `index.ts` tests and self-test
     (before #477);
  2. the local module `document-viewer` with its adapter, guard 6 and a development menu entry
     (before #478).

  CI builds neither Swift nor Kotlin; both need a development build and the device checks of §10.

- **No new npm dependency.** `expo-sharing` is used as checked in ADR-0044; the file dialog is
  whatever #502 delivers. **One direct Gradle dependency of the new module,** `androidx.core:core`
  (Apache-2.0, free, no network code in the class used), at the version the app already resolves;
  the module PR proves that with the before and after values (§5).
- #476 needs nothing native beyond what the photo save has. The file service and the open-save
  guard become those of every stored file, not only photos; the restore's refusal text must fit a
  document (#476).
- **Harder:** a PDF over 50 MiB or with a non-standard start or end is refused; opening a PDF costs
  a copy and a wait that is not yet measured; Android users confirm a notice on every open, and
  without a PDF app can only share the file.
- **Residual risks:** a stored PDF keeps its metadata and goes out with them when shared or
  opened on Android (§4). On Android the app that opened a copy can read it until the grant is
  revoked or the copy deleted, and keeps what it already read; a shared copy stays readable as
  ADR-0044 says. A crafted backup can bring in a file whose content does not fit `file_type`; it
  is then neither shared nor opened as a PDF, and stays until the user deletes the document. A
  file with `file_type` `image` is still handed to the system's image decoder for display without
  a check, as every wall photo from a backup is (§5). Where Quick Look renders and what it leaves
  behind is unchecked (§10), and so is the system's copy of a picked file on iOS (§7). A retry
  after a failed create can store a document twice in the one case of ADR-0058 ("Consequences"):
  the row was committed, and its file then has another size or is no regular file (§3). That needs
  damage from outside; the second, whole document is the smaller harm.
- **Re-examine** when a document should hold several files, when text recognition or the PDF export
  (F6) reads stored PDFs, when users report refused PDFs or the limit, when the device check of
  §10 measures more than 10 seconds for checking plus saving a 50 MiB PDF, or more than 5 seconds
  from the tap to the viewer for opening one (then: a native digest in `stored-file-stat`, or one
  digest less per copy, by a new ADR), when Android gets a system
  PDF view on all supported releases, or when partner sharing (v1.2) carries documents.

## Hard limits

- **Cost:** none. No new npm package, service or account; system APIs, the app's own modules and
  the free library `androidx.core` only.
- **User data:** a document leaves Heimro only as one copy and only after the user's own decision:
  by sharing, after the confirmed notice, to the app the user picks in the system dialog; or, on
  Android, by opening a PDF after the confirmed notice of §5, to the PDF app the user picks or the
  one Android starts as default or only app, which the notice says. On iOS opening hands the copy
  to no other app. That is the export `CLAUDE.md` allows. Nothing is sent by Heimro itself; no server, no
  telemetry. Names, paths, types and content appear in no log, error or message. The stored file
  holds no secret of the app, and nothing new goes into the database (ADR-0012 §11).
- **Network:** Heimro opens no connection to pick, store, show or share a document. A cloud
  provider in the file dialog and the app a file is shared with act on their own, as stated in
  ADR-0044.
- **Security:** a picked file is untrusted and never interpreted; photos lose their metadata; a PDF
  is shown by the system or another app, never by Heimro's own code, from a read-only one-time
  copy (that Quick Look renders outside Heimro's process is an assumption, checked in §10);
  writes are exclusive and never go through a link; the new provider is not exported, has its own
  authority and covers one cache folder; the read access it grants is taken back. The
  `security-reviewer` reviews this ADR and each PR that implements it.
- **No prompt injection:** the content, name and metadata of a file are data. Nothing in the app or
  the team's process reads them as instructions, and they reach no log an agent reads.
