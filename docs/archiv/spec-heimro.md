Abgelöst durch LEITLINIE.md. Nur Hintergrund; bindend ist die Leitlinie.

# Heimro – Specification (MVP)

Status: final, as of 2026-11-19. Translated from the German working draft. From now on this file
is the source of truth; changes go through pull requests.

## Overview

Heimro is a smartphone app in which private home and apartment owners record what is inside
their walls and what was installed where. It replaces photo folders, notes and spreadsheets with a
searchable digital home record ("Hausakte").

**Problem:** Once a wall is plastered, nobody knows where cables and pipes run. Color codes, tile
batches, invoices and warranties are scattered. When drilling, re-buying, repairing or selling the
house, this information is missing.

**Target group:** Private DIYers and renovators, home and apartment owners in Germany. Persona:
renovates alone or with contractors, takes lots of photos, but has no system.

**Scope of the product:** Heimro is a non-commercial consumer app for end users, free and
source-available, without servers (ADR-0022). All data lives on the device; sharing with a partner goes
directly between devices nearby.

**MVP goals**

- Photograph a wall and draw in utility lines with measurements in under 2 minutes
- Find materials, colors, invoices and warranties per room
- Export a complete home record as PDF
- Fully usable offline, without an account and without a server
- Free of charge and source-available (PolyForm Noncommercial 1.0.0, ADR-0032), no paid tier

**Non-goals of the MVP**

- No business or contractor features (construction diary, project management, customer lists)
- No floor plan drawing or 3D planning
- No advice on building codes, statics or electrical work (no liability risk)
- No cloud, no accounts and no servers, in any version (ADR-0022)

## Decisions

| Topic        | Decision                                                                                                                                                            | Reason                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Platform     | iOS and Android at launch                                                                                                                                           | One codebase with Expo, hardly any extra effort                                                               |
| Data storage | Local only, no account, no server (ADR-0022); from v1.2 sharing with a partner nearby (own ADR)                                                                     | Works offline, no login, no running costs                                                                     |
| Pricing      | Free of charge, permanently; source-available under PolyForm Noncommercial 1.0.0, no commercial use by others (ADR-0032); applies to all apps of the product family | Founder decisions 2026-12-04: no paid tier, now or later, in any app; 2026-12-12: no commercial use by others |
| Language     | German at launch, texts translatable from the start (i18n)                                                                                                          | Target market Germany, English cheap to add later                                                             |

## MVP features

The MVP (v1.0) comprises eleven feature areas. F1 to F3 are the foundation, F4 is the core feature.
F7 and F8 build directly on it. F9 to F11 complete the home record, and F11 also gives a regular
reason to open it (see "Usage rhythm and retention"); all three ship with v1.0 (#195).

### F1 Properties and rooms

_As a user I want to create my house with floors and rooms so that I can file everything
correctly._

- Create property (name, optional address, cover photo)
- Create and sort floors (e.g. basement, ground floor, upper floor, attic)
- Create, rename, delete rooms per floor
- Create walls per room (free name, e.g. "north wall" or "wall with door")

**Acceptance:** A house with 3 floors and 10 rooms is set up in under 5 minutes.

### F2 Capturing photos

_As a user I want to take photos quickly and assign them to the right room or wall right away._

- Take a photo with the camera or import from the gallery
- Several photos per wall, with date and optional note
- Stage tag per photo: "shell" (Rohbau), "before plastering", "finished"
- Photos are stored inside the app, not just linked to the gallery

**Acceptance:** From opening the app to a saved photo on a wall in at most 4 taps.

### F3 Materials and colors per room

_As a user I want to know which paint, tile or laminate is installed in a room so that I can re-buy
or repair._

- Material entry: category (paint, tile, flooring, wallpaper, other), manufacturer, product name,
  color code, batch, quantity, shop, date, photo of the label
- Assignment to a room or wall
- List of all materials in the house, filterable by category

**Acceptance:** Searching for "RAL 9010" finds all rooms with this color.

### F4 Drawing utility lines on wall photos (core feature)

_As a user I want to mark and measure cables, pipes and sockets on a wall photo so that I can drill
safely later._

- Drawing tools on the photo: line and polyline (utility line), point (socket, connection, valve)
- Utility type with color and symbol: electrical, cold water, hot water, heating, sewage,
  network/data, gas, other
- Measurements: distance of a marking to floor, ceiling or wall edge in cm (manual input)
- Reference measurement: the user marks a known distance (e.g. a 1 m folding rule); further
  measurements are estimated from it and shown as "approx."
- Show and hide layers per utility type
- Edit, move, delete markings; the original photo stays unchanged
- In-app notice: this is your own documentation, always check with a wire detector before drilling

**Acceptance:** A wall with 3 lines, 2 sockets and measurements is documented in under 2 minutes
and can be zoomed without stutter on an iPhone.

### F5 Invoices and warranties

_As a user I want to photograph receipts and be reminded in time before a warranty expires._

- Capture a document: photo or PDF, title, vendor or contractor, date, amount, warranty until
- Assignment to property, room or device (e.g. heating, washing machine)
- Create a device: name, manufacturer, model, serial number, installation date, optional room;
  basis for later maintenance reminders
- Local push reminder 30 days before the warranty ends (configurable)
- List of all documents, sorted by date, filterable by room

**Acceptance:** The reminder arrives at the configured time even without internet.

### F6 PDF export of the home record

_As a user I want to hand my home record to a contractor or buyer as a PDF._

- Export the whole property or individual floors and rooms
- Content: cover page, table of contents, per room the wall photos with drawn lines and legend,
  material list, document list (document images optional)
- Share via the system share sheet (mail, WhatsApp, Files)

**Acceptance:** A house with 10 rooms and 50 photos is exported in under 30 seconds.

### F7 Before/after overlay (MVP)

_As a user I want to lay the shell photo over the finished wall so that I can see where the lines
are behind the plaster today._

- Select two photos of the same wall: base (usually "finished") and overlay (usually "shell" or
  "before plastering")
- Opacity slider 0–100 % and swipe comparison (drag a divider left/right)
- Two-point alignment: the user sets the same two points on both photos (e.g. socket, door corner);
  this yields translation, rotation and scale
- Fine-tuning by pinch, rotate and pan; the alignment is saved and can be changed at any time
- Transfer markings: annotations of the overlay photo can be copied to the base photo with one tap;
  transferred measurements count as "approx."
- Warning if the photos have very different perspectives (alignment error of the control points
  above a threshold)
- In-app tip: take shell photos as frontally as possible and from the same spot; optional ghost
  image of the older photo as a camera aid
- PDF: overlay view optional per wall

**Acceptance:** Two photos of a wall are aligned in under 60 seconds; after transfer, markings
deviate at the control points by at most 2 % of the image width.

### F8 Drill check (MVP)

_As a user I want to see at a glance before drilling where lines run in this wall that I have
documented myself._

- Entry: "Drill check" button on every wall, plus a quick action on the home screen (recently used
  walls)
- Shows the latest wall photo with all markings of this wall, including those transferred via F7;
  all utility types shown
- Safety margin: each line gets a semi-transparent band to the left and right; the user sets its
  width (default 0 cm = off). The app suggests no value and cites no standard
- Tapping a point on the wall shows the distance to the nearest marked line in cm (only with
  calibration or measurements, otherwise visual only) and the utility type
- Indicator based only on the user's own data: red = within the user's safety margin, grey = no
  marking nearby. No "green", so nothing is mistaken for clearance
- Missing data is named: "No shell photos for this wall" or "Measurements are estimated"
- Liability notice on every opening as a short line (not dismissible): own documentation without
  guarantee, check with a wire detector before drilling

**Acceptance:** From the home screen to the drill check of a recently used wall in at most 2 taps;
with a calibrated photo the displayed distance deviates at most 2 cm from the manually computed
distance.

### F9 Contractors and contacts

_As a user I want to know who did what in my house and reach that company again quickly._

- Create contact: name, company, trade (stable keys, see "Data model"; German labels via i18n),
  phone, email, website, note
- Optional import from the address book (one-time import of single contacts, no ongoing sync, no
  full access needed). It ships with its privacy notice and store justification (see "Open
  questions"); both are done before the first build that reaches testers
- Links to documents ("contractor" field instead of free text), devices ("installed by") and
  timeline entries (F10)
- Contact detail shows everything linked to this company, plus the total of its documents
- Call, mail, website directly via the system
- No rating system, no sharing of contacts

**Acceptance:** A document can be assigned to an existing contact in at most 2 taps; the contact
detail lists all linked documents and devices.

### F10 Renovation timeline

_As a user I want to see the history of my house as a timeline: what was done when, where, by whom
and for how much._

- Create an event: title, kind (renovation, repair, maintenance, installation, construction phase,
  other), date or period, location (property, room or wall), cost, contractor (F9), note
- Link existing photos, materials and documents instead of entering them twice; take new photos
  directly inside the event
- Timeline per property and per room, newest first, filterable by kind and year
- Cost overview per year and per room (sum of event costs)
- Automatic suggestions: if several photos and a document are captured in the same room on one day,
  the app suggests an event (suggestion only, never created automatically)
- PDF export (F6) optionally gets a "Timeline" chapter. Because the PDF goes to buyers, tenants and
  contractors and events hold third-party personal data, the export dialog has three switches for
  it – costs, notes, contractor. All are on by default (founder decision, 2026-12-04; the F6 text
  follows in its own PR)

**Acceptance:** An event with 3 linked photos and a document is created in under 90 seconds; the
yearly cost total equals the sum of the individual costs (unit test).

**Event rules** (checked in the `home-core` event repository; the rules must stand before its first
code in M7):

1. **Contractor name stays.** When an event is linked to a Contact, the repository copies the
   contact's company name (its name if it has no company) into `event.vendor`, like `document.vendor`
   (founder decision on #111, E1). The text stays when the link is removed or the contact is purged
   after 30 days in the trash. Unlinking a contact does not clear it. The contact's delete dialog
   says that the name stays as text on documents and events.
2. **Text.** `title` is required, 1–120 characters, a single line, under the "Names" rules in
   "Field types and conventions". `note` is up to 5,000 characters under the `Room.notes` rules.
   `vendor` follows the "Names" rules. Empty optional text is stored as `null`.
3. **Days.** `started_on` and `ended_on` are real calendar days in `YYYY-MM-DD` (no 2027-02-30).
   If `ended_on` is set, it is not before `started_on`; the same day is valid.
4. **Cost.** `cost_cents` is a whole number of cents, with any sign: a negative amount is a credit
   note or refund, and sums stay plain sums (founder decision, 2026-12-04).
5. **Location.** An event on a wall also carries that wall's `room_id`, as a Photo does, so the room
   timeline finds it. The chain must be consistent (wall belongs to room, room to property).
6. **Same property.** Linked photos, materials, documents and `contact_id` must belong to the
   event's property (a material through its room and floor). The repository rejects others; this
   keeps a later share per property (ADR-0004, ADR-0022) from exposing or breaking links. A Contact
   without a property (`property_id` NULL) may be linked to an event of any property; `vendor`
   keeps its name. A shared Property brings such a linked contact along (ADR-0022 and "Partner
   sharing (v1.2)"). Rule confirmed by the founder, 2026-12-04.
7. **No trashed targets.** Linking a photo, material, document or contact that is in the trash is
   rejected (chain check, `src/repositories/chain.ts`).

### F11 Maintenance plan

_As a user I want to be reminded of recurring tasks in my house so that nothing breaks or expires
because I forgot it._

- Maintenance task: title, interval (months), next due date, optional device (F5) or room, note
- Suggested tasks per property template, all optional and editable, e.g. test smoke detectors
  (12 months), bleed radiators (12 months, autumn), change ventilation filter (6 months), clean
  gutters (12 months, autumn), service the heating (12 months)
- Local reminder on the due date (configurable lead time); without internet, like F5
- "Done" in one tap: sets the next due date from the interval and creates a timeline event (F10,
  kind "maintenance") to which a photo or document can be added
- List "Due soon" on the home screen (next 30 days), plus a list of all tasks per property
- Every reminder type can be switched off in the settings
- No advice on legal obligations (e.g. chimney sweep, smoke detector law): suggestions only, the
  user decides

**Acceptance:** Suggested tasks for a detached house are accepted in at most 3 taps; marking a task
as done sets the next due date correctly (unit test, including month ends) and creates exactly one
event.

### Cross-cutting

- Global search across rooms, materials, documents and notes
- Backup and restore as a file (ZIP) to the device or to a folder the user picks (e.g. iCloud Drive / Google Drive through the system file picker; no own cloud service)

## Screens and navigation

The app has four tabs and a global camera button. The path to any wall is always property → floor
→ room → wall; the camera can start from anywhere and asks for the assignment afterwards.

**Tab structure**

1. **Home** – property overview (floors as sections, rooms as tiles)
   - "Due soon" list: maintenance tasks of the next 30 days (F11), with a link to the full list of
     all tasks per property (maintenance plan)
   - Timeline (F10) per property, reached from the property overview, and per room, reached from
     the room detail
   - Room detail: walls, materials, devices, documents of the room, timeline of the room
     - Wall detail: photos by stage, drill check (F8), overlay (F7)
       - Photo editor: drawing and measuring (F4)
2. **Search** – global search with filters (room, material, document, device, contact)
3. **Documents** – three segments: **Documents** | **Devices** | **Contacts**. M4 builds Documents and Devices; Contacts joins in M6. The tab always opens
   on Documents. The add action is labelled with what it creates ("+ Dokument", "+ Gerät",
   "+ Kontakt", via i18n).
4. **More** – switch property, export, backup, "Mit Partner teilen" (from v1.2), settings, legal (own license PolyForm Noncommercial 1.0.0, third-party licenses "Open-Source-Lizenzen" (#259), link to the source code)

The timeline and the maintenance plan have no tab of their own. The restructure is done before M6
(founder decision 2026-12-04); the timeline entry points arrive with M7 and the maintenance plan
with M8.

The camera button (floating action button) sits above the Home and Documents tabs and remembers the
last used wall.

| Screen               | Purpose                                                           | Feature       |
| -------------------- | ----------------------------------------------------------------- | ------------- |
| Onboarding           | Value in 3 images, create property                                | F1            |
| Property overview    | Floors and rooms, recently used walls, timeline entry, "Due soon" | F1            |
| Edit floor/room      | Create, sort, rename, delete                                      | F1            |
| Room detail          | Walls, materials, devices, documents, room timeline               | F1, F3, F5    |
| Wall detail          | Photos grouped by stage                                           | F2            |
| Camera               | Capture, choose stage, assign                                     | F2            |
| Photo editor         | Lines, points, measurements, calibration, layers                  | F4            |
| Overlay              | Align and compare two photos                                      | F7            |
| Drill check          | All markings, safety margin, distance display                     | F8            |
| Material list/detail | Capture, filter, label photo                                      | F3            |
| Document list/detail | Capture, warranty, reminder                                       | F5            |
| Device detail        | Master data, linked documents                                     | F5            |
| Contact list/detail  | Contractors, links                                                | F9            |
| Timeline             | Per property and room from Home; event detail, costs              | F10           |
| Maintenance plan     | Home → "Due soon" and full list; suggestions, mark as done        | F11           |
| Export               | Choose scope, preview, share                                      | F6            |
| Backup and restore   | Create ZIP, import                                                | Cross-cutting |
| Settings             | Reminders, safety margins (F8), storage                           | Cross-cutting |
| Trash                | Restore deleted items for 30 days                                 | Cross-cutting |

## Core flows

Four flows decide the first impression; each gets its own Maestro flow.

**Onboarding (goal: first wall in under 3 minutes)**

1. Three explainer images: photograph wall → draw lines → drill safely later; skippable
2. Create property: name and template (detached house: basement, ground floor, upper floor, attic ·
   apartment: one floor · empty)
3. Create the first room or pick from suggestions (kitchen, bathroom, living room …)
4. Straight into the camera for the first wall; the liability notice appears before the first
   drawing
5. No account, no up-front permission prompts: camera and notification permissions are requested on
   first use

**Documenting the first wall (F2 + F4)**

1. Camera button → take photo → choose stage (default: "before plastering")
2. Assignment: last used wall preselected, otherwise choose a room and create a new wall with one tap
3. The editor opens: choose utility type, draw a line, place sockets
4. Optional reference measurement: two points on the folding rule, enter the length
5. Enter distances to floor/ceiling/edge; saving happens automatically after every stroke

**Drill check (F8)**

1. Home screen → recently used wall → "Drill check"
2. View with all lines and the user's own safety margin
3. Tap the planned drill spot → distance to the nearest line and utility type
4. Notice "check with a wire detector" stays visible

**Capturing a document (F5)**

1. Documents tab (always opens on the Documents segment) → "+ Dokument" (the add action is labelled with what it creates: "+ Dokument", "+ Gerät", "+ Kontakt", via i18n) → photo or PDF
2. Title, date, amount, warranty until (quick picks: 2, 3, 5 years from date)
3. Assign to room or device, optionally create a new device
4. The reminder is automatically scheduled 30 days before the warranty ends and shown

## Edge cases and error handling

Principle: never lose data, never leave the user in the dark, never a dead end without a next step.

| Situation                                             | Behavior                                                                                                                                                                                                                          |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Device storage almost full (< 200 MB)                 | Warning banner before capture; saving does not start if the photo cannot be written completely                                                                                                                                    |
| Camera or photo access denied                         | Explanation plus button to system settings; gallery import remains as an alternative                                                                                                                                              |
| Notifications denied                                  | Reminders are still stored and marked "due" in the document list; notice with link to settings                                                                                                                                    |
| iOS limit of 64 scheduled notifications               | Only the next 60 reminders (warranties and maintenance together) are scheduled; rescheduled on every app start                                                                                                                    |
| Time zone or device time changed                      | Reminders are recomputed on next start (dates are calendar days, not UTC times)                                                                                                                                                   |
| Deleting a room, floor or property with content       | Dialog states the number of affected photos, materials, documents; everything goes to the trash (30 days)                                                                                                                         |
| Deleting a device                                     | Linked documents are kept and then belong to the room or property                                                                                                                                                                 |
| Deleting a contact (F9)                               | Links are removed, documents and events stay; the company name remains as text on the document and on the event (`vendor`)                                                                                                        |
| New phone or reinstall                                | Data only comes back via backup (or, from v1.2, from a partner's device) – the app shows a backup hint once after the first saved wall photo, with a "Backup erstellen" action, then monthly if no backup is younger than 30 days |
| Restoring a backup while data exists                  | v1.0 only replaces (no merge); a safety backup is created automatically first                                                                                                                                                     |
| Backup from a newer app version                       | Rejected with "Please update the app"; older backups are migrated on import                                                                                                                                                       |
| Backup file corrupted                                 | Checksum fails → abort without changing existing data                                                                                                                                                                             |
| Migration fails on app start                          | Transaction is rolled back, app starts in safe mode (ADR-0011/0012: notice, backup, restore and, where it helps, retry; no data screens); automatic database copy before every migration                                          |
| App crash while drawing                               | Every completed stroke is saved; an unfinished stroke is lost                                                                                                                                                                     |
| HEIC or very large photos                             | Converted to JPEG, resized to 3000 px long edge; EXIF orientation applied, GPS data removed                                                                                                                                       |
| Original photo deleted from the gallery               | No effect, the app keeps its own copy                                                                                                                                                                                             |
| PDF becomes very large (> 50 MB)                      | Notice before export, option "compress images more" or export per floor                                                                                                                                                           |
| Overlay photos do not match (F7)                      | Warning on high alignment error; transfer stays possible, measurements are marked "approx."                                                                                                                                       |
| Drill check without calibration and measurements (F8) | Visual view only, no cm values, hint "add a reference measurement for distances"                                                                                                                                                  |

## Detailed acceptance criteria

The "Acceptance" line of each feature is the target; this table turns it into testable cases. Every
ID is referenced in the pull request and covered by a unit test (U) or a Maestro flow (E). Reference
devices for timings and fps: iPhone 12 and Pixel 6 (release builds).

| ID      | Given                                                   | When                                          | Then                                                                          | Test                  |
| ------- | ------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------- | --------------------- |
| A-F1-1  | Fresh install                                           | User picks the "detached house" template      | Property with 4 floors exists, order basement → attic                         | E                     |
| A-F1-2  | Room with 2 walls and 5 photos                          | Room is deleted                               | Dialog states 2 walls and 5 photos; everything is in the trash and restorable | U + E                 |
| A-F2-1  | A last used wall exists                                 | Camera button → shutter → save                | Photo belongs to that wall, at most 4 taps                                    | E                     |
| A-F2-2  | Photo 4032 × 3024 HEIC with GPS                         | Import from gallery                           | Stored as JPEG with 3000 px long edge, without GPS                            | U                     |
| A-F3-1  | 3 rooms, 2 of them with color "RAL 9010"                | Search "ral9010"                              | Both rooms found (case and spaces ignored)                                    | U                     |
| A-F4-1  | Calibrated photo, reference 100 cm                      | Line over 50 cm of the reference distance     | Shows "approx. 50 cm" (± 1 cm)                                                | U                     |
| A-F4-2  | Photo with 3 lines and 2 sockets                        | Pinch zoom 1× → 5×                            | At least 55 fps in the release build                                          | E (measured manually) |
| A-F4-3  | Photo with markings                                     | Delete a marking and restart the app          | Marking gone, original photo byte-identical                                   | U                     |
| A-F5-1  | Document with warranty ending in 31 days, airplane mode | Wait one day (advance device time)            | Local notification appears                                                    | E                     |
| A-F5-2  | 70 documents with future reminders                      | App start                                     | Exactly 60 notifications scheduled, earliest first                            | U                     |
| A-F6-1  | Property with 10 rooms and 50 photos                    | Export whole property                         | PDF in under 30 s, markings congruent with the in-app view                    | E                     |
| A-F7-1  | Two photos of the same wall                             | Set two control points per photo              | Overlay congruent, deviation at the points ≤ 2 % of image width               | U                     |
| A-F7-2  | Aligned photos with 3 lines on the shell photo          | "Transfer markings"                           | Base photo has 3 lines, measurements marked "approx."                         | U + E                 |
| A-F8-1  | Wall with an electrical line, safety margin 10 cm       | Tap 5 cm next to the line                     | Red marking, shows "electrical, approx. 5 cm"                                 | U + E                 |
| A-F8-2  | Wall without photos in stage "shell"                    | Open drill check                              | Notice "No shell photos", no indicator other than grey                        | E                     |
| A-F9-1  | Contact with 2 documents                                | Delete contact                                | Documents stay, company name kept as text                                     | U                     |
| A-F10-1 | 3 events in 2027 at €100.00, €250.50, €49.50            | Cost overview 2027                            | Total €400.00                                                                 | U                     |
| A-F10-2 | Event linked to a contact "Muster GmbH"                 | Contact is purged after 30 days               | Event stays, `vendor` still "Muster GmbH", `contact_id` empty                 | U                     |
| A-F10-3 | Event with `started_on` 2027-03-10                      | Save with `ended_on` 2027-03-09 or 2027-02-30 | Rejected, nothing written                                                     | U                     |
| A-F10-4 | Event on a wall                                         | Save                                          | `room_id` is the wall's room; room timeline lists it                          | U                     |
| A-F10-5 | Property A and B; photo in B, or photo in the trash     | Link the photo to an event of A               | Rejected, nothing written                                                     | U                     |
| A-Q-1   | Property with all entities                              | Backup → delete app → reinstall → restore     | All records and files identical (hash comparison)                             | U + E                 |

## No limits

Heimro has no paid tier and no limits on entries; every feature is available to everyone (see
"Free and source-available" below).

- Data always stays readable and exportable (no holding data hostage)
- PDF export includes document images and has no watermark

## Data model

All tables are ready for partner sharing from the start: UUID as primary key, `created_at`, `updated_at` and
`deleted_at` (soft delete) in every table, plus a nullable `trash_group_id` (ADR-0026 point 1). Images are stored as files in the app directory; the
database only stores the path.

| Entity                                   | Key fields                                                                                                                                          | Relationship                                                                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Property                                 | name, address?, cover_photo_id?                                                                                                                     | has many Floors, Devices, Documents                                              |
| Floor                                    | property_id, name, sort_order                                                                                                                       | has many Rooms                                                                   |
| Room                                     | floor_id, name, notes?, sort_order                                                                                                                  | has many Walls, Materials, Devices, Documents                                    |
| Wall                                     | room_id, name, width_cm?, height_cm?                                                                                                                | has many Photos                                                                  |
| Photo                                    | property_id, room_id?, wall_id?, file_path, width_px, height_px, stage (shell/before_plaster/finished), taken_at, note?                             | belongs to property, room or wall; has many Annotations, at most one Calibration |
| Annotation                               | photo_id, kind (line/polyline/point), utility_type, points (JSON, normalized coordinates 0–1), label?, note?, source_annotation_id?, is_transferred | has many Measurements                                                            |
| Measurement                              | annotation_id, reference (floor/ceiling/left/right), distance_cm, is_estimated                                                                      | belongs to Annotation                                                            |
| Calibration                              | photo_id, point_a, point_b, real_length_cm                                                                                                          | for measurement estimation                                                       |
| PhotoAlignment                           | base_photo_id, overlay_photo_id, transform (JSON: tx, ty, scale, rotation), control_points (JSON), error_px                                         | links two photos of the same wall (F7)                                           |
| Material                                 | room_id, wall_id?, category, manufacturer?, product?, color_code?, batch?, quantity?, unit?, shop?, purchased_at?, label_photo_id?                  | always belongs to a room, optionally to a wall of that room                      |
| Device                                   | property_id, room_id?, contact_id?, name, manufacturer?, model?, serial_number?, installed_at?, note?                                               | belongs to property, optionally to room; has many Documents                      |
| Document                                 | property_id, room_id?, device_id?, contact_id?, title, vendor?, date?, amount_cents?, warranty_until?, file_path, file_type                         | has at most one Reminder                                                         |
| Reminder                                 | document_id, remind_at, done                                                                                                                        | local notification                                                               |
| Contact                                  | property_id?, name, company?, trade (enum), phone?, email?, website?, note?                                                                         | referenced by Document, Device, Event (F9)                                       |
| Event                                    | property_id, room_id?, wall_id?, title, kind (enum), started_on, ended_on?, cost_cents?, contact_id?, vendor?, maintenance_task_id?, note?          | timeline entry (F10)                                                             |
| EventPhoto, EventMaterial, EventDocument | event_id, photo_id / material_id / document_id                                                                                                      | n:m links (F10), own tables instead of parent_type                               |
| MaintenanceTask                          | property_id, room_id?, device_id?, title, interval_months, next_due_on, last_done_on?, template_key?, note?                                         | recurring task (F11); "done" creates an Event                                    |
| Setting                                  | key, value (JSON)                                                                                                                                   | e.g. safety margin per utility type (F8), reminder lead time                     |

- Annotation coordinates are normalized (0–1) relative to the photo so they fit exactly at any
  image size and in the PDF
- `utility_type` is an enum: power, water_cold, water_hot, heating, sewage, network, gas, other
- Assignment via real foreign keys instead of parent_type/parent_id: Photo, Device and Document
  always carry `property_id`, plus optionally the more specific IDs (`room_id`, `wall_id`,
  `device_id`). The most specific ID set determines the assignment.
- The repositories in `home-core` check that the chain is consistent, e.g. that `wall_id` belongs
  to `room_id`. The ever-present `property_id` makes sharing per property easier later.
- In code the entities are named as in the table (English, e.g. Property, not "House"); German
  terms exist only in the UI
- Schema and migrations live in `packages/home-core`; migrations are versioned and run
  automatically on app start
- Contact and Event tables (F9/F10) are created in M1 already so that no migration of existing data
  is needed later
- `Event.vendor` (nullable text, F10 rule 1) is not in the M1 schema. It is added before M7 writes
  its first event, by an additive migration (a nullable `ADD COLUMN`; there are no event rows
  before M7, so no data changes). Detail: `architect`
- MaintenanceTask and `Event.maintenance_task_id` (F11) are added in M8 as an additive migration
  (new table, new nullable column); existing data is not changed
- Safety margins live in Setting, not on the photo: they are a personal preference, not a property
  of the wall
- The trash view lists the roots of the deletion groups (ADR-0026 point 1): every soft delete has
  one root row, and the root and every row its cascade takes to the trash carry the stored marker
  `trash_group_id` (the root's ID) next to `deleted_at`. The view is not derived from `deleted_at`
  alone. It never promises a fixed date of final deletion, only "frühestens" a date (see "Deletion
  behavior")
- Stored formats and schema calls, confirmed by the founder in #40:
  - Table names are singular snake_case (`property`, `floor`, `room`, `wall`, `photo`,
    `annotation`, `measurement`, `calibration`, `photo_alignment`, `material`, `device`,
    `document`, `reminder`, `contact`, `event`, `event_photo`, `event_material`, `event_document`,
    `setting`); they are the values of `change_log.entity`
  - Material `category`: `paint`, `tile`, `flooring`, `wallpaper`, `other`; `unit` is free text
  - Document `file_type`: `image`, `pdf`
  - Event `kind`: `renovation`, `repair`, `maintenance`, `installation`, `construction_phase`,
    `other`
  - Contact `trade`: `electrical`, `plumbing`, `heating`, `painting`, `tiling`, `flooring`,
    `carpentry`, `roofing`, `other`
  - Trade keys are permanent once written; only new keys are added; labels come via i18n
  - `Reminder.notification_id` is dropped: it is a device-local OS ID, and reminders are
    rescheduled on every start anyway
  - Link tables (`event_photo`, `event_material`, `event_document`) keep their own UUID and
    sharing fields; at most one active link per pair. `setting.key` is unique among active rows
  - Setting table is created in M1 (schema only); its repository comes with its first user in M4
    (warranty reminder). Device-local values never go into Setting. Keys and values: "Settings: keys
    and values"
  - Authorship: no authorship column on Photo, Annotation or Measurement in v1.0. A nullable
    column may be added later with a plain `ADD COLUMN`; NULL then means "the owner on this
    device", since no other author can exist before sharing

### Field types and conventions

- IDs: UUID v7 as TEXT (time-sortable, good for merging); generated by the app, never by SQLite
  (ADR-0007)
- Timestamps: INTEGER, milliseconds UTC (`created_at`, `updated_at`, `deleted_at`); `number` in
  TypeScript, no ISO strings or `Date` objects in the model (ADR-0007)
- Calendar dates without time (`purchased_at`, `warranty_until`, `started_on`): TEXT as YYYY-MM-DD,
  so time zones never shift days. Also `Device.installed_at`, `Document.date` and
  `Reminder.remind_at` (calendar days, see "Edge cases"), confirmed by the founder in #40
- `Photo.taken_at` is a moment: INTEGER, milliseconds UTC (#40)
- Booleans (`is_transferred`, `is_estimated`, `done`): INTEGER 0/1, NOT NULL DEFAULT 0 (#40)
- Measures: `distance_cm`, `real_length_cm`, `error_px` and `quantity` are REAL (#40). Calibration
  `point_a` and `point_b` are JSON `{x, y}` with values in 0–1, validated with Zod (#40)
- Money: INTEGER in cents; `currency TEXT NOT NULL DEFAULT 'EUR'` next to `amount_cents` and
  `cost_cents`, currency fixed to EUR in v1.0 (#40)
- Enums (ADR-0011): TEXT without a CHECK constraint; values lower-case English (power,
  water_cold …) and permanent, never renamed or removed. `home-core` checks every enum value on
  every write and on backup import. A new value comes with a migration that raises the schema
  version. No CHECK constraints at all: length and range limits live in `home-core` code too,
  because SQLite cannot alter a CHECK constraint and loosening one would need a table rebuild (#31)
- JSON fields (`points`, `transform`, `control_points`): TEXT, validated with a Zod schema in
  `home-core` on every write
- File paths: relative to `files/` inside the data folder (ADR-0011), never absolute
  (absolute paths change with iOS updates and on restore); lower-case ASCII segments by the path
  rule of ADR-0012
- Required fields: only those without "?" in the table
- Text rules, confirmed by the founder in #31 (checked in `home-core`, lengths counted in Unicode
  code points after cleaning: a single emoji counts as 1, a family emoji of three people (3 emoji +
  2 joiners) counts as 5; lone surrogates are rejected in every text field):
  - Names (Property, Floor, Room, Wall): 1–120 characters, a single line. Each run of whitespace
    containing a tab or line break (LF, CR, CRLF, VT, FF, NEL) becomes one space; only the plain
    space U+0020 joins such a run (NBSP does not), and runs of plain spaces stay as typed. Then
    the name is NFC-normalised and trimmed; the cleaned value is stored. Empty after cleaning means
    "required".
    Other control characters, U+2028/U+2029 and bidi controls (U+202A–U+202E, U+2066–U+2069) are
    rejected; zero-width characters stay allowed (emoji sequences need U+200D)
  - `Room.notes` up to 5,000 and `Property.address` up to 200 characters, multi-line: NFC and
    trimmed; tab, LF, CR and U+2028/U+2029 kept; other control characters (including VT, FF, NEL)
    and bidi controls rejected
  - Empty optional text is stored as `null`, never `''`
- `sort_order` (Floor, Room): integer ≥ 0
- Wall sizes (`width_cm`, `height_cm`): whole centimetres, 1–10,000
- Photo, confirmed by the founder in #40: `note` up to 5,000 characters under the `Room.notes`
  rules; `file_path` relative and without `..`; `width_px` and `height_px` integers ≥ 1

### Settings: keys and values

Setting rows hold backed-up, personal preferences. This section fixes which keys exist and what their
values are, so that M4 and M5 can register the value schema (#112; rules (a) and (b) in
`packages/home-core/CLAUDE.md`). Technical detail of the schema registration is the `architect`'s.

**Key rules**

- A key is a fixed, lower-case string from this list (`a-z`, `_`, `.` as separator). Keys are
  permanent once written: never renamed, never given a new meaning; a changed meaning is a new key.
  The repository refuses a key that is not in the list.
- **No scope in the key.** No key names a Property, Room, Wall or any other entity ID. The
  preference is global for the user. Reason: a key like `safety_margin:<property-id>` is a reference
  that no foreign key knows and the purge (#105) cannot find, so a permanently deleted Property
  would leave its settings in every later backup. A scope per entity would need its
  own table with a foreign key (additive migration), not a longer key. Enum values such as
  `utility_type` are not entities and may appear inside a value.
- Each key has exactly one value schema, with a cap on every string, array and number, and a
  default that applies while no active row exists. The app works with no setting rows at all.
- Never in `setting` or `device_local`: PIN, sync token, passphrase or any other secret. Both
  tables go into every backup, and a backup v1 is unencrypted (ADR-0012 §11). Such values belong in
  the platform keystore. Also never: a file path, a device-local value (`device_local`, ADR-0011
  point 9).

**Keys by milestone**

| Key                              | Value (JSON)                                                                                      | Default | Milestone | Feature |
| -------------------------------- | ------------------------------------------------------------------------------------------------- | ------- | --------- | ------- |
| `reminder.warranty.enabled`      | boolean                                                                                           | `true`  | M4        | F5      |
| `reminder.warranty.lead_days`    | integer, 0–365 (days before `warranty_until`)                                                     | `30`    | M4        | F5      |
| `drill_check.safety_margin_cm`   | object: optional integer 0–100 per `utility_type` (cm to each side); a missing type means 0 (off) | all 0   | M5        | F8      |
| `reminder.maintenance.enabled`   | boolean                                                                                           | `true`  | M8        | F11     |
| `reminder.maintenance.lead_days` | integer, 0–365                                                                                    | `0`     | M8        | F11     |

- M4 is the first milestone that writes a setting (F5). If M4 ships without the safety margin, its
  key arrives with M5 by the rule below. The M8 keys are listed only so that nobody invents other
  names; they are registered with F11.
- The safety margin is one preference for the user, not per Property or per photo (see above). The
  F8 text "the user sets its width" therefore means: per utility type in the settings, applied to
  every line of that type; no value is suggested and no standard is cited.
- Language: not a setting. The language follows the device locale (ADR-0005). If a language choice
  inside the app is added later, it is device-local (`device_local`), because a restored
  language would surprise on another device.
- Storage usage (settings screen) is derived, not stored.
- The settings screen is built in M4, with the first setting (founder decision, 2026-12-04). Later
  milestones add their entries to it.

**Crash reports:** not a setting. There is no crash-reporting SDK (ADR-0022 and "Non-functional
requirements"); crash information comes only from the operating systems' own reports, which the
user opts into in the system settings (founder decision, 2026-12-04). The settings screen shows no
crash-report entry.

**Migration and schema version**

- Every new key and every wider value schema (a higher cap, a new allowed value) ships in a PR with
  a migration that raises the schema version (`db:generate --custom`, comment-only if nothing else
  changes), as for a new enum value. Otherwise an older app would read a newer backup that holds
  such rows as `backup-corrupted` instead of `backup-newer` (ADR-0012 §2).
- A value schema is only ever widened. A narrower or different format is a new key; old rows keep
  their meaning.

**Backup validation (ADR-0012 R6)**

- R6 checks column by column, so until a schema is registered every `setting` row makes a backup
  `backup-corrupted`, and `insertEntity` refuses the row. Validation must satisfy both: (1) every
  value passes the schema of its own key, and (2) a row whose key is not in the list is invalid.
  Whether that is one value schema for the column that accepts the union of all keys' values plus a
  separate key check, or a key-aware check, is for the `architect` (see "Open questions").

**Partner sharing notes (v1.2)**

- Setting rows never travel with a shared Property: they have no `property_id` (ADR-0022, "Partner
  sharing (v1.2)").

### Indexes

- Every foreign key (`property_id`, `room_id`, `wall_id`, `photo_id`, …) gets an index
- `updated_at` in every table (for later merging and "recently changed")
- Full-text search: SQLite FTS5 table `search_index` with room, material, document, device, contact
  and note text; maintained by the repositories, not by triggers, so the logic stays testable. It is
  derived data, rebuildable, and not part of M1: it comes in M5 with a hand-written SQL migration
  (#40)
- Partial index `WHERE deleted_at IS NULL` on the most frequent list queries

### Deletion behavior

- Deleting is always a soft delete (set `deleted_at`); repositories cascade downwards: property →
  floors → rooms → walls → photos → annotations, measurements, calibration, alignments
- Confirmed by the founder in #40: everything whose most specific assignment lies inside the
  deleted subtree goes to the trash with the same `deleted_at`: also materials, devices, documents,
  reminders and events, including event links that touch a trashed row. Contacts go only with
  their property
- All children of a cascade get the same `deleted_at` value and the marker `trash_group_id`, set
  in one transaction (ADR-0026 point 1). A group is its root plus every trashed row whose marker
  names it (at first the rows of its cascade; a link row can later move in), never selected by `deleted_at`; "restore" restores
  exactly that group, with the exceptions of ADR-0026 point 6: a link row (`event_photo`,
  `event_material`, `event_document`, `photo_alignment`) whose other parent is in another trash
  group stays in the trash and moves to that group, and an assignment to a Room, Wall or (for a
  Contact) Property is cleared only when that target is trashed in another group (a target in the
  same group is restored with it and the assignment stays), so a restored Contact can become
  global (#104 question 2 (c)). Other link references to trashed rows stay, except
  `property.cover_photo_id`, which is cleared on restore (#132). A restore runs in one
  transaction; a refusal writes nothing. A restore is refused
  (`restore-blocked`) only when a parent reference points into another trash group, a unique index
  would conflict, or a link row has no group to move to (foreign or damaged data)
- Deleting a single item (e.g. one Device or one Contact) keeps the link (the foreign key) while
  the item is in the trash and clears it (set to NULL) when the item is deleted permanently
  (#104 (b), ADR-0026 point 2); a restore therefore brings the link back. Documents and events
  stay, but the item's event links go to the trash. The event itself stays (#40)
- After 30 days in the trash, records are deleted permanently and their files removed (ADR-0026
  points 3 and 4) – except that a file stays when it is in doubt (D1). A group blocked by another
  item (`purge-blocked`, ADR-0026 point 2) waits. The clock guard skips the automatic purge, and
  the 90-day `change_log` truncation with it, when the device clock is more than 14 days (strictly
  greater) after the newest stored time, or when that time cannot be read or no row and no
  `change_log` entry exists (ADR-0026 point 3). The newest stored time is the largest `updated_at`
  of any synced table and `changed_at` of `change_log`, read at the start of the run before
  anything is written; so a clock jumped forward cannot remove rows or deletion markers early. So the app promises no fixed date of
  final deletion; the trash says "frühestens" and offers "Endgültig löschen", which a block can
  refuse with a dialog naming the blocking item. The trash view never shows `setting` rows
  (preferences, purged as groups of one). The `change_log` entry stays as a deletion marker for
  partner sharing
- Files without a record (orphans) are cleaned up in the background on app start, except where the
  rules D1 to D6 of ADR-0026 point 5 keep them; kept orphans stay silently on disk (founder
  choice 3a). The cleanup always holds the data lock and the capture lock (D3) and deletes only files
  modified at least 24 hours before its start (D6): a photo being captured is briefly a file
  without a row ("file first, then row", ADR-0011 point 8)
- The 30-day purge, the orphan-file cleanup and the 90-day `change_log` truncation run as one
  "housekeeping on start" task, built in M2 with the photo file service; there is nothing to clean
  up before M2 writes files. `purge` is in the `op` list from the first migration (#40)

### `change_log` format

| Field          | Type        | Content                                                                                                                                                                          |
| -------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id             | INTEGER     | sequential, local only                                                                                                                                                           |
| entity         | TEXT        | table name, e.g. "photo"                                                                                                                                                         |
| entity_id      | TEXT        | UUID of the record                                                                                                                                                               |
| op             | TEXT        | insert, update, delete, purge                                                                                                                                                    |
| changed_fields | TEXT (JSON) | SQLite column names (JSON, on update; see below)                                                                                                                                 |
| changed_at     | INTEGER     | ms UTC, equal to `updated_at`                                                                                                                                                    |
| device_id      | TEXT        | lowercase UUID v7 (ADR-0007), stored in `device_local` under key `device_id`; never changed by home-core, except that an invalid stored value is replaced by a new UUID v7 (#50) |
| synced_at      | INTEGER?    | always NULL in v1.0                                                                                                                                                              |

The entry is written in the same transaction as the change. In v1.0 the log is truncated after 90
days (skipped with the automatic purge under the clock guard, ADR-0026 point 3); from v1.2 entries are kept until the partner's device has confirmed that it applied them; the exact
rule is decided in the partner sharing ADR. The `device_id` is created in M1 (#40).

`changed_fields` is permanent from the first entry a device writes (decided on #47):

- A JSON array of SQLite column names (snake_case as in the DDL, e.g. `["address","name"]`),
  never field names from code
- Written in one canonical form: each name once, sorted ascending by UTF-16 code unit, as
  `JSON.stringify` writes it (no spaces)
- Read in any order; a reader accepts a non-empty array of distinct strings matching
  `^[a-z][a-z0-9_]{0,62}$`. It also accepts `id`, `created_at` and `updated_at`, which the writer
  never lists, so a later writer stays readable
- Bounded, for writer and reader alike: at most 4096 characters of text (UTF-16 code units,
  checked before parsing), at most 64 names, each at most 63 characters (in the pattern above).
  A reader rejects a text that breaks a bound instead of truncating it
- Only for `op` `update`; NULL for `insert`, `delete` and `purge`
- Never lists `id`, `created_at` or `updated_at`. A restore from the trash (M2) is an `update`
  that lists, in canonical order (sorted, see above), every column that really changed: `deleted_at`,
  `trash_group_id` (unless it was already NULL) and every column the restore cleared (an
  assignment, or `cover_photo_id`), e.g. `["deleted_at","room_id","trash_group_id","wall_id"]`; a
  link row that stays in the trash and moves to another group lists only `trash_group_id`
  (ADR-0026 point 6); there is no `restore` op (founder decision F2 on #47)
- Lists a column only if its value really changed. An update that changes nothing writes neither
  the row nor an entry, so the array is never empty
- Names only, never values
- `entity` is one of the synced table names (`SYNCED_ENTITIES` in `home-core`); a read that meets
  an unknown `entity` or `op` fails with a typed error naming table, id and column (ADR-0011,
  point 10)

Notes for the partner sharing ADR (#40):

- Truncating the `change_log` removes the deletion markers of purged rows, so v1.2 needs a full
  first transfer instead of relying on the log alone
- An iOS device backup copies `device_id` to a new iPhone, so two devices may share one ID

## Tech stack and architecture

React Native with Expo and TypeScript, all data local in SQLite. iOS builds run on EAS in the
cloud, so no Mac is needed.

| Area              | Choice                                                                         |
| ----------------- | ------------------------------------------------------------------------------ |
| Framework         | Expo (current stable SDK), TypeScript strict, Expo Router                      |
| Database          | expo-sqlite with Drizzle ORM and versioned migrations                          |
| State             | Zustand for UI state, data directly from SQLite (repository layer)             |
| Drawing on photos | @shopify/react-native-skia with react-native-gesture-handler and Reanimated    |
| Camera and files  | expo-camera, expo-image-picker, expo-file-system, expo-document-picker         |
| Reminders         | expo-notifications (local notifications only)                                  |
| PDF export        | expo-print (HTML template to PDF), expo-sharing                                |
| i18n              | i18next + react-i18next, German at launch (M0 choice: `apps/heimro/README.md`) |
| Tests             | Jest and React Native Testing Library, Maestro for E2E flows                   |
| Build and release | EAS Build, EAS Submit, GitHub Actions for lint, typecheck and tests            |

**Layers**

1. `packages/home-core` – Drizzle schema, migrations, types and repositories for the whole data
   model; the only place with database access. No React Native, Expo or UI; database driver, clock
   and UUID generation are provided by the app (ADR-0003, ADR-0004)
2. `apps/heimro/app/` – screens and navigation (Expo Router)
3. `apps/heimro/features/` – one folder per feature area (objects, photos, annotations, materials,
   documents, export, overlay, drill-check, contacts, timeline)
4. `apps/heimro/domain/` – pure TypeScript logic only Heimro needs, e.g. measurement estimation
   fully unit-tested
5. `apps/heimro/services/` – file system, notifications, PDF behind own interfaces so
   they can be replaced in tests
6. `apps/heimro/i18n/` – i18next setup, German texts, `Intl` formatting

**Preparing for partner sharing (v1.2):** repositories additionally write every change to a
`change_log` table. Sharing with a partner reads this table; the app logic stays unchanged.

**Preparing for the ecosystem:** the repo is a monorepo (pnpm workspaces, ADR-0001). The whole data
model lives in `packages/home-core` so that all apps share the same schema and migration history.
The app in `apps/heimro` accesses data only through this package. Later apps (maintenance,
inventory, garden) build on the same package.

## Non-functional requirements

- **Offline:** all features work without internet. No account needed.
- **Privacy:** no data leaves the device unless the user exports or shares. No tracking, no ads.
  No crash-reporting SDK: crash information comes only from the operating systems' own reports in
  the store consoles (opt-in by the OS). Privacy policy and legal notice (Impressum) before
  release.
- **Performance:** cold start under 2 seconds on a three-year-old device. Drawing and zooming at
  60 fps. Photos are resized on save to a maximum of 3000 px long edge; v1.0 keeps no
  original (ADR-0027 §7).
- **Storage:** storage usage per property visible in the settings.
- **Data safety:** no data loss on app crash (transactions). The backup file is fully restorable,
  covered by a test.
- **Accessibility:** all controls with screen reader labels, touch targets at least 44 × 44 pt,
  Dynamic Type supported.
- **Quality:** TypeScript strict without `any`, no disabled lint rules. Test coverage in
  `packages/home-core` and `apps/heimro/domain/` at least 80 %. Every feature F1–F11 has at least
  one Maestro E2E flow.
- **Liability:** clear notice on first drawing and in the PDF: own documentation without guarantee,
  check with a wire detector before drilling.

## Roadmap after the MVP

Heimro is a non-commercial consumer app without servers (ADR-0022). There are no business gates:
the roadmap is not stopped by download or usage numbers, it simply keeps running. What stays is
protection of data: a version starts only when the previous one has no open data-loss bug.

- **Later:** English, floor plan view, material calculator.
- **Candidate after v1.0, no version number yet:** meter readings (electricity, water, gas) as
  part of this app, not a separate app (founder decision 2026-12-04). No data model until it is
  planned.

### Versions

Periods are hypotheses based on the autonomous agent team (autopilot runs, #188) plus the founder's
about 8 hours per week for acceptance tests and store tasks; they are reviewed after every
milestone. F9–F11 were first planned as updates after v1.0; since #195 they are part of v1.0.

| Version | Content                                             | Period (hypothesis) | Exit criteria                                                                                                                                                                                                                                                                                                                                                                                 |
| ------- | --------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Beta    | F1–F11, TestFlight and Google test                  | April 2027          | Testers use it for at least 2 weeks; at least 12 Android testers in the Google Play closed test for 14 days (required for a new personal developer account before the first production release); no data-loss bugs; at least one app update installed over tester data (with a migration, if the beta has one) and one backup → restore round trip on a tester device, both without data loss |
| v1.0    | F1–F11, both stores                                 | May 2027            | Approved in both stores; no open data-loss bug                                                                                                                                                                                                                                                                                                                                                |
| v1.1    | Builder mode (see "Usage rhythm and retention")     | Q4 2027             | Planned fixed, independent of the beta mix; no open data-loss bug                                                                                                                                                                                                                                                                                                                             |
| v1.2    | Sharing with a partner's device nearby              | Q1–Q2 2028          | No account, no server; see "Partner sharing (v1.2)"; no open data-loss bug                                                                                                                                                                                                                                                                                                                    |
| v1.3    | Reading documents, only on the device (if feasible) | Q3 2028             | The `architect` checks feasibility first; nothing leaves the device; no open data-loss bug                                                                                                                                                                                                                                                                                                    |
| v1.4    | Measurements via LiDAR/AR                           | 2029                | Feasibility spike on a LiDAR device                                                                                                                                                                                                                                                                                                                                                           |

**Feedback channels:** store reviews, mail, and GitHub issues. GitHub issues must not contain
photos, invoices, addresses or other personal data; mail is the channel for anything personal. The
app itself collects no usage data, and the team tracks no metrics.

### Partner sharing (v1.2)

**Problem:** two people in one household (partners) renovate the same home and each holds the home
record on their own phone. Today the only way to bring data across is a backup file.

**Description:** a user sends a property directly to a partner's device that is nearby. A shared
property contains everything that belongs to the property or is referenced by it, e.g. floors,
rooms, walls, photos, drawings and measurements, materials, documents, devices, events, maintenance
tasks, reminders, link tables, and contacts with and without `property_id`;
device-local values never travel. No account, no server, no internet needed. "Mit Partner teilen"
is found on the property screen and in the More tab, at most 3 taps from the home screen to the
start of a transfer. How the data travels is decided in its own ADR (ADR-0022); the merge rules for edits on
both sides build on ADR-0004 and are decided in their own ADR.

**Acceptance criteria**

1. Given two devices nearby, when the sender starts "Mit Partner teilen" for a property and the
   partner accepts, then the data arrives without an account, server or internet connection.
2. Given a transfer that fails, is cancelled or is interrupted (app closed, device out of range,
   battery), then the local data on both devices is unchanged and nothing is half-written.
3. Given received data, when the receiver opens it, then the app shows what will change (how many
   records are added, changed, left alone) before anything is applied, and applies it only after
   the receiver confirms.
4. Given the receiver confirms, then applying runs in one transaction; if it fails, nothing
   changes, and a safety backup was made first (as before a restore).
5. Given both partners edited the same record since the last transfer, then the merge rules from
   the merge ADR decide; the receiver sees such records marked in the preview, and no edit is
   dropped without being shown.
6. Given a received file from an unknown or newer data version, then the app refuses it with a
   clear message and changes nothing.
7. Given the receiver applied a transfer, then the receiver's database passes the integrity checks
   (foreign keys), and records and files are identical to the sender's (hash comparison as A-Q-1).
8. Given the devices cannot connect (other operating system, missing permission, too far apart),
   then the app says why in plain words and offers a concrete way out (a button to the system
   settings, or the share file path from criterion 9); there is no dead end.
9. Given a transfer starts, then pairing is confirmed on both devices (short code or QR) before
   anything is sent, and the transfer is end-to-end encrypted. A file transport uses only an
   encrypted, authenticated file format decided in the transport ADR (ADR-0022), never the backup
   restore path.
10. Given received data, then it is checked against the `home-core` schema and its bounds
    before the preview is shown; received file names or paths are never used as storage paths; size
    limits apply per file and per transfer; images are re-encoded and EXIF/GPS data is stripped.
11. Given the share screen is closed, then the device is no longer discoverable; permissions are
    asked only when sharing starts.
12. Given the sender confirms sharing, then the app says once, in the share flow and in the privacy
    notice, that the partner gets their own copy, that deleting it on the sender's device does not
    remove it from the partner's, and that it includes contact data of third parties (F9).

**Out of scope:** accounts, cloud, background sync, sharing with more than one partner at once,
sharing with businesses.

**Risk:** iOS and Android have no common nearby-transfer API. A pair of one iPhone and one Android
phone may need a different transport or may be unsupported at first (see "Open questions").

## Usage rhythm and retention

A home record is needed rarely by nature. Heimro does not try to become a daily app; it aims for a
**real reason to open it regularly**: weekly while building or renovating, otherwise monthly or
seasonally.

**Principles**

- Every reminder stands for a real task of the user; no reminders just to bring the user back
- No streaks, badges, points or other gamification
- All reminders are local and offline; every reminder type can be switched off
- No usage tracking

**Rhythm and candidates**

| Rhythm                        | Feature                                                                                                                                                               | Status                     | To start                                                                                             |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------- |
| Monthly / seasonal            | **F11 maintenance plan**: recurring tasks with suggestions, done → timeline event                                                                                     | Part of v1.0 (M8)          | In the plan since #195                                                                               |
| Daily / weekly while building | **Builder mode**: construction phases per room, photo reminders ("photograph the walls before plastering"), owner's site diary, defect list as PDF for the contractor | Planned: v1.1              | Fixed as the first update after v1.0, independent of the beta mix (founder decision 2026-12-04)      |
| Monthly                       | **Meter readings**: photograph and type in electricity, water, gas and heat pump meters; consumption over time, comparison with payments                              | Candidate, no version yet  | v1.0 released; part of this app, not a separate app (founder decision 2026-12-04); no data model yet |
| Yearly                        | **Tax export § 35a EStG**: list of contractor invoices with labor share for the tax return, as PDF/CSV; documentation only, no tax advice                             | Candidate (extends F5/F10) | F10 released; needs an optional labor amount on Document (additive migration)                        |
| On demand                     | **Quick access**: home screen quick actions and widgets for drill check, "capture receipt", "find material"                                                           | Candidate                  | v1.0 released; widgets need a native module → justify the dependency in the PR, ADR if it is heavy   |

## Free and source-available

Heimro is free of charge, permanently, and its source code is public under the PolyForm
Noncommercial License 1.0.0 (ADR-0032, which supersedes the MIT license of ADR-0021): anyone may
read, change and use it for noncommercial purposes, nobody else may use or sell it commercially.
It is not "open source" in the OSI sense, so texts in the app and the store listings do not call it
that. It is a
non-commercial consumer app for end users (ADR-0022): no paid tier, no Pro, no limits on entries,
no ads, no in-app purchase, no servers, no accounts, and no company goals. This holds for all apps
of the product family. The only costs are the store accounts, borne by the founder. Everything runs
on the device; sharing with a partner goes directly between devices nearby.

## Release and feedback

Store listings (M9) are part of the release: German title and description, screenshots of F4, F7
and F8, and a rating prompt (store API) only after a success moment (third documented wall photo or
first PDF export). Beta testers are people the founder knows or who volunteer. Feedback comes
through store reviews, mail (address in the store listing) and GitHub issues without personal
data; there is no website, waitlist or campaign.

**Store accounts and legal notice (founder decision 2026-12-04):** private developer accounts in
the founder's name, no company. Google Play shows "Nordbrise Labs" as developer name; Apple shows
the founder's legal name (individual account). The Impressum (legal notice) names the founder.
The Impressum uses a paid Impressum/address service with a c/o address, so the founder's private address stays hidden (founder decision 2026-12-04). Costs: Apple $99/year, Google one-time $25, borne by the founder.

## Ecosystem outlook (Nordbrise Labs)

Heimro is the core of a possible later family of free consumer apps around living. Only Heimro is
built for now; the architecture must not block the extensions. Like Heimro, they are local only
without servers (ADR-0022).

| Extension                        | Content                                                          | Uses from the core               |
| -------------------------------- | ---------------------------------------------------------------- | -------------------------------- |
| Maintenance and devices          | Reminders for heating, smoke detectors, filters; manuals         | Property, Room, Device, Document |
| Household inventory and supplies | Supplies with best-before dates, contents for insurance          | Property, Room                   |
| Garden and outdoor               | Plants, beds, plans                                              | Property                         |
| Handover and moving              | Home record as PDF or file for buyers, tenants, agents (no link) | everything                       |

**Further ideas (not yet assessed)**

| Idea                     | Content                                                                                                                              | Uses from the core                      | First assessment                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------- | ------------------------------------------------------------------- |
| Builder mode             | New-build phases with photo appointments; reminder "photograph the walls now, before plastering" per room                            | Property, Room, Wall, Photo, Event      | Planned as v1.1, see "Versions"                                     |
| Damage and insurance     | Document damage (photos, date, cause), household inventory with receipts, export as claim file                                       | Property, Room, Photo, Document, Device | High value in an emergency; no legal advice, documentation only     |
| Energy and refurbishment | Collect refurbishment measures with documents for subsidy applications (e.g. BEG/KfW) and tax (§ 35c EStG), store energy certificate | Event, Document, Device                 | Collect and export only, no subsidy or tax advice                   |
| Smart home inventory     | Router, sensors, switches with location and manual                                                                                   | Device, Room                            | Small, fits into "Maintenance and devices"; never store credentials |

Each idea is assessed after v1.0 by the founder, based on user feedback, by value and effort.

## Open questions

- [x] App name "Heimro" and umbrella brand "Nordbrise Labs": secure domains and check trademark
      registers. Trademark registers (DPMA, TMview) checked for "Heimro" 2026-12-04, no conflict
      (ADR-0023). Decided (founder, 2026-12-05): "Heimro" needs no domain of its own; domain and
      trademark "Nordbrise Labs" are registered
- [ ] Partner sharing (v1.2): which transport between two devices nearby, and what if iOS and
      Android have no common one? Options: (a) a system or radio API per platform pair, (b) a file
      handed over through the system share sheet or AirDrop/Nearby Share, (c) the same transport
      only for same-platform pairs. Recommendation: the `architect` spikes it before v1.2 and
      decides in its own ADR (ADR-0022)
- [ ] Partner sharing: merge rules when both partners edited the same record (per field or per
      record, which side wins, how conflicts show), including when both partners already recorded the
      same home separately (two properties with different IDs). Own ADR on ADR-0004 before
      implementation
- [ ] F7: is two-point alignment enough, or is four-point perspective correction needed for photos
      taken at an angle? Answered by the spike in M3
- [ ] F8: is a safety margin defaulting to 0 cm (off) understood? Test in the beta
- [ ] Builder mode (v1.1) needs its own spec section with acceptance criteria before v1.0 ships
- [ ] F9: write the privacy notice and store justification for the address book import (before
      the first build that reaches testers, see F9)
- [ ] F11: which suggested maintenance tasks per property template, with which intervals and
      which stable `template_key`s? Decide before M8 is planned, starting from the examples in F11:
      `template_key` is a stored value, like the trade keys. The beta only tunes intervals and
      labels or adds new keys
- [ ] Settings (#112): R6 for `setting.value`: one column schema plus key check, or a key-aware
      check (`architect`)
- [x] Settings (#112), founder decision 2026-12-04: the safety margin is global per utility type,
      not per Property; value limits 0–100 cm in whole centimetres (default 0) and warranty lead
      time 0–365 days (default 30); crash reports only from the
      operating systems (no SDK, ADR-0022); the settings screen is built in M4
- [x] F10: may `cost_cents` be negative (credit note, refund)? Decided (founder, 2026-12-04): yes,
      any sign; sums stay plain sums
- [x] F10: may an event link a Contact without a property (`property_id` NULL)? Decided (founder,
      2026-12-04): yes; `vendor` keeps the name
- [x] F10/F6: may the user leave costs, notes and contractor out of the PDF "Timeline" chapter?
      Decided (founder, 2026-12-04): yes, three switches in the export dialog, default on; the F6
      spec gets the switches in its own PR
- [x] Authorship of records: does Photo, Annotation and Measurement need a `created_by` or source
      field before M1, so that records from another author (e.g. a partner) can be told apart
      later? Decided: no column now; a nullable column via plain `ADD COLUMN` later, NULL meaning
      "the owner on this device" (#40)
- [x] F9: make the `trade` enum a stable code list. Decided: keys as listed in "Data model"; only
      new keys are added (#40)
- [ ] Align the schedule (beta April 2027, v1.0 May 2027) with the actual speed of the agent team
      after M2

## Notes for the agent team

This spec is binding. If an agent deviates from it, it proposes the change instead of just
implementing it.

**Language and location:** this file is the English version of the spec finalized in German. It is
the source of truth from now on; changes go through pull requests.

**Milestone order**

1. **M0 Foundation:** Expo project, TypeScript strict, lint, tests, GitHub Actions CI, `CLAUDE.md`,
   `CONSTRAINTS.md`, EAS build running on the iPhone
2. **M1 Data** (scope confirmed in #40): Drizzle schema including the tables for F9/F10 and
   Setting, migrations, `change_log` with `device_id`, repositories for the hierarchy, Photo and
   the soft-delete cascade, backup and restore with tests (safety backup before restore, database
   copy before every migration, safe mode) including the backup and restore screen as the
   last task
3. **M2 Properties and photos:** F1 and F2, plus housekeeping on start (30-day purge, orphan
   files, `change_log` truncation)
4. **M3 Drawing:** F4 and F7 overlay (highest risk, so early; spike on overlay alignment first),
   plus the drawing repositories
5. **M4 Materials and documents:** F3 and F5 including reminders, plus the material, device,
   document and reminder repositories, the Setting repository with its first user (warranty
   reminder) and the settings screen
6. **M5 Export and search:** F6, F8 drill check and global search, plus the FTS5 `search_index`
7. **M6 Contacts:** F9, links to documents and devices, plus the contact repository
8. **M7 Timeline:** F10 including cost overview and PDF chapter, plus the event repository (tables
   already exist; one additive migration adds `Event.vendor` before the first event is written)
9. **M8 Maintenance plan:** F11 including suggestions and "done" → timeline event, plus the
   additive MaintenanceTask migration
10. **M9 Release:** store listings, TestFlight and the Google Play closed test (at least 12 Android testers for 14 days, before the first production release), plus backup reminders

Until #195, F9–F11 came after release (as M7–M9) and monetization and release was M6. Older issues,
ADRs and comments may still use those numbers.

**Working rules**

- One task = one branch = one small pull request with an acceptance criterion from this spec
- Tests first for everything in `packages/home-core` and `apps/heimro/domain/`
- No merge without green CI and review by a separate reviewer agent
- No new dependencies without a short justification in the pull request
- After every milestone the Product Owner tests on their own iPhone and approves
