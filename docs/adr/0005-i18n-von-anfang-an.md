# ADR-0005: i18n from the start

- **Status:** Accepted
- **Date:** 2026-11-19
- **Scope:** org

## Context

Wallory launches in German for the German market. More languages are likely, and
extracting hard-coded texts later is expensive.

## Decision

All UI texts go through an i18n system with translation files from the start; German is the
only language at launch. Date, number and currency formats come from `Intl` using the device locale.
The concrete library is chosen when creating the app (M0) and recorded in the app README.

## Alternatives

- **Hard-coded German texts** – faster on day one, expensive at the first translation.

## Consequences

- Slightly more effort per screen.
- Agents must always create new texts as keys (rule in `apps/wallory/CLAUDE.md`).
