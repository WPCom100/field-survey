# BOM extraction: BOM PDF → device drafts (T42)

How a BOM becomes `draft_device` proposals for the per-level review (PLAN §7.1–7.2). Normative
references: PLAN §7.2 (BOM), §2.2 (`draft_device`), §3.1–3.2 (ops and the apply loop).
Decisions: D5, D9, D10, D11, D12, D21, D27, D28, D187, D188, D317, D318.

## Files

| File | What |
|---|---|
| `app/ocr.py` | Tesseract for pages with no text layer: render at 300 dpi (`pypdfium2`), cut the page into panels at full-height separator rules, `tesseract --psm 6 … tsv` per panel through `subprocess`, words back in PDF points. `available()` / `tesseract_path()` (`TESSERACT_CMD`, PATH, the Windows default). |
| `app/jobs/bom_extract.py` | Pure functions: words (text layer or OCR) → tables by header words → column bands → `Line`s → `build()` → drafts, accessories, racks, excluded lines. No database. |
| `app/jobs/bom.py` | The job: `create_bom_batch` (PDF → object store, batch queued), `target_of` (the project's levels, `vocab(model_map)` / `vocab(level_alias)`, device-type library), `import_bom` (one transaction: drafts as `create` ops through `Push`), `run_queued`, CLI. |
| `app/jobs/reconcile.py` | T222 (D325): a Material List imported after the riser — `bom.draw_down` hands this file's pool lines and the riser's drafts no BOM line has met to `reconcile.reconcile`, the function the riser job calls when the BOM came first (`docs/riser.md` § The BOM and the riser as one set of drafts). |
| `app/api/imports.py` | `POST /imports` with `kind=bom` (multipart `project_id`, `file`); `GET /imports/{id}` for `job_state` and `stats`. |
| `app/worker.py` | Polls queued BOM batches with the other jobs. |
| `tests/test_bom.py` | `fixtures/BOM.pdf` end to end (text pages, p.3 by OCR, drafts, the job, the route); `fixtures/15090056-BOM.pdf` (a scanned Material List, format example — D4); `fixtures/IAH_15090576-MATERIALS.pdf` (the IAH Material List, a project input since D317: quantities, the rack's fold, service lines, page breaks — T219). |

## Running one

```
POST /imports            Authorization: Bearer <token> · X-Survey-User: <name>
multipart: project_id=<uuid> · kind=bom · file=<.pdf>
202 { "id", "kind": "bom", "files": [{name, sha256, size, pages}], "job_state": "queued", … }
GET  /imports/{id}       → job_state ∈ queued · running · done · skipped · failed, stats
```

From the server shell:

```
docker compose exec api python -m app.jobs.bom <project_id> /path/to/BOM.pdf --user Landry
```

The project must exist with its levels (`POST /projects`, T41); a BOM floor the project lacks
still yields drafts, unlevelled (below). The same file (SHA-256) for the same project is
`skipped` the second time.

**Tesseract.** The image (`Dockerfile`) and CI install `tesseract-ocr`; on the Windows PC the
UB-Mannheim build at `C:\Program Files\Tesseract-OCR` (or `TESSERACT_CMD`). A page whose table
has no text layer on a server without it fails the batch with `page N has no text layer … install
tesseract-ocr`; nothing is written. The tests that need it skip with that reason.

## What the job reads

Two formats (Phase 1f, Phase 1 §4):

| Format | Rows | Venue | Where seen |
|---|---|---|---|
| Submittal BOM (ETC `BOM-n` drawings) | `Line Item · Part Number · Part Description · Model · Quantity (value)`; one or two tables per page; `VENUE` rows group the lines that follow (across a page break) | `Level 1`, `FLOOR 3`, `Floor B2` → one floor; `Level B2 - 12`, `Level 16, 22`, `Link to P-CCS in other building` → pooled | `fixtures/BOM.pdf`: pp.1, 2, 4–6 text layer (pp.4–6 print two title blocks — `dedupe_chars`), p.3 image-only (two columns, OCR) |
| Material List (ETC order form; scanned or with a text layer) | `Item · Material · Quantity`; an item is two or three rows (`part · qty EA`, `Model: …`, description), and may run over a page break; `Line 270 delivers for line 260` marks a sub-item; its `VENUE` rows are service visits and change-order markers, never floors (D317) | none → project pool | `fixtures/15090056-BOM.pdf` (all four pages OCR); `fixtures/IAH_15090576-MATERIALS.pdf` (9 pp, text layer, 116 lines) |

Column bands come from each table's header words, so text and OCR words go through one row
parser. Every line keeps `source_ref = {kind: bom_line, file, job, page, line, bbox, venue,
level_code}` (bbox in PDF points, top-left origin) and `extraction` (`text` | `ocr`).

OCR fixes (`fix_ocr_model`): `P11002` → `PI1002` (Phase 1f's one systematic misread) and a
letter `O` for a digit inside a `P-…` model. On an OCR page a line number or quantity loses the specks at its ends
(`OCR_SPECK_RE`): Tesseract 5.4 on Windows reads the edge of p.3's grey-banded line 630 as a
quotation mark (`‘630`), which Linux's build does not, and the row was dropped as "not a BOM row"
(T109). The text layer is parsed as printed.

## What the job writes

Only `draft_device` rows, as trusted `create` ops by the user who uploaded the file
(`change_type` `Master edit`, reason `BOM extraction: <file>`), `state = proposed`: — and, when the
project already has the riser's drafts, the draw-down below (T222).

| Column | From |
|---|---|
| `model`, `model_raw`, `candidates` | the Model column, normalised (below); `candidates` only when there is more than one |
| `role`, `category` | T115 (D201): the device-type library (`library_type.model` / `aliases`, the app library's rows: one library for every project since T196, D183 (4)) — the type's `role`, else the role its category names, else the model's; `category` = the type's, canonicalised to the D196 spelling — else the built-in `MODEL_ROLE` table (`ERP…` relay_panel, `UFMP…` foundry_panel, `EBDK` ebdk, `P-NSPS…` nsps, `P-TS…` / `P-LCD…` / `ETS-…` touchscreen, `PI1234` / `EPS05` station, `P-DOC…` / `P-LS` / `UHCI…` sensor) with the role's category (`roles.ROLE_CATEGORY`: Power Distribution, Emergency Equipment, Equipment, Equipment Panels for a rack, Touchscreen, Station, Sensor). A rack venue's draft is `equipment_rack` / `Equipment Panels`. |
| `qty` | the Quantity column |
| `accessories[]` | `{model, model_raw, qty, role: accessory \| component, description, source_ref, extraction, confidence}` |
| `level_id`, `level_basis` | `venue` (one floor the project has), `pooled_venue` (null, D10), `level_not_in_project` (null, the floor code kept in `source_ref.level_code`), `project_pool` (Material List) |
| `confidence` | 0.95 from the text layer; tesseract's mean word confidence (≤ 0.9) from OCR; halved for a pooled venue |
| `conflicts[]` | `model:SR/LR` only once the riser names the other range (D326; never on the BOM alone); `level:06/06M` when a panel-class device sits on a floor the project splits (the master keeps panels and racks on the mezzanine) |

Anything with a conflict or confidence < 0.7 is **flagged** for the reviewer (D11); the job never
accepts anything.

### A Material List after the riser (T222, D325)

When the project already has the riser's device drafts, a Material List's pool lines are drawn
down by them in the same transaction (`draw_down` → `reconcile.reconcile`, the function the riser
job runs when the BOM came first — both orders give the same drafts). The lines are created as
read, then: a line the riser places in full (or more) gets a `delete` op (`Placed by the riser:
n (levels …), ordered m`); one it places in part keeps only the remainder (`qty`,
`qty:bom≠riser`, `source_ref.riser = {ordered, placed, remainder, levels}`); one it does not place
at all is kept whole, `source:bom_only`. The riser's drafts get `set` ops: `source_ref.bom` (the
line, `ordered`, `placed`) and, where it applies, `qty:bom≠riser` (more than ordered),
`accessories:bom≠riser` / `cards:bom≠riser` (the order's accessories differ, counted over the
whole order) or `source:riser_only` (no line meets them). Stats add `pool_drawn`,
`pool_deleted`, `pool_remainders`, `riser_drafts_met`, `only_on_bom`, `only_on_riser` and the
`findings`. A submittal BOM's venue lines are not drawn down after the riser (follow-up, TASKS.md).

### Model normalisation (D9, D187)

1. The colour / finish suffix `-4Z`, `-4`, `-5` is stripped (`PI1002-4Z` → `PI1002`,
   `P-TS7-E-5` → `P-TS7-E`; `ERP24-FT-241P` and `CBS350-24P-4G-NA` are untouched).
2. `model_map`: the built-in pairs `P-DOC-W-WD` → `P-DOC-W` and `P-NSPS-D-KIT` → `P-NSPS-D`, plus
   the project's `vocab(model_map)` rows — **row shape (D187):** a canonical row (`value` = the
   canonical model, `canonical_of_id` null) and one variant row per raw spelling (`value` = the
   BOM's model, `canonical_of_id` → the canonical row). `level_alias` uses the same shape with
   level codes as canonical values (`06M` ← `Level 5`, built in).
3. `P-DOC-C-SR` / `P-DOC-C-LR`: the range the line prints is the model, one candidate, no
   conflict (D326, amends D28). Where the riser names the other range for the same devices (the
   same-level merge, a venue pool or a Material List's family match), both become candidates
   with `model:SR/LR` and the reviewer picks.

### Accessories and racks (D27, PLAN §7.2)

An accessory line attaches to the nearest line of its parent model in the same job and venue,
preceding first: Inspire faceplates (`1IFP`) → `PI…` stations or the switch-mount sensor
(`P-DOC-SM…`); `ERP-FT-LVD` / `ERP-RTO` → an `ERP…`; `AD-C18…` → `UHCI…`; `P-LCD-FBB` →
`P-TS…`; `DIN14` → `P-NSPS…`; `ERM VDK` → `UFMP…` / `ERP…`; `URTO` → the rack; Echo faceplates
(`EPS05-FP`) → `EPS05`; the DIN rail enclosures (`DIN8`, `DIN14`, `DIN28`) and their install
kits, `RSN-DMX4-DIN`, `RSN-OPTO-8DIN` and `PS-DIN…` → a `P-NSPS…`, the **loose** one (not a
`…-KIT`, which brings its own DIN8) first (D318); `SNBF-SHK` → its `SNB…F`; a Material List
sub-item (`Line 270 delivers for line 260`) → line 260. A gateway carried as an accessory
brings its library type's cables to the device that carries it (D318 (1)).

**DIN boxes as devices (T229, D328).** Landry, 2026-12-01: "call things by their Din box, with the
NSPS and DMX Gateways etc as accessories. Similar to the equiptment racks." Where a job and venue
(a Material List: the whole order) has a DIN-rail device beyond the NSPS and its supply
(`DIN_DEVICE_RE`: `RSN-DMX4-DIN`, `RSN-OPTO-8DIN`), its DIN enclosure lines (`DIN_BOX_RE`:
`DIN8`, `DIN14`, `DIN28`, `-H` / `-L`) are **devices**: role `equipment_rack`, category
`Equipment Rack` (the library's own for them), never folded into the order's rack and never
ending its fold. Each carries its install kit (`DIN28 ACCKIT`, `DIN14#ACCKIT`); the loose
`P-NSPS-D` (never the `…-KIT`, which stays an NSPS device with its own box), `PS-DIN…`, the
gateways and the opto go on the order's **first** box line (`DIN_PART_RE`) — an order cannot say
which box holds which part, so they sit in one place to be counted out once the riser places the
boxes. Where the order has no such device (the Tower's `DIN14` beside its `P-NSPS-D`), the box
stays that NSPS's accessory as above: a box for an NSPS and its supply alone is that NSPS, as
the kit is. Stats: `din_boxes`; `racks` counts the racks only.
An accessory with no parent in its venue is excluded (`accessory without a parent line`).

After those patterns, a line whose model (or alias) is an **accessory-only** library type (the
631 the DaVinci import files as other types' accessories, T111) is an accessory too (T126, D229):
its parent is the nearest line of the venue whose type lists it in `optional_accessories` — a
slot's name counts with its D197 ` (part number)` suffix dropped, so the ERn4's `P-SPM-E
(7182A1701)` lists `P-SPM-E`, and a rack named by its ERn4 still matches by its `18U RACK` line.
With no such line it is a component of the venue's open rack, else excluded. Never a draft.

A venue's first `18U RACK` or `ERn4` line opens an **Equipment rack** draft; every later line of
the venue that is not itself a lighting-control device — or whose library type's role is
`other` or `equipment_rack` (the catalogue's `Equipment` gear and the ERn4, T126) — folds into it
as `role: component` (processors, station power modules, Mosaic controller, switch, UPS, patch
panel, fibre, rack ears…). The draft's `model` is the ERn4 enclosure's when the rack has one (`ERN4-RM-120`, the
master's naming), else the rack line's.

### A Material List's rack and its later lines (T219, D318)

A Material List names no venue to close its rack, and an order lists the rack section first and
the rest of the job after it. So its rack folds the lines after the `nnU RACK` line only **until
the first device line** (on the IAH order: the rack at line 110 takes 120–310, the fold ends at
350, the small ceiling sensor). Then each line is read on its own: an accessory → its parent, a
sub-item → its parent, a device → a draft by its role, a library type of a component role
(`other`, `equipment_rack`: the Mosaic controller, gateways, switch, patch panel added by a later
change order) → still the order's rack, anything else excluded. `DEBC-…` and `SNB…F` are devices of
their own (`OWN_DEVICE_RE`), never components, inside the fold or after it; with no library type
the built-in table reads them `other` / `Equipment` and `M-TS…` as a touchscreen. A submittal
BOM's racks fold as before (its venue closes them).

Each item row's quantity is the number before its unit (`EA`, `DA`) wherever it starts: a
right-aligned `165.00` begins left of the `Quantity` header's band. An item whose `Model:` or
description row is on the next page keeps it (the item stays open past the footer; any footer row
ends the page, `FOOTER_RE`), and keeps its own page's box for the crop.

### Excluded lines (D12)

Service lines (`ENERGIZATION`, `ENGINEERING`, `DATA TERM OTHERS`, `PROJECT MANUALS`; on a
Material List also its `VENUE` rows, the `S-…` day lines, the `9900A…` warranty and `FINAL
PROJECT DWGS` — D318), hardware
kits, brackets, and anything the category table does not know (breakers, boxes, cable, Sensor IQ
parts, consoles…) are listed in the batch `stats.excluded_lines` with a reason and their
`source_ref` — not as rows (D188). The review screens (T44) show them and promote one by creating
a draft by hand.

## Stats (`fixtures/BOM.pdf`, Tower levels)

258 lines over 6 pages (p.3 by OCR, 67 lines), 4 jobs, 27 venues (4 pooled); **108 drafts**
(4 Equipment racks with 50 component lines folded in, 15 pooled and unlevelled), **56 accessory
lines**, **17 excluded** (`tests/test_bom.py::test_drafts_of_the_whole_bom`). Phase 1f's report
counted 258 lines, 113 drafts, 56 accessory lines and 17 excluded; this pass matches the line,
accessory and excluded counts and folds rack component lines into their rack, which is where its
draft count differs (see TASKS T42). With the DaVinci catalogue in the library
(`test_the_catalogue_keeps_accessories_off_the_drafts`) the drafts stay 108 and 4 racks (134 and
7 before T126), **63 accessory lines** (the racks' `SGE1552` ×3 and `P-SPM-E` ×4 now as
accessories), 43 component lines, 17 excluded.

The OCR page in detail: tesseract's own page layout drops the white-on-blue header bar, so
`app.ocr.ocr_page` OCRs each dark filled band of a panel again as a single line (plain and in
the negative) and merges the words (`dedupe`, by box overlap); a header word clipped at either
end (`Quantit`, `tem`) still matches; data words sit up to ~2 pt left of their header word, so
every column band starts `COLUMN_MARGIN_PT` early. The scanned Material List's first page loses
its header to the scan; it inherits the nearest page's bands.

## Known limits (follow-ups in TASKS.md)

- Option cards pooled over several ERP lines in one venue (`ERP-FT-LVD` 21 against ERP24 ×9 and
  ERP48 ×6) attach to the nearest ERP line; the riser cross-check (T43) splits them.
- A pooled venue's drafts carry no level until the riser places them (D10, T43); the review
  screen can also assign one by hand (T44).
- Source crops for the review panel are rendered on request by `GET /imports/{id}/crop` (T44,
  `app/jobs/crops.py`) from the stored PDF (`imports/<batch>/<file>`) at `source_ref.page`;
  the iPad converts a line's `[x0, top, x1, bottom]` box to `x,y,w,h`.

## Stats (`fixtures/IAH_15090576-MATERIALS.pdf`, T219)

116 lines over 9 text pages, no null quantity, all in the project pool. With no library: **24
drafts** (5 / 7 / 17 relay panels, 19 + 34 Foundry panels, 8 + 2 EBDK, the 35U rack, 4 `SNB16F`,
165 `P-DOC-C-SR`, 65 `P-DOC-C-LR`, 7 `P-DOC-SM2`, 104 + 6 `PI1002`, `PI1004`, `P-TS7-E`, 16
`P-LS`, 10 `P-NSPS-D` kits, `P-TS18`, `DIN28` ×4 carrying its install kit, the 6 loose `P-NSPS-D`, 4
`PS-DIN48`, 13 gateways and 4 opto, `DIN14` ×2 and `DIN8` ×7 with their install kits (T229),
11 `DEBC-6`, 2 `M-TS8`), the rack with 16 components (lines 120–310), 49 service lines
excluded (the 21 `VENUE` rows, 20 `S-…` day lines, the warranty, drawings, energisation, engineering,
data termination and manuals), the hardware kit and 10 lines no table knows. With the catalogue's types the drafts are the same and the rack gains lines 830–920
(`tests/test_bom.py::test_iah_drafts_with_the_library`).
