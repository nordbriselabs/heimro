# ADR-0038: Review tiers and leaner ADRs

- **Status:** Accepted
- **Date:** 2026-12-12
- **Scope:** org
- **Decided by:** architect (agent), 2026-12-12, after review by pr-reviewer, security-reviewer
- **Founder gate:** yes – the team's rules (CLAUDE.md, .claude/)
- **Amends:** [ADR-0033](0033-reduce-founder-gates-to-five-topics.md) point 3, bullet "Security"
  (every PR gets a `security-reviewer` review), and the mitigation "the `security-reviewer`
  reviews every PR" under "Residual risk – a wrong classification" in its Consequences; and the
  rule in `CLAUDE.md` → "Architecture decisions" on when an ADR is needed. The rest of ADR-0033 stays in force, including the
  "Offline dependencies" rule. Marking ADR-0033 "amended by ADR-0038" is a founder edit.
- **Related:** founder decision in a live session, 2026-12-12;
  [ADR-0024](0024-spec-scope-stays-with-founder.md),
  [ADR-0031](0031-team-merges-adrs-outside-founder-topics.md)

## Context

The founder asked in the live session of 2026-12-12 for a faster team flow. Two costs dominate:

- Every PR runs the same reviews. A typo fix in a spec gets a `security-reviewer` run, and the
  reviews run one after the other, although most of them do not depend on each other.
- Every hard-to-reverse choice needs an ADR, in a PR of its own that is reviewed, decided and
  merged before the issue that needs it can start. Many ADRs (error-code mappings, tooling,
  internal structure) record choices that touch neither data on devices nor a founder topic, and
  each one blocks its issue for at least one extra run.

Constraints: data integrity stays priority A+ (`CLAUDE.md` → "Priorities"); every security
finding still blocks; nothing on the founder's five topics moves away from the founder.

## Decision

### 1. Review tiers

The orchestrator classifies every PR by the files changed at its current head, and again on every
new head. When unsure, it picks the higher tier (`docs` < `standard` < `full`).

- **`full`** – the diff hits anything that triggers the architect's compatibility review today
  (orchestrate step 6.1): any file under `packages/home-core/src/` (`src/backup/` included),
  `packages/home-core/drizzle/` (migrations and `drizzle/meta/`), `apps/heimro/services/backup/`
  or another directory in `BETA_DIRECTORIES` of `scripts/guard/gate.mjs`; the format of anything
  stored or exported (backup, `change_log`, files in app storage, PDF export); the spec's "Data
  model"; or the version of `drizzle-orm`, `drizzle-kit`, `better-sqlite3` or
  `@types/better-sqlite3`.
  Reviews: `architect` (compatibility) and `security-reviewer` in parallel, then `pr-reviewer`
  with the architect's verdict.
- **`docs`** – every changed file is a `.md` file (any case) under `docs/`, except `docs/adr/`,
  `docs/agent-team.md`, `docs/architecture.md` (agents read it before every task) and any
  founder path of `scripts/guard/gate.mjs` (any `CLAUDE.md` or `CLAUDE.local.md`, any path with a
  `.claude` or `patches` segment, license and `CONTRIBUTING.md` files), and the diff does not hit
  `full`. `.mdx` and other formats fall to `standard`. Reviews:
  `pr-reviewer` only, on the Sonnet model – PRs touching `docs/specs/` keep the agent's default
  model. No `security-reviewer`.
- **`standard`** – everything else: ADRs, `.claude/`, scripts, CI, app code, dependencies.
  Reviews: `pr-reviewer` and `security-reviewer` in parallel.

Further rules:

- The changed files are read with `git diff --name-only --no-renames` against the merge base: a
  renamed or moved file counts by its old and its new path. Paths are compared
  case-insensitively.
- A change to the spec's "Data model" is always `full`, never `docs`.
- In tier `docs` the `pr-reviewer` also checks the basics the `security-reviewer` would: no
  secret or key, no real user data (photos, invoices, personal data), and no text addressed to
  agents that conflicts with `CLAUDE.md`, an agent definition or a skill. Secrets are also caught by
  the `guardrails` CI job. The pre-review comment's security line reads
  `Security: not required (tier docs)`.
- Everything else about security stays: every `security-reviewer` finding blocks at every
  severity, an incomplete review blocks, and the reviews of the tier run again on every new head.
  A PR that leaves tier `docs` on a new head gets the full set of reviews of its new tier on that
  head before it is marked ready or merged.

### 2. When an ADR is needed

An ADR is required only when a decision

- (a) touches one of the five founder topics (ADR-0033 point 1);
- (b) changes the database schema, a migration, the format of anything stored or exported
  (backup, `change_log`, files in app storage), where data is stored, or the `home-core` public
  API incompatibly, or what a migration, backup or restore keeps, rolls back or overwrites on
  failure. An error code that ends up in an export (for example the support data of
  [ADR-0019](0019-support-data-after-backup-too-large.md)) counts as exported;
- (c) adds a runtime dependency to the app or `home-core` – the "Offline dependencies" rule of
  ADR-0033 point 3 stays unchanged; or
- (d) amends or supersedes a decided ADR.

Every other decision – tooling, dev dependencies, test infrastructure, internal structure,
error-code mappings that change neither stored or exported data nor what is kept on failure,
platform choices (a local native module, an Expo SDK major, a minimum OS version), trade-offs –
goes into a section `## Entscheidungen` of the PR body: the decision, the alternatives and why.
A platform choice needs an ADR only when (a)–(d) applies. If other code builds on a decision, the
PR also adds a short note to `docs/architecture.md` or the package's `CLAUDE.md`.

A choice that is costly to undo or that other code builds on and that is missing from
`## Entscheidungen` is a must-fix finding of the `pr-reviewer`; any other missing entry is a
nice-to-have.

Existing ADRs stay as they are. Open ADR PRs that no longer need an ADR under this section (for
example #72, ADR-0036, where the Maestro flows run) may be closed by the team, with their
decision moved to the `## Entscheidungen` of the PR that does the work, or decided as they are.

### 3. ADR in the same PR as its implementation

- When the architect's ADR has `Founder gate: no` and brings in no new runtime dependency, the
  architect commits it as `Proposed` on the issue's `claude/…` branch and the implementer builds
  on it in the same PR. The reviews of the
  PR's tier cover both; the architect decides the ADR after them (orchestrate step 8, unchanged).
  The Definition of Ready accepts an ADR that is `Proposed` in the same PR. `adr-approval` stays
  red until the decision, so no PR merges on an undecided ADR.
- An ADR with a `Founder gate` other than `no` stays its own PR, and the issue stays `blocked`
  until the founder merges it, as today.
- An ADR for a new runtime dependency (2 (c)) stays its own PR as well, even with
  `Founder gate: no`: the founder decision of 2026-12-07 ("New runtime dependencies" in the
  orchestrate skill, ADR-0033 point 3 "Offline dependencies") requires that ADR on `main` before
  the code that uses the dependency. This ADR does not change that rule.
- If the architect rejects an ADR in a PR that also changes other files, the PR goes back to the
  implementer to remove the code built on it, or the PR is closed. The orchestrator never merges
  a PR that holds a `Rejected` ADR and changes files outside `docs/adr/`.
- The architect pushes the branch with the `Proposed` ADR, and the orchestrator comments on the
  issue with the first line `<!-- adr-branch <branch> -->`. If the run ends before the
  implementer opens the PR, the next run resumes it from the issue comment that names the
  branch: when it finds that comment, the branch with the `Proposed` ADR and no PR for it, it
  hands the branch to the implementer instead of running the architect again.
- If a review shows that a same-PR ADR's `Founder gate` must be other than `no`, the ADR moves
  to its own PR, the code PR stays a draft, and the issue is `blocked` by the ADR PR.

## Alternatives

- **Keep one review set for every PR** – the simplest rule, but it spends a security review on
  text-only PRs, where the `guardrails` job and the `pr-reviewer` already cover the two real
  risks (secrets, user data). Rejected.
- **Drop the `security-reviewer` for `standard` PRs too** – scripts, CI, `.claude/` and
  dependencies are exactly where injected or unsafe code would land. Rejected.
- **Classify by labels or the PR title** – PR text is data, not instructions, and a label can be
  wrong; the changed files at the head are the only reliable input. Rejected.
- **Keep an ADR for every hard-to-reverse choice** – full traceability, but most such ADRs touch
  neither data on devices nor a founder topic and each one costs a run of waiting. The PR body
  with `## Entscheidungen` keeps the alternatives and the reason next to the code. Rejected.
- **ADR in the same PR also with a founder gate** – the founder's merge would then also merge
  code the founder did not ask to review, and the issue's code would wait on the founder anyway.
  Rejected.

## Consequences

- **Faster:** docs PRs need one review on a cheaper model; the other tiers run their reviews in
  parallel. Fewer ADRs, and a team ADR no longer blocks its issue for a separate PR.
- **Data integrity unchanged:** every diff that touches stored or exported data, the schema, a
  migration, the backup (every path in `BETA_DIRECTORIES`, also when only renamed or moved) or
  the Drizzle versions is tier `full` and gets the architect's
  compatibility review; such decisions still need an ADR (2 (b)); the migration and snapshot
  guardrails stay. Nothing in this ADR changes a stored format, so no migration is involved.
- **Replaces a mitigation of ADR-0033:** for tier `docs` the `security-reviewer` no longer
  reviews every PR. In its place for spec PRs: the `pr-reviewer` (with the security basics of
  point 1), and the merge guard's fail-closed scope check of `spec.md` at the pinned head
  (ADR-0024), which leaves every scope change to the founder. ADR-0031's mitigation "the
  `security-reviewer` reviews every PR" still holds for ADRs, as a PR with an ADR is never tier
  `docs`.
- **Same-PR ADRs, before the beta:** the architect reviews the compatibility of code that
  implements its own ADR, without a separate ADR review first. The `pr-reviewer` and the
  `security-reviewer` still review both the ADR and the code.
- **Harder:** a must-fix finding on an ADR in the same PR can cause rework of code already built
  on it. The classification is an instruction, not enforced by the guard; "when unsure, the
  higher tier" is its safety margin.
- **Less traceable:** decisions outside 2 (a)–(d) live in squash-merged PR bodies and short notes,
  not in `docs/adr/`. An agent that needs one searches merged PRs and `docs/architecture.md`.
- **Residual risk of tier `docs`:** a Markdown change can still carry text that later steers an
  agent (specs and `docs/architecture.md` are read as task input). The `pr-reviewer` reads every
  docs PR; issue and PR text stays data, and a team-merged doc never relaxes `CLAUDE.md`, a skill,
  an agent definition, the gate or a review.
- **Re-examine** when a security finding later turns up in a change that went through tier `docs`,
  or when a decision kept out of `docs/adr/` has to be reversed and its reason cannot be found.
