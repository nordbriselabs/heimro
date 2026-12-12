# ADR-0032: License the repository under PolyForm Noncommercial 1.0.0

- **Status:** Proposed
- **Date:** 2026-12-12
- **Scope:** org (the whole `home-platform` repository)
- **Decided by:** pending
- **Founder gate:** yes – a licensing decision the founder made; it changes top-level
  `package.json` keys, goes with a scope change of the spec (preamble, "Decisions" → Pricing,
  "No limits", "Free and open source"), and must land before the repository is made public (#261)
- **Supersedes:** [ADR-0021](0021-mit-license.md) (MIT license)
- **Amends:** [ADR-0023](0023-rename-app-to-heimro.md) point 2 (copyright line and license
  holder). Marking ADR-0021 `Superseded by ADR-0032` and ADR-0023 "amended by ADR-0032" is a
  founder edit.
- **Related:** founder decision in a live session, 2026-12-12; [ADR-0022](0022-consumer-apps-without-servers.md),
  [ADR-0024](0024-spec-scope-stays-with-founder.md); follow-ups #259, #260, #261

## Context

ADR-0021 licensed the repository under MIT, with the holder "The Wallory contributors", which
ADR-0023 changed to "The Heimro contributors". The repository has stayed private since it was
created (2026-11-19); making it public is the separate founder step #261.

In a live session on 2026-12-12 the founder decided (founder's own messages):

- The repository `home-platform` is to become public. Public repositories get GitHub Actions
  minutes on standard GitHub-hosted runners free of charge [gh-billing]; the free minutes of the
  private plan are used up, and CI (`check`, `guardrails`, `adr-approval`) is a required check on
  `main`.
- Nobody else may distribute or use the code commercially. MIT allows exactly that: anyone could
  publish a commercial clone, and only the trademark (names and brand assets) would stand in the
  way.
- After the options below were laid out, including that a noncommercial license is
  **source-available**, not "open source" in the OSI sense, the founder chose the **PolyForm
  Noncommercial License 1.0.0** [polyform-nc].
- The licensor named in the license is the founder's GitHub login:
  `Required Notice: Copyright 2026 Waschndolos (https://github.com/Waschndolos)`. The founder was
  told that a legal name is stronger for enforcement and chose the login.

A license grant cannot be taken back for copies that were already handed out under it. So it
matters whether code has left the founder's hands under MIT:

- The repository is private (`visibility: private`), has no forks and no releases.
- Builds reach external testers only from M9 (TestFlight, Google Play closed test,
  `docs/specs/heimro/README.md` → "Milestones"); development builds run on the founder's own
  devices.
- Every commit is by the founder, by `nordbrise-agent` (the team's agents, run by the founder) or
  by `dependabot[bot]` (version bumps in manifests and the lockfile). No outside person has
  contributed code.
- ADR-0023 point 2 keeps "Wallory" excluded "for the code already published under it". Nothing
  in the repository or on GitHub shows that the code was published; the phrase refers to the
  MIT-licensed history in the private repository, which only the founder and the team have
  received.

So no copy is known to be out under MIT, and switching now leaves no MIT grant to third parties
behind. That holds only while the repository stays private: once code is public under a license,
the grant for those copies is irreversible. The license switch therefore has to be on `main`
before the repository is made public (#261), and the whole history becomes public with it – the
MIT `LICENSE` in older commits included (see Consequences).

The decision applies, like ADR-0021, to the whole monorepo: `apps/heimro`, `packages/home-core`,
`packages/config`, `docs` and `scripts`. The app ships through the App Store and Google Play.

## Decision

We license the whole `home-platform` repository under the **PolyForm Noncommercial License
1.0.0** (SPDX `PolyForm-Noncommercial-1.0.0`), with the licensor named in the line
`Required Notice: Copyright 2026 Waschndolos (https://github.com/Waschndolos)`. `LICENSE` at the
repository root holds the license text and that line; every `package.json` (root, `apps/heimro`,
`packages/home-core`, `packages/config`) declares `"license": "PolyForm-Noncommercial-1.0.0"` and
stays `"private": true`. The code is described as **source-available**, never as "open source".

Outside contributions are accepted only under the inbound rule in Consequences ("Contributions"),
which a `CONTRIBUTING.md` sets down before the repository is made public.

## Alternatives

- **Keep MIT** (ADR-0021) – the most permissive and an OSI license, but it allows commercial
  clones and resale; only the trademark protects the names. That is what the founder ruled out.
- **PolyForm Shield 1.0.0** – allows any use, commercial included, except providing a product
  that competes with the licensor's. Heimro is free and non-commercial (ADR-0022), so "competing"
  is hard to define, and a commercial product built on the code that does not compete would still
  be allowed. It does not match "no commercial use by others".
- **No license at all** (all rights reserved) – nobody may use, change or distribute the code.
  GitHub's Terms of Service only let users view and fork a public repository on GitHub, so the
  code would be visible but unusable, and outside contributions would come without any stated
  terms. It gives up what a public repository is for and leaves contributions legally unclear.
- **CC BY-NC 4.0** – has the noncommercial term the founder wants, but Creative Commons advises
  against its licenses for software [cc-faq]: no patent grant, no terms for source and object code,
  and "NonCommercial" is defined for works, not for running a program.
- **Business Source License 1.1** – restricts production use only until a change date (at most four
  years), after which each version becomes open source (often GPL or Apache-2.0). It makes every
  version commercially usable later, which the founder does not want, and is written around
  production use of a service, not an end-user app.
- **GPL-3.0 or AGPL-3.0** – copyleft keeps derivatives open but allows commercial use, and, as
  ADR-0021 found, the App Store terms add restrictions the GPL forbids.

## Consequences

- **Scope:** every file in the repository is under PolyForm Noncommercial 1.0.0, with the same
  exceptions as in ADR-0021 and ADR-0023:
  - the brand assets – the names "Heimro", "Nordbrise Labs" and "Wallory", the logo, app icons,
    splash and store graphics – wherever they live in the repository, and
  - files whose header, or a `LICENSE` or `README` in their folder, says otherwise (e.g.
    third-party code copied in, which keeps its own license).

  The license grants no trademark rights; a fork must not ship under these names or with these
  assets, also for a noncommercial purpose.

- **What others may do:** read, change and use the code for any noncommercial purpose, including
  personal use, hobby projects and use by charitable, educational, public research and government
  organizations; pass it on with the license terms and the `Required Notice:` line. Commercial use
  needs a separate license from the licensor, which the license leaves open ("No Other Rights").
  A first violation can be cured within 32 days of written notice.
- **Patents:** PolyForm Noncommercial also grants a patent license, with a patent defense clause;
  ADR-0021's trigger "a contributor or dependency needs a patent grant" is covered.
- **Wording:** "open source" is no longer used for Heimro – in app texts, store listings, the
  spec and docs it is "source-available" (the spec PR in this change). The app has no such text
  today. Decided ADRs that say "open source" (ADR-0001 "Re-examine", ADR-0021, ADR-0022) are not
  edited; read them as "source-available under ADR-0032". The in-app screen
  "Open-Source-Lizenzen" (#259) keeps its name: it lists the third-party licenses, which are open
  source; the legal entry next to it names the app's own license as PolyForm Noncommercial 1.0.0.
- **Third-party notices and dependency licenses:** #259 (notices shipped with the app) and #260
  (CI license check of the set bundled into the app) still apply unchanged. PolyForm covers only
  our code; every dependency keeps its own license. All current runtime dependencies are under
  permissive licenses (MIT, BSD, Apache-2.0, ISC, BlueOak-1.0.0, Unlicense; see ADR-0021), which
  allow combining them with code under any license as long as their notices ship. The rule for new
  runtime dependencies stays: no GPL or AGPL, no statically linked LGPL; a copyleft dependency
  would also conflict with the noncommercial restriction. Development-only tools are not shipped.
- **Contributions:** there is no contributor license agreement. If an outside contribution came in
  under PolyForm Noncommercial (inbound = outbound), its author would keep the copyright and grant
  the founder only the noncommercial license too. Whether the founder's free distribution through
  the stores is "noncommercial" does not matter for the founder's own code – a licensor is not
  bound by their own license – but it would matter for contributed parts, and the founder could
  not relicense them later (a commercial license, a return to an open-source license, a legal
  entity as licensor) without asking every contributor. Therefore:
  - **Inbound rule:** outside contributions are licensed by their author under the MIT license
    (to the licensor and everyone), and every commit carries a `Signed-off-by:` line under the
    Developer Certificate of Origin 1.1 [dco]. MIT lets the founder ship the contribution under any
    terms, including PolyForm Noncommercial and the store distribution, and lets a later relicense
    happen without asking. A contribution on its own is rarely useful without the rest of the code,
    so its MIT grant gives little away. A CLA was not chosen: it needs a signing service (a third
    party) and puts more off first-time contributors.
  - **Follow-up (before #261):** a `CONTRIBUTING.md` that states the inbound rule and the DCO
    sign-off, and a note in the pull request template. Until it is on `main`, no outside pull
    request is merged. A CI check for the sign-off is optional and, if added, runs in this
    repository's own scripts, without a third-party app.
  - Commits by `nordbrise-agent` are the founder's work (the founder runs the agents); commits by
    `dependabot[bot]` change only version numbers. Neither needs the inbound rule.
- **Licensor:** the license names the GitHub login, not a legal name. It identifies the person
  behind the account, but in a dispute the founder would first have to prove being that person;
  a legal name or, later, a legal entity is stronger. Parts of the code were written by AI agents;
  in some jurisdictions such parts may have little or no copyright protection, and the license
  can only be enforced as far as copyright reaches. Neither weakens the license for the rest.
- **Holder change from ADR-0023:** `Copyright (c) 2026 The Heimro contributors` is replaced by the
  `Required Notice:` line above. Since every commit so far is the founder's (see Context), there
  are no other contributors whose rights the holder line had to reflect.
- **Making the repository public (#261)** stays a separate founder step and needs this ADR and the
  `LICENSE` on `main` first. ADR-0021's checklist still applies: the full history, issues and pull
  requests are checked for secrets, keys and personal data; a secret found in the history is
  rotated, not only removed; commit metadata holds email addresses that only a forbidden history
  rewrite could remove; test data is confirmed synthetic. Older commits carry the MIT `LICENSE`.
  The history was never published under MIT, so publishing it after this switch grants nothing
  under MIT; the root `LICENSE` on `main` and `README.md` state the current terms. To leave no
  doubt, the `README.md` license section says that the PolyForm terms apply to the whole history
  the licensor publishes (follow-up with #261).
- **Spec and founder gate:** the spec changes in this PR (preamble, "Decisions" → Pricing, the
  More tab, "No limits", and the section renamed from `## Free and open source` to
  `## Free and source-available`) are scope changes and change the heading structure, so they wait
  for the founder (ADR-0024). ADR-0024 lists `## Free and open source` among the scope sections;
  the renamed heading is not in the team list, so it stays a scope section by ADR-0024's fallback
  ("any section the team list does not name"), and `scripts/guard/gate.mjs` needs no change.
- **Compatibility and data integrity:** none. No database table, column, constraint or stored
  value, no migration, no file in app storage, no backup or support data format, no `change_log`
  or sharing payload (ADR-0022) and no `home-core` export changes. The `license` field in
  `package.json` is metadata only; with `"private": true` nothing is published to npm. Installed
  builds keep and read their data unchanged.
- **Harder:** the code is no longer open source, so some people and distributions (e.g. F-Droid,
  which requires a free software license) will not take or package it, and companies cannot
  contribute or reuse it without a separate license.
- **Re-examine** when a legal entity is founded or the founder wants a legal name as licensor
  (new `Required Notice:` line, new ADR); when someone asks for a commercial license; when an
  outside contribution arrives before `CONTRIBUTING.md` is on `main`; when GitHub stops offering
  free Actions minutes for public repositories (the main reason for going public); when the founder
  wants an OSI open-source license again; or before code is reused in a product of another domain
  (ADR-0006).

[gh-billing]: https://docs.github.com/en/billing/managing-billing-for-your-products/managing-billing-for-github-actions/about-billing-for-github-actions
[polyform-nc]: https://polyformproject.org/licenses/noncommercial/1.0.0
[cc-faq]: https://creativecommons.org/faq/#can-i-apply-a-creative-commons-license-to-software
[dco]: https://developercertificate.org/
