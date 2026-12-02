# PLAN.md — Field Survey: normative specification

Condensed from Phase 2 (architecture) and Phase 3 (UX) with Gate 3/4 decisions D49–D63 applied. Section numbers are cited from `TASKS.md`. Source history: `docs/history/`. Where this file and a history document differ, this file wins.

## 1. Architecture

```mermaid
flowchart LR
  subgraph iPad["iPad app (offline-first)"]
    UI[React Native + PDFKit plan] --> Store[(expo-sqlite)]
    Rules[packages/rules] --> Store
    Store --> Outbox[Op outbox]
    Store --> Blobs[Blob upload queue]
  end
  subgraph Server["Docker Compose on one Droplet"]
    API[FastAPI: ops, blobs, numbers, jobs]
    PG[(Postgres: ops + materialised state)]
    S3[(Spaces: photos, plans, exports, dumps)]
    Jobs[Worker: extraction, xlsx, PDF]
    API --> PG --> Jobs --> S3
    Jobs -->|setup only| Claude[Claude API]
  end
  Outbox -->|push / pull since seq| API
  Blobs -->|resumable chunks| API
  Entra[Microsoft Entra ID] -.token.-> UI
  API -.JWT.-> Entra
```

| Layer | Choice | Decision |
|---|---|---|
| iPad | React Native via Expo (TypeScript), iPadOS 17+, iPad Air/Pro M-series or A14+; built by EAS from Windows, dev builds for daily work | D35, D70, D71 |
| Local store | `expo-sqlite` through a `SqlDriver` interface (`better-sqlite3` in Node tests); migrations in `packages/core`; FTS5 for search (bundled in expo-sqlite; verify in T07, fall back to LIKE) | D22, D71 |
| Sync | Custom op-log (append-only field-edit log) over HTTPS; server assigns `server_seq` and display numbers | D22, D25 |
| Plan viewer | `react-native-pdf` (PDFKit on iOS) with a Skia overlay in page coordinates for pins/ink; fallback only if TP-6 fails: server-rendered PNG tile pyramid + a zoomable image viewer | D19, D70 |
| Photos | JPEG q≈0.9 full-res, orientation baked, GPS stripped, first image of HEIC/MPO; 320-px thumbnail; HEIC not kept | D38 |
| Ink | Skia canvas with Apple Pencil pressure; one stroke-list JSON blob per (sheet, user); shared, read-only for others | D53, D70 |
| Sign-in | `expo-auth-session` PKCE against Entra ID (identity only, no roles), tokens in `expo-secure-store`; built last (start of M6); interim team-name picker + shared server token until then | D8, D31, D39, D69, D70 |
| Server | Python 3.12 / FastAPI / Postgres 16 / S3-compatible storage; one Compose deployment; worker shares the codebase | D23 |
| Hosting | DigitalOcean Basic Droplet 2 vCPU/4 GB with Postgres in Compose + Cloudflare R2 (≈ $25/mo), or the same stack self-hosted in the LTP office behind a Cloudflare Tunnel (G5-2); Caddy for TLS | D67 |
| Extraction | pdfplumber → tesseract (300 dpi) → Claude API structured outputs for riser endpoints, no-text pages, plan room names | D21 |
| Export | XlsxWriter workbook, WeasyPrint floor PDF, both server jobs | D18 |
| Distribution | TestFlight internal via `eas submit`; new build at least every 60 days | D59, D70 |

## 2. Data model

### 2.1 Principles

| Principle | Rule |
|---|---|
| Identity | Every record: client-generated UUID v7 `id`. Display identifiers (`01-S15`, `C-07`, punch `#12`, photo `7`) are separate fields, assigned once, never reused (D15, D25). |
| Numbering group | Counters (punch, part, photo, cable) live on `numbering_group`; a level points at one; 06 and 06M share (D33). Device IDs are per level. |
| Versioning | Record: `version`, `head_seq`. Per field: `field_head(entity_id, field, op_id)` — the op that last set it. |
| Soft delete | `deleted_at`, `deleted_by`, `delete_reason`; `restore` reverses. Deleted rows sync and keep history, drop out of lists/exports. Deleting a device leaves its items/parts/photos; lint flags orphans. |
| Audit | The op log is the only audit trail. Internal only (D51). |
| Vocabulary | Enum fields store the master's exact strings; `vocab` holds editable pickers; statuses/types/owners are fixed lists. |
| Baseline vs as-found | `origin` ∈ {`baseline`, `import`, `field_addition`, `library`, `manual`}; `found_on_site` ∈ {null, true, false}; per-level `baseline_locked_at` starts change logging. |

### 2.2 Entities

Bold = master column (name kept verbatim for export). `*` = server-assigned.

| Entity | Fields | Notes |
|---|---|---|
| `project` | id, name, site, parties{ec, etc, gc}, settings{export_title, disclaimer}, copied_from | Copies vocabulary, library, standing rulings, optionally placeholders |
| `level` | id, project, **Level**, floor_order, numbering_group, in_scope, split_of, **Surveyed**, **Updated**, state ∈ {`setup`, `baseline_locked`}, baseline_locked_at/by, display_sheet, unison_host (the device this level's stations and sensors run their Unison to, as a person picked it; null = the riser's landing — T208, D314) | `in_scope=false` levels exist as far ends and drive `Not started` |
| `numbering_group` | id, project, label, counters*{punch, part, photo, cable} | Move only on the server |
| `sheet` | id, level, kind ∈ {`display`, `source`}, blob, page, title, width_pt, height_pt, grid_sets[]{name, prefix, affine, col_labels, row_labels, mode ∈ auto/manual/none, residual}, revision | One PDF page per sheet; several grid sets per sheet (D47) |
| `user` | id, entra_oid (null for interim users), name, email, last_seen | Upserted on first API call; interim name-picker users are merged into the Entra user on first Microsoft sign-in (D69) |
| `assignment` | level, user, assigned_by, assigned_at | View filter + cache scope, not a permission |
| `device` | id, level, **ID**, **Category**, **Device**, **Type**, **Room / Location**, **Drawing Position**, **Status**, **Notes**, pin{sheet, x, y}, neuron_id (12 hex, unique per project), neuron_evidence_photo, neuron_method ∈ {typed, scan}, ip_address (IPv4 dotted quad, no subnet; unique per project — a lint), dmx_address (`<universe>/<address>`, address 1–512; may repeat) — T146, D245, D246, D247, origin, found_on_site, baseline_ref, panel_name, library_type, version, head_seq, deleted_* | **Photo** column generated at export from `photo` links |
| `accessory` | id, device, model, expected_qty, found_qty, notes, source_ref | D27; NSPS power supply is an accessory (D52) |
| `cable` | id, project, **Cable**, **Qty** (nullable), origin ∈ {riser, library, import, manual}, single_row, riser_ref{sheet, bbox}, riser_to_label, vertical (grouping key), end_a, end_b, endpoint_confirmed (D6), term_kit (nullable: null = the code's `R4b.kit`, D213), fed_from (text, a power feed's panel / circuit typed on survey, null until then — D307), version, deleted_* | One physical cable (D2) |
| `cable_end` | id, cable, side ∈ {A, B}, endpoint_kind ∈ {device, placeholder}, device, placeholder, draft_device (the unplaced draft an end waits for; `device` is set when it is placed, D235), level, **ID** (`C-nn`*, null until numbered), **From**, **To**, **Status**, **Note**, surveyed_by, surveyed_at, status_source ∈ {surveyed, copied, derived} | From/To generated once from templates then stored/editable (D32) |
| `placeholder` | id, project, label, kind ∈ {fixtures, power, station_bus, level_not_in_scope, external, fixture_run, spare, unknown, custom}, level? | Project vocabulary (D26); seed list §7.5 |
| `punch_item` | id, level, **#***, device, cable_end, device_text (the master's **Device** column text, kept by the import for reference and for an item linked to no device — D136, D148, D150), **Item**, **Type**, **Owner**, **Tracking status**, **Date closed**, **Notes**, rule_id, proposal_id, sort_last, version, deleted_* | **Photo** column generated at export; **Device** derived from the linked device (D148, D151), else `device_text` (D150) |
| `missing_part` | id, level, **#***, device, **Device / Location**, **Part**, **Part no.**, **Qty**, **Owner**, **Part status**, **Notes**, rule_id, proposal_id, version, deleted_* | **Source** generated at export from `part_source` |
| `part_source` | missing_part, target_kind ∈ {punch, device, cable_end}, target_id | |
| `photo_link` | photo, target_kind ∈ {device, cable_end, punch}, target_id (D128) | |
| `photo` | id, level, **Photo***, **Location**, **Subject**, **What it shows**, device (taken from), punch_item, cable_end (legacy single links, read as links), image_blob, thumb_blob, markup_blob (stroke-list JSON, same format as ink), taken_by, taken_at, seed_thumbnail_only (D40) | **Device ID** generated |
| `ink_layer` | id, sheet, user, drawing_blob (stroke-list JSON: points with pressure, width, colour, tool), updated_at | D53; writer = owner only |
| `blob` | sha256, size, mime, width, height, upload_state ∈ {local, partial, complete}, chunks_received | Content-addressed |
| `op` | §3.1 | |
| `review_item` | id, project, level, kind ∈ {sync_conflict, extraction, source_conflict, import_pair, lint, mss}, subject{entity, field}, op_a, op_b, candidates, state ∈ {open, resolved, dismissed}, resolved_by/at, resolution | |
| `ruling` | id, project, text, scope_levels, filter, action, standing, created_by/at, applied_at, op_count | §6.5 |
| `proposal` | id, project, rule_id, subject, discriminator, kind ∈ {punch, part, cable, status, note}, payload, inputs_hash, state ∈ {proposed, accepted, edited, rejected, superseded}, decided_by/at | |
| `finding` | id, project, level, lint_id, subject, message, state ∈ {open, resolved, dismissed}, dismissed_reason | |
| `import_batch` | id, project, kind ∈ {bom, riser, plans, master_xlsx, floor_xlsx, mss, davinci}, files, job_state, stats, created_by/at | A `davinci` batch is filed under the project that started it but writes the app library (D197) |
| `draft_device` / `draft_cable` | per Phase 1f schema: level?, model/candidates[], category, role (device drafts, T115), qty, accessories[], source_ref{job, page, line|bbox}, level_basis, confidence, conflicts[], state ∈ {proposed, accepted, edited, rejected}, placed, not_on_sheet | |
| `library_type` | id, project (**always null since T196: one app-level library for every project**, D287 (1); the column stays nullable, the server refuses a type in a project's stream), model, aliases[], category, id_scheme ∈ {level_number, level_tag}, default_cables[], optional_cables[], optional_accessories[], needs_neuron_id, needs_ip_address, needs_dmx_address (each null = by the wires the device gets — D245; true / false overrides), state ∈ {draft, accepted, rejected}, created_by, promoted_from (no longer written, T196), description, datasheet_url, source_ref{kind, type_id, …} (a catalogue import's provenance; re-runs match by it), accessory_only (another type's accessory, never offered as a device) | D43, D48, D65, D185, D197, D245, D287 |
| `rule_param` | id (hash of scope, rule_id, key), project (**nullable: null = app-level default**), rule_id, key, value (JSON; null = the built-in default), state ∈ {draft, accepted, rejected} | A rule's owner, wording or status (T102); a project reads its own rows only; creation copies the accepted app defaults (D176, D211) |
| `suggestion` | id, project (**always null since T196**: every chip is app-level, D292 (9); a chip in a project's stream is refused), scope ∈ {type, category, code}, ref (type id · category · cable code), target ∈ {device_note, connection_note, punch_item, part}, text, state ∈ {draft, accepted, rejected}, created_by, promoted_from | A suggestion chip (T99); offered type → category → code (the app library's accepted chips) → the project's `vocab` list; never copied (T196); no Part chip on N / NG where their kits are off, kit chips computed from `R4b.kit` (R4, D213, T118 — D217) (D174, D212) |
| `vocab` | id, project (**nullable: null = app library**, T104, D214), list ∈ {device_note, punch_item, punch_note, part_note, connection_note, photo_caption, model_map, level_alias, category, type, cable_code}, value, canonical_of | `cable_code` seeds the nine codes; a DaVinci port protocol with no code lands there as a draft (D197). The `category` and `cable_code` lists are app-level only: read from the app library, never copied into a project (T196, D292 (9)) |
| `export` | id, project, kind ∈ {xlsx, floor_pdf}, params{levels}, blob (SHA-256 of the file, stored as a blob), job_state, stats{filename, rows…}, created_by/at, diff_summary | Export history; a job row (D137) |

### 2.3 Numbering

| Identifier | Scope | Assigned | Rule |
|---|---|---|---|
| `id` | global | client | never changes |
| Device **ID** | level code | **server, on first receipt of the create op** (D93, D118); a create that already carries an ID (seed import, setup placement from a drawing tag) keeps it | `<level>-<nn>` = highest ever used on that level code + 1 for panels/equipment; `<level>-S<n>` / `-D<n>` for stations/sensors = highest ever used for that letter + 1, no padding (D118); never reused; client shows `<level>-?` + `NEW` until assigned, the iPad never asks for a tag; unique per project (a duplicate is a lint, D76) |
| Punch **#**, part **#**, photo number, `C-nn` | numbering group | **server, on first receipt of the create op** | monotonic, gaps allowed, never reused; client shows `NEW` until assigned; a cable end whose `level_id` moves to a level of another group (a waiting end linked to its device on another floor, T145) gets that group's next `C-nn` and its old number stays retired (D250); the cable's To texts nobody edited are regenerated for the new floors in the same group (D260) |
| Neuron ID item | numbering group | normal number | `sort_last=true`; exports order by (`sort_last`, #) |
| `server_seq` | project | server | total order of ops |

Fallback if the pilot shows numbers are needed offline: per-install reserved blocks of 20 per group (not built unless needed).

### 2.4 Level readiness (derived)

`setup_open` (unreviewed drafts) → `ready` (drafts resolved, baseline locked) → `surveying` (any as-found op). Lock allowed with warnings; unlock allowed with a typed reason and logged (D57).

## 3. Sync and reconcile

### 3.1 The op

| Field | Content |
|---|---|
| `op_id` | UUID v7, client |
| `project`, `user`, `install_id`, `client_ts` | who/where/when |
| `server_seq`*, `server_ts`* | assigned on receipt |
| `entity_kind`, `entity_id` | target |
| `kind` | `create` (payload = full record) · `set` · `delete` · `restore` · `link_add` · `link_remove` · `assign` (server-only) |
| `field`, `was`, `now` | for `set` |
| `base_op_id` | the field head the client had (null if never set) |
| `group_id` | grouped edits applied/reviewed together |
| `change_type` | `Field survey` · `Ruling` · `Reconcile` · `Correction` · `Riser cross-check` · `MSS ruling` · `Master edit` |
| `reason`, `ruling_id`, `proposal_id` | |
| `state` | `pending` · `applied` · `review` · `rejected` · `superseded` (`awaiting_approval` reserved, unused) |

### 3.2 Server apply (per push, one transaction, arrival order)

1. Assign `server_seq`; duplicates by `op_id` return `duplicate`.
2. `create`: insert; run `assign` for display numbers; never conflicts.
3. `set`: head = `field_head(entity, field)`.
   - head == `base_op_id` → apply.
   - head ≠ base, head.user == op.user → apply in `client_ts` order (D37).
   - head ≠ base, different user, different `now` → **conflict**: keep head value, op → `review`, create `review_item(sync_conflict)` with both ops.
   - identical `now` → apply silently.
4. `delete` vs newer `set` by another user, or `set` vs existing delete → review; `delete` vs `delete` → merge.
5. `link_add` always applies; `link_remove` vs newer `link_add` → review.
6. Ruling ops that conflict are flagged `ruling` on the review item.
7. Return per-op outcome plus `assign` ops.

Pull: `GET /ops?project&since=<server_seq>` → apply in order, update `field_head`; local pending ops on an incoming field mark the record "will be reviewed". Push: outbox in `client_ts` order, batches ≤ 500. Materialised local state; op table append-only, index `(entity_id, field)`.

### 3.3 Conflict rule per field type

| Type | Different values, different users | Same value | Resolver |
|---|---|---|---|
| Enum | Review | Merge | A / B |
| Free text | Review | Merge | A / B / Combine (pre-filled "A; B") |
| Number | Review | Merge | A / B / value |
| Field group (Tracking status + Date closed; Status + Note) | Review as one | Merge | A / B |
| Pin position | Review, both pins drawn | Merge | A / B |
| Neuron ID | Review + uniqueness lint | Merge | A / B |
| Links | add+add union; remove vs add → Review | — | keep / remove |
| Attachment, ink layer | Never conflicts | — | — |
| Delete / restore | delete vs edit → Review; delete vs delete → merge | — | restore / keep deleted |
| Server-assigned | not editable | — | — |

Resolution emits one `Reconcile` op by the resolver (`reason` auto-filled "Review: chose A (<user> <ts>) over B (…)"), marks the loser `rejected`, closes the item.

### 3.4 Attachments

Capture → JPEG + 320-px thumb → SHA-256 → `photo` record syncs at once, bytes follow. Upload: `POST /blobs/{sha}` → `PUT /blobs/{sha}/chunks/{n}` (2 MB, any order) → `GET /blobs/{sha}` (received chunks) → `POST /blobs/{sha}/complete` (hash check). Thumbnails first; backoff; survives restarts. Download: thumbnails and display sheets prefetch for assigned levels; full-size on demand, cached. Markup = separate stroke-list blob; flattened at export (the server renders strokes over the JPEG). Budget: ~25 GB per full tower.

## 4. Sign-in

**Interim (D69, until T03/T04):** the iPad shows a team-name picker on first launch (names from a `team` list on the server, editable); the chosen `user` is stamped on every op; every request carries `Authorization: Bearer <shared token>` from the server `.env` (`AUTH_MODE=token`). Switching to `AUTH_MODE=entra` requires no data migration: the server merges the interim `user` row into the Entra user by name on first sign-in (confirmation prompt on the iPad).

**Target:** Entra ID app registration "Field Survey" (public client, redirect `fieldsurvey://auth`, scopes `openid profile email offline_access` + `api://field-survey/access`). `expo-auth-session` authorization-code + PKCE; refresh token in `expo-secure-store`; silent refresh before each sync; interactive sign-in only when refresh fails and the iPad is online. Editing never needs a token; sync, setup uploads and exports do. Server validates the bearer JWT against tenant JWKS, upserts `user`, no roles. Everyone is in the LTP tenant (D39).

**The iPad (T04, D265):** it learns the registration from the server's public `GET /auth/config` (mode, tenant id, client id, scopes from `.env`), so the Connect screen and the Sync screen offer "Sign in with Microsoft" on a server that has one, and changing the registration needs no new build. The interactive sign-in uses an ephemeral browser sheet (`prompt=select_account`; no cookie left for the next person on a shared iPad); the access token is kept in memory and refreshed when it has under 5 minutes left; a refresh that cannot reach Microsoft reads as offline, one Microsoft refuses as "Sign-in needed to sync" (Sync offers the sign-in again; edits wait). The team-picker path stays for the Mac rig and the transition.

**Merge and transition (T03, D264):** a first sign-in whose interim user can be found (the `X-Survey-User` name the iPad was using, else a unique match on the Entra display or given name) gets 409 `merge_pending` with the candidate; after the iPad's prompt, `POST /me/merge` adopts that interim row (it keeps its id and name and gains the oid and email) or starts a new user. `AUTH_MODE=both` accepts the shared token or an Entra token while the iPads move to the sign-in build. Details: `server/docs/auth.md`.

## 5. UX (from Phase 3 wireframes; §numbers refer to `docs/history/Phase3_UX_Wireframes.md`)

| Screen | Key behaviour |
|---|---|
| Sign-in → Projects → Project home (§4.1) | Levels table: state, device count, Issue/NI, open items, review count, cache state; "Assigned to me" filter; sidebar to Cable/riser, Needs review, Dashboard, Rulings, Lint, Export, Setup, Library, Sync |
| Plan view (§4.2) | Left ~72 % plan, right ~28 % side panel (D44, D105); pin shape by category, fill colour by status (D64), label = device type, not the ID (D119); filters by category/status/owner/open punch persist per level (no "mine" filter; Owner = open punch/part owner, D99); layers: pins, labels, boundaries (data from T45), ink (all users), photos-as-pins (camera mark at the device, D100); clustering at low zoom; long-press → add device / note / photo / ink, the menu shows while held and the spot follows the finger until it lifts (D114, D117); draw mode for ink with Pencil pressure — one finger or the Pencil draws, two fingers pan and zoom — Undo through every change (D115, D116, D129, D132) |
| Device card (§4.3) | Status buttons, Notes with vocabulary chips and "Make punch item" (the punch form under the note: Item = the note, Type and Owner picked, one ordinary `Open` item — T209, D311), accessories expected/found, Neuron ID (type or scan), photos, connections with jump, punch items + proposals (Accept/Edit/Reject, "why?"), missing parts, quick actions E6/E7/E9/"Not found on site", history. Edits commit per tap (D45), no Save button |
| Photo (§4.4) | Camera opens straight away; caption after the shutter; Skia markup over the image (stroke-list blob, `packages/core/docs/strokes.md`); original untouched; a photo is taken from one device and linked to any number of further devices, connection ends and punch items, picked nearest first (`photo_link`, D128, D131); the library picker opens from the plan, not over the photo screen (D112, D117) |
| Connection end (§4.5) | This end / other end stacked, both editable (status, note, From/To); vocab notes; "Make punch item" under a Note (the end and its device linked — T209, D311); riser label check; jump pushes the other level's plan, which falls back to the list when its sheet is not downloaded (D113) |
| Neuron ID scan (§4.7) | M7: `react-native-vision-camera` + a text-recognition frame-processor plugin, 12-hex filter, 3-frame agreement, O/0 B/8 flags, duplicate check, evidence crop. MVP: typed entry with the same validation |
| Cable / riser view (§5) | Group by vertical / level / code; both ends; checks: missing far end, code mismatch, status mismatch, To ≠ riser, unconfirmed endpoint, Not started on in-scope level |
| Needs review (§6) | Tabs by kind; A/B side by side with who/when/install; Choose A / Choose B / Combine; pin conflicts drawn on the plan |
| Dashboard (§7) | The four Summary tables + stacked bar charts (`victory-native`); drill-down to filtered lists (D17); as-found counts; readiness; global FTS search |
| Rulings (§8) | Reason, scope, filter builder, action (set / rename phrase / append note / generate item / reword from the rule — T120), standing toggle, preview table with untick, apply → Ruling ops |
| Lint (§9) | Findings grouped by check; dismiss with reason; "fix all via ruling" |
| Library (§10) | **One library** (D287, T196–T198; it replaced D65's two scopes): the app library, opened from the rail or the Projects list, read by every project — a project holds no types and no chips and copies none. Types with aliases, ID scheme, default/optional cables (every row is the type's, never hidden by a project's code list, D287 (5)), optional accessories; drafts usable immediately, flagged until accepted (D48); a model the library lacks (Add device, placing a draft) becomes a draft type in the library stream, pushed before the device that names it (D292 (2)). A library edit reaches every project on its next rules run (D287 (3)). The rail's Library and the Projects list's open the same screen; with a project open each type counts that project's devices (T197). Types and their chips are edited here only: nothing in a project edits one (the card and the pickers show a type and pick one), and there is no Copy from… or Promote (D287 (2), D292 (9)). Deleting, rejecting or renaming a type asks first, naming the devices this iPad knows of; a delete is soft and Restore (with the rejected ones) undoes it; a device whose type is deleted or rejected keeps it and is a lint finding (D292 (6), T197). **Cables (T199, D288–D294):** a type's default cables are required and its optional ones offered; an accessory is a type too, and beside each accessory slot the host type's editor shows what it adds (`adds 0-10V × 24`, read-only: the lists are edited on the accessory's own type); the card's `+ add` rows include the cables of the accessories the device carries. **First use (T200, D292 (1), (2)):** the first time a device of a draft type with cable rows enters a project (Add device, placing a draft, accepting a device draft) the app asks, per row, Required or Optional — the import's exception rows (`source_ref.exceptions`, D291) and a type's own default rows preset Required, the rest Optional — and an accessory's draft type the first time it is added to a device (a forced slot with the device). Several at once (Accept all, a seed import) are listed once: one sheet, and Setup's **Types to set up** step listing every draft type the project uses. Confirm writes `default_cables`, `optional_cables` and `state: accepted` as one group on the library stream — the one type edit outside this screen — and the type is never asked again on any iPad that pulled it; Later writes nothing (the type stays a draft, requires nothing, and is asked at its next use); two iPads answering offline meet in the library's conflict review. A draft with no cable row (a model typed in the field) is not asked. The library syncs on its own op log, `/library/ops` (D184): same op format, review and history as a project, offline too |
| Setup (§3) | Create project → Levels (with "Add range") → Sources (BOM, riser, per-level display + source sheets, seed import, extraction job) → Review drafts per level with source crops and mismatch list → Place devices from the unplaced list with ID/tag/Drawing Position/Room confirm → Lock baseline per level. Place (T46, D205): Setup → 5 or the plan's ⊕ Place; the list is the level's pinless devices and the units of accepted drafts the master does not already have, plus the pool; a draft unit becomes a device with `baseline_ref` = the draft and no ID (the server numbers it, D118); panel tags on the sheet propose dashed pins; "not on this sheet" is the draft's `not_on_sheet`. Review (T44, D193): Accept marks a device draft reviewed — its devices are made when placed; a cable draft becomes its cable once one end is a record (or links the one the baseline has) — an end that is still an unplaced draft names it (`draft_device`) and is linked to the device when the draft is placed (D235); both ends unplaced drafts wait; **Confirm endpoint** = Accept with `endpoint_confirmed` (D6). A cable draft's ends are picked, never typed (T207, D310): **+ Draft cable** and **Change…** share one searchable list — the riser's reading of that end, this level's devices and drafts not yet placed, the other levels' (folded until a search), the placeholders — and an end not in the list is kept as typed text for a pick before Accept; the connection's From / To are written from the picks on Accept (D32). A riser run between two levels is **one** draft listed under both (T211, D313): its own level and its far end's (the To end's level, else `to_level_id`), "from B1" on the far one, counted on both (the level chips, the lock table, the dashboard, `lint.locked_drafts`); one Accept on either covers both (D2), and **+ Draft cable** with the same code and two ends as an open draft offers that draft first. Each level's Unison landing is listed read-only under the chain's level and the host's |
| Export (§11) | Workbook: levels, tabs, pre-flight (lint, review, unsynced); server job; history with diff vs previous. Floor PDF: options per §8.7 |
| Sync & uploads (§12) | Connection, last sync seq, pending edits, photos waiting, cached levels, storage, install/app version, re-sign-in, export local log |

Record badges: `NEW`, `↑n`, `IN REVIEW`, `DRAFT`, `DELETED`, `📷 n waiting`, `⚑ rule`.

Navigation (D280, `docs/nav-plan.md`; built by T188–T191, D281–D284): the Levels home has the 240-pt sidebar, every other screen the 72-pt rail whose top button opens the sidebar as an overlay. **Sections** (the sidebar's entries, and Projects behind the project button) reached from the sidebar or rail have no back button; a sidebar or rail tap resets the stack to Levels → that section, never pushes. **Details** (the plan, a section opened by a link inside another screen, New project / Rule defaults / the app library / Setup opened from Projects) show one back at the top left of the bar: a chevron and the name of the screen under it, returning there (history back; the edge swipe does the same). No way out sits among a bar's actions. **Panels**: one that replaced another panel has `‹ <where it returns>` at its top left; one that closes to nothing has `×` at its top right; a form or dialog has Cancel left of its primary at the bottom right.

Look (D266): the tokens, components and screen layouts of `docs/ui-plan.md`, drawn in the "Field Survey UI mock-ups" canvas (https://claude.ai/artifact/JErKMqFFj5Awmd5G5iQa2u); built by T174–T181. The boards are the look, not the spec: where a board disagrees with this section or §3's vocabulary, this file wins and the board is corrected. Screen names, badge words and testIDs do not change; the status bar's copy does (D266 (2)).

## 6. Rule engine (`packages/rules`, client only — D24)

Pure TypeScript over an in-memory project snapshot (no DB, no React; the same package can later run on the server or in a web dashboard). Runs debounced after each committed edit and after each pull. Outputs `proposal` and `finding`. Proposals keyed by `(rule_id, subject, discriminator)` + `inputs_hash`: never duplicates; rejected stays rejected until inputs change; a proposal whose condition disappears → `superseded`. Accept → record with `rule_id`; Edit-then-accept → `edited`.

### 6.1 Rules

| Rule | Trigger | Output |
|---|---|---|
| R1 | Device status or its ends/items change | Findings: "Installed, untested with outstanding wiring/termination" (suggest Issue); "Issue device with no open punch item". `Complete` is an ordinary status: no finding, no project setting (D300 (1), T210) |
| R2a | End status set | No auto-filled Note (D172): "Not run" (Not installed) / "Run, not terminated" (+ "; no term kit" on a cable that takes kits, D213) are offered as chips; lint on mismatch |
| R2b | End endpoint ≠ `riser_to_label` | Finding "To does not match the riser" |
| R2c / R2d | **Retired** (T199, D289, D290) | Nothing. Being a relay panel, an NSPS or a rack gives a device no cable: what a device takes comes from the library (R2g). Both stay registered, drafting nothing, so an open draft an earlier version raised is superseded |
| R2e | A station or sensor (by **role**, T112 / D201), or any device whose required cables hold a `U`, lacks its Unison run; a Unison host lacks its generic row (T208; D300 (8), D314 — amends D50 and D301) | **One connection per station and sensor**, a `cable` draft on the device: From the device (a station / sensor as the Punch List names it — model, tag and room; any other device as a library run names it) To its level's **Unison host** (the host's Device text, `Level <code>` before it from another floor), single-row: the device's end is the row and carries the status, the host's end is the same cable's far end (D2) with no row. Topology-free: no route, no chaining. **The host of a level** is the device a person picked (`level.unison_host`), else the one device the riser's landings of that level have become (`source_ref.unison`, T211); a level with stations and neither — or two landings on two devices, or a rejected host draft — raises `lint.unison_host` once and its devices get no draft until answered in Setup → Review drafts → Cables → Unison landings; a landing on a draft not placed yet is waited for. **A level with several hosts** (T223, D329; a grid riser lands each area's chain on its own NSPS kit or DIN box): where a level's landings name their riser cell and more than one host, the level names none and each device's host is the one its **own chain** lands on — the landing of the cell its draft was read in, the device placed from that very host draft (no look-alike); a device whose host draft is not placed yet waits, and one no landing covers (another cell, or added by hand) raises `lint.unison_host` on **itself** and is answered on its card. A person's pick on a device's card (`device.unison_host_id`, the card's **Unison host** row) comes before the riser and the level, on any level; cleared, the riser is read again. **One generic row per source device:** a device that hosts one level or more gets one `cable` draft From the host To `Stations & Sensors` (`R2e.host.to`; far end the `station_bus` placeholder), whatever floors land on it. An NSPS, a rack and any device that hosts a level get no station run, even when their type lists a `U`. A station accepted before the server gave it its ID gets a one-tap draft that puts the tag in its From once the ID is there. Stored bus pairs (the master's) are left as they are and tell no level's host (D302) |
| R2g | A device lacks a **required** cable (T48, D183; the one source of a device's cables since T199, D288–D294) | A device's cables = its type's plus those of every accessory it carries (`cablesOfDevice`: its accessory rows matched to a library type by model / alias, × expected, else found, else 1; a slot with its own expected quantity counts with no row). An accepted type's default cables are **required**: each one the device lacks is a `cable` draft. Optional cables, and every row of a draft type, are only offered on the card: no draft, no row (D292 (3)). A row's empty From / To / far end / starting status come from the per-code parameters `R2g.from` / `to` / `to_120v` (by the fed device's role) / `far` / `status`: 0-10V → `Fixtures`; a **power feed** (`120V`, `277V`, `208V` — any `<n>V`, T204) From its source `<n>v Power`, To what it feeds — `P-NSPS-D Power Supply` on an NSPS, `Equipment rack` on a rack (D52, D293), else the device's own name — its far end the source placeholder; a text typed on the row wins. **Panic starts at the EBDK** (T206, D300 (6)): a panic (P) run on an EBDK — the only device that creates a panic output — reads From the EBDK with its far end **empty**: a person picks the device, no rule pairs it and no generic text is written (D293 (1), D294); a P run on any other device is an **input**, From the third-party source `R2g.panic_source` (`Panic source (by others)`, a project placeholder of kind `external`; never the device's own name) To the device, its far end on that placeholder. On the connection a person picks or adds another placeholder, or picks an EBDK: the cable is then that EBDK's own run, no second cable is made, and R2g drafts none for either device (it counts each device's P ends, either side); an EBDK run accepted earlier with no far end is left for the far-end lint. Both start `Installed, untested`. U rows stay R2e's. A device's type is its `library_type`, else the type whose model or alias is its Device text |
| R2f | Other end surveyed, this end not | Nothing is copied (D171): the end stays empty (`Unsurveyed`, D110/D138) until someone surveys it; far level out of scope → `Not started` |
| R3a | End `Not installed` | Punch "Run <signal> to <other end>", `Cable not run`, `EC`, surveyed end only (E3) — one per wire: with both ends surveyed, on the start of the run (side A, D177); → Termination item when the end becomes Issue |
| R3b | End Issue "no term kit" on a cable that takes kits (`R4b.kit` per code — X, F, N, NG by default — or `cable.term_kit`, D213) | Device item `Terminate <signal> to <far end>`, `Missing part`, `EC/ETC`, Notes "Waiting on DMX Termination Kits" (the master's form, D175; Fiber / Network for those codes) |
| R3c | A floor has a device missing an address | One `Information` `sort_last` item per **floor** and address kind (T169, D258; 06 and 06M each their own): when no device on the floor that needs the address has one, "Missing all Device Neuron IDs" (`EC`), "Missing all Device IP addresses" (`ETC`), "Missing all Device DMX addresses" (`EC`; Neuron and DMX owners per project — D246), Device "All devices", Notes "All devices on this floor"; when some have it, "Missing some Device …", Device "See notes", Notes = the floor's IDs of the devices that need that address and lack it (all texts are `R3c` parameters). Once accepted the engine keeps the all / some wording too. A device needs an address **by the wires it gets** (D245, D247): the codes of its live cable ends, else its accepted type's default cables — `U` → Neuron ID, `N` / `NG` → IP address, `X` → DMX address (`R3c.neuron_codes` / `ip_codes` / `dmx_codes`); a station / sensor always counts as on Unison, with or without its own run's record yet (Neuron ID); an NSPS / rack hosts it and needs no Neuron ID (D185) unless its type says so; the type's `needs_*` flag overrides (null = by the wires). Auto-close when empty, reopen on a new device without one (D49, D170) |
| R3d | Item text | Finding on "test"/"commission" |
| R3e/f | Item editor | Phrase picker from `vocab(punch_item)`; lint "outside vocabulary" (dismissable) |
| R4a–d | Part created / R3b or R3a Run item accepted / saved | Owner `EC`; one kit per device end of a cable that takes kits (D213): "DMX termination kit - <destination> run" Qty 1 Needed "Need to be ordered" with `part_source` — from the kit item, or from an unpulled run's Run item (that end sourced to the item, the far end to its end; no kit on a placeholder or out-of-scope end; never a second kit on an end); default Notes by kind; lint on re-pull parts, and on network-kit parts where kits are off |
| R5 | Far level `Surveyed` null | Suppress R3a/R3b/R4b for that end |
| E5 | Accessory ERP-FT-LVD found < expected | 0-10V end Issue "Not landed"; punch "Land 0-10V control wiring" |
| Acc | Any accessory found < expected | Finding (D52, proposal) |
| lint.accessory_group | An accepted type's accessory group found < min or > max, or one model found > its `max_quantity` (counted rows only) | Finding (D197 (4), D202) |
| lint.type_category | A device's category ≠ its library type's (old master spellings as their canonical value), e.g. a type regrouped after placing (the ERn enclosures → `Equipment Panels`) | Finding with the type's category as the fix; Fix all via ruling (D232, T144) |
| lint.cable_needs_accessory | A live cable end on a device whose code neither its type nor an accessory it carries gives, while an accessory slot of its type would (D288 (4)) | Finding `<device>: <code> needs <accessory model(s)>`; never an automatic change — add the accessory row (found or not) or correct the cable. A code no slot could give is not flagged |
| lint.type_gone | A device linked to a library type that was deleted or rejected (a type this iPad has not pulled is not judged) | Finding; the link is never changed by itself — restore or reopen the type in the Library, or add the device again (D292 (6), T197) |
| E6/E7/E9 | Quick actions | Closed Information "Reterminated - all good"; Not installed + Information "Confirm …"; append "; moved from <room>" |
| E12 | MSS import (M7) | Disagreement → `Missed Survey` "check" item |

The owners, item / note / part wordings, the library cables' From / To and starting statuses, R2f's status, the R5 gate and the quick actions' wording above are the **built-in defaults of rule parameters** (§6.5); a project may set each differently.

### 6.2 Library (what a device takes)

**Power feeds (T204, D300 (3), (4)).** `120V`, `277V` and `208V` are standard cable codes, one notion — a *voltage feed*, any code written `<n>V` (never `0-10V`; `isFeedCode` in the rules, `app.feeds` on the server) — that replaced every test of `120V`. A feed always reads **From its source To the device**: its device end (side A, its one Connections row: feeds are single-row like P and 0-10V) has From `<n>v Power` (`R2g.from`), To what it feeds (`R2g.to_120v` by role, else `R2g.to`, else the device's name), and its far end is the source placeholder (`R2g.far`; seeded `120v Power`, `277v Power`, `208v Power`). Rule drafts, accepted riser lines (the riser job writes a feed line From the source placeholder To the device) and DaVinci rows (no texts of their own) all read that way; a panel's load circuits (D221) stay From the panel To `Fixtures`. **A code change** — a draft's in Review drafts, or a connection's among the codes of its row kind (single-row with single-row, so its numbers stay) — turns a draft round between a feed and another run and refills From / To / the far end from the new code's settings where the stored one is still what the old code generated (the project's Rule defaults included); a text or end a person picked is kept (D32).

No table by role any more (T199, D290): a type's cables, its accessory slots and each accessory's own cables are what the DaVinci import reads from the catalogue's ports and accessories, for every type at once, and a mistake is corrected on the type in the Library. The import writes every cable row **undecided** (optional); the first use of a type asks which are required (D292 (1), T200). The exceptions the ports do not say are rows the import writes, named in `source_ref.exceptions` (D291, `server/docs/library.md` "Exceptions"): a power supply's `120V` feed (D198), a portless rack shell's `120V` (D291 (4)).

| What | Where it comes from |
|---|---|
| A device's cables | its type's rows plus its carried accessories' (D288): an Echo relay panel takes 0-10V only with its 0-10V option card, D × 24 with a DALI kit; an NSPS kit's forced supply brings its 120V |
| Required or optional | the type's `default_cables` (required: R2g drafts them) and `optional_cables` (offered on the card), accessory types alike; a draft type's rows are offered only |
| Texts a row leaves empty | the per-code parameters `R2g.*` (§6.1), a power feed's To by the role of what it feeds |
| Unison | R2e (T208, D314): one run per station and sensor (by role) and per required `U` of any other device, To the level's Unison host — a person's pick, else the riser's landing — and one generic row per host To `Stations & Sensors` |
| A run's far end | the riser's reviewed draft, as any run's; an EBDK's panic run goes to a device a person picks (D294), any other device's panic run comes from a third-party source placeholder or an EBDK (T206, D300 (6)) |

The role (T112, D201) is still what R2e, a power feed's To text, the ID scheme, the Punch List Device text, the Neuron exception and the pin shape read: the device's library type's `role`, else the role its type's category implies, else its own category's (`roleOf` in core): the master's eight categories each imply one role; of the D196 eleven only `Emergency Equipment`, `Equipment Panels`, `Equipment Rack`, `Touchscreen`, `Station` and `Sensor` do, so a `Power Distribution` or `Equipment` device needs a type to be read as a relay panel or an NSPS. Anything else enters as a draft (D43/D48).

### 6.3 Lint checks

Cable needs an accessory the device does not carry (D288 (4); the by-role checks "NSPS/rack without 120V" and "relay panel without P or 0-10V" retired with R2c / R2d, T199) · Issue device without open item · item without Owner · Neuron ID / IP address / DMX address item missing/not last (D245) · value outside vocabulary · cable with missing far end · ends with different code or incompatible statuses · To ≠ riser · duplicate Neuron ID · duplicate IP address (D247; a DMX address may repeat) · link to deleted device · pin outside sheet · level locked with unreviewed drafts · power feed surveyed without its Fed from (D307) · level with stations or sensors and no Unison host (T208, D314) · accessory found < expected · accessory group out of range or a model over its max quantity (D202).

### 6.4 Rulings

`ruling{text, scope_levels, filter, action, standing}`. Preview = computed op list (Level · Ref · Field · Was → Now), untickable. Apply emits ops `change_type=Ruling`, `reason=text`, `ruling_id`. Standing rulings re-evaluate on new matches and raise proposals. Rename rulings update `vocab.canonical_of`. Stored shape, untick (`except`), the vocabulary rule and the standing proposals: D179, `packages/rules/docs/engine.md` (T37).

### 6.5 Rule parameters (T102, D176, D211)

The catalogue (`PARAMS`, `packages/rules/src/params.ts`) lists every parameter with its default (the §6.1 texts as D175 / D177 / D210 read them). Rules read them through `ctx.param(rule, key[, code])`, never a constant; a proposal names the parameters it was worded from, and those set away from their default join its `inputs_hash`: a change rewrites open drafts and re-offers rejected ones it words differently, accepted records keep their text (a ruling retrofits them). Two scopes, like the library (D65): the app-level defaults (`/library/ops`, drafts until accepted) and each project's own values (Setup → Rules, `Master edit`, apply at once). A project reads only its own rows; `POST /projects` copies the accepted app defaults, then the source project's values. Owners vary per project and cable code, not per level. The library runs' texts are sparse maps under R2g (T199): a key with no entry has no value — `from`, `to`, `far` and `status` per cable code, `to_120v` per device role — read for every power feed since T204, the key kept — (Landry extends it in Rule defaults, D293 (3)). Which cable code implies which address (D245) is three `bool_by_code` maps under R3c (`neuron_codes` {U}, `ip_codes` {N, NG}, `dmx_codes` {X}); the IP item's owner `ETC`, the Neuron and DMX items' owners per project (D246).

## 7. Import, extraction, export

### 7.1 Pipeline

Upload → per-file job → text layer? pdfplumber : 300-dpi tesseract → deterministic drafts with `source_ref` → Claude API (structured outputs, `additionalProperties:false`) for riser endpoints per band crop, rack output stacks, no-text pages, plan room names → validation (pooled BOM totals = Σ riser placements — a Material List's pool drawn down by them, in either upload order, D325; card counts = accessory qty; faceplates = stations; EBDK↔ERP pairing; BOM≠riser qty → conflict, never auto-resolved — D28) → drafts synced → per-level review (<0.7 or flagged → Needs review, D11) → place → lock.

### 7.2 BOM (PDF only, D5)

Column bands from headers; `dedupe_chars`; VENUE rows group; Material List format → project pool (a project input since D317: its VENUE rows are service lines, its rack folds only until the first device line, `DEBC-…` / `SNB…F` are devices of their own, later rack gear of a component role joins the rack — T219, D318; where the order has a DIN-rail device beyond the NSPS and its supply, its `DIN8` / `DIN14` / `DIN28` lines are devices of category `Equipment Rack`, each with its install kit, and the loose NSPS, `PS-DIN48`, the gateways and the opto are accessories on the first box line, else a box stays its NSPS's accessory — T229, D328); the riser places the pool (§7.3, T222, D325), whichever file comes first. OCR fixes table. `vocab(model_map)` strips `-4Z/-4/-5`, `P-DOC-W-WD`→`P-DOC-W`; SR vs LR: the printed range stands, a choice (`model:SR/LR`, both candidates) only where the BOM and the riser name different ranges for the same devices (D326 amends D28). `vocab(level_alias)`: `Level 5`→06M. Rack component lines → one Equipment rack draft. Accessories per D27. Non-device lines `excluded`, promotable (D12). Pooled venue → level from riser (D10).

### 7.3 Riser

Separator lines → level bands; fragment merge; devices by tag; bubbles = wire ID, counted by geometry; one `draft_cable` per bubble; endpoints via Claude per band (≤2000 px crop) with the band's device list; rack outputs → `fixture_run` placeholders; sheet 002 → OCR/vision. Reviewer must **Confirm endpoint** per cable (D6).

As built (T43, D190): bands from a raster row profile; `U` bubbles are chain links, not cables (R2e drafts each station's and sensor's own connection to the level's host, T208) — on a text sheet each is traced like a run, and the one whose line reaches an NSPS or rack records where that level's Unison chain lands (T211, D313: B1's stations and sensors land on B2's P-NSPS-DIN) on the host's draft, `source_ref.unison`, never as a cable (D301; the landing is what R2e reads as the level's Unison host once that draft is placed, D314); sheet 002 (outlined, no text) is read by the model per band; a riser symbol with a BOM draft of its model on the level puts both sources on that draft (D28), a pooled BOM line placed in full by the riser is replaced by per-level drafts (D10); riser counts vs the project's devices → `review_item(source_conflict)` (D30). `server/docs/riser.md`.

Grid layout (T220, D317, D319): a sheet whose cell borders are **dashed rules** (chains of ≥ 25 short collinear dashes in the vector layer) is read as a grid of cells, one per level and area, each a band of kind `cell`; the raster bands are tried only where no grid is found. A cell is named by `<NAME> LVL - AREA <nn>` (wrapped onto two rows, or two on one row); its level is the name through `vocab(level_alias)` — never a built-in table — and a cell with no label, or whose label says less than its row's, takes the row's level when the row's labelled cells agree; the area stays only as `source_ref.cell` (D317 (2)). When no band or cell gets a level and every sheet has a text layer, the job ends `failed` before any Claude call with `stats.unmatched_levels`, and the same file runs again once the aliases exist. Devices are read from the text layer by symbol (`riser_grid.cell_devices`): relay panels by the label above `ECHO ERP-FT-nnnP` with option cards and room, Foundry panels with their fixture tag and `QTY:`, EBDK, the NSPS kit, each DIN enclosure as a device of its own (`DIN28` / `DIN14` / `DIN8`, category `Equipment Rack`, named `DIN28 Area 46` by its cell, what it lists — the NSPS, its supply, the gateway, the opto — its accessories; a box listing an NSPS and its supply alone is that NSPS — T229, D328), the rack named from its label with its items, `SNB16F`, `DEBC`, the touchscreens, and the station and sensor chain; every `QTY:` on one symbol or reported; a device printed `LOCATION TBD` or outside every cell keeps no level (D317 (3)). Wires on a grid (T221, D321; `riser_grid_wires`) are read over the whole sheet with every distance taken from the drawing — a bubble's ring is the box of its own outline, tolerances are shares of the symbols' text size, a device is reached where a line ends on the outline drawn round it. A run bubble's line is followed across cell borders: two devices and no open end is a traced run (0.9), listed on the level of the device its bubble stands at (a panic run at its EBDK), its far end's level in `to_level_id` — another area of the same level is that level, never a placeholder; one device and a printed note at the open end is From the device To the note, a reference to another cell's device (`TO CONCOURSE LVL AREA 63 SNB16F`, `TO MAIN EQUIIPMENT RACK`) found on either sheet or a far-end label (a fixture-run or external placeholder); a run with a bubble, or a reference, at each end is one draft. Lines with no bubble (load arrows, 0-10V leaders, feeds, the EBDK sense feed) are read by geometry with the note beside them, as on the Tower (D192, D221). `U` chips are never drafted: each Unison chain lands on the NSPS or rack its line reaches, else on the one the reference at its end names (`TO P-NSPS-DIN <cell>`, `TO DIN 28 <cell>`), one landing per (cell, host) on the host's draft (`source_ref.unison` with `cell` and `reference`); a reference whose cell holds no such device, or two, is reported, not guessed. One Claude call per cell that holds a run the geometry left open, with the grid prompt (the cells and their levels, the other cells' devices by id); a cell with nothing to settle makes no call (IAH: 2 calls for 51 cells, $0.11).

The BOM and the riser as one set of drafts (T222, D317 (4), D325; `server/app/jobs/reconcile.py`): a Material List names no floor, so its lines wait in the pool (`project_pool`) and the riser's placements draw them down — `reconcile.reconcile`, the one function the riser job calls when the BOM came first and the BOM job calls when the riser did, so both orders give the same drafts. A line and a placement meet by exact model (`P-DOC-C-SR` and `-LR` apart; the NSPS kit `P-NSPS-D-KIT` ↔ `P-NSPS-DIN W/ENCLOSURE`; each DIN box against the order's line of its size, T229), by family only for what is left on both sides, and a riser device the order carries as an accessory against that accessory; two lines of one model are one total. Equal → the lines go; the riser places more → the lines go and its per-level drafts are flagged `qty:bom≠riser`; fewer → the order keeps only the remainder ("ordered, not on the riser"), flagged. Each per-level draft carries the line in `source_ref.bom` (`ordered`, `placed`, no per-level `qty` to pick). Accessories (option cards, faceplates = the devices that take one, the DIN parts) are counted over the whole order: a difference flags the drafts and is a finding, never keeps a line. A model on one source only is flagged (`source:bom_only`, `source:riser_only`) and listed (`only_on_bom`, `only_on_riser`), never dropped. A riser alone gives its drafts unflagged; a BOM alone is the pool it was. A pool draft a person put there or changed, a venue's pooled line (D10 stands: kept whole and flagged) and a same-level venue line (D28's merge) are not drawn down.

Lines with no bubble (T108, D192, D194): every connecting line the riser draws without a wire bubble — the last Unison link into an enclosure, a trunk marked only by a label, the feed and note arrows — is a `draft_cable` with `code` null and conflict `code:unknown`, the guess (model, else the line's own text) a `{side: code}` candidate and never the code; the reviewer picks the code or rejects it. **A code the line's own text prints is the code** (T228, D327, amends D192): `0-10V`, or one feed voltage (`120V`, `277V`, `208V`) — never a range or a pair (`120-277V`, `100-277VAC`, `120/208V`) — is written as `code` at 0.9 with the library's far end (`Fixtures`, `<n>v Power`), no `code:unknown`, so `Accept all ≥ 0.9` takes it; a load-circuit arrow (`TO LOAD CKTS`, which prints no voltage) takes the one voltage its own device's feed note prints (a relay panel's `(48) 20A 120V. FEED CIRCUITS`), else stays the `120V` guess (D221). Only lines read from the text layer; a sheet the model reads prints nothing. An accepted `0-10V` line or power feed becomes the device's library row: linked to the one it has, else made with the library's texts.

### 7.4 Plans and grid

Per level: one display sheet (composite) + N source sheets (D29). pdfplumber words → grid bubbles, room codes/names, panel tags. Per grid set (D47): column/row label positions → least-squares affine; `auto` if residual < 2 pt else manual (tap 3 bubbles); prefix per set ("WT"). Drawing Position from pin: "Grid B-C / 9-8" style, "East of H" beyond last column; editable default. Panel tags → dashed pre-placement proposals; stations/sensors always by hand. Room nearest pin → default Room / Location. Embedded raster images ignored (A11). In the Grid panel a set is selected from its row or by a tap on one of its lines or bubbles on the sheet, and the plan highlights its lines with their labels (D305), so a stray set can be found before it is removed.

### 7.5 Seed import (master/floor workbooks, D30)

| Tab | Mapping |
|---|---|
| Devices | → `device` (`origin=import`, ID kept, panel_name parsed) |
| Connections | → `cable_end`s paired into cables by (code, level cross-reference, labels) with a confidence, paired at ≥ 0.8 (D126); single-row codes → one cable; a To text naming an out-of-scope level or a seed placeholder → that placeholder far end; otherwise unpaired → own cable with an unresolved far end + `import_pair` review listing the candidates (D126); From/To verbatim; the four Unison spellings → rename ruling to `Stations & Sensors` recorded at import (D50) |
| Punch List | → `punch_item`; Device text matched by ID prefix; a row linked to no device → `review_item(lint)` `import.punch_device_unmatched` for Needs review (D148); Neuron ID row → `sort_last` |
| Missing Parts | Source parsed (`Punch #8-14`, `#15, #19`, `Devices 06-S3`, `Connections C-06`) → `part_source`; unparsed → finding |
| Photo Log | → `photo` with the 320×240 image, `seed_thumbnail_only` (D40) |
| Change Log | → historical ops (`user="import"`, state `superseded`: recorded, shown in History, never materialised — D124), not re-logged; never exported (D51) |
| Summary/Lists/Floor Order | not imported (D16); levels and dates from Summary |
| Counters | set to max per tab; 06/06M merged (D33) |
| Checks | column-mapping UI pre-matched; out-of-list values → Needs review; BOM/riser-derived drafts vs imported rows → `source_conflict` |

Seed placeholders: `Fixtures`, `120v Power`, `277v Power`, `208v Power` (power, T204), `Stations & Sensors`, `Level 09`…`Level 12` (level_not_in_scope), `Walter Tower ETC P-CCS` (external), `B3A Canyon` / `C13A Oculus` / `D1 ED Column Capital` / `B3B Elev Core C fixture` / `B7 Stair A fixture` (fixture_run), `Spare DMX out`, `Missing DMX run (one per UFMP4)` (unknown).

### 7.6 Excel export (XlsxWriter) — must match `fixtures/Lighting_Control_Survey_Master_B2-06_4.xlsx`

| Item | Spec |
|---|---|
| Tabs | Summary · Devices · Connections · Punch List · Missing Parts · Photo Log · Lists (no Change Log — D51); no macros; Arial 10 data, 14 bold titles; wrap on text columns |
| Titles | Row 1 tab title (Devices / Connections / Outstanding items / Missing Parts / Photo Log); row 2 `Levels <first>-<last>` (06M folds into 06); headers row 3; data row 4; freeze panes C4 |
| Tables | `Devices`, `Connections`, `PunchList`, `MissingParts`, `PhotoLog`; `TableStyleLight1`; autofilter |
| Columns and widths | Devices: Level, ID, Category, Device, Type, Room / Location, Drawing Position, Status, Notes, Photo, Floor Order (8, 10.4, 15, 20.3, 41.3, 50, 40, 20, 64.4, 8). Connections: Level, ID, From, Fed From, Cable, To, Qty, Status, Note, Floor Order (8, 10.4, 29, 22, 8, 40, 7, 20, 66.9, 8; Fed From is ours, not the master's — D307). Punch List: Level, #, Device, Item, Type, Photo, Owner, Tracking status, Date closed, Notes, Floor Order (8, 10.4, 49.1, 52, 15, 8, 10, 16, 12, 57, 8). Missing Parts: Level, #, Device / Location, Part, Part no., Qty, Owner, Source, Part status, Notes, Floor Order (8, 11.4, 32, 42, 14, 7, 10, 32, 14, 44, 8). Photo Log: Level, Photo, Location, Subject, What it shows, Device ID, Floor Order, Image (8, 10.4, 32, —, 70, 16, 8, 46) |
| Validation | Devices!H4:H2000 `=Lists!$A$2:$A$6`; Connections!H4:H2000 `=Lists!$D$2:$D$7` (G in the master, before Fed From); Punch List!H4:H2000 `=Lists!$B$2:$B$4`; Missing Parts!I4:I2000 `=Lists!$C$2:$C$5`; Lists columns Device status / Tracking status / Part status / Connection status |
| Rows | Connections: one row per `cable_end` on in-scope levels, by level then C-nn; single-row cables once (Unison among them since T208: one row per station and sensor, at its device, and one per host). Punch by (`sort_last`, #). Source text from `part_source`. Photo text = numbers joined ", ". Floor Order from level order |
| Summary | A1 `ETC Lighting Controls Survey`; A2 levels; A3 `Surveyed <min> to <max>`; A4 disclaimer; tables rows 6–16 (Device status by floor), 18–28 (Outstanding by floor), 30–35 (by owner), 42–52 (Missing parts by floor); `SUMPRODUCT` over rows 4–2000 as the master; four stacked column charts 15×7.5 cm at J6, F18, F30, G42 with 5/3/3/4 series |
| Photo Log | Image column H, 320×240, markup flattened, row height fitted |
| Acceptance | TP-4 cell-by-cell diff empty except D50 spelling, the absent Change Log and the documented differences (`server/docs/exports.md`; D307: the Fed From column, columns matched by header); opens in Excel Online and Excel for Windows, and in Excel for Mac whenever a Mac is available (TP-5, D72) |

### 7.7 Floor PDF (WeasyPrint, D56, D66)

Dense layout: tables run several items per page with inline thumbnails; no single-item pages; sections flow without forced page breaks. Finalise against Landry's example report when attached (G5-1).

Cover: "ETC Lighting Controls Survey — Level NN", "Surveyed <date>" only (R7), status counts table, plan snapshot with status-coloured, category-shaped pins labelled by device type (Type, else Device, else category — D119/D120) and all users' ink flattened. Then: findings (devices with Status ≠ Installed, untested: ID, Device, Room, Status, Notes, thumbnails); connections for the level (the workbook's columns, Fed From included — D307); punch list ordered (`sort_last`, #); missing parts; photo appendix 2×3 grid, caption "Photo n — <Subject> — <Device ID>".

### 7.8 MSS (M7, blocked on the file — A4)

`import_batch(kind=mss)`, match by device ID/level, disagreements → `review_item(mss)` → Missed Survey "check" items (E12).

## 8. Server API (summary)

| Route | Purpose |
|---|---|
| `POST /ops` · `GET /ops?project&since` | push / pull (§3.2) |
| `POST /blobs/{sha}` · `PUT …/chunks/{n}` · `GET /blobs/{sha}` · `POST …/complete` · `GET …/content` | resumable blobs |
| `GET /projects` · `POST /projects` (+ levels, copy-from) | project list and creation (server-side so numbering groups exist before any op); the project, its groups, levels and copies are written as ops so an iPad pulls them (D127) |
| `POST /imports` · `GET /imports/{id}` · `GET /imports/{id}/crop` | setup and seed jobs; drafts delivered as ops; a draft's source crop as PNG (T44); `kind=davinci` (+ `categories`) seeds the app library from DaVinci's `library.json` (T111, `server/docs/library.md`) |
| `POST /exports` · `GET /exports/{id}` · `GET /exports?project` · `POST /exports/{id}/cancel` | workbook / floor PDF jobs and history; one queued or running per project and kind, stage and counts in `stats`, Cancel (D166) |
| `GET /auth/config` | public: the auth mode and the Entra registration the iPad signs in with (D265) |
| `GET /me` · `POST /me/merge` | user upsert from JWT (409 `merge_pending` on a first sign-in with an interim user to merge); finish that sign-in by merging or declining (D264) |
| `GET /health` | |

All routes need a bearer token except `/health` and `/auth/config`. Jobs run in the worker (same image, `python -m app.worker`), state in Postgres, artifacts in Spaces.

## 9. Deployment and operations (D67)

One Compose stack: `caddy`, `api`, `worker`, `postgres:16` (named volume), SeaweedFS (S3 API) for local dev only (MinIO's images left Docker Hub, D87); object storage = Cloudflare R2 (S3 API) in every non-dev environment. **Option A:** DigitalOcean Basic Droplet 2 vCPU/4 GB, Caddy terminates TLS for `survey.<domain>`. **Option B:** the same stack on an always-on machine in the LTP office, exposed through a Cloudflare Tunnel (no inbound ports); Caddy runs plain HTTP behind the tunnel. Worker runs one job at a time (`WORKER_CONCURRENCY=1`) so tesseract/WeasyPrint fit in 4 GB; add 2 GB swap. Backups: nightly `pg_dump` to R2 (90-day lifecycle) + daily master export to R2, skipped when nothing changed, kept six months (D149, D152) + weekly copy to a second R2 bucket. Restore drill once in M0 (T06). Updates: `git pull && docker compose up -d --build`. Monitoring: `/health` pinged by an external monitor; worker heartbeat row.

## 10. Test plan reference

TP-1 twin-iPad offline edit then sync · TP-2 airplane-mode day · TP-3 2,000 devices / 10,000 photos · TP-4 import→export diff · TP-5 Excel Online + Windows (+ Mac when available) · TP-6 PDFKit on the 06M composite · TP-7 sync resilience · TP-8 rule golden tests · TP-9 extraction regression · TP-10 numbering never reused · TP-11 delete/restore · TP-12 sign-in offline. Full table in `docs/history/Phase4_Delivery_Plan.md` §4.
