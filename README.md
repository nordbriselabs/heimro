# Heimro

**The digital home record for your smartphone – offline, without an account, without a server.**

Heimro is an app for private home and apartment owners who renovate. You photograph a wall, draw
in where cables and pipes run, and file colors, materials, invoices and warranties per room. When
you drill, re-buy, repair or sell later, you find it again – and can export the whole home record
as a PDF.

> **Kurz auf Deutsch:** Heimro ist eine kostenlose App für die digitale Hausakte. Fotografiere
> eine Wand, zeichne Leitungen mit Maßen ein und lege Farben, Materialien, Rechnungen und
> Garantien pro Raum ab. Alle Daten bleiben auf deinem Gerät – ohne Konto, ohne Cloud.

> **Status:** in development. Heimro is not yet in the App Store or on Google Play. The milestones
> are planned as GitHub milestones within [`LEITLINIE.md`](LEITLINIE.md).

## What Heimro stands for

- **Your data stays on your device.** No cloud, no account, no server – in any version
  ([ADR-0022](docs/adr/0022-consumer-apps-without-servers.md)). No analytics, no tracking.
  Sharing with a partner (planned for v1.2) goes directly between devices nearby.
- **Works offline** – in the basement and on the building site.
- **Free of charge, permanently.** No paid tier.
- **Data integrity first.** Every change to stored data, migrations or the backup format is
  reviewed for compatibility with the data already on devices, and a failed migration or restore
  is designed to leave the existing data untouched.

## Features (MVP)

- Properties, floors and rooms
- Wall photos with utility lines and measurements drawn in
- Materials, colors and devices per room
- Invoices, warranties and reminders
- Contacts, a timeline of work done and a maintenance plan
- Search across rooms, materials, documents and notes, PDF export of the home record, backup and
  restore

What Heimro is and never becomes: [`LEITLINIE.md`](LEITLINIE.md). The former full specification
is kept as background in [`docs/archiv/spec-heimro.md`](docs/archiv/spec-heimro.md).

## Repository

Monorepo of **Nordbrise Labs** for the home product family – all home apps and their shared code.
Other domains get their own repository ([ADR-0006](docs/adr/0006-ein-repo-pro-bereich.md)).

| Path                   | Contents                                             |
| ---------------------- | ---------------------------------------------------- |
| `apps/heimro`          | Heimro – digital home record (Expo, iOS + Android)   |
| `packages/home-core`   | Shared data model, sync fields, domain logic (no UI) |
| `packages/config`      | Shared TypeScript and Prettier configuration         |
| `docs/adr`             | Architecture Decision Records                        |
| `docs/archiv`          | Archived documents, e.g. the former specification    |
| `docs/architecture.md` | One-page architecture overview                       |
| `docs/agent-team.md`   | How the agent team works                             |

Built with Expo and React Native, SQLite with Drizzle, TypeScript and pnpm workspaces.

## Getting started

Prerequisites: Node.js 22.16 or later (see `.nvmrc`) and pnpm (version set via `packageManager`
in `package.json`, easiest via `corepack enable`).

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm run format:check
pnpm run typecheck
pnpm test
pnpm run check:home-core
```

## How this project is built

Heimro is developed by a team of AI agents (Claude Code) with the founder as product owner and
reviewer. The agents plan, implement, test and review in small pull requests; architecture
decisions are recorded as ADRs in [`docs/adr/`](docs/adr/). The workflow is the shared
NordbriseLabs agent harness ([`docs/agent-team.md`](docs/agent-team.md)); project rules live in
[`CLAUDE.md`](CLAUDE.md).
`main` changes only through reviewed pull requests.

## Contributing and security

- Contributions are welcome – please read [`CONTRIBUTING.md`](CONTRIBUTING.md) first (MIT inbound
  license, DCO sign-off, no personal data).
- Report vulnerabilities privately as described in [`SECURITY.md`](SECURITY.md).

## License

[PolyForm Noncommercial License 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0) –
see [`LICENSE`](LICENSE) and [ADR-0032](docs/adr/0032-polyform-noncommercial-license.md). You may
use, change and pass on the code for any noncommercial purpose; commercial use is not allowed. The
code is source-available, not open source in the OSI sense. The license covers the code only, not
the names "Heimro" (formerly "Wallory") and "Nordbrise Labs", the logo or other brand assets.

Issue and pull request numbers (#N) in files imported from `nordbriselabs/home-platform` (commit
e9d042e), and archive references left in them, refer to that private archive, not to this
repository.
