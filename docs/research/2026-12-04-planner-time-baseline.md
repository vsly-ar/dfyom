# Planner time of the committed goldens: baseline before arcs (A0)

Status: draft (measurement report, 2026-12-04; A7 and its follow-up 2026-12-05) · Task: slice A0 of [proposal-arcs.md](../plans/proposal-arcs.md#slices-priority-order) (hardening [DF220](../plans/archive/log-2026-12.md#df220)) · Model: [grbl.md § Motion timing](../architecture/grbl.md#motion-timing) · Estimate: [plan-v0.1.md § Toolpath data model](../modes/plan-v0.1.md#toolpath-data-model), F14 in [v0.4-llm-first.md](../plans/v0.4-llm-first.md)

## Result

- **The virtual machine needs 8.1 % more time than the export's estimate over all 70 programs** (21 517 s against 19 906 s). Per program the gap is 0.8–102 %, median 16 %. About 1 point of it is rapids the estimate cannot time (see Method); acceleration itself adds 0.4–99.5 %, median 7.7 %.
- **Sharp corners drive it.** The 21 programs with ≥ 100 XY corners lose a median 27 % to acceleration; the 38 with fewer than 10 lose 5 %. Long straight programs (heatsink fins, `line-cut-off`, `exit-criteria-bracket`) stay within 3 %.
- **Worst:** `pattern-triangles-flip` 99.5 % (188 corners in 58 s), `pattern-honeycomb-roughing` 66.6 % (811), `hex-recess-m5` 42.9 % (106), `pattern-grille-keepout` 62.7 %, `pattern-honeycomb-lid` 59.4 %.
- **For A1** (rounded roughing rings, done when planner time drops ≥ 15 % on `pocket-roughing` and `pattern-honeycomb-roughing`): `pattern-honeycomb-roughing` has 126.2 s of acceleration overhead in 315.8 s (40 % of its time), so 15 % is within reach. `pocket-roughing` has 29.0 s in 134.4 s (22 %): a 15 % drop (20 s) must remove about 70 % of it, and not all of its 189 corners are on roughing rings (finishing walls keep theirs, AQ1). Check that target against this table before A1 starts.
- **F14** (the black-box test's estimate 9–16 % under the virtual run) is in line: the exit-criteria programs here read 1.6–34 % (the enclosure and llm-first ones 6–27 %). The figures differ because the machine differs (below).
- **Corner counts** match the proposal's earlier count within a few per program (`pattern-honeycomb-roughing` 811 both; `exit-criteria-enclosure-3-top` 509 vs 503, `exit-criteria-bracket` 394 vs 385, `pocket-roughing` 189 vs 184): this count also takes arcs' end tangents, so a line meeting an arc at an angle counts.

## Method

- **Harness** (test-only): [`src/core/post/grbl/planner-time.fixture.ts`](../../src/core/post/grbl/planner-time.fixture.ts). `plannerTime(lines, machine)` streams the program with `GrblSender` through the virtual machine (`streamProgram`: `VirtualClock`, no homing, continuing at once at every tool change and `M0`) and returns its `RunSummary.seconds` (operator waits left out, dwells in). The machine's `$110–$112`, `$120–$122`, `$11` and `$12` come from the `Machine` (`machineSettings`), so the planner's trapezoids, junction-deviation corners, 15-block look-ahead and `$12` arc chords all apply.
- **Estimate:** `flatTime(lines, machine)` replays the export's `estimatedSeconds` formula (`programStats`, export.ts) over the same text with the virtual machine's parser: feeds at F, rapids at the slowest axis' max rate, dwells. The test checks it against the real export on the geometry test part: within 0.1 % (`planner-time.test.ts`).
- **Skipped rapids:** the export does not time a rapid from an unknown position: at the program start and after each DFYOM tool change until the first X/Y rapid, and `G53` moves to the machine top. The virtual machine runs them, so the table gives them separately: **gap %** is planner vs estimate (what the user sees, as F14 measured), **accel %** is planner vs estimate + skipped (the same motion, so only acceleration).
- **XY corners:** junctions between two consecutive feed lines (`G1`/`G2`/`G3`) that both stay at one Z and turn by ≥ 30° in XY; arcs enter and leave along their first and last `$12` chord; nothing inside an arc, after a rapid or across a plunge counts. A unit test pins the rule.
- **Machine:** one reference machine for every program, the post fixture's `testMachine()`: max rates 5000/5000/1000 mm/min, acceleration 400/400/200 mm/s², `$11` 0.010 mm, `$12` 0.002 mm (the GRBL defaults the emulator uses). The goldens were exported for several machines (feeds come from their plans); only the timing uses this one. The user's own `$$` is not in the repo, so the proposal's "with the user's `$$`" is not done here: `plannerTime` takes any `Machine`, and a run with the user's values is a one-line change once they are known.
- **Programs:** every committed `.nc` golden (71 files in `plan`, `main/cli`, `post/grbl`, `post`, `run`, `toolpath`). `exit-criteria-split-piece-header` holds no motion and is left out of the totals. The toolpath `.txt` goldens are toolpath dumps, not programs.
- **Living copy:** the same table is a file snapshot, [`src/core/post/grbl/__golden__/planner-time-baseline.txt`](../../src/core/post/grbl/__golden__/planner-time-baseline.txt), written by `planner-time.test.ts` (≈ 3 s for all 54 000 lines). It changes with any golden, so a slice that regenerates goldens shows its time effect in the same diff. This note keeps the numbers as of main 3e27f38c (app before A1).

## Table

Seconds on the reference machine. Estimate: the export's `estimatedSeconds`. Skipped: rapids it cannot time. Gap: planner / estimate − 1. Accel: planner / (estimate + skipped) − 1.

| Golden                                          | Folder    | Estimate s | Skipped s | Planner s | Gap % | Accel % | XY corners |
| ----------------------------------------------- | --------- | ---------: | --------: | --------: | ----: | ------: | ---------: |
| `cut-deepened-pocket`                           | plan      |       29.4 |       2.7 |      41.2 |  39.9 |    28.3 |         78 |
| `cut-deeper-engraving`                          | plan      |        8.5 |       0.9 |      12.0 |  41.7 |    27.8 |          9 |
| `cut-enlarged-chamfer`                          | plan      |        3.0 |       1.1 |       4.8 |  62.4 |    18.9 |          0 |
| `heatsink-pins-square`                          | plan      |     3302.0 |       0.7 |    3396.4 |   2.9 |     2.8 |        548 |
| `heatsink-radial-fins`                          | plan      |     1132.5 |       2.6 |    1165.8 |   2.9 |     2.7 |         84 |
| `heatsink-straight-fins`                        | plan      |     5140.6 |       0.6 |    5308.0 |   3.3 |     3.2 |          0 |
| `hex-recess-m5`                                 | plan      |       27.2 |       4.2 |      45.0 |  65.2 |    42.9 |        106 |
| `line-cut-off-chamfer`                          | plan      |      251.9 |       2.9 |     256.6 |   1.9 |     0.7 |          0 |
| `line-cut-off`                                  | plan      |      238.1 |       0.9 |     240.0 |   0.8 |     0.4 |          0 |
| `line-groove-chamfer`                           | plan      |       79.0 |       3.2 |      84.0 |   6.4 |     2.3 |          5 |
| `pattern-grille-keepout`                        | plan      |       56.7 |       0.7 |      93.4 |  64.8 |    62.7 |        243 |
| `pattern-honeycomb-chamfer`                     | plan      |      127.8 |       2.3 |     181.6 |  42.1 |    39.6 |        518 |
| `pattern-honeycomb-lid`                         | plan      |       78.9 |       0.8 |     127.0 |  61.1 |    59.4 |        518 |
| `pattern-honeycomb-roughing`                    | plan      |      187.2 |       2.4 |     315.8 |  68.7 |    66.6 |        811 |
| `pattern-lace-stack`                            | plan      |       61.1 |       2.5 |      90.0 |  47.4 |    41.7 |        104 |
| `pattern-through-grille-chamfer-bottom`         | plan      |       94.4 |       0.7 |     109.6 |  16.1 |    15.3 |          0 |
| `pattern-through-grille-chamfer-top`            | plan      |      235.6 |       2.4 |     305.0 |  29.4 |    28.1 |        333 |
| `pattern-through-grille`                        | plan      |      140.8 |       0.7 |     193.8 |  37.7 |    37.0 |        333 |
| `pattern-triangles-flip`                        | plan      |       57.6 |       0.8 |     116.4 | 102.1 |    99.5 |        188 |
| `pocket-roughing`                               | plan      |      102.3 |       3.1 |     134.4 |  31.3 |    27.4 |        189 |
| `profile-on-chamfer`                            | plan      |      119.6 |       2.6 |     125.2 |   4.7 |     2.5 |         24 |
| `profile-roughing`                              | plan      |      250.0 |       2.4 |     299.8 |  19.9 |    18.8 |        164 |
| `split-curve-1-top`                             | plan      |       53.1 |       0.7 |      64.4 |  21.3 |    19.7 |          0 |
| `split-curve-2-top`                             | plan      |       56.7 |       0.7 |      68.4 |  20.6 |    19.2 |         14 |
| `split-finger-1-top`                            | plan      |       58.2 |       0.7 |      71.4 |  22.7 |    21.2 |          0 |
| `split-finger-2-top`                            | plan      |       57.8 |       0.7 |      71.0 |  22.9 |    21.5 |          0 |
| `split-lap-1-top`                               | plan      |      119.1 |       1.8 |     148.0 |  24.2 |    22.3 |        106 |
| `split-lap-2-bottom`                            | plan      |       75.4 |       1.2 |      99.4 |  31.8 |    29.8 |        130 |
| `split-lap-2-top`                               | plan      |       52.6 |       0.7 |      61.2 |  16.4 |    15.0 |          0 |
| `exit-criteria-bracket`                         | cli       |     1228.7 |       8.9 |    1257.4 |   2.3 |     1.6 |        394 |
| `exit-criteria-clones-mirror-handles`           | cli       |       25.1 |       1.0 |      32.4 |  28.9 |    23.7 |         16 |
| `exit-criteria-enclosure-1-bottom`              | cli       |       25.9 |       2.1 |      32.8 |  26.7 |    17.1 |         34 |
| `exit-criteria-enclosure-2-right`               | cli       |       19.3 |       1.5 |      22.6 |  17.2 |     8.9 |          0 |
| `exit-criteria-enclosure-3-top`                 | cli       |      959.8 |       3.6 |    1038.4 |   8.2 |     7.8 |        509 |
| `exit-criteria-lid`                             | cli       |      276.6 |       7.5 |     335.4 |  21.3 |    18.0 |        150 |
| `exit-criteria-llm-first-1-bottom`              | cli       |      397.0 |      12.4 |     450.4 |  13.5 |    10.0 |        332 |
| `exit-criteria-llm-first-2-top`                 | cli       |     2040.4 |       3.1 |    2160.0 |   5.9 |     5.7 |        800 |
| `exit-criteria-recessed-countersink-m5`         | cli       |       20.2 |       2.5 |      27.2 |  34.3 |    19.7 |         23 |
| `exit-criteria-shapes-1-bottom`                 | cli       |       20.9 |       2.9 |      26.4 |  26.6 |    11.4 |          1 |
| `exit-criteria-shapes-2-top`                    | cli       |      863.2 |       9.5 |     944.8 |   9.5 |     8.3 |        440 |
| `exit-criteria-slotted-recessed-countersink-m5` | cli       |       30.7 |       2.5 |      39.8 |  29.6 |    19.7 |         22 |
| `exit-criteria-split-piece-header`              | cli       |        0.0 |       0.0 |       0.0 |     - |       - |          0 |
| `chamfer-inch`                                  | post/grbl |       14.0 |       2.3 |      17.3 |  23.3 |     5.9 |          0 |
| `chamfer`                                       | post/grbl |       13.8 |       2.3 |      17.3 |  24.9 |     7.1 |          0 |
| `countersink-stepped`                           | post/grbl |       64.2 |       0.8 |      65.8 |   2.4 |     1.2 |          3 |
| `drilling-peck-chipBreak`                       | post/grbl |       23.0 |       0.8 |      25.1 |   9.2 |     5.6 |          0 |
| `engraving-rosette`                             | post/grbl |      151.5 |       1.3 |     157.7 |   4.1 |     3.2 |          0 |
| `engraving-scales-polar`                        | post/grbl |       81.6 |       0.8 |      95.4 |  16.9 |    15.7 |          0 |
| `engraving-waves-tiled`                         | post/grbl |       23.1 |       0.7 |      25.5 |  10.7 |     7.5 |          3 |
| `facing`                                        | post/grbl |        9.9 |       0.9 |      11.5 |  16.3 |     6.3 |          5 |
| `line-levels`                                   | post/grbl |       39.9 |       0.7 |      42.7 |   6.9 |     5.0 |          4 |
| `line-ramp`                                     | post/grbl |       11.4 |       0.8 |      12.8 |  12.4 |     5.2 |          1 |
| `line-tapered-ball`                             | post/grbl |       15.4 |       0.8 |      16.7 |   8.1 |     2.9 |          0 |
| `line-vgroove-closed`                           | post/grbl |       13.8 |       0.8 |      15.1 |   9.3 |     3.0 |          0 |
| `multi-tool-faced`                              | post/grbl |       88.4 |       4.1 |      97.2 |  10.0 |     5.1 |          5 |
| `multi-tool-inch-manual-spindle`                | post/grbl |       79.4 |       4.1 |      88.4 |  11.3 |     5.9 |          5 |
| `multi-tool`                                    | post/grbl |       88.4 |       4.0 |      97.1 |   9.9 |     5.2 |          5 |
| `pocket-circle-helix`                           | post/grbl |       24.8 |       0.8 |      26.8 |   8.1 |     4.6 |         14 |
| `profile-tabs`                                  | post/grbl |       55.2 |       1.2 |      58.4 |   5.8 |     3.5 |          0 |
| `shape-pocket-two-islands`                      | post/grbl |      447.0 |       1.9 |     461.1 |   3.2 |     2.7 |        176 |
| `shape-profile-bracket-outside`                 | post/grbl |       90.5 |       1.7 |      93.5 |   3.3 |     1.5 |          0 |
| `shape-profile-on-open-inch`                    | post/grbl |       17.0 |       0.8 |      18.4 |   8.6 |     3.8 |          2 |
| `height-map-engraving`                          | post      |       13.6 |       0.7 |      14.8 |   8.6 |     3.2 |          0 |
| `calibration-dimension`                         | run       |       81.2 |       2.4 |      87.4 |   7.6 |     4.5 |         52 |
| `calibration-ladder`                            | run       |       31.6 |       2.5 |      36.6 |  15.9 |     7.3 |          0 |
| `quick-cut-helix`                               | run       |       15.3 |       0.4 |      16.2 |   5.8 |     3.0 |          1 |
| `quick-cut-line`                                | run       |        7.7 |       1.0 |       9.0 |  17.1 |     4.1 |          0 |
| `quick-cut-peck`                                | run       |        7.0 |       0.4 |       8.2 |  16.5 |     9.9 |          0 |
| `quick-cut-surface`                             | run       |       33.6 |       0.7 |      38.1 |  13.5 |    11.0 |          0 |
| `setup-bottom`                                  | toolpath  |      186.7 |       1.8 |     192.0 |   2.9 |     1.9 |         84 |
| `setup-right-rot90`                             | toolpath  |       72.5 |       1.0 |      74.0 |   2.1 |     0.8 |          1 |

## After A7

Slice A7 (2026-12-05, [plan-v0.1.md § Time estimate](../modes/plan-v0.1.md#time-estimate)) makes the export's estimate run the same planner model (`PlannerTimer`) when the machine copy has acceleration, and times the rapids from the program start and after each tool change from where the operator zeroed. The snapshot gains two columns: **A7 s** (that estimate replayed on the text: every move but the `G53` retracts) and **A7 gap %** (planner / A7 − 1); its first column is now headed "flat s" (the formula without acceleration, the export's estimate before A7). Numbers as of main 431794c0 plus A7, same reference machine:

- **All 70 programs:** the virtual machine is 0.0–5.7 % over the estimate (median 0.3 %, 56 within 1 %, 64 within 3 %), against 0.8–64 % (median 15 %) without acceleration. In total 21 754 s against 21 798 s on the virtual machine (−0.2 %; 20 446 s without acceleration, −6.2 %).
- **Exit-criteria programs (F14):** 0.0–4.2 %, ≤ 1 % on 9 of 12. Over 3 %: `exit-criteria-recessed-countersink-m5` 4.2 % and `exit-criteria-shapes-1-bottom` 3.8 %, 26–27 s programs where about 1 s is the `G53` retracts to the machine top (11 mm here, since the harness's work zero is machine zero; on a real machine their length depends on the work offset, which the export does not know). Timing those too, the same model is within 1.5 % of the virtual machine on every golden; part of what remains on short programs is the harness's resolution (`RunSummary.seconds` ends at the 5 Hz status poll that sees the run end, 0.2 s steps).
- **Over 4 %, all short and with tool changes:** `chamfer` 5.7 % (17 s), `cut-enlarged-chamfer` 5.6 % (4.8 s), `hex-recess-m5` 5.0 % (45 s), `chamfer-inch` 4.6 %.

| Golden                                          | Flat s | Planner s | Gap % before |   A7 s | Gap % after |
| ----------------------------------------------- | -----: | --------: | -----------: | -----: | ----------: |
| `exit-criteria-bracket`                         | 1312.1 |    1338.4 |          2.0 | 1334.5 |         0.3 |
| `exit-criteria-clones-mirror-handles`           |   27.9 |      34.2 |         22.8 |   34.0 |         0.6 |
| `exit-criteria-enclosure-1-bottom`              |   28.7 |      33.8 |         17.9 |   33.6 |         0.7 |
| `exit-criteria-enclosure-2-right`               |   19.3 |      22.6 |         17.2 |   22.5 |         0.6 |
| `exit-criteria-enclosure-3-top`                 | 1011.0 |    1047.2 |          3.6 | 1047.0 |         0.0 |
| `exit-criteria-lid`                             |  297.0 |     345.8 |         16.4 |  343.3 |         0.7 |
| `exit-criteria-llm-first-1-bottom`              |  400.9 |     447.8 |         11.7 |  443.5 |         1.0 |
| `exit-criteria-llm-first-2-top`                 | 2058.4 |    2183.0 |          6.1 | 2182.9 |         0.0 |
| `exit-criteria-recessed-countersink-m5`         |   21.4 |      27.2 |         27.3 |   26.1 |         4.2 |
| `exit-criteria-shapes-1-bottom`                 |   20.9 |      26.4 |         26.6 |   25.4 |         3.8 |
| `exit-criteria-shapes-2-top`                    |  892.3 |     946.2 |          6.0 |  943.9 |         0.2 |
| `exit-criteria-slotted-recessed-countersink-m5` |   39.0 |      47.2 |         20.9 |   46.0 |         2.5 |

## After the A7 follow-up

The A7 follow-up (2026-12-05, [plan-v0.1.md § Time estimate](../modes/plan-v0.1.md#time-estimate)) times the `G53` lift before a tool-change pause from the Z headroom fields (the tool tip's height above Z0 with Z homed, `tipAtHome`). The harness changes with it (`HarnessFrame`): the virtual machine was unhomed with its machine frame equal to the work frame, so `G53 G0 Z-1` went to work Z −1, 11 mm _down_ from the 10 mm clearance, a move no real machine makes. The snapshot now runs it in the frame the estimate assumes: it starts at the work zero with G54 Z set so the top of the Z travel is 30 mm above Z0 (a desktop router's; the lift goes 20 mm up), and at each tool-change wait the operator leaves the tool at Z0 of its Z reference, as A7 assumes (`operatorLines`, sent during the wait, so not counted). The **A7 s** column replays the estimate with the lifts in that frame; the flat and skipped columns are unchanged in meaning (the skipped `G53` moves are now 20 mm up instead of 11 mm down).

- **All 70 programs:** the virtual machine is −0.0–5.6 % over the estimate (median 0.1 %, 68 within 1 %, 69 within 3 %; before: median 0.3 %, 56 within 1 %). In total 21 796 s against 21 810 s on the virtual machine (−0.06 %). Over 1 %: `cut-enlarged-chamfer` 5.6 % (4.8 s) and `cut-deeper-engraving` 2.5 % (12 s), short programs where the 0.2 s status-poll step and the start dominate; neither has a `G53`.
- **Exit-criteria programs (F14):** 0.0–1.0 % on all 12 (before: 0.0–4.2 %, two over 3 %), so A7's target of ≤ 3 % now holds on every one.
- **What this does not show:** whether the lift's length is right on a real machine. The harness puts the work zero where the estimate assumes it, so it checks only that the model times the move it is given; the length depends on the profile's `noseToTable`, spoilboard and the stickout, as the Z headroom check does.

| Golden                                          | Planner s | A7 s before | Gap % before | A7 s after | Gap % after |
| ----------------------------------------------- | --------: | ----------: | -----------: | ---------: | ----------: |
| `exit-criteria-bracket`                         |    1340.3 |      1334.5 |          0.3 |     1339.4 |         0.1 |
| `exit-criteria-clones-mirror-handles`           |      34.2 |        34.0 |          0.6 |       34.0 |         0.6 |
| `exit-criteria-enclosure-1-bottom`              |      33.8 |        33.6 |          0.7 |       33.6 |         0.7 |
| `exit-criteria-enclosure-2-right`               |      22.6 |        22.5 |          0.6 |       22.5 |         0.6 |
| `exit-criteria-enclosure-3-top`                 |    1047.2 |      1047.0 |          0.0 |     1047.0 |         0.0 |
| `exit-criteria-lid`                             |     347.4 |       343.3 |          0.7 |      346.9 |         0.1 |
| `exit-criteria-llm-first-1-bottom`              |     444.3 |       443.5 |          1.0 |      444.0 |         0.1 |
| `exit-criteria-llm-first-2-top`                 |    2183.0 |      2182.9 |          0.0 |     2182.9 |         0.0 |
| `exit-criteria-recessed-countersink-m5`         |      27.5 |        26.1 |          4.2 |       27.3 |         0.7 |
| `exit-criteria-shapes-1-bottom`                 |      26.9 |        25.4 |          3.8 |       26.6 |         1.0 |
| `exit-criteria-shapes-2-top`                    |     946.9 |       943.9 |          0.2 |      946.3 |         0.1 |
| `exit-criteria-slotted-recessed-countersink-m5` |      47.7 |        46.0 |          2.5 |       47.2 |         1.0 |

Planner s is the virtual machine in the new frame; the "before" gaps are against the old frame's planner seconds (the table above).
