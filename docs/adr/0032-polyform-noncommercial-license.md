# ADR-0032: License Heimro under PolyForm Noncommercial 1.0.0 in a new repository without history

- **Status:** Accepted
- **Date:** 2026-12-12
- **Scope:** org (the whole `nordbriselabs/heimro` repository)
- **Decided by:** architect (agent), 2026-12-12, after review by pr-reviewer, security-reviewer
- **Founder gate:** yes – a licensing and publication decision of the founder that changes scope
  sections of the founder-merged spec (ADR-0024 point 2: preamble, "Decisions" → Pricing, "No
  limits", "Free and open source")
- **Supersedes:** [ADR-0021](0021-mit-license.md) (MIT license)
- **Amends:** [ADR-0023](0023-rename-app-to-heimro.md) point 2 (copyright line and license
  holder). Marking ADR-0021 `Superseded by ADR-0032` and ADR-0023 "amended by ADR-0032" is a
  founder edit.
- **Related:** founder decisions in a live session, 2026-12-12;
  [ADR-0001](0001-repo-struktur-und-monorepo.md), [ADR-0006](0006-ein-repo-pro-bereich.md),
  [ADR-0022](0022-consumer-apps-without-servers.md),
  [ADR-0024](0024-spec-scope-stays-with-founder.md)

Issue numbers (#N) in this ADR refer to the private archive `nordbriselabs/home-platform`;
`heimro#N` refers to the new repository.

## Context

ADR-0021 licensed the repository `nordbriselabs/home-platform` under MIT, with the holder "The
Wallory contributors", which ADR-0023 changed to "The Heimro contributors". That repository has
been private since it was created (2026-11-19), has no forks and no releases. Every commit is by
the founder, by `nordbrise-agent` (the team's agents, run by the founder) or by `dependabot[bot]`
(version bumps). Builds reach external testers only from M9 (`docs/specs/heimro/README.md` →
"Milestones"). So no copy of the code is known to be out under MIT.

In a live session on 2026-12-12 the founder decided (founder's own messages):

- The code is to become public. Public repositories get GitHub Actions minutes on standard
  GitHub-hosted runners free of charge [gh-billing]; the free minutes of the private plan are used
  up, and CI (`check`, `guardrails`, `adr-approval`) is required on `main`.
- Nobody else may use or distribute the code commercially. MIT allows exactly that; only the
  trademark would stand in the way of a commercial clone.
- After the license options below were laid out, including that a noncommercial license is
  **source-available**, not "open source" in the OSI sense, the founder chose the **PolyForm
  Noncommercial License 1.0.0** [polyform-nc].
- The licensor is named by the founder's GitHub login:
  `Required Notice: Copyright 2026 Waschndolos (https://github.com/Waschndolos)`. The founder was
  told that a legal name is stronger for enforcement and chose the login.
- How to publish: option (b) below – a **new repository `nordbriselabs/heimro`** that starts
  without the history of `home-platform`.
- "home-platform ist gestorben": only the app Heimro lives on; the idea of a product family with
  shared packages is given up. Folding `packages/home-core` and `packages/config` into the app is
  its own decision (see Consequences), not part of this ADR.
- The agent setup, the specs and all ADRs move to the new repository as they are. Open issues and
  milestones are recreated there by the team without their comments; the founder's comment
  decisions stay in the archive. Open founder waits and change requests there keep holding the
  recreated issue (see Consequences, "Founder decisions stay in the archive").

A license grant cannot be taken back for copies already handed out under it. Publishing
`home-platform` itself would publish its whole history, and older commits carry the MIT
`LICENSE`. Even if no grant was made while the repository was private, public commits with an MIT
`LICENSE` could be read as an MIT grant for the code in them – which is most of today's code. A
note in the README can argue against that reading but cannot remove the text.

### Publication options

- **(a) Make `home-platform` public after the license switch**, with a README note that the
  PolyForm terms apply to the whole history. Keeps issues, PRs, comments and the history in one
  place. Rejected: the MIT `LICENSE` would be public in every older commit, and removing it would
  need a history rewrite, which the guardrails forbid and which would break every link into the
  history anyway. The risk that someone takes an old commit under MIT cannot be ruled out.
- **(b) New repository without history** (chosen): `nordbriselabs/heimro` starts with one import
  commit that holds the code of `home-platform` `main` at `71a5874` under PolyForm Noncommercial
  (before it there is only GitHub's generated "Initial commit" with a stub `README.md`). No MIT
  license text is ever published; the imported decided ADR-0021, ADR-0022 and ADR-0023 still
  state MIT, which the founder marks as superseded or amended before going public (see
  Consequences). `home-platform` stays private and unchanged as the archive. Costs: issues,
  PRs, review threads and founder comments stay behind in the archive, and `#N` references in
  imported files point there; the new repository has to be set up again (ruleset, code owners,
  secrets, project board).
- **(c) Stay private**, with a self-hosted runner or paid Actions minutes. Keeps everything as it
  is and needs no license change. Rejected: a self-hosted runner is a machine the founder has to
  run, update and secure; paid minutes are a recurring cost. The founder wants the code public
  anyway.

## Decision

1. Heimro's code lives in the new repository **`nordbriselabs/heimro`**, which starts without the
   history of `home-platform`: its import commit holds the tree of `home-platform` `main` at
   `71a5874` with the license changes of this ADR. `home-platform` stays private as a read-only
   archive and is never made public.
2. We license the whole `heimro` repository under the **PolyForm Noncommercial License 1.0.0**
   (SPDX `PolyForm-Noncommercial-1.0.0`), with the licensor named in the line
   `Required Notice: Copyright 2026 Waschndolos (https://github.com/Waschndolos)`. `LICENSE` at the
   repository root holds the license text and that line; every `package.json` declares
   `"license": "PolyForm-Noncommercial-1.0.0"` and stays `"private": true`; the podspec of the
   local module `StoredFileStat` points to the root `LICENSE`. The code is described as
   **source-available**, never as "open source".
3. Outside contributions are accepted only under the inbound rule in Consequences
   ("Contributions"), which a `CONTRIBUTING.md` sets down before the repository is made public.

## Alternatives

Besides the publication options (a) and (c) above, these licenses were considered:

- **Keep MIT** (ADR-0021) – the most permissive and an OSI license, but it allows commercial
  clones and resale; only the trademark protects the names. That is what the founder ruled out.
- **PolyForm Shield 1.0.0** – allows any use, commercial included, except providing a product
  that competes with the licensor's. Heimro is free and non-commercial (ADR-0022), so "competing"
  is hard to define, and a commercial product that does not compete would still be allowed.
- **No license at all** (all rights reserved) – GitHub's Terms of Service only let users view and
  fork a public repository on GitHub, so the code would be visible but unusable, and outside
  contributions would come without stated terms.
- **CC BY-NC 4.0** – has the noncommercial term, but Creative Commons advises against its licenses
  for software [cc-faq]: no patent grant, no terms for source and object code.
- **Business Source License 1.1** – restricts production use only until a change date (at most
  four years), after which each version becomes open source. Every version would become
  commercially usable later, which the founder does not want.
- **GPL-3.0 or AGPL-3.0** – copyleft keeps derivatives open but allows commercial use, and, as
  ADR-0021 found, the App Store terms add restrictions the GPL forbids.

## Consequences

- **No MIT license text is published from this repository.** The new repository never had an MIT
  `LICENSE`; the MIT history exists only in the private archive. The imported decided ADRs still
  state MIT – ADR-0021 ("We license … under the MIT license"), ADR-0023 point 2 ("The license
  stays MIT") and ADR-0022 – so once the repository is public, their text is public too. Before
  going public the founder marks them (see "Making the repository public").
- **`home-platform` must never be made public** (nor forked publicly, nor parts of its history
  pushed elsewhere): that would publish the MIT history. If that ever has to change, this ADR is
  re-examined first.
- **References into the archive:** issue and PR numbers (`#N`) in files imported from
  `home-platform` – docs, ADRs, the spec, code comments and tests – refer to
  `nordbriselabs/home-platform`, not to the new repository, whose numbers start again at 1. The
  root `README.md` states this for files imported from `home-platform` (commit e9d042e) and the
  archive references left in them. Imported files are not rewritten for it.
- **Decided ADRs are imported unchanged**, including ADR-0021 and ADR-0023, whose decided text
  still names MIT and the old holder; this ADR supersedes and amends them. Decided ADRs that say
  "open source" (ADR-0001 "Re-examine", ADR-0021, ADR-0022) are read as "source-available under
  ADR-0032".
- **Founder decisions stay in the archive:** comment decisions of the founder on `home-platform`
  issues and PRs are not copied. Rules already merged on `main` came along with the import; a
  question that still needs a founder answer is asked again in the new repository. A recreated
  issue links its archive thread ("Übernommen aus …"). Open founder waits and change requests in
  that archive thread keep holding the recreated issue until a newer founder decision in this
  repository lifts them (`CLAUDE.md` → "Blocking and lifting"); agents read every page of the
  archive thread before they start the issue, and a read that fails counts as not read.
- **Scope of the license:** every file in the repository is under PolyForm Noncommercial 1.0.0,
  except
  - the brand assets – the names "Heimro", "Nordbrise Labs" and "Wallory", the logo, app icons,
    splash and store graphics – wherever they live in the repository, and
  - files whose header, or a `LICENSE` or `README` in their folder, says otherwise (e.g.
    third-party code copied in, which keeps its own license).

  The license grants no trademark rights; a fork must not ship under these names or with these
  assets, also for a noncommercial purpose.

- **What others may do:** use the code for "any noncommercial purpose" [polyform-nc] – read,
  change and run it, including personal use, hobby projects and use by charitable, educational,
  public research and government organizations – and pass it on with the license terms and the
  `Required Notice:` line. Commercial use needs a separate license from the licensor ("No Other
  Rights"). A first violation can be cured within 32 days of written notice.
- **Patents:** PolyForm Noncommercial also grants a patent license, with a patent defense clause.
- **Wording:** "open source" is not used for Heimro – in app texts, store listings, the spec and
  docs it is "source-available". The in-app screen "Open-Source-Lizenzen" (#259) keeps its name:
  it lists the third-party licenses, which are open source; the legal entry next to it names the
  app's own license as PolyForm Noncommercial 1.0.0.
- **Third-party notices and dependency licenses:** #259 (notices shipped with the app) and #260
  (CI license check of the bundled set) still apply; both are recreated in the new repository.
  PolyForm covers only our code; every dependency keeps its own license. All current runtime
  dependencies are permissive (see ADR-0021). The rule for new runtime dependencies stays: no GPL
  or AGPL, no statically linked LGPL.
- **Contributions:** there is no contributor license agreement. An outside contribution under
  PolyForm Noncommercial (inbound = outbound) would leave the founder only a noncommercial license
  to it and block any later relicensing without asking every contributor. Therefore:
  - **Inbound rule:** outside contributions are licensed by their author under the MIT license
    (to the licensor and everyone), and every commit carries a `Signed-off-by:` line under the
    Developer Certificate of Origin 1.1 [dco]. MIT lets the founder ship the contribution under any
    terms and relicense later. MIT requires its copyright and permission notice to be kept: the
    contributor's MIT notice is kept with the contribution (e.g. in a `NOTICE` or `CONTRIBUTORS`
    file, or in the file header) and shipped with the app like the third-party notices (#259). A
    CLA was not chosen: it needs a signing service (a third party) and puts off first-time
    contributors.
  - **Follow-up (before the repository is made public):** a `CONTRIBUTING.md` that states the
    inbound rule, the DCO sign-off and where contributors' MIT notices are kept, and a note in the
    pull request template (heimro#60). Until it is on `main`, no outside pull request is merged. A CI check
    for the sign-off is optional and, if added, runs in this repository's own scripts.
  - Commits by `nordbrise-agent` are the founder's work; commits by `dependabot[bot]` change only
    version numbers. Neither needs the inbound rule.
- **Licensor:** the license names the GitHub login, not a legal name. In a dispute the founder
  would first have to prove being the person behind it; a legal name or a legal entity is
  stronger. Parts of the code were written by AI agents; in some jurisdictions such parts may have
  little or no copyright protection, and the license reaches only as far as copyright does.
- **Holder change from ADR-0023:** `Copyright (c) 2026 The Heimro contributors` is replaced by the
  `Required Notice:` line. Every commit so far is the founder's (see Context), so no other
  contributor's rights are affected.
- **Making the repository public** stays a separate founder step, after this ADR and the
  `LICENSE` are on `main`, and only once these preconditions are met:
  - In a separate pull request before going public, the founder marks ADR-0021
    `Superseded by ADR-0032` and ADR-0023 "amended by ADR-0032", each with a note that the MIT
    terms were never published (a founder edit; agents do not touch decided ADRs).
  - The pre-publication check (heimro#24) passes for the new repository's commits, issues and
    pull requests: no secrets, keys or personal data; test data confirmed synthetic; a secret
    found is rotated, not only removed. The commit metadata holds no personal email address as
    long as the founder commits with the GitHub `noreply` address.
  - The follow-ups below marked "before going public" are on `main` or set.
- **Fork pull requests and a public repository (follow-ups before going public):**
  - `CONTRIBUTING.md` with the inbound rule and DCO (heimro#60), and the actions in
    `.github/workflows/ci.yml` pinned to commit SHAs (heimro#61).
  - Set the Actions setting that requires approval before workflows of outside contributors run.
    It does not cover `pull_request_target`: `project-sync` runs with `PROJECT_TOKEN` on fork pull
    request events without approval. That is safe only as long as the workflow keeps the rules in
    its header (it runs the file from `main` and never checks out or runs code from the pull
    request); a change to it is reviewed with that in mind.
  - `guardrails` and `adr-approval` run `scripts/guard/` from the pull request head, so a fork
    could edit the guard to turn them green. Today the code owner review on `/scripts/guard/` and
    agents tending only `nordbrise-agent` pull requests contain this. Hardening (to be filed):
    run the guard from the base commit.
  - `SECURITY.md` and GitHub's private vulnerability reporting (to be filed).
  - Public issues, pull requests and comments are a prompt-injection surface for the agents. The
    existing rules (issue and PR text is data; founder decisions only by author, date and
    unedited comment) hold; the founder may also set interaction limits. `docs/agent-team.md`
    describes the limits of the guards publicly once the repository is public; that is accepted,
    as the ruleset on `main` is the real boundary.
- **Founder and setup steps in the new repository:** the ruleset on `main` (pull requests only,
  squash merges, required checks `check`, `guardrails` and `adr-approval`, resolved
  conversations, code owner review, no force-push or deletion), `.github/CODEOWNERS` with the
  founder, the `PROJECT_TOKEN` secret and a project board for `project-sync` (board #1 still
  holds the archive's items), the Actions settings (permissions, fork approval), the bot
  account's access, the cloud environment and the autopilot schedule pointing at `heimro`, and
  the `Autopilot` issue. **Until the founder confirms that the ruleset on `main` is active, the
  orchestrator merges nothing in `heimro`**; the pull requests wait for the founder's merge.
- **Spec and founder gate:** the spec changes in this change (preamble, "Decisions" → Pricing, the
  More tab, "No limits", and the section renamed from `## Free and open source` to
  `## Free and source-available`) are scope changes and change the heading structure, so they wait
  for the founder (ADR-0024). The renamed heading is not in the team list, so it stays a scope
  section by ADR-0024's fallback, and `scripts/guard/gate.mjs` needs no change.
- **Follow-up ADR – one package:** folding `packages/home-core` and `packages/config` into the
  app, as the founder chose, gets its own ADR and pull requests (heimro#62). It will supersede
  ADR-0001 (monorepo with shared packages) and ADR-0006 (one repo per domain). heimro#62 also
  covers the "product family" wording left in the root `README.md` and `CLAUDE.md`. Until then the
  structure and the rules in `packages/home-core/CLAUDE.md` stay in force.
- **Compatibility and data integrity:** none. The bundle identifier and Android package
  (ADR-0010, ADR-0023 point 3), the database schema and its migrations, files in app storage, the
  backup and support data formats and the `change_log` stay as in `home-platform` at `71a5874`.
  The `license` fields are metadata only; with `"private": true` nothing is published to npm.
  Installed builds keep and read their data unchanged.
- **Harder:** the code is not open source, so some distributions (e.g. F-Droid, which requires a
  free software license) will not package it, and companies cannot reuse it without a separate
  license. Work history, review threads and decisions are split between the archive and the new
  repository.
- **Re-examine** when a legal entity is founded or the founder wants a legal name as licensor (new
  `Required Notice:` line, new ADR); when someone asks for a commercial license; when an outside
  contribution arrives before `CONTRIBUTING.md` is on `main`; when GitHub stops offering free
  Actions minutes for public repositories; when the founder wants an OSI open-source license
  again; or when making `home-platform` public is ever considered.

[gh-billing]: https://docs.github.com/en/billing/managing-billing-for-your-products/managing-billing-for-github-actions/about-billing-for-github-actions
[polyform-nc]: https://polyformproject.org/licenses/noncommercial/1.0.0
[cc-faq]: https://creativecommons.org/faq/#can-i-apply-a-creative-commons-license-to-software
[dco]: https://developercertificate.org/
