# ADR-0021: License the repository under MIT

- **Status:** Superseded by ADR-0032
- **Note:** The MIT terms were never published; the repository was public only under PolyForm Noncommercial 1.0.0 (ADR-0032).
- **Date:** 2026-12-04
- **Scope:** org (the whole `home-platform` repository)
- **Decided by:** architect (agent), 2026-12-04, after review by pr-reviewer, security-reviewer
- **Founder gate:** yes – a licensing decision the founder made; it departs from the spec's paid
  freemium model (spec → "Milestones", M9) and changes top-level `package.json` keys that only the
  founder merges
- **Related:** founder decision in a live session, 2026-12-04; #257 (spec pull request that removes
  freemium, Pro and RevenueCat from the spec); follow-ups #259, #260, #261

## Context

The repository has no license today. Without one, all rights are reserved: nobody else may use,
copy or change the code, and contributions have no stated terms. The founder decided in a live
session on 2026-12-04 that Wallory is offered free of charge, permanently, and as open source,
under the MIT license, with the copyright holder "The Wallory contributors" ("Nordbrise Labs" is
not a legal entity).

This departs from the paid model in the spec: `docs/specs/wallory/spec.md` → "Freemium and Pro",
the "Pricing" row (freemium plus a one-time Pro purchase) and RevenueCat as "In-app purchase" in
"Tech stack and architecture". #257 brings the spec in line.

The decision is hard to reverse: once code has been published under MIT, everyone who received it
keeps the right to use it under MIT, whatever later versions say.

It applies to the whole monorepo: `apps/wallory`, `packages/home-core`, `packages/config`, `docs`
and `scripts`. The app ships through the App Store and Google Play, so the license of the code and
of every runtime dependency must allow that distribution.

## Decision

We license the whole `home-platform` repository under the **MIT license**, with the copyright line
`Copyright (c) 2026 The Wallory contributors`. The license text lives in `LICENSE` at the repository
root, and every `package.json` (root, `apps/wallory`, `packages/home-core`, `packages/config`)
declares `"license": "MIT"` while staying `"private": true`.

"The Wallory contributors" deliberately also covers `home-core` and any future shared code of the
home product family in this repository (ADR-0001, ADR-0006), not only the Wallory app.

## Alternatives

- **Apache-2.0** – adds an explicit patent grant and patent retaliation, but asks redistributors to
  mark changed files and carry any `NOTICE` file, and its longer text is harder for contributors to
  read. With no patents in play, MIT's brevity wins.
- **GPL-3.0 or AGPL-3.0** – copyleft would keep derivatives open, but Apple's App Store terms (usage
  rules, device limits) add restrictions that the GPL forbids, so distributing GPL code there is
  legally unsafe. AGPL adds network obligations that do not fit an offline app.
- **MPL-2.0** – file-level copyleft, compatible with the stores, but more terms to explain to
  contributors for little gain over MIT in an app nobody links against.
- **Keep it proprietary** – contradicts the founder's decision to offer Wallory as open source.

## Consequences

- **Scope:** every file in the repository is MIT, except
  - the brand assets – the names "Wallory" and "Nordbrise Labs", the logo, app icons, splash and
    store graphics – wherever they live in the repository, and
  - files whose header, or a `LICENSE` or `README` in their folder, says otherwise (e.g.
    third-party code copied in, which keeps its own license).

  Brand assets that enter the repository go into their own folder with a notice that they are not
  under MIT.

- **No trademark rights.** MIT licenses the code only. The names, the logo and the brand assets
  (also those in the `corporate-identity` sibling repository and the store listings) are not
  licensed by this ADR. A fork must not ship under these names or with these assets.
- **Third-party notices.** The app bundles many dependencies under MIT, BSD and Apache-2.0, whose
  licenses require their notices to ship with the binary. This pull request does not add that;
  #259 adds an in-app "Open-Source-Lizenzen" screen whose list is generated at build time
  (milestone M9, before the first build reaches external testers).
- **Dependency licenses.** A new runtime dependency must be compatible with MIT and with
  distribution through the App Store and Google Play: no GPL or AGPL, and no LGPL code that would
  be linked statically into the app. Development-only tools are not shipped and are not bound by
  this. Today `pnpm licenses list --prod` shows no GPL, AGPL, LGPL or SSPL. Outside a plain
  MIT/BSD/Apache/ISC allow-list it shows `node-forge` (BSD-3-Clause OR GPL-2.0, used under BSD),
  `lightningcss` (MPL-2.0), `caniuse-lite` (CC-BY-4.0), `argparse` (Python-2.0) and packages under
  BlueOak-1.0.0 and Unlicense – mostly build tooling pulled in by `@expo/cli`. So the CI license
  check (#260) examines the set bundled into the app, not the whole `--prod` tree, and its
  allow-list (MIT, BSD-2/3-Clause, Apache-2.0, ISC, 0BSD) includes BlueOak-1.0.0 and Unlicense, or
  per-package exceptions, from the start.
- **Contributions** are inbound = outbound: whoever contributes does so under MIT. There is no
  contributor license agreement; each contributor keeps the copyright to their part, which the
  holder "The Wallory contributors" reflects.
- **Making the repository public** is a separate founder step (#261); the repository stays private
  today. Publishing makes the whole history public, not only the current tree, so before it:
  - the full git history, issues and pull requests are checked for secrets, keys and personal data;
  - a secret found in the history is rotated before publication, not only removed – `refs/pull/*`,
    PR diffs and caches keep it;
  - commit metadata holds personal email addresses. Removing them needs a history rewrite, which
    the ruleset on `main` forbids; switching to the GitHub noreply address stops further ones;
  - issue and PR text and linked session transcripts are checked for notes about real homes or
    devices, and test data is confirmed synthetic (`CLAUDE.md` → Security).
- **Compatibility and data integrity:** none. No database table, column or stored value, no file in
  app storage, no backup or support data format, no `change_log` or sync payload and no
  `home-core` export changes. The `license` field in `package.json` is metadata only; with
  `"private": true` nothing is published to npm.
- **Re-examine** when a contributor or dependency needs a patent grant (then Apache-2.0 for new
  code), when a paid or closed part is planned again, or before code is reused in a product of
  another domain (ADR-0006).
