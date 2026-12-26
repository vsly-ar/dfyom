# Toolpath generation: where we stand, gaps, ranked next steps

Status: draft (research note, 2026-12-20, read-only on code and plans) · For: stage 2 "Toolpath engine" ([next.md](../plans/next.md)) · Machine in view: 3020 Nova, GRBL 1.1f over USB at 115200, 700 W spindle with little torque at low rpm, 6063 and wood. The user's planner values in the clamp fixture: 150/150/100 mm/s², `$11` 0.01, `$12` 0.002, max 3000 mm/min (`src/core/toolpath/testing/clamp-slope.ts:77-78`).

## 1. What the engine does today (short)

The engine is far past a hobby CAM. Measured against Fusion/HSM it lacks only a few strategies, and most of those are already designed.

- **2D kernel:** exact lines and arcs (CavalierContours via WASM, ADR 0019). Offsets and booleans stay arcs, and the post writes G2/G3 with I/J. Imports are biarc-fitted at the source; there is no export-time arc fitting, by design ([proposal-arcs.md](../plans/proposal-arcs.md), every slice A0–A7 done).
- **Clearing:**
  - Offset rings (`region-pocket.ts`): ring tree inside-out, rounded roughing rings (`corner-rounding.ts`), arc–line–arc blended links, a helix, ramp or plunge per leaf, and a finishing ring with tangent arc leads (`leads.ts`).
  - **Adaptive** (`region-adaptive.ts`, 2320 lines), which works like FreeCAD's Adaptive2d:
    - engagement tracked on a raster of the cleared area;
    - stay-down links, seated starts and pivots, corner peeling;
    - rest machining from the in-process stock (SM-8) and air trimming (DF261);
    - "Both ways" returns at half the load;
    - open pockets entered from outside (PF7).
  - Adaptive is **opt-in**. Offset stays the default until the AC3t test cut is done (ACQ2), and Both ways is off by default (ACQ12).
- **Side passes** (`side-passes.ts`, SE-b): open strips are cut from the open side inward at a bounded load. The generator is built and proved but **not wired**: only its tests call it.
- **Feeds along the path:**
  - feed by engagement, sin φr / sin φ, capped at ×1.5 (`engagement-feed.ts`);
  - slower feed on concave arcs (A3), full feed through shallow turns (DF700), slower wall corners (DF241);
  - the equal-force stepdown and a load slider for adaptive (F14, AC3).
- **Linking and air:**
  - safe links between operations at the lowest safe level over the in-process stock (`links.ts`);
  - a travel pass that enforces 1 mm clearance from material (`travel.ts`), with no rapid beside standing stock (SE-a);
  - profile levels that stay down (DF699), and a slot that crosses an earlier cut at depth (DF995).
- **Finishing:**
  - walls and floor passes, spring passes;
  - the slope finish sets its stepover from a target scallop, for ball, bull nose, tapered ball and V-bit flank passes, now one way in climb (DF982), with layers only where they cut (DF983);
  - chamfers and edge breaks.
- **Time model:** `PlannerTimer` (`motion-time.ts`) follows GRBL's planner: trapezoid profiles, junction deviation, `$12` chords and a 15-block look-ahead. It is the yardstick for every "measured" decision in the plans.

## 2. Gaps against industry practice

| Practice (Fusion Adaptive, Mastercam Dynamic, HSM, FreeCAD Adaptive2d, Vectric)                                                        | DFYOM                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Adaptive/dynamic is the default roughing in metal; both-ways cutting allowed                                                           | Opt-in. Waits on the AC3t test cut, which has not been run; Both ways is off by default                                                                                                                           |
| Trochoidal slotting in channels narrower than about 2 D (Fusion's adaptive does this automatically; Mastercam has Dynamic slots)       | `ADAPTIVE_NARROW` falls back to offset rings, which cut the full slot (`region-adaptive.ts:2091,2207`). Kept that way because of US 7,577,490, which Google Patents shows **expiring 2026-12-17**: three days ago |
| Side entry from open stock edges; "approach from outside"                                                                              | Done for adaptive (PF7). Side passes are built but not wired (SE-c to SE-g); offset rings still enter inside (DF932)                                                                                              |
| Smooth transitions so the tool does not stop at link/cut junctions (Fusion's smoothing and loop links; VoluMill and Dynamic arc links) | Adaptive's planner time is 1.2–2.0 × its machining time, mostly stops at link↔cut junctions and 180° reversals (AC4b notes). The "looped turnaround" was proposed and not built                                   |
| A face-milling finish: one way, a light last pass, a finishing tool                                                                    | Zigzag at 68 % of D with a one-flute roughing tool gave a rough face on the real cut (DF988, open)                                                                                                                |
| Point count and feed checked against the controller's block rate (planner starvation on 8-bit GRBL)                                    | A "blocks < 10 ms" figure exists only in a perf table. Neither the timer nor the virtual transport models the serial link's throughput                                                                            |
| A time model checked against the real machine                                                                                          | The model rests on assumed accelerations. The real 40_clamp run's journal and pace are not yet compared with the estimate                                                                                         |
| Waterline, pencil and 3D scallop finishing                                                                                             | Out of scope (2.5D). The slope finish covers the planes that occur; DF716 and DF725 cover the geometric residues on slopes                                                                                        |
| Ramps fed by engagement                                                                                                                | DF401 measured at 0.2–5 % of a plan; it needs a real cut first                                                                                                                                                    |

## 3. Ranked findings

Ranked by the real-cut gain (time, finish, tool safety) per unit of effort.

### F1. Wire side passes into sloped and open pockets (SE-c, then SE-d)

- **Value:** high. **Effort:** M.
- **Covered by:** DF985 (SE-c), DF932 and DF934 (SE-d).
- **Outcome (SE-c, SE-d, 2026-12-20):** sloped pockets' narrow levels (SE-c) and flat pockets open at the stock's edge (SE-d) are entered from the edge: offset rings by a straight from past it, narrow adaptive ones by side passes ([SE-d notes](../plans/proposal-side-entry.md#se-d-implementation-notes)); wide open adaptive pockets: DF1065.
- **Why:** the user explicitly loved this cut. On the clamp, side passes take 225 s against 449 s:
  - the engagement p95 falls from 137° to 69°;
  - the number of ways down at feed falls from 17 (most of them in metal) to 4, all in air;
  - roughing no longer depends on a walls pass rated for 0.2 mm.
- **Weak points:**
  - generating the four levels takes about 5 s;
  - the return rapids add 2400 mm (62 s).
- **First step:** SE-c on `requests/slope.ts`. Make the corner search cheaper first. Measure the returns, and consider SED's "Both ways" option for side passes once SE-c is in.

### F2. Make adaptive the default in metal (ACQ2/ACQ12)

- **Value:** high. **Effort:** S (a program and an email to the user; the code is a default flip).
- **Covered by:** ACQ2, ACQ12 and AC3t in [proposal-adaptive-clearing.md](../plans/proposal-adaptive-clearing.md). There is no DF row.
- **Why:** adaptive with Both ways at 50 % load is 0.46 × offset on the user's 40×30×8 pocket, and the AC3t pockets come out 0.43–0.77 × offset. The real cuts still use offset at 0.37 mm stepdowns. The engine is ready; the test cut is what blocks it.
- **First step:** export AC3t's three pockets (40/60/80 %) plus one Both-ways pocket at 60 % for 6063, with SE's 60 % first-pass rule. Hand the user the file with what to watch for (chatter, chips, sound).

### F3. Facing finish worth keeping

- **Value:** high (the user rated this cut BAD). **Effort:** S.
- **Covered by:** DF988 (S2).
- **Practice:** one way in climb for the last level, stepover at most 50–60 % D for a finish, and a separate light floor level (0.05–0.1 mm). Use a multi-flute finishing tool where the plan has one. Zigzag reverses the cutting direction on each row, so spindle tilt (tram) leaves alternating ridges. The fix is direction, not only stepover.
- **Evidence:** `facing.ts:266` (zigzag/one-way rows). The One way pattern and the optional floor pass exist but are not defaults.
- **First step:** regenerate the clamp's Facing 2 with One way and a 0.1 mm floor pass, and compare the scallop and the time. Then default to One way plus a finishing level in metals.

### F4. Trochoidal or adaptive slotting in narrow closed channels

- **Value:** med-high (aluminium). **Effort:** M–L.
- **Covered by:** nothing. New row.
- **Why:**
  - Every closed channel between D and about 2 D falls back to offset rings, which cut the full slot at slot values. The clamp's slope fell back on every level (`narrow`), and narrow slots are common in clamps and brackets.
  - The block was a patent: US 7,577,490 (two-arc passes in a slot), listed in ACQ10. Google Patents shows it **expired 2026-12-17** (adjusted expiration; it notes this is not a legal conclusion).
  - Side passes do not help here: they need an open side.
- **First step:**
  - The owner confirms the patent status at USPTO Patent Center.
  - Count the `narrow` fallbacks and their time share on the reference plans and the clamp.
  - Then design trochoidal (circle-advancing) passes for regions where adaptive cannot turn, proved with the same engagement oracle.
- **Outcome (DF1040, 2026-12-20):** designed and measured, not built ([proposal-trochoidal-slots.md](../plans/proposal-trochoidal-slots.md), draft). 3.0 % of the golden plans' time would fall back, mostly holes and pattern cells. In channels under 2 D the loops are smaller than the tool and the cut wraps round it: at adaptive's limit a 60 mm slot takes 5–22 × the fallback. The fallback's own rating is the loss (slot values, 1.5–4.3 × the plain offset pocket): DF1070, DF1071.

### F5. Calibrate the time model on the real run

- **Value:** med (every "measured, not built" decision rests on it). **Effort:** S.
- **Covered by:** nothing. New row.
- **Why:** the run journal already records pace (elapsed over estimated, `run-operations.md`). The clamp run gives real seconds per operation on the user's machine. The 150 mm/s² and `$11` values may be assumptions or `$$` values; that needs checking. If the real pace differs by more than about 10 %, the rankings of DF401, DF402, DF416–418, DF698 and of junction smoothing (F6) all shift.
- **First step:**
  - Ask for the journal or `$$` from the 40_clamp run.
  - Compare per-operation pace against `PlannerTimer` for the same program.
  - Record the result in a research note.
- **Outcome (DF1041, 2026-12-20):** the `$$` values (150/150/100 mm/s², `$11` 0.01 mm) are the controller's own, and the completed Bottom run took 0.9 % longer than its estimate. The clamp's aluminium feeds leave acceleration untested, so the rankings above are not calibrated yet (DF1050). [Note](2026-12-20-time-model-vs-real-run.md).

### F6. Keep moving through link/cut junctions and reversals in adaptive

- **Value:** med. **Effort:** M.
- **Covered by:** nothing. New row; it is the looped turnaround left open in the AC4b notes.
- **Why:**
  - At 200 mm/s², adaptive's planner time is 1.2–2.0 × its machining time; an upper bound with free junctions took letter-d from 1220 s to 788 s.
  - At the user's 150 mm/s² the loss is larger.
  - CSC (Dubins) links and turn damping were tried and dropped.
  - What industry uses: a small loop or arc in cleared ground at the pass end. This is Fusion's smoothing and the arc links of Dynamic and VoluMill.
- **First step:** after F5, prototype a looped turnaround for Both ways (a teardrop arc inside the cleared tool-centre region). Measure the planner time on the AC4b perf table with the user's accelerations.
- **Outcome (DF1042, 2026-12-20):** measured at the machine's `$$` and 35 planner blocks, and not built. A loop cannot beat stopping on the spot for a reversal. It wins only in GRBL's model, and only with loops of about 0.02 mm: at most 4.5 % on the perf table and 1.4 % on the AC3t program. One way, the default, has almost no reversals; its stops are at the stay-down links' ends. [Notes](../plans/proposal-adaptive-clearing.md#looped-turnaround-df1042).

### F7. Check block rate and serial throughput at export

- **Value:** med for wood, low for aluminium. **Effort:** S–M.
- **Covered by:** nothing. New row.
- **Why:**
  - Adaptive steps are D/30 (`region-adaptive.ts:998`) and its fit tolerance is 0.01 mm (`:2137`), so lines are 0.07–0.14 mm long.
  - 115200 baud carries about 11.5 kB/s, roughly 450–500 lines/s for lines of about 24 characters.
  - At 761 mm/min such lines need about 130 blocks/s, which is fine. At 3000 mm/min in wood they need about 400–700 blocks/s, so the 8-bit planner starves and stutters.
  - Neither `PlannerTimer` (`motion-time.ts:53`, the look-ahead only) nor the virtual transport, which has no baud model, sees this.
- **First step:**
  - Add a bytes-per-second limit to `PlannerTimer`: the baud rate, the line's bytes and character counting.
  - Report "starved" seconds per operation.
  - Where it matters, coarsen the adaptive fit tolerance in proportion to the feed.
- **Outcome (DF1043, 2026-12-20):** built and measured; the premise does not hold. The 15-block look-ahead already holds 0.07 mm lines to about 400 per second at 400 mm/s² (each block must be able to stop at the buffer's end), and adaptive's short lines sit between arcs. No golden operation waits more than 0.5 s, the adaptive pockets at 3000–5000 mm/min under 0.1 s, so the fit tolerance stays. Model and numbers: [grbl.md § Serial throughput](../architecture/grbl.md#serial-throughput-df1043).

### F8. Trim air at cutting feed in open adaptive and other passes

- **Value:** med-low. **Effort:** S–M.
- **Covered by:** DF934 (in SE-d), DF418, DF1001.
- **Why:** open adaptive feeds 745 mm in air against 47 mm for rings. SE-d bundles this fix.
- **First step:** as SE-d.
- **Outcome (SE-d, 2026-12-20):** measured, not built: the air is mostly at pass heads grazing earlier rims, not at the tails; trimming it would make links cut, for 2–3 % of the time ([SE-d notes](../plans/proposal-side-entry.md#se-d-implementation-notes), DF934).

### F9. Feed by engagement on ramps and helices

- **Value:** low. **Effort:** S.
- **Covered by:** DF401 ("needs a real cut").
- **First step:** after AC3t, read the ramp moves' share of the time in the clamp program.

### F10. Slope and bevel geometry residues

- **Value:** low until a part needs it. **Effort:** L.
- **Covered by:** DF716, DF725, DF905.
- **First step:** none now. Wait for a part.

### F11. Tab height per tab and frame-open details

- **Value:** low. **Effort:** S–M.
- **Covered by:** DF965, DF969, DF1000.
- **First step:** none now. Wait for a part.

### F12. Keep spindle speed up on side and adaptive cuts (feeds, but it decides whether F1 and F2 cut well)

- **Value:** med. **Effort:** S.
- **Covered by:** DF993.
- **Why:** side-entry engagement gains are lost if the calculator drops to 6200 rpm, where this spindle has about 40 % of its power.
- **First step:** DF993 before the first real side-pass cut.

## Sources

- Repo plans: [proposal-side-entry.md](../plans/proposal-side-entry.md) (measurements, SE-b notes), [proposal-adaptive-clearing.md](../plans/proposal-adaptive-clearing.md) (AC4b perf table, ACQ2, ACQ10, ACQ12), [proposal-arcs.md](../plans/proposal-arcs.md), [planner-time baseline](2026-12-04-planner-time-baseline.md), [hardening.md](../plans/hardening.md) open rows, [hardening-log.md](../plans/hardening.md#the-log) DF981–DF995.
- [US 7,577,490 B2 on Google Patents](https://patents.google.com/patent/US7577490B2/en): "Active", expiration 2026-12-17 (an assumption, not a legal conclusion).
- On GRBL planner starvation with short, fast segments and character-counting streaming: GRBL interface docs and planner.c comments (mirror: [gitea.psi.ch ecmc_plugin_grbl interface.md](https://gitea.psi.ch/motion/ecmc_plugin_grbl/src/branch/master/doc/markdown/interface.md), [planner.c](https://gitea.psi.ch/motion/ecmc_plugin_grbl/raw/branch/master/grbl/grbl_planner.c)). The figure of 11.5 kB/s at 115200 baud (8N1) is computed here.
- Industry references (Fusion Adaptive, Mastercam Dynamic, FreeCAD Adaptive2d, VoluMill, Vectric, Kiri:Moto) as surveyed in [2026-12-07-adaptive-clearing.md](2026-12-07-adaptive-clearing.md). Nothing new was fetched for them here.
