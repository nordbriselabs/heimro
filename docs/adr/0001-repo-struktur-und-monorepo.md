# ADR-0001: Repo structure and monorepo

- **Status:** Accepted – repo name and scope amended by [ADR-0006](0006-ein-repo-pro-bereich.md)
- **Date:** 2026-11-19
- **Scope:** org

## Context

Nordbrise Labs is a part-time app business with about 8 hours per week. Development is done
mostly by an AI agent team; the founder is Product Owner and reviewer. Wallory is to be followed
by further products around the home (maintenance, meter readings, inventory, garden …) that use
the same data model.

Every additional repo boundary costs effort for versioning, CI and coordination. Agents work more
reliably when code, specifications and decisions live in the same repo.

## Decision

The GitHub organization `nordbriselabs` starts with three repositories:

| Repo        | Visibility        | Contents                                               |
| ----------- | ----------------- | ------------------------------------------------------ |
| `.github`   | public            | Org profile, default issue/PR templates, `SECURITY.md` |
| `nordbrise` | private           | Monorepo: all apps, shared code, ADRs, specs           |
| `website`   | private or public | Landing page nordbriselabs.de with waitlist            |

The monorepo uses **pnpm workspaces** and **Turborepo**:

- `apps/<product>` – runnable apps (first `apps/wallory`), later also backends such as `apps/sync-api`
- `packages/home-core` – shared data model and domain logic, without UI
- `packages/config` – shared TypeScript and Prettier configuration
- `docs/adr` – all ADRs in one folder, with a "Scope" field
- `docs/specs/<product>` – specifications

Shared code moves to `packages/` only when a second consumer needs it.
`home-core` is the exception, because a shared data model for the product family is deliberately planned.

## Alternatives

- **One repo per app and per package** – requires published, versioned packages and coordinated
  releases; too much overhead for a one-person business.
- **Repo for Wallory only** – would have to be split or renamed with the second product.
- **Nx instead of Turborepo** – more powerful, but more configuration; Turborepo is enough for this scale.

## Consequences

- Agents see data model, app and decisions in one context; changes across package boundaries
  go in one PR.
- React Native/Metro in monorepos needs care. Starting value: `node-linker=hoisted` in `.npmrc`.
  When creating the Expo app, check against the current Expo monorepo docs and change via a new ADR if needed.
- Business matters (trade registration, taxes, prices, marketing) are not in the repo but outside it.
- Re-examine when a product gets an external team or is to become public (open source).
