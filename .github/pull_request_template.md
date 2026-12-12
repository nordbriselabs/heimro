<!-- Titel: englischer Conventional Commit, z. B. `feat(home-core): …` (wird beim Squash-Merge
     zur Commit-Message). Beschreibung auf Deutsch (CLAUDE.md → Language); Beiträge von außen
     dürfen auch auf Englisch sein.
     Keine persönlichen Daten: keine echten Fotos, Rechnungen, Adressen oder Screenshots mit
     echten Daten – nur synthetische Testdaten. Beiträge von außen: siehe CONTRIBUTING.md
     (MIT-Eingangslizenz, jeder Commit mit `Signed-off-by:`). -->

## Was und warum

<!-- Ein bis drei Sätze. Link zum Issue / zur Spec, falls vorhanden (`Closes #N`). -->

## Wie getestet

<!-- Tests, manuelle Schritte, Screenshots bei UI-Änderungen. -->

## Getroffene Annahmen

<!-- Was das Team selbst entschieden hat, wo Spec, Issue oder ADR offen waren – je Annahme ein
     Punkt mit kurzer Begründung. Der Gründer widerspricht mit `on-hold` oder einem Kommentar.
     Abschnitt löschen, wenn es keine gibt. -->

## Offene Fragen

<!-- Nur für die fünf Gründer-Themen (CLAUDE.md → "Questions and decisions for the founder"):
     Geld und Konten, Datenschutz, Umfang der App, Regeln des Teams, Abnahme auf dem Gerät des
     Gründers – oder ein Datenintegritäts-Stopp. Frage, Optionen, deine Empfehlung; Label
     `needs-decision` setzen. Abschnitt löschen, wenn es keine gibt. -->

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
- [ ] Beitrag von außen: jeder Commit trägt `Signed-off-by:` (DCO, siehe `CONTRIBUTING.md`)
