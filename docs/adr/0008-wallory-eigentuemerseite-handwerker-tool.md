# ADR-0008: Wallory is the owner side of a platform with a later contractor tool

- **Status:** Accepted
- **Date:** 2026-11-20
- **Scope:** org
- **Decided by:** Founder
- **Amends:** ADR-0006 (only the part about a separate trades repo)

## Context

The long-term vision of Nordbrise Labs is a platform that connects homeowners and contractors
(Handwerker). ADR-0006 treated skilled trades as an unrelated domain with its own repo
(`trades-platform`), because the data models were assumed to have nothing in common.

The founder has now decided how the products relate: Wallory is the **owner side** of this
platform. A **contractor tool** follows later and works on the same homes, rooms, walls, photos
and annotations that owners record in Wallory. The two sides therefore share one data model and
one account and sync service. Only Wallory is built for now (about 8 hours per week); the
contractor tool starts only after Wallory has met its gates (see the Wallory spec).

## Decision

We build the owner side and the contractor side in **one monorepo, `home-platform`**, on the
shared data model in `packages/home-core`. The contractor tool will be its own app under
`apps/<name>` (no name yet). There is no separate `trades-platform` repo for it. Wallory stays an
owner app for private homeowners; contractor features are not added to Wallory itself.

## Alternatives

- **Separate `trades-platform` repo (ADR-0006 as written)** – both sides would need the same
  entities, so `home-core` would have to be published and versioned across repos, and every
  schema change would need coordinated releases. Too much overhead for a one-person business.
- **One app with an owner mode and a contractor mode** – different audiences, store listings,
  pricing (one-time purchase vs. business subscription) and UI density; a mode switch would make
  Wallory harder to use for its main audience.
- **Decide later** – the data model is designed in M1 now; decisions such as authorship of
  records are cheap before M1 and expensive afterwards (ADR-0003: data exists only on devices).

## Consequences

- Owner and contractor apps share schema, migrations and domain logic in `home-core`; a change
  that affects both sides goes into one PR.
- The data model has to consider a second kind of author from the start. Open points for M1
  (authorship/provenance of records, a stable trade code list, linking contacts to business
  accounts later) are listed in the Wallory spec and get their own PRs and ADRs where needed.
- The planned Nordbrise account and sync service (v1.1) must later support business accounts,
  roles and sharing of single rooms or walls; this is decided in the sync ADR, not here.
- Sharing owner data with contractors makes privacy roles (controller, processor, consent)
  relevant; this needs its own ADR before any contractor feature is built.
- ADR-0006 still applies for domains that really are unrelated to the home: they get their own
  repo.
- Revisit if the contractor tool turns out to need a data model that diverges strongly from
  `home-core` (e.g. full project management, scheduling, billing): then those parts may live in a
  separate package or service next to `home-core`.
