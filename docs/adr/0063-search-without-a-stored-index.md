# ADR-0063: Search without a stored index

- **Status:** Proposed
- **Date:** 2027-01-02
- **Scope:** home-core (the search query of #609) and the "Suche" tab (#616)
- **Decided by:** implementer (agent), 2027-01-02, review by reviewer and security-reviewer in the PR
- **Founder gate:** no
- **Amends:** the plan of an FTS5 `search_index` in
  [ADR-0011](0011-data-access-migrations-and-storage.md) (points 3 and 6, "Revisit when"),
  [ADR-0012](0012-backup-format-and-restore.md) (§11),
  [ADR-0026](0026-purge-and-orphaned-files.md) (point 3) and
  [ADR-0028](0028-secure-delete-and-wal-checkpoint.md) (§3, "Revisit when"). Their rules for any
  other copy of user data stay.
- **Related:** [ADR-0005](0005-i18n-von-anfang-an.md),
  [ADR-0018](0018-residual-risk-of-synchronous-restore-checks.md) §3,
  [ADR-0062](0062-label-photos-and-material-categories.md); issue #605, proposal #595

## Context

The user looks for a color, a receipt or a note and expects to find it while typing. The former
plan was an FTS5 table `search_index`. It would hold a second copy of the texts:

- A purge must also remove the copy, and FTS5 "might leave forensic traces" in its tables even with
  `secure_delete` (ADR-0028). An entry deleted for good could stay readable in the database file.
- Every write, the cascade, the restore from the trash and the restore of a backup would have to
  keep the copy correct. One missed path means wrong or missing hits.
- It does not do what we need. Tried with SQLite 3.54.1: with the tokenizers `unicode61` and
  `trigram`, "ral9010" does not find "RAL 9010", "kueche" does not find "Küche", and "kü" finds
  nothing. It would need a folded copy of the texts as well.

What the schema gives: `lower()` and `LIKE` of SQLite only know ASCII letters. Names and notes are
stored in NFC, so "ü" is one character. expo-sqlite has no call to add an SQL function of our own.

## Decision

**The search reads the entries themselves, in SQL, every time. No index, no folded column, no cache
and no search history is stored.** Nothing changes in the schema, in backups or in the purge, and
what is deleted for good cannot be found or left behind by the search.

### 1. Spelling

Entry and search text are folded in the same way and then compared:

| Rule                                                             | Example                                                    |
| ---------------------------------------------------------------- | ---------------------------------------------------------- |
| Upper and lower case equal                                       | "ALPINA" finds "Alpina"                                    |
| `ä` = `ae`, `ö` = `oe`, `ü` = `ue`, `ß` = `ss`, also as capitals | "kueche" and "KÜCHE" find "Küche"                          |
| White space is ignored                                           | "ral9010" finds "RAL 9010" and the other way round         |
| A part of a word is enough                                       | "fug" finds "Silikonfuge"                                  |
| Everything else as typed                                         | `%`, `_`, quotes, hyphens and dots are ordinary characters |

- White space here is space, tab, line feed, carriage return, and the no-break spaces U+00A0 and
  U+202F.
- **Several words:** the search text is split at white space. An entry is a hit if it contains
  every word, in any order, each in any of its searched fields. A word never matches across two
  fields. Ignoring white space can match across two words of one field; we accept these rare hits.
- **Accents** are compared as typed: "rené" finds "René", "rene" does not. An accented capital
  equals only itself. Folding 20 more letters made the slowest search about 70 % slower (below).
- "Kuche" does not find "Küche". `ü` = `u` as well would need a second comparison.
- The rule exists once in home-core, as one list. It is a replacement character by character, so a
  part of a text stays a part after folding, also while the user is still typing.
- **Search text:** NFC first. Empty or only white space finds nothing. More than 100 characters are
  refused with a typed error; the input field does not accept more. Repeated words count once.

### 2. What is searched

| Kind     | Searched                                                     | Left out on purpose                                        |
| -------- | ------------------------------------------------------------ | ---------------------------------------------------------- |
| Room     | name, notes                                                  |                                                            |
| Material | product, manufacturer, color code, batch, shop, **category** | quantity, unit, purchase date, label photo                 |
| Document | title, vendor, **kind**                                      | date, amount, warranty, file type, content of PDF or photo |
| Device   | name, manufacturer, model, serial number, note               | installation date                                          |
| Contact  | name, company, phone, email, note, **trade**                 | website (its "www" and "de" would find nearly everyone)    |
| Note     | note of a photo; label and note of a marking on it           | stage, type of line, measurements                          |

- **Category, document kind and trade** are stored as fixed values (`tile`), and their German names
  are texts of the app (ADR-0005). A material needs only a room and a category, so without this rule
  some materials could never be found. The app therefore passes for each value its name and, where
  useful, further words ("Elektro", "Elektriker"). home-core folds them by the same rule and then
  looks for the stored values. No user text is involved. "Sonstiges" (`other`) is not passed. The
  three categories of ADR-0062 (`grout_sealant`, `plaster`, `wood_finish`) are covered like the rest.
- **Label photos** (stage `label`, ADR-0062) are never a hit. They have no note, and the query leaves
  the stage out as well, as for wall photos. The material is the hit.
- **Dates, amounts and quantities** are numbers or ISO days in the database, not what the user reads.
- **Home, floor and wall names** are not searched. They are few, and a room leads to its walls. A
  hit shows its room or home, but that name does not count as its text: otherwise "Küche" would
  return everything in the kitchen.
- **Timeline entries** (`event`) follow with their screens. They are in the measurement already.

Only active entries below active parents are hits. Every row is checked itself and up to its home,
also when the cascade should have done it. A link that is no place, such as the contact of a
document, does not matter.

### 3. The query

- One `SELECT` per kind, at most 50 hits each, and it reads one more to say "there are more". The
  limit is per kind, so many notes never push out the one matching material, and the filter by kind
  in #616 needs no further rule.
- **Order:** kinds in the order of the table, within a kind the newest entry first (`id`, a UUID v7).
  SQLite walks the index of the primary key and stops at the limit, so a common word is fast.
- **Two steps per word, in this order.** First a `LIKE` on the unchanged text rules out most rows in
  one pass. Its pattern asks only for letters a–z and digits that the folding never produces, in
  their order with anything between: `%k%c%h%` for "Küche". It may let too much through, never too
  little. Then `instr` on the folded text decides. Because other characters are left out of the
  pattern, `%` and `_` never act as wildcards.
- The search text goes into the statement only as a bound parameter, and so does the pattern. It is
  never logged or stored, and no error names it (`read-failed` with a hidden cause).
- It is a read: no transaction, no write, no temporary table of our own.
- The app waits briefly after a key press before it searches, and may let the screen react between
  two kinds. Which field matched is found out for the shown hits only.

### 4. Measurement

Repeat it with `pnpm --filter @nordbrise/home-core measure:search`
(`packages/home-core/src/testing/search-measurement.ts`). It builds the data, prints the tables
below and deletes the data. Its queries are a prototype, and its tests check that they find the same
rows as a comparison written in JavaScript.

- **Environment:** a cloud machine, Linux x64, Intel Xeon 2.10 GHz with 4 cores, Node 22.24.0,
  better-sqlite3 with SQLite 3.54.1, database in a file, set up as in the app. **Not a phone.**
- **Data:** synthetic, from `measurement-data.ts`, plus markings. A tenth is in the trash.
  - **Large home:** 30 rooms, 120 walls, 5,000 photos, 12,500 markings, 500 materials, 2,000
    documents, 150 devices, 150 contacts, 1,000 timeline entries; 11,636 active rows with 699,211
    characters of text. The size is our assumption, as no usage data exists.
  - **Data set of ADR-0018:** the upper end for backups, with 80,000 photos, 200,000 markings and
    15,000 documents; 154,930 rows with 9,045,664 characters.
- **Method:** one search goes through all kinds one after the other, timed in JavaScript around the
  calls. One run is not counted, then 30 runs. The database had just been written, so the system
  most likely read it from memory, not from disk.
- **Target, set before the measurement, for the large home and a whole search:** at most **100 ms**
  median on the reference phones (iPhone 12, Pixel 6, release build). Here at most 25 ms, on the
  assumption that a phone is up to four times slower. Nobody has checked that assumption.

Times in ms, median / 95th percentile:

| Search text              | What it stands for                   | Large home  | Data set of ADR-0018 |
| ------------------------ | ------------------------------------ | ----------- | -------------------- |
| `kueche`                 | many hits                            | 5.3 / 6.6   | 7.8 / 8.5            |
| `ral9010`                | no hit in this data                  | 9.5 / 10.1  | 337.6 / 363.6        |
| `Dämmung erneuert links` | three words                          | 14.3 / 15.4 | 32.8 / 34.1          |
| `gibtesnicht`            | a long word without a hit            | 15.0 / 16.9 | 406.6 / 428.2        |
| `e`                      | one letter, nearly everything        | 3.5 / 4.2   | 4.0 / 4.4            |
| `e n r a t i u d`        | eight words, nearly everything       | 21.8 / 23.8 | 24.0 / 24.9          |
| `Oase`                   | worst case: no hit, all texts folded | 31.5 / 33.0 | 669.2 / 754.3        |

- **Result for the large home:** six of seven searches meet the 25 ms. **The worst case misses it**
  with 31.5 ms. It needs a word without a hit that consists only of `a`, `e`, `o`, `s` and `u`.
  By the same assumption it would take about 130 ms on a phone. We accept that: it is rare, and the
  longest single query took 17.1 ms, so a pause between two kinds keeps the input usable.
- **Result for the data set of ADR-0018:** common words stay fast, but a search with few or no hits
  reads everything and is far above the target, on a phone perhaps some seconds. Searching while
  typing would be slow in such a home. It still works, and no data is at risk.
- **Our first query missed the target.** It folded every text and sorted hits in the title first:
  29.0 ms for `gibtesnicht`, 43.4 ms for `kueche`, 69.1 ms for `e` and 182.2 ms for the eight words.
  The `LIKE` step and the order by age came from that, not a new target.
- **Compared on the large home:** reading all rows and comparing in JavaScript took 42.7 to 44.7 ms
  for every text, here with a compiler that Hermes on the phone does not have. With 20 accented
  letters folded as well, `Oase` took 53.3 ms.

**What only a phone can show:** the real factor, reading from flash memory right after the start, the
SQLite that expo-sqlite ships, and whether typing stays smooth while the thread is blocked. Measure
the large home in a release build on both reference phones before v1.0, with the texts above.

## Alternatives

- **FTS5** – see "Context": a second copy with traces after a purge, more paths that can go wrong,
  and our spelling rules are not met without folding the texts ourselves.
- **A folded column next to the text** – it would go with its row, so no traces. But it needs a
  migration of all entries, every write must keep it correct, every backup grows, and a later change
  of the rule means rewriting all rows. The first thing to consider if the phone is too slow.
- **Read everything and compare in JavaScript** – simplest to write, but every search takes as
  long as the worst one, also for common words, and every row would have to cross into JavaScript.
  With the data set of ADR-0018 `Oase` took 667.6 ms, no less than in SQL.
- **An index in memory** – leaves no traces, but must be built after every start and kept correct
  after every write, purge and restore.
- **`LIKE` alone** – knows neither umlauts nor ignored spaces; `%` and `_` need escaping.
- **Best hits first** – needs every hit before the first can be shown; see the first query above.

## Consequences

- **Easier:** no migration, no new failure in writes, purge, backup or restore. A hit is never out of
  date. The sentence on deleted entries in the privacy text needs no exception for a search index.
- **Harder:** the time grows with the amount of text. A new searched field costs time in every search.
- **Order by age, not by fit:** with more than 50 hits of a kind, an older entry whose title matches
  exactly may be missing. The user adds a word, and the tab says that there are more.
- **Settings stay:** `enableFTS` of expo-sqlite keeps its default (ADR-0011). Nothing uses it.
- **Residual risk – crafted backup:** texts of up to 1 MiB each (ADR-0012 R6) can make a search slow.
  It changes nothing, and folding never makes a text longer in bytes.
- **For #609:** the rules of §1 to §3, the names of the fixed values as input, and tests that the
  `LIKE` step never loses a hit, for every letter of the list. Also on `openExpoLikeDatabase()`.
- **For #616:** passes the names and further words, limits the input to 100 characters, waits before
  it searches, and keeps hits and filter per kind.
- **Re-examine** if
  - a search in the large home takes more than 100 ms median on a reference phone,
  - a user reports that the search is slow,
  - timeline entries, text from PDFs or photos, or another large text is to be searched,
  - the app gets a second language, or users miss hits because of accents or "Kuche".

## Hard limits

- **Cost:** no new dependency, service or account.
- **User data:** the search reads on the device only. Nothing is sent, stored or logged, and there is
  no search history.
- **No data loss:** no write, no migration, no change to a stored format.
- **Security:** search text only as bound parameters; table and column names are fixed in the code.
- **No prompt injection:** entries and search text are only compared, never interpreted.
