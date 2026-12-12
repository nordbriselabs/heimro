# ADR-0006: One repo per domain, monorepo renamed to home-platform

- **Status:** Accepted – trades repo part amended by [ADR-0008](0008-wallory-eigentuemerseite-handwerker-tool.md)
- **Date:** 2026-11-19
- **Scope:** org
- **Decided by:** Founder

## Context

ADR-0001 created the monorepo `nordbrise` for "all apps". Nordbrise Labs may also build apps in
other domains, starting with a possible ecosystem for skilled trades. A repo named after the company
says nothing about its contents, and a single repo for unrelated domains would mix data models
and release cycles that have nothing in common. The trades ecosystem has no name yet.

## Decision

We keep one monorepo per domain. The existing repo is renamed from `nordbrise` to
**`home-platform`** and holds the home product family (Wallory and its successors, `home-core`).
A trades domain gets its own repo later (working title `trades-platform`).
Repo names are functional and in English; product and brand names do not appear in them.
The npm scope stays `@nordbrise/…`, because the company name is more stable than any product brand.

## Alternatives

- **Keep `nordbrise` for everything** – the name does not show the domain; unrelated domains end up in one repo.
- **Name the repo after a brand** – brands change; the trades ecosystem does not have one yet.
- **One company monorepo with `apps/home/…` and `apps/trades/…`** – shares tooling, but couples
  unrelated domains in CI, reviews and agent context.

## Consequences

- GitHub redirects the old URL; local clones should still update their remote.
- Shared tooling (`@nordbrise/config`) has to be copied or published once a second domain repo exists.
  Re-examine then whether a shared package is worth it.
- ADR-0001 still applies within `home-platform`.
