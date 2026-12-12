# heimro

Monorepo of **Nordbrise Labs** for the home product family – all home apps and their shared code.
Other domains (e.g. skilled trades) get their own repository, see [ADR-0006](docs/adr/0006-ein-repo-pro-bereich.md).

| Path                   | Contents                                             |
| ---------------------- | ---------------------------------------------------- |
| `apps/heimro`          | Heimro – digital home record (Expo, iOS + Android)   |
| `packages/home-core`   | Shared data model, sync fields, domain logic (no UI) |
| `packages/config`      | Shared TypeScript and Prettier configuration         |
| `docs/adr`             | Architecture Decision Records                        |
| `docs/specs`           | Product specifications and milestones                |
| `docs/architecture.md` | One-page architecture overview                       |
| `docs/agent-team.md`   | How the agent team works (guide for the founder)     |

## Prerequisites

- Node.js 22.16 or later (see `.nvmrc`)
- pnpm (version set via `packageManager` in `package.json`, easiest via `corepack enable`)

## Getting started

```bash
corepack enable
pnpm install          # creates pnpm-lock.yaml on first run – commit it!
pnpm format           # once before the first commit, otherwise format:check fails in CI
pnpm typecheck
pnpm test
```

## Ways of working

- `main` is always green. Changes only via pull request.
- Architecture decisions are recorded as ADRs in `docs/adr/` – in the same PR as the code.
- Rules for the agent team live in `CLAUDE.md` (root) and in the `CLAUDE.md` of each package.

## License

[PolyForm Noncommercial License 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0) –
see [`LICENSE`](LICENSE) and [ADR-0032](docs/adr/0032-polyform-noncommercial-license.md). You may
use, change and pass on the code for any noncommercial purpose; commercial use is not allowed. The
code is source-available, not open source in the OSI sense. The license covers the code only, not
the names "Heimro" (formerly "Wallory") and "Nordbrise Labs", the logo or other brand assets.

Issue and pull request numbers (#N) in files imported from `nordbriselabs/home-platform` (commit
e9d042e), and archive references left in them, refer to that private archive, not to this
repository.
