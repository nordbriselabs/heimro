# ADR-0009: Formatting locale is German plus the device region

- **Status:** Accepted
- **Date:** 2026-11-22
- **Scope:** wallory
- **Decided by:** Founder (pending; option chosen in #30)
- **Amends:** ADR-0005 (formatting locale only)

## Context

ADR-0005 says that dates, numbers and currency are formatted "from `Intl` using the device
locale". The UI text, however, is always German (`lng: 'de'`, the only language at launch). On a
device whose language is not German, the two disagree, and one screen mixes languages and number
styles (issue #30).

Example: an iPhone set to English in Germany reports `en-DE`. With the device locale, the app
shows "Heute ist Sunday, 22 November 2026." and formats numbers as "1.234,5" but money as
"€1,234.56" – an English weekday in a German sentence and two different decimal separators on one
screen.

Facts that shape the options:

- `expo-localization` (`getLocales()`, SDK 58) reports `regionCode` for every locale. On iOS it is
  the Region setting under Language & Region, independent of the language. On Android it is the
  country of the locale (or the MIUI region picker). It can be `null`.
- `Intl` has German data for the regions DE, AT, CH, LI, LU, BE and IT. For any other region,
  `de-XX` falls back to `de` for names and separators but still applies that region's own data,
  for example Sunday as the first day of the week for `de-US`. Platforms may differ in how they
  resolve such combinations.
- Formatted strings are for display only. They are never stored, compared or parsed (app
  README → "Formatting rules").

## Decision

We format dates, numbers and money with the **UI language plus the device region**: `de-DE`,
`de-AT` or `de-CH` when `getLocales()[0].regionCode` is `DE`, `AT` or `CH`, and plain `de` for any
other or missing region. Weekday and month names are therefore always German, while separators and
the Austrian month name "Jänner" follow the region. The founder chose this option in #30.

## Alternatives

- **(a) Device locale, as ADR-0005 is written** (`getLocales()[0].languageTag`) – no ADR change,
  but on non-German devices it mixes languages and separators on one screen (example above).
- **(c) Always `de-DE`** – the simplest, but it ignores Austria and Switzerland, where users expect
  "Jänner" or "1'234.5", and moves furthest from ADR-0005.
- **`de-` plus every region** – passes on region data we do not want, such as a Sunday week start
  for `de-US`, and its result depends on how each platform resolves unusual combinations. Plain
  `de` gives the same result on every device.
- **Also `de-LI`, `de-LU`, `de-BE`, `de-IT`** – `Intl` has data for them (Liechtenstein uses Swiss
  separators, South Tyrol uses "Jänner"), but Wallory launches for the German market and the
  founder named DE, AT and CH. They are a one-line addition later.

## Consequences

- No mixed languages: the `en-DE` example becomes "Heute ist Sonntag, 22. November 2026." with
  "1.234,5" and "1.234,56 €".
- Austria: `de-AT` writes "Jänner". Following CLDR's Austrian convention, plain numbers group
  with a space and money with a dot: "1 234,5" (the space is a no-break space, U+00A0) but
  "€ 1.234,56". That is the native Austrian style, not a bug.
- Switzerland: `de-CH` writes "1'234.5". Because money is always EUR in v1.0, it shows
  "EUR 1'234.56" with the currency code instead of "€". That is the correct CLDR output for
  Switzerland.
- Users elsewhere, for example a German living in Spain with region ES, get plain `de`, which looks
  like `de-DE`.
- Only the region is read, never the language. A device with German (Austria) as language but a
  US region setting gets plain `de`, not `de-AT`.
- Nothing stored is affected: no table, column, backup format, `change_log` entry or
  `home-core` API changes, because formatted strings are never stored. The change is limited to
  `resolveFormatLocale` in `apps/wallory/i18n/format.ts` and its tests.
- The exact output for AT and CH comes from each platform's ICU/CLDR data and can differ slightly
  between iOS, Android and Node versions (for example the grouping character in `de-AT`). Tests
  check the parts that matter for this decision, such as "Jänner" and the Swiss decimal point.
- Revisit when a second UI language comes: the format locale then becomes "UI language plus
  region" for that language, and the region list needs a rule per language. Also revisit if
  Wallory is offered in Liechtenstein, Luxembourg, Belgium or South Tyrol.
