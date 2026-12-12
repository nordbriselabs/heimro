<!-- Titel: englischer Conventional Commit, z. B. `feat(home-core): …` (wird beim Squash-Merge
     zur Commit-Message). Beschreibung auf Deutsch (CLAUDE.md → Language). -->

## Was und warum

<!-- Ein bis drei Sätze. Link zum Issue / zur Spec, falls vorhanden (`Closes #N`). -->

## Wie getestet

<!-- Tests, manuelle Schritte, Screenshots bei UI-Änderungen. -->

## Offene Fragen

<!-- Entscheidungen für den Gründer: Frage, Optionen, deine Empfehlung.
     Label `needs-decision` setzen. Abschnitt löschen, wenn es keine gibt. -->

## Checkliste

- [ ] `pnpm format:check`, `pnpm typecheck`, `pnpm test` und `pnpm guard` laufen lokal durch
- [ ] Neue Logik hat Tests, jede berührte Datei mit Logik hat ≥ 80 % Zeilen- und Zweigabdeckung
- [ ] Gespeicherte Daten, Backup-/Exportformate und die `home-core`-API bleiben kompatibel – oder
      die Änderung ist migriert, getestet und oben aufgeführt
- [ ] Architekturentscheidung? → ADR in `docs/adr/` ist enthalten (erst `Proposed`; der
      `architect` entscheidet nach den Reviews und füllt `Decided by` aus)
- [ ] Neue UI-Texte laufen über i18n; Fehlermeldungen sagen, was passiert ist, was falsch war und
      wie man es behebt
- [ ] Keine Secrets, Schlüssel oder echten Nutzerdaten im Diff
