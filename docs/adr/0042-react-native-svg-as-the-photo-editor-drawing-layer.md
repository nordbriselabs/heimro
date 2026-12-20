# ADR-0042: `react-native-svg` as the drawing layer of the photo editor

- **Status:** Proposed
- **Date:** 2026-12-20
- **Scope:** heimro (photo editor, milestone "Leitungen einzeichnen")
- **Decided by:** planner (agent), after review by reviewer, security-reviewer
- **Founder gate:** no – an offline runtime dependency without cost, account or network traffic
  (ADR-0033 point 3, "Offline dependencies")
- **Related:** issue #212, milestone proposal #205,
  [ADR-0002](0002-react-native-expo-eas.md), [ADR-0022](0022-consumer-apps-without-servers.md),
  [ADR-0027](0027-camera-import-and-photo-processing.md) (planned Skia for F4),
  [ADR-0038](0038-review-tiers-and-leaner-adrs.md) §2 (c) and §3,
  [ADR-0041](0041-json-format-of-annotation-points-and-calibration-points.md)

## Context

The photo editor (spec F4) draws lines, polylines and points per line type on top of a wall
photo, shows measures next to them and has to follow the photo when the user zooms and pans
(A-F4-2: 1× to 5× without stutter). The app has no drawing primitive today: React Native views
can only draw rectangles and rounded rectangles, so a slanted line or a polyline needs a vector
layer. A new runtime dependency needs an ADR on `main` before the code that uses it (ADR-0038 §3,
ADR-0033 "Offline dependencies"), and the ADR has to name how "offline" was checked.

Constraints: no cost, no network, no telemetry (hard limits 1–2); the version must be the one the
used Expo SDK supports (`apps/heimro/CLAUDE.md`: packages only through `npx expo install`); small
footprint; the existing photo view (`features/photos/zoomable-photo.tsx`) already zooms with
`react-native-gesture-handler`.

## Decision

1. We add `react-native-svg` **15.16.0** to `apps/heimro` as the drawing layer of the photo
   editor, installed with `npx expo install react-native-svg` and checked with
   `npx expo install --check`. 15.16.0 is the version that `expo@58.1.4` (the version in
   `pnpm-lock.yaml`) lists in `bundledNativeModules.json`. A later Expo SDK upgrade moves it to
   the version that SDK lists; that needs no new ADR, a major version of `react-native-svg` with
   a new dependency does (re-check below).
2. **Layering.** The photo stays an `Image` as today. One `<Svg>` sized to the displayed photo
   sits above it inside the same transformed container, so pinch and pan move both together
   through the existing `react-native-gesture-handler` gestures; `react-native-reanimated`
   (already a dependency) may drive the transform on the UI thread if the device check of
   A-F4-2 needs it. No other gesture or zoom library is added.
   **Coordinates.** The SVG uses a `viewBox` in pixels of the stored photo file,
   `0 0 photo.width_px photo.height_px`, and scales it uniformly so that it covers exactly the
   area where the photo is shown (same aspect ratio as the displayed photo, no
   `preserveAspectRatio="none"`). ADR-0041 normalises `x` on the width and `y` on the height
   separately, so a `viewBox` in normalised 0–1 values would either distort a photo that is not
   square (uneven stroke widths, circles drawn as ellipses, distorted text) or place points
   wrongly; a constant factor fixes neither. Each stored point is therefore converted when the
   layer renders, `x * photo.width_px` and `y * photo.height_px`. This runs once per render of
   the markings, not per gesture frame: zoom and pan only change the container's transform.
   **Sizes.** Stroke widths, point radii and font sizes are defined in screen points and stay
   constant on screen at every zoom level. Two scalings lie between them and the screen: the
   `viewBox` scaling inside the SVG (photo pixels to displayed points, factor
   `displayedWidth_pt / photo.width_px`, where `displayedWidth_pt` is the width of the displayed
   photo at zoom 1; the same factor holds for the height because the scaling is uniform) and the
   zoom, which is a React Native transform on the container (`translateX`, `translateY`,
   `scale`) that the SVG renderer does not know. Each size is therefore converted into `viewBox`
   units with both: `size_viewBox = size_pt * (photo.width_px / displayedWidth_pt) / zoom`, for
   stroke widths, radii and font sizes alike. Dividing by the zoom alone is wrong, because a
   3000 px photo shown 400 pt wide already has the factor 7.5. `vectorEffect="non-scaling-stroke"`
   is no alternative: it compensates only transforms inside the SVG (the `viewBox` part), not the
   container's zoom, and does not touch radii or font sizes. If it is used for strokes, the stroke
   width is still divided by the zoom; radii and font sizes always use the full formula.
3. **Allowed API (allowlist).** The app uses only the declarative shape elements: `Svg`, `G`,
   `Line`, `Polyline`, `Path`, `Circle`, `Rect`, `Text` and `TSpan`, and never passes user text
   as SVG markup. The implementing PR adds a Jest test that scans every source file under
   `apps/heimro` (outside `node_modules` and `__tests__`). It skips `node_modules` at any depth,
   but `__tests__` only directly in `apps/heimro`, together with the generated, git-ignored tool
   folders `.expo` and `.turbo` there; every other folder is scanned, hidden ones and nested
   `__tests__` included. It parses each file with a real
   parser (the TypeScript compiler API or the Babel parser), not with regular expressions, so
   multi-line imports and comments cannot hide an import. The test covers every module specifier
   that equals `react-native-svg` or starts with `react-native-svg/`, in every form: static
   `import`, `export … from`, `export * from`, `require(…)`, dynamic `import(…)` and the
   TypeScript form `import X = require(…)`. Only the
   bare specifier `'react-native-svg'` is allowed, and only in a static `import` of:
   - named imports of exactly these nine names (`import { Svg, Line } from 'react-native-svg'`);
     the test checks the imported name, not the local alias, so `import { SvgUri as Svg }`
     fails,
   - the default import only under the name `Svg` (it is the same component),
   - type-only imports (`import type { … }`, `import { type … }`).

   The test fails on any other imported name, on a namespace import (`import * as …`), on a
   default import under another name, on any subpath (`react-native-svg/…`) regardless of the
   form, and on any `export … from`, `export * from`, `require(…)`, dynamic `import(…)` or
   `import X = require(…)` of the package.

   **Catch-all.** Independent of this list of forms, the test also fails on every string
   literal, and every template literal without expressions, whose value equals
   `react-native-svg` or starts with `react-native-svg/`, unless that literal is the module
   specifier of a static `import` allowed above. This also catches indirect loaders that the
   list of forms does not name, such as `jest.requireActual(…)`, `require.resolve(…)`,
   `module.require(…)` or `require` bound to another name
   (`const load = require; load('react-native-svg')`).

   For each forbidden form the test contains a negative fixture that must fail, including
   `import X = require('react-native-svg')` and at least one fixture for the catch-all (for
   example `jest.requireActual('react-native-svg')` and an aliased `require`). New names come
   only through a change to this ADR.

   For explanation only (the test does not rely on this list): the parts that load content, and
   which the allowlist therefore excludes, are `SvgUri`, `SvgCssUri`, `SvgXml`, `SvgCss`,
   `SvgWithCss`, `SvgWithCssUri`, `SvgFromUri`, `SvgFromXml`, `SvgAst`, `LocalSvg`,
   `WithLocalSvg`, `loadLocalRawResource`, `fetchText`, `parse`, the SVG `Image` element,
   `FeImage` and `ForeignObject`.

4. The dependency stays in the app (`packages/home-core` imports no UI library). Nothing it draws
   is stored: the stored format is ADR-0041's JSON, never SVG markup.

### What was checked (2026-12-20)

Checked on the published package `react-native-svg@15.16.0`, installed into an empty folder with
`--ignore-scripts`, and on `node_modules/expo` 58.1.4 of this repo. These findings hold for that
copy only; "Obligations of the implementing PR" below ties them to what the app really installs.

- **License:** MIT (`package.json`, `LICENSE`). Its own dependencies are `css-select` 5
  (BSD-2-Clause) and `css-tree` 1.1.3 (MIT) (`pnpm-lock.yaml`), and through them `css-what`,
  `domelementtype`, `domhandler`, `domutils`, `entities`, `nth-check` (BSD-2-Clause),
  `dom-serializer` (MIT), `boolbase` (ISC), `mdn-data` (CC0-1.0), `source-map` 0.6
  (BSD-3-Clause). This list may be incomplete; the implementing PR completes it (below). All
  licenses named are compatible with shipping the app under PolyForm Noncommercial (ADR-0032);
  their license notices go wherever the app lists its other open-source licenses.
- **No paid part:** no account, key, license server or paid tier; maintained in the open by
  Software Mansion (the maintainers of `react-native-gesture-handler` and
  `react-native-reanimated`, which the app already uses).
- **No install scripts:** `package.json` has no `preinstall`, `install` or `postinstall`;
  `prepare` runs only in the package's own repository, not on install from the registry.
- **Network:** no analytics, telemetry or crash reporting in its JavaScript, iOS (`apple/`) or
  Android code, nor in its dependencies (pure CSS selector and parser code; `domutils`'s
  `fetch` is a local helper, not the network). The only code that can reach the network loads
  content on request: `SvgUri`/`SvgCssUri`/`SvgWithCssUri` and the exported `fetchText` call
  `fetch(uri)` (`src/utils/fetchData.ts`), and the SVG `Image` element and the filter primitive
  `FeImage` load their `href` through React Native's image loader (Fresco with OkHttp on
  Android, which React Native already ships), also from a remote URL. Decision 3's allowlist
  excludes all of them, so with the allowed API the library makes no network request.
  `NSData dataWithContentsOfURL` in `apple/Filters/MetalCI/RNSVGCustomFilter.mm` reads a Metal
  kernel from the app bundle, not the network.
- **Expo SDK:** `expo@58.1.4` lists `react-native-svg` 15.16.0 (and `@shopify/react-native-skia`
  2.14.0) in `bundledNativeModules.json`; the package declares `react` and `react-native` as
  peers with `*`. It ships Fabric (new architecture) components through codegen and works with
  Expo prebuild/EAS without a config plugin.
- **Size:** 7.8 MB unpacked, of which about 4 MB is prebuilt JavaScript (`lib/`), 1.2 MB iOS and
  1 MB Android sources and 0.8 MB Windows sources that are never built. The native part compiles
  into a small library on top of the platform's own 2D graphics (Core Graphics on iOS,
  `android.graphics.Canvas` on Android); it brings no renderer of its own.

### Obligations of the implementing PR

- It compares the integrity hashes of `react-native-svg` and each of its dependencies in
  `pnpm-lock.yaml` with the checked versions and records the result in the PR text; the
  `security-reviewer` reviews the lockfile diff.
- It lists the complete `dependencies` of the `package.json` of `react-native-svg` 15.16.0 (or
  proves them from `pnpm-lock.yaml`), with their licenses, in this ADR or in the PR text.
- It adds the allowlist test of decision 3.

## Alternatives

- **`@shopify/react-native-skia`** (Expo lists 2.14.0) – a GPU-backed canvas with very good
  performance for many paths and with its own Reanimated integration. Not chosen: it bundles the
  whole Skia renderer into the app as prebuilt native binaries, several MB per architecture, a
  larger and harder-to-review supply-chain surface on every upgrade (not measured for 2.14.0;
  the decision does not depend on the exact figure). The editor draws a few dozen lines and
  points per photo, well within what the platform's 2D graphics handle. Re-check if the device
  measurement of A-F4-2 fails with SVG. The former spec (`docs/archiv/spec-heimro.md`, tech
  stack) and ADR-0027 had planned Skia as F4's drawing layer; with this ADR Skia does not come,
  so ADR-0027's re-check trigger for `expo-image-manipulator` ("Skia arrives in M3 and covers
  the job") applies only if a later ADR introduces Skia.
- **Plain React Native views** – no new dependency: a line as a thin rotated `View`, a point as a
  round `View`. Not chosen: a polyline needs one view per segment with its own rotation and
  joins, hit areas and dashes are hand-made, and anti-aliasing of rotated views differs per
  platform. It would grow into a small renderer of our own, more code to test than the
  dependency.
- **Drawing into the photo (burned-in pixels)** – rejected outright: the original photo must stay
  byte-identical (#205, A-F4-3), and markings must stay editable.
- **WebView with an HTML canvas** – rejected: a browser engine for a few lines, more memory, and
  a web context is a network-capable surface we would have to lock down.

## Consequences

- The editor can draw lines, polylines, points and labels in photo coordinates and follows zoom
  and pan without a new gesture library.
- One more native module: every Expo SDK upgrade moves it to the version that SDK lists
  (`npx expo install --check`), and the iOS and Android builds compile it. Renovating it is a
  normal dependency PR with a `security-reviewer` review.
- The allowed API (decision 3) is an allowlist a test enforces, not something the library
  prevents: any name outside the nine allowed ones (checked by imported name), a namespace or
  renamed default import, any subpath, `require`, dynamic `import()`, `import X = require(…)` or
  a re-export of `react-native-svg` fails the test, and so does any other string or plain
  template literal naming the package or a subpath outside an allowed static import (catch-all
  for indirect loaders). Allowing a new name needs a change to this ADR and a
  `security-reviewer` review.
- Markings are drawn in photo pixels (decision 2), so lines, points and labels keep their
  proportions on photos of any aspect ratio; their sizes are converted from screen points with
  the `viewBox` factor and the zoom.
- **Hard limits:** no cost (MIT, no paid tier); no user data leaves the device and the allowed API
  makes no network request; no tracking or telemetry; nothing stored changes format.
- **Re-check (new ADR)** when a version of `react-native-svg` adds a dependency, an install
  script or network code outside the excluded loader parts, when the editor needs a name outside
  the allowlist, or when the A-F4-2 device measurement shows SVG is too slow (then Skia, above).
