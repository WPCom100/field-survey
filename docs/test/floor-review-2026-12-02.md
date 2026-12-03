# Floor review by Claude — IAH Terminal B, Levels 01, 02, 04, 05

157 findings from 39 area reviews. Nothing was changed. Surest first within each level.

## Level 01 — 42 findings

### connection wrong end · area 45 · 85% · R2, 01-21, C6, C3

The riser draws the UFMP4 with one 277V feed from the bottom and one 'TO LOAD' arrow out of the top. The software read the TO LOAD line as a second '[277v Power] → R2' feed. As a result C6 duplicates C3 (both 01-21 → [277v Power]), and the UFMP4's load output is missing.

- **Riser:** R2 (A3 FOUNDRY UFMP4): a line rises from the top of the panel to a 'TO LOAD' arrow. A single feed comes in at the bottom with the '(UP TO 5 ANY COMBINATION) … 120-277V' note. The read line's riser_text_from/to is 'FOUNDRY UFMP4' → 'TO LOAD'.
- **Proposed (move connection end):** Change C6 so it runs from 01-21 UFMP4 to [Fixtures] (load output), not to [277v Power]. Keep C3 as the single 277V feed.

### symbol not read · area 55 · 80% · R1, R2, 01-24, 01-17, 01-18, 01-07, 01-06, 01-09, 01-04, 01-05, 01-19, 01-08, 01-14

The riser prints panel names on both Foundry symbols, but the software read name = null for R1 and R2. All placed panels therefore carry no name, although the plan tags agree with the riser ranges.

- **Riser:** R1 is labelled 'A4-A11' above FOUNDRY UFMP8 (QTY 08). R2 is labelled 'A4.5,A9.5,A12' above FOUNDRY UFMP4 (QTY 03).
- **Plan:** Plan tags: A4 at 01-24, A5 at 01-17, A6 at 01-18, A7 at 01-07, A8 at 01-06, A9 at 01-09, A10 at 01-04, A11 at 01-05 (all UFMP8). A4.5 at 01-19, A9.5 at 01-08 (tag partly hidden, reads '…5'), A12 at 01-14 (all UFMP4).
- **Proposed (other):** Record the riser names on the symbols (R1 A4–A11, R2 A4.5/A9.5/A12) and give each device the name of its plan tag: 01-24 A4, 01-17 A5, 01-18 A6, 01-07 A7, 01-06 A8, 01-09 A9, 01-04 A10, 01-05 A11, 01-19 A4.5, 01-08 A9.5, 01-14 A12.

### symbol misread · area 64 · 75% · R1, 01-22

The riser names the Foundry panel 'A15', but the symbol and device were read with no name.

- **Riser:** 'A15' is printed above 'FOUNDRY UFMP8' inside R1.
- **Plan:** An 'A15' tag is printed directly above 01-22 on tile 1.
- **Proposed (other):** Set the name of R1 and of device 01-22 to A15.

### connection missing · area 43 · 70% · R1, 01-D67

The riser draws a U (Unison) line from the P-LS to the label "TO DIN 28 TICKETING LVL - AREA 44". The software read no line, and the device has no connection. This run goes to a host in a different area (44), not to an area-43 host, so the usual per-area rule may not create it.

- **Riser:** To the right of the R1 P-LS circle, a short line with a "U" tag runs to the text "TO DIN 28 TICKETING LVL - AREA 44". riser_lines is empty.
- **Plan:** A light-blue "UNISON — UNISON" line leaves the P-LS at 01-D67 and heads northeast, past Passenger Loading S.W103, out of the view. This is consistent with a run to a host outside this area.
- **Proposed (add connection):** Add a Unison (U) connection from 01-D67 to the DIN 28 enclosure in Ticketing Level area 44, as the riser draws. Check that the area rule does not also route this sensor to a different host.

### plan vs riser · area 46 · 70% · 01-D71, R4

The P-LS tied to R4 is inside a revision cloud labelled 'LOCATION TBD', so its position is not final.

- **Riser:** R4 shows PARADIGM P-LS, QTY 01, on the Unison chain to the DIN28.
- **Plan:** Tile 1 shows 01-D71 inside a magenta cloud with the callout 'LOCATION TBD' at the canopy edge, far north-east of the room.
- **Proposed (none):** Confirm the final mounting location of the P-LS with the design team before surveying it.

### wrong symbol · area 64 · 70% · 01-D83, 01-D58, R3, R4

The plan has five SR sensors (D58–D62) and one LR sensor (D83), and the riser has a qty 05 sensor symbol (R4) and a qty 01 one (R3). The ties are swapped. D58 (SR) is on the single-unit R3, while D83 (the odd one out) is on the five-unit R4.

- **Riser:** R3 'PARADIGM P-DOC-C-SR QTY: 01' sits at the start of the U chain. R4 'PARADIGM P-DOC-C-SR QTY: 05' sits between R3 and the PI1002 R2.
- **Plan:** D58, D59, D60, D61 and D62 each print P-DOC-C-SR. D83 prints P-DOC-C-LR, alone in Stair 1 B.P150.ST1.
- **Proposed (tie device to symbol):** Tie 01-D58 to R4 so the five SR sensors D58–D62 share R4. Then tie 01-D83 to R3, the single-unit sensor symbol.

### connection missing · area 58 · 65% · R1, 01-D80

The riser draws a Unison line from the P-LS to the label "TO DIN 28 TICKETING LVL - AREA 63", but no riser line or connection was recorded. The host is in another area, so this run is not covered by the same-area host rule.

- **Riser:** Inside R1's box, a line runs from the right edge of the P-LS circle to a 'U' oval, followed by the text 'TO DIN 28 TICKETING LVL - AREA 63'.
- **Plan:** A blue line marked 'UNISON' runs from 01-D80 up and to the right into a boxed label reading 'TO DIN 2… TICKETIN… LVL - AREA…'. The box is cut off at the overview edge.
- **Proposed (add connection):** Add a U (Unison) connection from 01-D80 to the label 'DIN 28 TICKETING LVL - AREA 63', unless that run is already created by the host rule for area 63's DIN 28.

### other · area 46 · 60% · 01-D18

The data gives the room of 01-D18 as XFR 2 B.P100.32, but on the plan the sensor sits in Stair 8.

- **Plan:** Tile 3 shows 01-D18 (P-DOC-C-LR) inside the room tagged 'STAIR 8 B.P100ST8', east of the XFR room.
- **Proposed (other):** Change the room of 01-D18 to Stair 8 B.P100ST8.

### connection missing · area 53 · 60% · R1, 01-D65

The riser draws a Unison (U) line from the P-LS group to a label 'TO DIN 14 CHECKPOINT LVL - AREA 43'. No riser line and no connection was recorded for it. Because the host is a DIN in a different area, the area rule may not create this run.

- **Riser:** From the right side of the R1 P-LS symbol, a line with a 'U' tag runs to the text 'TO DIN 14 CHECKPOINT LVL - AREA 43'. riser_lines is empty.
- **Plan:** Tile 1: a dashed UNISON run leaves 01-D65 to the right toward a blue 'TO D… CHECK… LVL - A…' box at the right edge of the sheet. From 01-D65 the run continues down to 01-D63 and then to 01-D79.
- **Proposed (add connection):** Add a U connection from 01-D65, the end of the sensor chain nearest the label on the plan, to the label 'DIN 14 CHECKPOINT LVL - AREA 43'. Skip this if the area rule already routes this area's Unison to that DIN.

### other · area 56 · 60% · R1, R2, R3, R4

The data names the riser cell 'TICKETING LVL - AREA 56', but the riser heading reads 'CONCOURSE LVL - AREA 56'.

- **Riser:** Cell title: 'CONCOURSE LVL - AREA 56'.
- **Plan:** The plan also labels the adjacent jump as 'TO SNB-16 CONCOURSE LVL - AREA 46'.
- **Proposed (other):** Correct the riser cell name to 'CONCOURSE LVL - AREA 56'. Also check whether the C2 source label '(TICKETING LVL - AREA 55)' has the same error.

### connection missing · area 57 · 60% · 01-D81, R1

The riser draws a Unison (U) line from the P-LS to the label 'TO DIN 28 TICKETING LVL - AREA 63', but the software read no riser line and there is no connection. Because the target is a DIN in another area (63), the usual same-area host rule may not create this run.

- **Riser:** R1 PARADIGM P-LS, QTY 01, has a line with a 'U' cable tag running right to the text 'TO DIN 28 TICKETING LVL - AREA 63'. riser_lines is empty.
- **Plan:** On the plan, a blue 'UNISON' line runs from 01-D81 to a boxed label reading 'TO DIN 28 TICKETING LVL - AREA…'.
- **Proposed (add connection):** Add a Unison (U) connection from 01-D81 to DIN 28 in Ticketing Level Area 63, unless the area-host rule already creates this cross-area run.

### plan vs riser · area 63 · 60% · 01-34, 01-36, R3, R4

01-34 (H1SA-RP4) and 01-36 (H1SA-RP3) are filed in room 'Booster B.P150.35'. The riser puts every panel in ELEC. RM B.P150.36, and the plan shows both inside the electrical room.

- **Riser:** Under the R3 and R4 panels the riser prints 'ELEC. RM B.P150.36'.
- **Plan:** The 3rd and 4th ERP48-FT 481P blocks sit in the same stack as 01-31 and 01-33, west of the wall separating ELEC. RM B.P150.36 from BOOSTER B.P150.35.
- **Proposed (other):** Set the room of 01-34 and 01-36 to B.P150.36 (Elec. Rm) to match the riser and the plan.

### plan vs riser · area 64 · 60% · 01-D83, R3

The plan shows a long-range P-DOC-C-LR in Stair 1, inside a revision cloud. The riser lists both sensor symbols only as P-DOC-C-SR. The model to install has to be confirmed.

- **Riser:** Both sensor symbols read 'PARADIGM P-DOC-C-SR'. There is no LR on the riser.
- **Plan:** 01-D83 prints P-DOC-C-LR and sits inside the red revision cloud around Stair 1 B.P150.ST1.
- **Proposed (none):** Confirm with the designer whether Stair 1 gets a P-DOC-C-LR (plan, revised) or a P-DOC-C-SR (riser). Keep D83 as LR if the revision cloud governs.

### other · area 44 · 55% · 01-02, 01-32, 01-01, R2, R3, R7

Both relay panels are given rooms other than the electrical room the riser names. 01-02 (H1NA-RP1) is listed in Corr B.P150.40 and 01-32 (H1NA-RP2) in B.P150.36, while the riser places them in ELEC. RM B.P150.37 with the EBDK.

- **Riser:** Under R2, R3 and R7 the riser prints 'ELEC. RM B.P150.37'.
- **Plan:** Tile 1: the 01-02 and 01-32 dots sit on the two ERP48-FT 481P symbols at the wall of ELEC. RM B.P150.37, beside 01-01 and the DIN28 enclosure.
- **Proposed (other):** Set the room of 01-02 and 01-32 to ELEC. RM B.P150.37.

### connection missing · area 54 · 55% · R1, 01-D64

The riser draws a U cable from the P-LS to a label for DIN 28 in a different area (Ticketing Lvl, Area 44), but no riser line or connection was created. Because the host sits in another area, the per-area Unison rule may not produce this run.

- **Riser:** From the right side of the R1 P-LS circle, a line with a 'U' tag runs to the text 'TO DIN 28 TICKETING LVL - AREA 44'.
- **Plan:** A 'UNISON - UNISON' line runs from 01-D64 (P-LS) west to the boxed label 'DIN 28 TICKETING AREA 44'.
- **Proposed (add connection):** Add a U connection from 01-D64 to DIN 28 in Ticketing Lvl, Area 44, unless the area-host rule already routes Area 54 stations and sensors to that DIN.

### plan vs riser · area 56 · 50% · 01-15, 01-16, R1, R2, C2, C3

The riser runs DMX from the upstream panel into the UFMP8 (A13) first and then on to the UFMP4 (A14). The plan routes the incoming DMX from 'TO EL3.155' into A14 (01-16) first and then down to A13 (01-15). The chain order on the plan is therefore reversed from the riser.

- **Riser:** An X line enters R1 (A13 FOUNDRY UFMP8) from the left, and a second X pill runs from R1 to R2 (A14 FOUNDRY UFMP4).
- **Plan:** Tile 2: the dashed DMX line from the 'TO EL3.155' box ends at A14 / 01-16. A DMX line then runs down the east side through tile 2 into tile 3 and ends at A13 / 01-15.
- **Proposed (none):** Decide which drawing governs the DMX order. If the plan governs, C2 should land on 01-16 and C3 should run 01-16 → 01-15. If the riser governs, flag the plan routing to the field team.

### symbol misread · area 63 · 50% · R5, 01-30

R5 was read only as 'DIN28' with one unit, which drops the modules listed inside the enclosure. The connections also call 01-30 'Equipment rack' rather than the DIN28-H enclosure.

- **Riser:** R5 reads 'DIN28-H WALL-MOUNTED 14 x 28 ENCLOSURE' and lists 1 - P-NSPS-D, 1 - RSN-DMX4-DIN, 1 - RSN-OPTO-8DIN and 1 - PS-DIN48.
- **Plan:** The plan prints 'DIN28 ENCLOSURE' at 01-30.
- **Proposed (set model):** Record 01-30 as a DIN28-H wall-mounted enclosure and list its contents (P-NSPS-D, RSN-DMX4-DIN, RSN-OPTO-8DIN, PS-DIN48) so the survey covers each module.

### other · area 64 · 50% · R1, R2, R3, R4

The data names the cell 'TICKETING LVL - AREA 64', but the riser crop is titled 'CONCOURSE LVL - AREA 64'.

- **Riser:** Cell heading reads 'CONCOURSE LVL - AREA 64'.
- **Proposed (none):** Verify the cell name and correct it to CONCOURSE LVL - AREA 64 if this crop is the right cell.

### symbol misread · area 65 · 50% · R2, 01-10, 01-12

The UFMP4 symbol is labelled with three panel names, B14, A17 and A17.5, but its quantity is 02. Only A17 (01-10) and A17.5 (01-12) are found on the plan, and no B14 panel is placed. Either B14 is a stray label or the quantity is wrong.

- **Riser:** R2 box text reads 'B14,A17,A17.5 FOUNDRY UFMP4', with 'QTY: 02' below it.
- **Plan:** Tile 2 shows the 'A17' tag at 01-10 in Chase B.P150.27. Tile 3 shows the 'A17.5' tag at 01-12. No B14 UFMP4 is visible in the area tiles.
- **Proposed (none):** Confirm with the designer whether B14 is a third UFMP4 in this area (quantity should be 3) or a leftover label. Keep 2 units if B14 is not real.

### other · area 45 · 45% · riser cell

The data names the riser cell 'TICKETING LVL - AREA 45', but the riser cell header reads 'CONCOURSE LVL - AREA 45'. Please confirm the cell/level naming is correct for level 01.

- **Riser:** The cell header at the top of the crop reads 'CONCOURSE LVL - AREA 45'. The outbound label reads 'TO DIN 28 TICKETING LVL - AREA 46'.
- **Plan:** The plan label reads 'TO DIN 28 TICKETING LVL - AREA 46'.
- **Proposed (none):** Confirm whether area 45's riser cell is the Concourse level cell and correct the cell name in the data if so.

### plan vs riser · area 46 · 45% · 01-27, R3

The riser places panel H1NB2 in ELEC. RM B.P100.31, but the device is placed, and the plan draws it, in XFR B.P100.32.

- **Riser:** Under the H1NB2 ECHO ERP-FT-241P enclosure in R3, the riser prints 'ELEC. RM B.P100.31'.
- **Plan:** Tile 3 shows ERP24-FT 24… at 01-27 beside the room tag 'B.P100.32', next to the DIN28 enclosure; the data gives the room as XFR 2 B.P100.32.
- **Proposed (none):** Confirm the room of panel H1NB2 with the design team: the riser says B.P100.31, the plan shows B.P100.32.

### plan vs riser · area 55 · 45% · R3, 01-03, C34

The riser and the data code the M-TS8 network run as N, but the plan draws and labels it NG.

- **Riser:** The line from MOSAIC M-TS8 (B.P150.21) carries an 'N' cable tag.
- **Plan:** From 01-03 in Elec Rm B.P150.21 the orange run is labelled 'NG–NG–NG' (tiles 5 and 6) and leads to the 'TO SNB-16 CONCOURSE AREA 46' tag.
- **Proposed (none):** Confirm whether C34 should stay N (as on the riser) or become NG (as on the plan).

### plan vs riser · area 66 · 45% · 01-29, R4

The riser places the H1SB2-RP relay panel in ELEC. RM B.P100.09. The plan has it and the DIN28 in UA XFR 4 B.P100.08; B.P100.09 is the UA XFR 3 room next door, where the UFMP4 01-13 sits.

- **Riser:** Under the panel graphic in R4 the riser prints 'ELEC. RM B.P100.09'.
- **Plan:** On tile 2, 01-29 (ERP24-FT label) and 01-28 (DIN28 ENCLOSURE) are drawn in the room tagged 'UA XFR 4 B.P100.08'. 'UA XFR 3 B.P100.09' is the room to the west, where 01-13 is placed.
- **Proposed (none):** Confirm which room the relay panel and DIN28 go in (B.P100.08 on the plan vs B.P100.09 on the riser) before the survey visit.

### plan vs riser · area 44 · 40% · 01-D4, R5

01-D4 sits inside a red revision cloud in the stair, not in the Waste Collection Room its room field gives. The cloud may change or move this station; someone should confirm it still counts as one of the five P-DOC-C-LR.

- **Riser:** R5 shows QTY 05 with no revision mark.
- **Plan:** Overview and tile 1: a red revision cloud encloses the STAIR B.P150.5x area. It contains the 01-D4 P-DOC symbol, AX-1a and AS01 E,st4. The RFI 1538 / delta 11 tag is next to the cloud.
- **Proposed (none):** Check the revision behind the cloud (RFI 1538) for 01-D4 and correct its room to the stair.

### unreadable · area 55 · 40% · R1, C29

The incoming X line to R1 cannot be confirmed as coming from DIN28 Area 46 on this crop. The 'TO DIN 28' label is attached to the Unison run, not to the X line. In addition, C29 ends on 01-26 Equipment rack rather than on a DIN28 device.

- **Riser:** The X line enters R1 from the left and leaves the cell boundary with no label visible in the crop. 'TO DIN 28 TICKETING LVL - AREA 46' sits at the end of the U line out of R6 (PI1004).
- **Plan:** The DMX leaving the A5/A6 chase runs off toward 'TO EL3.155'. No DIN28 is visible in this area's tiles.
- **Proposed (none):** Follow the left X line on the full riser to its source. Confirm that 01-26 Equipment rack is where DIN28 Area 46 lives; if not, move C29's far end to the correct device.

### connection wrong code · area 63 · 40% · 01-25, R6, C22

C22 was added manually with code 277V, but the riser gives no voltage for the EBDK sense feed. The code is a guess that the engineer's normal-power source should confirm.

- **Riser:** Below R6 the riser reads '4-WIRE 20A MAX. SENSE FEED TO ENGINEER SPECIFIED NORMAL POWER SOURCE (NOT BY ETC)', with no voltage.
- **Proposed (none):** Confirm the voltage of the EBDK normal-power sense feed (120V or 277V) with the electrical drawings before keeping 277V on C22.

### unreadable · area 64 · 40% · R1, C3, C4

Both X lines from the UFMP8 leave the crop, so their far ends cannot be confirmed here. The only 'TO DIN 28 TICKETING LVL - AREA 63' label in the crop ends the U chain from the PI1002, not an X line. That makes the X line attributed to DIN 28 Area 63 (C3, to 01-30 Equipment rack) doubtful.

- **Riser:** X ovals run left and right of R1 off the crop edges. The DIN 28 label sits at the right end of the U line after R2.
- **Plan:** DMX runs on the plan go off-sheet 'TO EL3.163' and 'TO EL3.165'. They are not traced to a rack in this area.
- **Proposed (none):** Check on the full riser where each X line from A15 ends. Confirm that C3 really goes to the Area 63 rack and C4 to the Area 65 UFMP8.

### plan vs riser · area 55 · 35% · C5, C6, C7, C19, C20, C33, 01-05, 01-14, 01-06, 01-17

The manual DMX daisy-chain order does not follow the DMX run drawn on the plan. The riser draws the panels only as grouped symbols, so it does not fix the order and someone must decide.

- **Riser:** The riser shows only X in → R1 (8 units) → X → R2 (3 units) → X out, so no per-panel order is defined.
- **Plan:** A vertical DMX run goes from A5/A6 (tile 2) down through tiles 4 and 6 past A12 (01-14) and ends at A11 (01-05) in tile 8. A separate run goes from A7/A8 in the electrical room down past 01-D51 to A9 (tile 5 → tile 7). By contrast, the connections chain A8→A11 (C5), A9.5→A12→A4.5 (C20, C19), and A10→A9 (C6).
- **Proposed (none):** Decide whether the DMX connections should follow the plan's drawn run (e.g. A5–A12–A11 and A8–A9) and re-order C5, C19, C20 and C33 if so.

### plan vs riser · area 55 · 35% · 01-24, 01-19, 01-17, 01-18, 01-08, 01-09, 01-04, 01-05

Revision clouds marked delta 11 sit right at several of the panel locations, so these panels or their wiring may have changed since the riser was drawn.

- **Plan:** Red clouds appear at the A4/A4.5 panels (tile 1), beside A5 (tile 2, '11'), beside A9/A9.5 in chase B.P150.25 (tile 7, '11'), and beside A10/A11 in chase B.P100.15 (tile 8, '11').
- **Proposed (none):** Check revision 11 on these panels against the riser before the survey; no change needed if it only affects circuiting.

### connection wrong code · area 56 · 35% · C1, C4, C5, C6

Every feed and load line is coded 277V. The riser only specifies 120-277V normal/emergency feeds, and the plan runs both 277V normal and 120V emergency circuits at these panels. A single 277V code may not be right for the emergency circuits.

- **Riser:** Under both panels: '1Ø, 2 WIRE+GND 120-277V 50/60Hz ... NORMAL/EMERGENCY FEED (SPECIFY)'.
- **Plan:** Tile 3 near A13 / 01-15: circuit tags read '120V · EM · 0-10V' and '277V · NM'. Tile 2 near A14 shows 'EM ... 120V' tags.
- **Proposed (none):** Have a person confirm the feed voltages per panel. Add or recode 120V emergency feeds if they apply.

### connection wrong code · area 64 · 35% · 01-22, C1, C2

The feed and load were both coded 277V, but the riser says 120-277V, normal/emergency (specify). The plan's circuits from A15 include EM 120V runs as well as NM 277V runs.

- **Riser:** Feed note reads '120-277V 50/60Hz … NORMAL/EMERGENCY FEED (SPECIFY)'.
- **Plan:** Circuits leaving 01-22 are tagged 'NM • 277V • 0-10V' and 'EM • 120V • 0-10V'.
- **Proposed (none):** Decide whether A15 needs separate 120V emergency feed and load connections in addition to the 277V normal ones.

### other · area 65 · 35% · R1, R2, R3, R4, R5, R6, R7

The data names the riser cell 'TICKETING LVL - AREA 65', but the riser crop heading reads 'CONCOURSE LVL - AREA 65'. The cell name should be confirmed so the right riser cell is used.

- **Riser:** Heading above the dashed line: 'CONCOURSE LVL - AREA 65'. The off-cell label at the bottom reads 'TO DIN 28 TICKETING LVL - AREA 66'.
- **Proposed (none):** Check that the riser cell heading 'CONCOURSE LVL - AREA 65' is the same cell as the data's 'TICKETING LVL - AREA 65', and correct the cell name if needed.

### connection wrong code · area 44 · 30% · 01-23, R1, C7, C14

The UFMP8 feed and load are both coded 277V. The riser allows 120-277V and normal/emergency feeds, and the plan runs both 277V-NM and 120V-EM circuits plus 0-10V from this panel, so 277V alone may be incomplete.

- **Riser:** Under R1: '(UP TO 9 ANY COMBINATION) 1Ø, 2 WIRE+GND 120-277V ... NORMAL/EMERGENCY FEED (SPECIFY)'. Above it: 'TO LOAD' with no voltage.
- **Plan:** Tiles 1 and 3: homeruns from the UFMP8 at 01-23 are labelled '277V - NM - 0-10V' and '0-10V - 120V - EM'.
- **Proposed (none):** Confirm whether the UFMP8 also needs 120V emergency feed/load and 0-10V load connections in addition to the 277V ones.

### plan vs riser · area 45 · 30% · 01-D17, R7

The P-LS 01-D17 sits inside a revision cloud (RFI-1461, delta 11) in a red-hatched zone, with a hex tag '1' and a note '1-U1-a259'. The revision may affect this sensor; a person should confirm it is still in scope as drawn.

- **Riser:** R7 PARADIGM P-LS, QTY 01.
- **Plan:** Tile 1: 01-D17 is inside the inner clouded strip, with RFI-1461 triangle 11, hex '1' and '1-U1-a259' printed beside it.
- **Proposed (none):** Check RFI-1461 to confirm the P-LS location and scope.

### symbol misread · area 46 · 30% · R3, 01-27

The riser lists an ERP-FT-LVD option inside H1NB2, which the model ERP24-FT-241P does not show.

- **Riser:** The R3 box text reads '24 x 20 SINGLE POLE RELAYS', '1 - ERP-FT-LVD'.
- **Plan:** The plan prints only 'ERP24-FT241P' at 01-27.
- **Proposed (other):** Note the ERP-FT-LVD option on panel H1NB2 (in its model or notes) so the survey covers it.

### other · area 53 · 30% · R1

The plan shows a sensor-like symbol with no blue dot next to the label 'TO DIN 28 TICKETING LVL - AREA 44'. It most likely belongs to area 44, but this should be confirmed so that it is not a fourth P-LS missing from this area.

- **Riser:** R1 states QTY: 03, which matches the three placed devices.
- **Plan:** Overview, about x=1240, y=825: a small circular device symbol with a tag sits on a Unison run that ends in the blue label 'TO DIN 28 TICKETING LVL - AREA 44'. It has no device ID.
- **Proposed (none):** Confirm that the unmarked sensor beside the 'TO DIN 28 … AREA 44' label is surveyed under area 44, not area 53.

### unreadable · area 56 · 30% · 01-D33, R4

01-D33 is placed inside the yellow 'TO SNB-16 CONCOURSE LVL - AREA 46' label. No sensor symbol or P-DOC tag can be seen under it, so its pin cannot be confirmed from the plan.

- **Plan:** Tile 3: the 01-D33 dot sits on the yellow highlighted label box in BOH Circulation, and no sensor glyph is visible.
- **Proposed (none):** Verify in the field, or on an unobscured plan, that a P-DOC-C-SR exists at this location.

### other · area 58 · 30% · R1

A second 'U' oval with 'TO DIN 28 TICKETING LVL - AREA 63' sits left of the dashed cell boundary. It does not appear to connect to R1 and likely belongs to the neighbouring cell, but its owner should be confirmed.

- **Riser:** Left of the vertical dashed line, a 'U' oval and a stub line sit with the same DIN 28 / AREA 63 text. No line from it reaches the P-LS circle.
- **Proposed (none):** Confirm the left-hand 'TO DIN 28' U label belongs to the adjacent riser cell and not to area 58.

### plan vs riser · area 63 · 30% · 01-34, R4

H1SA-RP4 has a different option set on the riser (RTO and VB cards) from RP1–RP3. Its placement should be checked as the panel wired to the EBDK.

- **Riser:** R4 lists '2 - ERP-FT LVD, 1 - ERP-FT-RTO, 2 - ERP-FT-VB'; R1–R3 list only '2 - ERP-FT LVD'. Only R4 has the P line from the EBDK.
- **Plan:** The PANIC line on the plan leaves the bottom ERP48 block (01-34) and runs up to the EBDK, which agrees with the tie. No panel names are printed on the plan.
- **Proposed (none):** In the field, confirm the bottom panel (01-34) is the RP4 unit with the RTO and VB options and the panic input from the EBDK.

### connection wrong code · area 66 · 30% · C10, R4

The riser calls for 24 separate 20A 120V feed circuits plus 1 power circuit into the relay panel. This is recorded as a single 120V connection with no count.

- **Riser:** Below R4: '(24) 20A 120V. FEED CIRCUITS (1) 20A 120V. POWER CIRCUIT BREAKER PANEL (NOT BY ETC)'.
- **Proposed (other):** Record the feed on C10 as 24 feed circuits plus 1 power circuit (or note the count), so the survey checks all of them.

### connection wrong code · area 44 · 25% · 01-01, R7, C1

The EBDK sense feed is coded 277V, but the riser gives no voltage for it, only 'normal power source'. The 120V panels it serves suggest the code should be checked.

- **Riser:** Under R7: '4-WIRE 20A MAX. SENSE FEED TO ENGINEER SPECIFIED NORMAL POWER SOURCE (NOT BY ETC)'.
- **Proposed (none):** Confirm the voltage of the EBDK sense feed with the electrical engineer before keeping 277V.

### connection wrong code · area 66 · 25% · C1, C9, R1

The riser gives the UFMP4 feed as 120-277V, normal/emergency (specify), and does not state a voltage for the load side. Both runs were edited to 277V, which the riser does not confirm.

- **Riser:** R1 feed note: '(UP TO 5 ANY COMBINATION) 1Ø, 2 WIRE+GND 120-277V ... NORMAL/EMERGENCY FEED (SPECIFY)'. The load arrow just says 'TO LOAD'.
- **Plan:** The circuit text near 01-13 on tile 1 (e.g. 'AB01b,1-bg H1SB2-18', 'AB01a E,1-bg INV-1SA-1-8') does not settle the voltage at this scale.
- **Proposed (none):** Confirm the actual feed voltage(s) and number of circuits for the UFMP4 from the electrical drawings before keeping 277V on C1/C9.

## Level 02 — 57 findings

### wrong symbol · area 55 · 85% · 02-28, R1, R6

02-28 is tied to R1, but the plan tags it B11, which falls in R6's B9-B13 range. Swapping it with 02-34 leaves R1 with 3 units (B5, B6, B8) and R6 with 5 units (B9-B13).

- **Riser:** R6 is labelled 'B9-B13 ... QTY: 05'. R1 is labelled 'B5-B6,B8'.
- **Plan:** Tile 10: the UFMP8 at 02-28 is tagged B11. It is on the DMX run between B10 (02-26) and B12 (02-30).
- **Proposed (tie device to symbol):** Tie 02-28 (B11) to R6.

### wrong symbol · area 54 · 80% · 02-22, R1, R4

02-22 is tied to R1, but R1 is the UFMP8 tagged B3 and the plan tags the panel at 02-22 as B4, which is R4.

- **Riser:** R1 box reads 'B3 FOUNDRY UFMP8'; R4 box reads 'B4 FOUNDRY UFMP8'.
- **Plan:** Tile 4: the panel at 02-22 in Chase B.P250.21 has the tag 'B4' above it, with 'UF…' beside it.
- **Proposed (tie device to symbol):** Re-tie 02-22 to R4 (B4).

### wrong symbol · area 54 · 80% · 02-32, R4, R1

02-32 is tied to R4 (B4), but the plan tags the panel at 02-32 as B3, which is R1.

- **Riser:** R1 box reads 'B3 FOUNDRY UFMP8'; R4 box reads 'B4'.
- **Plan:** Tile 3: the panel at 02-32 in Chase B.P250.02 has the tag 'B3' printed above it.
- **Proposed (tie device to symbol):** Re-tie 02-32 to R1 (B3).

### wrong symbol · area 55 · 80% · 02-34, R6, R1

02-34 is tied to R6 (B9-B13), but the plan tags it B6, which belongs to R1 (B5-B6,B8).

- **Riser:** R1 is labelled 'B5-B6,B8 FOUNDRY UFMP8 QTY: 03'. R6 is labelled 'B9-B13 FOUNDRY UFMP8 QTY: 05'.
- **Plan:** Tile 3: the UFMP8 at 02-34, in Chase B.P250.07, is tagged B6. It sits between 02-35 (B5) and 02-33 (UFMP4 B7) on the same vertical DMX run.
- **Proposed (tie device to symbol):** Tie 02-34 (B6) to R1.

### wrong symbol · area 63 · 80% · 02-38, 02-39, R1, R2

The two Echo panel pins are swapped. 02-38 (data: ERP48-FT-481P, H2SA-RP1, R1) sits on the plan box printed ERP24-FT241P. 02-39 (data: ERP24-FT-241P, H2SA-RP2, R2) sits on the box printed ERP48-FT481P.

- **Riser:** R1 = H2SA-RP1 ECHO ERP-FT-481P (48 relays); R2 = H2SA-RP2 ECHO ERP-FT-241P (24 relays).
- **Plan:** Tile 2, ELEC. RM B.P250.28: 02-38 is on the upper box labelled 'ERP24-FT 241P' (4 pt). 02-39 is on the lower box labelled 'ERP48 481' (6 pt), with ERP24 26 pt away.
- **Proposed (other):** Swap the plan positions of 02-38 and 02-39: put 02-38 (H2SA-RP1, ERP48) on the ERP48-FT481P box and 02-39 (H2SA-RP2, ERP24) on the ERP24-FT241P box. The ties and connections can then stay as they are.

### connection extra · area 55 · 75% · C10, 02-34, 02-27

C10 links 02-34 (B6, Chase B.P250.07) to 02-27 (B9, Chase B.P250.16). No such DMX run is drawn, and they belong to different riser groups, each fed separately from area 54.

- **Riser:** R1 and R6 each have their own X line from area 54. No X line joins R1 and R6.
- **Plan:** No DMX path between the two chases. 02-27 is fed from 'TO EL3.255'.
- **Proposed (remove connection):** Remove C10.

### connection wrong end · area 55 · 70% · C7, 02-26, 02-30, 02-28

C7 skips B11. On the plan, the DMX run goes from 02-26 (B10) to 02-28 (B11) and then on to 02-30 (B12).

- **Riser:** R6 groups B9-B13.
- **Plan:** Tile 10: DMX goes from 02-26 up-right to 02-28, then right. Tile 11: DMX enters at 02-30, then goes to 02-29.
- **Proposed (move connection end):** Move C7's 02-30 end to 02-28.

### connection missing · area 55 · 70% · 02-28, 02-30

There is no X link from 02-28 (B11) to 02-30 (B12), although the plan draws the DMX run between them.

- **Riser:** R6 groups B9-B13.
- **Plan:** Tiles 10 and 11: a DMX run from 02-28 continues to 02-30 in Passage B.P200.22.
- **Proposed (add connection):** Add an X connection from 02-28 to 02-30.

### connection missing · area 63 · 70% · R2, 02-39

The riser draws a 0-10V control run from H2SA-RP2 to fixtures, the same as for H2SA-RP1. It was not read as a line, and 02-39 has no 0-10V connection.

- **Riser:** Next to R2 there is an arrow to the note '(2) #16 AWG STRANDED WIRES PER CHANNEL TO 0-10V CONTROL (NOT BY ETC)'. R2 also lists 1 - ERP-FT-LVD.
- **Proposed (add connection):** Add a 0-10V connection from 02-39 H2SA-RP2 to [Fixtures].

### symbol not read · area 44 · 65% · R15

The NET/AC PLUG-IN station drawn beside the P-TS18-V2 was not read as a symbol. Its 120V feed was also not read, and it has no device, although the plan prints an ECPB NET/AC there.

- **Riser:** Right of R15: box 'NET/AC PLUG-IN' (B.P250.40) with outlets, a '1Ø, 2 WIRE + GND 120V, 50/60 Hz, 20A MAX' feed and the N bubble to the network.
- **Plan:** Tile 1: 'ECPB NET/AC' symbol just right of 02-13 and 02-14, with no blue dot.
- **Proposed (other):** Add a symbol and device for the ECPB NET/AC plug-in next to 02-13, with its 120V feed, and route the P-TS18 network run through it.

### symbol misread · area 64 · 65% · R1, 02-24

The UFMP4 symbol carries the name B14 on the riser, but it was read with no name.

- **Riser:** 'B14' is printed above 'FOUNDRY UFMP4' inside R1.
- **Plan:** Tile 3: a 'B14' tag is printed at 02-24.
- **Proposed (other):** Set the name of R1 / device 02-24 to B14.

### wrong symbol · area 44 · 60% · 02-43, R9, R12

02-43 is tied to R9 (H2NA-RP1, ERP48-FT-481P), but its pin sits on the panel the plan labels ERP24-FT 241P. It looks like the 24-relay panel, which is H2NA-RP2 (R12).

- **Riser:** R9 = H2NA-RP1 ECHO ERP-FT-481P (48 relays); R12 = H2NA-RP2 ECHO ERP-FT-241P (24 relays).
- **Plan:** In tile 1 the dot 02-43 is directly under the tag 'ERP24-FT…241P'. The data agrees: nearest print is ERP24-FT241P at 3 pt, while ERP48-FT481P is 18 pt away.
- **Proposed (tie device to symbol):** Re-tie 02-43 to R12 (H2NA-RP2, ERP24-FT-241P) and give it that model and name, after confirming on site which box is the 24-relay panel.

### wrong symbol · area 44 · 60% · 02-44, R12, R9

02-44 is tied to R12 (H2NA-RP2, ERP24-FT-241P), but its pin sits on the panel the plan labels ERP48-F…481P. It looks like H2NA-RP1 (R9); this is the other half of the swap with 02-43.

- **Riser:** R9 = H2NA-RP1 ERP-FT-481P; R12 = H2NA-RP2 ERP-FT-241P.
- **Plan:** In tile 1 the dot 02-44 is directly under the tag 'ERP48-F…481P'. The data agrees: nearest print is ERP48-FT481P at 6 pt, while ERP24-FT241P is 26 pt away.
- **Proposed (tie device to symbol):** Re-tie 02-44 to R9 (H2NA-RP1, ERP48-FT-481P). Its connections then follow: the EBDK P link C57 belongs to the ERP24, i.e. 02-43.

### connection missing · area 44 · 60% · 02-13, R15, 02-42

The riser draws a network run from the P-TS18-V2 (R15) to the nearest ETC network connection, and the software proposed R15 → 02-42 rack. No N connection exists for 02-13.

- **Riser:** R15 PARADIGM P-TS18-V2 goes through the NET/AC PLUG-IN, then an 'N' bubble, then 'TO N… NETW… CONN'.
- **Plan:** In tile 1 the ECPB NET/AC beside 02-13 has an orange 'N-N-N' line running right toward the grey rack 02-42.
- **Proposed (add connection):** Add an N connection from 02-13 P-TS18 (via its NET/AC plug-in) to the 02-42 equipment rack.

### connection wrong end · area 55 · 60% · C58, 02-28, 02-35, R1

C58 is the riser's X line from R1 to the area 54 UFMP8, but it starts at 02-28 (B11, an R6 unit). On the plan, R1's chain enters at 02-35 (B5).

- **Riser:** An X line runs from the left (area 54) into R1 (B5-B6,B8).
- **Plan:** Tile 2/3: the DMX run comes up into the chase at 02-35 (B5) from the area 54 UFMP8 (B3, in chase B.P250.02 on tile 4).
- **Proposed (move connection end):** Move C58's start from 02-28 to 02-35. Also check that 02-22 is the area 54 UFMP8 tagged B3.

### connection wrong end · area 55 · 60% · C67, 02-34, 02-27, R6

C67 is the riser's X line from R6 to the area 54 UFMP8, but it starts at 02-34 (B6, an R1 unit). On the plan, R6's chain enters at 02-27 (B9).

- **Riser:** An X line runs from the left (area 54) into R6 (B9-B13).
- **Plan:** Tile 10: DMX arrives from 'TO EL3.255' at 02-27 (B9). Tile 9 shows the area 54 UFMP8 B4 feeding that run.
- **Proposed (move connection end):** Move C67's start from 02-34 to 02-27. Also check that 02-32 is the area 54 UFMP8 tagged B4.

### connection wrong end · area 55 · 60% · C4, 02-31, 02-35, 02-34

C4 links 02-31 (B8, Elev RM) directly to 02-35 (B5). On the plan, B5 daisy-chains to B6 (02-34) in the same chase.

- **Riser:** R1 groups B5-B6,B8 as one symbol.
- **Plan:** Tile 3: a short vertical DMX run joins 02-35 to 02-34 in Chase B.P250.07. 02-31 is reached by a long run from 02-33, not from 02-35.
- **Proposed (move connection end):** Move C4's 02-31 end to 02-34, so C4 becomes 02-35 to 02-34.

### symbol misread · area 55 · 60% · R1, R2, R6

The riser prints panel names (R1 'B5-B6,B8', R2 'B7', R6 'B9-B13'), but the software read the names as null. These names are what tells the grouped UFMP units apart.

- **Riser:** Labels 'B5-B6,B8', 'B7' and 'B9-B13' are printed above the model text in each box.
- **Plan:** Plan tags B5 through B13 are printed at each UFMP device.
- **Proposed (other):** Record the names B5-B6,B8 on R1, B7 on R2 and B9-B13 on R6, and name each UFMP device by its plan tag.

### connection wrong end · area 64 · 60% · 02-24, R1, C46

The riser draws the UFMP4's X (DMX) input from DIN8 Area 63. C46 instead ends on '02-25 Equipment rack'.

- **Riser:** An X line enters FOUNDRY UFMP4 B14 from the left of the cell. The riser line read for it is R1 → 'DIN8 Area 63'.
- **Plan:** Tile 3: a DMX line leaves 02-24 to the left and runs to 'TO EL3.263'. Tile 2: a DIN8 ENCLOSURE in ELEC. RM B.P250.28 has a DMX line to 'TO EL3.264'. Neither leads to an equipment rack.
- **Proposed (move connection end):** Re-point C46 from 02-25 Equipment rack to the DIN8 enclosure of Area 63 (DIN8 Area 63), as the riser draws.

### connection wrong end · area 55 · 55% · C65, 02-35, 02-34, 02-33, R1, R2

C65 (the riser's R1 to R2 line) starts at 02-35. On the plan, the UFMP4 (02-33, B7) is fed by the next unit up, 02-34 (B6).

- **Riser:** An X line runs from R1 to R2 (B7 UFMP4).
- **Plan:** Tile 3: the DMX run continues down the chase from 02-34 to 02-33.
- **Proposed (move connection end):** Move C65's start from 02-35 to 02-34.

### connection wrong end · area 55 · 55% · C3, 02-28, 02-31, 02-33

C3 joins 02-28 (B11) to 02-31 (B8). On the plan, B8 is fed by a long DMX run from the UFMP4 02-33 (B7), not from B11. The riser draws no X line out of R2, so a person should confirm this B7-to-B8 order.

- **Riser:** R2 shows only an incoming X line. B8 is drawn inside the R1 group.
- **Plan:** Tiles 3, 5 and 6: a DMX run leaves 02-33, crosses the corridor area and ends at 02-31 in Elev RM B.P200.37. 02-28's DMX goes to B10 and B12 only.
- **Proposed (move connection end):** Move C3's start from 02-28 to 02-33, so C3 becomes 02-33 to 02-31.

### connection wrong end · area 44 · 50% · C50, C81, 02-17, R7

Both C50 and C81 are 277V from 02-17 to [277v Power]. The riser draws one 277V feed into the UFMP4 and a separate 'TO LOAD' output, so one of these should go to the load, not the power source.

- **Riser:** R7 FOUNDRY UFMP4 has a feed arrow from below ('UP TO 5 ANY COMBINATION… 120-277V') and a 'TO LOAD' arrow at the top.
- **Proposed (move connection end):** Change C81's far end from [277v Power] to the load/fixtures ('TO LOAD').

### connection missing · area 65 · 50% · R3, 02-52

The riser notes a 0-10V control run from H2SB1-RP1 to the fixtures, but no such line was read and no connection exists. Only the 120V feed and the 120V load circuits are present.

- **Riser:** Beside R3, a leader from the TO LOAD CKTS arrow reads "(2) #16 AWG STRANDED WIRES PER CHANNEL TO 0-10V CONTROL (NOT BY ETC)"; the panel text lists "2 - ERP-FT LVD".
- **Plan:** Tiles 2 and 3 show many 0-10V runs and NORMAL/EMERGENCY 0-10V tags around the B.P200.07 panel area.
- **Proposed (add connection):** Add a 0-10V connection from 02-52 H2SB1-RP1 to [Fixtures] for the LVD channel control, if the 0-10V wiring is part of the survey scope.

### connection extra · area 44 · 45% · C2, C3, C4, C5, C8, C9, C11, C13, C17, C18, C19

There are 11 manual X connections from each DEBC-6 to [F59 Fixtures], but the riser draws no DMX output from the DEBC-6 symbols. The only fixture DMX it draws is the rack's 'UP TO 46 DMX OUTPUTS TO F59 FIXTURES' (C44).

- **Riser:** R16 and R17 DEBC-6 show only the X feed from the rack, the P link to the EBDK and the power feed. The X line to F59 fixtures leaves the rack on its right side.
- **Plan:** The plan's x-x lines run between the DEBC-6 boxes and the rack / 'UP TO 46 DMX OUTPUTS' label, so they may be pass-through outputs, but this is not shown as separate runs.
- **Proposed (none):** A person must decide whether the DEBC-to-F59 runs are wanted in addition to C44, or should be removed as not drawn on the riser.

### connection missing · area 56 · 45% · R1, 02-S5, 02-S41, 02-S44, 02-S6

The riser draws a U line from the PI1002 group (R1) to 'TO P-NSPS-DIN CONCOURSE LVL - AREA 66'. The software read no line for it and no connection exists. The host sits in another area (66), so the per-area Unison rule may not create this run.

- **Riser:** R1 PARADIGM PI1002 QTY: 04 has a U bubble running right to the text 'TO P-NSPS-DIN CONCOURSE LVL - AREA 66'; riser_lines contains no entry for R1.
- **Plan:** Tile 3 shows a UNISON line from the stations at 02-S6/02-S44 to the box 'TO P-NSPS-DIN CONCOURSE LVL - AREA 66'. A UNISON line also runs down from 02-S5/02-S41 in tile 2.
- **Proposed (none):** Confirm that the Unison rule ties the Area 56 PI1002 stations to P-NSPS-DIN in Area 66. If it does not, add a U connection from the station chain to that P-NSPS-DIN.

### plan vs riser · area 63 · 45% · 02-36, R4

The riser model is SNB16F (with MM fiber kit), but the plan tag at 02-36 reads SNB16FP. The plan may call for a different (P) variant.

- **Riser:** R4: 'SNB16F 16-PORT SIMPLE NET BOX', 'MM FIBER KIT'.
- **Plan:** Tile 2: the tag above 02-36 reads 'SNB16FP' (12 pt).
- **Proposed (none):** Confirm whether the net box is SNB16F or SNB16FP and set the model to match.

### connection extra · area 43 · 40% · C2, C3, C4, C5, C8, C9, C11, C13, C17, C18, C19, 02-01, 02-02, 02-03, 02-04, 02-05, 02-06, 02-07, 02-08, 02-09, 02-10, 02-15

Eleven manual X connections run from each DEBC-6 to [F59 Fixtures], but no riser line was read for them. On the plan, the F59 label's DMX line appears to come from the rack, not from the DEBC panels.

- **Riser:** R1 and R2 each show only three things: one line leaving the top-right and running off the crop toward the rack, a P line to its EBDK, and the 277V feed below. No line or label to F59 fixtures is visible in the crop, and the software read no such riser line.
- **Plan:** The box 'UP TO 46 DMX OUTPUTS TO F59 FIXTURES' has its own X line running right to the equipment rack. A separate X line from the rack drops down to the DEBC groups, and no X line leaves the DEBC groups toward the F59 label.
- **Proposed (none):** Check the full riser for a DMX output line from DEBC-6 to F59 fixtures. If none is drawn, remove C2, C3, C4, C5, C8, C9, C11, C13, C17, C18 and C19 and treat the F59 DMX outputs as coming from the rack.

### plan vs riser · area 44 · 40% · 02-17, R7

The plan has a red revision cloud around the UFMP4 location (02-17), and the text inside reads 'MSC…', which does not match UFMP4.

- **Riser:** R7 B1 FOUNDRY UFMP4, QTY 01.
- **Plan:** Tile 1: red cloud at the 'B1' device beside 02-17, with 'MSC' visible inside and DMX lines leaving it.
- **Proposed (none):** Confirm the latest revision of the B1 device at 02-17 (UFMP4 vs. another unit) before the survey.

### plan vs riser · area 46 · 40% · 02-47, R3

The plan prints the box at 02-47 as SNB16FP, but the riser symbol and the device record say SNB16F (with an MM fiber kit). The model suffix differs.

- **Riser:** R3 reads 'SNB16F 16-PORT SIMPLE NET BOX / MM FIBER KIT'.
- **Plan:** Tile 2, El. Rm B.P200.01: the tag beside 02-47 reads 'SNB16FP'.
- **Proposed (none):** Confirm whether the box is an SNB16F or an SNB16FP and set the model to match the ordered part.

### plan vs riser · area 54 · 40% · R3

The plan prints a P-DOC-C-SR in the F43 room above 02-D63, on the same Unison run, with no placed device. The riser count of 3 is already used by 02-D35, 02-D36 and 02-D63.

- **Riser:** R3 shows 'PARADIGM P-DOC-C-SR' with QTY: 03.
- **Plan:** Tile 2: a 'P-DOC C-SR' sensor at about the F43,2-iq / H2NB1-2 fixture, left of the matchline, with a Unison line running down to the Area 54 sensors.
- **Proposed (none):** Decide whether this sensor belongs to Area 54. If it does, the riser quantity is short by one and a device must be placed.

### symbol not read · area 63 · 40% · 

At the top of riser crop 1 there is an unboxed symbol with no model text read. It is a rounded rectangle with a hatched glass panel, like a touchscreen, captioned 'B.P250.40'. It may be a station drawn in this cell, such as the P-TS-18 the plan shows next to the DEBC-6s, or it may belong to area 44.

- **Riser:** Crop 1, top right: rounded box with hatched inner screen, caption 'B.P250.40', partly cut off at the crop edge.
- **Plan:** Plan tile 1 shows a P-TS-18 next to the DEBC-6 group near ELEC. RM B.P250.40.
- **Proposed (none):** Check the full riser to see whether this symbol belongs to area 63. If it does, add it as a symbol and place it.

### other · area 63 · 40% · C46, C63, 02-25, R5

In C46 and C63, device 02-25 is named 'Equipment rack', but 02-25 is the DIN8 enclosure tied to R5.

- **Riser:** R5: 'DIN8 WALL-MOUNTED 14 x 8 ENCLOSURE, 1 - RSN-DMX4-DIN', with an N line to R4.
- **Plan:** Tile 2: 02-25 sits on 'DIN8 ENCLOSURE'.
- **Proposed (none):** Check the device type of 02-25 so these connections show it as DIN8, not Equipment rack.

### other · area 64 · 40% · R5, R6, 02-01, 02-02, 02-03, 02-04, 02-05, 02-06, 02-07, 02-08, 02-09, 02-10, 02-15

The two DEBC-6 symbols are not inside the CONCOURSE LVL - AREA 64 riser cell, and their riser lines come from Area 44 gear. It is doubtful that these 11 units belong to area 64 rather than area 44.

- **Riser:** R5 (QTY 05) and R6 (QTY 06) are on a separate crop below the B.P250.40 elevation. The software marked both has_cell false. Their P and X lines come from the EBDK and Equipment Rack 35U of Area 44.
- **Plan:** Tile 1: the DEBCs sit by ELEC. RM B.P250.40, beside the 'NETWORK RUNS TO L4 PARKING AREA 44' note. This is far from the area 64 devices on tile 3.
- **Proposed (none):** Confirm which area cell the DEBC-6 groups R5/R6 belong to, and move the devices to that area if it is not 64.

### other · area 65 · 40% · R8, R9, 02-01, 02-02, 02-03, 02-04, 02-05, 02-06, 02-07, 02-08, 02-09, 02-10, 02-15

The two DEBC-6 groups may not belong to Area 65. Both symbols lie outside the cell and are fed from Area 44 gear, and the placed units sit among Area 44 equipment far from the rest of this area.

- **Riser:** R8 (QTY 05) and R9 (QTY 06) are on a separate riser column beside B.P250.40 EBDKs, outside the AREA 65 cell (has_cell false). Their P and X lines come from the Area 44 EBDK and Equipment Rack 35U.
- **Plan:** Tile 1 places the DEBC-6 units in B.P250.40/38, next to labels "NETWORK RUNS TO L4 PARKING AREA 44" and "UNISON RUN TO … AREA 54". All other Area 65 devices are in the B.P200.xx rooms on tiles 2–3.
- **Proposed (none):** Decide whether the DEBC-6 groups and their connections should be surveyed under Area 44 instead of Area 65. Their ties and counts (6 upper units on 02-12, 5 lower units on 02-11) are otherwise consistent.

### plan vs riser · area 44 · 35% · 02-40, R11

The plan tags the net box 'SNB16FP', while the riser reads 'SNB16F 16-PORT SIMPLE NET BOX, MM FIBER KIT'.

- **Riser:** R11 text 'SNB16F 16-PORT SIMPLE NET BOX / MM FIBER KIT'.
- **Plan:** Tile 1: tag 'SNB16FP' above 02-40.
- **Proposed (none):** Confirm the exact SNB16F variant to be installed.

### plan vs riser · area 44 · 35% · 02-14, C69, R6

The plan marks the M-TS8 to rack run as NG (network + ground), but the riser bubble is N.

- **Riser:** R6 MOSAIC M-TS8 to rack, with an 'N' bubble.
- **Plan:** Tile 1: 'NG - NG' line from the M-TS8 at 02-14 toward the rack.
- **Proposed (none):** Decide whether C69 should be N (riser) or NG (plan).

### other · area 44 · 35% · R8, 02-42

The 35U rack is read as a single unit, but the riser lists separate equipment inside it that will need checking in the survey: P-CCS server, two Unison ERn4-RM units (each 2 P-ACP + 2 ERn-BM), a Mosaic MSCX-50, three RSN 8-port gateways, two Cisco C1300-28P switches and a UPS.

- **Riser:** Inside R8: P-CCS CENTRAL CONTROL SERVER, 2× UNISON ERn4-RM, MOSAIC MSCX-50-VCC, 3× RSN 8-PORT TERM GATEWAY (DUAL), 2× CISCO C1300-28P, UPS.
- **Proposed (none):** Decide whether the rack contents should be listed as sub-items of 02-42 for the survey.

### connection extra · area 45 · 35% · C2, C3, C4, C5, C8, C9, C11, C13, C17, C18, C19, R7, R8

Eleven manual X connections run from each DEBC-6 to [F59 Fixtures], but no riser line was read for them. In the riser crop each DEBC-6 shows only one line, leaving its top right, and that line runs off the crop edge. It cannot be confirmed from the riser that this line is a fixture output rather than the X feed from the rack.

- **Riser:** R7 and R8 each show one line rising from the top right of the DEBC-6 and running right off the crop at the top, plus the P line to the EBDK. No line labelled to F59 fixtures is visible.
- **Plan:** Tile 1: the note 'UP TO 46 DMX OUTPUTS TO F59 FIXTURES' has an x-x-x line that runs down into the upper DEBC-6 group (02-01/02/08). A second x line from the note runs to the rack.
- **Proposed (none):** Check the full riser sheet for where the DEBC-6 output line goes. If it ends at the F59 fixtures, keep C2–C19 as they are. Otherwise remove the DEBC-to-[F59 Fixtures] connections.

### connection extra · area 54 · 35% · C2, C3, C4, C5, C8, C9, C11, C13, C17, C18, C19, R5, R6

Each of the 11 DEBC-6 units has a manual X connection to [F59 Fixtures], but the riser draws no DMX output from the DEBC-6 symbols to fixtures. These connections are supported only by the plan note.

- **Riser:** R5 and R6 show only the P line to the EBDK, an upward line toward the rack, and the power feed. No output to a load or fixtures is drawn.
- **Plan:** Tile 1 has the note 'UP TO 46 DMX OUTPUTS TO F59 FIXTURES', with X runs from the DEBC cluster.
- **Proposed (none):** Confirm whether the DEBC-6 → F59 fixture DMX runs should be kept, since they come from the plan note and not from the riser.

### plan vs riser · area 54 · 35% · R2, 02-S17

A second PI1002 is printed in Janitor CL B.P250.04 next to 02-D63, with no placed device. The riser shows only one PI1002 in this area, and it is already tied to 02-S17.

- **Riser:** R2 shows 'PARADIGM PI1002' with QTY: 01.
- **Plan:** Tiles 2 and 3: 'PI1002' is printed at the Janitor CL B.P250.04 wall just left of the matchline. The data also lists PI1002 at 45 pt from 02-D63.
- **Proposed (none):** Check whether the PI1002 in Janitor CL B.P250.04 belongs to Area 54 or to the neighbouring area.

### other · area 63 · 35% · C43, C61, 01-30

The riser's two N lines from 'DIN28 Area 63 (Level 01)' were resolved to '01-30 Equipment rack (Level 01)'. It is unclear whether 01-30 is the DIN28 enclosure.

- **Riser:** Riser lines: N from DIN28 Area 63 (Level 01) to R4, drawn twice.
- **Proposed (none):** Confirm that 01-30 is the DIN28 Area 63 enclosure on Level 01. If it is not, move the far ends of C43 and C61 to the DIN28 device.

### unreadable · area 64 · 35% · R5, R6, C2, C3, C4, C5, C8, C9, C11, C13, C17, C18, C19

The DEBC riser crop is cut off at its right edge, so the DMX outputs to F59 fixtures (connections to [F59 Fixtures]) cannot be confirmed on the riser.

- **Riser:** A second line leaves the top right of each DEBC-6 and runs off the right edge of the crop. Where it goes and what it is coded are not visible.
- **Plan:** Tile 1: X lines run from the DEBCs to the note 'UP TO 46 DMX OUTPUTS TO F59 FIXTURES'.
- **Proposed (none):** Check the full riser to confirm the DEBC-6 X outputs to F59 fixtures.

### other · area 65 · 35% · R1, R2, R3, R4, R5, R6, R7

The riser cell title does not match the cell name in the data. The title prints CHECKPOINT LVL while the data names the cell CONCOURSE LVL - AREA 65.

- **Riser:** The title above R1/R2 reads "CHECKPOINT LVL - AREA 65". A cut-off label at the left edge reads "…SPS-DIN …URSE LVL …65".
- **Proposed (none):** Confirm whether the cell is Checkpoint or Concourse level Area 65, and correct the cell name if needed.

### plan vs riser · area 65 · 35% · 02-S8, 02-S47, 02-S48, R4

Three PI1002 keypads stacked within 23 pt of each other sit inside a revision cloud tagged RFI 1497. The plan may have changed their count or location since the riser was drawn.

- **Riser:** R4 PI1002 shows QTY 06, which is exactly met only if all three stacked units are counted.
- **Plan:** Tile 3, United FX/Tech Ops Rm B.P200.14: red revision cloud with delta 11 and "RFI 1497" around the PI labels at 02-S8/02-S47/02-S48 and the "2-bn" tag.
- **Proposed (none):** Check RFI 1497 to confirm three PI1002 at this location, rather than fewer or a gang, before keeping all three units.

### wrong model · area 66 · 35% · 02-50, R2

The plan tag at the net box reads SNB16FP, but the riser and the device data say SNB16F. Someone should confirm whether this is the same product or a different variant.

- **Riser:** R2 reads "SNB16F 16-PORT SIMPLE NET BOX" with "MM FIBER KIT".
- **Plan:** Tile 3: the grey tag at 02-50 reads "SNB16FP". The area-44 box on tile 1 is also tagged SNB16FP.
- **Proposed (none):** Confirm with the spec whether the box is an SNB16F (riser) or an SNB16FP (plan tag) and set the model to match.

### other · area 44 · 30% · C43, C53, C71, C80, 02-18

These connections name their end as '02-18 Equipment rack', but 02-18 is the DIN8 wall-mounted enclosure (R5). The end device is right; the label is misleading.

- **Riser:** R5 = 'DIN8 WALL-MOUNTED 14 x 8 ENCLOSURE, 1 - RSN-DMX4-DIN'.
- **Plan:** Tile 1: 02-18 sits on 'DIN8 ENCLOSURE'.
- **Proposed (none):** Check that the connection end labels for 02-18 read DIN8, not Equipment rack.

### plan vs riser · area 45 · 30% · 02-D10, R3

The P-DOC-C-LR sensor 02-D10 sits on the edge of a revision cloud tagged RFI 1923. Its location or its scope may have changed from what the riser shows.

- **Riser:** R3 shows P-DOC-C-LR with QTY 01.
- **Plan:** Tile 3: a red revision cloud around AS01 E,st3 / Stair 3 B.P200.ST3, marked delta 11 RFI 1923, touches the P-DOC tag at 02-D10.
- **Proposed (none):** Confirm against RFI 1923 that the P-DOC-C-LR at Stair 3 is still required and in this location.

### plan vs riser · area 45 · 30% · 02-S4, 02-S40, R4

The two PI1002 stations 02-S4 and 02-S40 are stacked 9 pt apart inside a revision cloud tagged RFI 1497. The riser count of 4 is met, but the cloud suggests this pair may have been added or changed.

- **Riser:** R4 shows PARADIGM PI1002 with QTY 04.
- **Plan:** Tile 4: two stacked 'PI10..' tags at the BHS City-Sort door sit inside a red cloud, with delta 11 RFI 1497 printed nearby.
- **Proposed (none):** Confirm per RFI 1497 that two PI1002 stations belong at the BHS City-Sort door. If only one does, flag the extra unit against the R4 count.

### connection extra · area 46 · 30% · C2, C3, C4, C5, C8, C9, C11, C13, C17, C18, C19, R4, R5

Each DEBC-6 has a manual DMX connection out to [F59 Fixtures], but the riser crop draws no output line from either DEBC-6 symbol. The plan does show these runs, so they are probably right, but they rest on the plan alone.

- **Riser:** In R4 and R5 the only lines on the DEBC-6 are the line out of the top right to the long horizontal run, the P link to the EBDK and the power feed below. No fixture output is drawn.
- **Plan:** Tile 1: note 'UP TO 46 DMX OUTPUTS TO F59 FIXTURES' with X-X lines running to the DEBC-6 groups.
- **Proposed (none):** Keep the F59 DMX output connections as plan-based, or confirm them against a riser detail that shows the DEBC outputs.

### other · area 46 · 30% · C45, C62

The riser has two N lines into R3, both labelled 'DIN8 Area 56'. They were tied to two different Level 05 racks (05-02 and 05-06). By contrast, the two 'DIN28 Area 46' lines both go to 01-26. If Area 56 has only one DIN8 rack, one of these ends is on the wrong device.

- **Riser:** Data lists two riser lines from 'DIN8 Area 56' to R3. Their source is outside this crop and cannot be checked here.
- **Proposed (none):** Check on Level 05 whether 05-02 and 05-06 are both DIN8 racks of Area 56. If only one is, move the other connection's end to it.

### other · area 54 · 30% · C41, C50, 02-18

The riser line for the DMX feed of both UFMP8 panels goes to 'DIN8 Area 44', but connections C41 and C50 end on 02-18, which is labelled 'Equipment rack'. Either 02-18 is the DIN8 enclosure with a wrong model, or the end is on the wrong device.

- **Riser:** The riser lines for R1 and R4 read X to 'DIN8 Area 44'.
- **Plan:** Tile 1: a 'DIN8 ENCLOSURE' is printed in ELEC RM, with DMX runs going down to 'TO EL3.254'.
- **Proposed (none):** Check that 02-18 is the DIN8 enclosure. If it is not, move the ends of C41 and C50 to the DIN8 device.

### connection extra · area 56 · 30% · C2, C3, C4, C5, C8, C9, C11, C13, C17, C18, C19

Each DEBC-6 has an X connection to [F59 Fixtures], but this riser cell does not draw any DMX output from R2 or R3. These connections are supported only by the plan.

- **Riser:** R2 and R3 show only the line up to the rack (X), the P bubble to the EBDK, and the 1Ø normal/emergency feed. No F59 fixture output is drawn.
- **Plan:** Tile 1 shows X lines from the DEBC-6 rows to the note 'UP TO 46 DMX OUTPUTS TO F59 FIXTURES'.
- **Proposed (none):** Keep these connections only if the F59 fixture outputs are wanted from the plan note. The riser does not draw them, so a person should confirm.

### connection wrong code · area 63 · 30% · C48, 02-23, R3

The EBDK sense feed was edited to 277V, but the riser gives no voltage. The normal source it senses here feeds 120V Echo panels, so 120V may be the right code.

- **Riser:** R3: '4-WIRE 20A MAX. SENSE FEED TO ENGINEER SPECIFIED NORMAL POWER SOURCE (NOT BY ETC)'. The R1 and R2 feeds are '20A 120V. FEED CIRCUITS'.
- **Proposed (none):** Confirm the sense feed voltage with the electrical drawings and set the code of C48 to match.

### unreadable · area 65 · 30% · 02-S10, R4

The pin for 02-S10 falls on the "TO P-NSPS-DIN CONCOURSE LVL - AREA 66" label box. No keypad symbol is visible there, so the device cannot be confirmed on the plan.

- **Plan:** Tile 3: the 02-S10 dot sits on the "TO" text of the white label box in HAS Breakroom. A Unison line runs from it toward 02-S9, but the PI1002 symbol is hidden.
- **Proposed (none):** Verify on site or on the original sheet that a PI1002 exists at 02-S10's location under the label box.

### plan vs riser · area 66 · 30% · 02-49, 02-50, 02-51, R1, R5

The electrical room B.P200.04 is inside a large revision cloud covering the NSPS kit, the net box and the ERP. Electrical leaders labelled H2SB2-RP and H2SB2 point to a separate element on the east wall, so the relay panel's final position may differ from where 02-51 is placed.

- **Riser:** R1 is H2SB2-RP1, ECHO ERP-FT-241P, located in ELEC. RM B.P200.04.
- **Plan:** Tile 3: a red revision cloud surrounds 02-49 (P-NSPS-D-KIT), 02-50 and 02-51 (ERP...241P tag). Leaders "H2SB2-RP" / "H2SB2" point to a black rectangle on the east wall of the same room.
- **Proposed (none):** Check the clouded revision in B.P200.04 and confirm whether H2SB2-RP1 sits at the ERP tag (current pin) or on the east wall where the H2SB2-RP leader points.

### other · area 66 · 30% · C46, C58, 01-28, R2

Two identical N connections run from 01-28 to 02-50, from two riser lines both read as "DIN28 Area 66". The far end is off this crop, so I can't confirm the riser really draws two runs to that rack rather than one being misread.

- **Riser:** Several N lines leave the SNB16F to the right and down off the crop; their far-end labels are not visible here.
- **Plan:** Tile 2: "NETWORK RUNS TO L1 TICKETING AREA 66" (plural) has NET lines heading to the room.
- **Proposed (none):** On the level 01 area 66 riser, confirm that DIN28 really takes two network runs from this SNB16F; if only one, remove C58.

### plan vs riser · area 45 · 20% · 02-45, R6

The plan tag at 02-45 reads 'P-NSPS-D-KIT', while the riser calls the unit 'P-NSPS-DIN W/ENCLOSURE'. These are probably the same product, but the ordering variant should be confirmed.

- **Riser:** R6 label: 'PARADIGM P-NSPS-DIN W/ENCLOSURE'.
- **Plan:** Tile 4: the grey tag 'P-NSPS-D-KIT' sits at 02-45 in EL. RM. B.P200.39.
- **Proposed (none):** Confirm whether the plan's D-KIT and the riser's DIN with enclosure are the same part, and set the model accordingly.

## Level 04 — 40 findings

### symbol misread · area 64 · 90% · R2

The sensor symbol R2 was read as P-DOC-C-SR, but the riser prints the low-range model P-DOC-C-LR.

- **Riser:** Label above the round sensor graphic in R2 reads 'PARADIGM P-DOC-C- LR', with 'QTY: 01' below.
- **Plan:** The plan tag near Stair 1 at the bottom right of the overview also reads 'P-DOC C-LR'.
- **Proposed (other):** Correct the model of riser symbol R2 from P-DOC-C-SR to P-DOC-C-LR.

### symbol misread · area 66 · 80% · R1, 04-05

The riser names the UFMP8 'D4', but the symbol and the device both have no name.

- **Riser:** 'D4' is printed above 'FOUNDRY UFMP8' inside the R1 panel outline.
- **Plan:** The tag 'D4' is printed above the UFMP8 label at 04-05 near the Mech Shaft.
- **Proposed (other):** Set the name of R1 and of device 04-05 to D4.

### symbol without device · area 64 · 75% · R2

The riser draws one P-DOC-C-LR sensor (QTY 01) wired by Unison to the P-NSPS-DIN, but no device is placed or tied to R2.

- **Riser:** R2 is a P-DOC-C-LR, QTY 01, joined by a 'U' line to the P-NSPS-DIN enclosure (R3).
- **Plan:** The plan shows a dark 'P-DOC C-LR' tag at the bottom right of the overview, in Stair 1 (B.P500.ST1), with no blue dot. Unison runs on the plan lead diagonally from the P-NSPS-D-KIT (04-08) toward it.
- **Proposed (other):** Place a P-DOC-C-LR device at the 'P-DOC C-LR' tag in Stair 1 B.P500.ST1 and tie it to R2. Its Unison run to 04-08 follows from the rule. First confirm that the stair falls within area 64.

### other · area 44 · 60% · 04-D1, R2

The sensor's room is recorded as HAS IDF B.P500.03, but its dot sits in Stair 4.

- **Plan:** The blue dot 04-D1 with the 'P-DOC-C…' tag is inside the green stair area labelled 'STAIR 4 B.P500.ST4', not in the 'HAS IDF B.P500.03' room further down.
- **Proposed (other):** Change the room of 04-D1 to STAIR 4 B.P500.ST4 (or move the pin if it was meant to be in HAS IDF).

### symbol misread · area 45 · 60% · R2, 04-02

The DIN8 enclosure symbol contains a module that was not read: 1 - RSN-DMX4-DIN.

- **Riser:** Inside the R2 enclosure box the riser prints '1 - RSN-DMX4-DIN'.
- **Plan:** 04-02 is labelled only DIN8 / ENCLOSURE.
- **Proposed (other):** Add the RSN-DMX4-DIN module (qty 1) to the DIN8 enclosure 04-02 / symbol R2 contents.

### connection missing · area 53 · 60% · R1, 04-D2

The riser draws a Unison line from the P-LS to a label pointing to the P-NSPS-DIN in Area 46. The software did not read this line, and there is no connection for it. Because the host sits in another area (46), not in area 53, the per-area rule may not create this run.

- **Riser:** The R1 circle has a short line with a 'U' cable tag going right, ending at the text 'TO P-NSPS-DIN PARKING L4 LVL - AREA 46'. riser_lines is empty.
- **Plan:** A dashed 'UNISON' line leaves the P-LS diamond at 04-D2 and runs to the right, off the overview.
- **Proposed (add connection):** Add a U (Unison) connection from 04-D2 to the P-NSPS-DIN host in Area 46, unless the area-host rule already creates the run to that panel across areas.

### other · area 54 · 60% · R1, 04-S1, 04-S2

The riser crop used for this area is titled for Level 5, but the data and the devices are Level 04 (riser_cell 'PARKING L4 LVL - AREA 54'). Either the wrong riser cell was cropped or the cell name in the data is wrong.

- **Riser:** The cell header reads 'PARKING L5 LVL - AREA 54'. The U line goes 'TO P-NSPS-DIN PARKING L4 LVL - AREA 46', which points to a host on another level.
- **Plan:** The devices are numbered 04-S1 and 04-S2 on the Level 04 plan, with PI1002 printed at both pins.
- **Proposed (none):** Confirm which riser cell belongs to Level 04 Area 54. If this L5 cell is not it, re-crop the L4 Area 54 cell and re-check the ties of 04-S1 and 04-S2.

### several units · area 55 · 60% · R1, 04-S6, 04-S10

The riser gives PI1002 a quantity of 4, but only two devices (04-S6, 04-S10) are tied to R1. Two station units have no placed device.

- **Riser:** Under the PARADIGM PI1002 symbol it reads 'QTY: 04'.
- **Plan:** One PI1002 is in B.P500.11 (04-S6) and one in B.P500.17 (04-S10). No other PI1002 pins are visible in the tiles.
- **Proposed (none):** Locate the two remaining PI1002 stations of area 55 on the plan, possibly in rooms east of the tiles shown, and place them tied to R1; or confirm that the quantity is wrong.

### plan vs riser · area 45 · 55% · 04-11, 04-03, 04-D3

Three devices have the wrong room recorded. 04-11 and 04-03 sit inside EL. RM. B.P500.08, not BOH B.P500.10 or BOH B.P500.09. 04-D3 sits in STAIR 3 B.P500.ST3, not MECH RM B.P500.05.

- **Plan:** In tile 2, the 04-11 and 04-03 dots lie within the EL. RM. B.P500.08 boundary. In tile 1, 04-D3 is inside STAIR 3 B.P500.ST3.
- **Proposed (other):** Set the room of 04-11 and 04-03 to B.P500.08, and of 04-D3 to B.P500.ST3.

### plan vs riser · area 46 · 55% · riser cell, R1, R2, R3, R4

The riser crop's cell title reads level L5, but the data files this cell and its devices under level 04 ("PARKING L4 LVL - AREA 46"). Either the cell was taken from the wrong level's riser or the cell name in the data is wrong.

- **Riser:** Cell heading printed "PARKING L5 LVL - AREA 46".
- **Plan:** The plan's section marker reads BP-EL5.001. The plan's labels to other areas mention L4 parking areas 55/56.
- **Proposed (other):** Confirm whether this area is level 04 or level 05. Re-file the riser cell or the devices on the correct level.

### several units · area 55 · 55% · R2, 04-D4, 04-S10

The riser gives P-DOC-C-SR a quantity of 2, but only 04-D4 is placed. No sensor is placed in B.P500.17 next to station 04-S10.

- **Riser:** Under the PARADIGM P-DOC-C-SR symbol it reads 'QTY: 02'. The sensor is drawn chained by a U line to the PI1002.
- **Plan:** Tile 1 shows a P-DOC-C-SR (04-D4) beside 04-S6 in B.P500.11. Tile 2 shows no sensor symbol in B.P500.17 near 04-S10.
- **Proposed (none):** Find the second P-DOC-C-SR of area 55 on the plan and place it tied to R2, or confirm that only one sensor is installed.

### other · area 66 · 55% · 04-D9

04-D9 is recorded in room 'UA IDF B.P500.19', but its dot sits inside Stair 7.

- **Plan:** The 'P-DOC C-LR' tag at 04-D9 lies within the room labelled 'STAIR 7 B.P550.ST7', east of the UA IDF wall.
- **Proposed (other):** Correct 04-D9's room to Stair 7 B.P550.ST7, or check the pin position.

### plan vs riser · area 44 · 50% · R1, 04-10

The relay panel's size is inconsistent. The riser body prints a 12-relay ERP-FT-121P, but the plan and the recorded model say ERP24 (24 relays).

- **Riser:** R1 reads 'ECHO ERP-FT-121P' with '12 x 20 SINGLE POLE RELAYS, 1 - ERP-FT-LVD'. The feed note below it says '(24) 20A 120V. FEED CIRCUITS'.
- **Plan:** The tag at 04-10 prints 'ERP24-FT 12…' (ERP24-FT121P).
- **Proposed (none):** Confirm with the engineer whether H4NB2-RP1 is a 12- or 24-relay Echo panel (riser body says 12 x 20A, plan and feed note say 24). Also confirm the ERP-FT-LVD 0-10V option is recorded, then set the model to match.

### other · area 45 · 50% · R1, R2, R3, R4, R5

The riser crop's title reads PARKING L5 LVL - AREA 45, but the data's riser cell and the plan are Level 04 (PARKING L4 LVL - AREA 45). The symbols may have been read from the wrong level's cell.

- **Riser:** The cell heading is printed 'PARKING L5 LVL - AREA 45'. The PI1002 run is labelled 'TO P-NSPS-DIN PARKING L4 LVL - AREA 44'.
- **Plan:** The plan is Level 04 area 45 (rooms B.P500.xx). Its equipment matches the symbols: UFMP8, DIN8, ERP24, P-DOC, 3×PI1002.
- **Proposed (none):** Confirm on the riser sheet whether the L4 area 45 cell is a separate cell or whether this L5 cell is the one that belongs to level 04; re-read the symbols from the correct cell if needed.

### other · area 46 · 50% · 04-D5

04-D5 is recorded in room UA IDF B.P500.14, but on the plan it sits inside Stair 8.

- **Plan:** The P-DOC-C-LR pin 04-D5 is drawn within the room labelled "STAIR 8 B.P500.ST8", east of the UA IDF.
- **Proposed (other):** Correct 04-D5's room to STAIR 8 B.P500.ST8.

### connection missing · area 54 · 50% · R1, 04-S1, 04-S2

The riser draws a Unison (U) line from the PI1002 group to the off-area label P-NSPS-DIN in PARKING L4 LVL - AREA 46. It was not read: riser_lines and connections are both empty. Because the host sits in another area, the per-area rule may not create this run.

- **Riser:** There is a line from the right side of the R1 symbol through a 'U' tag to the text 'TO P-NSPS-DIN PARKING L4 LVL - AREA 46'.
- **Plan:** A blue UNISON run links 04-S1 and 04-S2 and continues east from 04-S2 out of the view.
- **Proposed (add connection):** Add a U connection from the PI1002 group (via 04-S2, the end the plan run leaves from) to P-NSPS-DIN in Parking L4 Area 46, unless the host rule already generates it.

### other · area 55 · 50% · R1, R2

The riser crop's cell title reads PARKING L5 LVL - AREA 55, but the data names the cell PARKING L4 LVL - AREA 55 and the devices are on level 04. The symbols may have been read from the wrong level's cell.

- **Riser:** The heading of the crop reads 'PARKING L5 LVL - AREA 55'. The outgoing line is labelled 'TO P-NSPS-DIN PARKING L4 LVL - AREA 46'.
- **Plan:** Devices 04-D4, 04-S6 and 04-S10 are placed on the level 04 plan.
- **Proposed (none):** Confirm whether the L4 riser has its own AREA 55 cell. If it does, re-read the symbols from that cell; if L5 is correct, check the level assignment.

### other · area 65 · 50% · R1, R2, R3, R4, R5

The riser cell is titled 'PARKING L5 LVL - AREA 65', but the data names the cell 'PARKING L4 LVL - AREA 65' and the level as 04. Someone should confirm this is the right riser cell for the level 04 plan.

- **Riser:** The cell heading prints 'PARKING L5 LVL - AREA 65'. R4's Unison run is labelled 'TO P-NSPS-DIN PARKING L4 LVL - AREA 64'.
- **Plan:** The plan rooms are numbered B.P500.xx (B.P500.22–26, B.P500.ST2).
- **Proposed (none):** Confirm whether this area belongs to the L5 riser cell or the L4 one, and correct the level or cell assignment if it is wrong.

### symbol misread · area 45 · 45% · R3, 04-11

The ERP symbol also lists 1 - ERP-FT-LVD (the 0-10V option), which was not read. Its relay count is also unclear: the body says '12 x 20 SINGLE POLE RELAYS', while the feed note says (24) circuits and the model is ERP24.

- **Riser:** Inside R3: 'ECHO ERP-FT-121P', '12 x 20 SINGLE POLE RELAYS', '1 - ERP-FT-LVD'. Below it: '(24) 20A 120V. FEED CIRCUITS'.
- **Plan:** The plan prints 'ERP24-FT121P' at 04-11.
- **Proposed (none):** Confirm the panel size (12 vs 24 relays) and record the ERP-FT-LVD 0-10V option on 04-11.

### connection wrong code · area 46 · 45% · 04-04, R1, C4, C5

The UFMP4's feed and load connections are coded 277V only. The plan shows both 120V EM and 277V NM circuits (each with 0-10V) leaving the UFMP4. The riser itself leaves the voltage open (120-277V, normal/emergency, specify).

- **Riser:** The feed note under R1 reads "120-277V ... NORMAL/EMERGENCY FEED (SPECIFY)". The load line is labelled only "TO LOAD".
- **Plan:** Circuits leaving the UFMP4 (04-04) are labelled "EM • 120V • 0-10V" (running right toward Stair 8) and "277V • NM • 0-10V" (running left and down).
- **Proposed (none):** Decide whether 04-04 needs separate 120V emergency and 277V normal feed/load connections, rather than 277V only.

### plan vs riser · area 56 · 45% · R1, R2

The riser cell used for level 04 / area 56 is titled "PARKING L5 LVL - AREA 56", but the data names the cell "PARKING L4 LVL - AREA 56". The symbols may have been taken from the L5 cell rather than an L4 cell. Counts and models match the placed devices either way, but a person should confirm this is the correct cell for level 04.

- **Riser:** Cell heading reads "PARKING L5 LVL - AREA 56". The off-cell label reads "TO P-NSPS-DIN PARKING L4 LVL - AREA 46".
- **Plan:** All devices are level 04 IDs (04-D6, 04-D7, 04-S8, 04-S9, 04-S11, 04-S12) on the L4 plan.
- **Proposed (none):** Confirm whether the riser has a separate "PARKING L4 LVL - AREA 56" cell. If it does, re-tie the level 04 devices to that cell's symbols. If the L5 cell is meant to cover L4 too, leave as is.

### symbol misread · area 65 · 45% · R1, 04-07

R1 was read only as the DIN8 enclosure. The riser lists the module inside it, '1 - RSN-DMX4-DIN', and that module is not captured on the symbol or the device.

- **Riser:** Inside the R1 enclosure box: '1 - RSN-DMX4-DIN'. The X line enters from the UFMP4 and the N line leaves to the right.
- **Plan:** The plan prints only 'DIN8 ENCLOSURE' at 04-07.
- **Proposed (other):** Record the RSN-DMX4-DIN module (qty 1) as the content of the DIN8 enclosure at 04-07.

### plan vs riser · area 65 · 45% · 04-12, R3

04-12 is recorded in room 'HAS IDF B.P500.25', but the riser places H4SB1-RP1 in 'ELEC. RM B.P500.24'. On the plan the pin sits on the EL. RM side of the wall, next to the H4SB1 / H4SB1-RP labels.

- **Riser:** R3 panel prints 'ELEC. RM B.P500.24'.
- **Plan:** In tile 2 the ERP24 symbol straddles the HAS IDF / EL. RM wall, and the pin is just inside EL. RM B.P500.24.
- **Proposed (other):** Set the room of 04-12 to EL. RM B.P500.24, as the riser states.

### plan vs riser · area 66 · 45% · 04-05, R1, C4

The riser allows normal and emergency feeds at 120–277V, and the plan shows both a 120V EM run and a 277V NM run at D4. Only a 277V feed (C4) is recorded.

- **Riser:** The feed note under R1 reads '(UP TO 9 ANY COMBINATION) ... 120-277V ... NORMAL/EMERGENCY FEED (SPECIFY)'.
- **Plan:** Lines tagged '120V - EM' and '277V - NM' (with 0-10V runs) converge on the D4 / UFMP8 at 04-05.
- **Proposed (add connection):** Confirm the emergency feed. If it is used, add a 120V feed to 04-05 next to the 277V normal feed.

### connection wrong code · area 65 · 40% · 04-06, R2, C3, C6

The UFMP4 feed and load runs are coded 277V only. The riser calls for a normal/emergency 120-277V feed, and the plan shows EM 120V runs from the UFMP4 as well as NM 277V. The emergency 120V circuits may be missing.

- **Riser:** Under R2: '(UP TO 5 ANY COMBINATION) 1Ø, 2 WIRE+GND 120-277V ... NORMAL/EMERGENCY FEED (SPECIFY)'.
- **Plan:** Runs labelled '0-10V • EM • 120V' and 'NM • 277V • 0-10V' leave the UFMP4 (04-06) toward the EMERGENCY and NORMAL 0-10V boxes in B.P500.22 and B.P500.23.
- **Proposed (none):** Decide whether to add 120V (emergency) feed and load connections for 04-06 next to the 277V ones.

### plan vs riser · area 65 · 40% · 04-D10

04-D10 is recorded in 'ELE Machine Room B.P500.26', but its pin sits in Stair 2 (B.P500.ST2) on the plan.

- **Plan:** In tile 1 the P-DOC-C-LR symbol and pin are inside the STAIR 2 B.P500.ST2 room, west of the ELE MACHINE ROOM wall.
- **Proposed (other):** Set the room of 04-D10 to STAIR 2 B.P500.ST2.

### connection wrong end · area 66 · 40% · C2, 04-05, 04-07

The riser runs the X (DMX) line from R1 to 'DIN8 Area 65', but C2 ends on 04-07, which is labelled 'Equipment rack'. It is not certain that 04-07 is that DIN8.

- **Riser:** An X capsule on R1's left side leads off the cell to the left, toward Area 65. The data's riser line target is 'DIN8 Area 65'.
- **Plan:** The DMX line from D4 runs up and left to the 'TO EL3.565' label.
- **Proposed (none):** Check whether 04-07 is the DIN8 in Area 65. If it is not, move C2's far end to the DIN8 device of Area 65.

### connection wrong code · area 45 · 35% · C4, 04-03, R1

The riser does not give a voltage for the UFMP8 feed; it says normal/emergency to be specified. On the plan, 277V NM and 120V EM runs both reach the UFMP8, so a single 277V feed may be incomplete.

- **Riser:** The feed note under R1 reads '120-277V 50/60Hz ... NORMAL/EMERGENCY FEED (SPECIFY)'.
- **Plan:** Two runs are drawn near D1/UF 04-03 and leave toward the southeast: one labelled 'NM 277V 0-10V' and one labelled 'EM 120V 0-10V'.
- **Proposed (none):** Check whether 04-03 also needs a 120V emergency feed in addition to the 277V normal feed.

### wrong model · area 46 · 35% · 04-14, R4

The plan prints "P-NSPS-D-KIT" at 04-14 while the device model is P-NSPS-D. The riser specifies the DIN supply "W/ENCLOSURE", which corresponds to the kit.

- **Riser:** R4 text reads "PARADIGM P-NSPS-DIN W/ENCLOSURE".
- **Plan:** The tag at 04-14 reads "P-NSPS-D-KIT".
- **Proposed (set model):** Consider setting 04-14's model to P-NSPS-D-KIT, the enclosed version, to match the plan and the riser's 'W/ENCLOSURE'.

### other · area 66 · 35% · 04-D8

04-D8 is recorded in 'Shaft Coordinate Device Mounting B.P500.14', but its pin appears to sit outside the Mech Shaft.

- **Plan:** The P-DOC tag and sensor at 04-D8 are west of the MECH SHAFT B.P500.14 outline, near 'AB01a E,4-bb INV-4SA-3'.
- **Proposed (other):** Verify 04-D8's room assignment.

### unreadable · area 44 · 30% · 04-10, 04-01

A small green symbol sits between the ERP24 and P-NSPS-D-KIT tags, and the CAT 5e run from 'TO SNB16 CONCOURSE' lands on it. It has no blue pin. At overview scale I cannot tell whether it is part of the relay panel or a separate device.

- **Riser:** The riser draws only R1 and R3 with N lines in this room.
- **Plan:** An orange 'CAT 5e' line ends at a green rectangle near (548,995) in the overview. Pin 04-10 is on the ERP24 tag just above it.
- **Proposed (none):** Check on a closer plan view whether the green symbol at the panel is the H4NB2-RP1 network point or a separate device needing its own pin.

### unreadable · area 45 · 30% · R2, C5

A second line leaves R2 to the right at the RSN-DMX4-DIN row and runs off the crop without a visible code. I cannot confirm from the crop that it is the X link to the UFMP4 in area 46.

- **Riser:** An unlabelled line runs right from the DIN8 enclosure at the top row; the N line is drawn separately below it.
- **Plan:** A DMX run from the 04-02/04-03 area goes east, labelled 'TO EL3.546'.
- **Proposed (none):** Follow this line on the full riser to confirm code X and its far end (UFMP4, area 46).

### other · area 45 · 30% · 04-02, C3, C5, C6

The connections name 04-02 'Equipment rack', but the device and riser symbol are a DIN8 wall-mounted enclosure.

- **Riser:** R2 reads 'DIN8 WALL-MOUNTED 14 x 8 ENCLOSURE'.
- **Plan:** 04-02 is printed DIN8 / ENCLOSURE.
- **Proposed (other):** Relabel 04-02 in the connections as the DIN8 enclosure rather than 'Equipment rack'.

### connection wrong end · area 46 · 30% · 04-04, R1, C2

The riser's DMX line from R1 goes to "DIN8 Area 45". C2 ends on 04-02, which is described only as "Equipment rack". It cannot be confirmed that this device is the Area 45 DIN8.

- **Riser:** The X line from R1 leaves the cell to the left. The data reads its far end as DIN8 Area 45.
- **Plan:** A purple DMX run leaves 04-04 downward. Its destination is outside the overview.
- **Proposed (none):** Verify that 04-02 is the Area 45 DIN8. If not, move C2's far end to the DIN8 device.

### symbol misread · area 46 · 30% · R2, R4

The models read for R2 and R4 are correct, but their boxes are offset. R4's box covers the PI1002 and only the label strip of the P-NSPS enclosure. R2's box straddles the P-DOC sensor and the PI1002.

- **Riser:** The R4 box spans from the PI1002 label to the right of the "P-NSPS-DIN W/ENCLOSURE" text and leaves most of the enclosure body outside. The R2 box begins at the middle of the sensor circle.
- **Proposed (none):** No data change needed. Only the symbol box geometry is off; check it if boxes are used for line attachment.

### plan vs riser · area 64 · 30% · R1, 04-09

The riser prints the panel as 'ECHO ERP-FT-121P' with 12 single-pole relays and no size suffix, while the data and the plan use ERP24-FT-121P. The panel size is therefore not stated on the riser.

- **Riser:** R1 reads 'H4SB2-RP1 / ECHO ERP-FT-121P / 12 x 20 SINGLE POLE RELAYS / 1 - ERP-FT-LVD'. The feed note says '(24) 20A 120V. FEED CIRCUITS'.
- **Plan:** The plan tag at 04-09 reads 'ERP24-FT121P'.
- **Proposed (none):** Confirm the panel size (ERP24 enclosure with 12 relays, plus the ERP-FT-LVD option) with the submittal. Keep ERP24-FT-121P if confirmed.

### wrong model · area 66 · 30% · 04-13, R4

The plan prints P-NSPS-D-KIT and the riser says P-NSPS-DIN W/ENCLOSURE, but the model is recorded as P-NSPS-D. The kit (with enclosure) may be the intended part.

- **Riser:** R4 reads 'PARADIGM P-NSPS-DIN W/ENCLOSURE'.
- **Plan:** 'P-NSPS-D-KIT' is printed at 04-13 in the Electrical Closet.
- **Proposed (set model):** Confirm whether the order model should be P-NSPS-D-KIT, the version with enclosure, and update it if so.

### other · area 66 · 30% · R2, R3, R4

The boxes for R2 and R3 are shifted against the drawn symbols, and R4 covers only the text. R2 covers the right edge of the NSPS and the LR sensor, and R3 covers half of the LR sensor and the SR sensor. The models read are still correct.

- **Riser:** The R2 box starts on the NSPS enclosure, the R3 box starts mid-LR circle, and the R4 box spans only the 'P-NSPS-DIN W/ENCLOSURE' label.
- **Proposed (none):** No data change is needed. The boxes are only offset.

### plan vs riser · area 66 · 30% · riser cell

The riser cell is titled 'PARKING L5 LVL - AREA 66', while the data gives it as 'PARKING LVL - AREA 66' on level 04. Check that this cell belongs to level 04.

- **Riser:** The title reads 'PARKING L5 LVL - AREA 66'.
- **Plan:** The X line's target cell is 'PARKING L4 LVL - AREA 65' on level 04.
- **Proposed (none):** Confirm that the L5 parking cell maps to level 04.

### symbol without device · area 66 · 20% · plan 'OS' symbol

An 'OS' circle in the Electrical Closet has no device and no riser symbol. It may be an occupancy sensor, or a symbol from another trade.

- **Riser:** The riser shows no sensor in this cell other than the two P-DOC units.
- **Plan:** A circled 'OS' sits below 04-13 in Electrical Closet B.P500.20.
- **Proposed (none):** Check whether the OS symbol is ETC scope.

## Level 05 — 18 findings

### wrong symbol · area 56 · 85% · 05-07, R2, R3

05-07 is in UPS Room B.P700.06 but is tied to R3 (HN5B-RP1). The riser places HN5B-RP1 in B.P700.08 and HN5A-RP1 in B.P700.06, so 05-07 should be HN5A-RP1 (R2).

- **Riser:** The R2 panel (HN5A-RP1) prints 'UPS ROOM B.P700.06' at its bottom. The R3 panel (HN5B-RP1) prints 'UPS ROOM B.P700.08'.
- **Plan:** 05-07 sits in UPS Room B.P700.06 (tile 1), among fixtures tagged H5NA-8 / INV-5NA-2, i.e. the 'A' side.
- **Proposed (tie device to symbol):** Re-tie 05-07 to R2 and rename it HN5A-RP1.

### wrong symbol · area 56 · 85% · 05-08, R3, R2

05-08 is in UPS Room B.P700.08 but is tied to R2 (HN5A-RP1). The riser places HN5B-RP1 (R3) in B.P700.08.

- **Riser:** The R3 panel (HN5B-RP1) prints 'UPS ROOM B.P700.08'.
- **Plan:** 05-08 sits in UPS Room B.P700.08 (tile 3), with fixtures tagged H5SA-8 / INV-5SA-2.
- **Proposed (tie device to symbol):** Re-tie 05-08 to R3 and rename it HN5B-RP1.

### wrong symbol · area 56 · 80% · 05-05, R6, R7

05-05 is the EBDK beside the B.P700.06 panel, but it is tied to R7, the EBDK the riser draws on HN5B-RP1. It should be R6, which the riser draws feeding HN5A-RP1.

- **Riser:** R6 EBDK is drawn with a P line to the HN5A-RP1 panel (UPS ROOM B.P700.06). R7 is drawn with a P line to HN5B-RP1 (B.P700.08).
- **Plan:** 05-05 sits next to 05-07 in UPS Room B.P700.06 (tile 1).
- **Proposed (tie device to symbol):** Re-tie 05-05 to R6. The physical P connection C16 to 05-07 stays as is.

### wrong symbol · area 56 · 80% · 05-03, R7, R6

05-03 is the EBDK beside the B.P700.08 panel, but it is tied to R6 (the HN5A-RP1 EBDK). It should be R7.

- **Riser:** R7 EBDK has a P line to HN5B-RP1, which prints 'UPS ROOM B.P700.08'.
- **Plan:** 05-03 sits next to 05-08 in UPS Room B.P700.08 (tile 3).
- **Proposed (tie device to symbol):** Re-tie 05-03 to R7. The physical P connection C12 to 05-08 stays as is.

### other · area 54 · 70% · 05-D3, 05-D4

Both devices carry the room 'Elevator Machine Room B.P700.14', but on the plan they sit in the green parking zone south of shafts PE.10–PE.12, not inside the elevator machine room.

- **Plan:** Tile 2: 05-D3 and 05-D4 lie inside the green zone below the PE.10/11/12 shafts. The 'ELEVATOR MACHINE ROOM B.P700.14' tag is in the red hatched area above the shafts.
- **Proposed (other):** Clear the elevator machine room attribution on 05-D3 and 05-D4 and set the room to the parking zone they actually sit in.

### connection missing · area 46 · 60% · 05-D6, 05-S2, R2, R1

The riser draws a U (Unison) cable from the P-DOC-C-LR sensor to the PI1002 station. The software read no riser lines, and no connection exists between the two devices.

- **Riser:** Between the P-DOC-C-LR circle and the PI1002 box there is a line with a 'U' cable tag.
- **Plan:** A UNISON run is drawn on the plan from the PI1002 at 05-S2 up through Stair 8 to the sensor 05-D6.
- **Proposed (add connection):** Add a U connection between sensor 05-D6 and station 05-S2, as drawn on the riser.

### connection missing · area 54 · 60% · R2, R1, 05-D1, 05-D2, 05-D3, 05-D4

The riser draws a U line from the P-DOC-C-LR sensor to the P-LS sensor, but riser_lines and connections are both empty. The sensor-to-sensor link in each of the two pairs is therefore missing.

- **Riser:** A short line with a 'U' oval joins the P-DOC-C-LR circle (QTY: 02) to the P-LS circle (QTY: 02).
- **Plan:** The plan Unison run starts at the 05-D1/05-D2 pair at the top, runs down through the elevator machine room to the 05-D4/05-D3 pair, then runs east. Each P-DOC/P-LS pair sits side by side.
- **Proposed (add connection):** Add a U connection from 05-D1 to 05-D2, and likewise from 05-D4 to 05-D3. These are the riser's P-DOC-C-LR to P-LS link, repeated for each of the 2 units.

### other · area 66 · 60% · 05-D5

05-D5 is recorded in Switchgear Control RM B.P700.11, but on the plan it sits in Stair 7.

- **Plan:** The blue dot for 05-D5 is on the stair run under the 'STAIR 7' label (room tag partly covered, '...ST7'), east of the switchgear room wall.
- **Proposed (other):** Change the room of 05-D5 to Stair 7 (ST7).

### symbol not read · area 54 · 55% · R1

The riser draws a second U line from the P-LS to the label 'TO P-NSPS-DIN PARKING L4 LVL - AREA 46'. The software did not read it, and no run off the area exists. The host is on another level and area, so the area-host rule may not cover it.

- **Riser:** From the right side of the P-LS circle, a line with a 'U' oval ends at the text 'TO P-NSPS-DIN PARKING L4 LVL - AREA 46'.
- **Plan:** From the lower pair (05-D3/05-D4), a UNISON-labelled run leaves east past the right edge of tile 2.
- **Proposed (add connection):** Confirm the area-host rule does not already create this run. If it does not, add a U connection from the last P-LS (05-D3, which is where the plan run leaves east) to the P-NSPS-DIN in Parking L4 Area 46.

### other · area 46 · 50% · 05-D6

The sensor's recorded room is Switchgear Control RM B.P700.03, but on the plan it sits in Stair 8 (B.P600.ST8).

- **Plan:** The P-DOC-C-LR tag and the 05-D6 dot are over the 'STAIR 8 B.P600.ST8' label, outside the hatched switchgear room.
- **Proposed (other):** Correct the room of 05-D6 to Stair 8 B.P600.ST8.

### connection wrong code · area 56 · 50% · 05-04, 05-01, R4, R9, C5, C6, C7, C19

The UFMP4 feed and load connections are all coded 277V (edited), but the riser allows any 120-277V normal/emergency mix. The plan shows both an EM 120V run and an NM 277V run at each UFMP4, so a single 277V code is doubtful.

- **Riser:** Under R4/R9: '(UP TO 5 ANY COMBINATION) 1Ø, 2 WIRE+GND 120-277V ... NORMAL/EMERGENCY FEED (SPECIFY)'.
- **Plan:** At 05-04 (tile 2) and 05-01 (tile 4), red lines are labelled 'EM · 120V · 0-10V' to an EMERGENCY 0-10V box and 'NM · 277V · 0-10V' to a NORMAL 0-10V box.
- **Proposed (none):** Confirm the feed voltages per UFMP4 circuit. Consider adding 120V emergency feed/load connections alongside the 277V normal ones.

### other · area 66 · 50% · 05-S1

05-S1 is recorded in Switchgear Control RM B.P700.11, but on the plan it sits in the green circulation area by the door, near the '5-ah' tag, north of the switchgear room.

- **Plan:** The PI1002 tag and dot for 05-S1 are above the switchgear room's north wall, in the green-shaded zone next to the AX-1 exit sign and the '5-ah' label.
- **Proposed (other):** Check the room of 05-S1 on the plan. It appears to be in the circulation/vestibule area by the door, not inside Switchgear Control RM B.P700.11.

### connection missing · area 46 · 45% · 05-S2, R1

The riser draws a U cable from the PI1002 to the label 'TO P-NSPS-DIN PARKING L4 LVL - AREA 44'. That host is in another level and area, so the area-host rule may not create this run, and no connection was read.

- **Riser:** To the right of the PI1002 there is a line with a 'U' tag ending at the text 'TO P-NSPS-DIN PARKING L4 LVL - AREA 44'.
- **Plan:** A UNISON run leaves the area toward the right side of the plan.
- **Proposed (add connection):** Unless the rule already makes it, add a U connection from 05-S2 to the P-NSPS-DIN on L4 area 44.

### other · area 66 · 40% · R1, R2, 05-S1, 05-D5

The software read no riser lines. The riser draws a U line from the sensor (R2) to the PI1002 (R1) and a U line from the PI1002 to the label 'TO P-NSPS-DIN PARKING L4 LVL - AREA 66', so this area's Unison chain ends at a power supply on another level. The connection rule may not send these devices' Unison run to that L4 P-NSPS-DIN; a person should confirm where it lands.

- **Riser:** Two U-coded ovals: one between the P-DOC-C-LR circle and the PI1002 box, one from the PI1002 to the text 'TO P-NSPS-DIN PARKING L4 LVL - AREA 66'.
- **Plan:** A dashed UNISON line runs from the left into 05-S1 and continues diagonally down to 05-D5 in Stair 7, which matches the drawn chain.
- **Proposed (none):** Check that the rule-made Unison run for 05-S1 and 05-D5 goes to the P-NSPS-DIN of Parking L4 Area 66, as the riser label says, and not to a host on L5.

### other · area 46 · 35% · 05-S2

The station's recorded room is Switchgear Control RM, but it appears to sit in the corridor or vestibule just outside that room, beside the door.

- **Plan:** The PI1002 at 05-S2 is in the green area at the bottom-left corner of the switchgear room, outside the red hatch.
- **Proposed (other):** Check the room of 05-S2; it appears to be in the corridor outside the switchgear room.

### plan vs riser · area 46 · 30% · R1

The plan shows a second PI1002 tag with a station symbol (switch leg 5-ae) and no placed device. It is below the heavy dashed boundary line, so it probably belongs to the neighbouring area, but this should be confirmed. The riser shows QTY 01 for this cell.

- **Riser:** PARADIGM PI1002 is marked QTY: 01.
- **Plan:** There is a 'PI1002' tag with a station symbol and '5-ae' near 'AB01c E,5-ae INV-5NA-2', below the dashed line, with no blue dot.
- **Proposed (none):** Confirm that the lower PI1002 belongs to an adjacent area and is placed there; if it belongs to area 46, the riser quantity disagrees with the plan.

### plan vs riser · area 54 · 30% · 

A revision cloud with a delta-2 tag encloses an 'OP' circle symbol in the elevator machine room, right beside the Unison run. It is unclear whether this is a lighting-control device the riser omits or a non-ETC item.

- **Riser:** The riser cell shows only the P-DOC-C-LR and P-LS groups.
- **Plan:** Overview and tile 1/2: a red revision cloud with delta '2' surrounds a circle labelled 'OP' at the centre of the elevator machine room. No device is placed there.
- **Proposed (none):** Check what the 'OP' symbol in the revision-2 cloud is. If it is a lighting-control device, place it and get it on the riser.

### connection wrong code · area 56 · 30% · R6, R7, C2, C10

The EBDK sense feeds are coded 277V (edited), but the riser does not state a voltage. The ERP panels they serve are on 120V feeds, so 277V is not supported by the drawing.

- **Riser:** R6/R7: '4-WIRE 20A MAX. SENSE FEED TO ENGINEER SPECIFIED NORMAL POWER SOURCE (NOT BY ETC)', with no voltage. The panels show '(48) 20A 120V. FEED CIRCUITS'.
- **Proposed (none):** Confirm the sense feed voltage for the EBDKs with the engineer before keeping 277V on C2/C10.
