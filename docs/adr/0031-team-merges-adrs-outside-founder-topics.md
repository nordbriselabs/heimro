# ADR-0031: The team merges ADRs outside the founder topics

- **Status:** Accepted
- **Date:** 2026-12-07
- **Scope:** org (`Founder gate` line of ADRs, agent rules)
- **Decided by:** architect (agent), 2026-12-07, after review by pr-reviewer, security-reviewer
- **Founder gate:** yes – changes which ADRs the founder merges (amends ADR-0024 and ADR-0018 §4)
- **Amends:** ADR-0024 (the architect's "departs from the spec" classification of the
  `Founder gate` line); ADR-0018 §4 (the `Founder gate: yes` for an option-A ADR). Marking
  ADR-0024 and ADR-0018 "amended by ADR-0031" is a founder edit.
- **Related:** founder decision in a live session, 2026-12-07 (this rule, no WIP limit, the
  `pr-maintainer` agent); variant C of 2026-11-28; ADR-0003; ADR-0022; PR #370

## Context

The founder has about 8 hours a week and wants the team to develop and merge on its own. In early
December the team stalled: every WIP slot was held by a PR waiting for the founder's merge. Three
of them were ADRs that said `Founder gate: yes` only because they amended a decided ADR – under
variant C of 2026-11-28 the architect set `yes` for every amendment or supersession of a decided
ADR, every departure from the spec and every new dependency.

ADR-0024 builds on that classification: `docs/adr/0024-spec-scope-stays-with-founder.md:52` names
the ADR `Founder gate` line as one of the content checks of `gate.mjs`, and
`docs/adr/0024-spec-scope-stays-with-founder.md:417` relies on the architect's "departs from the
spec" check of that line. ADR-0018 §4
(`docs/adr/0018-residual-risk-of-synchronous-restore-checks.md:138-141`) sends an option-A ADR to
the founder with `Founder gate: yes` because it changes the synchronous model of the decided
ADR-0011.

In the same live session the founder also dropped the WIP limit (an orchestrator run starts at
most 5 new issues) and added a `pr-maintainer` agent for merge conflicts. Those are context here,
not part of this decision.

## Decision

Before the beta, the architect sets `- **Founder gate:** yes – <reason>` on a new ADR only for a
**founder topic**:

1. **Data location** – the ADR changes where user data is stored, or lets any of it leave the
   device (ADR-0003), even in part, even encrypted.
2. **Network and third parties** – it adds network traffic, a third-party service, SDK, account,
   contract or recurring cost, or a runtime dependency that does any of these.
3. **Spec scope** – it changes a scope section of the spec the founder merged (ADR-0024, point
   2): it moves scope between milestones or versions, adds, drops or narrows what a feature does,
   or contradicts a scope section. A runtime dependency the "Tech stack and architecture" section
   does not name is no founder topic by that alone.

When unsure, the line is `yes`. Everything else is exactly `no` – also an amendment or
supersession of a decided ADR, an offline dependency and a trade-off. The architect chooses
between the options and records the alternatives with why not.

- **Merge guard unchanged.** `scripts/guard/gate.mjs` still sends to the founder a new ADR whose
  line is `yes`, missing or not exactly `no`, every edit, rename or deletion of an ADR on `main`,
  and from the beta on every ADR.
- **New runtime dependencies** the spec does not name need an ADR on `main` that names them: an
  offline one may rest on a team-merged ADR; one with network traffic, a third-party service, SDK,
  account or cost needs an ADR the founder merged. The ADR for an offline dependency names how
  "offline" was checked: no network modules, analytics or telemetry endpoints in its code, its
  own dependencies included. When unsure, it counts as network (topic 2).
- **Hold window.** A run report on the `Autopilot` issue lists the PR under "Team-ADR in der
  Haltefrist" with the blob SHA of the ADR file. A later run merges it only if
  `git rev-parse <head SHA>:<ADR path>` still gives that SHA (orchestrate skill, step 12,
  condition 6). A new ADR, a changed `Founder gate` line or any other edit restarts the window –
  also when the line of an existing ADR PR flips from `yes` to `no`. Until then the founder can
  set `on-hold`.
- **Instructions, not enforcement.** The topic classification, the hold window and the offline
  check are instructions for the agents; the merge guard only reads the `Founder gate` line.
- **ADR-0024:** the spec-scope protection stays, as topic 3. The "departs from the spec" check
  becomes "changes a founder-merged scope section" as defined in topic 3; an elaboration or an
  unnamed offline dependency is no longer `yes` by itself.
- **ADR-0018 §4:** an option-A ADR (R4 (d) and R6 off the JS thread) stores nothing elsewhere,
  adds no network traffic or third party and changes no spec scope, so its line is `no`. Because
  it reverses a residual-risk decision on the restore checks, it needs the architect's
  compatibility and data-integrity part, and the `pr-reviewer` checks it as the ADR's last reader.
  If option A needs a dependency that touches topic 2, the line is `yes`. The `needs-decision`
  issue that §4 opens on a missed threshold stays as ADR-0018 states it; only the gate line
  changes.

Implemented in PR #370: `CLAUDE.md` → "Architecture decisions" points 3–5,
`.claude/agents/architect.md` → "What you deliver" point 3, `.claude/agents/pr-reviewer.md`
point 6, `.claude/skills/orchestrate/SKILL.md` → "The founder gate" ("New runtime dependencies"),
step 12 condition 6 and the run report ("Team-ADR in der Haltefrist"), `docs/agent-team.md` →
"Approving an ADR" and "Limits of the merge guard".

## Alternatives

- **All new ADRs to the team, no `Founder gate` line** – the founder's first choice. Narrowed
  after the `security-reviewer` pointed out that a team-merged ADR could then supersede ADR-0003
  and bring in a network SDK with only agent reviews in between.
- **Keep variant C of 2026-11-28** (`yes` for every amendment, supersession, departure from the
  spec and new dependency) – it stalled the team on decisions that touch no founder topic.
- **No `Founder gate` line, only founder paths** – a path cannot tell an ADR that sends data off
  the device from one that renames an error code; the topics live in the content.
- **A fixed 24-hour hold window** – it slows every team ADR by a day, although the founder can
  hold any PR with `on-hold`. Revisit if a team ADR the founder wanted to see slips through.
- **Only founder-merged ADRs count for any new runtime dependency** – it brings back the stall
  for offline dependencies.

## Consequences

- Fewer founder merges: ADRs that amend a decided ADR or settle a trade-off merge after review.
  The run report lists them, and the founder can hold one with `on-hold` or answer with a
  superseding ADR.
- The hold window is short: runs come about every 4 hours and the founder reads the daily report
  around 06:45, so a team ADR from an evening run can merge overnight before the founder sees it.
  `on-hold` keeps a PR; afterwards only a superseding ADR changes the decision.
- Residual risk: a wrong `no` lets a founder topic through. The `pr-reviewer` checks the line on
  every new ADR (a wrong `no` is a must-fix finding), and the `security-reviewer` reviews every
  PR. "When unsure: yes" keeps the doubt on the founder's side.
- Data integrity protection is unchanged: the migration guardrails, the architect's compatibility
  review, and the verdict `Incompatible – needs founder decision` as a `needs-decision` question.
- ADR-0024 and ADR-0018 stay as they are on `main`; marking them "amended by ADR-0031" is a
  founder edit.
- Revisit at the beta switch, when every ADR goes to the founder again, or when a founder topic
  slips through with `no`.
