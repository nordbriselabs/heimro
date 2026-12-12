# ADR-0024: Only scope changes in the spec wait for the founder

- **Status:** Accepted
- **Date:** 2026-12-05
- **Scope:** org (founder gate, merge guard, `CODEOWNERS`, agent rules)
- **Decided by:** architect (agent), 2026-12-05, after review by pr-reviewer, security-reviewer
- **Founder gate:** yes – it narrows what the founder gate covers: `docs/specs/` is a founder path
  in every phase today, and this ADR lets the team merge spec elaborations and verified records of
  founder decisions, and removes `spec.md` and `README.md` from `.github/CODEOWNERS`, so the ruleset
  on `main` no longer enforces them
- **Related:** founder decisions in a live session, 2026-12-05 (the rule; variant B for decision
  records; the `CODEOWNERS` trade-off for `spec.md` and `README.md`); #276 (closed by the
  implementation PR); #255 and #264 (the founder's examples); #268 (spec move
  to `docs/specs/heimro/`, [ADR-0023](0023-rename-app-to-heimro.md))
- **Review:** four fix rounds; the third and the fourth were exceptions the founder allowed for
  this ADR only, in the live session of 2026-12-05 (the orchestrate skill allows two)

## Context

Every change under `docs/specs/` waits for the founder's merge: `scripts/guard/gate.mjs` lists the
folder in `ALWAYS_DIRECTORIES`, and `.github/CODEOWNERS` lists `/docs/specs/`, so the ruleset on
`main` requires the founder's code owner review. With about 8 hours per week, the founder is the
bottleneck for spec PRs that only work out detail inside a feature already set (#255: setting keys
and value schemas for #112) or only write down what the founder decided (#264).

In the live session of 2026-12-05 the founder decided:

- Under `docs/specs/`, only **changes to scope** – features, milestones, their order – stay with
  the founder. **Elaborations within a feature already set** and **PRs that only record the
  founder's own decisions** are merged by the team after review. When in doubt a change stays with
  the founder.
- Records of founder decisions may change scope text – the decision table, "Roadmap after the
  MVP"/"Versions", the milestone list in `README.md` – and still be merged by the team, if each
  change is backed by a founder decision (variant B, chosen over a stricter variant that kept all
  such records with the founder).
- `spec.md` and `README.md` leave `CODEOWNERS`; the founder accepts that the ruleset then no
  longer enforces their scope content, and only the merge guard does.

The merge guard and unattended runs have to apply this without judgment, so the rule must be
mechanical, and "backed by a founder decision" must be checkable, not trusted. The spec of a
product is two files:

- `docs/specs/<product>/README.md` – the MVP scope summary (F1–F11), the milestone list M0–M9 that
  `plan-milestone` reads, and the scope paragraph. All of it is scope.
- `docs/specs/<product>/spec.md` – one Markdown file whose `##` sections mix scope ("Overview" with
  goals and non-goals, "Decisions", "Tech stack and architecture", "Roadmap after the MVP" with
  "Versions", "Notes for the agent team" with the milestone order, "Open questions" with answered
  scope questions) and elaboration (the bodies of the features `### F1` … `### F11`, screens,
  flows, edge cases, acceptance criteria, data model).

A path rule alone cannot separate the two inside `spec.md`; `gate.mjs` already has content checks
(`package.json` keys, the ADR `Founder gate` line) that it can extend. `CODEOWNERS` knows only
paths.

## Decision

Under `docs/specs/` the team merges, after review, a change to an **existing** `spec.md` that
touches only **team sections**, and a change to an existing `spec.md` or `README.md` in **scope
sections** only when the PR links founder decision comments **in its own thread or the thread of
an open issue it closes** that the merge guard verifies on GitHub, with no later founder activity
that a newer decision does not answer. Everything else under `docs/specs/` stays with the founder,
and so does every PR connected to an `idea` issue. Anything the checks cannot place, read or verify
is founder.

### 1. Path rule

- Founder in every phase, with no exception: every new, deleted or renamed file under
  `docs/specs/` (a rename counts with both paths, so the move in #268 stays with the founder), a new
  product folder, every file there other than `spec.md` and `README.md`, and a `spec.md` or
  `README.md` deeper or shallower than `docs/specs/<product>/`.
- `docs/specs/<product>/spec.md` and `docs/specs/<product>/README.md` (exactly one folder level
  below `docs/specs/`, compared without letter case like every gate path) are not founder paths by
  their path alone. They go through the content check (point 2) and, for scope changes, the
  decision record (point 3). If such a file does not exist at the merge base or at the head, it is
  founder (new, deleted, or one side of a rename).
- Unchanged by this ADR: `docs/adr/0000-template.md` stays a founder file.

### 2. Content check: team sections and scope sections

`README.md` is scope as a whole: any change to it is a **scope change**.

`spec.md`, before and after, is first normalised: every CRLF and every lone CR becomes LF, so the
parser sees the lines a renderer sees. It is then split into sections by ATX headings: a line of up
to three spaces, one to six `#`, then a space, a tab or the end of the line.

- **Structure lines** are every heading of level 1 or 2, and every heading of level 3 that matches
  `### F<number>` or whose nearest level-2 heading is exactly `## MVP features`. If the ordered
  list of structure lines (compared exactly, trailing whitespace ignored) differs between before
  and after – a new, dropped, renamed, moved or reordered feature or section – that is a **scope
  change**.
- With identical structure, each section is the text from one structure line up to the next; the
  text before the first `##` (title, status line) is its own section. A section whose text differs
  is a **team change** only if it is a team section **and** its new text is plain (below):
  - the body of a level-3 heading under `## MVP features` that matches `### F<number> <title>`
    (the feature's own text, including its `####` subheadings);
  - `## Screens and navigation`, `## Core flows`, `## Edge cases and error handling`,
    `## Detailed acceptance criteria` (each with all its subsections);
  - `## Data model` (with all its subsections) **only before the beta**.
- **Plain text.** A changed team section counts as a scope change if its new text contains any
  construct that can make a renderer show something other than what the parser split, or hide
  later text. Each line is checked three times:
  1. as it is;
  2. after stripping its leading run of container markers – repeatedly
     `^[ \t]*(>[ \t]?|[-*+][ \t]|\d{1,9}[.)][ \t])` – so `- ## Decisions`, `1. ## …`, `> ## …`,
     `>\t## …` and `> ===` are seen;
  3. after stripping those markers **and** all leading whitespace, with no three-space limit, for
     the heading, Setext, fence-opener and link-reference-definition checks – so a continuation
     line of a list item or quote (`- foo` followed by `    ## X`, `>    ## X`) is seen. This also
     flags indented code that looks like one of these constructs, which is stricter than needed
     and accepted.

  The constructs:
  - an ATX heading that appears only in check 2 or 3 (a heading inside a list item or quote);
  - a Setext underline: a line of only `=` or only `-` characters (up to three leading spaces,
    trailing whitespace allowed) – this also catches a thematic break written as `---`, which is
    stricter than needed and accepted;
  - raw HTML: any line whose first non-space character is `<`, whatever follows (this covers
    tags, `<!--` and `<?`), and anywhere in the text `<!--`, `-->`, `<h1`–`<h6`, `<details`,
    `<summary` (case insensitive);
  - code fences that do not balance, by the CommonMark rule: an opener is up to three spaces and
    three or more backticks or tildes; it is closed only by a line of up to three spaces, the same
    character at least as many times, and nothing but whitespace after (a line with an info string
    never closes); every opener must be closed inside the section. The balance is computed
    separately for each of the three checks, on that check's transformed lines, and must hold in
    all three. These checks apply inside fences too, which is stricter than needed and accepted;
  - a link reference definition: a line that starts (after up to three spaces) with `[…]:`.

  A team section is team only when all of this holds; anything else fails closed to scope.

- Every other changed section is a **scope change**: the preamble, `## Overview`, `## Decisions`,
  the intro of `## MVP features`, `### Cross-cutting`, `## No limits`,
  `## Tech stack and architecture`, `## Non-functional requirements`, `## Roadmap after the MVP`,
  `## Usage rhythm and retention`, `## Free and open source`, `## Release and feedback`,
  `## Ecosystem outlook (Nordbrise Labs)`, `## Open questions` (an answered question is a
  decision), `## Notes for the agent team`, and any section the team list does not name – also in
  another product's spec.
- From the beta on, a change to `## Data model` is **founder** outright: neither a team change
  nor a scope change that a decision record can carry (point 5).

A PR with only team changes needs nothing more from the gate (the `idea` check of point 4 still
applies). A PR with at least one scope change needs a verified decision record (point 3); without
one it waits for the founder, with a reason that names the file and the first scope section, e.g.
`docs/specs/wallory/spec.md changes the scope section "## Decisions"`.

### 3. Decision records: how variant B stays checkable

A decision from a live session counts for later runs only once it is on GitHub as a comment by the
founder's account (`.claude/skills/autopilot/SKILL.md` → "Talking to the project manager";
`CLAUDE.md` → "Questions and decisions for the founder"). A citation in the spec text such as
"(founder decision 2026-12-04)" is written by an agent and proves nothing, so it never carries a
scope change. A scope change is carried only by founder comments that a machine can check and that
are bound to the PR.

- **The founder** is pinned in `gate.mjs` by numeric user ID and login. A decision must match
  both; for "later founder activity" below, an item matching either counts.
- **Threads that count** (narrow binding parse). The PR's own thread, and the thread of each issue
  named by a line of the PR body that matches, as a whole line,
  `^(close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved) #(\d+)\s*$` (keyword case
  insensitive; no `owner/repo#`, no URL, no colon). Such an issue counts only if its read
  (`repos/nordbriselabs/home-platform/issues/<n>`) has no `pull_request` key and `state` is
  `open`. At most 3 such issues; more makes the PR founder. For a PR that changes `docs/specs/`,
  a closing keyword in any other form – a URL, `owner/repo#n`, `Closes: #n`, mid-line – also makes
  it founder, and so does an issue the PR's timeline reports as `connected` (linked in the GitHub
  sidebar) that is not a counted issue; a `connected` event whose issue cannot be identified (no
  issue number in this repository) makes it founder too. So the threads GitHub links and the
  threads the guard reads differ only where GitHub reports a link in none of these places.
  A comment backs a scope change only in its own thread. A comment on the PR backs only that PR; a
  comment on an issue can back any PR that closes that open issue (for example a second attempt
  at the same issue), and no other.
- **Record in the PR body.** The body is normalised first (every CRLF and lone CR becomes LF);
  the binding lines above are read from the same normalised body. The PR description has a
  section whose heading line is exactly
  `## Festgehaltene Gründer-Entscheidungen`, up to the next line starting with `## ` or the end of
  the body. Every non-empty line in it is a list item `- <URL>` with exactly one URL of the form
  `https://github.com/nordbriselabs/home-platform/issues/<n>#issuecomment-<id>` or
  `…/pull/<n>#issuecomment-<id>` (`<n>` and `<id>` digits only, matched with anchored, linear
  regular expressions), optionally followed by ` – <text>`. At least one and at most 20 links.
  Any other line, a second such heading, or a malformed URL makes the record invalid.
- **Verification of each link.** The comment is read by its ID and counts only if all hold:
  - `html_url` equals the linked URL exactly, and `issue_url` equals
    `https://api.github.com/repos/nordbriselabs/home-platform/issues/<n>`, where `<n>` is the PR's
    number or a counted issue;
  - the author is the founder: `user.id` equals the pinned ID, `user.login` is `Waschndolos`,
    `user.type` is `User`, and `performed_via_github_app` is null;
  - `created_at` is at or after `2026-11-28T00:00:00Z`, and `updated_at` equals `created_at`
    (never edited);
  - the body matches no `claude\s*code` (case insensitive) anywhere – this covers the agent
    footers in all their variants;
  - the first line of the body, with leading whitespace removed, starts with the marker
    `Entscheidung:` – case-sensitive, ASCII colon (U+003A). It is the founder's explicit sign that
    the comment records a decision; a plain "Ja", a wait, "Stopp" or "Weiter" never counts.
- **Later founder activity.** Founder activity is every item whose author matches the founder by
  ID or login, in every place the founder can hold the PR: the issue comments of every counted
  thread (`repos/nordbriselabs/home-platform/issues/<n>/comments` for the PR and each counted
  issue), the PR's reviews (`repos/nordbriselabs/home-platform/pulls/<n>/reviews`, time
  `submitted_at`) and its review comments (`repos/nordbriselabs/home-platform/pulls/<n>/comments`)
  – every page. An item counts with its `created_at` and its `updated_at` (or `submitted_at`),
  whichever is later; body, edits, footer, marker and the cut-off date do not matter. An edited
  review body is not detected: GitHub reports only `submitted_at` for a review. Let T be the
  `created_at` of the oldest linked decision. Every founder item at or after T that the record does
  not link blocks the merge, **unless a linked decision was created strictly after it**: the founder
  answered the interruption with a new `Entscheidung:` comment, which may simply confirm the
  earlier one. The team cannot link an unmarked comment to lift it.
- **Change requests are never lifted by a decision.** A founder review in state
  `CHANGES_REQUESTED` that is not replaced keeps the guard denying, whatever later linked decisions
  exist; the PR then goes to the founder. The lift exception above applies to comments and other
  reviews, never to a change request. Under `CLAUDE.md` a change request is lifted by a fix round
  the `pr-reviewer` confirmed as addressed and that a later pre-review comment lists, or by a
  founder decision that withdraws it; the reviewers and the orchestrator judge that. The guard
  judges each founder review by its own `state`, never by "the latest review is not
  `CHANGES_REQUESTED`": a `CHANGES_REQUESTED` review counts as replaced only when that review
  itself now shows state `DISMISSED`, or when a founder review in state `APPROVED` was submitted
  strictly after it. A review in state `COMMENTED` or `PENDING` never replaces it (GitHub creates a
  `COMMENTED` review whenever the founder replies inline), and a later `CHANGES_REQUESTED` review
  holds on its own.
- A comment that is a founder hold under `CLAUDE.md` (a request to wait or to change something)
  never counts as a decision, whatever its first line says; the reviewers judge this (below).
- **Where the check lives.** `gate.mjs` stays offline and pure.
  `founderGateReasons(files, read, phase)` keeps its contract: it returns a reason for every
  founder finding **and** every scope change, so every existing caller stays fail-closed. A new
  pure function returns the split (`founder`, `scope`), and further pure functions parse the
  record, the binding lines and the issue references, and judge comment and activity data. A new
  module `scripts/guard/founder-decision.mjs` does the reads. Only two callers may drop scope
  reasons, and only after a valid record whose every link verified and with no blocking founder
  activity: the **merge guard**, and `node scripts/guard/cli.mjs gate --pr <n>`, which runs the
  same code for the orchestrator. Any failed read turns the scope reasons back into founder
  reasons. There is no label or flag that agents set to open this path.
- **Network reads in the guard** (they keep it fail-closed):
  - `execFileSync('gh', [...])` with an argument array, no shell; endpoints written out with the
    fixed repository, as listed in this ADR (PR from `repos/nordbriselabs/home-platform/pulls/<n>`,
    comment from `…/issues/comments/<id>`, issue from `…/issues/<n>`, lists as above and in
    point 4); `<n>` and `<id>` validated as digits first;
  - lists are read page by page with `per_page=100`, at most 10 pages per list; more is a failed
    read. At most 1 + 3 threads, at most 10 issue references (point 4), at most 20 linked comments,
    at most 100 reads per check in total; above a cap the PR is founder;
  - `GH_HOST`, `GH_REPO` and `GH_ENTERPRISE_TOKEN` removed from the child's environment,
    `GH_PROMPT_DISABLED=1`;
  - a cap on every response size (e.g. 1 MB) and on the PR body; a total deadline for all reads
    of one check well below the hook's 90 seconds (e.g. 45 seconds), after which the merge is
    denied with a clear reason ("could not read the decision record in time"); before each
    `execFileSync` call the guard checks the deadline, denies when the remaining time is 0 ms or
    less, and otherwise passes `max(1, remaining)` ms as the call's timeout (Node treats a timeout
    of 0 as no timeout);
  - HTTP 403 and 429 (rate limit), any non-zero exit, timeout, non-JSON or unexpected shape is a
    failed read; error messages name the endpoint and the status, never a response body.
- **When it is read.** The merge guard reads the body, the issues, the labels, the comments and the
  reviews at merge time, for the merge it is asked to allow, whose head SHA is pinned
  (`--match-head-commit` or `sha`), so the files it checked are the files merged. After the merge
  the orchestrator posts an agent comment on the PR that lists the verified links with their
  `created_at`, so the record stays traceable even if the body changes later; if that comment
  fails, the next run posts it. The run report lists the verified links too. That comment is a log,
  never a decision.
- **What the reviewers judge.** The guard proves that unedited, marked founder comments are linked
  in the right threads and that no later founder activity is unanswered, not that the comments
  decide what the PR changes. The `pr-reviewer` checks that every scope change in the diff is
  covered by what a linked comment decides, and nothing beyond it, and names every link it
  confirmed on that head; a scope change no linked comment covers is a must-fix finding, and an
  unclear comment counts as not covering. It and the orchestrator before step 12 read every page of
  each counted thread and of the PR's reviews and review comments: a newer founder item that
  withdraws, narrows, asks to wait or is unclear means not covered, also when a later decision
  exists that does not clearly answer it, and a failed or partial read means not covered. The
  pre-review comment lists the confirmed links for the head it reviewed. Before the merge (step 12)
  the orchestrator checks that the record in the PR body equals, link for link, that list for the
  current head; if not, the `pr-reviewer` runs again and there is no merge in this run.

The founder's live-session decisions of 2026-12-04 recorded in #255 and #264 become
team-mergeable only after the founder posts them as marked comments on those PRs or the open issues
they close, and the PRs link them.

### 4. Ideas, spec gaps and judgment

- **Ideas are founder, mechanically** (broad parse, separate from the binding parse). For every PR
  that changes a file under `docs/specs/`, the merge guard collects every reference to an issue of
  this repository: `#<n>` and `https://github.com/nordbriselabs/home-platform/(issues|pull)/<n>`
  anywhere in the PR title, the PR body and the commit messages of the PR's commits (read from
  `repos/nordbriselabs/home-platform/pulls/<n>/commits`, every page; that list never returns more
  than 250 commits, so the guard reads `commits` from the PR object
  (`repos/nordbriselabs/home-platform/pulls/<n>`) and makes the PR founder when it is above 250 or
  when the list has exactly 250 entries), plus the issues connected to the PR from
  `repos/nordbriselabs/home-platform/issues/<pr>/timeline` (`connected` and `cross-referenced`
  events, every page). It reads the labels of each (`…/issues/<n>`). Any `idea` label, more than
  10 references, or any failed read makes the PR founder. Step 12 of the orchestrate skill checks
  the same, plus the idea issues it knows from its own state. An idea PR keeps waiting for the
  founder's merge; that merge is the yes.
  Residual gap: an idea issue connected only in the GitHub sidebar, if the timeline does not report
  that connection, and named in no title, body or commit message, is not seen by the guard; only
  the orchestrator's own state catches it. The spec-writer always names the idea issue with
  `Closes #N`, so this needs an agent error and a missing timeline event at once.
- **Spec-gap PRs** (orchestrate Phase 2 step 3) and other spec PRs are no longer "for the founder"
  by path: they go through the gate and points 2–3 like any PR, and wait for the founder only when
  the gate, the guard or a deviation says so.
- **Judgment only tightens.** The gate and the guard are the floor. The orchestrator still sends a
  spec PR to the founder when it is a deviation: a team change that moves scope between milestones
  or versions, adds, drops or narrows what a feature does (not only how), or contradicts a scope
  section, without a verified record covering it. The `pr-reviewer` reports such a change as a
  must-fix finding or a `needs-decision` question. No judgment can loosen the gate.
- **What team-merged spec text is.** A spec change the team merged binds agents like any doc the
  team merged, but it is no founder decision and cannot widen one (`CLAUDE.md`). Only a scope change
  carried by verified founder comments is founder-backed, and only to the extent of those comments.
  Where the agent rules treat "the spec" as founder-merged, the implementation narrows them to that.

### 5. Data integrity

A change to the spec's "Data model" section keeps the architect's compatibility review
(orchestrate step 6.1), in every phase and whatever the gate says; a decision record does not
replace it. Before the beta the team merges it after that review, as it merges migrations and the
backup code; from the beta on the gate leaves it to the founder, with or without a decision record.
A verdict `Incompatible – needs founder decision` stays a deviation.

### 6. `CODEOWNERS` and the ruleset

`CODEOWNERS` cannot express a content rule, and the ruleset requires the founder's code owner
review for every PR that touches an owned file. So `/docs/specs/ @Waschndolos` stays, followed by
the patterns `/docs/specs/*/spec.md` and `/docs/specs/*/README.md` **without owner**: the last
matching pattern wins, so these files have no code owner and every other file under `docs/specs/`
keeps the founder.

The founder accepted this trade-off for both files in the live session of 2026-12-05: `spec.md`
and `README.md` leave `CODEOWNERS`, and the ruleset then no longer enforces their scope content.
`README.md` has to leave because variant B lets the team merge verified records there – with an
owner, the ruleset would block them. For both files the content check and the decision record in
the merge guard are the only mechanical protection; the guard protects against accidents and is
not a security boundary, like the `package.json` and ADR checks today. A new product's `spec.md`
or `README.md` matches these patterns too; the gate keeps new files, deletions and renames with the
founder (point 1).

The implementation PR verifies these semantics: `gh api
repos/nordbriselabs/home-platform/codeowners/errors` reports no errors, and the first team-merged
spec PR after it requests no code owner review. If either fails, the gap is reported and this
decision is reopened before more spec PRs are merged by the team.

## Alternatives

- **Status quo** (all of `docs/specs/` founder) – safest, but keeps the founder as the bottleneck
  the founder asked to remove.
- **Records only in team sections** (variant A: a record that touches scope text waits for the
  founder) – simpler, but the founder chose variant B on 2026-12-05.
- **Citation in the text** ("(founder decision YYYY-MM-DD)" next to each change) – an agent writes
  it, the gate cannot verify it, and it does not cover live-session decisions that never reached
  GitHub. Rejected; only linked, verified, marked comments in the PR's threads count (point 3).
- **Any founder comment in the repository** – an unrelated "Ja", a wait or "Stopp" could back any
  scope change and be reused across PRs. Rejected; the thread binding and the marker prevent it.
- **Verification only in the orchestrate skill, guard stays founder for scope changes** – the
  guard would block every such merge, so variant B could not work; loosening the guard on a label
  or flag that agents set would trust the agents instead of checking. Rejected.
- **A full Markdown parser in the gate** – would track what a renderer shows, but adds a runtime
  dependency to the guard; the plain-text rule (point 2) fails closed on every construct where a
  simple line parser and a renderer could disagree.
- **Split the spec into files** (e.g. `scope.md` founder, `features/*.md` team) so that a path rule
  and `CODEOWNERS` suffice – a large restructure of a binding document while #268 moves it, and it
  would not help variant B, which needs a proof per decision anyway. A candidate for later if the
  content check proves brittle.
- **Founder sections only** (all of `spec.md` team except a list of scope sections) – an unknown
  or new section would be team; fails open, against "when in doubt founder".

## Consequences

- Spec elaborations inside a feature, the data model (before the beta), screens, flows, edge
  cases and acceptance criteria merge after review without the founder.
- Records of founder decisions – also in the decision table, the versions, the milestone list,
  open questions – merge after review once the founder's decision is a linked, marked comment. The
  founder's cost moves from a merge per PR to one comment per decision, which later runs need
  anyway.
- **For the founder, in plain words:** a decision the team may write into the spec is a normal
  comment (not a review, not an inline code comment) on the PR or on the open issue it closes,
  whose first line starts with `Entscheidung:` (exactly so, with the colon). Editing it voids it –
  post a new one instead. Anything you write later on the PR or that issue – a comment, a review, an
  inline comment, or an edit of an older comment – stops the team merge until you post a new
  comment starting with `Entscheidung:` after it (it may simply confirm the earlier one), or you
  merge yourself. A review with "Request changes" keeps holding until the team's fix round is
  confirmed or you withdraw it; a new `Entscheidung:` alone does not lift it, and for a team merge
  you approve the PR or dismiss that review, and then post a new `Entscheidung:` comment (or merge
  yourself); an inline reply does not count. Hiding a comment is not detected; delete it or write a
  new comment that withdraws it. An edit of a review's text is not detected either.
- New, deleted, moved or renamed spec files, new products, idea PRs, and from the beta on the
  "Data model" section stay with the founder; the ADR template stays a founder file.
- The ruleset no longer enforces anything inside `spec.md` and `README.md`. A wrong merge there is
  caught only by the merge guard and the reviews; a founder comment linked to a change it does not
  decide is caught only by the `pr-reviewer`.
- The merge guard makes network reads for PRs under `docs/specs/` (PR, issues and their labels,
  timeline, linked comments, threads, reviews). When GitHub cannot be read in time, such PRs wait –
  for a later run or the founder.
- Section headings, the plain-text rule, the marker, the binding line and the record heading become
  part of the guard: renaming a team section or adding a section is a scope change, and `gate.mjs`
  must follow such a rename in the same PR.
- Re-examine (new ADR) if the content check produces many false founder hits, if the spec is split
  into files, if linked comments are misused, or at the beta switch.

### Implementation (separate follow-up PR)

The PR that adds this ADR carries the ADR only. The implementation comes as a separate follow-up
PR that closes #276; it changes agent rules, so it needs a live session and the founder's merge.
It changes:

- `scripts/guard/gate.mjs`: the path and content rules (points 1–2); the founder's numeric user ID
  and login as constants – the implementer takes the ID from the `user.id` of a known founder
  comment on this repository and, if the session allows it, from `users/Waschndolos`, and names
  both in the PR for the founder to confirm; pure functions for the founder/scope split, the
  record, the binding lines, the issue references, the comment check and the activity check.
  `founderGateReasons` keeps returning every scope reason. No gate decision may use
  `isFounderPath` alone any more, because `spec.md` and `README.md` are no longer founder paths by
  path; every caller (including the export in `merge-rules.mjs`) goes through
  `founderGateReasons` or the split.
- `scripts/guard/founder-decision.mjs` (new): the reads of points 3 and 4, fail-closed.
- `scripts/guard/merge-rules.mjs` and `scripts/guard/cli.mjs` (`gate --pr <n>`): drop scope
  reasons only after a fully verified record without blocking founder activity; the `idea` check
  for PRs under `docs/specs/`.
- `.github/CODEOWNERS`: the two owner-less lines after `/docs/specs/`.
- `CLAUDE.md` and `docs/agent-team.md`: the rule, the record, the network reads, the
  `CODEOWNERS` limit, the founder's plain-words part as in "Consequences".
- `.claude/skills/orchestrate/SKILL.md`: "Founder decisions" rule 3 (founder-merged "the spec"
  narrowed per point 4), the sentence that a founder comment "never lifts a gate" (variant B is the
  one exception, through the verified record), Phase 2 "Ideas" and step 3 (point 4), the gate
  section (`gate --pr <n>`, split report), step 6.2 (hand over the linked comments), step 12 (the
  record equals the pre-review list, threads and reviews re-read, no `idea` issue), and the
  post-merge log comment with its retry and the run-report entry.
- `.claude/agents/architect.md` (the "departs from the spec" check of the `Founder gate` line) and
  `.claude/agents/pr-reviewer.md` (the spec-fit check, the record and activity checks of point 3,
  the feature check of point 4): the spec counts as founder-decided only as far as point 4 says.
- `.claude/agents/spec-writer.md`: elaborations stay in team sections; a record lists the
  founder's comment links in the fixed section and never cites a decision without one; an idea PR
  names its issue with `Closes #N`.
- `.claude/skills/plan-milestone/SKILL.md`: only if it says a spec PR always waits for the founder.

Tests, at least 80 % line and branch coverage of the new code:

- Paths: `spec.md` and `README.md` per product not founder by path; other files under
  `docs/specs/`, other depths, new, deleted and renamed files founder.
- `founderGateReasons` still reports a scope change in `spec.md` without a record; the split
  function separates founder and scope reasons.
- Team changes: an F-body edit with `####`, a new `###` under Data model before the beta,
  Screens and navigation.
- Scope changes: README, Decisions, Overview, MVP intro, Cross-cutting, Open questions, Notes,
  preamble, a new or renamed `##`, `### F12`, reordered F headings, an `### F<n>` heading moved out
  of MVP features or added in another section, an unnamed section of another product.
- Plain-text rule, each in a team section: a Setext `===` and `---` underline; `##<TAB>` heading;
  a lone CR and CRLF (normalised, then a fake heading is a structure change); `- ## Decisions`,
  `1. ## X`, `> ## X`, `> ===`, `- ===`; an unclosed and a closed `<!--`; `-->` alone; `<h2>`;
  `<details>`; a line starting with `<div`, with `<?` and with `  <x`; an unclosed backtick fence;
  an unclosed tilde fence; a shorter closing fence; a closing fence with an info string; a closing
  fence indented four spaces; a closing fence of the other character; a balanced fence (team); a
  link reference definition; `>    ## X`; `>\t## X`; `- foo` followed by `    ## X`; `1. foo`
  followed by `    ===`; `- x` followed by `    [a]: /u`.
- Founder outright: Data model in phase `beta`.
- Record parsing: one and 20 links, issue and pull URLs; 0 and 21 links, foreign repository,
  extra line, two headings, no heading, non-digit `<n>`/`<id>`, wrong anchor, `http`.
- Binding lines: every keyword and case; a valid line; the URL form, the `owner/repo#n` form,
  `Closes: #n`, a keyword mid-line (each founder for a spec PR); a keyword pointing at a PR
  (`pull_request` key); a closed issue; 4 issues.
- Comment check, each failure alone: `html_url` or `issue_url` mismatch, thread not counted, wrong
  `user.id`, login mismatch, `user.type` `Bot`, `performed_via_github_app` set, created before the
  cut-off, edited, `Claude Code` / `claude code` / `ClaudeCode` in the body, marker missing, on a
  later line, in lower case, or with a full-width colon.
- Activity check: a newer unlinked founder comment blocks; a newer founder comment with a
  `Claude Code` footer still blocks; an older founder comment edited after the decision blocks; a
  newer founder review and review comment block; an item matched by login only, and one by ID
  only, block; an item at exactly T blocks; a later linked `Entscheidung:` comment lifts an earlier
  interruption, one with the same timestamp does not; an item older than T does not block; a
  `CHANGES_REQUESTED` review followed by a later linked decision is still denied;
  `CHANGES_REQUESTED`, then a `COMMENTED` founder review, then a linked `Entscheidung:` decision:
  still denied; `CHANGES_REQUESTED`, then a `PENDING` founder review: still denied;
  `CHANGES_REQUESTED`, then `APPROVED`: no longer denies by itself; a `CHANGES_REQUESTED` review
  in state `DISMISSED`: no longer denies by itself; `APPROVED`, then `CHANGES_REQUESTED`: denied.
- Binding and record: a PR body with CRLF and with lone CR parses like LF; a timeline `connected`
  issue that is not counted makes the PR founder; a `connected` event without an identifiable
  issue makes the PR founder.
- Idea check: `idea` found through the title, the body, a commit message, an issue URL and a
  timeline event; 11 references; `commits` 251 in the PR object; a commits list of exactly 250
  entries; a failed label, commits or timeline read;
  no idea issue (allowed).
- Reads (stubbed `execFileSync`): success; each read failing; 403; 429; non-JSON; oversize body;
  more than 10 pages; more than 100 reads; deadline exceeded; remaining time 0 denied before the
  call; a call never gets timeout 0; error text without the response body;
  `GH_HOST`/`GH_REPO`/`GH_ENTERPRISE_TOKEN` absent from the child environment.
- Merge guard: team-only spec PR allowed; scope with a verified record allowed; scope with an
  invalid record, a failed read, a failed link or blocking activity denied; scope plus a founder
  finding denied without network reads; an `idea` issue denied.
- `cli.mjs gate`: without `--pr` scope reasons stay in `founder`; with `--pr` and a verified stub
  they move to `scope`; with a failed stub they stay in `founder`.
