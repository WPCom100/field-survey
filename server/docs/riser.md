# Riser extraction: riser PDF → device and cable drafts (T43)

How the riser becomes `draft_device` / `draft_cable` proposals for the per-level review (PLAN
§7.1, §7.3), how it meets the BOM's drafts (D28, D10) and the seeded master (D30), and what the
Claude API is asked. Normative references: PLAN §7.3, §2.2 (`draft_device` / `draft_cable`),
§3.1–3.2 (ops and the apply loop). Decisions: D6, D10, D11, D21, D28, D30, D189, D190.

## Files

| File | What |
|---|---|
| `app/claude.py` | The Claude API client: key from the server `.env` only (`ANTHROPIC_API_KEY`), model `CLAUDE_MODEL` (Opus 5.5), one structured-output call per crop (`messages.create` with `output_config.format`, effort high, the system prompt cached), tokens and USD per call (`claude_call` events) and per job (`totals()`), and the `Recorder` the tests replay. |
| `app/jobs/riser_extract.py` | Pure functions: pages → bands → devices, bubbles, rack output labels (`analyse`); band crops, the column overview and the prompt for the model (`band_crop`, `column_overview`, `band_prompt`); the model's answer folded back (`apply_answer`); drafts, BOM edits, deletions, placeholders, cables, source conflicts and findings (`build`). No database, no network. |
| `app/jobs/riser_grid.py` | The grid layout (T220): dashed rules → cells → labels (`grid_of`), the cells' levels by alias and by row (`name_levels`), the symbols of a cell from the text layer (`cell_devices`, `callouts`). Pure functions over the same types. |
| `app/jobs/riser_grid_wires.py` | The grid's wires (T221): rings, outlines and the ink graph (`rings_of`, `find_outlines`, `Ink`), runs, lines with no bubble and Unison chains (`read_wires`), the references between cells and sheets and the landings (`link`), the cell prompt and its answer (`cells_to_ask`, `cell_prompt`, `apply_cell_answer`). |
| `app/jobs/reconcile.py` | The BOM and the riser as one set of drafts (T222, D325): `reconcile(lines, placed)` draws a Material List's pool down by the riser's placements — the one function the riser job (`_Build.draw_pool`) and the BOM job (`bom.draw_down`) call. Pure. |
| `app/jobs/riser_endpoints.schema.json` | The committed structured-output schema (`additionalProperties: false` throughout): `level_code`, `devices[]`, `cables[]`, `unlabelled_lines[]` (T108), `notes`. |
| `app/jobs/riser.py` | The job: `create_riser_batch` (PDF → object store, batch queued), `target_of` (levels, placeholders, the BOM's drafts, the project's devices, the BOM normalisation target), `resolve_with_claude`, `import_riser` (one transaction: ops through `Push`), `run_queued`, CLI. |
| `app/api/imports.py` | `POST /imports` with `kind=riser` (multipart `project_id`, `file`); `GET /imports/{id}` for `job_state` and `stats`. |
| `app/worker.py` | Polls queued riser batches with the other jobs. |
| `tests/test_riser.py` | `fixtures/riser.pdf` end to end; `tests/golden/riser_claude.json` holds the recorded answers. `fixtures/IAH_riser.pdf` (the grid): cells and levels, counts by level and model, the relay panels by name and room, the early stop, the wires (bubbles, traced runs, references, landings, lines, cable drafts) with the two recorded cell answers in `tests/golden/riser_grid_claude.json`; a hand-drawn grid for the layout and the wire rules. |

## Running one

```
POST /imports            Authorization: Bearer <token> · X-Survey-User: <name>
multipart: project_id=<uuid> · kind=riser · file=<.pdf>
202 { "id", "kind": "riser", "files": [{name, sha256, size, pages}], "job_state": "queued", … }
GET  /imports/{id}       → job_state ∈ queued · running · done · skipped · failed, stats
```

From the server shell:

```
docker compose exec worker python -m app.jobs.riser <project_id> /path/to/riser.pdf --user Landry
```

Upload the BOM first (T42) and, for a project seeded from a master, run the seed import first:
the riser job merges into whatever drafts and devices the project has at the time (below). The
same file (SHA-256) for the same project is `skipped` the second time. One sheet pair takes
about 12 minutes with the model (26 bands, ≈ 25 s each) and seconds without.

**The key.** `ANTHROPIC_API_KEY` lives in the server `.env` (D189); the worker reads it. Without
one the job still completes (D11): devices, bubbles and the rack's labelled outputs are
deterministic, every other cable is written with `endpoint:unresolved`, and `stats.claude`
reads `unavailable (no ANTHROPIC_API_KEY)`. Re-running the same file later does not re-extract
(it is `skipped`); delete the drafts or upload a revised riser (T55) instead.

## What the job reads

The ETC riser (Phase 1f §1): sheet 001 (levels B2–12) has a text layer; sheet 002 (14–28) is
outlined into ~6,000 curve fragments — only its title block and legend are text.

**Bands.** Long horizontal rules close each level's band; they are found on a raster row profile
(144 dpi, a dark run ≥ 250 pt wide left of the title block), which works on both sheets, and
grouped by x-extent into columns (one on 001, two on 002). A band is the space down to its rule
(the first band of a column starts under a blank run above its content). The level is the big
`LEVEL nn` label inside the band; the outlined `LEVEL 03` still reads; a band with no label
between numbered neighbours two apart is interpolated; on a no-text sheet the model reads it.

**Devices (text sheets).** `CTxxLCPA/B` tags with the model under them (`ECHO ERP-FT-481P` or
`FOUNDRY UFMP8`) and their option-card lines (`2 - ERP-FT-LVD`, `1 - ERP-RTO`) as accessories;
`EQUIPMENT RACK - 18U` with the component lines inside it (`1 - P-ACP`, patch panel, switch,
UPS…) as `role: component`; `n - P-NSPS-DIN` enclosures; `EBDK`; loose `UFMP4/8`; `PARADIGM
<model>` (stations, sensors, `P-NSPS-DIN W/ENCLOSURE`), `UNISON UHCI-WM`, `P-TS7-E`. Each
symbol's `QTY: nn` callout is matched by centre-x (left-x mis-assigned 40 % in Phase 1f). The
riser's spellings map to the BOM's models (`ERP-FT-241P` → `ERP24-FT-241P`, `ERn4-RM` →
`ERN4-RM-120`, `P-NSPS-DIN` → `P-NSPS-D`) before the project `model_map`.

**Bubbles.** A lone `X` / `N` / `NG` / `U` / `F` / `P` / `UV` token ringed by ≥ 30 small curve
fragments (real bubbles carry 52–161; the `WHT / F` finish labels under stations 0–15). The
letter is the wire identification code, never a quantity. `U` bubbles are the Unison chain links
between device types — counted in `stats.sheets[].unison_links`, never proposed as cables (D301:
one Unison connection per station and sensor, not a bus row); on a text sheet each is traced for
where its level's chain lands (**Unison landings**, below).

**Rack output labels.** Text printed right beside a bubble (`DMX TO B3A CANYON`, `SPARE DMX OUT`,
`TO ERn4 LEVEL 16`, `TO EQUIP RACK LEVEL 06`) names that run's far end outright.

**Endpoints by line tracing (T107, D206).** On a text sheet every run bubble's line is
followed through the ink (`trace_runs`): the same pieces as `lines_of` (`segments_of`) joined
end to end within 2 pt — a crossing is not a joint — over the whole sheet, so a trunk is
followed from band to band. A bubble's own outline and the detail inside a symbol outline are
not ink; a line end at another bubble of the same code passes through it (the run's other end);
a bubble of another code (a Unison link) or a dead end makes the trace inconclusive. A device is
reached where a line meets its drawn outline (`drawn_box`: the rectangle `symbol_box` finds);
a symbol with no outline (the EBDK's label box, sensors) only where a line ends in it — never a
station, sensor or touchscreen at a bubble's own stub, since their label boxes overlap the
trunks beside them. A trace that reaches **exactly two devices, one on the bubble's band**, with
no dead end and no foreign bubble, fixes the run: from the bubble's own device (fewest joints
away; a panic run from the panel to its EBDK, as the master's single P row reads and the prompts quote it — the draft turns it round, From the EBDK, T206), to the other —
on its band (`to_device`) or another (`to_ref`, its level the band's), `endpoint_source =
trace`, confidence **0.9** (`TRACE_CONFIDENCE`, like a printed label). **A run drawn with a bubble
at each end is one run** (D206): the bubble on the higher band keeps it (`twin`), the other is
`merged_into` it and makes no draft. An inconclusive trace leaves a `trace_hint` for the prompt
(the devices reached, and the device a dead end stops within 40 pt of). Sheet 001: **56 of 71
bubbles traced, 15 of them the other end of a run** → 56 runs; the 13 rack outputs keep their
printed labels; the 2 runs into CT02LCPB stop 26 pt short of it, because that panel's two X
bubbles are drawn with no vector ink pdfplumber can read (no curve, line or image there), and
go to the model with the hint. Against the T110 recording, the model had put 34 of the 39
traced runs it answered on the right level and about 28 on the right device, at a mean
confidence of 0.68 (it read `Equipment rack 06` for CT12LCPB → CT11LCPB, and one relay panel
of two for every inter-level run).

**Lines with no bubble (T108, D192, D194).** Every connecting line drawn without a wire bubble
is asked about, so nothing on the drawing goes unaccounted for — but for a line whose own text
**prints its code** (T228, D327; `printed_code`, `mark_printed`, `Line.printed`): `0-10V`, or one
feed voltage (`120V`, `277V`, `208V`). That line's draft has the code, confidence 0.9
(`PRINTED_CONFIDENCE`, as a traced run), the library's far end (`Fixtures`; `<n>v Power` as the
From of a feed) and no `code:unknown`. A range or a pair (`100-277V`, `120-277V`, `100-277VAC`,
`120/208V`), two different voltages, or none print no code: the line stays a question with its
guess. A load-circuit arrow prints no voltage (`TO LOAD CKTS`): it takes the one voltage its own
device's feed note prints (a relay panel's `(24) 20A. 120V. FEED CIRCUITS …`), so the relay
panels' load arrows are `120V` to `Fixtures` and the Foundry panels' (feed `100-277V`) stay the
guess of D221. Only text-read lines: sheet 002 (the model's) prints nothing; a printed line whose
far device the model read keeps the model's confidence. Tower sheet 001: 54 of the 98 drafted
lines (14 `0-10V`, 25 feeds, 15 load arrows); stats `lines_printed_code`. On a text sheet they are found
by geometry (`lines_of`): every straight piece of ink (`segments_of`: lines, rectangle edges,
each step of a curve) joined end to end within 2 pt; a line counts when it touches the outline
drawn round a device (`symbol_boxes` / `symbol_box`), reaches out of it and carries no bubble
(`U` links included). Trunks between bands are not followed: a line that reaches one is marked
`leaves_band` and the model reads its far end. The text block at the free end is the line's
label; a device's arrows ending at one label are one line (the triple feed arrow). Sheet 001:
**99 lines** — per band the `TO LOAD CKTS` / `TO LOAD` arrows, the `(2)#16 AWG … TO 0-10V
CONTROL` leaders, the panels' and UFMPs' feed arrows, the EBDK sense feeds, the NSPS / rack 120V
feeds and the NSPS runs up the trunk. Each gets a guess from its own text (`0-10V` → `0-10V`,
`120V` / `100-277V` → `120V`, 0.5) that the model's `code_guess` replaces; on sheet 002 the
model lists the lines itself. A **load-circuit** label — the relay panels' `TO LOAD CKTS`, the
Foundry panels' `TO LOAD`, `LOAD CKTS` (`is_load_label`) — is the panel's 120V load wiring to the
fixtures (T132, D221): guessed `120V` at 0.5 with `reason: load`, the model's guess never
replacing it, on both sheets; sheet 001 has 25 of them.

**Unison landings (T211, D313; D301).** Where each level's Unison chain lands — what R2e reads as
the level's Unison host once the host draft is placed (T208, D314: one connection per station and
sensor To that device; a person's pick on the level overrides it, and a level with no landing is
asked). On a text sheet every `U` chip's line is followed
like a run's (`trace_runs` → `_landings`, the same walk through the ink): a chip whose trace
reaches exactly one NSPS or equipment rack (`HOST_ROLES`, R2e's hosts; the rack's P-ACP is inside
its outline), with no ring of another code on the way, lands its band's chain on that host — on
the band or another. One `Landing` per (band, host), `chips` counting the band's chips that reach
it. A line with no bubble leaving that host whose ink the trace followed is the landing's line
seen from the host's end: it is folded into the landing (`Line.landing`) and makes no draft. The
landing is written on the host's draft as `source_ref.unison: [{kind: riser_unison, file, page,
sheet, band, bbox (the chip), chip, level_code, level_id, chips, traced, lines?}]` — on a BOM draft
the riser met (D28), beside its `source_ref.riser`. It is **never a cable draft**: Landry,
2026-11-18, "record the landing, no cable". Sheet 001: **11 landings, one per band** — B1 has no
host of its own and its chain runs down to **B2's P-NSPS-DIN** (B2's line `l96` is that line, so
98 of the 99 lines are drafted); 06 and 01 land on the equipment rack, the rest on their own NSPS;
on 03 and 02 two chips reach the NSPS. Sheet 002 (no text layer) traces nothing: a level whose
riser shows no landing is asked once per level (T208). The prompts are unchanged (the model still
reads `l96`; its answer for a folded line is not drafted), so the recorded answers still replay.

## The grid layout (T220, D317, D319)

A riser can be drawn as a **grid of cells**, one per level and area, instead of a column of level
bands: `fixtures/IAH_riser.pdf` (IAH Terminal B, 2 sheets, a text layer on both). `analyse` looks
for the grid first (`riser_grid.grid_of`) and tries the raster bands only where it finds none; the
Tower's sheets draw no dashed rule at all, so nothing of theirs changes.

**Rules.** A cell border is a *dashed rule*: a chain of at least 25 short collinear dashes with an
even blank between them (7.4–7.8 pt dashes 3.7–3.9 pt apart; `dashed_rules`), read from the vector
layer (`segments_of`). A wire, a solid line and the hidden-line detail inside a symbol (10–22
dashes of 4.4 pt) are none. Sheet 1: row rules at y 328 / 613 / 861 / 1155 / 1423 / 1731, column
rules at x 538 … 2659; sheet 2: y 227 … 1370, x 451 … 2440. A column rule spans only some rows
(x 538 has none in the CONCOURSE row, so AREA 44 there runs out to the row rule's end at x 85);
sheet 2 has no rule under its last row, and the column rules' end closes it (y 1692).

**Cells.** A row lies between two consecutive row rules; its cells lie between the column rules
that span it, out to the row rules' ends. Each cell is a `Band` of kind `cell` (`key`
`p<page>r<row>c<n>`), so devices, bubbles and crops are kept per cell as they are per band; a cell
with no label and no text is not a band. What stands in the rows' height but outside every cell is
the sheet's `margin` band (`p<page>m`), kept only when it holds a device.

**Labels.** A cell is named by `<NAME> LVL - AREA <nn>` printed inside it: the largest such texts
of the sheet (8.3–8.7 pt; the same words at 6.2–6.5 pt are the Unison references, T221). 32 + 19
labels, every labelled cell found: a label wraps onto two rows in a narrow cell (`TICKETING LVL -`
/ `AREA 53`) and two share a row (`AREA 57` `AREA 58`, told apart word by word).

**Levels** (`riser_grid.name_levels`, called by the job before any Claude call and by `build`).
The name is the floor, through the project's `vocab(level_alias)` — `TICKETING` → 01, `CONCOURSE`
→ 02, `CHECKPOINT` → 03, `PARKING L4` → 04, `PARKING L5` → 05 on IAH (D317 (1)), entered in
Vocabulary → Level aliases and **never built in**; the alias may carry the label's `LVL`
(`Ticketing LVL`), and a name that is itself a level of the project (`03`, `LEVEL 3`) needs none.
A cell with no label, or with a label that says less than its row's (`PARKING LVL - AREA 66` in
the `PARKING L4` row), takes its **row's** level when every labelled cell of the row that has one
agrees (`level_source` `row`, else `alias`); a label that names something else than its row is
reported and gets no level. The **area is not a field** anywhere (D317 (2)): the cell's label is
`source_ref.cell` on every draft read in it. `stats.unmatched_levels` lists the names no alias
knows (`PARKING` alone is not listed: `PARKING L4` is the name that needs the alias).

**Stop early.** When no band or cell of the file gets a level, and no sheet is left for the model
to read one from (every sheet with bands has a text layer), the job ends **`failed`** before any
Claude call: `stats.error` names the level names to add as aliases, and `stats` keeps what was
found (`sheets`, `unmatched_levels`; `runner.ImportError_.stats`). A failed batch is not "already
extracted", so the same file runs once the aliases exist. (The 2026-12-01 run spent 12 calls,
$1.00, on bands that were wires.)

**Devices** (`riser_grid.cell_devices`, text only, no model). The symbols' text is 2–4 pt and
packed close, so labels are grouped by the text's own size (`labels_of`: one row within a quarter
of the size, one label until a gap of 1.5 sizes) and whole labels are given to cells, never single
words (a `LOCATION TBD` printed across the grid's edge stays one label).

| Symbol | Read as |
|---|---|
| `H2NB1-RP1` over `ECHO ERP-FT-481P` | a relay panel named by the label above the model line, whatever its form (`HN5A-RP1`, `H1NB2`, `H1SB2-RP`); `ERP-FT-121P` → `ERP24-FT-121P`; its option-card lines as accessories in the order's spelling (`2 - ERP-FT LVD` → `ERP-FT-LVD`, `ERP-FT-RTO` → `ERP-RTO`, `ERP-FT-VB`) |
| `FOUNDRY` over `UFMP4` / `UFMP8` | a Foundry panel with its `QTY:`; the fixture tag above it (`A2`, `A4-A11`, `A4.5,A9.5,A12`) is `source_ref.tag`, not the name (D319 (3)) |
| `EBDK` | one EBDK |
| `PARADIGM P-NSPS-DIN W/ENCLOSURE` | the NSPS kit: model `P-NSPS-D` as on the order, `model_raw` `P-NSPS-DIN`, `source_ref.enclosure` `W/ENCLOSURE` |
| `DIN28-H WALL-MOUNTED` / `DIN14-H …` with `1 - P-NSPS-D` and more | the **box** (T229, D328): model `DIN28` / `DIN14`, role `equipment_rack`, category `Equipment Rack`, named by its size and the cell's area (`DIN28 Area 46`; the size alone outside a labelled cell), carrying every line it lists — the NSPS (`P-NSPS-DIN` read as `P-NSPS-D`), `RSN-DMX4-DIN`, `RSN-OPTO-8DIN`, `PS-DIN48` — as accessories; `source_ref.enclosure` is the title. A box listing an NSPS and its supply alone (no gateway, no opto) is that NSPS carrying the box, as before |
| `DIN8 WALL-MOUNTED` with `1 - RSN-DMX4-DIN` alone | the box too: model `DIN8`, role `equipment_rack` / `Equipment Rack` (T229; it was `other` / `Equipment`), named `DIN8 Area 56`, the gateway its accessory (D318 (1): the gateway is always an accessory) |
| `EQUIPMENT RACK - 35U` | the rack, model `35U RACK` (the order's), name `Equipment Rack 35U` from its label, with every item printed in it as a component: a module's first line is the item, by its model word when it prints one (`P-CCS`, `ERn4-RM`, `C1300-28P`, `MSCX-50-VCC`), `n - MODEL` lines by count |
| `SNB16F 16-PORT SIMPLE NET BOX` | `SNB16F`, role `other`, with the line under it (`MM FIBER KIT`) |
| `DEBC-6`, `MOSAIC M-TS8`, `PARADIGM P-TS18-V2` (→ `P-TS18`), `P-TS7-E PARADIGM …` | by model, as the order names them |
| `PARADIGM <model>` | a station or sensor by its model's role, with the `QTY:` under it |

Callouts are matched over the whole sheet, each on **one** symbol and each symbol taking one
(`callouts`): a `QTY: nn` on the counted symbol it is under (stations, sensors, Foundry panels,
`DEBC`); a room (`ELEC. RM B.P200.39`, `UPS ROOM B.P700.06`, `B.P250.40`) on the enclosure or
screen it is printed in or under, never on a station or sensor (`source_ref.room`); `LOCATION TBD`
on the symbol above it. A `QTY:` no symbol claims is reported in the sheet's `notes`
(`qty_unclaimed`), with a label outside every cell (`label_outside_cells`) or a second label in
one (`second_label`); on the IAH file there is none.

**No floor on the riser** (D317 (3)). A device printed with `LOCATION TBD` — the two `DEBC-6`
(`QTY: 05` and `06`) left of the grid and the two `EBDK` on its edge — or one in the margin keeps
no level: `level_id` null, `level_basis` `riser_location_tbd`, `source_ref.location`, no
`level_code`. On the iPad it lists under Pool (no level) for a person to place.

**What does not apply to a cell.** The EBDK / relay-panel pairing finding compares a whole level's
symbols: a cell is one area of a level, so it is not raised on a grid (10 EBDK to 29 relay panels
on IAH). Nor is the network finding beyond the cell: an NSPS or rack is flagged
`network:no_N_run` when no network run starts in its own cell (none on IAH). The band prompt
reads a column of levels and is never used on a cell: the grid has its own (below).

**IAH counts** (`test_riser.py`, `IAH_TABLE`; 208 drafts: 128 symbols on sheet 1, 80 on sheet 2).
`P-NSPS-D*` is the kit.

| Level | Devices |
|---|---|
| 01 Ticketing | ERP48 ×6, ERP24-241P ×2, EBDK 2, UFMP8 13, UFMP4 8, DIN28 4 (each holding an NSPS), M-TS8 1, PI1002 22, PI1004 1, P-DOC-C-SR 48, P-DOC-C-LR 17, P-DOC-SM2 3, P-LS 13 |
| 02 Concourse | 35U rack, ERP48 ×4, ERP24-241P ×4, EBDK 2, UFMP8 11, UFMP4 4, P-NSPS-D* 4, DIN8 3, SNB16F 4, M-TS8 1, P-TS18 1, PI1002 49, P-DOC-C-SR 60, P-DOC-C-LR 13 |
| 03 Checkpoint | ERP48 ×5, ERP24-241P ×1, ERP24-121P ×1, EBDK 2, UFMP8 8, UFMP4 3, DIN14 2 (each holding an NSPS), P-NSPS-D* 2, P-TS7-E 1, PI1002 20, P-DOC-C-SR 55, P-DOC-C-LR 23, P-DOC-SM2 4 |
| 04 Parking L4 | ERP24-121P ×4, UFMP8 2, UFMP4 2, P-NSPS-D* 4, DIN8 2, PI1002 17, P-DOC-C-SR 6, P-DOC-C-LR 5, P-LS 1 |
| 05 Parking L5 | ERP48 ×2, EBDK 2, UFMP4 2, DIN8 2, PI1002 4, P-DOC-C-LR 4, P-LS 2 |
| no level | DEBC-6 11 (5 + 6), EBDK 2 |

Against the order (T219's Material List): equal on every model — relay panels 5 / 7 / 17 with
their cards (46 `ERP-FT-LVD`, 8 `ERP-RTO`, 13 `ERP-FT-VB`), UFMP4 19, UFMP8 34, EBDK 10, DEBC-6 11,
the NSPS kits 10, DIN28 4, DIN14 2, DIN8 7, the loose NSPS in them 6, gateways 13, `PS-DIN48` 4, `RSN-OPTO-8DIN`
4, SNB16F 4, the rack and the four touchscreens, P-LS 16, P-DOC-SM2 7, PI1004 1 — **but three**,
which are the drawing's own (`IAH_ORDER_DIFFERS`): `P-DOC-C-SR` 169 drawn / 165 ordered,
`P-DOC-C-LR` 62 / 65, `PI1002` 112 / 110. T222 reconciles the two sources and flags these.

## The grid's wires (T221, D321)

`riser_grid_wires.read_wires` reads a grid sheet's wires over the whole sheet, after its devices,
and `link` joins what needs both sheets. It is a pass of its own beside the band passes: the IAH
sheets draw everything at about half the Tower's size and stand a wire bubble *between* two
devices, 4.4 pt from each, so the band passes' fixed distances (a ring box of the letter ± 9 pt, a
2 pt join, an 8 pt shortest line) swallowed every stub — they traced 2 of 115 bubbles. Here
everything is measured from the drawing: tolerances are shares of the **unit**, the size of the
symbols' text (2.9 pt on sheet 1, 3.0 on sheet 2).

**Rings** (`rings_of`). A bubble is a lone code letter (`X`, `N`, `NG`, `F`, `P`, `U`; the IAH
legend prints no `UV`) ringed by at least 30 curve fragments; its **ring is the box of those
fragments** (44 on every IAH bubble, 11.7 × 4.9 pt), not a box grown from the letter, so two
bubbles stacked 6 pt apart stay two and a stub that ends at the ring is ink.

**Outlines** (`find_outlines` → `Device.outline`). A device is reached where a line ends on the
outline drawn round its symbol: the largest rectangle that holds its label (a relay or Foundry
panel is labelled inside its cabinet), else the one that starts right under it (an enclosure, the
rack, the network box, an EBDK, a station's plate), else a frame with rounded corners there (the
`M-TS8`: its four sides end 1.1 pt apart and the corner arcs are not in the vector layer). A
sensor's circles are no outline: a Unison line runs through them to the next chip.

**Ink** (`Ink`). Every straight piece of vector ink that is no ring, no cell border dash and no
detail inside an outline, joined end to end within a quarter unit; a crossing is no joint; a
stroke drawn twice is one piece (its copy would otherwise join its own open end).

**Runs** (`_settle`). Each run bubble's line is followed (`Ink.follow`) through rings of the same
code to the outlines it reaches, **across cell borders and rows**:

- **two devices, no open end** → traced (`endpoint_source` `trace`, 0.9). It starts at the device
  its bubble stands at (fewest joints away); a panic run at its EBDK (T206); a bubble midway
  between two (the DMX bubbles between a Foundry panel and its gateway enclosure) reads From the
  panel To what feeds it, as the Tower's rows do; two alike left to right.
- **one device and one open end at a printed note** → From the device To the note (`label`, 0.9):
  a reference to another cell's device — `TO CONCOURSE LVL AREA 63 SNB16F`, `TO MAIN EQUIIPMENT
  RACK` (as printed) — found by `link` on either sheet, or a far-end label (`UP TO 48 DMX OUTPUTS
  TO F59 FIXTURES` → the `F59 Fixtures` fixture-run placeholder; `TO NEAREST ETC NETWORK
  CONNECTION` → an `external` placeholder).
- **anything else** stays open for the model, with what the trace saw as its hint; the near
  device stands when the trace reached exactly one.

An open end within two units of a reached device's outline is a stray tick, not a third end. A
run is **listed in the cell — so on the level — of the device it starts at** (`Bubble.band`);
its far end is a device of that cell by id or of another by reference (`to_ref`), and `build`
writes that device's level in `to_level_id`: **another area of the same level is the same
level** — the far end is that device's draft, never a `Level nn` placeholder. A run that starts
at a `LOCATION TBD` device has no level, and one that ends at one no far level (D317 (3)). **A
run drawn with a bubble at each end is one run** (D206): the first in reading order keeps it; so
is a run printed at both its ends on two sheets (the rack's `TO CONCOURSE LVL AREA 63 SNB16F`
and that box's `TO MAIN EQUIIPMENT RACK`), the rack's side keeping it (`source_ref.twin`).

**Lines with no bubble** (`lines_of`; D192, D221). Every piece of ink that leaves a device's
outline and belongs to no run and no Unison chain, followed to its ends; its label is the note
within three units of it, and a device's arrows at one note are one line. Notes are the text of
the rows that is no cell label, no symbol's own label or callout, no bubble letter and not
printed inside a symbol, its lines joined into blocks of like size (`blocks_of`) — so a 3 pt feed
note never runs on into the 6 pt Unison reference printed beside it. The guess is the Tower's
(`label_guess`): `TO LOAD` / `TO LOAD CKTS` → `120V` to Fixtures (D221), `TO 0-10V CONTROL` →
`0-10V`, a `120V` or `120-277V` feed note → `120V`; the EBDK sense feed and the DEBC-6's
`100-277VAC` feed have none. Stations and sensors have no line of their own.

**Unison** (`chains_of`, `link`). The `U` chips are chain links, counted and never drafted (D301).
Chips whose lines meet, or that stand at one station, sensor or screen, are one **chain**; it
lands on the host its own line reaches (an NSPS or the rack, `HOST_ROLES`) or on the one the
**reference** printed at its open end names: `TO P-NSPS-DIN <cell>` is the NSPS kit of that cell,
`TO DIN 28 <cell>` / `TO DIN 14 <cell>` that cell's DIN box of that size (the host, T229). The cell
is looked up on both sheets by level name and area (`PARKING L4 LVL - AREA 66` names the cell
labelled `PARKING LVL - AREA 66`). One `Landing` per **(cell, host)**, written on the host's
draft as on the Tower (`source_ref.unison`), with `cell` (the chain's cell), `traced: false` and
`reference` (the printed text) when it lands by its reference. **Never guessed:** a reference
whose cell holds no such device, or two, is `unison_reference_unresolved` in the sheet's `notes`;
a chain with two hosts `unison_two_hosts`; a chain with no host and no reference
`unison_no_landing`.

**IAH** (`test_riser.py`: `IAH_BUBBLES`, `IAH_RUN_KINDS`, `IAH_BOX_RUNS`, `IAH_LINES`,
`IAH_LANDINGS`, `IAH_REFERENCES`).

| | Sheet 001 | Sheet 002 |
|---|---|---|
| Run bubbles | 69 — N 33, X 26, P 7, F 3 | 46 — N 29, X 11, NG 1, P 3, F 2 |
| `U` chips | 65 | 37 |
| Traced end to end | 64 (+ 1 the other end of a run) | 43 |
| By the note at their end | 3 (two fibre references, the F59 outputs) | 2 (`TO MAIN EQUIIPMENT RACK`, both the other end of the rack's) |
| Open, for the model | 1 (the P-TS18's `NET/AC PLUG-IN`) | 1 (`H1SA-RP1`: its line stops 47 pt short of the box) |
| Lines with no bubble | 106 | 78 |
| Unison chains / landings | 29 / 29 (22 by reference) | 15 / 15 (9 by reference) |

**112 runs** from 115 bubbles (F 3, N 62, NG 1, P 10, X 36): one network run per relay panel
(29), per DIN8 (7), per NSPS kit (10) and two per DIN28 / DIN14 box (12), each to one of CONCOURSE's four `SNB16F` boxes (15, 16, 13 + 1 NG, 15 runs — no box
over its 16 ports), plus the two `M-TS8`, the `P-TS7-E` (NG), the rack and the plug-in; one panic
run per EBDK (10: eight to their relay panel, the two `LOCATION TBD` ones to their `DEBC-6`); one
DMX run per Foundry symbol (33: 18 to a gateway enclosure, 15 on to the next Foundry panel) and
three from the rack (the two `DEBC-6`, the F59 outputs); the rack's fibre to the three other
boxes. By level, with where they go: 01 30 (16 to 02), 02 35, 03 23 (14 to 02), 04 14 (10 to
02), 05 8 (4 to 02), no level 2. **184 lines**: per relay panel a load arrow and a feed (29
each) and a 0-10V leader (27: the leaders of `H2SA-RP2` and `H2SB1-RP1` are drawn off their
cabinets and touch nothing), per Foundry symbol a load arrow and a feed (33 each), the sense feed
of each EBDK (10), the feed of each NSPS kit (10), DIN28 / DIN14 box (6), network box (4),
`DEBC-6` (2) and the rack. **106 of them print their code** (T228, D327): the 27 `0-10V` leaders,
the 50 feeds printed `120V` (relay panels 29, kits 10, boxes 6, network boxes 4, the rack) and the
relay panels' 29 load arrows; 78 stay questions (the Foundry panels' 33 feeds printed `120-277V`
and their 33 load arrows, the EBDK sense feeds, the `DEBC-6`'s `100-277VAC`). **44
landings**, one per cell that draws a chain and none on two hosts: 13 by the chain's own line, 31
by its reference (every reference of the file); PARKING L5's four chains land on PARKING L4's
kits, TICKETING 53's on CHECKPOINT 43's DIN14 as printed; 15 of the 16 that hold an NSPS host
at least one (the 10 kits, the four DIN28 and one DIN14 — the box is the host, T229).

**Known limits.** The text layer of sheet 1 prints `48` under the `46` the sheet shows in `UP TO
46 DMX OUTPUTS TO F59 FIXTURES`: the label is kept as the text layer has it; the placeholder
(`F59 Fixtures`) carries no count. A 0-10V leader drawn off its cabinet makes no line. A level
with several hosts still reads as "two landings, no host" to R2e until T223.

## The BOM and the riser as one set of drafts (T222, D317 (4), D325)

`app/jobs/reconcile.py`. A Material List names no floor: its drafts wait in the pool
(`level_basis` `project_pool`) until the riser places them. `reconcile.reconcile(lines, placed)`
is the one function both jobs call, so both upload orders give the same drafts:

- **riser after the BOM:** `_Build.run_devices` reads the symbols as before (a same-level BOM
  draft takes the symbol, D28; a venue's pooled line is drawn down by `pooled_for` /
  `settle_pooled`, D10 — the Tower's path, unchanged); every symbol neither took is handed with
  the pool's lines to `draw_pool` → `reconcile`. A pool line is drawn down only as the BOM wrote
  it (`BomDraft.in_pool`): `project_pool`, no venue, no op from an iPad on it
  (`bom.touched_by_person` — a person who put a draft in the pool, T143, or changed it, keeps it
  out), and no earlier riser's `source_ref.riser`.
- **BOM after the riser:** `bom.draw_down` runs `reconcile` over the file's pool lines and the
  riser's drafts that no BOM line has met (`source_ref.kind` `riser_symbol`, no
  `source_ref.bom`); the lines are created, then the ones the riser placed are deleted in the same
  push, and the riser's drafts get `source_ref` / `conflicts` set ops.

Matching: by exact model first (`P-DOC-C-SR` and `P-DOC-C-LR` apart; the kit — the order's
`P-NSPS-D-KIT`, the riser's `source_ref.enclosure` `W/ENCLOSURE`; each DIN box against the
order's line of its size since T229: `DIN28` 4, `DIN14` 2, `DIN8` 7),
then by family (`model_key`, and a line's candidates) for what is left on both sides, then a
riser device whose model is an accessory on a line (D320: where an order keeps a box as its
NSPS's accessory). Two lines of one model (`EBDK` 8 + 2, `PI1002` 104 + 6) are one
total, drawn in line order.

| The riser places | The pool line(s) | The per-level drafts |
|---|---|---|
| as many as ordered | deleted, `Placed by the riser: n (levels …; k with no level), ordered n` | `source_ref.bom` |
| more | deleted, the same reason | `source_ref.bom`, `qty:bom≠riser` |
| fewer | the remainder only (`qty`), `qty:bom≠riser`, `source_ref.riser = {ordered, placed, remainder, levels}`; a line the riser covers in full goes | `source_ref.bom` |
| none of the model | kept whole, `source:bom_only` | — |
| (no line meets it) | — | `source:riser_only` |

`source_ref.bom = {draft_id, page, line, venue: null, ordered, placed, lines?: [{draft_id, line,
qty}], accessory?}` — no `qty`: the order has no per-level count, so the app offers none to pick
(Accept asks only to confirm the riser's). Accessories are counted over the whole order against
every matched draft: option cards always (a difference flags the relay panels
`cards:bom≠riser`), a faceplate (`1IFP`, `EPS…-FP`) against the devices its `ACCESSORY_PARENT`
names, anything else only where the riser lists it at all (it draws no install kits, backboxes or
VDKs); a difference is a finding (`check: accessories`) and `accessories:bom≠riser` on the drafts,
and never keeps a line (the count decides, D325). Stats: `pool_drawn`, `pool_remainders`,
`only_on_bom`, `only_on_riser` (on the riser batch, and on the BOM batch with `pool_deleted`,
`riser_drafts_met` and the `findings`).

IAH (`IAH_15090576-MATERIALS.pdf` + `IAH_riser.pdf`, either order): 23 of the order's 24 lines
go (22 and 21 before T229 made the three DIN box lines devices and the loose NSPS their accessory); `P-DOC-C-LR` keeps 3 (65 ordered, 62 drawn); the 169 `P-DOC-C-SR` (165 ordered) and 112
`PI1002` (110) are flagged; faceplates 118 against 120 devices that take one; option cards
(46 / 8) and the DIN parts agree (loose NSPS 6, gateways 13, `PS-DIN48` 4, opto 4); nothing only on one source. All 208 riser drafts carry their
line (`tests/test_riser.py::test_iah_riser_draws_the_order_down`,
`test_iah_pair_in_either_order`; the rules on synthetic lines in `tests/test_reconcile.py`).

## The Claude API pass (PLAN §7.3, D21, D189, D190 (4))

One call per band, in band order: the band crop (≤ 2000 px on its long edge, PNG), the whole
column at low resolution with the band outlined in red (so trunk lines between bands can be
followed), and a prompt listing the band's known devices and bubbles with their pixel boxes,
the column's levels and the project's levels. On a text sheet each bubble carries what its
trace found: `RESOLVED: traced from d4 to Equipment Rack 18U on level 06`, `RESOLVED: the other
end of b1's run`, or `trace: reaches d1; stops 26 pt from CT02LCPB (level 02)`; the model is
asked not to return a resolved bubble nor add a cable for its other end, and `apply_answer`
ignores it if it does. A bubble the model adds (`new-b…`) that sits on a listed bubble's box,
or leaves the device another band's run of the same code arrives at, is that run's other end:
dropped, and it gives the run its far device when the run had none (`_other_end`). A far-end
label that names a panel outright on a level (`CT02LCPB`, level 02) links that device
(`_named`). No call is skipped: every band of sheet 001 also has lines with no bubble for the
model to read (D192). The answer must match
`riser_endpoints.schema.json`. On a text sheet the model returns cables only (from / to device
ids from the list, or a far-end label with a level code); on sheet 002 it returns the devices,
the bubbles and the cables. Coordinates come back in band pixels and are mapped to page points.

Devices are classified by **role** (T115, D201): the schema's `devices[].role` is one of
`relay_panel` … `other` (the prompt lists a text sheet's devices by role too), and the draft's
D196 `category` is the role's (`roles.ROLE_CATEGORY`; none for `other`) — or, when the project's
library has a type for the model, that type's role and canonical category. The schema carries no
`category` of its own: the API allows at most 16 union-typed (nullable) parameters in a
structured-output schema and the riser schema already has 16. `draft_device.role` (Alembic
0013, client migration 0012) keeps the role for draft review and placement (`typeForDraft` in
`app/src/library/neuron.ts`). A trunk label (`TO RELAY PANEL LEVEL 20`, `TO EQUIP RACK LEVEL
06`, `TO NSPS …`) resolves to the device of that role on the level (`device_on`).

A model answer's confidence is capped at 0.85 (`MODEL_CONFIDENCE_CAP`), so nothing the model
alone proposed is bulk-acceptable; under 0.7 the cable is flagged `endpoint:low_confidence`;
with no end named, `endpoint:unresolved`. A failed band (API error, refusal, bad JSON) is
recorded in `stats.claude_bands` and skipped; its cables stay unresolved.

Cost: `stats.claude` = `{model, calls, replayed, input_tokens, output_tokens, cost_usd}` from
`response.usage` at D189's prices; each call logs a `claude_call` event with its label, tokens,
USD and request id. The Tower's two sheets: 26 calls, ≈ 218 K input tokens (the system prompt
cached), ≈ 95 K output tokens (thinking included), **≈ $2.78 per run** at effort high (T107's
re-recording, 2026-10-16: sheet 001 $0.98, sheet 002 $1.80). Tracing (T107) took sheet 001 from
$1.28 to $0.98 — output 45 K → 29 K tokens, since resolved bubbles are not answered — and left
sheet 002 (no text layer) as it was; T108's run was $3.10, T43's ≈ $2.00 before the lines with
no bubble were asked about. All above the Phase 1f estimate ($0.45), which had no thinking
tokens and one image per band. With the recording: 221 lines with no bubble on the Tower, about
135 of them load, feed-circuit and sense-feed
arrows: the load arrows are guessed 120V to Fixtures (D221), the feed and sense arrows "by
others" the reviewer rejects (kept, D192). Reading the model's lines
(`apply_lines`): a line written arrow-first (from the note to the device) is turned round so the
device is its near end, and a trunk that touches no device on the band is dropped there (it is
asked about on the band whose device it leaves). Effort `medium` would roughly halve it; the overview image is a fifth of the input.

**Grid cells (T221).** A grid sheet is asked **per cell, and only for a cell that holds a run
the geometry left open** (`riser_grid_wires.cells_to_ask`; `riser.resolve_cells`); a cell with
nothing to settle makes no call, and the lines with no bubble are never asked about (the
geometry reads each with its note). The call sends the cell's crop (≤ 2000 px), the whole grid
at low resolution with the cell outlined in red, and the grid prompt (`GRID_SYSTEM_PROMPT`,
`cell_prompt`; the band prompt and its recording are untouched): the sheet's cells row by row
with their levels, the cell's devices, the devices of the other cells a run may end at with
their place in the overview (`p1r3c2/d2` — every symbol but the stations and sensors), and
the cell's bubbles, each `RESOLVED: from … to …` or `OPEN` with the trace's hint and the note
at its end. The same schema comes back with one cable per open bubble: `from_device`,
`to_device` — an id of this cell or of another as listed — or `to_label`. `apply_cell_answer`
touches only the bubbles that were open (a settled bubble's answer and a bubble the model adds
are ignored), keeps the near device the trace reached, and caps the confidence at 0.85; a note
printed at the run's end stays its far end. **IAH: 2 calls for 51 cells** — `CONCOURSE LVL -
AREA 44` (the `NET/AC PLUG-IN`'s network run: From the P-TS18 it belongs to) and `TICKETING
LVL - AREA 63` (`H1SA-RP1` → the `SNB16F` its line stops short of) — 25,081 input and 645
output tokens, **$0.11 per run** (`stats.claude`; `stats.claude_bands` lists each cell with
`asked`). Before T220 the same file spent 12 calls and $1.00 on bands that were wires, and
after T220 none (with every wire unresolved).

## What the job writes

Everything as trusted ops by the uploading user (`Master edit`, reason `Riser extraction:
<file>`), one transaction:

| Op | When |
|---|---|
| `placeholder` create | a far-end label names a seed placeholder the project lacks (`fixture_run` from `DMX TO …`, `spare`, `external`, `Level nn` as `level_not_in_scope`) |
| `draft_device` create | a riser symbol with no BOM draft of its model family on its level — `level_basis = riser_band`, `extraction` `text` (0.9) or `model` (≤ 0.85), `source_ref = {kind: riser_symbol, file, page, sheet, band, bbox, label, qty, model, level_code}`, `name` for panels (the tag) and racks (`Equipment Rack 18U`), accessories with their own `source_ref`; `source_ref.bom` when it draws down a pooled BOM line (a venue's, D10, or a Material List's, T222: `{draft_id, page, line, venue: null, ordered, placed, lines?, accessory?}`) |
| `draft_device` set | the merge (D28): a BOM draft of the same model family on the level gets `source_ref.riser` (`shared_with` when several BOM lines share one symbol), `name` from the panel tag (D10), `conflicts` (`qty:bom≠riser`, `cards:bom≠riser`, `pairing:ebdk≠erp`, `network:no_N_run`), `confidence` raised only when the counts agree |
| (on either) `source_ref.unison` | a host's Unison landings (T211): one entry per level — on a grid per cell, with `cell`, and `traced: false` + `reference` when the chain lands by its printed reference (T221) — whose chain lands on it, on the riser draft's create or the merged BOM draft's `source_ref` set — no op of its own |
| `draft_device` delete | a pooled BOM line whose riser placements add up (option cards summed per venue): reason `Placed by the riser: n drafts on levels …` |
| `draft_device` set / delete (Material List) | T222, D325: a pool line the riser places in full or more is deleted (`Placed by the riser: n (levels …; k with no level), ordered m`); one it places only in part keeps the remainder (`qty`, `qty:bom≠riser`, `source_ref.riser = {ordered, placed, remainder, levels}`); one it does not place gets `source:bom_only` |
| `draft_cable` create | one per run (a run drawn with a bubble at each end once, D206): `code`, `qty 1`, `origin riser`, `from_label` / `to_label` / `to_level_id`, `candidates[]` (`{side: from|to, kind: draft_device|placeholder, id, label, confidence}` — a traced far end on another band is its `draft_device`; a panic run with an EBDK at one end reads From the EBDK whichever end the trace or the model read first, T206),|to, kind: draft_device\|placeholder, id, label, confidence}` — a traced far end on another band is its `draft_device`), `source_ref = {kind: riser_bubble, file, page, sheet, band, bbox, label, bubble, note, level_code, traced?, twin?: {bubble, band, bbox}}`, `extraction`, `confidence`, `conflicts` |
| `draft_cable` create (line) | one per line with no bubble (D192) that is not a Unison landing's line (T211); a line whose text prints its code (T228, D327) has that `code`, confidence 0.9, the far-end placeholder and no conflict; every other: `code` **null**, conflict `code:unknown`, `candidates` with the guess as `{side: code, value, confidence, source: label\|model, reason?: load}` (never the code) and, for a guessed `0-10V` / `120V`, the library's placeholder (`Fixtures` / `120v Power`, D194; `Fixtures` for a load-circuit line, D221) as the To; `source_ref = {kind: riser_line, …, bbox, line, label, note}` |
| `review_item` create | `source_conflict` (D30): the riser's count per (level, model family) against the project's live devices on a surveyed floor, `subject = {entity_kind: draft_device, entity_id, field: qty, level_code, model}`, `candidates = [{side: riser}, {side: bom}, {side: master}]` |

Conflicts the reviewer sees on a draft (D11 — anything flagged or under 0.7 waits in Needs
review): `model:SR/LR` (the BOM and the riser name different ranges, D326), `level:06/06M` (a panel-class device on a floor the
project splits, as the BOM job flags), `qty:bom≠riser`, `cards:bom≠riser`, `accessories:bom≠riser` (T222), `source:riser_only`,
`source:bom_only` (a Material List line, T222), `pairing:ebdk≠erp`, `network:no_N_run`, `confidence:low`, `endpoint:low_confidence`,
`endpoint:unresolved`, `code:unknown` (a line with no bubble: "What is this cable?").
`stats.findings` lists the checks behind them with their numbers; `stats.cables_unknown_code`
and `stats.code_guesses` count the lines (`cables_by_code` counts coded drafts only).

On the iPad (T44 / T108) a line lists first on its level's Cables tab with the guess, a code
picker (every CLAUDE.md §3 code) and Accept / Reject. Accept writes the picked code and clears
`code:unknown`; a `0-10V` line from a Relay panel or a `120V` line from an NSPS or rack becomes
that device's library row — linked to the cable it already has, else made with R2c / R2d's texts
— so R2c / R2d offer nothing more for it (D194). A load-circuit line reads "Guess: 120V (load
circuits) to Fixtures"; accepted as `120V` from a relay or Foundry panel to the `Fixtures`
placeholder it is the panel's `120V` row `<panel> → Fixtures`, linked only to a cable with those
same two ends, never to the panel's 120V feed (D221, T132).

### Levels the project lacks

A band whose level the project does not have (the Tower's 09–12, 14–28) still yields drafts
with `level_id` null and the code in `source_ref.level_code` (as the BOM's
`level_not_in_project`), and its cables likewise; "Add range" (T41) and the review (T44) give
them a level. A far end on such a level becomes the `Level nn` placeholder.

## Stats (`fixtures/riser.pdf`, Tower levels)

Sheet 001: 11 bands (12, 11, 10, 09, 06, 04, 03, 02, 01, B1, B2), **93 devices**, **71 bubbles**
(X 46, N 5, F 3, P 15, NG 1, UV 1) and 41 Unison links; 13 bubbles carry a rack output label;
56 bubbles traced, 15 of them a run's other end → **56 runs** (X 31), 41 of them traced and 2
unresolved without the model (`stats.endpoints_traced`, `twins_folded`, `sheets[].traced`,
`sheets[].twins`); 99 lines with no bubble, 98 drafted (B2's `l96` is B1's Unison landing); **11
Unison landings** (`sheets[].unison_landings`, `stats.unison_landings` as `{level, host,
host_level, lines}`). The DMX run from B1's CTB1LCPB down to B2's CTB2LCPB (`b68`, its chip at B2
`b71` folded in) is one draft on B1 with `to_level_id` B2 — what the iPad lists it under B2 by.
Every device count on B2–06 matches the drawing and the master's Devices tab (Phase 1f §3), and
the pooled BOM totals equal the placements (ERP24 ×9, ERP48 ×6, EBDK 15, UFMP8 ×5). Sheet 002:
two columns, 6 + 9 bands, read by the model. TP-9 (`test_tp9_device_keys_and_the_master_cross_check`):
of the master's 57 (level, Device) keys, BOM + riser give **56** — the miss is `04 Partition
sensors`, which the BOM carries as `AD-C18` parts under `UHCI-WM` (Phase 1f's "accessory
granularity"); the two known quantity conflicts come out as `qty:bom≠riser` on Level 1 PI1004
(BOM 1, riser 2) and a `source_conflict` on Level 3 ceiling sensors (riser 13, BOM 13, master 9).

## Known limits (follow-ups in TASKS.md)

- A cable draft's far end on another level names the device by kind (`Equipment Rack 18U
  Level 06`) and links the rack draft when the riser has it; a relay panel named only by level
  (`Relay panel`, level 02) is text until the reviewer picks (T44's endpoint pickers, D6).
- `cable.riser_ref` names the riser blob, not a `sheet` row (D191): T44's Accept on a riser
  cable draft writes `{blob, file, page, bbox, draft}` (D193 (5)); the cable view's riser crop
  opens that blob (`GET /blobs/{sha}/content`, cached like a sheet) on its page, focused on the
  box (T106).
- Every riser `bbox` is in points, top-left origin, **of the page as displayed** — `/Rotate`
  applied, as pdfium and pdfplumber report it (the Tower riser's pages are `/Rotate 270`,
  3168 × 2448). The iPad maps it to PDF user space with the rotation its viewer reports (D195).

## Review on the iPad (T44)

Setup → 4 Review drafts reads these rows per level (D193). Its source crops come from
`GET /imports/{id}/crop?page&bbox=x,y,w,h&pad&px` (`app/jobs/crops.py`): the stored PDF around
the box with the box outlined in red, PNG, cacheable. Accept on a device draft only marks it
reviewed (devices are made at placement, T46); Accept / **Confirm endpoint** on a cable draft
makes the cable with both ends once one endpoint is a record, or links the matching cable a
seeded master already has. An end that is still an unplaced draft device names it
(`cable_end.draft_device_id`, no device) and is linked by one `device_id` op when the draft is
placed (D235); the export writes it `Unsurveyed` with its To. Both ends unplaced drafts wait.

**Cross-floor runs (T211, D300 (15), D313).** A draft whose far end is on another project level —
the To end's level, else `to_level_id` (a placeholder To, or none chosen) — is listed under both
levels (`CableDraftRow.levelKeys`): on its own with `→ B2` in the Level column, on the far one
`from B1`, its panel saying it is one cable between the two. It counts on both: the level chips'
open counts, the header, Accept all, the lock table, the dashboard's "to review" and
`lint.locked_drafts` (SQL over `level_id` and `to_level_id`). One row, one Accept (D2): accepted
on either level it shows accepted on both. Change… on the To keeps `to_level_id` in step (same op
group). **+ Draft cable** with the same code and two ends as an open draft (either way round; a
draft device that has become a device counts as that device) offers "Open that draft" first, with
"Add anyway" beside it. Each level's **Unison landing** is listed read-only under the Cables tab of
the chain's level and the host's (`landingsOn`), its riser crop on a tap; nothing to accept. Above
them the level's **Unison host** row (`unisonHostRows`, T208): the landing's device or a person's
pick, with Pick host… / Change… (`setUnisonHost`, one op on `level.unison_host_id`).
- Trunk lines on a text sheet are traced (T107); on sheet 002 (outlined, no text layer) the
  model still reads them, and a run whose bubble has no vector ink (CT02LCPB) goes to the model
  with the trace's hint.
- OCR (tesseract) is not used on sheet 002; the model reads it. A scanned riser would go the
  same way.
