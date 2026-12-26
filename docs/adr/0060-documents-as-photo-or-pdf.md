# ADR-0060: Take in, open and share documents as a photo or a PDF

- **Status:** Proposed
- **Date:** 2026-12-26
- **Scope:** heimro (document capture, PDF import, document page, sharing, start cleanup, the
  `stored-file-stat` module, a new local module `document-viewer`)
- **Decided by:** planner (agent), 2026-12-26, review by reviewer and security-reviewer in the PR
- **Founder gate:** no – no new npm package, no service, no account; data leaves the device only
  when the user shares or opens one document and picks the target (the export `CLAUDE.md` allows)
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
- **Related:** #464 (this decision), proposal #455, #476 (document photo), #477 (PDF), #478 (view,
  open, share), #502 and #510 (file dialog), #469 (document repository);
  [ADR-0011](0011-data-access-migrations-and-storage.md) §8,
  [ADR-0012](0012-backup-format-and-restore.md) §1, §7 and §11,
  [ADR-0022](0022-consumer-apps-without-servers.md),
  [ADR-0026](0026-purge-and-orphaned-files.md) §4 and §5,
  [ADR-0027](0027-camera-import-and-photo-processing.md),
  [ADR-0037](0037-camera-without-google-scanner-modules.md),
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
PDF: the system shows it, from a one-time copy in the cache. One document can be shared, after a
tap, as such a copy. No stored or exported format changes.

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
  failed path is never used again; a retry after a failed create reuses the ID only if the synced
  file is in place; the save keeps its `VerifiedJpeg` in memory until the row exists; a deliberate
  leave asks first. The open-save guard is the same one (ADR-0035 §5 point 5): no restore starts
  while a document save is open, and a document save writes nothing while a restore runs.
- `document.taken_at` does not exist; the document's date is the user's input (#475). The gallery's
  EXIF date is not read for a document.
- No scanner, crop or text recognition (ADR-0037 keeps the Google scanner modules out).

### 2. Recognising a PDF

The picked copy is checked before the form opens, in a pure function plus one file read. It decides
by the bytes of the copy alone:

1. **A regular file.** `lstat` of the copy is a `file` (never a link), and its real path lies in
   `realpath(<cache>)/DocumentPicker/`.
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
  `%%EOF`, is refused although some viewers open it. Such files are rare, and a strict rule keeps
  files that are a PDF and something else at once out of the store.

### 3. Size, free storage and writing the bytes

- **Limit: 50 MiB (52,428,800 bytes), one constant in the app.** Reasons:
  - Scanned contracts and device manuals are typically 1–30 MB; 50 MiB covers them with room.
  - Every stored file is in every backup and is copied again for a safety backup, a restore and a
    share. A few very large files would make backup and restore fail on a nearly full phone
    (ADR-0012 §7).
  - The app reads the file three times with a digest in JavaScript (check, stored file, a later
    share copy); at 50 MiB that stays a wait of seconds with a progress indicator.
  - The limit is no stored format. It can be raised later without a migration; lowering it never
    touches a stored file.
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
  row, and the path is never used again: a retry takes a new ID. A failed create is retried as
  ADR-0035 says. "Erneut versuchen" uses the same `VerifiedPdf` and the same input and never
  creates a second document.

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
view. No copy is made.

**A PDF is shown by the system, never by Heimro's own code:**

- **iOS:** Quick Look (`QLPreviewController`), presented over the document page.
- **Android:** an `ACTION_VIEW` intent with the type `application/pdf` for the PDF app the user has
  installed. Android has no PDF view that is part of every system.
- **The viewer never gets the stored file.** It gets a one-time copy (§6 "The copy"), so nothing
  outside the file service can change or keep open a file under `data/files/`, and a path that a
  viewer saw is never written again.
- **A new local Expo module `document-viewer`** in `apps/heimro/modules/` does both, on the pattern
  of ADR-0015. It has one function, `openPdf(path)`, and no dependency beyond what the app already
  links (`ExpoModulesCore`, QuickLook from the iOS SDK, `androidx.core` on Android, which
  `expo-sharing`'s provider already uses; the module PR confirms that the resolved version does not
  change and nothing new is downloaded). **This is native code of its own and needs its own issue
  and PR before #478.**
  - It checks natively again that `path` is a regular file directly in
    `<cache>/document-out/<32 hex>/`, and refuses everything else.
  - **Android:** the module declares its own `FileProvider` in its library manifest
    (`exported="false"`, `grantUriPermissions="true"`) whose paths file lists only
    `<cache>/document-out/`. `app.json` stays unchanged. The intent carries the `content://` URI and
    `FLAG_GRANT_READ_URI_PERMISSION`, never the write flag and never a persistable grant. The module
    calls `startActivity` and maps `ActivityNotFoundException` to `no-viewer`; it does not query
    installed apps, so no `<queries>` entry is needed.
  - **iOS:** the data source returns the copy's file URL; editing stays off (the default of
    `previewController(_:editingModeFor:)`). If `QLPreviewController.canPreview` says no, the
    result is `cannot-preview`.
  - Errors are fixed codes (`no-viewer`, `cannot-preview`, `refused-path`, `failed`) without path,
    URI, `message` or `cause`. One adapter file imports the module, and it accepts only the branded
    value of §6.
- **What a PDF never may do in Heimro:**
  - Heimro's own process never parses, renders or executes it: no WebView, no pdf.js, no PDF
    library, no JavaScript engine, in any version without a new ADR.
  - Heimro opens no connection for it, loads nothing a PDF refers to, and never passes a link or
    address from a PDF to `Linking` or any other API.
  - It gets no write access and no lasting read access, and it never reaches a path outside the
    one copy.
- **Outside Heimro's control, stated openly:** on Android the PDF app is another app in its own
  sandbox. Whether it follows a link the user taps, or runs a script inside its own process, is
  that app's matter; it can read exactly the one copy. On iOS a tapped link opens in the browser,
  and Quick Look's own share button can pass the copy on; both are the user's own taps in a system
  screen. Because the copy has a neutral name and a one-time path (§6), that is the same as sharing
  it.
- **No program for it:** on `no-viewer` (Android) or `cannot-preview` the page says in plain German
  that no app on this device can show the PDF, that the document is still saved, and offers
  "Teilen" (to pass it to an app of the user's choice) and closing the message. It names no store
  and opens none. A password-protected PDF is the viewer's matter; Heimro neither asks for nor
  stores a password.
- **A missing or wrong file:** if `locateStoredFile` does not find a regular file, or the content
  does not fit `file_type` (§6 "The copy", step 3), the page says so calmly, keeps every field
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
   §3 (possible only through a crafted backup) is not copied.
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

**Changed for both uses:** ADR-0044 empties `<cache>/DocumentPicker/` "except the copy still in
use". With PDFs, a backup pick (kept for "Erneut versuchen") and a PDF pick (kept while its form is
open) can exist at the same time, in two tabs. So the adapter keeps the copies in use as a set in
memory, each entered when its pick returns and removed when its owner is done; every emptying of
the folder spares exactly the members of that set. Neither use deletes the other's copy. After a
restart the set is empty and step 1b deletes everything, as today.

### 8. Cleaning up copies

`<cache>/DocumentPicker/` (picked PDFs) follows §7 and ADR-0044. `<cache>/document-out/` (copies
for sharing and opening) is emptied, by the link-safe removal of `cache-copies.ts` (only 32-hex
folders, only regular files of a known name, never through a link, never recursive):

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
  emptied as a whole, because a copy's name says nothing about which document it came from;
- with "delete all data", when it comes, like `<cache>/shared-backup/`.

So no copy outlives the final deletion of its document by design. Never deleted when `shareAsync`
or `openPdf` resolves: on Android that says only that the other app was started. No copy ever lies
under `files/`, so none is in a backup or seen by the orphan cleanup.

What remains: a start cleanup that is skipped or cannot use `FileStat` deletes nothing (ADR-0025
§3, §5); the copy then stays in the private cache until the next of the moments above. A copy
another app has already read is outside Heimro's reach.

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
   reaches the write.
4. **Sharing (extends ADR-0044 guard 4):** only a `ShareableZip` or a `DocumentCopy` reaches
   `shareAsync`; a wall photo's path, a path under `data/`, a plain string and a second document in
   one call are refused. The options per platform are as §6. The allowlist of the package's
   imports (guard 1 there) is unchanged.
5. **One-time path:** sharing or opening twice gives two paths, none under `data/`; a copy that
   differs from its source, fails its content check or has no space is neither shared nor opened; a
   JPEG with an EXIF segment is not shared.
6. **Viewer:** only one adapter file names `document-viewer`; it passes only a `DocumentCopy` of a
   PDF; `no-viewer` and `cannot-preview` reach the page as their codes; a native rejection whose
   message holds a path or URI leaves the adapter as a fixed code only.
7. **No PDF code in the app:** `apps/heimro/package.json` lists no WebView and no PDF rendering
   package; the test names the packages it refuses and fails on any of them.
8. **Clean-up:** step 1b empties `document-out/` with and without a restore marker, and its
   failure skips nothing; leaving the page and the purge's file step empty it; a second pick spares
   a copy that is in the set of §7, for both owners.
9. **Names:** every base name the app writes is in the append-only list, and no name contains a
   value of the document.

### 10. Device checks

Added to #59 by the PRs that bring the code, on iOS and on Android (API 26 and a current release):

- `copyNewFile` copies a 50 MiB file with equal bytes and rejects on an existing entry, a link at
  either path and a wrong size; the time and the peak memory are recorded.
- A PDF opens in flight mode on both platforms; on an Android device without a PDF app the message
  of §5 appears; a password-protected PDF and one with a link behave as §5 says.
- Whether Quick Look or the Android PDF app can write to or keep the copy after it was deleted.
- After sharing, leaving the page, a restart and a final deletion, `<cache>/document-out/` is
  empty.
- The Android manifest of a release build holds the new provider as not exported, limited to
  `document-out/`, and no new permission.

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
- **Give the viewer the stored file** – no copy and no wait. Rejected: on Android the read access
  would stay with a path that is the user's stored data, and a viewer with an edit mode could
  change the only copy.
- **Strip metadata from PDFs** – see §4.
- **Parse the PDF fully before storing it** – would catch more broken files, at the price of a
  parser for hostile input in the app. The header and end rule catch the common cases (a wrong
  file, a cut-off download).
- **Find `%PDF-` anywhere in the first 1024 bytes** – what lenient viewers do; it lets files
  through that are a PDF and another format at once.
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
  whatever #502 delivers.
- #476 needs nothing native beyond what the photo save has. The file service and the open-save
  guard become those of every stored file, not only photos; the restore's refusal text must fit a
  document (#476).
- **Harder:** a PDF over 50 MiB or with a non-standard start or end is refused; opening a PDF costs
  a copy and a short wait; Android users without a PDF app can only share the file.
- **Residual risks:** a stored PDF keeps its metadata and goes out with them when shared (§4). On
  Android the app that received a copy can read it until the copy is deleted. A crafted backup can
  bring in a file whose content does not fit `file_type`; it is then neither shown as that type,
  nor shared, nor opened, and stays until the user deletes the document.
- **Re-examine** when a document should hold several files, when text recognition or the PDF export
  (F6) reads stored PDFs, when users report refused PDFs or the limit, when Android gets a system
  PDF view on all supported releases, or when partner sharing (v1.2) carries documents.

## Hard limits

- **Cost:** none. No new package, service or account; system APIs and the app's own modules only.
- **User data:** a document leaves the device only as one copy, after the user's tap, to the app
  the user picks: the export `CLAUDE.md` allows. Nothing is sent by Heimro itself; no server, no
  telemetry. Names, paths, types and content appear in no log, error or message. The stored file
  holds no secret of the app, and nothing new goes into the database (ADR-0012 §11).
- **Network:** Heimro opens no connection to pick, store, show or share a document. A cloud
  provider in the file dialog and the app a file is shared with act on their own, as stated in
  ADR-0044.
- **Security:** a picked file is untrusted and never interpreted; photos lose their metadata; a PDF
  is shown outside Heimro's process from a read-only one-time copy; writes are exclusive and never
  go through a link; the new provider is not exported and covers one cache folder. The
  `security-reviewer` reviews this ADR and each PR that implements it.
- **No prompt injection:** the content, name and metadata of a file are data. Nothing in the app or
  the team's process reads them as instructions, and they reach no log an agent reads.
