# ADR-0036: Where the Maestro flows run

- **Status:** Proposed
- **Date:** 2026-12-11
- **Scope:** heimro (E2E tests, CI)
- **Decided by:** pending
- **Founder gate:** yes – money and accounts (ADR-0033, topic 1): Android emulator jobs add a
  recurring cost in GitHub Actions minutes of the private repository beyond today's CI, and the CI
  job downloads third-party tooling (Maestro CLI, Android system image); the workflow it
  prescribes lives under `.github/` (topic 4)
- **Related:** issue #33; follow-ups #46 (setup and flow for A-F1-1) and #47 (flows for A-F1-2
  and A-F2-1); founder answer Q4 (a) on the M2 planning (#20; the answer is comment 7611417908 on
  nordbriselabs/home-platform#204); ADR-0002, ADR-0003, ADR-0010, ADR-0015, ADR-0021, ADR-0022

## Context

The spec fixes the tool: "Maestro for E2E flows" ("Tech stack and architecture"), "Every feature
F1–F11 has at least one Maestro E2E flow" ("Non-functional requirements"), and every acceptance
criterion marked E is covered by a Maestro flow ("Detailed acceptance criteria"). The founder
decided that Maestro gets its own issues and that M2 is only done when the flows run (Q4 (a) on
#20). The spec does not say **where** the flows run. That is this decision.

Constraints:

- **No Mac.** Development happens on Ubuntu; iOS builds run on EAS (ADR-0002). An iOS simulator
  needs macOS.
- **Native code.** The app has a local Expo module (`apps/heimro/modules/stored-file-stat/`,
  ADR-0015) and `expo-dev-client`, so Expo Go cannot run it. Flows need a real build: an APK built
  from `expo prebuild` output, or an EAS build.
- **Offline-first, no servers** (ADR-0003, ADR-0022). The app needs no backend, so a flow needs no
  network, no test server and no secret.
- **The repository is private** (ADR-0021: publishing is a separate founder step, #24). GitHub
  Actions minutes of a private repository are counted against the organisation's included quota
  and billed beyond it; Linux standard runners cost roughly USD 0.006–0.008 per minute, macOS
  runners about ten times that ([GitHub Actions billing][gh-billing]). Public repositories use
  standard runners free of charge. Today's CI already runs about 270 times a week (`ci.yml`,
  2026-12-04 to 2026-12-11), each run a few minutes.
- **Emulators in CI.** GitHub-hosted Linux runners, the 2-vCPU standard size included, support
  KVM hardware acceleration for the Android emulator once the runner user is added to the `kvm`
  group ([runner reference][gh-runners], [changelog 2024-04-02][gh-kvm]). Without KVM an emulator
  is too slow to be usable. Emulator jobs are still the flakiest kind of CI job: boot timeouts,
  ANR dialogs and animations are the usual causes.
- **Founder time:** about 8 hours a week. A setup the founder has to run by hand on every change
  does not scale with an autopilot that merges several PRs a day.
- **Same app identifier everywhere.** Development, preview and store builds all use
  `de.nordbriselabs.wallory` (ADR-0010). A flow that starts with `clearState` on a device that has
  the app installed with real data deletes that data.

## Decision

1. **Flows run on an Android emulator in GitHub Actions**, in a workflow of their own
   (`.github/workflows/e2e.yml`, set up in #46), separate from `ci.yml`:
   - The job builds a release APK without EAS: `expo prebuild --platform android` and Gradle
     `assembleRelease`, signed with the debug key of the generated project. No EAS account, no
     `EXPO_TOKEN`, no secret of any kind. JS is bundled, so no Metro server is involved.
   - It starts a KVM-accelerated emulator (x86_64 `google_apis` image, one fixed API level),
     installs the APK and runs `maestro test` on the flows in `apps/heimro/.maestro/`.
   - Maestro CLI is installed at a pinned version with a checked SHA-256, not through an unpinned
     install script. It runs with `MAESTRO_CLI_NO_ANALYTICS=true` and
     `MAESTRO_DISABLE_UPDATE_CHECK=true` ([Maestro environment variables][maestro-env]), so it
     sends nothing to mobile.dev. Third-party actions are pinned to full commit SHAs, as in
     `project-sync.yml`.
   - `permissions: contents: read`, trigger `pull_request` (never `pull_request_target`), no
     cache that a pull request can write into a run on `main`.
   - The emulator's network is switched off before the first flow, so every flow also proves that
     the feature works offline (spec, "Non-functional requirements" → "Offline").
   - On failure the job uploads Maestro's screenshots and logs as an artifact with 7 days of
     retention. They hold only synthetic data.
2. **When the workflow runs** (keeps the cost bounded):
   - **nightly** on `main` (`schedule`), the run that says whether the flows on `main` are green;
   - on **pull requests that change a flow or the E2E setup** (`paths`: `apps/heimro/.maestro/**`,
     `.github/workflows/e2e.yml`), so a flow PR proves its flow before the merge;
   - on demand (`workflow_dispatch`) for any branch, e.g. a PR that changes a screen a flow uses.

   Estimate at the current pace: about 30 nightly runs and 10 flow PRs a month at 20–30 minutes
   each, roughly 1,000–1,200 Linux minutes a month.

3. **Not a required check for now.** A nightly run cannot be one, and a `paths`-filtered job that
   does not run leaves a required check pending forever. The required checks on `main` stay
   `check`, `guardrails` and `adr-approval`. A red nightly run is a bug: whoever sees it files an
   issue with the run link, and a fix is tended like any other bug. Making the flows required is a
   ruleset change by the founder (see "Consequences", re-examine).
4. **Android only in CI; iOS stays manual.** Flows are written platform-neutral (selectors by
   `testID` and visible German text, no coordinates), so the same files can later run on an iOS
   simulator. Until then the iOS side of an E criterion is checked by hand on a development build,
   as today.
5. **Local runs are optional and only on an emulator.** Anyone may run the same flows locally
   (`maestro test apps/heimro/.maestro/`) against a development or release build **on an Android
   emulator**. Never on a physical device: the flows start from `clearState`, and a phone with the
   app installed would lose its real data (same identifier, ADR-0010). The run script from #46
   refuses a device that is not an emulator (`ro.kernel.qemu` is not `1`).
6. **What a flow on the emulator proves.** Behaviour, tap counts and texts. Timings and fps (A-F4-2,
   A-F6-1's "under 30 s", the "10 rooms in under 5 minutes" of A-F1-1) are measured on the
   reference devices of the spec, not on a CI emulator; a flow PR names that manual rest.

### Compatibility and data integrity

- **Stored data, formats, `change_log`, backup format, `home-core` API:** none changes. The
  decision is about test infrastructure only.
- **Data on user devices:** flows never run on a device with real data (point 5, enforced by the
  run script). The CI emulator is created fresh for every job and discarded afterwards.
- **Test data:** synthetic only (`CLAUDE.md` → "Security"). Flows create their data through the
  UI; photos come from the emulator's virtual camera scene or from generated images checked into
  `.maestro/`, never from real homes. Failure artifacts therefore hold only synthetic data.
- **Failure path:** a failing or cancelled job changes nothing outside its own ephemeral emulator.

## Alternatives

- **Only local runs against a development build** – no cost and no CI flakiness, but nobody runs
  them reliably: cloud agent sessions have no emulator, and the founder's 8 hours a week cannot
  cover every merge. "M2 is done when the flows run" would rest on an unverifiable claim. Kept as
  an optional extra (point 5).
- **Emulator job on every pull request that touches `apps/heimro/` or `packages/home-core/`,
  as a required check** – the strongest protection, but at about 270 CI runs a week it would
  cost about 5,000–9,000 extra Linux minutes a month in a private repository, and an emulator
  flake would block every merge. Becomes the preferred option once the repository is public
  (#24: free standard runners) and the nightly runs have been stable.
- **EAS Workflows with the `maestro` job** ([Expo docs][eas-e2e]) – builds on Expo servers and
  runs Android and iOS. But it needs an `EXPO_TOKEN` secret in CI and a paid EAS plan with
  per-minute billing for E2E jobs ([EAS pricing][eas-pricing]), the job type is still marked
  alpha, and every PR's code goes to a third-party build service from CI. A paid plan and a new
  CI secret are more than the M2 flows need. Re-examine for iOS (see "Consequences").
- **Maestro Cloud** (mobile.dev) or another device cloud – reliable devices, iOS included, but a
  paid third-party service per device and month, an account, and the app binary leaves our
  infrastructure. Out of proportion for a free, non-commercial app (spec, "Decisions" → Pricing).
- **iOS simulator on GitHub's macOS runners** – the only way to run iOS flows without EAS, but
  macOS minutes cost about ten times Linux minutes, and an unsigned simulator build from prebuild
  needs Xcode tooling nobody here can debug locally without a Mac. Not for M2.
- **Self-hosted runner on the founder's machine** – no minute cost, but it ties CI to a machine
  that is not always on, needs the founder's time to maintain, and a self-hosted runner on a
  repository that may become public is a security risk.

## Consequences

- The flows of #46 and #47 have a fixed place to run green, without a new account, secret or
  paid plan. M2's "flows run" means: the latest nightly E2E run on `main` is green.
- The setup PR (#46) adds `.github/workflows/e2e.yml`, a founder path (`.github/`, topic 4 of
  ADR-0033) that the founder merges after the code owner review (`.github/CODEOWNERS`,
  `scripts/guard/gate.mjs`). The flows themselves (`apps/heimro/.maestro/`) are team paths, so
  #46 should split into the workflow PR (founder merge) and the flow PR. If the setup needs a
  build-only change in `app.json` or `eas.json`, that is a founder path as well.
- A red nightly run is noticed only if someone looks. Follow-up, an agent-rule change (topic 4,
  the founder merges it): the orchestrate skill reads the latest E2E run on `main` and lists a red
  one in its run report.
- Cost: about 1,000–1,200 Linux minutes a month on top of today's CI. Whether that fits the
  organisation's included quota or is billed is visible only in the organisation's billing
  settings, which the team cannot read.
- Regressions between two nightly runs are found up to a day late and are harder to attribute
  than with a per-PR check.
- iOS has no automated E2E coverage. Since both platforms ship at launch, this is a known gap
  until it is re-examined.
- **Re-examine** (new ADR) when:
  - the repository becomes public (#24) – then run the flows on every app PR and propose them as
    a required check;
  - 20 nightly runs in a row are green and the founder wants the flows to gate merges;
  - the beta (M9) is near – then decide on iOS flows (EAS Workflows `maestro` job or macOS
    runners), with the cost known by then;
  - the emulator job is flaky (more than one red nightly run in ten without a real bug) or the
    monthly minutes exceed the estimate by more than half.

[gh-billing]: https://docs.github.com/en/billing/concepts/product-billing/github-actions
[gh-runners]: https://docs.github.com/en/actions/reference/runners/github-hosted-runners
[gh-kvm]: https://github.blog/changelog/2024-04-02-github-actions-hardware-accelerated-android-virtualization-now-available/
[maestro-env]: https://docs.maestro.dev/maestro-cli/environment-variables
[eas-e2e]: https://docs.expo.dev/eas/workflows/examples/e2e-tests/
[eas-pricing]: https://expo.dev/pricing
