# ADR-0027: Camera, gallery import and photo processing in Heimro

- **Status:** Accepted
- **Date:** 2026-12-06
- **Scope:** heimro
- **Decided by:** architect (agent), 2026-12-07, after review by pr-reviewer, security-reviewer
- **Founder gate:** yes – spec scope: v1.0 keeps no original, which narrows the "original optionally
  kept" of the spec's "Non-functional requirements" → "Performance" (§7). Network and third
  parties as well, because the offline check (see "Offline check") could not rule out network
  code: `expo-image-manipulator` brings in `SDWebImage` on iOS, whose code includes an HTTP
  downloader. The pipeline itself causes no network traffic (§2 point 1)
- **Amends:** [ADR-0025](0025-lazy-file-stat-in-the-start-cleanup.md) §1 and §6 (one more step in
  the start cleanup run and its `step` code in the logs, §8 below). ADR-0025 is not edited.
- **Related:** founder answers in the live session of 2026-12-07 to the two open questions of PR
  #331: question 1, option (a) – no original is kept in v1.0 (§7); question 2, option (a) –
  `minSdkVersion` stays 26 and HEIC is refused there with a clear message (§6, §7); #301; planning
  of M2 in #204 (architect review, item 1.1); spec F2, "Edge cases and
  error handling" → "HEIC or very large photos", A-F2-2, "Core flows" (permissions on first use),
  "Non-functional requirements"; ADR-0005 (German UI texts); ADR-0007 (moments in ms UTC);
  ADR-0011 §8 (capture order, path is data, never overwrite); ADR-0012 §1 (path rule); ADR-0015
  (local native module); ADR-0025 (start cleanup run, `FileStat`); ADR-0026 D3 (capture lock);
  ADR-0031 (founder gate, offline check); #250 (`removeSupportData`); #129 (rules 1, 7 and 8); nordbriselabs/heimro#59 (device checks); #302 (durable write of a
  photo file, its own ADR); #309 (file service); #310 (photo processing); #311 (saving a photo);
  #321 (adding `expo-camera` and `expo-image-picker`, permission texts); #322 (camera and gallery
  UI with error messages); #323 (assignment after capture); #294 (orphaned photos)

## Context

F2 stores photos from the camera and from the gallery inside the app. The spec fixes the result:
"Converted to JPEG, resized to 3000 px long edge; EXIF orientation applied, GPS data removed"
("HEIC or very large photos"), tested as A-F2-2 (4032 × 3024 HEIC with GPS → JPEG with 3000 px
long edge, without GPS, unit test). The tech stack names `expo-camera`, `expo-image-picker` and
`expo-file-system`. None of them converts, resizes or strips metadata, so a further library is
needed. The app is on Expo SDK 58 (`expo ~58.1.0`), Android `minSdkVersion` 26.

What the stored photo looks like is a durable contract: the file lands in `data/files/`, in every
backup, in the PDF export (F6) and, from v1.2, on a partner's device. ADR-0011 §8 never overwrites a
stored file, so a photo written with GPS in it, or sideways, would stay that way for good. It must
be decided before the first photo is written.

Facts from the official docs (Expo SDK 58 reference, Android media formats):

- `expo-image-manipulator` (~58.0.16, MIT, part of the Expo SDK, in Expo Go, Android and iOS):
  `ImageManipulator.manipulate(source)` with chainable `resize`, `rotate`, `flip`, `crop`;
  `renderAsync()` gives an `ImageRef` with `width` and `height`; `saveAsync({ format, compress })`
  writes JPEG, PNG or WEBP (default JPEG, `compress` 0–1) **to the cache directory**. The docs say
  nothing about input formats (HEIC), EXIF orientation or whether metadata is kept or removed. It
  depends on `expo-image-loader`.
- `expo-image-picker` (~58.0.10): `exif: true` returns the image's EXIF as an object (for library
  images including GPS); `quality` 0–1; `preferredAssetRepresentationMode` (iOS 14+:
  `automatic`, `compatible`, `current`); with default settings the picker returns the original
  asset, HEIC included; `legacy: false` (default) uses the Android photo picker; "no permissions
  request is necessary for launching the image library". Returned `width`/`height` can be `0`;
  `mimeType` is optional and `null` when the type cannot be determined. Config plugin:
  `photosPermission` sets `NSPhotoLibraryUsageDescription`, `cameraPermission`
  `NSCameraUsageDescription`, `microphonePermission` `NSMicrophoneUsageDescription`, each with an
  English default text; `microphonePermission: false` blocks `RECORD_AUDIO` on Android,
  `cameraPermission: false` blocks `CAMERA` on Android, which `expo-camera` needs. What `false`
  does on iOS is not documented.
- `expo-camera` (~58.0.14): `takePictureAsync({ quality, exif, skipProcessing, additionalExif })`
  returns a local file URI in the cache with format `jpg` or `png`; `exif: true` adds the EXIF
  object; `skipProcessing: true` skips the orientation adjustment; `additionalExif` can write GPS
  tags. Config plugin: `cameraPermission` sets `NSCameraUsageDescription` and
  `microphonePermission` sets `NSMicrophoneUsageDescription`, each with an English default text
  (iOS); `recordAudioAndroid` (default `true`) controls `RECORD_AUDIO`. A value `false` is not
  documented for any of them.
- Android decodes HEIF/HEIC from **Android 9.0 (API 28)**, and only as "device optional" (check
  `ImageDecoder.isMimeTypeSupported("image/heif")`; 10-bit needs the optional HEVC Main10 profile).
  Android 8.x (API 26–27) has no guaranteed HEIC decoder. Android 8 cameras do not record HEIC, so
  HEIC reaches such a device only as a file copied from elsewhere (typically an iPhone).

**Offline check** (ADR-0031), done on the published npm packages `expo-image-manipulator@58.0.16`
and `expo-image-loader@58.0.3` (2026-12-07; their native sources, JavaScript build, Podspec,
Gradle files and `spm.config.json` read and searched for network APIs, URLs, analytics and
telemetry):

- Neither package contains analytics or telemetry code or endpoints, and neither opens a network
  connection by itself.
- `expo-image-loader` has no npm dependencies; on Android it uses Glide 5 (`api` dependency),
  whose code includes an HTTP fetcher for remote URLs. `expo-image-picker` (named in the spec's
  tech stack) already depends on `expo-image-loader ~58.0.3`, so Glide comes into the app with
  the picker anyway; the manipulator adds nothing on Android beyond its own code.
- On iOS, `expo-image-manipulator` depends on `SDWebImageWebPCoder` and so on `SDWebImage`. Its
  own code imports only the WebP coder, but `SDWebImage` ships an HTTP downloader in the same
  binary. This is the new network-capable code, and the reason the founder gate also names
  network and third parties.
- The manipulator reaches a network-capable path only for sources other than a readable local
  file: on iOS a `ph://` or `assets-library://` URL loads through PhotoKit with
  `isNetworkAccessAllowed = true` (iCloud), and any other non-readable URL goes to React Native's
  image loader; on Android Glide fetches whatever URL it gets. §2 point 1 therefore passes only
  local `file://` URIs below `<cache>/photo-pipeline/`.

## Decision

We convert every photo with **`expo-image-manipulator`** into a JPEG that our own pure TypeScript
step then **strips of all metadata segments except an allow-list and verifies** before a single
byte goes into `data/files/`. The stored file never contains EXIF, XMP or GPS; the original is not
kept in v1.0.

### 1. Sources and permissions

- **Camera:** `expo-camera` `takePictureAsync({ quality: 1, exif: true, skipProcessing: false })`;
  `exif: true` only to read `Orientation` (§2); `additionalExif` is never used. The app
  requests no location permission, ever.
- **Gallery:** `expo-image-picker` `launchImageLibraryAsync` with images only,
  `allowsEditing: false`, `quality: 1`, `exif: true` (only to read the three tags below),
  `legacy: false` (Android photo picker, no storage permission), and on iOS
  `preferredAssetRepresentationMode: 'current'` (no system transcode before ours).
- The EXIF object of either source is read through one allow-list function that returns only
  `DateTimeOriginal`, `OffsetTimeOriginal` and `Orientation` (the camera path uses only
  `Orientation`). The object itself, the source URI, the file name and the picker's other fields
  are never stored, logged, put into an error, a state store or a navigation parameter.
- **Permissions:** the camera permission is the only one. It is requested on the first camera use,
  never up front (spec "Core flows"), with a German purpose string (ADR-0005) that says the camera
  takes photos of walls. The gallery needs no permission (Android photo picker, iOS PHPicker); the
  app never calls the picker's media-library or camera permission requests.
  - **Camera text on iOS:** both config plugins write `NSCameraUsageDescription`, and whichever
    runs last wins. So `expo-camera` and `expo-image-picker` both get the **same German
    `cameraPermission` text**, and the German entry of the app config's `locales` (ADR-0005)
    carries it too. The picker's `cameraPermission` is never `false`: on Android that blocks
    `CAMERA`, which `expo-camera` needs. Every plugin default is an English text, so no permission
    key is left at its default.
  - **Microphone and photo library stay off.** iOS: `microphonePermission: false` on both plugins
    and `photosPermission: false` on the picker. Android: `expo-camera` with
    `recordAudioAndroid: false`, the picker with `microphonePermission: false`, and `RECORD_AUDIO`,
    `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `READ_MEDIA_VISUAL_USER_SELECTED` added to
    `blockedPermissions` next to the `READ_EXTERNAL_STORAGE` and `WRITE_EXTERNAL_STORAGE` already
    in `app.json`.
  - The docs do not say whether `false` removes an iOS key (for `expo-camera` they do not document
    `false` at all). #321 adds both libraries with `npx expo install` and this configuration,
    checks the merged manifest and the generated `Info.plist` and records which keys remain. A key
    that cannot be removed gets a German text too (ADR-0005), and the app calls no API that would
    show its prompt; the §8 criterion then applies in its second form. This ADR only fixes the rule.

### 2. Conversion (one pipeline for camera and gallery)

1. **Dimensions:** `ImageManipulator.manipulate(sourceUri).renderAsync()` decodes once and gives
   the `ImageRef`'s `width` and `height` (the picker's values can be `0`). Resize and save start
   from that `ImageRef` where the API accepts it, otherwise from the source URI again. The only
   source `manipulate` ever gets is the local `file://` URI of a file the pipeline has moved into
   `<cache>/photo-pipeline/` (§8) – never a `ph://`, `assets-library://`, `content://`, `data:`
   or remote URL, and never a URI straight from a library. A pure function checks this right
   before the call (scheme `file`, below the pipeline folder's URI, no `.` or `..` segment, no
   percent-escape) and otherwise fails with `decode-failed`; unit tests cover each refused form.
   So the network-capable paths of the offline check are never reached.
2. **Orientation, for both sources:** the stored pixels are upright; the stored file carries no
   orientation tag. Whether the decoder applies the EXIF `Orientation` (and whether `expo-camera`
   with `skipProcessing: false` already returns upright pixels) is not documented. One function
   pins, per platform and source, whether the pipeline adds an explicit `rotate`/`flip` from the
   `Orientation` read in §1 – never both the decoder's and our own – with a unit test per case,
   and the device check (§8) proves it. §3 refuses output that still says it is
   not upright.
3. **Size:** a pure function computes the target from the upright dimensions: if the long edge is
   over 3000 px, long edge exactly 3000 px and short edge `round(short × 3000 / long)`, at least 1;
   a smaller image is never enlarged. 4032 × 3024 becomes 3000 × 2250. `resize` gets both values,
   so the library does not round on its own. When the pipeline itself rotates by 90° or 270°
   (point 2, `Orientation` 5–8), the upright dimensions are the `ImageRef`'s width and height
   swapped; the target, and the SOF check against it in §3, use the swapped values.
4. **Format and quality:** `saveAsync({ format: SaveFormat.JPEG, compress: 0.85 })`. 0.85 keeps
   cable runs and labels on wall photos sharp at roughly 1.5–3 MB per photo; F6 compresses again
   for the PDF if needed ("compress images more"). Every photo is re-encoded, also a small JPEG,
   so that orientation, format and metadata follow one rule.
5. The app reads the saved JPEG's bytes and runs §3 on them. It never moves or copies the
   manipulator's cache file into `data/files/`; only the checked bytes are written.
6. **Type guarantee:** §3 returns a branded `VerifiedJpeg` (`bytes`, `widthPx`, `heightPx`)
   that only its verification creates. The photo write of the file service (#309, #311) accepts
   only a `VerifiedJpeg`, so no code path can write unchecked bytes as a photo.

### 3. Metadata: strip by allow-list, then verify (pure TypeScript, unit-tested)

A pure function in `apps/heimro/domain/photos/` (no Expo import, ≥ 80 % line and branch coverage)
takes the JPEG bytes and the target size and returns a `VerifiedJpeg` or a typed failure (§5):

- **Parse** the marker structure from SOI (`FFD8`): segments with their lengths, the entropy-coded
  data after each SOS (where `FF00` and `FFD0`–`FFD7` belong to the data), up to the **first EOI**
  (`FFD9`). Fill bytes `FF` before a marker are allowed (ITU-T T.81, B.1.1.2): they are skipped,
  not refused, and not copied. Everything after the first EOI is dropped – this also removes the
  secondary images that Multi-Picture Format and Android Ultra HDR append, with their own EXIF.
- **Orientation guard:** before dropping, an APP1 `Exif` segment is read for the `Orientation` tag
  (`0x0112`) in IFD0. If it is present and not 1, or the IFD0 cannot be read, the function refuses
  (`orientation-not-applied`) instead of silently removing the tag – a library update that stops
  rotating can then never store a sideways photo unnoticed.
- **Keep** only: APP0 with identifier `JFIF\0`; APP2 with identifier `ICC_PROFILE\0` (the colour
  profile; iPhones shoot in Display P3, and dropping it would shift colours); APP14 with identifier
  `Adobe` (colour transform flag; only with 3 components and transform 1, see "Refuse"); DQT, DHT, DRI, SOF0 (baseline), SOF2 (progressive), SOS with its
  data, EOI.
- **Drop** every other APPn (APP1 `Exif` with its GPS IFD and thumbnail, APP1 XMP, APP2 MPF or
  FlashPix, APP3–APP13, APP15, APP0 `JFXX`) and every COM segment.
- **Refuse** (typed failure `refused-structure`, nothing stored) a file that does not start with
  SOI, has a segment length beyond the end, has no SOF0/SOF2 or no SOS, has more than one SOF, has
  a marker outside the lists above (SOF1 and every other SOF type, DNL, DAC, JPG extensions), has a
  sample precision other than **8 bit**, has a component count other than **1 or 3** (greyscale or
  YCbCr), has an APP14 `Adobe` with 3 components whose transform flag is not 1, has zero width or
  height, or has no EOI. With 1 component the transform flag means nothing, so an APP14 `Adobe`
  there is dropped like any other non-kept segment, not refused.
- **Verify** the result in a second, independent pass (`verification-failed` otherwise): it starts
  with SOI and ends with EOI, every APPn is on the allow-list, there is no COM, the byte sequence
  `Exif\0\0` appears in no segment before the first SOS, the SOF is SOF0 or SOF2 with 8-bit
  precision and 1 or 3 components, an APP14 `Adobe`, if present, has transform 1 and the SOF 3
  components, and its width and height equal the target size of §2 point 3.
- The SOF's width and height of the final bytes are what the app stores as `width_px` and
  `height_px`.

So GPS stays out even if a platform or a later library version writes EXIF into its output, and
the check does not depend on what the library documents. A check-only rule (refuse whenever APP1
is found) would turn such a library change into a photo that can never be saved; only an
`Orientation` other than 1 is refused, because then the pixels are not upright.

### 4. `photo.taken_at`

`taken_at` is a moment in ms UTC (ADR-0007, spec "Field types and conventions"), within home-core's
`checkMoment` range:

- **Camera:** the injected clock's time when `takePictureAsync` returns (the camera's EXIF date is
  not read).
- **Gallery:** EXIF `DateTimeOriginal` (`YYYY:MM:DD HH:MM:SS`, trailing NUL or spaces trimmed, a
  valid calendar date and time, year 1900–9999; seconds precision, `SubSecTimeOriginal` ignored):
  - with a valid `OffsetTimeOriginal` (`±HH:MM`, hours 0–14, minutes 0–59): that local time at
    that offset, converted to UTC exactly, without the device's time zone;
  - without one: that local time in the device's time zone at the moment of import;
  - without a valid `DateTimeOriginal` (missing, blank, `0000:00:00 00:00:00`, unparsable, out of
    range): the injected clock's time at import, the moment the photo enters the app.
- The rule lives in a pure function in `apps/heimro/domain/photos/` with two injected functions:
  the clock (`now() → ms UTC`) and the time zone as `localToUtcMs(local fields) → ms UTC`, which
  alone encapsulates the device's time zone. Live, it is `new Date(y, m − 1, d, h, min, s)`
  `.getTime()` (in a DST gap or overlap as JavaScript resolves it); tests use a fixed zone with a
  DST gap and overlap and cover every branch. It fills #129 rule 8 ("EXIF-Ortszeit wird in ms UTC
  umgerechnet"). Whether the user may change the date afterwards is UI work (#323); home-core
  already accepts `takenAt` in a patch.

### 5. Failures, messages and ways out

Every failure saves nothing, keeps the user's other input (stage, wall, note) and leaves the user
on the capture flow. A failure is a closed set of kinds with only the data below – never a URI, a
file name, a raw MIME type, EXIF or a library error message; logs get the kind and the step only.
The German texts follow the error rule (what happened, why, what to do) and are written in #322;
this ADR fixes the kind, the data and the way out:

- **`unsupported-format`** (`source: 'gallery'`, `format: 'heic'`): decoding failed and the
  picker's `mimeType` is `image/heic` or `image/heif`. Main button "Mit der Kamera aufnehmen",
  second "Anderes Foto wählen". The text explains the format in plain words, e.g. "im HEIC-Format
  (Fotoformat von iPhones), das dieses Gerät nicht öffnen kann". Because old wall photos cannot
  be shot again, the text also names how to get the photo as JPEG: have it sent as JPEG, for
  example by sharing it from the iPhone, and for future photos the iPhone setting
  "Maximale Kompatibilität" (Einstellungen → Kamera → Formate).
- **`decode-failed`** (`source: 'camera' | 'gallery'`): decoding failed for any other reason
  (broken file, other format, `mimeType` missing). Gallery: "Anderes Foto wählen" and "Mit der
  Kamera aufnehmen"; camera: "Erneut aufnehmen".
- **`cache-io`** (`step: 'save' | 'read' | 'move'`; amended by the addendum on #542, which adds
  the kind `camera-photo-kept` for a camera shot whose move failed): writing or reading the cache
  failed, usually because the storage is full. The text says so and that freeing space helps. The pipeline's
  temporary files are already deleted (§8), so "Erneut versuchen" starts the source again: the
  gallery picker for a gallery photo, the camera for a camera shot. Android may add a button to
  the system's storage settings; iOS has no public link to them, so there the text only names the
  place (Einstellungen → Allgemein → iPhone-Speicher), at most with "Einstellungen öffnen" for
  the app's own settings.
- **`refused-structure`, `orientation-not-applied`, `verification-failed`** (`source`): our own
  output did not pass §3 – an app or platform fault, not the user's photo. Way out below.

The decode error itself is generic, so the picker's `mimeType` is the only signal for HEIC; the
pipeline maps it to the closed value `format: 'heic'` and drops the string. The last row can repeat
for every photo on one platform, so it never offers a bare retry as its only way out: the message
says the app could not process the photo safely and that it is an app error, and offers "Problem
melden" (an email draft with only the kind, the step, app version and OS version – no photo, no
path) and "Abbrechen", which returns to the capture flow with the input kept. A retry is offered
once; when the same kind repeats in the session, only "Problem melden" and "Abbrechen" remain. The
device check (§8) is there so that this row does not reach users.

A denied camera permission is not a pipeline failure: #322 implements it after the spec row "Camera
or photo access denied" ("Edge cases and error handling") – an explanation, a button to the system
settings, and the gallery import as the alternative, which needs no permission (§1).

### 6. HEIC and Android

- `minSdkVersion` stays 26 (founder, live session 2026-12-07, question 2, option (a)). HEIC is
  decoded by the platform: on iOS always, on Android from Android 9 where the device has the
  decoder.
- Where decoding fails (HEIC on Android 8.x, a device without the optional decoder, a 10-bit HEIC
  without Main10), the app shows `unsupported-format` with the camera as the main way out. The
  camera path never produces HEIC.

### 7. No original in v1.0

Only the processed JPEG is stored. Keeping the original would mean a second file per photo with
GPS in it (a HEIC original cannot pass §3), roughly double the storage and backup size, and a
new file path column. A later version can add it compatibly: a nullable `original_file_path`
column by an additive migration (named by ADR-0012 §1, so backup, orphan cleanup and purge find it
without code changes), with its own ADR on metadata. A-F4-3 ("original photo byte-identical")
refers to the stored JPEG: markings are data, never burned into the file.

**Founder decisions (live session, 2026-12-07)** on the two open questions of PR #331:

- **Question 1, option (a):** no original is kept in v1.0 – only the processed JPEG of this ADR.
- **Question 2, option (a):** `minSdkVersion` stays 26; where a HEIC cannot be decoded (Android
  8.x, devices without the optional decoder), the app refuses it with the clear message of §5
  (`unsupported-format`) and the camera as the main way out (§6).

The spec's "Non-functional requirements" → "Performance" still says "original optionally kept".
That is a founder section (ADR-0024), so this PR does not touch the spec; a follow-up issue
proposes the wording that matches question 1 to the founder.

### 8. Failure path, temporary files and tests

- Processing runs completely in the cache before anything is written to `data/` or the database.
  Any failure – decode, resize, save, read, parse, verify – leaves nothing in `data/files/` and no
  row; the stored-file write and `PhotoRepository.create` follow afterwards, in a separate save
  phase after the user's confirmation (see "Capture lock"), in the order of ADR-0011 §8, made
  durable as #302 decides.
- **Temporary files:** the camera's capture file, the picker's copy of the original (both with
  their EXIF, the picker's with GPS) and the manipulator's output are moved, right after each
  library returns, into one dedicated cache subfolder `photo-pipeline/` – only by the exact URIs
  the libraries returned and only when they lie below the cache directory (a move within the cache
  is a rename, no extra copy). Each file there gets a name of one fixed form,
  `<uuidv4>.<ext>`: a fresh lowercase UUID v4 and an extension from a fixed lowercase list
  (`jpg`, `jpeg`, `png`, `heic`, `heif`, `webp`, `gif`), taken from the returned URI when it is
  on the list, otherwise `bin`. One pure function, `isPipelineFileName`, decides this form
  exactly; the pipeline and step 1a share it. The pipeline deletes its files there in a `finally`
  after success or failure, each as a single file by the path it moved it to, never recursively.
- **Capture lock:** captures use the capture lock that ADR-0026 D3 already names – one app-wide
  lock in a `globalThis` slot, like the data lock (`data-lock.ts`). **The capture lock is never
  held across user input or any other unbounded wait** (a screen, a dialog, a permission prompt,
  the camera or picker UI, the app in the background waiting for the user). A capture takes it in
  two short, separate phases, each of bounded work only:
  1. **Processing phase:** from the moment the camera or picker returns, before the first move
     into `photo-pipeline/`, through §2 and §3, until the `VerifiedJpeg` is in memory. Its
     `finally` deletes the capture's files in `photo-pipeline/` and then releases the lock – on
     success and on failure. When this phase ends, the capture has nothing in `data/files/`, no
     row and – unless a delete in `photo-pipeline/` failed, which leaves that file to step 1a
     below – no file in `photo-pipeline/`.
  2. **Save phase:** only after the user has confirmed stage and wall ("Core flows"), the capture
     takes the lock again, writes the `VerifiedJpeg` as the stored file and then creates the row
     with `PhotoRepository.create` (ADR-0011 §8, durable as #302 decides), and releases the lock in
     a `finally`. This is what ADR-0026 D3 needs: while a capture holds the lock, the orphan
     cleanup cannot see its file without its row.

  Between the phases – on the stage and wall assignment screens, or with the app in the background
  – the photo exists only as the `VerifiedJpeg` in memory (already stripped and verified, no
  GPS), held by the capture flow and in no state store, navigation parameter or log (§1). If the
  app is killed or crashes there, the photo is gone, and nothing is half-written: no stored file,
  no row; the user takes or picks the photo again. If the user cancels the
  flow, the capture drops the `VerifiedJpeg` and writes nothing. A failure in the save phase
  follows #302 and ADR-0011 §8: a file without its row is an orphan for the orphan cleanup
  (ADR-0026), never a row without its file; the capture keeps the `VerifiedJpeg` and the user's
  input, so the user can try saving again or cancel. A kill in the save phase leaves at most such
  an orphan.

  A capture that finds the lock held waits for it; it never fails because of it, and every holder
  only does bounded work, so the wait ends. The capture UI's progress indicator (#322, #323) also
  covers this wait, in both phases. Lock order: whoever needs both takes the data lock first, then
  the capture lock (as ADR-0026 D3); a capture never requests the data lock while it holds the
  capture lock, so no deadlock can form. The file service (#309, #311) builds the lock if #294 has
  not.

- **Emptying `photo-pipeline/` at start (amends ADR-0025 §1):** the start cleanup run of ADR-0025
  gets one more step, **1a**, right after step 1 (support data) and before step 2 (leftover
  cleanup). Like step 1, it runs on every start the run is not skipped, whatever the state of the
  data folder, because it touches only the cache. Inside the run's data lock it takes the capture
  lock, so it never deletes a file of a capture that is running, and no capture moves a file in
  while it runs. It decides with `FileStat`, as ADR-0025 requires for every delete of the run, in
  the way `removeSupportData` does for `<cache>/support/` (#250):
  - `lstat` of `<cache>/photo-pipeline`: absent – nothing to do; anything but a directory (a
    symbolic link included) – the step fails and deletes nothing;
  - `realpath(<cache>/photo-pipeline)` must equal `realpath(<cache>)/photo-pipeline`, otherwise
    the step fails and deletes nothing (a link in a parent folder is refused too);
  - each entry of the folder whose `lstat` type is `file` and whose name passes
    `isPipelineFileName` is deleted as a single file; any other entry (a file with another name, a
    link, a folder, another type) is never followed, entered or deleted, and the step ends with an
    error after the files; the folder itself is removed only once it is empty.
  - A failure of step 1a fails only that step: the run reports it as its own step error,
    `PhotoPipelineCleanupFailedError` with the fixed `code` `photoPipelineCleanupFailed` (added to
    the fixed codes of ADR-0025 §6) and `step` `'photo-pipeline'`, logged like every error of the
    run (ADR-0025 §6: identifiers only, never a path or name), and steps 1 and 2 are unaffected in either
    direction. A run that cannot use `FileStat` (ADR-0025 §3) or is skipped by the crash guard
    (ADR-0025 §5) deletes nothing here; the files then stay in the app's private cache until a
    later run that can use `FileStat`, or until the operating system evicts them.
- So a crash or kill mid-pipeline leaves no GPS original in `photo-pipeline/` past the next start
  cleanup run that can use `FileStat`. The same holds for a picked original that was never moved: it
  lies in `<cache>/ImagePicker/`, which step 1a empties too (corrected by the addendum on #536), and
  for a file of the camera or the manipulator that the crash left before its move: step 1a empties
  `<cache>/Camera/` and `<cache>/ImageManipulator/` as well (corrected by the addendum on #542;
  this sentence used to leave them to the operating system's cache eviction). Nothing in the cache
  is part of a backup or of support data.
- **A photo picked while Android ended the app or its activity (added 2026-12-31, #537).** Read from
  the source of `expo-image-picker` 58.0.10, `expo-modules-core` 58.2.3, `expo` 58.1.4 and
  `react-native` 0.89.1, not checked on a device (#59):
  - **The app asks once per run for it.** On Android, once the data is ready and the start cleanup has
    ended or was skipped (step 1a would otherwise delete the copy the library makes only now),
    `takePendingPhoto` calls `getPendingResultAsync`. The start does not wait for it. A photo takes the
    way of every gallery photo: the processing phase, then the save step without a given wall; nothing
    is stored before "Speichern". One that cannot be loaded gets the text of `not-loaded` (§5). The
    route carries nothing of the photo, and no text of the library is kept. The save step shows the
    processed photo from memory, because it opened by itself and the photo may have been meant for a
    document (#706). Given up, the screen leads back to the page below it in the Home tab, which may
    hold input. If the user was in another tab, it leads to the Home tab too; that tab keeps its page
    and its input.
  - **A photo that is given up does not leave its copy to the next start (#706).** If the data is gone
    when the screen takes the request, if another request replaces it before that, or if opening the
    screen fails with an error, the photo still goes through the processing phase, which deletes the
    copy, and the result is dropped. The exceptions are under "What remains".
  - **If Android ends only the activity, the call of the picker never answers.** `ON_DESTROY` drops
    its callback (`unregister` in `AppContextActivityResultRegistry.kt`), and nothing else resumes the
    waiting coroutine. The new activity registers its contracts under new keys, so the result stays
    under the old one and does not reach `getPendingResultAsync` either while this process runs: that
    photo is lost to the app and still in the gallery. Only if the process ends as well and the app
    starts again within five minutes can the library still hand it over, and Heimro then offers it.
    The flag `isPickerOpen` stays set, so the library refuses the next call as `canceled`; the
    `finally` around that refusal clears the flag. So `pickPhotoFromGallery` opens the picker once more
    if a call was refused while an earlier one has no answer, on Android only.
  - **What remains.** The registry stores what it needs to recognise a result only when the activity is
    destroyed, for five minutes, and React Native drops a result that arrives before its context
    exists. If the system ends the process without destroying the activity first, or the context is too
    late, the library has no photo to give, and the app starts as if none was picked. How often that
    happens only a device can show. Whether a photo was meant for a document is not known either; it is
    offered for a wall. If the library fails while it copies the photo, it names no file, so a partial
    copy can stay in `<cache>/ImagePicker/` until step 1a of the next start. A whole copy stays until
    then too if deleting it fails or the process ends before that. If opening the screen gets lost
    without an error, the request waits with its copy: the next `requestNewPhoto` (the camera and room
    buttons of the overview) drops both, a shot from a wall page or a document form does not. Without
    one, step 1a of the next start deletes the copy.
  - Rejected: restarting the JavaScript runtime to free the picker (`reloadAppAsync`): ADR-0046 relies
    on the app never doing that.
- **Unit tests (Jest, no mock of the byte step):** synthetic JPEGs built byte by byte in the test
  (no real photos): APP0, APP1 Exif with a GPS IFD and a thumbnail, APP1 Exif with `Orientation`
  1, 6 and an unreadable IFD0 (both byte orders), APP1 XMP, APP2 ICC and MPF, COM, fill bytes
  before markers, a second image after EOI, restart markers and `FF00` in the scan data, SOF1,
  12-bit precision, 2 and 4 components, APP14 with transform 0 and 2, APP14 with 1 component (dropped), and
  a verify-pass case with an APP14 that is not transform 1. Size: 4032 × 3024 with `Orientation` 6
  and an own 90° rotation gives a 2250 × 3000 target and passes. The output keeps the allowed
  segments and the scan data byte-identical and contains no `Exif`, XMP, MPF, COM, fill or trailing
  bytes; each refusal case gives its kind. A-F2-2 is covered as U by the size rule
  (4032 × 3024 → 3000 × 2250) and by the pipeline with a fake manipulator that deliberately returns
  a JPEG with Exif and GPS: the `VerifiedJpeg` handed to the file service contains neither. The
  failure mapping (HEIC by `mimeType`, the repeat rule of §5) and the `photo-pipeline/`
  cleanup get their own tests with fakes; a test asserts that no failure value or log line carries
  the source URI. Step 1a is tested with a fake `FileStat`: folder absent, a symbolic link at the
  folder name, a `realpath` that differs, a link, a sub-folder and a regular file whose name fails
  `isPipelineFileName` among the entries (kept, step error with code
  `photoPipelineCleanupFailed` and step `'photo-pipeline'`), a `FileStat` that throws (nothing
  deleted, steps 1 and 2 still run); `isPipelineFileName` gets a table test (UUID v4 only,
  lowercase, listed extension or `bin`, no other characters). With the capture lock: a running
  processing phase's files survive step 1a, and a capture that asks during step 1a moves its file
  only after the step has ended. **No lock across user input:** a capture waiting on the
  assignment screen (processing phase done, save phase not started) holds no capture lock – step
  1a and a backup (data lock, FIFO) both complete meanwhile, and the capture then saves; the
  processing phase releases the lock and leaves no `photo-pipeline/` file on success and on each
  failure kind; cancelling on the assignment screen writes no file and no row; a failure between
  the file write and `PhotoRepository.create` leaves no row, releases the lock and keeps the
  `VerifiedJpeg` for a second save attempt, which writes a new file and one row.
- **Device check (nordbriselabs/heimro#59, iPhone 12 and Pixel 6, recorded in the PR):** a generated
  4032 × 3024 HEIC with a GPS IFD (synthetic, never a real photo), generated JPEGs with orientation 1–8, and camera
  shots in all four device positions (portrait, upside down, landscape left and right), through the
  real pipeline: stored file is JPEG, long edge 3000, upright, the verification passes, no
  `photo-pipeline/` file remains. Plus one HEIC on an Android 8 emulator: `unsupported-format`,
  nothing stored. Plus the permissions: the merged manifest requests no permission besides
  `CAMERA` (and those the platform adds without a prompt, such as `INTERNET`), and the generated
  `Info.plist` holds only `NSCameraUsageDescription` with the German text – or, if #321 found that
  a key cannot be removed, every remaining usage description is German and the app, through
  onboarding, camera, gallery import and a denied camera permission, only ever shows the camera
  prompt, in German.

## Alternatives

- **`@shopify/react-native-skia` (already in the tech stack for F4)** – it decodes and encodes
  JPEG, but it arrives only with M3, which would pull a large dependency onto F2's critical path,
  and its docs say nothing about HEIC decoding or EXIF orientation. Worth re-checking when Skia is
  in: if it covers both, a later ADR can drop `expo-image-manipulator`.
- **Local Expo module (like ADR-0015) with ImageIO on iOS and ImageDecoder/ExifInterface on
  Android** – full control over metadata, but a lot of native code we would own and test on two
  platforms. Kept as the fallback if `expo-image-manipulator` fails the device check.
- **Third-party resizers (`react-native-compressor`, `@bam.tech/react-native-image-resizer`,
  `react-native-nitro-image`)** – not maintained with the Expo SDK, no gain over the Expo package.
- **Let the picker convert (`quality < 1`, iOS `compatible` mode)** – no control over size, no
  statement about GPS, nothing for the camera path and no HEIC conversion on Android.
- **Only check for APP1 and refuse** – any library or OS update that writes EXIF would make every
  photo unsavable (a dead end). Stripping by allow-list plus verification is safe in both cases.
- **Strip all APPn segments including ICC** – simplest, but loses the Display P3 profile of iPhone
  photos and shifts their colours. The ICC profile holds no location.
- **A wider stored-file rule (SOF1, 12 bit, CMYK)** – the manipulator never writes it, and many
  decoders (the WebView of `expo-print` for F6, later Skia) show it wrongly or not at all; a rule
  can only be tightened later for new files.
- **WebP or HEIC as stored format** – HEIC cannot be encoded by the library; WebP is less certain
  in the HTML-to-PDF path (expo-print) and for users who export files. JPEG fits everywhere.
- **Raise `minSdkVersion` to 28** – would drop all Android 8 devices for a gallery format that the
  camera path does not need and Android 8 cameras do not record, and Android 9+ still has the
  decoder only as "device optional".
- **Keep the original, or a full-resolution JPEG without metadata** – see §7; possible later,
  additively. Not in v1.0 by the founder's decision (live session, 2026-12-07, question 1 (a)).
- **Allow capture only after step 1a has run** (instead of the capture lock) – the start cleanup
  run waits for the first screen and up to 5 seconds (ADR-0025 §1), and may be skipped or fail
  (ADR-0025 §3, §5), so the camera would be blocked at start, and a skipped run would need its own
  release rule. ADR-0026 D3 needs the capture lock anyway, so reusing it adds no new mechanism.
  (Still rejected as a replacement for the lock. The addenda on #536 and #542 add a wait next to
  the lock, for the two libraries that write into the cache without it: the picker opens and the
  camera's shutter is free only once the run has ended, in whatever outcome. The objections above
  are answered there: the wait is bounded like the run, the preview and the permission do not
  wait, and a skipped or failed run ends the wait like any other.)
- **Hold the capture lock from capture until the row exists, in one piece** – simplest, but the
  row is written after the assignment screens, so the lock would be held across user input or
  hours in the background, and step 1a, the purge's file step, the orphan cleanup and, behind
  them on the FIFO data lock, backup, restore and support data (the ways out of ADR-0012 §9)
  would wait for the user. Two bounded phases (§8) avoid that.
- **Write the stored file before the assignment screens, the row after** – keeps the photo
  across a kill, but leaves a file without a row for as long as the user takes, which the orphan
  cleanup (ADR-0026 D3) must not see, so it brings back the long lock; a draft row would need a
  schema change. Losing an unsaved capture on a kill is the smaller cost.
- **Empty `photo-pipeline/` outside the start cleanup run, with expo-file-system** – contradicts
  ADR-0025: expo-file-system follows symbolic links when it deletes, and every delete at start
  goes through `FileStat` inside that run.

## Consequences

- **Compatibility and data integrity:** no schema, `change_log`, backup format or home-core API
  change. New durable contract for the **content** of a stored photo file: a baseline (SOF0) or
  progressive (SOF2) JPEG with 8-bit samples and 1 or 3 components, whose only metadata segments
  are JFIF, ICC profile and Adobe (only transform 1 with 3 components), upright, without orientation tag, long edge
  ≤ 3000 px, with `width_px`/`height_px` from its SOF. Readers (display, F4, F6, backup restore,
  sharing) must accept every file that passed this rule. The **path** is not part of the contract:
  it is data of the row (ADR-0011 §8, rule of ADR-0012 §1), its layout belongs to the file service
  (#309, #129 rules 1 and 7), and readers never derive anything from the path, its prefix or its
  extension. A later version may tighten the content rule for new files only; stored files are
  never re-encoded in place (ADR-0011 §8). No app version that writes photos has shipped, so no
  photo on a device predates the rule.
- F2's critical path waits for the founder's merge of this ADR (#310, #321).
- One more native module (`expo-image-manipulator`; `expo-image-loader` already comes with
  `expo-image-picker`) in the build, and on iOS `SDWebImage` with `SDWebImageWebPCoder`; it needs
  no permission and no config plugin. Its network-capable paths stay unused because `manipulate`
  gets only local file URIs under the cache (§2 point 1); a dependency update re-runs the offline
  check.
- The start cleanup run of ADR-0025 gains step 1a (§8), and captures take the capture lock of
  ADR-0026 D3. Marking ADR-0025 "amended by ADR-0027" is a founder edit.
- Processing takes noticeable time per photo (decode, resize, encode); the capture UI (#322, #323)
  shows progress, including any wait for the capture lock, and keeps F2's tap budget.
- Between processing and saving, a photo lives only in memory (one JPEG of roughly 1.5–3 MB); a
  kill on the assignment screen loses that capture, never stored data (§8).
- Photo quality is fixed at JPEG 0.85 and 3000 px; users cannot get the original back from the app.
- HEIC from the gallery fails on Android 8.x and on Android devices without the optional decoder,
  with a plain-words message and the camera as the main way out.
- The strip-and-verify step is reusable for F6 and sharing (#129 rule 8, first point) as defence in
  depth.
- Re-examine when: the device check shows that `expo-image-manipulator` mishandles orientation or
  HEIC (then the local module); Skia arrives in M3 and covers the job; the beta reports HEIC
  refusals on Android or `verification-failed` reports; the founder wants originals kept; Expo
  documents metadata handling in the manipulator.

## Addendum 2026-12-26: step 1a empties the picker's cache folder too (#536)

`expo-image-picker` copies the picked original, with its EXIF and GPS, to `<cache>/ImagePicker/`
before the app learns its URI. A whole or partial copy stays there if the copy breaks off, if the app
dies before the move, or if the move fails. §8 left such a file to the operating system. That is
changed:

- **Step 1a covers both folders.** After `photo-pipeline/` it empties `<cache>/ImagePicker/`, on every
  start and by the same `FileStat` rules: `lstat` and `realpath` of the folder, only regular files,
  one by one, never through a link, never recursive, the folder only once it is empty. A failure in
  one folder skips neither the other nor a later step. The second folder reports
  `ImagePickerCleanupFailedError` with `code` `imagePickerCleanupFailed` and `step` `'image-picker'`
  (added to the codes of ADR-0025 §6).
- **Names.** `isImagePickerFileName` decides, from the source of `expo-image-picker` 58.0.10, not
  checked on a device: on Android a lowercase UUID v4 with `.jpeg`, `.png`, `.gif`, `.bmp` or `.webp`;
  on iOS an uppercase UUID v4 with the original's extension. That one comes from outside, so up to 16
  letters and digits pass, and none at all; with a list, an unlisted format would keep its GPS in the
  cache. Any other entry stays and fails the step. An upgrade of the library re-checks folder and
  names.
- **The picker opens only once the start cleanup has ended or was skipped** (`startCleanupEnded`). The
  capture lock is not enough, because the library copies without it, and holding it while the picker is
  open would be a wait for the user (§8). The alternative rejected above, "Allow capture only after
  step 1a has run", would have replaced the lock and blocked the camera; this wait was only for the
  picker (the addendum on #542 adds the same wait for the camera's shutter). It ends: every wait
  inside the run is bounded, and its promise never rejects. Without a
  requested run (the crash guard stopped the start repair) nothing waits, and no data is open to pick
  a photo for.
- **After that wait the picker opens only if its run still counts** (#540). The user may have left the
  wall page meanwhile; `pickPhotoFromGallery` asks the hook's `isCurrent` once, right before it opens,
  and otherwise answers `canceled` without opening: no message, no processing, no changed state. Once
  the picker is open nothing is asked again, so a picked photo is still processed and its result
  dropped (§8).
- **A failed move deletes the picker's copy at once,** in the pipeline's `finally`, only below the cache
  directory and only for a gallery photo, which the user still has in the gallery. A camera shot
  stays, since no other copy exists (amended by the addendum on #542: it stays only while the
  capture offers it again, and is deleted otherwise). If that delete fails too, step 1a removes the
  file.
- **What remains:** a run that is skipped or cannot use `FileStat` deletes nothing. Leftovers of
  `expo-camera` and `expo-image-manipulator` in their own folders were not covered here; the addendum
  on #542 covers them. On iOS, if copying
  the original directly fails, `ImageUtils.write` of `expo-image-picker` 58.0.10 writes the file with
  `.atomic` (read in its source). If the app dies during that write, a temporary file with another
  name could stay, possibly with EXIF and GPS; step 1a would leave it and report it on every start.
  Whether it would be created in this folder at all is not checked; the device check is in #59.

## Addendum 2026-12-26: leftovers of the camera and the manipulator, and a shot whose move failed (#542)

`expo-camera` writes a shot, with its EXIF (time, device model; no GPS is expected), to
`<cache>/Camera/` before the app learns its URI, and `expo-image-manipulator` saves the resized
JPEG to `<cache>/ImageManipulator/`. §8 and the addendum on #536 left what stays there to the
operating system, and kept a camera shot whose move failed without ever offering it again. Both are
changed. Everything about the libraries is read from the source of `expo-camera` 58.0.15,
`expo-image-manipulator` 58.0.16 and `expo-modules-core` 58.2.3, not checked on a device (#59).

- **Step 1a covers four folders.** After `photo-pipeline/` and `ImagePicker/` it empties
  `<cache>/Camera/`, then `<cache>/ImageManipulator/`, on every start and by the same `FileStat`
  rules: `lstat` and `realpath` of the folder, only regular files, one by one, never through a link,
  never recursive, the folder only once it is empty. A failure in one folder skips neither another
  folder nor a later step. They report `CameraCleanupFailedError` (`code` `cameraCleanupFailed`,
  `step` `'camera'`) and `ImageManipulatorCleanupFailedError` (`code`
  `imageManipulatorCleanupFailed`, `step` `'image-manipulator'`), both added to the codes of
  ADR-0025 §6 and logged without a path or name.
- **Names.** `isCameraFileName` and `isImageManipulatorFileName` decide, each for its folder: a UUID
  v4 and `.jpg`, in lowercase on Android (`UUID.randomUUID()` in `FileSystemUtils.kt` and
  `FileUtils.kt`) and in uppercase on iOS (`UUID().uuidString` in `FileSystemUtilities.swift` and
  `ImageManipulatorUtils.swift`). Heimro asks neither library for another format, so `.png` and
  `.webp` do not pass. Any other entry stays and fails the step. `isPipelineFileName` and
  `isImagePickerFileName` are unchanged. An upgrade of either library re-checks folder and names.
- **What can stay in `<cache>/Camera/`.** On Android the file is written directly under its final
  name (`writeStreamToFile` in `ResolveTakenPicture.kt`), so a write that breaks off (full storage)
  leaves a partial file of the same name, and an error after the write (`addExifData`) a whole one;
  both reject the promise, so the app never learns the URI. On both platforms a shot stays if the
  app dies before the pipeline moves it.
- **What can stay in `<cache>/ImageManipulator/`.** The pipeline's output: on Android written
  directly under its final name by `Bitmap.compress` (a partial file is possible), on iOS with
  `.atomic`. It is a re-encoded bitmap of at most 3000 px. Android's `Bitmap.compress` writes no
  EXIF; iOS's `jpegData` writes what the encoder adds for the bitmap (size, orientation, colour),
  and nothing of the source's EXIF or GPS reaches it by this API. That is not verified on a device,
  and the strip-and-verify step does not rely on it. A file stays there if the app dies between the
  save and the move, or if the move and the delete after it both fail. One folder with its own name
  check is enough, so it is part of step 1a and needs no issue of its own.
- **Does an answer still come after `cleanupCamera()` on Android?** The two reviews of #541
  disagreed. From the source: `ExpoCameraView.takePicture` starts `ResolveTakenPicture.resolve()` with
  `scope.launch` on the view's scope, and `cleanupCamera()` cancels that scope (`cancelCoroutineScope`).
  `resolve()` runs `processImage()` and `onComplete()` in one `withContext(Dispatchers.IO)` block
  without a suspension point between them, and cancellation takes effect only at a suspension
  point. So:
  - If the block already runs, the file is written and the promise is settled all the same: resolved
    with the URI, and the capture then processes and deletes the file even though the photo is not
    wanted any more (`use-photo-capture.ts`), or rejected by an error, which is the case above.
  - If the block has not started (the scope is cancelled before `onCaptureSuccess`, before the
    launched coroutine runs, or before the `IO` dispatcher starts the block), nothing is written and
    the promise is never settled. The capture never waits for it.
  - If CameraX reports the capture as failed after `unbindAll()` (`onError`; CameraX itself was not
    read for this), the promise is rejected and nothing is written.

  So a cancellation alone leaves no file whose URI the app does not learn; only an error after the
  write and the death of the process do. On iOS, `CameraPhotoCapture.cleanup()` throws into the
  waiting continuation only while no photo was delivered; once processing has taken the
  continuation, the file is written and the answer comes. All of this is a reading of the source;
  the device check stays in #59. The rest of this addendum holds whichever way a device answers.

- **The camera shoots only once the start cleanup has ended or was skipped** (`cameraMayShoot`, which
  is `startCleanupEnded`). The library writes into `Camera/` without the capture lock, and a kept
  shot (below) lies there outside every lock, so step 1a must not run while a capture may hold one.
  Until then the shutter is locked and the screen says, visibly and as a live region for screen
  readers, that Heimro is still cleaning up; the preview and the permission do not wait.
  `takePhoto` waits for the same promise itself, so no caller can shoot earlier. The wait ends in
  every outcome of the run, a failed or skipped one included, and at once without a requested run.
  This is the wait of the addendum on #536, now for both libraries; the alternative "Allow capture
  only after step 1a has run" is still rejected as a replacement for the capture lock.
- **A camera shot whose move failed (changes §5 `cache-io` and the addendum on #536).** If the move
  of the camera's own file into `photo-pipeline/` fails and the file is surely still there, the
  pipeline answers with the new kind **`camera-photo-kept`** (with the `taken_at` of the shot, and
  nothing else) instead of `cache-io`:
  - While the user stays in the capture, Heimro keeps the file and offers **"Erneut versuchen"**,
    which processes the **same** file, with the moment of the shot as `taken_at`.
  - The file is deleted when processing succeeds (by the pipeline), when the user discards it, when
    the capture screen goes away, and when the user takes a new shot or picks a photo instead
    ("Erneut aufnehmen" deletes it before the camera opens). So at most one such file exists.
  - Leaving asks "Foto verwerfen?" while the shot is kept.
  - The text says that the photo is not saved yet, to free storage and then choose "Erneut
    versuchen", and that the photo is lost if Heimro is ended before. It is shown for this kind
    only.
  - If the app is ended before, the shot is gone: the next step 1a deletes it. That is §8 for every
    photo that is not saved yet.
  - If the file is gone after the failed move, or nothing tells whether it is there, the pipeline
    answers `cache-io` as before, promises nothing and deletes what may be left. After `cache-io`
    and every other failure of a camera photo the shot is deleted, and the texts say to take the
    photo again.

  Rejected: deleting the shot at once (it destroys the only copy although freeing a little storage
  is often enough), and keeping or offering it again across a start (photos without a wall would
  lie in the cache without a bound, and the system may delete them at any time).

- **A file that is not wanted any more goes at once,** by its own URI and only below the cache
  directory: a kept shot that the user discarded or that a newer shot overtook
  (`discardCameraPhoto`, under the capture lock), and in the pipeline's `finally` the manipulator's
  output and the picker's copy after a failed move. If such a delete fails, step 1a removes the
  file.
- **What remains:** a run that is skipped or cannot use `FileStat` deletes nothing, and the shutter
  is then free all the same. iOS writes the camera's file with `.atomic` too (`ExpoCameraUtils.write`),
  and so does the manipulator (`saveImage`): if the app dies during that write, a temporary file
  with another name could stay; step 1a would leave it and report it on every start. Whether it
  would be created in these folders at all is not checked (#59). On iOS a write that fails answers
  without a URI; `takePhoto` treats that as no photo.
