# How the agent team works

Heimro uses the shared NordbriseLabs agent harness
([`nordbriselabs/harness`](https://github.com/nordbriselabs/harness)). Its README explains the
workflow for the founder: milestone proposals, the autopilot runs, how to stop them and what to do
when something hangs.

In this repository:

- Shared rules: `.claude/harness/regeln.md` (vendored, updated by harness update PRs).
- Agents and skills: `.claude/agents/`, `.claude/skills/` (vendored from the harness).
- What the app is and never becomes: [`LEITLINIE.md`](../LEITLINIE.md).
- Project facts (stack, commands, conventions, limits): [`CLAUDE.md`](../CLAUDE.md).

The previous Heimro-specific agent team (nine agents, merge guard, ADR gates, project board sync)
was replaced by the harness. Its description is in the git history of this file.
