# Leitlinie Heimro

Diese Datei schreibt und ändert nur der Gründer. Das Team plant jeden Milestone innerhalb
dieser Leitlinie. Etwa eine halbe Seite reicht.

> **Entwurf** des Teams, verdichtet aus der bisherigen Spec (`docs/archiv/spec-heimro.md`).
> Der Gründer korrigiert ihn im PR.

## Was die App ist

Heimro ist eine Smartphone-App (iOS und Android), in der private Haus- und Wohnungseigentümer
festhalten, was in ihren Wänden steckt und was wo verbaut wurde: eine durchsuchbare digitale
Hausakte statt Fotoordnern, Notizen und Tabellen. Sie soll jegliche Information unterstützen,
die man benötigt um einen Überblick über sein Bauvorhaben, Renovierung oder fertig gestelltes
Haus/Wohnung braucht - nicht nur Wände und Kabel. Anleitungen (z.B. Wie funktioniert die Heizung),
Kosten Pro Raum bei der Renovierung, Zählerstände usw.

## Für wen

Private Heimwerker und Renovierer, Haus- und Wohnungseigentümer in Deutschland. Sie renovieren
allein oder mit Handwerkern, machen viele Fotos, haben aber kein System. Gebraucht wird die
Hausakte beim Bohren, Nachkaufen, Reparieren und beim Verkauf.

## Was sie nie wird

- Keine Cloud, keine Konten, keine Server, in keiner Version. Alle Daten liegen auf dem Gerät;
  Teilen mit dem Partner nur direkt zwischen Geräten in der Nähe, gekoppelt auf beiden Geräten
  und Ende-zu-Ende-verschlüsselt (ADR-0022).
- Kein Tracking, keine Werbung, kein Crash-Reporting-SDK, keine Nutzungsdaten.
- Kostenlos, dauerhaft: keine Bezahlstufe, kein Pro, keine Limits bei Einträgen, keine In-App-Käufe.
  Quellcode einsehbar unter PolyForm Noncommercial 1.0.0 (ADR-0032).
- Keine Funktionen für Firmen oder Handwerker (Bautagebuch, Projektverwaltung, Kundenlisten).
- Keine Grundriss- oder 3D-Planung.
- Keine Beratung zu Bauvorschriften, Statik oder Elektroarbeiten; keine „sicher“-Anzeige beim
  Bohr-Check.
- Keine Gamification (Streaks, Abzeichen, Punkte) und keine Erinnerungen ohne echte Aufgabe.
- Daten werden nie in Geiselhaft genommen: Sie bleiben immer lesbar und exportierbar.

## Woran wir merken, dass sie fertig ist (v1.0)

- Eine Wand fotografieren und Leitungen mit Maßen einzeichnen dauert unter 2 Minuten.
- Materialien, Farben, Rechnungen und Garantien sind pro Raum auffindbar; die ganze Hausakte
  lässt sich als PDF exportieren.
- Alles funktioniert offline, ohne Konto und ohne Server.
- Kein Datenverlust bei Absturz oder Abbruch; Backup → App löschen → neu installieren → Restore
  ergibt identische Daten.
- Die App ist in beiden Stores freigegeben, und es ist kein Datenverlust-Fehler offen.
