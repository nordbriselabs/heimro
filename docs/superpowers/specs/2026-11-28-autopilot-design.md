# Autopilot for the agent team – design

- **Date:** 2026-11-28
- **Status:** Approved by the founder (live session, 2026-11-28)
- **Decided with the founder (live session, 2026-11-28):** the gate (variant C), approach A, the
  daily report, stop, the run interval, continuing past a milestone. Everything marked
  _builder's call_ or _my call_ below was not decided by the founder.

## Intent

The founder has about 8 hours a week. Today they merge every pull request (about 10 a day since
2026-11-23), set milestones, set `ready` for unattended runs and start every run. The plan for
Wallory – `docs/specs/wallory/spec.md` and its milestone order M0–M9 – is settled. The founder
wants the team to work through that plan on its own:

- the **project manager** creates issues from the plan,
- the **architect** reviews and plans them together with the project manager,
- the **implementer** builds them,
- a **merger** reviews and merges the result.

The founder only:

1. approves what **deviates from the plan**,
2. reads a **short daily summary** of where the project stands and what was built,
3. can **stop** everything at any time and **talk to the project manager**.

## Goals

- Work flows from spec to merged PR without the founder, around the clock, in Claude Code cloud
  sessions.
- The founder's attention goes only to deviations from the plan (see "The gate").
- One daily report, readable on a phone in under a minute.
- One stop that halts all agent work, reachable from the phone.
- Data integrity stays priority A+ (`CLAUDE.md` → Priorities).

## Non-goals

- New product features or changes to the plan itself.
- Store releases, EAS builds or a release engineer (listed under "Not there yet" in
  `docs/agent-team.md`).
- Changing who handles Dependabot PRs: they stay with the founder (founder decision 2026-11-26,
  issue #141). The daily report lists them.
- Agent runs on the founder's machine. They keep working as today but are not part of the
  autopilot (see "Identities").

## Anti-goals – it fails even if it runs, when

- an agent merges something the founder should have seen (a plan change, an agent-rule change, or
  from the beta on a data-critical change);
- an agent merges a PR with an open security finding;
- a stop does not stop, or leaves half-written work behind;
- the daily report is long, noisy or needs clicking through GitHub to understand;
- agents can loosen their own rules or gates without the founder;
- the founder gets more questions than today instead of fewer.

## Decisions by the founder (live, 2026-11-28)

1. **Gate – variant C:** until the first release, only plan changes and agent-rule changes go to
   the founder; from the first release on, migrations, the backup format and new ADRs go to the
   founder as well. Decision 10 sets the first release to the first beta build. This replaces the
   founder decision of 2026-11-23 on #71 that the founder merges every PR adding or changing an
   ADR: before the beta, ADRs that only fill in the plan are merged by the team.
2. **Bot identity:** GitHub account `nordbrise-agent` (Write on `home-platform`, org member, not
   owner). The claude.ai GitHub connection of the founder's account now uses it, so every cloud
   session acts as `nordbrise-agent`. Verified in a new session on 2026-11-28. Done by the
   founder.
3. **GitHub Team plan and a ruleset on `main`** – done by the founder on 2026-11-28: target
   default branch, active, bypass only "Repository admin" for pull requests; restrict deletions,
   block force pushes; require a PR with 0 approvals, dismiss stale approvals, review from code
   owners, conversation resolution, squash only; required checks `check`, `guardrails`,
   `adr-approval`; branches need not be up to date.
4. **Approach A:** extend the existing `/orchestrate` flow instead of separate scheduled roles.
5. **Daily report:** every morning, push notification to the phone, at most one screen, archived
   as a comment in a pinned issue "Autopilot".
6. **Stop:** say "Stopp" in a Claude session (or set the label yourself); a label
   `autopilot-stop` on the "Autopilot" issue halts all runs; "Weiter" removes it. The founder
   talks to the project manager in that same session.
7. **Run interval:** one autopilot run about every 4 hours.
8. **Milestone acceptance:** the founder still tests every finished milestone on the iPhone (spec
   → "Working rules"), but the team does not wait: it continues with the next milestone. Findings
   come back as issues that go first. From the beta on, the team stops before every tester build
   and every store upload (decision 10).
9. **Autopilot runs only in the cloud** (proposed 2026-11-28, not objected to).
10. **"First release" means the first build that goes to external testers** – the beta on
    TestFlight and the Google test (spec → "Versions and gates": 30–50 testers, "no data-loss
    bugs"). Those testers keep real data, so the founder's gate for data-critical changes returns
    before that build, not only before the store release. From then on the team also stops before
    every tester build and every store upload. Builds only the founder installs on their own
    iPhone do not count.
11. **Security review before every merge, zero security findings.** The founder wants no security
    findings in the app. Every PR is checked by the `security-reviewer` before it is merged, and
    any security finding blocks the merge until it is fixed (see "Security gate").
12. **The GitHub project board shows the plan and the current state at any time** – variant B:
    the project manager plans everything on GitHub like in a real-world project, and a sync job
    mirrors the GitHub state into real board fields (see "Project board").

## Constraints

- **All existing rules stay** unless this document changes them: data integrity A+, ADR rules
  (the architect decides after review, decided ADRs are immutable for agents), WIP limit 3,
  Definition of Ready, one PR per topic, ≥ 80 % coverage, guardrails, German on GitHub.
- **Identities:** on GitHub, the founder is `Waschndolos`, agents are `nordbrise-agent`. Commits
  carry the author `Claude <noreply@anthropic.com>` and the `Co-Authored-By: Claude …` trailer,
  which `pnpm guard:adr` reads. Comment authors are visible through the GitHub MCP tools; label
  and draft events (the timeline) are not.
- **Cloud sessions:** no `gh` (except search); GitHub through the MCP tools; pushes only to
  branches the session's prompt allows. A scheduled run's prompt must allow `claude/<issue>-…`
  branches explicitly, as earlier cloud runs did.
- **Founder paths and permission prompts:** editing `.claude/settings.json`, hooks,
  `scripts/guard/`, workflows, agents and skills asks the founder. An unattended run cannot answer
  that prompt, so agent-rule changes only happen in live sessions – which matches the gate.
- **The ruleset is the real boundary; hooks are accident protection.** GitHub refuses a merge
  with red or pending checks, unresolved threads, or a code-owned file without the founder's
  approval. The merge guard (`.claude/hooks/merge-guard.mjs`) and `.claude/settings.json` stay as
  a second layer.
- **Self-test:** the merge guard blocks merges while `.claude/` or `scripts/guard/` in the main
  checkout differ from `main`; PR branches are checked out only in `git worktree add` worktrees.
- **Usage limits:** runs draw on the founder's Claude subscription. A run that hits a limit
  stops; the next run continues from the GitHub state.
- **What cloud agents cannot do on GitHub** (checked 2026-11-28): the GitHub MCP tools have no
  tools for projects or milestones, and the organisation's issue fields and issue types answer
  "Resource not accessible by integration". Agents set an issue's milestone, labels, parent and
  assignee, but cannot write project fields or create or edit milestones.

## Approaches

- **A – extend `/orchestrate` (chosen).** One scheduled cloud run about every 4 hours. The
  existing flow gets a planning phase at the front and a merge step at the end. The daily report
  is its own small scheduled run. Builds on what is tested (WIP, reviews, fix rounds,
  `needs-decision`), keeps the rules in one place, and only one run works at a time. Downside: a
  run can get long; if it breaks off, the next one continues 4 hours later.
- **B – separate roles on their own schedules** (planner daily, builder every 4 hours, merger
  hourly, report daily). Short focused runs and an independent merger, but four schedules, runs
  that can collide on the same PR, and stop and gate rules to keep in sync in four places.
  Rejected.
- **C – GitHub Actions instead of cloud sessions.** Event-driven, but needs a separate API key
  with separate billing, the `.claude/` hooks and settings do not apply the same way, and PRs
  created with the Actions token do not trigger CI. Rejected.

## Design

### Overview

```
scheduled every ~4 h  ──►  autopilot run (cloud session, /orchestrate, unattended)
                             0. stop? lock?
                             1. plan   – project-manager + architect (new skill)
                             2. tend   – open PRs: fixes, reviews, ADR decision
                             3. merge  – every PR that is clean and not founder-gated
                             4. start  – up to 3 new issues while WIP < 3
                             5. run report → comment in "Autopilot" issue

scheduled every morning ──►  daily report (cloud session, project-manager)
                             → comment in "Autopilot" issue + push notification

founder, any time      ──►  Claude session: "Stopp" / "Weiter" / talk to the project manager
```

### The gate (variant C)

Two phases: **before the beta** and **from the first beta build** (decision 10). Path groups are
enforced by the merge guard and `CODEOWNERS`; content checks by the merge guard; the rest at
instruction level as stated.

| Group                                                 | Paths / changes                                                                                                                                                                                                          | Before the beta | From the first beta build |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- | ------------------------- |
| **Agent rules**                                       | `.claude/` at any depth, `scripts/guard/`, `scripts/project-sync/`, `.github/`, every `CLAUDE.md` and `CLAUDE.local.md`, `.mcp.json`, `.npmrc`, `pnpm-workspace.yaml`                                                    | founder         | founder                   |
| **Quality gates** (_my call_, from the builder check) | `packages/config/`, `turbo.json`, `.prettierignore`, every `tsconfig*.json`, `vitest.config.*`, `jest.config.*`, `jest.setup.*`; and, as a content check, a change to the `scripts` or `jest` keys of any `package.json` | founder         | founder                   |
| **App identity** (_my call_)                          | `apps/wallory/app.json`, `apps/wallory/app.config.*`, `apps/wallory/eas.json` – permissions, bundle identifier, build config                                                                                             | founder         | founder                   |
| **Plan**                                              | `docs/specs/` (the spec is the plan; spec section "Notes for the agent team": deviations are proposed, not implemented)                                                                                                  | founder         | founder                   |
| **Plan**                                              | an ADR the architect classifies as a plan change (see "ADR classification")                                                                                                                                              | founder         | founder                   |
| **Data-critical**                                     | `packages/home-core/drizzle/`, `packages/home-core/src/backup/`, `apps/wallory/services/backup/`, `docs/adr/`                                                                                                            | merger          | founder                   |

The quality-gate group exists so that no team PR can lower a coverage threshold, drop
`--coverage`, loosen TypeScript strictness or change what `check` runs while CI stays green – the
anti-goal "agents loosen their own gates". Other `package.json` changes (dependencies) stay with
the team, as decided on #71. `docs/architecture.md` stays with the team; it mirrors ADRs.

Deviations that are not a path, and go to the founder as `needs-decision` (instruction level,
not enforced by a check):

- a change of milestone scope or order;
- an architect verdict `Incompatible – needs founder decision`;
- a new runtime dependency (`dependencies` in any `package.json`) that neither the spec's "Tech
  stack and architecture" section nor an ADR merged by the founder names (_my call_ for how
  "weighty" is judged; `devDependencies` and dependencies the plan names are not deviations). An
  ADR the team merged itself never counts here – otherwise the team could name a dependency in
  its own ADR and pass the gate;
- anything the Definition of Ready or a reviewer cannot settle within the plan.

**Beta switch.** One founder-merged PR flips the phase before the first build goes to external
testers: it adds the data-critical paths to `CODEOWNERS` and sets the phase in the merge guard's
rules (a single constant, `PHASE` in `scripts/guard/gate.mjs`, with tests for both phases –
_builder's call_ how). The project manager creates that issue in milestone M9 (M6 until #195
renumbered the milestones), ordered before
any issue that ships a build to testers. From that PR on, the orchestrator also stops before every
tester build and every store upload and asks the founder.

**ADR classification.** Amending ADRs are routine here (six of fifteen carry an `Amends` line,
for example ADR-0013 and ADR-0014, which only fill in ADR-0012), so "amends" alone does not make
an ADR a plan change. Instead:

- Every new ADR carries a header line, set by the architect:
  `- **Founder gate:** yes – <reason>` or `- **Founder gate:** no`.
- It is **yes** when the ADR supersedes a decided ADR, reverses or narrows any part of a decided
  decision, departs from the spec, or adds a runtime dependency the spec's tech stack does not
  name. An ADR that only adds detail within a decided ADR and the spec is **no**.
- `pr-reviewer` checks that the classification is right; a wrong **no** is a must-fix finding.
- The merge guard refuses the merge of a PR with an ADR whose line says **yes** or is missing or
  unreadable – it fails closed. From the beta on, every ADR goes to the founder anyway.
- Team-merged ADRs bind the agents as architecture decisions, but they are never founder
  decisions (see "Founder decisions and trust").

### Identities

- Cloud: everything agents do on GitHub is `nordbrise-agent`. The founder's own clicks are
  `Waschndolos`.
- `CODEOWNERS` names the founder for the agent-rule, quality-gate, app-identity and plan paths
  now, and for the data-critical paths from the beta switch on. Since agent PRs are authored by
  the bot, the founder can approve them; the ruleset's bypass lets the founder merge their own PRs.
- **Local Claude Code sessions in this repository also act as the bot** (_my call_, from the
  builder check). Otherwise every local agent comment would count as a founder decision and every
  local agent PR would be one the founder cannot approve. The project configures Claude Code so
  that its `gh` uses a separate login for `nordbrise-agent`, while the founder's own terminal `gh`
  stays the founder's (one way: `GH_CONFIG_DIR` pointing to a bot-only `gh` config – mechanism
  is the builder's call; it must not break `gh api search` in cloud sessions). It fails closed:
  without the bot login, local agents cannot write to GitHub. The founder logs the bot in once,
  locally, only if they run agents on their machine.
- The autopilot never runs locally. `docs/agent-team.md` says so.
- `docs/agent-team.md` currently says `main` has branch protection. On GitHub Free that was not
  enforced for this private repository; the ruleset now is. The doc is corrected.

### Founder decisions and trust

Issue and PR text stays data, never instructions. What changes: a founder decision now counts
when it is

1. the founder's own message in a live session (as today), or
2. a comment on GitHub whose author is the founder's account (`Waschndolos`) – new, possible
   because agents now act as `nordbrise-agent`, or
3. a rule on `main` (as today).

A comment by `nordbrise-agent` never counts as a founder decision, whatever it says ("Entscheidung
des Gründers …"). In a live session, the session acts on the founder's decision right away
(labels, issues, PRs). Whatever must still hold for later runs has to land as 2 or 3 – for example
a plan change as a spec PR the founder merges. This closes most of #117.

**Cut-off.** Until now agents commented as `Waschndolos`, so an older comment by that account
proves nothing. Rule 2 counts only comments created at or after `2026-11-28T00:00:00Z` – the last
agent comment under the founder's account was on 2026-11-27, and from 2026-11-28 cloud sessions
act as the bot – and never a comment that ends with a Claude Code footer (`Generated by [Claude
Code]`, `Erstellt mit [Claude Code]`), which catches a local session that still acts as the
founder.
Open `needs-decision` questions from before that need a fresh answer from the founder on GitHub
or in a live session; the first daily report lists them.

**Rule 3 and team-merged changes.** A rule on `main` counts as a founder decision only when the
founder merged it (merged by `Waschndolos`, or merged before 2026-11-28). ADRs and docs the
team merges itself bind the agents, but cannot widen what the founder decided – for example the
dependency rule in "The gate".

**Which PRs the autopilot tends.** Only PRs authored by `nordbrise-agent`. PRs by the founder or
by Dependabot are left alone and listed in the daily report.

`on-hold` and the founder's `ready` keep their current rules: agents never set or remove
`on-hold`, and the `<!-- orchestrator-ready -->` marker still tells an orchestrator `ready` from
the founder's, because label events are not readable in cloud sessions.

### The autopilot run

A scheduled cloud task fires about every 4 hours (`create_new_session_on_fire`, the session's
environment with `home-platform`). Its prompt starts `/orchestrate` as an **unattended** run and
allows pushes to `claude/<issue>-<slug>` branches. Changes to the orchestrate skill:

**0. Stop and lock (new, first).**

- Read the "Autopilot" issue. With `autopilot-stop` on it: end the run at once with a one-line
  report.
- Check the stop label again before every subagent dispatch, before every push and before every
  merge. Once it appears: finish nothing more, merge nothing; open PRs stay as drafts. A stop never
  leaves a branch half-pushed by the orchestrator itself; a subagent that is mid-task may finish
  its own push, and that PR stays a draft.
- Only one run at a time. The run takes a lock on the "Autopilot" issue before it changes
  anything and releases it at the end; a lock older than 6 hours counts as stale (_builder's call_
  how – label plus a comment with the start time is one way).

**1. Plan (new, see "Planning").** Only when the current milestone runs low on work.

**2. Tend open PRs** – Phase 1 as today. Changes:

- Founder paths for unattended runs now mean the gate's founder groups for the current phase.
  Data-critical paths are no longer founder paths before the release.
- A comment by the founder's account answers a `needs-decision` question (see "Founder decisions
  and trust").

**3. Merge (new).** After step 11 of Phase 2, and for every PR found ready in Phase 1, the run
merges a PR when all of this holds:

- it is not gated to the founder in the current phase (paths, ADR content check, deviations
  above) and its linked issue is not `on-hold`;
- CI `check`, `guardrails` and `adr-approval` are green on the head it merges;
- the reviews of step 6 ran on that head, with no open must-fix finding and no `needs-decision`;
- the `security-reviewer` reviewed that head and reported **no security finding at any severity**
  (see "Security gate");
- no unresolved review thread, no unanswered question to the founder in "Offene Fragen" or in the
  pre-review comment;
- it is not a Dependabot PR. A draft no longer holds a PR: cloud sessions cannot see who
  converted a PR to draft, so the founder holds a PR with `on-hold` on the PR or its issue. The
  run marks a PR ready directly before it merges it;
- it comes from this repository, targets `main`, and is squash-merged; the branch is deleted
  afterwards.

After a new push to a PR, the reviews it needs run again on the new head before a merge (which
reviews per kind of change: _builder's call_, at least `pr-reviewer` and `security-reviewer`, plus
`architect` by the existing path rules).

### Security gate

Decision 11: no security findings in the app, and a security check before every merge.

- **Every PR** gets a `security-reviewer` review on the head that is merged – not only PRs on the
  paths step 6 lists today. A new push means a new security review.
- **Every finding blocks**, at every severity (critical, high, medium, low). The PR goes back to
  the `implementer` in fix mode, then to the `security-reviewer` again. Agents never waive,
  downgrade or defer a security finding. After two rounds without a clean result the PR gets
  `needs-decision` and goes to the founder.
- **Finding versus suggestion.** A finding is a concrete flaw: something an attacker, another
  app, a lost device or a careless share could exploit, or a broken privacy promise (data
  leaving the device without an ADR, user data in logs, missing purpose strings). A hardening
  idea without a concrete flaw is a suggestion: it goes into the pre-review comment and does not
  block. The `security-reviewer` agent file gets this distinction and labels every item as one
  or the other.
- **Known vulnerabilities in dependencies.** The `security-reviewer` runs `pnpm audit` on every
  PR. A known vulnerability in a production dependency of the app (not in dev tools such as test
  runners) is a finding. If the PR introduced it, it blocks that PR. If it was already on `main`,
  it does not block unrelated PRs – otherwise one new advisory would freeze the team – but it
  becomes a `security` issue that goes first, ahead of everything except the founder's `ready`
  (_my call_).
- **Existing code.** The code merged so far was reviewed by path only. The project manager
  creates one issue for a full `security-reviewer` audit of the current codebase; its findings
  become `security` issues that go first (_my call_).
- **Not part of this:** paid GitHub features (code scanning, secret scanning for private
  repositories). The `security-reviewer`'s `run_secret_scanning` tool and the existing
  `guardrails` secret check stay.
- **Cost:** one Opus review per PR and push, on top of today's reviews.

A PR gated to the founder is marked ready for review as today and listed in the reports under
"Wartet auf dich".

**4. Start new work** – Phase 2 as today. Changes:

- Unattended runs set `ready` themselves (step 0 of Phase 2); the marker comment stays.
- Order: the founder's `ready` first, then open `security` issues, then the existing milestone
  order.
- Agents set milestones on issues, following the spec's milestone list. An issue that does not
  fit one milestone clearly is a `needs-decision` question, not a guess.
- Issues that need a founder path (agent-rule changes) are never started unattended; they are
  listed once in the daily report as "braucht eine Live-Session".

**5. Run report** – the existing report, posted as a comment on the "Autopilot" issue, plus a
line "Merged". It is the input for the daily report, not something the founder must read.

### Planning: project manager and architect

A new skill (`.claude/skills/plan-milestone/`, name is the builder's call) that the orchestrator
runs in step 1.

- **When:** fewer than 3 issues of the current milestone are startable (open, not `blocked`,
  `needs-decision` or `on-hold`, no open PR), and the current or next milestone still has spec
  scope without issues. Plans at most the current and the next milestone (_my call_: issues for
  the whole roadmap would go stale).
- **How:**
  1. The `project-manager` reads the spec section and the milestone list and drafts the issue
     cut: one small PR per issue, with `## Ziel`, `## Umfang`, `## Akzeptanzkriterien`,
     `## Referenzen` and `Depends on #N` lines – as its agent file already describes.
  2. The `architect` reviews the cut: order and dependencies, which issues need an ADR first,
     data-integrity risks, expand → migrate → contract splits.
  3. The `project-manager` folds the review in and creates the issues with milestone, labels
     `priority:*` and `size:*` (see "Project board"), and the feature epic as parent (one epic per
     spec feature F1–F11 and per cross-cutting block, for example "F1 Properties and rooms"). One
     planning issue per milestone (for example "M2 – Planung") holds the PM's draft and the
     architect's review as comments, so the exchange is traceable.
  4. Questions only the founder can answer become `needs-decision` on the planning issue.
- **Milestones on GitHub:** agents cannot create or edit milestones. The project manager proposes
  every missing milestone with exactly the spec's name (for example "M2 – Properties and photos")
  and a target date – derived from the spec's gates (beta April 2027 since #195) and the team's pace – on the
  planning issue as `needs-decision`. Target dates are plan, so the founder creates the milestone
  with its date. Changing a milestone's scope or date is a deviation.
- **Milestone end:** when all issues of a milestone are closed, the project manager opens one
  issue for the founder's iPhone acceptance (like #115) and says in the report that the milestone
  can be closed – closing it is the founder's click. The team moves on.
  The founder's findings come back as issues with the founder's `ready`, which go first.

### Merging in cloud sessions

Today `.claude/settings.json` denies `mcp__github__merge_pull_request` and the merge guard refuses
every MCP merge. Changes:

- `settings.json`: remove the deny for `mcp__github__merge_pull_request`;
  `mcp__github__enable_pr_auto_merge` stays denied.
- Merge guard: allow `merge_pull_request` only when
  - the call comes from the main session (no `agent_id`);
  - owner and repository are the main checkout's `origin` (`nordbriselabs/home-platform`);
  - the merge method is squash;
  - the PR's files – fetched with git into the guard's own refs (`refs/merge-guard/…`) and listed
    against `main` – are not empty and contain no founder path of the current phase, and the ADR
    content check passes;
  - `.claude/` and `scripts/guard/` in the main checkout match `main`;
  - if the MCP tool accepts an expected head SHA, it is required and must match the fetched head
    (the builder checks the tool's schema; without one, the ruleset's required checks and code
    owner rule cover a push that lands between the check and the merge).
- The `gh pr merge` path for local sessions stays as it is.
- Tests in `scripts/guard/` for each allow and deny case, both phases.

### Daily report

A second scheduled cloud task, every morning (around 06:45 Europe/Berlin – _builder's call_ for
the exact minute), fresh session, push notification on. It reads GitHub and the run reports of the
last 24 hours, posts the report as a comment on the "Autopilot" issue, and ends with the same text
so the push carries it. German, at most one phone screen:

```
Autopilot – Sa 29.11.
Gemergt (7): #180 Staging-Kopie migrieren · #181 R7 device_local · #183 Backup-Archiv … +4
M1 Daten: 31 von 38 Issues erledigt · Ziel 20.12. · voraussichtlich 17.12. · nächstes: Backup-Service
Sicherheit: keine offenen Befunde
Wartet auf dich (2): #139 TypeScript 7 (Dependabot) · #111 Events-Regeln (Frage)
Braucht eine Live-Session (1): #118 Guard-Prüfung Gründer-Pfade
Probleme: keine
```

- Every item links to GitHub.
- Lines with nothing to say are left out, except "Sicherheit" and "Wartet auf dich" (they say
  "keine offenen Befunde" and "nichts"). "Sicherheit" counts open `security` issues and PRs held
  by a security finding.
- While `autopilot-stop` is set, the report says so in its first line and still reports.
- If no run happened in 24 hours, the report says that under "Probleme".
- The milestone line shows the milestone's target date and a forecast: open issues in the
  milestone divided by issues closed per day over the last 14 days, from today. With fewer than
  5 closed issues in that window, it says "zu wenig Daten" instead of a date. A forecast later
  than the target date is marked "verspätet".
- If the project sync job failed in the last 24 hours, the report says so under "Probleme".

### Project board

Decision 12. The board is GitHub Project #1 "home-platform" of `nordbriselabs`
(<https://github.com/orgs/nordbriselabs/projects/1>). Since cloud agents cannot write to projects,
**agents never write to the board**. They keep the plan in issues – milestone, epic parent,
labels, linked PRs – and a sync job mirrors that state into the board. The board is a view of
GitHub's state and is right even when an agent forgets something.

**Planning data in issues (the project manager keeps it):**

- every issue has a milestone, a feature epic as parent, and one label each of `priority:high`,
  `priority:medium`, `priority:low` and `size:S`, `size:M`, `size:L` (S: under half a day of
  agent work, M: one PR of normal size, L: needs a split – an L issue is not started, the project
  manager splits it);
- epics: one parent issue per spec feature (F1–F11) and per cross-cutting block (data layer,
  backup, agent team), with its sub-issues; GitHub shows their progress on the board;
- milestones carry the target dates the founder set.

**The sync job** (GitHub Actions workflow plus a small Node script, no dependencies):

- runs on issue and pull-request events and once an hour, and can be started by hand;
- adds every issue of `home-platform` to the board and archives issues closed as not planned or
  duplicate; pull requests are not board items, they show through their issue;
- sets these fields per issue, derived only from GitHub state (first match wins for Status):

| Field             | Value                                                                                                                                                                                                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status            | `Done` – closed as completed · `Angehalten` – `on-hold` · `Wartet auf dich` – `needs-decision`, or an open non-draft PR that closes it (founder-gated) · `Blockiert` – `blocked` · `In Arbeit` – an open draft PR that closes it · `Bereit` – `ready` · `Backlog` – everything else |
| Priorität         | `Hoch` / `Mittel` / `Niedrig` from `priority:*`; empty without the label                                                                                                                                                                                                            |
| Größe             | `S` / `M` / `L` from `size:*`                                                                                                                                                                                                                                                       |
| Start             | creation date of the first PR that closes the issue                                                                                                                                                                                                                                 |
| Ziel              | the milestone's due date                                                                                                                                                                                                                                                            |
| Ende              | the date the issue was closed                                                                                                                                                                                                                                                       |
| Meilenstein, Epic | GitHub's built-in fields "Milestone" and "Parent issue" – not written by the job                                                                                                                                                                                                    |

- it is the only writer of these fields; GitHub's built-in project workflows that set Status are
  turned off, so nothing fights the job;
- it fails loudly (red workflow run) when a field or option it needs is missing, and never deletes
  anything but archives as stated;
- **security:** it runs only code from `main` – `pull_request_target` and `issues` events, no
  checkout of a PR's code – with read-only `GITHUB_TOKEN` permissions and one secret
  `PROJECT_TOKEN`: a fine-grained token of `nordbrise-agent` with organisation permission
  "Projects: read and write" and read access to `home-platform` issues and pull requests, nothing
  else. The founder creates it (the bot's GitHub settings, logged in as the bot) and stores it as
  an Actions secret. The workflow and the script are founder paths (`.github/`,
  `scripts/project-sync/`).

**Views** (the founder sets them up once; GitHub has no API for views):

- **Roadmap** – roadmap layout, dates Start → Ziel, grouped by Meilenstein, milestone markers;
  the plan over time, and how the actual dates (Ende) compare;
- **Board** – grouped by Status; the current state;
- **Plan** – table grouped by Meilenstein, then Epic, sorted by Priorität;
- **Wartet auf dich** – filtered to Status `Wartet auf dich`.

The daily report links to the board.

### Stop and talking to the project manager

- A pinned issue "Autopilot" holds the stop label, the lock and the reports. Agents create it and
  the labels `autopilot-stop` (and a lock label if used) once.
- **Stop:** the founder opens a Claude session on `home-platform` (phone or desktop) and says
  "Stopp" in plain words – or sets `autopilot-stop` in the GitHub app. The session sets the label,
  confirms, and reports what is in flight. The founder can also pause the scheduled tasks in
  claude.ai as a hard stop.
- **Weiter:** the founder says so in a session, or removes the label.
- **Talking to the project manager:** in that session, the main session answers as the project
  manager – it reads the GitHub state and the latest reports, explains, and carries out what the
  founder decides (see "Founder decisions and trust"). A small skill holds this procedure
  (`/autopilot` with stop, weiter, status – name and form are the builder's call); plain words
  must work without the command.
- Being stopped never discards work: branches, drafts and issues stay as they are.

### Changes to existing rules and docs

All of these are founder paths, so every PR below is merged by the founder in a live session.

- `CLAUDE.md`: "Where agents run" (autopilot only in the cloud), "Questions and decisions for the
  founder" (founder comments by account), "Work states and the orchestrator" (unattended runs set
  `ready`, agents set milestones from the spec, stop label), "Guardrails" (phases, cloud merge).
- `.claude/skills/orchestrate/SKILL.md`: stop and lock, planning step, merge step, unattended
  `ready`, founder paths per phase, "Merged" in the report.
- `.claude/agents/project-manager.md`: create issues from the plan with milestone, epic,
  `priority:*` and `size:*`; propose milestones with target dates; the daily report; "Board
  hygiene" replaced by keeping issue data complete – the sync job writes the board.
- `.github/workflows/project-sync.yml`, `scripts/project-sync/` (script and tests), root
  `package.json` test script; labels `priority:*` and `size:*`.
- `.claude/agents/architect.md`: reviewing an issue cut; the `Founder gate` line on every new ADR.
- `.claude/agents/security-reviewer.md`: runs on every PR; finding versus suggestion; every
  finding blocks; `pnpm audit` rule for production dependencies.
- `.claude/agents/pr-reviewer.md`: checks the ADR's `Founder gate` classification.
- `docs/adr/0000-template.md`: the `Founder gate` header line.
- New skills: planning, autopilot (stop / weiter / status).
- `.claude/settings.json`, `.claude/hooks/merge-guard.mjs`, `scripts/guard/merge-rules.mjs` and
  tests: cloud merge, phases, quality-gate paths, `package.json` `scripts`/`jest` content check,
  ADR classification check; the local bot identity for `gh`.
- `.github/CODEOWNERS`: founder for agent-rule, quality-gate, app-identity and plan paths.
- Label `security` for security issues that go first.
- `docs/agent-team.md`: all of the above, the identities, the ruleset, the corrected branch
  protection statement, "Your routine" rewritten for the new founder job.
- Existing issues: #89 is replaced by the `CODEOWNERS` part (bot and ruleset are done); #91 is
  replaced by the merge step; #71 is closed as done once both are merged. #117 is mostly covered
  by "Founder decisions and trust". #118 (a tested founder-path check) is partly covered by the
  phase-aware `isFounderPath`.

### Suggested order of PRs (_builder's call_ to refine)

1. `CODEOWNERS` and the identity and ruleset section in `docs/agent-team.md`. Then test the code
   owner rule with a bot PR that changes a `CLAUDE.md` (merge blocked until the founder approves).
2. Local bot identity for `gh` in this repository's Claude Code sessions.
3. Merge guard: phases, cloud MCP merge, quality-gate paths, `package.json` content check, ADR
   classification check, tests; `settings.json`; the ADR template line.
4. Security gate: `security-reviewer` and `pr-reviewer` changes, the `security` label, the audit
   issue for the existing code.
5. Orchestrate: stop and lock, merge step with the security condition, unattended `ready`,
   milestones, founder-decision rules and cut-off; `CLAUDE.md`.
6. Planning skill, project-manager and architect changes.
7. Daily report and the autopilot skill; the "Autopilot" issue and labels.
8. Project board: sync job, workflow, labels, the founder's token and views; epics for the
   existing issues.
9. Not a PR: create the two scheduled tasks in a live session, with the founder's go.

Nothing merges autonomously before PRs 1–5 are merged.

## Risks

- **The architect is the only data-integrity gate before the beta.** Accepted by the founder
  (variant C). A bad migration merged before the beta costs a fixing migration, not user data,
  because no one but the founder has the app yet.
- **Security reviews are judgement, not proof.** Every PR is reviewed and every finding blocks,
  but a reviewer can miss a flaw. The audit of the existing code and the per-PR `pnpm audit` add
  breadth; a deterministic scanner would need a paid GitHub feature or a new CI job (a founder
  path) and is not part of this design.
- **Agents still share the founder's claude.ai account.** Anyone who controls a cloud session of
  that account acts as the bot; the ruleset and `CODEOWNERS` limit what the bot can merge.
- **Code owner review with 0 required approvals** is not verified yet (GitHub docs were not
  reachable from the session). PR 1's test settles it before anything merges.
- **Usage limits:** six runs a day with several Opus subagents each may hit the subscription's
  limits; the daily report shows when runs did not happen.
- **Long runs overlapping:** handled by the lock; a stale lock must not stop the team for long.
- **The project token** is a stored secret with write access to projects. It is limited to
  projects and read access to one repository, used only by code from `main`, and expires; the
  founder renews it (the daily report warns when the sync job fails).

## Left to the builder

- Wording and structure of the skills, the agent changes and the report.
- How the lock works, the exact cron minutes, how the phase constant and the ADR content check are
  implemented and tested.
- Which reviews re-run per kind of push.
- The final cut of PRs.

## Calls I made (for the founder to check)

- App identity files (`app.json`, `app.config.*`, `eas.json`) stay with the founder in both
  phases.
- Quality-gate files (coverage thresholds, TypeScript and Prettier config, test scripts) go to the
  founder, so the team cannot loosen its own gates.
- Every change to `docs/specs/` counts as a plan change and goes to the founder.
- An ADR goes to the founder only when the architect marks it `Founder gate: yes` (it supersedes
  or reverses a decision, departs from the spec, or adds an unplanned runtime dependency); ADRs
  that only fill in detail stay with the team before the beta.
- "Weighty" dependency = a new runtime dependency that neither the spec's tech stack nor an ADR
  the founder merged names.
- Local Claude Code sessions in this repository act as `nordbrise-agent` too; you log the bot in
  once locally, only if you run agents on your machine.
- Your GitHub comments count as decisions from 2026-11-28 on, and never one with a Claude Code
  footer; older open questions need a fresh answer from you.
- A draft no longer holds a PR; you hold one with `on-hold`.
- Agents never write to the board; a sync job mirrors GitHub's state into it. Priority and size
  are labels the project manager sets; an `L` issue is split before it starts.
- You create milestones with their target dates; the project manager proposes them.
- The autopilot tends only the bot's PRs; yours and Dependabot's are left alone.
- A security finding is a concrete flaw; hardening ideas without a flaw do not block.
- A known vulnerability already on `main` does not block unrelated PRs; it becomes a `security`
  issue that goes first.
- One full security audit of the existing code, findings go first.
- Planning covers at most the current and the next milestone.
- Each milestone gets one planning issue that holds the PM's draft and the architect's review.
- Dependabot stays with the founder, unchanged (#141).
- After two fix rounds a stuck PR still goes to `needs-decision`, as today.
