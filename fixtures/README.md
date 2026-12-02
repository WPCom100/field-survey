# fixtures/ — golden test inputs

The GitHub repo is **public**: new PDFs and workbooks here are git-ignored and stay on the PC (golden tests skip when a file is missing). The level 02 and 03 composites (`server/tests/test_plan_raster.py`, `test_plan_tags.py`) are local only.

| File | Role |
|---|---|
| Lighting_Control_Survey_Master_B2-06_4.xlsx | Master workbook: schema of record (D1); TP-4 round-trip target. **Add from your files.** |
| riser.pdf | ETC riser dwg 001–002 rev F: cable extraction input (TP-9). **Add from your files.** |
| BOM.pdf | ETC BOM, 4 jobs, 6 pp (p.3 image-only): device extraction input (TP-9). **Add from your files.** |
| Level_06M_-_Lighting_Composite_vector.pdf | 06M composite plan; **save it under exactly this name (underscores, no spaces)**: plan-viewer performance test (TP-6) and grid calibration test. **Add from your files.** |
| 15090056-BOM.pdf | Azle Material List — **format example only, never a project input (D4)**. **Add from your files.** |
| IAH_15090576-MATERIALS.pdf | IAH Airport - Terminal B (ETC job 15090576) Material List, 9 pp, text layer: the first Material List that is a **project input** (D317, T219). Git-ignored, on the PC (downloaded from the Droplet's import batch 2026-12-01). |
| IAH_riser.pdf | IAH riser dwg RISER - 01 / 02 rev D: a **grid** of dashed level × area cells (`CONCOURSE LVL - AREA 45`), text layer on both sheets (D317, T220–T222). Git-ignored, on the PC. |
| IAH_L1_Ticketing_Composite_vector.pdf | IAH level 01 composite as Landry uploaded it on 2026-12-02 (33 MB, one page of 10,301 × 7,141 pt, 5.84 million page objects): the sheet that locked the project, froze the API and ran the worker out of memory (T230). Git-ignored, on the PC (downloaded from the Droplet's import batch). |
| Lake_Dallas_CTE_Punch_List_ETC_Updated_20251030.pdf | Fieldwire punch-list export — layout reference for the floor PDF (D66, T59). Included. |
| master-ops.json | The master's op log as a client pulls it after the seed import (1,461 ops): TP-8 rule golden tests (T35, `packages/rules/src/golden/master.test.ts`). **Generated** by `server/tests/dump_master_ops.py` — regenerate after a seed-import change, never edit by hand. Included. |
| DaVinci_categories.xlsx | ETC DaVinci product library (2,470 types, library timestamp 2026-10-13) grouped by Landry into our device categories on 2026-10-16 (D196); the Types tab overrides the 22 ERn enclosures to `Equipment Panels` (D232, T144, 2026-11-03): the category mapping the DaVinci library import reads (T111). Source `library.json` is the one DaVinci writes to `%LOCALAPPDATA%\ETC\DaVinci\` at launch; regenerate the Types/Categories tabs with a fresh copy when ETC's library changes. Included. |
| davinci-library-sample.json | Trimmed DaVinci `library.json` (37 types, 221 KB): the seven golden types of T111 (P-NSPS-D, EBDK, UHCI-WM, ERn2-W-120 Mk2, P-TS7-E, UH10002, ERP-FT-LVD), the NSPS kit, one ERP-FT panel and every accessory they reference, with only the constants, property types, scripts and documents they use. **Generated** by `server/tests/make_davinci_sample.py <library.json>` — regenerate when ETC changes those types, never edit by hand. Included. |

| davinci-library-types.json | The 37 `library_type` payloads the DaVinci import plans for `davinci-library-sample.json` + `DaVinci_categories.xlsx` (every cable row undecided, the exception rows named in `source_ref.exceptions` — T199, D291, D292): the library the rule golden test reads to check which of the master's by-role rows the library still produces (`packages/rules/src/golden/master.test.ts`, check 8). **Generated** by `server/tests/dump_davinci_types.py`; `test_davinci_library.py` fails when it is stale — regenerate after a change to the import's planning, never edit by hand. Included. |

Phase1f_Extraction_Test.md (the extraction test report) belongs in docs/history/ if you still have it; TASKS T42 cites its counts.
