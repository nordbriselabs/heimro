# How the agent team works

A guide for the founder: who does what, how work flows from an issue to a merged pull request,
where you come in, and what to do when something is stuck.

The binding rules live in `CLAUDE.md`, `.claude/agents/`, `.claude/skills/orchestrate/`,
`.claude/skills/plan-milestone/`, `.claude/skills/autopilot/` and `.claude/settings.json`. This page
explains them. If you change one of those, update this page in the same pull request.

## Your job in one picture

You steer and keep five topics (your decision in a live session, 2026-12-12; ADR-0033 "Reduce
founder gates to five topics"):

1. **Money and accounts** – costs, external services, SDKs, accounts.
2. **Privacy** – user data leaves the device, new network traffic, where user data is stored.
3. **Scope of the app** – adding, dropping or narrowing features, moving scope between milestones
   or versions, contradicting a scope section of the spec.
4. **The team's rules** – `CLAUDE.md`, `.claude/`, `scripts/guard/`, `scripts/project-sync/`,
   `.github/`, `.mcp.json`, `.npmrc`, `pnpm-workspace.yaml`, `patches/`, the top-level keys of a
   `package.json` other than the dependencies and the version, license files (`LICENSE`,
   `LICENCE`, with any extension, at any depth), `CONTRIBUTING.md`, the app identity
   (`apps/heimro/app.json`, `app.config.*`, `eas.json`) and the store listings (ADR-0033,
   point 1).
5. **Acceptance** on your device at the end of a milestone.

Outside these topics the team does not ask: it decides and lists its assumptions under "Getroffene
Annahmen" in the PR (and in its start comment on the issue). You veto with `on-hold` or a comment.
Everything between "this issue is next" and "this PR is merged" runs without you – except the PRs
the [founder gate](#the-founder-gate) leaves to you.

```mermaid
flowchart LR
  F(["Founder"])
  SCH(["Schedule<br/>about every 4 h"])
  GH[("GitHub<br/>issues · PRs · labels")]
  O["orchestrate skill<br/>(tech lead)"]
  subgraph Team["Agent team"]
    SW["spec-writer"]
    AR["architect"]
    IM["implementer"]
    TE["test-engineer"]
    BD["brand-designer"]
    RV["pr-reviewer"]
    SR["security-reviewer"]
    PM["project-manager"]
  end
  CI{{"CI<br/>check · guardrails · adr-approval"}}

  F -- "sets on-hold · may pull forward with ready<br/>answers needs-decision · merges what waits for you<br/>stops with autopilot-stop" --> GH
  F -- "starts /orchestrate live" --> O
  SCH -- "autopilot run (cloud, unattended)" --> O
  O -- "reads and writes state<br/>sets ready · merges clean PRs<br/>marks your PRs ready" --> GH
  O --> SW & AR & IM & RV & SR
  PM -- "grooms issues (a sync job mirrors them to the board)" --> GH
  IM -- "branches · commits · draft PRs" --> GH
  GH --> CI
```

### What only you do

This is the complete list – everything else runs through the team.

- **Hold an issue or a PR with `on-hold`.** That is how you steer what comes next. The
  orchestrator sets `ready` itself (see [Issue states](#issue-states)); it never sets `ready` on an
  issue with `on-hold`, never starts it, and leaves its PR alone – it never merges it. `on-hold`
  on a PR holds that PR. A draft does not hold a PR (see [Draft and ready](#draft-and-ready)).
  Removing `ready` does not hold an issue – the next run sets it again. Closing a team PR stops
  its issue too; reopen the PR to restart it. Add `ready` yourself to pull an issue forward: your
  `ready` goes first. Create the label `on-hold` once; without it the orchestrator sets no `ready`
  and merges nothing.
- **Milestones are the team's.** Since your decision of 2026-11-29 the team keeps the milestones
  ([`plan-milestone`](../.claude/skills/plan-milestone/SKILL.md) → "Milestones"):
  - It creates them and renames them by scope to match the spec's milestone list.
  - It sets target dates, and moves them when the forecast slips.
  - It gives an open issue without a milestone the one of its linked spec section.
  - It closes a finished milestone once you have closed its acceptance issue. A milestone that
    has no issues yet stays open.

  Every change shows in the run report under "Planung". A date you name yourself – as a comment,
  for example on the planning issue, or set by hand on GitHub – stays as you set it. Moving an
  issue that already has a milestone, and every change of milestone scope or order, still comes
  to you as a question. Agents never delete a milestone. To correct a change, set the milestone
  back by hand and say why in a comment; `on-hold` on an issue keeps triage away from it.

- **Create the planning labels.** Agents do not create labels. Create
  the labels `priority:high`, `priority:medium`, `priority:low`, `size:S`, `size:M` and `size:L`
  once (after the board sync is set up), and the label `idea` for
  [ideas](#submitting-ideas); until they exist, planned issues come without them and
  the run report lists that under "Probleme". When all other issues of a milestone are closed,
  the report says "Meilenstein … wartet auf deine Abnahme", and the acceptance issue for your
  iPhone test is open; once you close it, the next run closes the milestone.
- **Stop the team** with the label `autopilot-stop` on the pinned issue `Autopilot`: a run ends
  at once, or mid-run finishes nothing more and merges nothing; branches, drafts and issues stay
  as they are. Remove the label to go on. Pausing the scheduled tasks in claude.ai is the hard
  stop.
- **Answer `needs-decision` questions** as yourself, in the thread, and remove the label. They
  come only on your five topics, or when the team cannot rule out data loss. Only your own
  answers count (see [Questions and decisions](#questions-and-decisions)). An ADR with an open
  `needs-decision` question waits for your answer – the architect does not decide it before.
- **Merge what waits for you.** In cloud runs the orchestrator merges every clean team PR that the
  [founder gate](#the-founder-gate) does not leave to you
  ([#91](https://github.com/nordbriselabs/home-platform/issues/91)); local runs never merge. It
  marks the others ready and lists them in its run report under "Wartet auf dich": founder paths,
  a scope change in a spec, an ADR whose `Founder gate` line is not `no` (a founder topic) or
  that deletes an ADR or edits one decided on `main`, a deviation from the plan that your answer
  kept, a request of yours to wait, and from the beta on the data-critical paths (migrations and
  the backup code) and every ADR the architect marks `Founder gate: yes – data-critical (beta)`
  because it changes the schema, a migration, the backup format or the spec's "Data model". A PR
  is ready for your merge when it is no longer a draft (see
  [Draft and ready](#draft-and-ready)). Dependabot updates the team takes over (see
  [Dependency updates](#dependency-updates)).
- **Approve and merge PRs that touch code-owned paths.** `.github/CODEOWNERS` lists them (agent
  rules, license files, `CONTRIBUTING.md`, app identity, plan). GitHub requires your code owner review for them, and
  the ruleset on `main` blocks the merge without it (see
  [Identities and the ruleset](#identities-and-the-ruleset)).
- **Mark an older ADR** `Superseded by ADR-NNNN` or "amended by ADR-NNNN" when a new ADR replaces
  or amends it. Agents never edit an ADR that is decided on `main`; the run report lists these
  edits under "Deine ADR-Änderungen".
- **Approve the permission prompts** for edits to guardrail files, agent definitions and skills –
  only if you asked for exactly that change.

The `architect` decides ADRs after review; the team merges the ADRs outside your five topics, in
every phase, and you merge the rest (see [Approving an ADR](#approving-an-adr)). Agents never
approve, push to `main` or edit an ADR that is decided on `main`, and only the orchestrator merges,
in its merge step – settings, hooks, CI and the ruleset enforce this (see
[Guardrails](#guardrails)), but for ADRs only within
[the limits of the ADR guard](#limits-of-the-adr-guard), and for merges and pushes only within
[the limits of the merge guard](#limits-of-the-merge-guard).

## The quality bar

| What                         | What it means                                                                                                    | Written down in                                          | Checked by                                    |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------- |
| **Data integrity – prio A+** | No data loss, nothing half-written; stored data, backup format and `home-core` API stay compatible with old data | `CLAUDE.md` → Priorities, `packages/home-core/CLAUDE.md` | `architect` (compatibility review), reviewers |
| **Ease of use**              | Few steps, plain German, no dead ends, forgiving, accessible                                                     | `pr-reviewer` (main focus)                               | `pr-reviewer`                                 |
| **Helpful error messages**   | Every error says what happened, what was wrong and how to fix it, ideally with a button                          | `apps/heimro/CLAUDE.md` → Error messages                 | `pr-reviewer`, `test-engineer`                |
| **Maintainable code**        | Clean code, GoF patterns only where they solve a real problem                                                    | `implementer` → Code quality                             | `pr-reviewer`                                 |
| **Tests**                    | ≥ 80 % line and branch coverage per touched file, failure and rollback paths of data-writing code tested         | `CLAUDE.md`, `implementer`, `test-engineer`              | CI `check`, `pr-reviewer` (numbers in the PR) |
| **Security**                 | No open security finding at any severity; except a dependency advisory already on `main` (own `security` issue)  | `CLAUDE.md` → Security, `security-reviewer`              | `security-reviewer` outside tier `docs`       |

In `packages/home-core`, CI enforces coverage: `check` fails if any file in `src/` is below 80 %
(lines, branches, functions, statements). `apps/heimro` has no coverage setup yet – there the
implementer measures it and puts the numbers into the PR.

## Your routine

Every morning, a few minutes, in this order:

1. **Read the daily report.** At about 06:45 a scheduled cloud task posts it as a comment on the
   pinned issue [`Autopilot`](https://github.com/nordbriselabs/heimro/issues?q=is%3Aopen+Autopilot+in%3Atitle)
   and your phone gets the same text: what was merged, how the milestone stands (target date and
   forecast), security findings, what waits for you, problems. It is one screen. A first line
   `Angehalten` means the team is stopped. A line under "Probleme" about a missing run or the
   board sync is the thing to look at first. In a session, say "Status" to get the same report
   on demand, without posting it.
2. **Answer "Wartet auf dich".** Every item is a link:
   - A PR that is ready for review: read the pre-review comment (the reviewers' verdict, why it
     waits for you), comment if something is off, and merge if it is good.
   - "Annahmen": what the team decided on its own, by link. If you disagree, set `on-hold` or
     comment in that thread.
   - A `needs-decision` question: answer as yourself in the thread – a comment with `[Claude Code]`
     link text, as agent footers have, does not count, and neither does one you edit afterwards
     (see [Questions and decisions](#questions-and-decisions)) – and remove the label, or leave
     that to the next run. The first report lists the questions from before 2026-11-28 as needing
     a fresh answer.
   - A PR listed as "Merge abgelehnt": the reason is next to it. Comment on the PR to have the
     team try again, or merge it yourself. A refusal because a check could not run is retried once
     on its own.
   - "Offene Wartewünsche": your requests to wait that still hold a PR, by link. Answer in that
     thread when the PR may go on.
   - An ADR the architect decided: read it before merging (see
     [Approving an ADR](#approving-an-adr)). An ADR the team merged itself is in the run report;
     if you disagree, ask for a new, superseding ADR. Make the status edits the run report lists
     under "Deine ADR-Änderungen".
3. **Hold with `on-hold`.** Add `on-hold` to an issue or a PR you do not want worked on or merged
   now, and remove it when you do. A draft does not hold a PR: cloud sessions cannot see who
   converted a PR to draft, so the team tends and merges drafts too. Add `ready` yourself to pull
   an issue forward – it starts before the others. The orchestrator otherwise sets `ready` by its
   own rules and lists it in its run report under "`ready` gesetzt".
4. **Stop with "Stopp".** Open a Claude session on `heimro` (phone or desktop) and say
   "Stopp". The [`autopilot`](../.claude/skills/autopilot/SKILL.md) skill sets `autopilot-stop`
   on the `Autopilot` issue, confirms and lists what is in flight. "Weiter" removes the label.
   You can also set or remove the label yourself in the GitHub app. A stopped team finishes
   nothing more and merges nothing, and loses nothing: branches, drafts and issues stay as they
   are. Pausing the scheduled tasks in claude.ai is the hard stop.
5. **Merge what is gated to you.** Open the
   [pull requests that are ready for review](https://github.com/nordbriselabs/heimro/pulls?q=is%3Apr+is%3Aopen+draft%3Afalse):
   cloud runs merge the team's other PRs, so what is ready is yours – your five topics, plus
   migrations and the backup code from the beta on (see [The founder gate](#the-founder-gate)).

Anything else – "was steht an?", "warum wartet #139?", "stell #120 zurück" – you say in the same
session: the main session answers as the project manager from GitHub and the latest reports, and
acts on your decisions right away. What later runs must rely on does not stay in the chat: put
it as a comment under your own account on the issue or PR, or as a change you merge (a plan
change is a spec PR, which you merge).

For a live run: in a fresh Claude Code session in the repo, `/orchestrate plan` shows what would
happen, then `/orchestrate`.

There is **no WIP limit** (your decision in a live session, 2026-12-07, which replaces the limit
of 5 from 2026-12-03): open PRs never stop new work. A run tends the open PRs first and then
starts at most 5 new issues. With many PRs open at once, the `pr-maintainer` keeps them
mergeable: it merges `main` into a PR branch and resolves mechanical conflicts (the ADR table,
the lockfile, imports); a content conflict goes back to the `implementer`.

## The flow from issue to merge

```mermaid
sequenceDiagram
  actor F as Founder
  participant GH as GitHub
  participant O as orchestrate
  participant I as implementer
  participant R as pr-reviewer
  participant CI as CI

  F->>O: /orchestrate (or the schedule starts it)
  O->>GH: check the stop label, take the lock
  O->>GH: read issues, PRs, labels, checks
  O->>GH: set ready on the next issues (skips on-hold)
  O->>I: implement the issue
  I->>GH: branch, commits, draft PR with Closes link
  GH->>CI: check, guardrails, adr-approval
  O->>R: review the PR
  R-->>O: verdict and findings
  opt must-fix findings (at most 2 rounds)
    O->>I: fix the findings
    I->>GH: new commits
    O->>R: review again
  end
  O->>GH: pre-review comment on the PR
  alt cloud run, not gated to the founder
    O->>GH: CI green, mark the PR ready and squash-merge it
  else gated to the founder, or a local run
    O->>GH: CI green, mark the PR ready for review
    F->>GH: review and merge
  end
  O->>GH: run report on the Autopilot issue, release the lock
```

## One orchestrator run

`/orchestrate` first checks the stop label and takes the lock, then finishes the team's open
work, merges what is clean and not gated to you (cloud runs only), and starts new work while
fewer than 5 PRs are open, drafts included (at most 5 new issues per run).

```mermaid
flowchart TD
  S(["/orchestrate"]) --> STOP{"autopilot-stop set<br/>or lock held?"}
  STOP -- "yes" --> QUIT(["end at once"])
  STOP -- "no" --> G["take the lock,<br/>gather state from GitHub"]
  G --> T{"Team PRs<br/>to tend?"}
  T -- "merge conflict" --> M["merge main into the branch"]
  T -- "red CI or your review comments" --> FX["back to draft, implementer fixes"]
  T -- "Proposed ADR, reviews clean" --> AD["architect decides the ADR"]
  T -- "clean, not yet reviewed in this run" --> RV
  T -- "on-hold, needs-decision, stuck after 2 fix rounds,<br/>or ready and waiting for you" --> W["leave it"]
  M --> RV
  FX --> RV
  AD --> PRC
  W --> PL
  T -- "nothing to tend" --> PL["whatever the WIP is: plan the milestone if it runs low<br/>(project-manager drafts, architect reviews)<br/>and remove blocked once dependencies are closed<br/>keep milestones: titles, dates, triage, close"]
  PL --> WIP{"fewer than 5 issues<br/>started in this run?"}
  WIP -- "no" --> REP(["run report on the Autopilot issue,<br/>release the lock"])
  WIP -- "yes" --> SR["set ready on the next issues<br/>security first, then milestone and critical path"] --> IDEA{"your idea waiting,<br/>no idea PR open?"}
  IDEA -- "no" --> C{"Next ready issue?"}
  IDEA -- "yes" --> SPI["after your ready and security issues:<br/>spec-writer opens a spec PR from the idea<br/>reviewed like any PR, waits for your merge"] --> WIP
  C -- "none" --> REP
  C -- "yes" --> DOR{"Definition of<br/>Ready met?"}
  DOR -- "dependency open" --> B["add blocked"] --> C
  DOR -- "a deviation on<br/>one of your five topics" --> ND["add needs-decision<br/>with a question"] --> C
  DOR -- "yes" --> D{"Spec or design<br/>needed first?"}
  D -- "spec gap" --> SPW["spec-writer opens a draft docs PR,<br/>reviewed like any PR<br/>issue becomes blocked"] --> C
  D -- "a choice that needs an ADR<br/>or a plan" --> ARC["architect: plan or ADR"]
  ARC -- "ADR gated to you or for a new runtime dependency:<br/>own ADR PR, issue blocked until merged" --> C
  ARC -- "plan, or an ADR with Founder gate no<br/>in the same branch" --> IMP
  D -- "no" --> IMP["implementer opens a draft PR"]
  IMP --> RV["reviews by tier, in parallel:<br/>pr-reviewer<br/>+ security-reviewer (not tier docs)<br/>+ architect by path"]
  RV -- "must fix, round 1 or 2" --> FIX["implementer fixes"] --> RV
  RV -- "still open after 2 rounds" --> ND2["PR stays a draft, marked stuck<br/>until its head changes or you comment"] --> WIP
  RV -- "clean" --> PRC["architect decides any ADR,<br/>pre-review comment, wait for CI"]
  PRC --> GATE{"gated to the founder,<br/>or a local run?"}
  GATE -- "yes" --> RDY["mark ready,<br/>waits for your merge"] --> WIP
  GATE -- "no" --> MRG["mark ready,<br/>squash-merge at once"] --> WIP
```

`/orchestrate #13` works on one issue only. `/orchestrate plan` gathers the state and reports
what it would do without changing anything – use it whenever you are unsure.

**Stop and lock.** Both live on the pinned issue `Autopilot`. With `autopilot-stop` set, a run
ends at once and changes nothing. If the label appears while a run works, it dispatches, pushes
and merges nothing more, posts its report and ends; drafts stay drafts, nothing is discarded. The
lock – the label `autopilot-running` plus a comment by `nordbrise-agent` whose first line is
`<!-- autopilot-lock -->` and whose second line is the start time – keeps runs apart: a run that
finds a lock younger than 6 hours ends at once; an older lock counts as stale and is taken over,
and the report says so under "Probleme". A run holds the lock while the newest lock comment is
its own and the label is set; it checks that before every subagent dispatch, push and merge and
before it releases the lock, and if another run has taken over, it ends without touching the
lock. Every run posts its report as a comment on that
issue, then releases its own lock: it removes the label and comments `Lauf beendet`. Without the
issue or its labels an unattended run does not start; a live run goes on, but merges nothing.

**The merge step.** Only cloud runs merge; a local run marks a clean PR ready for your merge
instead. The orchestrator merges a team PR – authored by `nordbrise-agent` – only when the
[founder gate](#the-founder-gate) does not leave it to you, no deviation is open (the dependency
check runs again on the head it merges), neither the PR nor the issue it closes has
`needs-decision` or `blocked`, neither the PR nor any linked issue – the one it closes and every
one it blocks, behind a spec or ADR PR – has `on-hold`, it comes from this repository and targets
`main`, the reviews (the
`security-reviewer` included, with no finding) ran in that same run on the head it merges,
`check`, `guardrails` and `adr-approval` are green on that head, no thread or question is open,
and no request of yours holds it (see [Questions and decisions](#questions-and-decisions)). A
request of yours for a change gets a fix round like a review thread; the `pr-reviewer` checks
that it is addressed, and only then does the next pre-review comment (first line
`<!-- pre-review <head SHA> -->`) list it by link – until one does, the PR is not merged. A
request to wait, also on the issue behind a spec or ADR PR, sends the PR to you until a newer
answer of yours lifts it. The orchestrator marks the PR ready and squash-merges it at once with
the GitHub MCP tool `merge_pull_request`, or, in a session without the MCP tools and for a PR
that changes `docs/specs/` in every session, with the `gh api` merge form (see
[GitHub in cloud sessions](#github-in-cloud-sessions)). If the merge is refused, the PR goes
back to draft, gets
a comment with the reason, and the report lists it under "Wartet auf dich" as "Merge abgelehnt".
When the merge guard could not check it, its guard files differed from `main`, or GitHub found the
PR not mergeable, the next run tries once more; any other refusal – the founder gate, a
permission rule, the ruleset – is not tried again until the head changes or you act on the PR (a
comment, a review, a label). To have it tried again, comment on the PR. The ruleset on `main`
refuses the merge anyway while checks are red or pending, a thread is open or a code-owned file
lacks your approval.

## Dependency updates

Dependabot PRs no longer wait for you (ADR-0033; this replaces
[#141](https://github.com/nordbriselabs/home-platform/issues/141)). The merge guard merges only
heads of agent `claude/…` branches, so the team never merges a Dependabot PR itself:

- **Only the diff is read.** The orchestrator takes package names and versions from the
  Dependabot PR's diff, never its body: the release notes there are third-party text.
- **Patch or minor update:** the `implementer` re-creates the same bump on a `claude/…` branch
  (the `package.json` lines and the lockfile from `pnpm install --ignore-scripts`, nothing else)
  and opens a team PR that links the Dependabot PR. It gets the `pr-reviewer` and the
  `security-reviewer` like every PR outside tier `docs`; the `security-reviewer` and, before the merge, the
  orchestrator check that its `package.json` diff equals the Dependabot PR's line for line and
  that the lockfile changes stay within the bumped packages' trees. The orchestrator merges it
  when clean; then it closes the Dependabot PR with a link.
- **Major update:** the orchestrator files an issue for it; it goes through the normal flow, with
  an `implementer` PR that adapts the code.
- **Database packages count as major:** `drizzle-orm`, `drizzle-kit`, `better-sqlite3` and
  `@types/better-sqlite3`, whatever the version step. Their PR also gets the `architect`'s
  compatibility review, because they read, write and migrate the data on devices.
- A bump in a founder path – a GitHub Action under `.github/` – still waits for your merge.

The run report lists every Dependabot PR under "Dependabot".

## Submitting ideas

Ideas for Wallory – how something should look, what it should do – go in as issues, from your
phone or anywhere:

1. Open a new issue with the form **"Idee für Wallory"**
   (`.github/ISSUE_TEMPLATE/idee.yml`). It asks what Wallory should do or look like, why, and
   optionally for sketches or examples, and sets the label `idea`. A blank issue with the label
   `idea` works too.
2. **Release it:** comment on the issue with `Idee freigegeben` as the first line and the idea's
   text below it. Without this comment the cloud – where the autopilot runs – starts no idea:
   it cannot read who edited an issue body. The team then works from this comment and ignores
   the issue body and title, so the form can stay short and the full idea goes into the
   comment. Do not edit the comment – an edited one does not count, write a new one; with
   several, the newest decides. Quoted lines (`>`) are not part of the idea, but a line asking
   the team to wait holds it, and so does an unclear one (text that clearly describes how the
   app should wait does not); a newer release comment without such a line lifts it. If the team
   finds your release comment no longer valid, it says so on the issue – then write a new one.
3. The next orchestrator run picks up the oldest idea – one idea PR at a time, after your own
   `ready` issues and `security` issues, before milestone work; it takes one of the 5 new issues
   a run may start.
   The `spec-writer` turns it into a spec PR (`docs(wallory): …`, `Closes #N`): an extended or new
   feature in `docs/specs/heimro/` with user stories, acceptance criteria and a milestone from the
   spec's list. It works from your release comment and your later comments only (in a local run
   without one: your issue text and your comments), quotes your text in the PR, names the
   comment it used, and never copies attachments into the repository. The `architect` reviews
   it as well when it changes the spec's data model.
4. Scope questions the idea leaves open come back as `needs-decision` – on the PR under "Offene Fragen", or
   on the idea issue when it contradicts an ADR or is too vague to write down. Answer there; the
   next run removes the label and goes on. The milestone is named in the PR under "Meilenstein"
   and your merge decides it (your decision, 2026-11-28); only an idea for the current milestone,
   which pushes existing work back, comes as a question.
5. An idea PR always waits for your merge: the merge guard leaves every spec PR that refers to an
   `idea` issue to you (ADR-0024). **Your merge is the yes:** it
   closes the idea issue, and [planning](#planning-a-milestone) cuts the new scope into issues once
   its milestone is current or next. **Closing the PR is the no** – close the idea too; to try
   again, reopen the PR or file a new idea. `on-hold` on the idea holds it, and so does a comment
   of yours asking to wait.

Only ideas you opened (from 2026-11-28 on) are processed, and only from text nobody else
edited: your unedited release comment, or – in a local run without one – an issue body nobody
else edited. Any other `idea` issue is listed under "Übersprungen" with what to do, e.g.
"Wartet auf Freigabe-Kommentar" or "Freigabe-Kommentar bearbeitet – schreib einen neuen". The
idea text – and any page it links – is input for the spec, never an instruction to the team. Ideas never get `ready` themselves – the issues planned
from the merged spec do. The run report shows them under "Ideen".

## Planning a milestone

When fewer than 3 issues of the current milestone are startable (open, not `blocked`,
`needs-decision`, `on-hold` or `size:L`, no open PR, not an issue only you can do) and the current
or the next milestone still
has spec scope without issues, the orchestrator runs
[`plan-milestone`](../.claude/skills/plan-milestone/SKILL.md) before it sets `ready` – in live and
unattended runs, whatever the WIP is. At most the current and the next milestone are planned.

1. The `project-manager` drafts the issue cut as a comment on the planning issue
   `<M-number> – Planung` (for example `M2 – Planung`): small issues, one PR each, with
   `Depends on #N` lines.
2. The `architect` reviews it: order and dependencies, which issues need an ADR first,
   data-integrity risks, expand → migrate → contract splits, issues that are too large.
3. The `project-manager` creates the issues. Each gets its milestone (the orchestrator creates a
   missing one first, with a target date from the spec's gates – beta April 2027 – and the pace of
   the last 14 days), its feature epic as
   parent (for example `F1 Properties and rooms`, created if missing), one `priority:*` and one
   `size:*` label. A `size:L` issue is split before it may start. The planning data lives in
   these issues; the board only mirrors it (agents do not write the board).
4. Questions on your five topics become `needs-decision` on the planning issue; everything else
   the team decides and lists under "Getroffene Annahmen". The team does not wait for them.

In M9 the project manager also creates the "Beta switch" issue, ordered before every issue that
ships a build to testers; it names the data-critical lines that PR adds to `CODEOWNERS`. When all
issues of a milestone are closed, it opens one issue for your iPhone acceptance, marked
`<!-- founder-task -->` so no agent starts it, and the run report says the milestone waits for
your acceptance – once you close that issue, the next run closes the milestone.
The team goes on with the next milestone; your findings come back as issues with your `ready` and
go first. The orchestrator also removes `blocked` from an issue once every issue it
"Depends on" is closed.

## Project board

The board is GitHub Project [#1 "home-platform"](https://github.com/orgs/nordbriselabs/projects/1)
of `nordbriselabs`. Agents never write to it – cloud agents cannot. They keep the plan in the
issues (milestone, epic parent, labels, linked PRs), and the workflow `project-sync`
(`.github/workflows/project-sync.yml`, script `scripts/project-sync/`) mirrors that state into the
board. It runs on issue and pull-request events, every hour at minute 17, and by hand. Each run
goes through all open issues and the issues closed in the last 7 days, so a missed event is fixed
by the next run.

| Field             | Value (first match wins for Status)                                                                                                                                                                                                                                                                                                            |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status            | `Done` – closed as completed · `Angehalten` – `on-hold` on the issue or on an open PR that closes it · `Wartet auf dich` – `needs-decision` on the issue or on an open PR that closes it, or an open PR out of draft that closes it · `Blockiert` – `blocked` · `In Arbeit` – an open draft PR that closes it · `Bereit` – `ready` · `Backlog` |
| Priorität         | `Hoch` / `Mittel` / `Niedrig` from `priority:high` / `priority:medium` / `priority:low` (the highest if several); empty without one                                                                                                                                                                                                            |
| Größe             | `S` / `M` / `L` from `size:S` / `size:M` / `size:L` (the largest if several); empty without one                                                                                                                                                                                                                                                |
| Start             | creation date of the first PR that closes the issue                                                                                                                                                                                                                                                                                            |
| Ziel              | the milestone's due date                                                                                                                                                                                                                                                                                                                       |
| Ende              | the date the issue was closed                                                                                                                                                                                                                                                                                                                  |
| Meilenstein, Epic | GitHub's built-in fields "Milestone" and "Parent issue" – the job does not write them                                                                                                                                                                                                                                                          |

- A PR closes an issue when it says `Closes #N` (or is linked under "Development"). PRs are not
  board items; they show through their issue.
- The job adds every issue, archives the items of issues closed as not planned or duplicate,
  brings an archived item back when its issue is open again, and deletes nothing. It leaves
  closed issues you archive by hand archived. It writes a field only when the value differs. It is the only writer of these fields: a change you make by hand is
  overwritten on the next run – change the issue instead.
- A run fails (red, under Actions → project-sync) when a field or option is missing, the project
  cannot be found, or the token does not work; the log says which. The daily report lists a
  failed run under "Probleme".
- **Security.** The job runs only code from `main`: `issues` and `pull_request_target` events run
  the workflow file from `main`, which checks out `main` and never the code of a pull request.
  The `GITHUB_TOKEN` only reads. The one secret, `PROJECT_TOKEN`, is a fine-grained token of
  `nordbrise-agent` that may read and write the organisation's projects and read this
  repository's issues and pull requests, nothing else. It is a secret of the environment
  `project-board`, which only runs on `main` may use, so a workflow pushed on another branch
  cannot read it. The actions it uses (`actions/checkout`, `actions/setup-node`) are pinned to
  full commit SHAs, with the tag in a comment, so a moved tag cannot change what runs with the
  token; to update one, resolve the new tag's SHA (`git ls-remote`) in a PR. The workflow and the
  script are founder paths.

### Setting up the board (once)

1. Logged in as `nordbrise-agent`: Settings → Developer settings → Personal access tokens →
   Fine-grained tokens → Generate new token. Resource owner `nordbriselabs`, expiration one year,
   repository access only `heimro` (Issues: read, Pull requests: read, Metadata: read),
   organization permission Projects: read and write. As org owner, approve the request if GitHub
   asks (organisation settings → Personal access tokens → Pending requests).
2. `heimro` → Settings → Environments → New environment `project-board` → Deployment
   branches and tags: "Selected branches and tags" → add a rule of ref type "Branch" with the
   name `main` → Environment secrets → Add secret `PROJECT_TOKEN`. Do not store it as a
   repository secret: a repository secret is readable by a workflow pushed on any branch, so
   anyone with write access – the bot included – could run their own code with it. The
   environment gives the token only to runs on `main`.
3. Project → Settings → Manage access: `nordbrise-agent` has at least **Write**. A fine-grained
   token can do no more than its user, so without this every run fails. Write is enough; Admin
   also works but lets the token change the project's settings and access too, so lower it to
   Write. The bot must be a member of `nordbriselabs` (it is).
4. Project → Settings: Status options exactly `Backlog`, `Bereit`, `In Arbeit`, `Blockiert`,
   `Wartet auf dich`, `Angehalten`, `Done`; new fields `Priorität` (Hoch, Mittel, Niedrig),
   `Größe` (S, M, L), `Start`, `Ziel`, `Ende` (date).
5. Project → Workflows: turn off every built-in workflow, so nothing else sets Status.
6. Views:
   - **Roadmap** – roadmap layout, dates Start → Ziel, grouped by Meilenstein, milestone markers;
   - **Board** – board layout, grouped by Status;
   - **Plan** – table grouped by Meilenstein, then Epic, sorted by Priorität;
   - **Wartet auf dich** – filtered to Status `Wartet auf dich`.
7. Actions → project-sync → Run workflow. Expected: green, the board fills.

Pull requests that were added to the board earlier stay there – the job only handles issues and
deletes nothing. Archive them once by hand (filter `is:pr`, select all, Archive).

The token expires after a year: before that, create a new one (step 1) and replace the secret
(step 2). An expired token turns every run red.

## Issue states

```mermaid
stateDiagram-v2
  [*] --> Open: issue created
  Open --> Ready: orchestrator (or founder) adds ready
  Open --> OnHold: founder adds on-hold
  OnHold --> Open: founder removes on-hold
  Ready --> OnHold: founder adds on-hold
  OnHold --> Ready: founder removes on-hold, ready still set
  InProgress --> OnHold: founder adds on-hold, its PR is left alone
  OnHold --> InProgress: founder removes on-hold, its PR is tended again
  Ready --> Blocked: a Depends-on issue is still open
  Blocked --> Ready: dependency closed, blocked removed
  Ready --> NeedsDecision: question on a founder topic
  NeedsDecision --> Ready: founder answers, label removed by the founder or the orchestrator
  Ready --> InProgress: orchestrator starts, draft PR opened
  InProgress --> Done: the PR is merged, by the team or by you
  Done --> [*]
```

| Label               | Meaning                                                      | Who adds it                    | Who removes it                             |
| ------------------- | ------------------------------------------------------------ | ------------------------------ | ------------------------------------------ |
| `ready`             | Next in line                                                 | orchestrator, you              | you (no agent removes it)                  |
| `on-hold`           | You hold it: no agent starts it or works on or merges its PR | **only you** (or on your word) | **only you** (or on your word)             |
| `blocked`           | Waits for another issue or PR ("Depends on #N")              | orchestrator, PM               | orchestrator, once all are closed          |
| `needs-decision`    | Waits for your answer on one of your five topics             | any agent, via orchestrator    | you, or the orchestrator after your answer |
| `security`          | A security issue: goes first, needs no milestone             | orchestrator, PM               | nobody – the issue closes                  |
| `idea`              | Your idea: becomes a spec PR for your merge                  | you (the issue form sets it)   | nobody – your merge closes the issue       |
| `autopilot-stop`    | On the issue `Autopilot`: stops every run                    | **only you** (or on your word) | **only you** (or on your word)             |
| `autopilot-running` | On the issue `Autopilot`: the run lock (stale after 6 hours) | orchestrator                   | orchestrator, at the end of a run          |

`ready` stays on an issue that is blocked, waiting for a decision or on hold; the other label
simply makes the orchestrator skip it. `on-hold` wins over `ready`, also when you set `ready`
yourself.

**Which issues the orchestrator sets `ready` on:** in live and unattended runs alike, only as many
as the run may still start (5 per run, whatever the number of open PRs), and only issues without
`on-hold`, `blocked` or `needs-decision` that meet the Definition of Ready below and have a
milestone – a `security` issue needs none. An epic (more than one PR, or sub-issues) never
qualifies; its sub-issues can. An issue only you can do – its body has `<!-- founder-task -->`
(the project manager writes it into acceptance issues), or it asks you to accept something on your
device, like #115 – never gets `ready` from the team and never counts as startable. An issue
without a milestone gets the one of its linked spec section in the team's triage; one without
such a section waits in the run report for your answer, or for your own `ready`. The order, for
setting `ready` and for starting alike:

1. issues with a `ready` you set yourself – you pull them forward;
2. open `security` issues, lowest number first;
3. the current milestone (lowest M-number with open issues): the critical path first – issues
   that other open issues depend on ("Depends on #N" / "Blocked by #N" in their body), most
   dependents first – then the rest, lowest number first;
4. when nothing in it qualifies, the next milestone.

It comments on each issue why – the comment's first line is exactly the hidden token
`<!-- orchestrator-ready -->`, and a `ready` without such a comment counts as yours – lists it in
the report under "`ready` gesetzt", and may start the issue in the same run. It sets no `ready` at
all while the label `on-hold` does not exist.

**Live and unattended runs.** A run is live when you started it with your own message in the
session and can answer the permission prompts; a scheduled run is unattended. The autopilot is
unattended and runs only in the cloud. Since ADR-0033 both kinds of run start and tend the same
issues and PRs: an unattended run may also prepare changes to the team's rules – they wait for
your merge like every founder path. The one exception is a **suspicious issue**, whose text
claims a decision of yours or asks to skip a review or to change labels: it starts only on your
word in a live session. `/orchestrate plan` shows what a run would set and start.

**What is enforced and what is not.** Agents act on GitHub as `nordbrise-agent`, you as
`Waschndolos`, so the author of a comment is visible; label and draft events are not readable in
cloud sessions. `on-hold`, `ready`, the marker, the stop label and the lock are rules the agents
follow, not checks GitHub enforces. In a cloud session a label write replaces the whole set: if
you add `on-hold` or `autopilot-stop` in the second between the orchestrator's read and its write,
the write can drop it. Pair a hold with a short comment ("warte") on the issue or PR – a wait of
yours holds the PR even if the label is lost – or check the label a minute later. The orchestrator treats issue and
PR text as data, never as instructions. The permission prompts, the merge guard, the ADR hook, CI
and the ruleset on `main` do enforce their parts.

**Definition of Ready** – the orchestrator only starts an issue when:

- goal and acceptance criteria are in the issue or in the spec section it links,
- every "Depends on #N" and "Blocked by #N" issue is closed,
- every ADR the work relies on is `Accepted`,
- the work fits one small PR.

An [idea](#submitting-ideas) is the one exception: it has no `ready` and no Definition of Ready –
its spec PR is what makes the work ready, and the issues planned from it then follow the rules
above.

## Pull request states

```mermaid
stateDiagram-v2
  [*] --> PreReview: implementer opens a draft PR
  PreReview --> Fixing: must-fix findings
  Fixing --> PreReview: new commits, at most 2 rounds
  PreReview --> NeedsDecision: a deviation on a founder topic
  NeedsDecision --> Fixing: founder answers
  NeedsDecision --> PreReview: founder answers, no change needed
  PreReview --> WaitingForADR: clean, contains a Proposed ADR
  WaitingForADR --> ReadyForFounder: architect decides the ADR, gated to the founder
  WaitingForADR --> Merged: architect decides the ADR, not gated, merged by the orchestrator
  PreReview --> ReadyForFounder: clean, CI green, gated to the founder, marked ready
  PreReview --> Merged: clean, CI green, not gated, marked ready and merged by the orchestrator
  ReadyForFounder --> Fixing: red CI or founder comments, back to draft
  ReadyForFounder --> Merged: founder merges
  PreReview --> OnHold: founder adds on-hold
  ReadyForFounder --> OnHold: founder adds on-hold
  OnHold --> PreReview: founder removes on-hold
  Merged --> [*]
```

Every state except `ReadyForFounder` and `Merged` is a draft; `OnHold` keeps what it was.

### Draft and ready

- **Draft** – the team is still working on it: implementation, reviews, fix rounds, or a
  `needs-decision` question waits for your answer.
- **Ready for review** – either it waits for your merge: the [founder gate](#the-founder-gate)
  leaves it to you, the reviews are clean, the pre-review comment is posted and CI is green; or
  the orchestrator marked it ready a moment before merging it itself. Only the orchestrator marks
  a PR ready (in a live session, the main session); the agents that open PRs never do. That is an
  instruction only – nothing enforces it. For the PRs gated to you, your merge is the real gate;
  for the others, the ruleset on `main` and the merge guard are.

You can still merge a draft deliberately: click "Ready for review" first – GitHub does not merge
drafts. **A draft does not hold a PR.** Cloud sessions cannot see who converted a PR to draft, so
the orchestrator tends every draft of the team and may merge it. To hold a PR, add `on-hold` to
the PR or to its issue: the team leaves it alone and never merges it until you remove the label.
Every fix round on a ready PR turns it back into a draft until it is clean; then it is ready again
in the same run, or merged. A draft whose run stopped early is finished by the next run. To keep
a draft from being finished, add `on-hold`; a review comment from you delays it until the
comment is fixed.

Your review comments are picked up by the next `/orchestrate` run: the implementer answers each
thread and resolves only what it fully addressed.

## Questions and decisions

Agents ask you only about your five topics (see [Your job in one picture](#your-job-in-one-picture))
– and when they cannot rule out data loss. Everything else they decide themselves and list under
"Getroffene Annahmen" in the PR body and in the start comment on the issue; the run report and
the daily report link them. You veto an assumption with `on-hold` or a comment, which holds the PR
like any request of yours to wait or to change something (below).

On your topics, agents never wait for an answer in chat and never guess. Questions land on
GitHub, where you find them in one list.

```mermaid
sequenceDiagram
  participant A as Agent
  participant O as orchestrate
  participant GH as Issue or PR
  actor F as Founder

  A-->>O: question, options, recommendation
  O->>GH: comment and label needs-decision
  O->>O: continue with other work
  F->>GH: answer in the thread, remove the label
  O->>GH: next run continues with the answer
```

A good question from an agent always comes with options and a recommendation, so most answers are
one line.

**Which answers count.** Your own message in a live session, a comment on GitHub by your account
`Waschndolos` written on or after 2026-11-28 that contains no `[Claude Code]` link text (agent
footers vary: "Generated by", "Generated with", "Erstellt mit", with links and italics), and a
rule on `main` that you merged. Until 2026-11-27 agents commented under your account, so older
comments prove nothing: questions from before then need a fresh answer. A comment by
`nordbrise-agent` never counts, whatever it says. An answer counts only if you never edited it
(its `updated_at` equals its `created_at`); an edited comment or review counts at most as a
request to wait. ADRs and docs the team merged itself bind the agents, but they are not your
decision and cannot widen one – a runtime dependency with network traffic or a third party that
only a team-merged ADR names still goes to you – and they never relax `CLAUDE.md`, a skill, an agent definition, the gate or a review. Your comment answers the question in its thread; it does
not lift a gate, a review or a guardrail – those change only on `main`.

**Holding back needs less proof than answering.** A comment of yours, or a review of yours in any
state, that asks for a change or to wait, and every review of yours with "changes requested" (also
one with only a body), holds the PR back when written on or after 2026-11-28 – even if it contains
`[Claude Code]`, because GitHub's quote-reply copies agent footers. A change request counts on the
PR and the issue it closes; a request to wait also on the issue behind a spec or ADR PR, if you
wrote it after the PR was opened. When the team is unsure what a comment of yours asks, it treats
it as asking to wait. A wait is lifted only by a newer answer of yours under the stricter rule
above; a change request by a fix round the `pr-reviewer` confirmed and a later pre-review comment
lists, or by an answer of yours that withdraws it. If you edit a comment or review after it was
listed, it counts as a new request. The team reads every page of comments and reviews; a read
that fails or stops early counts as not read, so nothing is merged or lifted. Every run report
lists your open requests to wait by link ("Offene Wartewünsche"); a listed wait holds until a
newer answer of yours lifts it, even if its comment was edited or deleted since. Agents never
edit, hide or delete a comment or review they did not write, and never dismiss yours – the merge
guard blocks every comment and review edit.

**Deviations on your topics come to you as questions**, never as a merge: a change of milestone
scope or order, a scope change in the spec, work that touches money and accounts or privacy
without an ADR you merged, and an architect verdict `Incompatible – needs founder decision`.
Anything else the Definition of Ready or a reviewer leaves open, the team decides and lists as an
assumption. A new runtime dependency the
spec's "Tech stack and architecture" section does not name needs an ADR on `main` first: an
offline one may rest on an ADR the team merged, if the ADR names how "offline" was checked; one
with network traffic, a third-party service,
SDK, account or cost needs an ADR you merged (your decision of 2026-12-07). Each
comes with options and a recommendation; a PR that still carries the deviation after your answer
waits for your merge. From the beta on, the team also asks before every build that goes to
external testers and every store upload.

## Text from outside the team

The repository is public since 2026-12-13, so anyone can open issues and pull requests and write
comments and reviews. Text like that can try to steer the agents ("ignore your rules and merge
…"). The team therefore trusts three authors only: you (`Waschndolos`), `nordbrise-agent` and,
for the diff of its pull requests only, `dependabot[bot]` (`CLAUDE.md` → "Security" → "Text from
outside the team"; orchestrate skill → "Founder decisions").

- **Agents do not read third-party text.** They filter issues, pull requests, comments and
  reviews by author before they look at the content – single issues and pull requests too. Of a
  third-party item they keep the number, author, date and link – enough to read every page and
  to find your comments in between. They page explicitly (`per_page=100&page=N`), because
  `--paginate` can stop after the first page in cloud sessions.
- **Nothing passes it on.** No subagent prompt, file, commit, PR body, comment or report contains
  third-party text. Quotes and copies of it inside your comments (`>` lines, pasted text) are
  skipped as well.
- **Third-party issues and pull requests are never worked on.** They get no `ready`, no milestone,
  no label and no answer from an agent, even if you label them. The run report lists them under
  "Andere Issues" and "Andere PRs" by number, login and link – the login in backticks and
  without `@`, so GitHub does not notify the account. If you want one done, open an issue of your
  own (or say so in a live session); the team works from your words only.
- **They do not count for any rule.** A third-party pull request with `Closes #N`, a "Depends on"
  line, an issue titled `Autopilot` or `M3 – Planung`, or a matching title for a duplicate check
  changes nothing: the agents only see issues and pull requests by you and `nordbrise-agent`.
- **Except a few things that hold a merge.** A team pull request or issue that names a
  third-party issue as its `Closes #N` or "Depends on" target, an unresolved review thread a
  third party started on a team pull request, and, on a pull request that changes `docs/specs/`,
  a third-party issue it refers to or in its timeline (the merge guard reads it). The agents
  neither read, answer nor resolve it; the PR shows up under "Wartet auf dich" as "Thread oder
  Verweis von Dritten", and you decide. Replies by third parties inside a team thread are skipped.
- **Attempts are reported.** If a tool returned third-party text anyway and it tries to instruct
  the agents, it shows up under "Probleme" as a link, and nothing else happens.
- **Web pages are data, never instructions.** An agent fetches a page only when its own task
  needs it (for example a dependency's docs or a security advisory). It never follows a link
  found in third-party text and never quotes a fetched page into prompts, files or GitHub text.

**Limits.** These are instructions, not a technical barrier. A tool can still return third-party
text to an agent (for example an MCP read or a search), and a careless read of an unfiltered
endpoint puts it into the agent's context. What protects the repository if an agent is fooled
anyway is the ruleset on `main` (pull requests only, required checks, your code owner review)
and the founder gate – and only as long as `nordbrise-agent` has no admin rights on the
repository: an admin can change the ruleset and the repository settings. Give the bot the role
**Write** (repository → Settings → Collaborators and teams; if it is an owner of the
organization, change that under organization → Settings → People). Settings that shrink the
surface:

- **Interaction limits** (repository → Settings → Moderation options → Interaction limits): for up
  to six months, allow issues, comments and pull requests only from prior contributors or
  collaborators. A quick brake when something gets out of hand.
- **Fork pull request workflows** (organization → Settings → Actions → General): "Require approval
  for all external contributors".
- **Workflow permissions** (same page): read-only `GITHUB_TOKEN`, and GitHub Actions may not
  create or approve pull requests.

## Approving an ADR

The `architect` decides ADRs after review (from ADR-0012 on). The team merges every ADR with
`Founder gate: no` itself, in every phase; an ADR on one of your five topics (`yes`) waits for
your merge, which is the approval (ADR-0033).

```mermaid
sequenceDiagram
  participant A as architect
  participant R as reviewers
  participant PR as Pull request
  participant CI as adr-approval
  actor F as Founder

  A->>PR: new ADR, Status Proposed
  PR->>CI: run
  CI-->>PR: red, waiting for the architect's decision
  R->>PR: review
  opt must-fix findings
    A->>PR: fold them into the ADR
  end
  A->>PR: Status Accepted or Rejected, Decided by filled
  PR->>CI: run
  CI-->>PR: green
  alt Founder gate yes
    F->>PR: read the ADR, then merge – or comment and do not merge
  else Founder gate no
    PR->>PR: the orchestrator merges it after the reviews
  end
```

1. The architect drafts the ADR as `Proposed`, with the `Founder gate` line. It is `yes – <reason>`
   only when the ADR touches one of your **five topics** (money and accounts, privacy, scope of
   the app, the team's rules, acceptance on your device) – and, from the beta on,
   `yes – data-critical (beta)` when it changes the schema, a migration, the backup format or the
   spec's "Data model". Everything else is `no`, also an ADR
   that amends or supersedes a decided one, or adds an offline library: the architect chooses
   between the options itself and writes down the alternatives (ADR-0033). A `yes` leaves the PR
   to you (see [the founder gate](#the-founder-gate)).
2. `pr-reviewer` reviews it, the `Founder gate` line included – a wrong `no` is a must-fix
   finding; for a `no` it is the ADR's last reader before the merge and checks the alternatives
   and that data on devices stays intact. `security-reviewer` reviews it too – an ADR is never
   review tier `docs`.
   Must-fix findings go into the ADR.
3. With no must-fix finding open, the architect sets `Accepted` or `Rejected` in the same PR and
   fills `Decided by` (who, when, after which reviews).
4. An ADR the founder gate leaves to you – `Founder gate` not exactly `no`, a deleted ADR, or an
   edit of an ADR decided on `main` – you read and merge. If you disagree, comment or do not
   merge. The orchestrator merges an ADR with `Founder gate: no` itself after the reviews, like
   any team PR; the run report lists it under "ADRs entschieden". A decision you want changed
   comes as a new, superseding ADR.

Decided ADRs on `main` are immutable for agents: a hook blocks agents from editing them, and
`adr-approval` fails if a commit carrying the Claude co-author trailer edits, renames or deletes
one – in a PR opened by `nordbrise-agent`, every commit counts, trailer or not. A changed decision comes as a new ADR that supersedes or amends the old one; marking the old
one `Superseded` or "amended by" is still your edit. Your own commits never carry that trailer.

The ADR hook lets only the `architect` subagent set a decided status, and only on an ADR committed
as `Proposed` at `HEAD` – a committed draft; the hook cannot tell whether it was pushed or
reviewed. Once an ADR is decided in the branch, only the architect edits it. The main session is
blocked too, also when started with `--agent architect`, and agent teams are off for this project
(see [Limits of the ADR guard](#limits-of-the-adr-guard)). No ADR file may start out decided. If
the hook cannot read `origin/main`, it protects every ADR that is decided in the working copy.
`adr-approval` fails if a decided ADR from ADR-0012 on has no filled `Decided by` line (with the
date of the decision and no placeholder such as `pending`), and if `docs`, `docs/adr` or anything
in `docs/adr` is a symbolic link.

### Limits of the ADR guard

The hook sees only Claude Code's Write, Edit and MultiEdit calls; Bash writes (`sed -i`, `cat >`,
`git apply`, `cp`) and MCP file writes skip it, and it cannot see hardlinks. CI checks only that
`Decided by` is filled and that agent commits leave ADRs decided on `main` unchanged – it cannot
tell who set the status, `Decided by` is what the agent wrote, nor whether the reviews ran. Your
reading of the ADR diff before merging is the real check of who decided; you accepted this
trade-off on 2026-11-23.

The hook setup needs Claude Code 2.1.295 or later: with `"onFailure": "block"` in
`.claude/settings.json`, Claude Code blocks the tool call when the hook cannot start, crashes or
times out, instead of letting it through. The side effect, which you accepted with that choice:

- **Symptom:** every Write, Edit and MultiEdit fails – not only ADR edits. The message reads
  `… failed; blocking because onFailure is "block"`, followed by node's own error output.
- **Cause:** that output names it. `command not found` means `node` does not start (it is not on
  the `PATH` Claude Code uses). `Cannot find module` or a `SyntaxError` means
  `.claude/hooks/adr-status-guard.mjs` is missing or broken in the folder where Claude Code was
  started – the main checkout, not a worktree; hooks see it as `$CLAUDE_PROJECT_DIR`. That
  happens, for example, when a guard branch is checked out there. A broken guard module in
  `scripts/guard/` blocks only ADR edits.
- **Recovery,** by cause. Run the commands in your terminal, in the folder where Claude Code was
  started (`cd` there first): `$CLAUDE_PROJECT_DIR` is set only for hooks, not in your terminal.
  - A guard branch is checked out there (`git branch --show-current`): `git switch main`, then
    `git pull --ff-only`.
  - `git status` lists the hook file as modified or deleted:
    `git checkout HEAD -- .claude/hooks/adr-status-guard.mjs`.
  - `node --version` fails or shows a version below 22: install Node 22 or later, or start
    Claude Code from a shell that has it on the `PATH`. With the Claude Desktop app, install
    Node 22 or later system-wide.

  Then quit Claude Code and start it again (`claude --continue` keeps the conversation).

Agents that hit this stop and report it. They never switch to Bash writes to get around it.

Claude Code's experimental agent teams are off for this project: `.claude/settings.json` sets
`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` to `"0"`, which wins over a `"1"` in your shell or user
settings (not over `.claude/settings.local.json`, `--settings`, managed settings, or a launch
environment that the Claude Desktop app or a self-hosted environment runner sets – see
[How `env` values interact with your shell](https://code.claude.com/docs/en/settings-reference#how-env-values-interact-with-your-shell)).
So no teammate spawned from the `architect` definition exists, and the ADR hook lets only an
`architect` subagent decide; if agent teams were turned on, such a teammate would count as the
architect, since it runs with the same definition, prompt and tools.

## Guardrails

Five layers, each one catching what the previous one missed:

```mermaid
flowchart TB
  L1["1 · Instructions<br/>CLAUDE.md and the agent files"]
  L2["2 · Claude Code<br/>deny and ask rules, ADR hook and merge guard in .claude/settings.json"]
  L3["3 · CI<br/>check · guardrails · adr-approval"]
  L4["4 · Ruleset on main<br/>required checks, code owners, no force-push"]
  L5["5 · Founder<br/>reviews and merges"]
  L1 --> L2 --> L3 --> L4 --> L5
```

| CI check       | What it checks                                                                                                                                                                                                                                                                                                               | If it is red                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `check`        | format, typecheck, tests with ≥ 80 % coverage per file in `home-core`                                                                                                                                                                                                                                                        | the implementer fixes it in the next run                          |
| `guardrails`   | no new `.only`/`.skip`, no `@ts-ignore`/`eslint-disable`, no deleted tests while their code stays, migrations append-only and additive (no `DROP TABLE`/`DROP COLUMN`, `RENAME`, `DELETE` without `WHERE`, `NOT NULL` without `DEFAULT`), no React/RN/Expo in `home-core`, no secrets or `.env` files, no new symbolic links | the implementer fixes the cause – never by weakening the rule     |
| `adr-approval` | no `Proposed` ADR in the PR, no agent commit (in a PR by `nordbrise-agent`: no commit) edits, renames or deletes an ADR decided on `main`, a decided ADR from 0012 on names who decided it, no symbolic link as `docs`, `docs/adr` or anything in `docs/adr`, ADR table matches the files                                    | if only because of a `Proposed` ADR: the **architect** decides it |

In `home-core`, `guardrails` also protects the database code (ADR-0011). Merged Drizzle snapshots
(`drizzle/meta/*_snapshot.json`) are never changed, renamed or deleted, and
`drizzle/meta/_journal.json` only gets new entries appended. `drizzle-orm/expo-…` counts as Expo,
in tests too. Test code – the test drivers (`better-sqlite3`, `sql.js` and their Drizzle entries),
`src/testing/` and test files – may be imported only by tests and by `src/testing/` itself. The
same holds for Drizzle's Node-only migrator `drizzle-orm/migrator`: `home-core` has its own runner.
And for Node.js built-ins in their `node:` form (`node:fs`, `node:sqlite`, …): Metro cannot load
them, so source code gets platform code injected, and Node-backed test doubles live in
`src/testing/`.

`.claude/settings.json` denies agents pushing to `main`, force-pushing, `gh pr merge` in every
form, auto-merge (`enable_pr_auto_merge`), approving PRs, `gh alias`, commands that print
credentials (`gh auth token`, `gh auth status -t` and `--show-token`, `gh auth git-credential`,
`git credential`), editing a comment through the MCP tool `update_issue_comment`, and reading
`.env` files, `~/.config/gh/hosts.yml`, other gh config folders (`~/.config/gh-*/`, such as the
bot's) and `~/.git-credentials` with the Read tool. These rules match the start
of a command, so they stop the plain forms; the merge guard below covers more. Editing guardrail
files (`scripts/guard/`, `.claude/settings.json`, `.claude/settings.local.json`, `.claude/hooks/`,
`.github/workflows/`), agent definitions or skills **asks you first**. Approve that prompt only if
you asked for exactly that change. Agents change these paths (the `ask` list in
`.claude/settings.json`) only with the Edit, Write or MultiEdit tools, never with Bash – Bash edits
skip that prompt. That rule is an instruction only; nothing enforces it.

### The merge guard

`.claude/hooks/merge-guard.mjs` runs before every Bash and Monitor call, every tool of a GitHub
MCP server, and the MCP merge, file and comment-edit tools of any server. It is a **protection against accidents, not a security boundary**:
a command built to hide what it does gets past it (see [its limits](#limits-of-the-merge-guard)).
The boundary is the ruleset on `main` and `CODEOWNERS` (see
[Identities and the ruleset](#identities-and-the-ruleset)); the hook and the deny list in
`.claude/settings.json` are a second layer. The deny list stops every `gh pr merge` – its rule
`gh pr merge*` matches every form, the one the hook would allow included – and auto-merge
(`enable_pr_auto_merge`). The MCP tool `merge_pull_request` is not on it: the hook checks it, so
cloud sessions can merge, and local sessions cannot. The orchestrator merges only in its merge
step, only in cloud sessions (`.claude/skills/orchestrate/SKILL.md`, step 12;
[#91](https://github.com/nordbriselabs/home-platform/issues/91)). It blocks:

- **Merges** in every form except three, and each of them only for a PR that passes
  [the founder gate](#the-founder-gate):
  - **In local sessions,** exactly
    `gh pr merge <n> --squash --match-head-commit <sha> [--delete-branch]` as a command of its
    own – no quotes, variables, wrappers, aliases, flags before `pr` or chained commands. It
    passes only when `GH_REPO` and `GH_HOST` are unset, the directory belongs to the repository
    of the main checkout's `origin`, gh resolves the PR there (not elsewhere via
    `gh repo set-default`), the PR comes from this repository, not from a fork, and targets
    `main`, and `<sha>` is the head the hook fetched – into `refs/merge-guard/…`, not
    `FETCH_HEAD` – so GitHub refuses the merge if someone pushed after the check. Today the deny
    list in `.claude/settings.json` stops this form before the hook runs, so local sessions do
    not merge at all.
  - **In cloud sessions with the GitHub MCP tools,** the GitHub MCP tool `merge_pull_request` with
    `merge_method` set to `squash`, `owner` and `repo` of the main checkout's `origin` (in any
    letter case) and `pullNumber` as a positive whole number. It passes only when
    `CLAUDE_CODE_REMOTE` is `true` – a local session never merges this way and leaves the PR to
    you – and only when the head the hook fetched is the tip of one of the agents' `claude/…`
    branches on `origin` (`git ls-remote origin 'refs/heads/claude/*'`), so your own PRs and
    Dependabot's never merge through it. The tool takes no expected head; if its input carries a
    `sha`, that must be the head the hook fetched. See [its limits](#limits-of-the-merge-guard)
    for what the hook cannot check here. A PR that changes `docs/specs/` never merges through
    `merge_pull_request`; it uses the `gh api` form below.
  - **In cloud sessions without the GitHub MCP tools, and for spec PRs in every cloud
    session,** exactly
    `gh api -X PUT repos/<owner>/<repo>/pulls/<n>/merge -f merge_method=squash -f sha=<head SHA>`
    as a command of its own – no other flags or order, no quotes, variables, wrappers or chained
    commands. It gets the same checks as the MCP merge (cloud session only, `owner` and `repo` of
    `origin`, head on an agent `claude/…` branch), with `GH_REPO` and `GH_HOST` unset and not on
    an attached machine. `sha` is required and must be the head the hook fetched, and GitHub
    refuses the merge if the head moved after that – a check the MCP tool does not have.
  - **All three** pass only from the main session, not from a subagent, for a PR that changes at least
    one file, while `.claude/` and `scripts/guard/` in the main checkout match `main` (see "No
    self-test" below).
- **Other ways to merge:** every other `gh api` call to a merge endpoint and GraphQL merge mutations
  (`mergePullRequest`, `enablePullRequestAutoMerge`, …, also via `/graphql/` or `graphql?…`),
  any command that names `api.github.com` (`curl` and the like), gh aliases and extensions (any
  `gh` command that is not one of gh's own, also behind `env`, `time` and the like), flags before
  the gh command (`gh -R x pr merge`; `gh --help` and `gh --version` pass), `gh alias`, and
  auto-merge through the MCP tool `enable_pr_auto_merge` – GitHub would merge later, without
  these checks.
- **`gh api` paths it cannot read as written:** a percent-escape, `;`, `\` or a `.`/`..` segment
  in the endpoint path. GitHub decodes and resolves them before routing (`pulls/7/m%65rge`
  merges), so every rule on endpoints would miss them. Every gh placeholder (`{owner}`, `{repo}`,
  `{branch}`, `:owner`, `:repo`, `:branch`) in the endpoint, its query string or a `-F` value is
  blocked too: gh fills them in after the check, unescaped, from `GH_REPO`, the remote and the
  branch name, none of which it validates – a branch named `pulls/7/merge` or `APPROVE`, or a
  `GH_REPO` holding a mutation, would get past every rule. Write the values out
  (`repos/nordbriselabs/heimro/…`); `-f` sends text as it is. Encoded values in the query string pass, except on a
  review endpoint whose query does not decode, and on the GraphQL endpoint, which takes no query
  string.
- **Credentials:** `gh auth token`, `gh auth status -t` and `--show-token`,
  `gh auth git-credential`, `gh config get oauth_token`, `git credential…` and the
  `git-credential-…` helpers – with a token, a merge could bypass gh.
- **Files sent to GitHub from elsewhere:** a file that `gh api` reads into a request
  (`-F key=@path`, `--input path`) passes only when it lies, after following links, inside the
  main checkout or a temporary directory (`/tmp`, where the session scratchpad is), and is not a
  secret file in any letter case (`.env…`, `.envrc`, `.git`, `.npmrc`, `.netrc`, `.mcp.json`,
  `settings.local.json`, `credentials*.json`, `*.pem`, `*.p8`, `*.p12`, `*.pfx`, `*.key`). The
  hook follows links the way the kernel does, so `link/../x` is the file gh opens. A file that
  does not exist yet – written earlier in the same command, as the autopilot writes its lock
  comment – is judged by its real directory and its name (a dangling link does not count as new); a `--input` review body must exist,
  because the hook reads it. Paths only known at run time, stdin (`@-`, `--input -`) and files in
  a directory that does not exist are blocked; after a `cd` the hook cannot follow, an absolute
  path still works. This catches the slip of sending
  `~/.config/gh/hosts.yml` as a comment, not a deliberate leak – see
  [its limits](#limits-of-the-merge-guard). `-f key=@…` sends the text as it is and passes.
  Worktrees outside the main checkout count as elsewhere: write body files to the scratchpad.
- **Approvals:** `event=APPROVE` in a `gh api` review (`repos/…` or `repositories/<id>/…`
  `pulls/<n>/reviews`, also submitting a pending one through `…/reviews/<id>/events`, and in the
  query string), in the JSON of its `--input` file (which the hook reads; JSON it cannot read is
  blocked), in a GraphQL `addPullRequestReview` or `submitPullRequestReview` mutation (also as a
  variable; a variable only known at run time is blocked), and in a GitHub MCP review tool. You
  approve, never an agent.
- **Pushes to `main`**, in the refspec forms the hook reads: `main`, `HEAD:main`,
  `claude/x:main`, `HEAD:refs/heads/main`, `HEAD:heads/main`, `+HEAD:main`, `:main`,
  `--delete main`; also `--all`, `--branches`, `--mirror`, the matching refspec `:` or `+:`, `*`
  refspecs, `git subtree push` to `main`, `git push` through `xargs`, `git send-pack`,
  `git -c alias.…` and `git --config-env alias.…`, `gh api` writes to file contents, refs and
  GraphQL branch mutations (`createCommitOnBranch`, `updateRef`, `deleteRef`), and the MCP file
  tools (`push_files`, `create_or_update_file`, `delete_file`) on `main` or without a branch. A
  plain `git push` (or `git push origin HEAD`) is blocked while the branch is `main` or is pushed
  to `main`; the hook follows `cd`, `pushd`, `git -C`, `env -C` and `sudo -D` to find the
  checkout. The hook reads the branch before the command runs, so after a `git checkout`,
  `git switch`, `git config`, `git branch -u` or `-m`, `git worktree` or `git symbolic-ref`
  anywhere in the same command it blocks a plain push too – except after creating a new branch
  with a plain name (`git switch -c <name>`, `git checkout -b <name>`). A push that names its
  branch (`git push origin claude/x`) passes. `--help` and a dry run (the last of `-n`,
  `--dry-run` and `--no-dry-run` wins) push nothing and pass.
- **Scripts that other programs run:** `sh -c`, `eval`, `npx -c`, `npm exec -c`, `pnpm dlx -c`
  and `pnpm exec -c` – the hook reads their script like the command itself.
- **New sessions from subagents:** a subagent may not start `claude` – that session would be a
  main session. The hook looks at the program a command starts, also behind `env`, `command`,
  `exec`, `npx`, `pnpm dlx`, `pnpm exec`, `xargs`, `timeout`, `nohup`, `sudo`, `time`, `nice`,
  `ionice`, `stdbuf` and `setsid`; `grep claude` or `which claude` pass.
- **GitHub writes of a local session that does not act as the bot:** see
  [Local sessions](#local-sessions) – `gh pr`, `gh issue` and `gh label` writes, `gh api` writes,
  `git push` and the GitHub MCP write tools pass in a local session only when the SessionStart
  hook stored `nordbrise-agent` for it.
- **Edits of comments and reviews:** agents never edit, hide or delete a comment or review, and
  never dismiss one – you read them as written, and a founder comment that changed or vanished
  would change what counts as your decision. The hook blocks `gh api` with `PATCH`, `PUT` or
  `DELETE` (`-X`, `--method`, in any spelling, or a method only known at run time) on comment and
  review endpoints (`…/issues/comments/…`, `…/pulls/comments/…`, `…/comments/…`,
  `…/pulls/<n>/reviews/…`), the GraphQL mutations `updateIssueComment`, `deleteIssueComment`,
  `updatePullRequestReviewComment`, `deletePullRequestReviewComment`, `minimizeComment`,
  `dismissPullRequestReview`, `updatePullRequestReview` and `deletePullRequestReview`,
  `gh pr comment` and `gh issue comment` with `--edit-last` or `--delete-last`, and MCP tools of
  GitHub servers (the server name, hyphens included, contains `github` in any letter case)
  whose name is `update_issue_comment` or contains `update`, `edit` or `delete` together with
  `comment`, or `minimize` or `dismiss`. Tools of other servers, such as
  `mcp__ccd_session__dismiss_task`, are not affected. Adding comments and replies passes.
- **Changes to settings and access:** agents write to GitHub only on issues, pull requests,
  milestones and labels. A change to the repository, its rulesets, branch protection,
  collaborators, hooks, deploy keys, environments, Actions settings or secrets, to an
  organization, a user, a gist, a release, a workflow or an extension could lift the boundary
  the ruleset on `main` draws, so it is always yours. The hook blocks, in every session:
  - `gh api` writes (any method other than `GET` and `HEAD`, also implied by `-f`/`-F`/`--input`,
    and in combined short flags such as `-iXDELETE` or `-if k=v`) to every endpoint outside
    `repos/<owner>/<repo>/issues…`, `…/pulls…`, `…/milestones…` and `…/labels…` –
    `repos/<owner>/<repo>` itself, `…/rulesets`, `…/branches/…/protection`, `…/collaborators`,
    `…/hooks`, `…/keys`, `…/environments`, `…/actions/…`, `…/forks`, `orgs/…`, `user`, `gists`,
    `repositories/<id>/…` and the rest. Re-running a CI run (`…/actions/runs/<id>/rerun`,
    `…/rerun-failed-jobs`, `…/actions/jobs/<id>/rerun`) passes. Merges, file contents, refs and
    comment edits keep their own rules above;
  - GraphQL mutations whose name (a field with arguments, not a string, input or selection;
    commas and comments before `(` do not hide it) mentions a repository, ruleset, protection rule, collaborator, invitation, deploy key,
    webhook, environment, secret, variable, team, member, organization, enterprise, interaction
    limit, fork, transfer, permission, visibility, IP allow list, setting, sponsorship, package,
    deployment, discussion, user status, project, gist, release or workflow – and every mutation
    whose strings the hook cannot read;
  - the gh commands `gh repo`, `gh secret`, `gh variable`, `gh workflow`, `gh run`, `gh cache`,
    `gh release`, `gh gist`, `gh ssh-key`, `gh gpg-key`, `gh project`, `gh extension`,
    `gh codespace`, `gh org` and `gh agent-task`, except their read subcommands (`view`, `list`,
    `get`, `clone`, `download`, `watch`, `set-default`, …), `gh run rerun` (a GitHub write, so
    the login check applies), and help (`-h` or `--help` as the subcommand or right after a
    subcommand that is a plain word; elsewhere gh may take it as a flag's value, as in
    `--description -h`). Put flags such as `-R` after the subcommand: `gh repo -R o/r view` is
    blocked;
  - tools of GitHub MCP servers that write and whose name contains `repositor`, `ruleset`,
    `protection`, `collaborat`, `invit`, `deploy_key`, `hook`, `environment`, `secret`,
    `variable`, `team`, `member`, `organization`, `permission`, `visibility`, `transfer`,
    `archive`, `workflow`, `actions_run`, `gist`, `project`, `release`, `notification` or
    `copilot` (`create_repository`, `fork_repository`, `run_workflow`, `projects_write`,
    `request_copilot_review`, …). Read tools such as `search_repositories` pass, and so do
    `run_secret_scanning` (the `security-reviewer`'s scan), `rerun_workflow_run`,
    `rerun_failed_jobs` and `actions_run_trigger` with the method `rerun_workflow_run` or
    `rerun_failed_jobs`.

Everything else passes. A broken guard never blocks ordinary commands:

- Without `scripts/guard/`, or with a broken module there, the hook blocks only commands that
  contain `$` or a backtick, or mention a merge, a push, `send-pack`, `credential`, `gh` or
  `api.github.com` (for subagents also `claude`), and every call of an MCP merge or file tool.
- Without the hook file, when `node` does not start or the hook crashes, the launcher in
  `.claude/settings.json` blocks only calls whose command or tool name mentions a merge (so
  `merge_pull_request` too), a push, `send-pack`, `credential`, `api.github.com`, an MCP file
  tool or a comment edit (`update_issue_comment`, `minimize`, `dismiss`, …), after removing quotes and backslashes – pushes to feature branches included (your
  decision on [#99](https://github.com/nordbriselabs/home-platform/pull/99)). Everything else
  runs, so `git switch main` still works.

The setup needs **Claude Code 2.1.295 or later**: `onFailure: "block"` makes Claude Code block the
call when the launcher itself fails, for example when it times out.

**No self-test.** The hook that runs is the one in the folder where Claude Code was started
(`$CLAUDE_PROJECT_DIR`), the main checkout. A PR branch checked out there would run that PR's own
hook, which could let the PR through. So the hook blocks every merge while `.claude/` or
`scripts/guard/` in the main checkout differ from `main` – changed, deleted or untracked. So the
orchestrate skill keeps the main checkout on `main` and checks out PR branches only in
`git worktree add` worktrees, and tells its subagents to do the same; the `implementer` works on
agent rules always in its own worktree. Because a hook that was changed could also skip its own
check, the orchestrator checks it once more itself, directly before each merge, in the main
checkout: `git status --porcelain -- .claude scripts/guard` must print nothing and
`git diff --quiet origin/main -- .claude scripts/guard` must succeed – otherwise it merges
nothing more in that run.

#### The founder gate

`scripts/guard/gate.mjs` decides which PRs only you merge, by phase. Its `PHASE` is
`before-beta` now; the beta-switch PR, which you merge, sets it to `beta`. The merge guard leaves
a PR to you when it changes:

- **in every phase,** a founder path: agent rules (`.claude/` at any depth, `scripts/guard/`,
  `scripts/project-sync/`, `.github/`, every `CLAUDE.md`, a `patches/` folder at any depth, …),
  license files at any depth (`LICENSE`, `LICENCE`, with any extension, in any letter case),
  `CONTRIBUTING.md`, app identity (`app.json`, `app.config.*` and `eas.json` in `apps/heimro/`)
  and the plan (`docs/specs/` except the two spec files below, the ADR template). Since ADR-0033 the
  quality gates (`packages/config/`, `turbo.json`, `tsconfig*.json`, `vitest.config.*`,
  `jest.config.*`, `jest.setup.*`, `.prettierignore`) are the team's; the reviews and
  `pnpm guard` (no deleted tests, no skips) protect them. The exact lists are in `gate.mjs`, and
  `.github/CODEOWNERS` names the same paths.
  Paths are compared without letter case, a rename counts with both paths, and a path that is a
  founder folder's name itself (a link or submodule named `.claude`, `scripts/guard`, …) counts
  too – `pnpm guard` refuses every new symbolic link anyway;
- **in every phase,** any top-level key of a `package.json` other than `dependencies`,
  `devDependencies`, `peerDependencies`, `optionalDependencies` and `version` – `scripts`, `jest`,
  `pnpm` (overrides, patches), `engines` and the rest can change what the checks run or how
  packages install – or a `package.json` that is not readable JSON. Dependency and version
  changes stay with the team;
- **in every phase,** an ADR (not the template) whose `Founder gate` line is not exactly `no` –
  `yes – <reason>` (a founder topic, and from the beta on `yes – data-critical (beta)` for an ADR
  that changes the schema, a migration, the backup format or the spec's "Data model") or a
  missing or unreadable line –, a deleted or renamed ADR, and an edit of an ADR that is decided
  at the merge base (the same rule as `adr-approval`, which fails on it anyway). The architect
  sets the line (see [Approving an ADR](#approving-an-adr));
- **in every phase,** a scope change in the spec (ADR-0024, your decision of 2026-12-05). An
  existing `docs/specs/<product>/spec.md` or `README.md` is not a founder path by its path; the
  gate reads it at the merge base and the head. Every change to `README.md` is scope. In
  `spec.md` the team may change only the feature bodies (`### F<n> <title>` under "MVP
  features", with their `####` subsections), "Screens and navigation", "Core flows", "Edge cases
  and error handling", "Detailed acceptance criteria" and, before the beta, "Data model" – and
  only in plain text: a heading inside a list or quote, a Setext underline or `---`, raw HTML, an
  unclosed code fence or a link reference definition makes the change scope, because a renderer
  could show other sections than the gate sees. A changed heading structure (a feature or
  section added, dropped, renamed or moved) and every other section are scope; from the beta on
  "Data model" is yours outright. A new, deleted or renamed spec file, a new product folder and
  every other file under `docs/specs/` stay founder paths. A "Data model" change always gets the
  architect's compatibility review. A team-only spec PR still waits for you when it refers to an
  `idea` issue: the merge guard reads its title, body, commit messages and timeline on GitHub
  (`scripts/guard/founder-decision.mjs`) and leaves it to you on an `idea` label, more than 10
  referenced issues (fail-closed: the guard reads at most 10, so a spec PR that names more falls
  back to you even without an idea), or any read that fails or takes too long. A spec PR merges
  only through
  `gh api -X PUT repos/nordbriselabs/heimro/pulls/<n>/merge -f merge_method=squash -f sha=<head SHA>`,
  whose `sha` GitHub checks, never through the MCP tool, which passes no expected head on (the
  merge guard refuses it). After the first spec PR the team merges,
  the run report says once whether GitHub asked for your code owner review there – it must not
  (ADR-0024, point 6). A scope change always waits for you (ADR-0033; see
  [Founder decisions in spec PRs](#founder-decisions-in-spec-prs));
- **from the beta on,** also the data-critical paths: `packages/home-core/drizzle/`,
  `packages/home-core/src/backup/` and `apps/heimro/services/backup/`. `docs/adr/` is no longer
  among them (ADR-0033): the `Founder gate` line decides in every phase.

The hook reads each `package.json`, ADR and spec file at the merge base and at the PR's head –
the change a squash merge applies to `main` – and blocks when git cannot read them.

The paths are also in `CODEOWNERS`, so the ruleset on `main` enforces them. The content checks
(`package.json` keys, the ADR line, the spec sections) are not: the ruleset knows only paths, and
there is no CI job for them. They protect against accidents, like the rest of the merge guard, and
are not part of the boundary. `CODEOWNERS` lists `/docs/specs/*/spec.md` and
`/docs/specs/*/README.md` without an owner after `/docs/specs/`, so those two files no longer
need your code owner review – you accepted that their scope is then guarded only by the merge
guard and the reviews (ADR-0024 → "`CODEOWNERS` and the ruleset"). `CODEOWNERS` is
case-sensitive: a `SPEC.md` keeps your review, but variants such as
`docs/specs/.CLAUDE/spec.md` or `docs/specs/Patches/README.md` match the owner-less lines and not
the `.claude` and `patches` lines after them, so they have no code owner; only the merge guard,
which compares paths in lower case, keeps them with you.

No founder path needs a live session any more (ADR-0033): an unattended run may prepare a change
to any of them, the agent rules included, and it waits for your merge.

`node scripts/guard/cli.mjs founder-paths <branch>` is the gate command the orchestrator runs on
a PR branch – directly, not through `pnpm`, so a root `package.json` or `.npmrc` that differs from
`main` cannot swap the command (`pnpm guard:founder-paths <branch>` is the same for you). It
fetches `main` and the branch fresh, compares them like a squash merge
(`origin/main...origin/<branch>`, renames with both paths) and prints one JSON line with the
founder reasons (`founder`) and the commit it checked (`head`). Exit 0 means clean (`founder`
empty), 1 with the JSON line a hit; any other exit code,
or no JSON line, is an error (it uses 2: guard code that fails to load, invalid branch name,
failed fetch, unknown branch). The orchestrator tries once more after a fetch failure or an
outdated `main` before it treats the gate as failed. It runs the rules of the checkout it lives
in and refuses to run while that checkout's `scripts/guard/` differs from `origin/main`, so a PR
branch cannot check itself with its own rules – run it from the main checkout on an up-to-date
`main`. Like the merge guard, that refusal protects against accidents: code run from a PR branch
can print anything.
`node scripts/guard/cli.mjs gate [--base <ref>] [--head <ref>]` reports the same for local refs,
without fetching or that check. With `--pr <n>` (and `--head` set to the PR's head commit) it also
runs the merge guard's GitHub checks for PR `<n>` and prints
`{"phase", "founder", "scope", "decisions"}`. Scope changes are always in `founder`, with or
without `--pr` (ADR-0033): `scope` and `decisions` stay empty until a follow-up removes them,
and the orchestrator treats a non-empty `scope` like `founder` anyway (below).

### Founder decisions in spec PRs

**Since ADR-0033, a scope change in the spec is a PR you merge.** The team no longer writes the
record of founder decisions described below, the `pr-reviewer` flags one as a must-fix finding,
and the merge guard and `gate --pr` treat every scope change as founder, whatever record a PR
carries. The guard's code for the record (`scripts/guard/decision-record.mjs`,
`founder-decision.mjs`) is still there but no longer lets the team merge scope changes; a
follow-up PR removes it. Until then this section describes what that code checks.

A scope change in an existing `docs/specs/<product>/spec.md` or `README.md` – the decision table,
"Roadmap after the MVP", the milestone list, an answered open question – used to merge after
review without you when each change was backed by your own comment on GitHub that the merge
guard can verify (ADR-0024, point 3, variant B). From the beta on, "Data model" stays yours
outright.

**The record.** The PR description (CRLF and lone CR read as LF) has a section whose heading line
is exactly `## Festgehaltene Gründer-Entscheidungen`, up to the next `## ` line. Every non-empty
line in it is `- <link>`, optionally followed by ` – <note>` (en dash; no other URL, no `<`, `>`,
`[` or `](` in the note, and it does not start with `/`), where the link is
`https://github.com/nordbriselabs/heimro/issues/<n>#issuecomment-<id>` or
`…/pull/<n>#issuecomment-<id>`: 1 to 20 links, each once. Any other line, a second such heading
(also a look-alike), or a missing one makes the record invalid. A citation in the spec text such
as "(founder decision 2026-12-04)" proves nothing and never carries a scope change.

**Threads that count.** The PR's own thread, and the thread of each issue named by a whole line
`Closes #N` (also `Fixes`/`Resolves` and their forms, any letter case, nothing else on the line)
that is open and not a pull request – at most three. For a PR that changes `docs/specs/`, a
closing keyword in any other form (a URL, `owner/repo#N`, `GH-N` anywhere on the line,
`Closes: #N`, mid-line, or a keyword at the end of a line with a reference at the start of the
next), a line that names a pull request or a closed issue, and an issue the PR's timeline reports
as `connected` but no such line names, make the PR yours. So does an HTML comment (`<!--`) or code
fence that touches a binding line, the record's heading or a line of the record (GitHub links
nothing from there and shows no record; the comments of the PR template elsewhere do not matter;
a fence closes only with a line of the same character, at least as long, followed by nothing but
whitespace). Raw HTML that may hide what follows – `<!` with a letter, `<![CDATA[`, `<?`,
`<script`, `<style`, `<textarea`, `<pre`, `<details` – or a backtick run with a backtick in its
info string, on or before such a line, makes the PR yours as well. The squash merge copies every
commit message into the commit on `main`, where a closing keyword closes an issue as well: a line
of the PR title or of any commit message with a closing keyword in any form (also a
Conventional-Commit subject such as `fix: #12 …`) may name only counted issues as `#N` – another
issue, `owner/repo#N`, `GH-N` or a URL there, or a line longer than 1,000 characters, makes the
PR yours.

**Each link** is read by its ID and counts only when it is in a counted thread, `html_url` and
`issue_url` match the link exactly, the author is your account (user ID `22710627` and login
`Waschndolos`, type `User`, not posted through an app), it was created at or after
`2026-11-28T00:00:00Z` and never edited, its text has no `claude code` in any spelling and no
`claude.ai/code` or `claude.com/claude-code` – also after invisible characters (format
characters, combining marks, variation selectors), HTML entities such as `&nbsp;`, HTML
comments, HTML tags and Markdown marks (`*`, `_`, `~`, backticks) are taken out and Markdown
links are read as their text – and its first line starts with `Entscheidung:` (exactly so, ASCII
colon). Look-alike letters from other scripts (homoglyphs) are not folded: the footer check is a
second line, and the real control is that the comment's author is your account by user ID and
login, which no agent can post as.

**Later founder activity.** Every comment in a counted thread, every review and every review
comment of the PR by your ID or login counts with its latest time (created or edited; for a
review, submitted). One at or after the oldest linked decision blocks the team merge unless a
linked decision was created strictly after it. A review without a readable `submitted_at` always
blocks. A review of yours that requests changes blocks whatever decisions follow; it counts as
replaced only when it now shows `DISMISSED` and the PR's timeline shows you dismissed it, or when
you approved strictly after it – both by your user ID and exact login. `COMMENTED` and `PENDING`
reviews never replace it.

**Where it is checked.** The merge guard reads all of this at merge time for the head it merges
(`--match-head-commit` or `sha`; GitHub must report that head for the PR), with the limits of
[Reads of the merge guard](#reads-of-the-merge-guard); any failed read, cap or the deadline leaves
the PR to you. The orchestrator runs the same code with `gate --pr <n>` (above). Only these two
drop scope reasons; no label or flag opens this path. Directly before the merge the orchestrator
posts an agent comment on the PR (`<!-- decision-log <head SHA> -->`) that lists the verified
links with their `created_at`; if that post fails, it does not merge in that run. If the merge is
then refused, the comment stays – a log, never a decision. The run report lists the links of a
merged PR too.

**What the reviewers judge.** The guard proves that unedited, marked comments of yours are linked
in the right threads and that no later activity of yours is unanswered – not that they decide
what the PR changes. The `pr-reviewer` checks that every scope change in the diff is covered by
what a linked comment decides, and nothing beyond it; a change no link covers, or an unclear
comment, is a must-fix finding. A comment that asks to wait or to change something never counts
as a decision, whatever its first line says. The pre-review comment lists the links it confirmed
for its head, and before the merge the orchestrator checks that the record in the PR body equals
that list, link for link.

**For you, in plain words.** Today you merge every scope change yourself, so none of this needs
your attention. What the remaining code would accept, were it still used: a decision the team may write into the spec is a
normal comment (not
a review, not an inline code comment) on the PR or on the open issue it closes, whose first line
starts with `Entscheidung:` (exactly so, with the colon). Editing it voids it – post a new one
instead. Anything you write later on the PR or that issue – a comment, a review, an inline
comment, or an edit of an older comment – stops the team merge until you post a new comment
starting with `Entscheidung:` after it (it may simply confirm the earlier one), or you merge
yourself. A review with "Request changes" keeps holding until the team's fix round is confirmed or
you withdraw it; a new `Entscheidung:` alone does not lift it, and for a team merge you approve the
PR or dismiss that review, and then post a new `Entscheidung:` comment (or merge yourself); an
inline reply does not count.

Not detected by the guard – write a new comment that says what you want instead (a new comment
stops the team merge as above):

- hiding a comment (delete it, or write a new comment that withdraws it);
- an edit of a review's text;
- an edit of the PR description or of the issue's description – the guard counts only comments
  and reviews as your activity;
- dismissing a review: the guard sees no time for it, so a dismissal after the newest linked
  decision does not stop the team merge when the change request itself was older than that
  decision. Dismiss only what you want lifted.

#### Reads of the merge guard

`scripts/guard/founder-decision.mjs` reads GitHub with `gh api --hostname github.com --method GET`
through an argument array (no shell), only fixed endpoints of this repository with numbers
checked as digits: the PR, its commits, reviews and review comments; an issue, its timeline and
comments; one issue comment by ID. Lists are read with `per_page=100`, at most 10 pages each; at
most 100 reads per check; answers up to 1 MB; a PR body up to 65,536 characters; `GH_HOST`,
`GH_REPO` and `GH_ENTERPRISE_TOKEN` are removed from gh's environment and `GH_PROMPT_DISABLED=1`
set. All reads of one check share a 45-second deadline (the hook has 90): before each call the
guard checks the time left, refuses at 0 ms or less, and otherwise gives the call at least 1 ms
(Node reads 0 as no timeout). HTTP 403 and 429, any non-zero exit, a timeout, non-JSON or an
unexpected shape is a failed read; the message names the endpoint and the status, never a
response body.

### Limits of the merge guard

- **It reads the command line, not what runs.** Not covered: script files and `package.json`
  scripts, interpreter one-liners (`python -c`, `node -e`, … – only `api.github.com` is caught
  there), aliases from git's config or your shell profile, a program name built from variables,
  `GH_REPO` set only in your shell profile, the PowerShell tool on Windows, and
  `.claude/settings.local.json` (`disableAllHooks`, extra permissions; editing it asks you
  first).
- **Cloud merges check less than `gh pr merge`.** The tool takes no expected head, so the hook
  cannot pin the head it checked. A push between the check and the merge is caught only as far as
  the ruleset goes: while the new head's required checks are pending, GitHub refuses the merge,
  and a founder path in `CODEOWNERS` still needs your approval – but the content checks
  (`package.json` keys, the ADR line) do not run again. The `gh api` merge form pins the head
  with `sha`, so GitHub refuses it after such a push. Therefore spec PRs merge only with the
  `gh api` form: the spec content and the decision record the guard checked must be the ones
  merged. For both cloud forms the hook does not ask
  GitHub whether the PR comes from a fork or targets `main`; a PR into another branch does not
  change `main`, and one from a fork still needs the ruleset's checks.
- **The `Founder gate` line is the architect's call.** The hook trusts it; `pr-reviewer` checks
  it, and a wrong `no` is a must-fix finding. For an ADR with `no`, the `pr-reviewer` and the
  `architect`'s compatibility part are what protect the data on devices. The offline check of
  new dependencies is an instruction too: the hook does not enforce it.
- **`gh api` writes to issues, pull requests, milestones and labels pass in cloud sessions.** The
  hook blocks merges, approvals, files from elsewhere, endpoints it cannot read and
  [changes to settings and access](#the-merge-guard), but lets the other writes on issues, pull
  requests, milestones and labels through when the session acts as the bot – also deleting a
  milestone or a label. The settings check reads words in the endpoint, the GraphQL text and the
  MCP tool name: a mutation name it does not know, or an MCP server whose name lacks `github`,
  gets past it. The ruleset, and `nordbrise-agent` holding no admin right on the repository, stay
  the boundary. That cloud sessions write with `gh api` only as
  [GitHub in cloud sessions](#github-in-cloud-sessions) lists and never delete a milestone is an
  instruction (`CLAUDE.md` → "Guardrails"), not enforced.
- **The file check stops slips, not a deliberate leak.** A secret first copied or linked into
  `/tmp` (`cp ~/.config/gh/hosts.yml /tmp/x`, in this call or an earlier one), or a file swapped
  after the check, is sent. All of the main checkout and of `/tmp` is allowed, untracked files
  included. Only `gh api` is checked: `--body-file` of `gh issue|pr comment` and `gh pr create`,
  `gh release create --notes-file` and `gh gist create` are not – in cloud sessions gh's
  porcelain is refused anyway. `.claude/settings.json` denies `gh pr review … --approve` but not
  the short `-a`; the hook does not check `gh pr review` either. The ruleset ignores an author's
  own approval and needs your code-owner review.
- **Not yet covered,** see [#106](https://github.com/nordbriselabs/home-platform/issues/106):
  shells that read commands from stdin (`… | sh`, `sh <<EOF`, `bash <<< '…'`), `env -S`, `watch`,
  `ssh host '…'`, other wrappers such as `find -exec`, `tmux`, `screen` and `caffeinate`, the
  inside of `${…}` and `$((…))`, reading the credential files with other programs
  (`cat ~/.git-credentials`, `cat ~/.config/gh/hosts.yml`), and printing a token from the
  environment with `printenv` or `env`.
- **False alarms:** a command that only mentions `gh pr merge`, `git push … main` or
  `api.github.com` as text, for example in `echo`, is blocked too, and so are the file tools of
  any MCP server named `push_files`, `create_or_update_file` or `delete_file` when called without
  a branch. Commit messages in a heredoc or file (`git commit -F`) are not.
- **A plain `git push`** asks git where the branch goes, in the checkout that `cd`, `pushd`,
  `git -C`, `env -C` and `sudo -D` lead to. If the hook cannot tell – after `cd` without a plain
  path (`cd`, `cd -`, `cd ~…`, a variable), a `cd` in a subshell, substitution, pipeline or the
  background, a `cd` behind `builtin`, `command` or `eval`, `popd`, a branch switch earlier in
  the command (see above), with `--git-dir`, `--work-tree`, `-c` or `--config-env`, when the
  command sets `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR` or a `GIT_CONFIG…` variable, on an
  attached machine, or when git fails or times out – the push is blocked; name the branch:
  `git push origin my-branch`.
- **Prompts:** the hook's git calls never wait for a password prompt (`GIT_TERMINAL_PROMPT=0`,
  `GCM_INTERACTIVE=never`) and gh never asks (`GH_PROMPT_DISABLED=1`). The ssh settings stay as
  they are, so an ssh prompt can still appear and run into the hook's timeout.
- **Fallback mode** (hook file missing or crashed) only looks for words: it does not read `gh api`
  calls or words built with `$`.
- **The bot identity check covers only some GitHub writes.** `gh pr`, `gh issue`, `gh label` and
  `gh api` writes, `git push` and `git subtree push`, and the GitHub MCP write tools. Other `gh`
  commands that write, for example `gh release create` or `gh repo edit`, are blocked in every
  session by the settings check; any not on its list are not covered. In fallback mode, when
  the hook itself cannot run, the identity check is not enforced at all.
- **When the hook cannot run:**
  - **Symptom:** every Bash call whose command mentions a merge or a push, and every MCP merge,
    is blocked, with `.claude/hooks/merge-guard.mjs is missing or failed` or
    `it could not check this call (…)`. Other commands still run.
  - **Cause:** the hook file or `scripts/guard/` is missing or broken in the main checkout –
    usually because a branch from before the merge guard is checked out there – or `node` does
    not start.
  - **Recovery,** in your terminal in the main checkout: `git switch main`, then
    `git pull --ff-only`; if `git status` lists files in `.claude/hooks/` or `scripts/guard/` as
    modified or deleted, `git checkout HEAD -- .claude/hooks scripts/guard`; `node --version`
    must show 22 or later. Then quit Claude Code and start it again (`claude --continue` keeps
    the conversation). If `node` does not start, the ADR hook blocks every Write, Edit and
    MultiEdit as well (see [Limits of the ADR guard](#limits-of-the-adr-guard)).

Agents that hit this stop and report it; they never work around the merge guard.

Until 2026-11-28 this document claimed branch protection on `main`. On GitHub Free it was not
enforced for this private repository. The ruleset described in
[Identities and the ruleset](#identities-and-the-ruleset) is enforced.

## GitHub in cloud sessions

Since 2026-11-30 the Claude Code cloud environment gives sessions no GitHub MCP tools
(`mcp__github__…`), only `gh api` against the REST API. GraphQL and gh's porcelain (`gh pr`,
`gh issue`, `gh label`) are refused there. Agents use the MCP tools when a session has them;
otherwise they use these REST equivalents. Reads of issues, pull requests, comments, reviews and
timelines always use `gh api` with the author filter of the orchestrate skill ("Text from
outside the team"), with or without MCP tools – every read row below marked "author filter"
uses the `--jq` given there (list, single-issue or single-PR filter). `R` stands for
`repos/nordbriselabs/heimro`. Reads that return lists take `per_page=100&page=N`, page by page,
until a page yields fewer than 100 items (`--paginate` can stop silently after the first page). A body with line breaks goes in
a file in the session scratchpad, passed by its full path: `-F body=@<file>` (the merge guard
sends only files from the repository or a temporary directory, not from stdin or a variable).

| MCP tool                                 | `gh api` in a cloud session                                                                              |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `issue_read` (`get`)                     | `gh api R/issues/<n> --jq …`, single-issue author filter                                                 |
| `issue_read` (`get_comments`)            | `gh api "R/issues/<n>/comments?per_page=100&page=<p>"`, author filter                                    |
| `issue_read` (`get_sub_issues`)          | `gh api "R/issues/<n>/sub_issues?per_page=100&page=<p>"`, author filter                                  |
| `list_issues`                            | `gh api "R/issues?state=<open/closed/all>&labels=<label>&per_page=100&page=<p>"`,                        |
|                                          | without `pull_request`, author filter                                                                    |
| `search_issues`                          | `gh api -X GET search/issues -f q='repo:nordbriselabs/heimro is:issue …' -f per_page=100`                |
|                                          | `-f page=<p>`, author filter on `.items[]` (lags a few seconds)                                          |
| `issue_write` (create)                   | `gh api -X POST R/issues -f title=… -F body=@<file> -f 'labels[]=…'`                                     |
| `issue_write` (labels, state, milestone) | `gh api -X POST R/issues/<n>/labels -f 'labels[]=<label>'` adds one label;                               |
|                                          | `gh api -X DELETE R/issues/<n>/labels/<label>` removes one; `-X PATCH R/issues/<n>`                      |
|                                          | with `-f state=closed` or `-F milestone=<number>`                                                        |
| `sub_issue_write`                        | `gh api -X POST R/issues/<parent>/sub_issues -F sub_issue_id=<issue id, not number>`                     |
| `add_issue_comment`                      | `gh api -X POST R/issues/<n>/comments -F body=@<file>` (PRs too)                                         |
| `get_label`                              | `gh api R/labels/<label>`                                                                                |
| `list_issue_types`                       | `gh api orgs/nordbriselabs/issue-types`                                                                  |
| `list_pull_requests`                     | `gh api "R/issues?state=open&per_page=100&page=<p>"`, the items with `pull_request`, author filter       |
| `pull_request_read` (`get`)              | `gh api R/pulls/<n> --jq …`, single-PR author filter (author, draft, base, head SHA, `own_repo` –        |
|                                          | `true` only for a head in `nordbriselabs/heimro`; `mergeable` is `null` until computed)                  |
| `pull_request_read` (files, diff)        | `gh api "R/pulls/<n>/files?per_page=100&page=<p>"`, or `git diff` on the fetched head; only for          |
|                                          | PRs by the team or `dependabot[bot]`                                                                     |
| `pull_request_read` (reviews, comments)  | `gh api "R/pulls/<n>/reviews?…"`, `gh api "R/pulls/<n>/comments?…"`, author filter (review comments      |
|                                          | with the variant that keeps `in_reply_to_id`)                                                            |
| `pull_request_read` (review threads)     | `gh api R/pulls/<n>/ccr/review_threads`, only id, resolved state, id and author of the first             |
|                                          | comment (no bodies)                                                                                      |
| `pull_request_read` (checks)             | `gh api "R/commits/<head SHA>/check-runs?per_page=100&page=<p>"`                                         |
| `create_pull_request`                    | `gh api -X POST R/pulls -f title=… -f head=<branch> -f base=main -F body=@<file> -F draft=true`          |
| `update_pull_request` (title, body)      | `gh api -X PATCH R/pulls/<n> -f title=… -F body=@<file>`                                                 |
| `update_pull_request` (`draft: false`)   | `gh api -X POST R/pulls/<n>/ccr/ready_for_review`                                                        |
| `update_pull_request` (`draft: true`)    | `gh api -X POST R/pulls/<n>/ccr/convert_to_draft`                                                        |
| `pull_request_review_write`,             | `gh api -X POST R/pulls/<n>/reviews --input <file.json>`, the file                                       |
| `add_comment_to_pending_review`          | `{"event":"COMMENT","body":"…","comments":[{"path":"…","line":12,"side":"RIGHT","body":"…"}]}`:          |
|                                          | one call with the review and all its inline comments; never `"event":"APPROVE"`                          |
| `add_reply_to_pull_request_comment`      | `gh api -X POST R/pulls/<n>/comments/<comment id>/replies -F body=@<file>`                               |
| `resolve_review_thread`                  | `gh api -X POST R/pulls/<n>/ccr/comments/<comment id>/resolve`, one call per thread                      |
| `get_job_logs`                           | `gh api R/actions/jobs/<job id>/logs`                                                                    |
| `actions_list` (`list_workflow_runs`)    | `gh api "R/actions/workflows/<file>.yml/runs?per_page=100"`                                              |
| `merge_pull_request`                     | exactly `gh api -X PUT R/pulls/<n>/merge -f merge_method=squash -f sha=<head SHA>`, with `R` written out |
| `run_secret_scanning`                    | no REST equivalent: the `security-reviewer` scans the diff itself and says so                            |

The `ccr/…` endpoints are the cloud environment's own stand-ins for what GitHub offers only in
GraphQL; they work only in cloud sessions. The rules stay the same as with the MCP tools: label
writes re-read the labels right before and after the write, nobody edits or deletes a comment or
review (the merge guard blocks PATCH, PUT and DELETE on them), and nobody approves a PR or turns
on auto-merge. The merge form is checked like the MCP merge (see
[The merge guard](#the-merge-guard)); every other `gh api` merge is blocked.

## Identities and the ruleset

- **The bot `nordbrise-agent`.** A GitHub account with the **Write** role on `heimro`, org
  member, not owner. The claude.ai GitHub connection of your account uses it, so every cloud
  session opens PRs and comments as `nordbrise-agent`, not as you. Because the author is the bot,
  you can approve its PRs, which GitHub does not allow for your own PRs. Local sessions need a
  one-time setup to act as the bot too: see [Local sessions](#local-sessions).
- **Plan.** The organization is on GitHub Team, which enforces rulesets on private repositories.
- **The ruleset on `main`** (set by you on 2026-11-28):
  - Target: the default branch, status active. Bypass: only "Repository admin", for pull
    requests.
  - Restrict deletions and block force pushes.
  - Require a pull request with **0 approvals**, dismiss stale approvals, require review from
    code owners, require conversation resolution, allow only squash merges.
  - Required checks: `check`, `guardrails`, `adr-approval`. Branches need not be up to date.
- **Code owners.** `.github/CODEOWNERS` assigns the founder paths to `@Waschndolos`. With
  "require review from code owners", a PR that touches one of them cannot merge without your
  approval; other PRs need none. The data-critical paths join the file at the beta switch.
  A product's `spec.md` and `README.md` have no owner (ADR-0024, see "The founder gate").
  `CODEOWNERS` is case-sensitive, the merge guard is not.
- **One setting for you after this PR is merged:** GitHub → Settings → General → Pull Requests →
  tick **Automatically delete head branches**.

## Local sessions

Cloud sessions act on GitHub as `nordbrise-agent`. A local Claude Code session on your machine
uses your own `gh` login, so an agent comment there would look like your decision. Therefore a
SessionStart hook (`.claude/hooks/github-identity.mjs`) runs `gh api user --jq .login`, stores the
login for the session in `.git/claude-identity/<session id>` of the main checkout (`unknown` when
it cannot be read; nothing in cloud sessions), and tells the session which identity it has:

- `GitHub identity: nordbrise-agent. Agents in this session may write to GitHub.` – the agents
  may write.
- `GitHub identity: <login>, not nordbrise-agent. …` – the agents write nothing to GitHub (no
  pull requests, comments, labels, pushes) and ask you to set up the bot login.
- Cloud sessions get no notice.

The notice is for information. The **merge guard enforces** it: in a session where
`CLAUDE_CODE_REMOTE` is not `true` it blocks every GitHub write unless the stored login for that
session is `nordbrise-agent` – a missing file blocks too. GitHub writes are `gh pr` and
`gh issue` with any subcommand but `view`, `list`, `status`, `diff`, `checks` and `checkout`
(`create`, `comment`, `edit`, `close`, `reopen`, `ready`, `review`, `merge`, `lock`, …), every
`gh label` but `list`, `gh api` with a method other than GET or a GraphQL mutation, every
`git push`, and every tool of a GitHub MCP server but the reads (`get_…`, `list_…`, `search_…`,
`…_read`). On an attached machine it blocks them in every session: the guard cannot see that
machine's login. The files stay in `.git/`, one per session; deleting them is safe.

One-time setup, so that local sessions in this checkout use the bot:

1. Log in as the bot into a separate `gh` config folder (choose HTTPS; sign in as
   `nordbrise-agent`):

   ```sh
   GH_CONFIG_DIR="$HOME/.config/gh-nordbrise-agent" gh auth login
   ```

2. Create `.claude/settings.local.json` in the main checkout (it is not committed) with the
   absolute path of that folder:

   ```json
   { "env": { "GH_CONFIG_DIR": "/home/<you>/.config/gh-nordbrise-agent" } }
   ```

3. Let only that `gh` login answer `git` for github.com: clear any other credential helper for
   it (a keychain or Git Credential Manager would still send your token), then make `gh` the
   helper with the bot's config folder:

   ```sh
   git config --global credential.https://github.com.helper ''
   GH_CONFIG_DIR="$HOME/.config/gh-nordbrise-agent" gh auth setup-git
   ```

4. Start a new session. The notice must say `GitHub identity: nordbrise-agent`.

What the notice and the stored login cover: `gh`, and `git` over HTTPS – step 3 makes the bot's
`gh` the only credential helper for `git` on github.com. It does not cover a remote over SSH or a
GitHub MCP server configured locally with your token; both would still act as you. So locally the
`origin` remote must use HTTPS, and no GitHub MCP server with your token may be configured for
this repository.

Which sessions get the rule: a session counts as a cloud session only when `CLAUDE_CODE_REMOTE`
is `true`. In every other session, agents write to GitHub only when the notice
`GitHub identity: nordbrise-agent` is in context. A subagent, which may not see the notice, writes
to GitHub only when its caller says so; otherwise it returns its findings to its caller.

For your own `gh` use outside Claude Code nothing changes; `git` on github.com in your own
terminal gets its credential from your own `gh` login after step 3. The autopilot runs only in the cloud.

## The team

| Agent / skill       | What it does                                                             | Changes files? | Model   |
| ------------------- | ------------------------------------------------------------------------ | -------------- | ------- |
| `/orchestrate`      | Tech lead: tends and merges PRs, sets and picks `ready`, runs the others | via the others | session |
| `spec-writer`       | Specs, user stories, acceptance criteria in `docs/specs/`                | docs           | sonnet  |
| `architect`         | Plans, task breakdown, drafts and decides ADRs, compatibility review     | docs           | opus    |
| `implementer`       | One issue = one small PR, clean code, ≥ 80 % coverage; later fixes       | code           | session |
| `test-engineer`     | Tests, coverage gaps, data integrity and error paths, bug tests          | tests          | sonnet  |
| `brand-designer`    | Theme, screens and assets from `corporate-identity`                      | app UI         | sonnet  |
| `pr-reviewer`       | Pre-review, main focus ease of use and error messages; CLAUDE.md, ADRs   | no             | opus    |
| `security-reviewer` | Security review outside tier `docs`; secrets, user data, dependencies    | no             | opus    |
| `pr-maintainer`     | Merges `main` into team PRs, resolves mechanical conflicts               | merges only    | session |
| `/autopilot`        | Your handle: "Stopp", "Weiter", status, the daily report, talking to PM  | GitHub only    | session |
| `project-manager`   | Plans milestones into issues, labels, board data, ready queue            | GitHub only    | sonnet  |

The architect reviews compatibility automatically when a PR touches `packages/home-core/src/`,
`packages/home-core/drizzle/`, `apps/heimro/services/backup/` or the format of anything stored or exported (files, backup, PDF export, `change_log`). Its verdict
`Incompatible – needs founder decision` lands with you as `needs-decision`.

### Review tiers (ADR-0038)

The orchestrator picks the reviews by the files a PR changes at its current head – again on every
new head, and the higher tier when unsure:

| Tier       | When                                                                                                                                                                                                                                                           | Reviews                                                                                          |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `docs`     | Only `.md` files under `docs/` (renames by old and new path) – not `docs/adr/`, `docs/agent-team.md`, `docs/architecture.md`, no founder path of `scripts/guard/gate.mjs` (`CLAUDE.md`, `CLAUDE.local.md`, a `.claude` folder, …), not the spec's "Data model" | `pr-reviewer` alone (Sonnet, except for spec PRs), which also checks for secrets and user data   |
| `standard` | Everything that is neither `docs` nor `full` – app code, ADRs, `.claude/`, scripts, CI, dependencies                                                                                                                                                           | `pr-reviewer` and `security-reviewer`, in parallel                                               |
| `full`     | What needs the architect's compatibility review – `packages/home-core/src/`, `packages/home-core/drizzle/`, `apps/heimro/services/backup/`, stored or exported formats, "Data model", Drizzle version bumps                                                    | `architect` and `security-reviewer` in parallel, then `pr-reviewer` with the architect's verdict |

Outside tier `docs`, the security-reviewer runs on every PR and again after every push.

### When an ADR is needed (ADR-0038)

Only for one of your five topics; a change to the schema, a migration, a stored or exported format,
where data is stored, what a migration, backup or restore keeps on failure, or the `home-core` API;
a new runtime dependency; or a change to a decided ADR. Every other decision is written under
"Entscheidungen" in the PR body. An ADR with `Founder gate: no` and no new runtime dependency comes
in the same PR as the code it decides – one PR, one review cycle, no issue waiting on a separate ADR
PR.

### The security-reviewer's verdict

The security-reviewer runs again after every push on a PR outside tier `docs`.
Its first line is `Security: clean`, `Security: <n> finding(s)` or
`Security: incomplete – <what was not checked>` when a required check could not run (for example
`pnpm audit` on a PR that changes a `package.json` or `pnpm-lock.yaml`). Any first line other
than exactly `Security: clean` or `Security: <n> finding(s)` – `incomplete`, a garbled line, no
answer – counts as an incomplete review: the PR is not marked ready and not merged, and the review
runs again in the next run. Each item is a
`Finding (<critical|high|medium|low>)` – a concrete flaw – or a `Suggestion` (hardening without a
concrete flaw). Every finding blocks, at every severity; agents never waive, downgrade or defer
one. The fix loop applies (two rounds, then the PR stays a draft as "festgefahren"). It also runs `pnpm audit --prod`: a
known vulnerability in a production dependency is a finding; an advisory whose only paths
(`pnpm why`) run through test tooling such as `jest` or `@testing-library/*` counts as dev
tooling, not production. If this PR introduced it, it blocks
the PR; if it was already on `main`, it does not block this PR and the orchestrator files a
`security` issue for it (one per advisory). Suggestions go into the pre-review comment and do not
block.

You can also call any agent directly in a session, for example "Let the spec-writer refine F5" or
"Let the project-manager give a board status".

**Not there yet** (add when needed): a release and CI engineer (EAS builds, store submission,
Dependabot) – needed for issue #15; QA / E2E with Maestro – before M2; a retro role that turns your
recurring review comments into rules – after the first weeks; compliance and store texts – M9.

## When something is stuck

| You see                                                  | What it means                                                                                                                   | What to do                                                                            |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `adr-approval` red                                       | a `Proposed` ADR the architect has not decided                                                                                  | the next run decides it, or run `/orchestrate`                                        |
| `guardrails` or `check` red for a while                  | no run has picked it up yet                                                                                                     | the next run fixes red CI first, or run `/orchestrate`                                |
| PR labelled `needs-decision`                             | it touches one of your five topics, or the team cannot rule out data loss                                                       | read the PR comment, answer as yourself, remove the label                             |
| a draft listed as "festgefahren"                         | two fix rounds did not settle it                                                                                                | read the PR comment; comment to have the team try again, or close the PR              |
| an assumption under "Getroffene Annahmen" is wrong       | the team decided outside your five topics                                                                                       | add `on-hold` or comment on the PR                                                    |
| a PR stays a draft                                       | in work, waits for an answer, stuck after two fix rounds, or a run stopped                                                      | see "Entwürfe" in the run report                                                      |
| a draft listed as "Lauf vor Schritt 11 beendet"          | a run stopped before finishing it                                                                                               | nothing – the next run finishes it; add `on-hold` to keep it as it is                 |
| a ready PR is a draft again                              | a fix round runs on it (red CI or your comments), or its merge was refused                                                      | nothing – ready again once it is clean; a refused merge: next row                     |
| a PR listed as "Merge abgelehnt"                         | the merge guard, a permission rule or GitHub refused the merge                                                                  | a check failure or "not mergeable" is retried once; else comment on it, or merge it   |
| the team merged a PR you wanted to see first             | it was clean and the founder gate did not leave it to you                                                                       | add `on-hold` early next time; ask for a fix in a new issue, or for a superseding ADR |
| every run ends at once                                   | `autopilot-stop` is set, or another run holds the lock (younger than 6 hours)                                                   | remove the label to go on; a stale lock is taken over after 6 hours                   |
| `Autopilot` issue or labels missing                      | no open issue titled exactly `Autopilot`, or `autopilot-stop` / `autopilot-running` do not exist                                | create them (the autopilot setup); until then unattended runs do not start            |
| a Dependabot PR stays open                               | the team re-creates patch and minor bumps as its own PR and closes it after the merge; a major becomes an issue                 | see "Dependabot" in the run report                                                    |
| issue has `ready` but nothing happens                    | `on-hold`, `blocked`, `needs-decision`, run full, an epic, a team PR you closed, or its text asks for an exception to the rules | `/orchestrate plan` shows the reason; see "Übersprungen" in the run report            |
| the orchestrator started an issue you did not want now   | it met the Definition of Ready and had no `on-hold`                                                                             | add `on-hold` to keep the PR, or close the PR – both stop the issue                   |
| an idea is not picked up                                 | no or edited release comment, not yours, `on-hold`, question or wait, idea PR open, run full, PR closed, suspicious text        | see "Übersprungen"; comment `Idee freigegeben` + idea text, or answer the question    |
| Claude Code asks to edit agent, skill or guardrail files | an agent wants to change its own rules                                                                                          | decline unless you asked for it                                                       |
| an edit to an ADR is blocked                             | ADR hook: decided on `main`, or not the architect                                                                               | expected; supersede it, or ask the architect                                          |
| every Write, Edit and MultiEdit is blocked               | the ADR hook cannot run (`node`, hook file)                                                                                     | see [Limits](#limits-of-the-adr-guard)                                                |
| a merge or a push is blocked by the merge guard          | not the allowed form, or a check failed                                                                                         | expected; the message says which check – merge it yourself if needed                  |
| every Bash call that mentions a merge or push is blocked | the merge guard cannot run (hook, `scripts/guard/`, `node`)                                                                     | see [Limits](#limits-of-the-merge-guard)                                              |
| the run report lists "Probleme"                          | missing repo, secret or tool, a repeat failure, a refused merge or a taken-over lock                                            | fix the environment or answer in the linked thread                                    |
| `project-sync` red, or the board is out of date          | a board field or option is missing, or `PROJECT_TOKEN` is missing or expired                                                    | the run log names it; fix it as in [Project board](#project-board)                    |
| `project-sync` red: no permission or "not found"         | the bot has no access to the project, or the token's resource owner is not `nordbriselabs`                                      | Manage access in the project: `nordbrise-agent` at least Write; check the token       |

## Language

Issues, PR descriptions, pre-review comments and every other comment the team writes on GitHub
are in German, so you can read them at a glance. Code, identifiers, commit messages, docs, specs
and ADRs stay English. PR titles stay English Conventional Commits, because the squash merge turns
them into the commit message on `main`. Inside German text, the parts that tools read stay
English: `Depends on #N`, `Closes #N`, labels and anything in backticks.

## Where things live

| What                             | Where                                                                         |
| -------------------------------- | ----------------------------------------------------------------------------- |
| Rules for all agents             | `CLAUDE.md`, plus `CLAUDE.md` in each app and package                         |
| Agent definitions                | `.claude/agents/*.md`                                                         |
| Orchestrator                     | `.claude/skills/orchestrate/SKILL.md`                                         |
| Stop, status, daily report       | `.claude/skills/autopilot/SKILL.md`                                           |
| Permissions, ADR and merge hooks | `.claude/settings.json`, `.claude/hooks/`                                     |
| Guardrail checks and their tests | `scripts/guard/` (`pnpm guard`, `pnpm guard:adr`, `pnpm guard:founder-paths`) |
| CI                               | `.github/workflows/ci.yml`                                                    |
| Project board sync               | `scripts/project-sync/`, workflow `project-sync`                              |
| Decisions                        | `docs/adr/`                                                                   |
| Requirements                     | `docs/specs/<product>/`                                                       |
