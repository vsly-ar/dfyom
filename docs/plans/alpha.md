# Alpha 0.7

Status: accepted (direction and decisions 2026-12-25) · Last updated: 2026-12-25

**Goal.** A version whose programs can be trusted and whose files stay readable. It is for the developer's own use first; the public download follows as its own gate (stage 7).

**What 0.7 promises.** Flat, stepped and evenly sloped parts, drawn or recreated from a model, become a program for a homed GRBL router. The app warns before a cut that hits a clamp, cuts into the part or leaves material. Simulate, then run from the same app. An agent can design, plan and prove the result; only a person starts the machine. Files saved with 0.7 open later, or the app says plainly why not.

**Not in 0.7:** curved 3D surfaces, V-carving, automatic nesting, copies arranged in Plan, other controllers, machines without homing, Windows. **Experimental:** laser, adaptive clearing, splitting, tiling.

Ids point to the review of 2026-12-25: [use](alpha/use.md) (UXR, UXD, UXP, QL, UI, AI, DU), [engine](alpha/engine.md) (SL, SP, DIR, SF, TP, FT, AD, EX, DP), [formats](alpha/formats.md) (A1–G9), [performance](alpha/performance.md) (PF). `OV` items are explained where they stand. `DF` ids are in [hardening](hardening.md), closed ones in its [log](hardening.md#the-log). A review item gets its `DF` id when its stage starts.

## Decisions

| Question                              | Decision                                                                                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Copies and real stock in Plan         | After 0.7. Before it only permanent ids and the reader rule                                                                                            |
| Program that cuts into the part (SL2) | Export stops with an error; **Continue anyway** is offered wherever the program exists already. No extra work to produce a program the app cannot make |
| Who gets 0.7                          | The developer first; public download in stage 7                                                                                                        |
| Repository history                    | Rewritten once in stage 0, before DFYSM is branched and before the first tag                                                                           |
| DFYSM                                 | A separately installed stable copy with its own branch, frozen just before files break                                                                 |
| Migrations                            | None until stage 4 is done; connected and proven in stage 6                                                                                            |

Taken on the recommendation, open to objection: the start dialog always asks about operations marked as cut in Design (UXR2); Continue becomes "Z is already right" in the same dialog while Z is unset (UXR4); Z− moves from Shift to an ordinary key (UXR1); a new part's margin follows the outline slot (UXD-10); outlines may still be cloned (B6); a JSON number from an agent is millimetres, and refused where the project is in inches (G2, [rule](../architecture/llm-api.md#values-sent-back)); splitting a framed part is refused until stage 4 (SP1; built there); "Stop and start next" is removed (DF693); the selection follows between modes (QL4).

## Stage 0 · Groundwork

1. **Done 2026-12-26:** run-proof, compare-cost, bevel-wall and op6-optimize reviewed and merged, AD3 fixed first and measured again. The default ring stepover stays 0.4 of the diameter; decided by the developer 2026-12-26 (DF1426).
2. Rewrite the history, once, after these merges and with no other branch in work: scope agreed first, full backup, then the rewrite. Commit ids in the docs are mapped to the new ones.
3. Process: no version bump per commit, builds show their commit (DP3, DU11), one queue for full suites that waits and reruns failed files (DP1, DP4), nine quick speed tests in the normal checks (PF8): **done 2026-12-26** ([versioning](../conventions/versioning.md), [testing](../conventions/testing.md)). Open: full suites in CI on the branch before the merge (DP2: prepared, not yet run on GitHub); old worktrees removed with `npm run worktrees` after a look at untracked files (DP10); DF1176, its cause known.
4. Plans: short next.md, one-line [backlog](hardening.md), machine checks and size limits in the docs lint, monthly log, archive; the closed Plan workbench plan has lost the 0.7 name: **done 2026-12-26**.
5. Safety is [principle 1](../principles.md#1-safety): **done 2026-12-26**.

**Done when:** the four branches are on main, the history is rewritten, a merge no longer touches a version file, next.md is under 6 KB.

## Stage 1 · Safety

No file changes; all of it goes into DFYSM. The first item comes first because it guards all later work.

- **1a A program may not cut into the designed part:** compare the simulated result with the design after generation; error above a small limit, with Continue anyway (SL2, AI12): **built 2026-12-26** ([how](../architecture/stock-model.md#overcut-check)). It sweeps its own stock, because the setup check's is an upper bound and hides an overcut. DF1439 and DF1440, which it found, are fixed too.
- **1b Cuts in the wrong place:** slope finish past closed edges (SL1); a neighbour's copies (DIR1) and user planes beside a neighbour (DF918); splitting a framed part refused (SP1, SP3), as is splitting across a slope (SL4) and adding a line that would move plans to another piece (SP4); the valley of two slopes is reported (SL10); a V-bit's rapids and body in stock beside a sloped wall or on a ledge (DF1418): **built 2026-12-26**, not cut.
- **1c Run:** Shift jogging (UXR1); marks from the last piece (UXR2, DF1242, DF695); work zero at a setup change (UXR3); Z after a tool change (UXR4, SF2, DF1217); Feed hold behind a dialog (UXR9); lost connection (UXR5); start at a line (SF6): **built 2026-12-26**, not tried on a real machine. Left: DF1444.
- **1d Tools and feeds:** holes barely larger than the end mill (TP1); six-flute roughing advice in aluminium (TP4, SF10); typed feeds far beyond the suggestion (SF4); rubbing feed of tapered balls (DF955); outline trace with a pass's larger tool (DF994): **built 2026-12-26**, not cut.
- **1e Warnings that must be heard:** dismissals end when the facts change (SF3); part or offcut loose after the last cut (UXP3); margin follows the outline slot (UXD-10, SP2, FT10); outline that does not match the part (UXD-05); the Stock dialog keeps a wrong value (UXD-06); homing note in exported programs (SF1): **built 2026-12-26**, not cut.
- **1f Recreate:** no suggestion that cuts into the model is ticked (UXD-01, FT9): **built 2026-12-26** ([how](../modes/import.md#cuts-into-the-model)).

**Done when:** each item has a test that failed before the fix; exported programs of a fixed set of projects are replayed against the design; a second agent repeats the walks for Run, slopes and splitting (walked 2026-12-28 on the simulation; its findings DF1628 to DF1643 are fixed, except the small ones in DF1642).

**Closing check 2026-12-26:** no exported program of 13 projects and 25 slope variants cut into its part or went through stock in rapid. What it found besides is fixed (DF1482 to DF1487, 2026-12-26). Nothing of the stage is tried on a real machine.

## Stage 2 · Worth having in DFYSM

- Run: hard limit text (UXR6), reason for a disabled Start (UXR8), continue after a restart (UXR12), Home visible (UXR7, DF922), quick-cut feeds (UXR13), pre-flight facts (SF8, SF9): **built 2026-12-26**, not tried on a real machine.
- Plan: depth beyond the Z travel shown before export (UXP2); export returns the plan's warnings (SF5, AI10); roughing counted in an operation's time (AI3); stickout against the module check (SF7): **built 2026-12-26**.
- Design: thin parts can be recreated (UXD-02); engraved 6, 8, 9 (TP2); empty pattern, pattern off the edge (FT5, FT4); refused Add (UXD-13); Edit plane (UXD-09): **built 2026-12-26**.
- Slopes: shallow clearing (SL7), strip at the top edge (SL6), messages (SL11, SL12): **built 2026-12-26**.
- Speed and trust: pattern generation (PF1: **built 2026-12-26**); late Feed hold and Stop in large jobs (PF4: **built 2026-12-26**; the rest of DF906 is speed, stage 5); Compare never reports a match for a model it could not measure (PF9: **built 2026-12-26**).
- Whole app: unsaved work after a crash (QL1, QL9: **built 2026-12-26**, [how](../conventions/ui.md)); the view stays when changing modes (QL2: **built 2026-12-26**, [how](../conventions/ui.md#mode-switching)).

If this stage drags on, DFYSM is frozen without its rest.

## Stage 3 · Freeze DFYSM

1. Prepare on main: newer files are refused with a clear text and never offered for discarding (EX2); two apps cannot overwrite each other's saves (EX4); the data folder of CLI and agents follows the app's name too (EX6); one bad setting does not reset all (EX5); unreadable run records are kept (EX12). Done 2026-12-26 (merged; not released), except for a file of the same version with content this one does not know: only version 2 (stage 4) can mark it as newer, until then it gets the reset question (decided 2026-12-26).
2. Branch `DFYSM`: own app name, install folder, menu entry and icon colour, own data folder starting from a copy of the present one, own agent connection. `.dfyom` files stay with the main app; DFYSM opens them from its own menu. **Installed 2026-12-27** on the developer's computer ([how](../conventions/packaging.md#a-second-copy-of-the-app)). While 0.7 is not ready the branch also takes tested fixes and polish from main; from the first change of the files on only single commits.
3. The developer opens real projects, simulates, and does an air pass or a cut.

**Done when:** the developer says DFYSM is good. After that it gets safety fixes only.

## Stage 4 · File rules and ids

Files break here, once.

1. Unknown content is refused as newer; file version 2 (A1, A2, EX1).
2. Ids are never used twice (C1, DIR2): **built 2026-12-27** ([how](../modes/design.md#ids-are-never-used-twice)). Split lines are measured from the part, lines and pieces have permanent ids, and framed parts are split right (C2, C3, SP1, SP3, SP4, DF1457, DF1458): **built 2026-12-27**, not cut ([how](../modes/split-parts.md#measured-from-the-part)); splits of framed parts from before are kept, said and [remade on request](../modes/split-parts.md#old-splits-of-a-framed-part).
3. A failed `dfyom exec` does not save (G1, AI7): **built 2026-12-27** (`--save-failed` saves it).
4. Left-over roughing fields and the old conversion go (D4, DIR11, EX15). Written decisions: clones of outlines stay (B6); pass targets and ids are open for more kinds (C6, C7); a second form of plane may come (E1); bare numbers from agents (G2, AI1).
5. A table of every feature against every concept (frame, plane, clone, mirror, split, tile, second side, mark, neighbour): each cell is correct in replayed gCode or refused with a reason: **built 2026-12-27**, not cut ([table](../architecture/concept-table.md)).
6. If time is left, in this order: one word for chamfer (F4), one way to name a face (G3, G4), shorter replies (G7, AI14), other names (F3, F5, F6, G5), DF693, formulas for clone count and scale (E4, FT6, UXD-04).

7. Wishes of 2026-12-27 that change the files: a stock's form (DF1531), notes (DF1533), a stock that is not a box (DF1532, a round bar behind the Experimental switch, not exported), by [proposal](proposal-stock-shapes.md): **built 2026-12-27**.

**Done when:** programs of the fixed set of projects equal DFYSM's, or each difference has a named reason.

## Stage 5 · Polish

- **Built 2026-12-27:** drill feeds (UXP1), also in deep holes (DF1539); kept selection (QL4); one count of warnings (UXD-15, UXD-08, DF803, DF804); scroll bars (UI1); uneven stock top (DF1237); Optimize (DF1155); an adaptive pocket over a smaller one (DF1434); Share with, removing passes, Ctrl+Enter (UXP4, UXP5, UXP6, UXP9); links between the modes (UXP13, QL3); plane from a model's face (UXD-03, DIR8); chamfer on the outer edge (UXD-07).
- **Built 2026-12-27 (Plan):** slot width for thin aluminium (TP3); the plan says when cutting region by region is faster (TP5); the export no longer blocks the app (DF1435).
- **Run, wishes of 2026-12-26:** library values written to the machine (DF1481), last port selected (DF1480), work zero edited in place (DF1476), empty field in Go to (DF1479), positions off by 0.001 explained (DF1478), adjustments in Quick cuts (DF1475), hotkeys that never move the machine (DF1477): **built 2026-12-27**, not tried on a real machine. Second round: keys for the jog steps, jog feed and axis zeros (DF1518), orange set zero buttons (DF1519), a held jog ends when the window hangs (DF1514): **built 2026-12-27**. Left: the main process dying in a held jog (DF1517).
- **Agents:** search, short primer, clear refusals (AI2, AI4, AI6, AI9, DF1511, DU19, FT12): **built 2026-12-27**.
- **Speed:** Start run? (PF3) and selecting in Plan (PF2): opening Start run? again (DF1502), the rest of DF906, regenerating after one change (PF5: DF1503 to DF1505): **built 2026-12-27**; selecting a drilling (DF1501), findings of many parts (DF1463), an agent's change (DF1512), creating a large plan (PF7), the command line (PF10): **built 2026-12-27**; PF6 no longer holds (measured 2026-12-27). The release notes name the comfortable size.
- **Built 2026-12-27 (App, Run):** panel widths, start screen, Close project, Settings tabs, library groups, variables dialog (DF1525 to DF1530, DF1534); the tool record of two app copies (DF1536).
- **Docs:** false lines of the README (DU1); one entry page per mode ([Design](../modes/design.md), [Plan](../modes/plan.md), [Run](../modes/run.md)); vision and roadmap wording: **built 2026-12-27**. The short front page and new screenshots stay in stage 7.
- **Feedback of the 2026-12-29 cut** (TG #1476, #1477). Faults first, being fixed: chamfers (DF1670, DF1671, **built 2026-12-29**), sleep during a run (DF1668, **built 2026-12-29**), resume held up by the alignment (DF1669, **built 2026-12-29**), a frozen app when toolpaths are rebuilt (DF1672). Then one design for Run: panels and the active run (DF1674, DF1665), current tool and its Z0 (DF1675), run a pass alone (DF992), quick slots (DF1676), anchor mark (DF1673): drafted in [proposal-run-screen.md](proposal-run-screen.md), accepted, RS1–RS4, RS6 and RS7 built. Then tabs: sloped (DF1677), break-through in metal (DF1678).
- **If there is room:** the other rows with gate `alpha`.

## Stage 6 · Release 0.7

1. Migration steps connected and proven with one trivial step on real files (A3, EX3).
2. Real-machine checks: skip and resume (DF226), one two-sided part, one part recreated from a model.
3. Black-box walks by agents that have not read the plans.
4. Spanish and German, once the texts no longer change (DF1535).
5. Rules switched in CLAUDE.md: migrations on, version only at a release. Tag v0.7.0.

## Stage 7 · Public download

Tested packages for Linux and macOS (DU2, DU13, DU8, DU7); serial permission (DU3); first-cut guide (DU4); safety page (DU9); reporting a problem (DU6); README and screenshots (DU1, DU10); agent skill (DU14, AI5); GitHub page and settings (DU12); release notes; Electron update routine (EX14).

## After the alpha

- **Copies and real stock in Plan** (B1–B5, C4, C5, F1, F2; DIR4, DIR5, DIR6, DIR10, DIR12, SP5, DF927). Files saved with 0.7 then need a conversion that asks two things it cannot know: which copy an old cut mark meant, and where a part without a plan lies. Equal copies share one toolpath and one drawing: 41 copies ready in under 5 s, selection under 0.3 s.
- V-carving, then inlay; copies that turn inside Design (FT2); several passes with depth ranges (DIR7); rounded floors (FT1).
- Adaptive as default, after the test cut and with a speed limit (AD1, DF1044, PF11).
- Curved surfaces, if decided; more machines, controllers, tool types and plugins; nesting.

## Only at the machine

Skip and resume (DF226), adaptive test cut after its program is changed (AD1, DF1044), first tiled cut (DF184), joint fit (DF91), laser marks (DF234), wood feeds (DF1050).
