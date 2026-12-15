# Heimro

@.claude/harness/regeln.md

The shared rules above bind every agent. This file only adds project facts. It wins on
stack, commands and conventions, never on the hard limits or the safety rules.
What the app is and never becomes: `LEITLINIE.md`.

## Stack

- pnpm workspace with turbo. App `apps/heimro`: Expo / React Native, TypeScript, iOS and Android.
- `packages/home-core`: data model, SQLite with Drizzle, repositories, backup; no UI.
- Tests: Vitest in `home-core`, Jest in the app, `node --test` for `scripts/`.

## Commands

Run from the project root. CI runs the same checks (`.github/workflows/ci.yml`).
Use only forms the harness guard allows: npm or pnpm scripts (`npm test`, `pnpm run lint`),
`go test`/`go build`, `python -m pytest`, or a project script run as `./script.sh`. Other
tools are blocked in autonomous runs and show up as guard blocks in the Autopilot report.

- Install: `pnpm install --frozen-lockfile`
- Format: `pnpm run format:check`
- Typecheck: `pnpm run typecheck`
- Test: `pnpm test` (all packages plus the home-core check's own tests)
- home-core check: `pnpm run check:home-core` (import boundaries, append-only migrations)

## Layout

- `apps/heimro/`: the app. `packages/home-core/`: shared data and domain logic.
- `packages/config/`: shared TypeScript and Prettier config.
- `scripts/home-core-check/`: the project check above.
- `apps/heimro/CLAUDE.md` and `packages/home-core/CLAUDE.md` hold local rules; read them first.
- `docs/architecture.md`: one-page overview. ADRs: `docs/adr/`.
- `docs/archiv/spec-heimro.md`: former spec, background only.

## Conventions

- Data integrity comes first. The user's data exists only on their device (ADR-0003); what we
  lose or corrupt nobody can restore. An error, crash or cancel never loses data or leaves it
  half-written: writes that belong together run in one transaction.
- Anything stored or exported stays compatible with the data already on devices (rules in
  `packages/home-core/CLAUDE.md`). Migrations are additive (expand → migrate → contract), never
  change once merged, and get a test with existing rows.
- `packages/home-core` imports nothing from React, React Native, Expo or UI libraries, and its
  non-test code imports no test code, `node:` built-ins or `drizzle-orm/migrator`.
- Code stays in the app until a second product needs it (exception: `home-core`, ADR-0001).
- New logic gets tests. Every file with logic you add or change reaches at least 80 % line and
  branch coverage.
- `drizzle-orm`, `drizzle-kit`, `better-sqlite3` and `@types/better-sqlite3` are pinned in the
  pnpm catalog; each upgrade is its own PR with a compatibility review (ADR-0011).
- UI texts are German at launch and go through i18n (ADR-0005). PR titles stay English
  Conventional Commits with a scope such as `feat(home-core): …`.
- Test data is synthetic only: no real photos, invoices or addresses.

## Project limits

- Offline first: every feature works without network and without an account. No servers, no
  cloud, in any version (ADR-0022).
- The only way user data leaves the device on its own is partner sharing (planned v1.2): directly
  to a nearby device the user paired, end-to-end encrypted, never via a server (ADR-0022).
  Otherwise only when the user exports or shares a file.
- No tracking, ads, analytics or crash-reporting SDK.
- Backups are unencrypted: never store a secret or token in the database (ADR-0012 §11).
