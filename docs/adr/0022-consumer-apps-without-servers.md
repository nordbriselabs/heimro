# ADR-0022: Consumer apps only, without servers

- **Status:** Accepted
- **Date:** 2026-12-04
- **Scope:** org
- **Decided by:** architect (agent), 2026-12-04, after review by pr-reviewer, security-reviewer
- **Founder gate:** yes – supersedes the decided ADR-0008 (owner side of a platform with a later
  contractor tool), narrows the decided ADR-0003 ("cloud sync planned for v1.1") and ADR-0004
  ("cloud sync and sharing with a partner or tradesperson"), and departs from the spec's planned
  account and sync service
- **Supersedes:** ADR-0008
- **Amends:** ADR-0001 (only `apps/sync-api` as a later backend), ADR-0003 (only the planned cloud
  sync), ADR-0004 (only the planned cloud sync and sharing with a tradesperson; the data model
  stays)

## Context

ADR-0008 made Wallory the owner side of a platform whose contractor tool would follow later, with
one Nordbrise account and sync service (v1.1) that would also serve business accounts. ADR-0003
and ADR-0004 planned cloud sync and sharing with a partner or tradesperson from v1.1 on.

In a live session on 2026-12-04 the founder changed the direction (founder's own messages):

- Wallory is free permanently and open source (ADR-0021); "free, no paid tier" applies to all
  apps in `home-platform`.
- "Es wird eine reine App für Endnutzer. Unternehmen sind jetzt ausgeklammert. Keine Server
  Kosten. Alles lokal auf dem Gerät. Sharen mit Partner über Bluetooth oder was es auch immer da
  gibt. Gerät in der Nähe."
- Contractor tool: "Gibt keinen mehr."
- Stop criterion: "Kein Abbruch. Wir lassen es einfach laufen. Das ist jetzt keine Unternehmung
  mehr." The business gates of the spec are dropped entirely.

Without revenue there is nothing to pay for servers, and without a contractor side there is no
reason for accounts, roles or a shared backend.

## Decision

1. **Consumer apps only.** `home-platform` builds only apps for private households. There is no
   contractor tool, no B2B feature and no business account. This supersedes ADR-0008.
2. **No servers run by us.** There is no account, no cloud sync and no backend operated by
   Nordbrise Labs. All data stays on the device (ADR-0003 without its planned v1.1 cloud sync).
   `apps/sync-api` will not be built.
3. **Sharing with a partner happens directly between devices nearby** – over Bluetooth, the local
   network or the operating system's share mechanisms. The transport and the merge semantics are
   decided in their own ADR(s) before any sharing is built; this ADR does not choose them, but it
   sets the binding rules below for them.
4. **Backup stays.** Backup files written to storage the user chooses (ADR-0012) remain the way to
   keep data beyond one device.
5. **The sync-ready data model stays.** ADR-0004 and ADR-0007 (UUID v7 IDs, timestamps as INTEGER
   milliseconds UTC, soft delete, `change_log`) and the `device_id` of ADR-0011 §9 remain valid
   unchanged. They are exactly what a merge between two devices needs.

## Compatibility and data integrity

None. This ADR changes no stored data, no schema or migration, no `change_log` format, no backup
format and no `home-core` public API. Data already on devices stays as it is.

## Binding rules for the later sharing ADR(s)

The transport ADR and the merge ADR must satisfy these rules; departing from one needs a new ADR.

### Data integrity

- A transfer that fails, is cancelled or is interrupted never changes local data; received data is
  applied in one transaction or not at all.
- Data from a newer app version is rejected without changing local data, as for backups
  (ADR-0012).
- `change_log` entries are kept until the partner's device has confirmed that it applied them. A
  sent transfer can be refused, fail to apply or – over a file transport – give no feedback at
  all; truncating or purging `change_log` never relies on "sent".
- A shared Property includes everything that belongs to it or is referenced by it, including
  contacts without a `property_id` that its records link to. Device-local values (`device_local`,
  local settings) never travel.
- After applying, the receiver's database passes the integrity checks (foreign keys included),
  and the shared records and files are identical on both devices (hash comparison, as in A-Q-1).
- Merging records that both partners edited needs explicit, tested semantics on top of ADR-0004
  ("last write wins" via `updatedAt` is only a placeholder there; device clocks can be wrong,
  ADR-0007).
- Open question for the merge ADR: both partners already recorded the same home separately, so
  there are two Properties with different IDs. The merge ADR decides whether and how they can be
  combined, or that they stay separate.

### Security

- **Authenticated pairing:** data is sent only after both people have confirmed the other device
  (short code or QR code). Acceptance by the receiver alone does not protect the sender.
- **End-to-end encryption in transit,** whatever the transport. Neither Bluetooth pairing nor a
  "trusted" local network counts as protection.
- **Received data is untrusted input:** every record and `change_log` entry is validated against
  the `home-core` schema and its bounds before the preview; a received file name or path is never
  used as a storage path; there are size limits per file and per transfer; received images are
  re-encoded and stripped of EXIF and GPS data.
- **File transport** (AirDrop, Quick Share, file apps) uses only an encrypted and authenticated
  share file format, decided in the transport ADR. A received share file never goes through the
  backup restore path: a v1 restore (ADR-0012) replaces all data, so the receiver would lose their
  own entries. ADR-0012 §11 also accepts the unencrypted backup v1 only for the beta and does not
  support backups from other people as an import.
- **Discoverable only while the "share with partner" screen is open.** Permissions are requested
  only when sharing starts, with German purpose texts (iOS `NSLocalNetworkUsageDescription`,
  `NSBonjourServices`, `NSBluetoothAlwaysUsageDescription`; Android `NEARBY_WIFI_DEVICES`,
  `BLUETOOTH_SCAN`, `BLUETOOTH_ADVERTISE`, `BLUETOOTH_CONNECT` with `neverForLocation`).
- The transport ADR states exactly which fields travel; `device_id` and `change_log` carry IDs and
  column names only.

### Usability

- When the devices cannot connect (other operating system, missing permission, out of range), the
  app says why in plain words and offers a concrete way out – a button to the system settings, or
  the share file path. No dead end.

## Alternatives

- **Keep the contractor tool as a later product (ADR-0008)** – rejected by the founder: "Gibt
  keinen mehr."
- **Cloud sync with our own server** – needs an account system, operations and running server
  costs; the founder wants no server costs and no business.
- **The user's own cloud storage (iCloud Drive, Google Drive) as a sync channel** – needs no
  server of ours and could carry the share file, but the founder chose "local, device nearby".
  It stays out of scope; it would need its own ADR.
- **No sharing at all** – simplest, but the founder explicitly wants sharing with a partner.

## Consequences

- **Simpler privacy:** no processor, no server, no account data; the privacy notice describes only
  on-device storage, backups and the nearby transfer. It must also say that a shared Property is a
  copy: deleting it on one device does not remove it from the partner's device, and it contains
  third-party contact data (F9).
- **Risk – no common nearby API:** iOS (Multipeer Connectivity) and Android (Nearby Connections)
  have no shared OS API for direct transfer between the two platforms. Options for the transport
  ADR:
  - a peer connection over the local network (works across platforms, needs local network
    permission and both devices in one network);
  - Bluetooth LE (works without a network, but slow for photos);
  - exchanging a share file (not a backup, see above) through AirDrop, Quick Share or file apps (no own transport
    code, but a manual step, no live merge and no confirmation back to the sender).
- **Risk – merge semantics:** both partners editing the same Property is the hard part; it needs
  its own ADR and tests before anything is built.
- ADR-0006's amendment through ADR-0008 (no separate `trades-platform` repo) is moot; ADR-0006
  otherwise still applies.
- ADR-0001 stays: `home-core` remains the data model for a family of consumer apps; only its
  mention of `apps/sync-api` as a later backend no longer applies.
- ADR-0007 (line 25: "the later cloud sync (v1.1) compares `updated_at` values") and ADR-0010
  (line 106: "Revisit when cloud sync (v1.1) arrives") refer to the cloud sync that will not come;
  for them, read "the later device-to-device sharing" instead. Their decisions stay unchanged.
- The data model needs no second kind of author; the open M1 points from ADR-0008 (authorship,
  trade code list, business contacts) fall away unless a consumer feature needs them.
- **Founder edits needed:** mark ADR-0008 `Superseded by ADR-0022`, and ADR-0001, ADR-0003 and
  ADR-0004 "amended by ADR-0022". Agents do not edit decided ADRs.
- Revisit if a feature needs data to leave the device other than by backup or a nearby transfer,
  or if anything would need a server.
