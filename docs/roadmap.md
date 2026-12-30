# Roadmap

Status: accepted

Milestones are vertical slices through all three modes. A milestone lists the docs that must be `accepted` before its implementation starts.

**Now: [alpha 0.7](plans/alpha.md)**, the first release: programs that can be trusted and files that stay readable. It adds few functions; its plan says what is in it, what is not and what follows. Beside it there is **DFYSM**, a stable copy of the app with its own name and data, frozen before the files change ([alpha plan, stage 3](plans/alpha.md#stage-3--freeze-dfysm)).

- **Done:** v0.1 to v0.6, code mode and the Plan workbench. Their sections below keep the goals and decisions of their time; what the app does today is in the entry pages of [Design](modes/design.md), [Plan](modes/plan.md) and [Run](modes/run.md).
- **After the alpha:** the [stages](#stages-after-the-alpha), then [Later](#later-unordered).

## v0.1 – 2.5D basics to the virtual machine

**Done 2026-11-21.**

**Goal:** prove the whole pipeline with the simplest geometry. Tasks and status: [plans/v0.1.md](plans/archive/v0.1.md).

1. **Design:** rectangular stock from a library; facing, pocket (with inside corner radius), drilling, profile with tabs; values are [quantities](architecture/quantities.md).
2. **Plan:** one setup, one concrete tool per operation, basic passes; gCode export for GRBL ([ADR 0013](decisions/0013-grbl-first-controller.md)).
   - Feeds-and-speeds calculator (surface speed, chip thinning, power) suggesting values when no preset fits ([feeds-speeds.md](architecture/feeds-speeds.md)).
3. **Run:** stream the gCode to the **virtual machine** (GRBL emulator) and show progress.
4. **Cross-cutting:** command layer with undo ([commands.md](architecture/commands.md)), save/open ([persistence.md](architecture/persistence.md)), MCP + CLI access to everything above ([llm-api.md](architecture/llm-api.md)).

Docs to accept first: [quantities](architecture/quantities.md), [geometry](architecture/geometry.md) (kernel decided: [ADR 0007](decisions/0007-layered-geometry-without-brep-kernel.md)), [commands](architecture/commands.md), [persistence](architecture/persistence.md), [design mode](modes/design.md) (v0.1 operations only), plan-mode subset, virtual-machine spec, UI guidelines.

Out of scope: multiple setups, optimization, simulation beyond previews, carving, real machines.

## Direction

From user direction D15 (2026-11-21), accepted with the v0.2 review (D18, 2026-11-22). Goal: a fully working app ready for real work. Milestones take the **shortest path to the full CAM cycle with a reference model**: import a 3D model (STL, then STEP) as a reference, place it on the stock, recreate it in Design with typical operations, Plan it, Run it on the virtual machine. Recreating a reference proves the workflow, and designing complex parts from scratch follows from it. Assistance (align, size, snap, suggested operations) makes recreation fast. Verification order: automated tests for every step and the whole cycle first (golden-path e2e on the virtual machine, hidden windows), then the user by hand and on a real machine, then the user guiding LLM agents through real projects via the agent API and CLI.

## v0.2 – Faces, setups, placement, tools

**Done 2026-11-22.**

Scope from decisions D8–D17, accepted with the v0.2 review (D18, 2026-11-22); visuals approved (D25, 2026-11-22). Tasks, exit criteria and status: [plans/v0.2.md](plans/archive/v0.2.md).

**Goal:** design and machine parts from more than one side, place features where a drawing dimensions them, and choose tools while designing; plus the first step of the reference cycle.

1. **Strategy editing phase 2** (deferred from v0.1 as high priority, D3): plan-only edits of the design snapshot in the inspector and the plan scene drawing the plan's snapshot part. Phase 1 (strategy parameters and "Show calculation") is done ([ui.md](conventions/ui.md#plan-mode-task-37)).
2. **Faces** (D10): operations target any ±X/±Y/±Z face; face picking in the viewport ([design-v0.2.md](modes/design-v0.2.md#faces-and-face-targets), [geometry.md § Non-top faces](architecture/geometry.md#non-top-faces-v02)).
3. **Placement anchors** (Q13 → D16): positions by one of nine points of the feature's bounding box ([design-v0.2.md](modes/design-v0.2.md#placement-anchors)).
4. **Tools in Design** (D11): each operation has a generalized or library tool, chosen automatically on Apply unless the user locked it ([design-v0.2.md](modes/design-v0.2.md#operation-tool)).
5. **Apply** (D13, D14, Q18 → D16): edits commit live; tool choice, draft plans and toolpaths wait for Enter or the "Apply N" button ([apply.md](architecture/apply.md)).
6. **Several setups** (D10, Q15 → D16): Plan derives one setup per approach direction, export per setup, a setup-change prompt in Run; no workholding and no in-process stock yet ([plan-v0.2.md](modes/plan-v0.2.md)).
7. **Reference model, core** (D15, kept in v0.2 by D17): STL import as a ghost stored with the project, placement, fit to stock, visibility; never affects geometry ([reference-model.md](modes/reference-model.md)).
8. **Spike S1** for v0.3: choose the 2D offset and boolean library (lines and arcs) and record it in an ADR.

Docs accepted first (2026-11-22): [design-v0.2.md](modes/design-v0.2.md), [plan-v0.2.md](modes/plan-v0.2.md), [apply.md](architecture/apply.md) ([ADR 0020](decisions/0020-apply-defers-derived-work.md)), [reference-model.md](modes/reference-model.md), [geometry.md § Non-top faces](architecture/geometry.md#non-top-faces-v02), and the [ui.md](conventions/ui.md#design-and-plan-controls-v02) and [persistence.md](architecture/persistence.md#assets-and-references-v02) amendments.

Out of scope: general shapes, Shape Editor and SVG (v0.3); workholding and in-process stock; walls as face targets; user planes; STEP import; measure and snap.

## v0.3 – Shapes

**Done 2026-11-22** (docs accepted the same day, D29). Split from v0.2 by D16 (Q14), accepted with the v0.2 review (D18). Named shapes of lines and arcs on any face, cut `inside`, `outside` or on the centreline (Q12): general loops in geometry and toolpaths (pocket clearing with islands, profiles with free-form tabs; free-form floor fillets deferred, Q16), a Shape Editor from primitives with booleans, SVG import with an import report, and shape rotation. Starts from the 2D library chosen by spike S1. Toward the [direction](#direction): **measure and snap to the reference**, since snapping needs shapes and anchors.

Tasks, exit criteria (the user's enclosure recreated with its real outline) and status: [plans/v0.3.md](plans/archive/v0.3.md). Docs accepted first (2026-11-22, D29): [design-v0.3.md](modes/design-v0.3.md), [plan-v0.3.md](modes/plan-v0.3.md), [architecture/shapes.md](architecture/shapes.md) and [ADR 0019](decisions/0019-2d-geometry-library.md); the [ui.md](conventions/ui.md) amendment for the Shape Editor follows before the Shape UI tasks (plan task 1.5). A parallel UI lane (D27, 2026-11-22): the [library window](conventions/ui-library-window.md) (B24) and the [view cube](conventions/ui-view-cube.md) (B25). Right after v0.3: hole-type [features](modes/features.md) (B23, D27).

## v0.4 – Features

**Done 2026-11-22** (accepted the same day, D34: every recommendation of Q28–Q35, ISO metric from M1.6). Hole-type features (B23, D27) as planned right after v0.3: the feature model of [features.md](modes/features.md) (owned operations, read-only, removed only with their feature, D26), the **hole** feature (simple, counterbore, countersink) with ISO metric fastener tables (D30 Q7), the **chamfer operation** on circular edges with a **chamfer mill / V-bit** tool type (D30 Q12) for countersinks, and **Clones** in their first version (one face, source orientation kept, stable numbering; D30). Bounded to about v0.3's size: edge chamfers along shapes, the Field info views framework (D30 Q11), clone rotation, decorative patterns and inch tables come later.

Tasks, exit criteria (a lid for the v0.3 enclosure: countersunk and counterbored holes repeated by Clones) and answered questions: [plans/v0.4.md](plans/archive/v0.4.md). Docs to accept first: [design-v0.4.md](modes/design-v0.4.md), [plan-v0.4.md](modes/plan-v0.4.md), [features.md](modes/features.md) (feature model and Clones), a [ui.md](conventions/ui.md) amendment, and the `tools/list` budget decision in [llm-api.md](architecture/llm-api.md).

## Hardening – make existing features work well

**Its plan is closed**; the backlog it started goes on. Right after v0.4 (2026-11-22), user direction D43: find and fix bugs, improve UX and AX (agentic experience) and interact with a real machine, driven by the user's dogfood feedback. No new modelling features; the fixes to existing features from the LLM-first test move in from the follow-up below. Toward the [direction](#direction)'s second verification step (the user by hand and on a real machine): the serial connection to a GRBL controller behind an accepted [safety spec](modes/run.md#safety).

Tasks, exit criteria (the user cuts the v0.4 lid on their machine using only the app, and an agent over MCP designs one variant), and questions Q49–Q57: the [closed plan](plans/archive/hardening-plan.md). What is open: the backlog, [plans/hardening.md](plans/hardening.md).

## v0.4 follow-up – LLM-first gaps (accepted)

**Accepted** by delegation (D70, 2026-11-26; proposed 2026-11-22); built except the real-agent rerun X3. After v0.4 and the [hardening](#hardening--make-existing-features-work-well) milestone, before v0.5: the user asked to investigate and fix the findings of the [LLM-first black-box test](plans/v0.4-llm-first.md#source) of the installed v0.3.2 app over MCP. Toward the [direction](#direction)'s last verification step (the user guiding agents through real projects) and real-machine readiness: an agent with the MCP tools only must take a reference model to safe programs and measure the result itself.

1. **Workholding** per setup (toe clamps, vise, screws, blocks, spoilboard / fixture plate, tape / vacuum): keep-out in toolpaths, links that hop over clamps, clearance from the highest item, a collision check of every move that guards the export ([workholding.md](modes/workholding.md)).
2. **Reference query** for agents: depth levels, sections as shapes in one call, circular hole detection; taken into hardening as DF60 ([reference-tools.md](modes/reference-tools.md), levels and section → shape implemented).
3. **Shape offset and placement scale**, partial-depth profiles (rabbets) and less DFM noise in waste ([design-llm-first.md](modes/design-llm-first.md)).
4. **Deviation check** of the evaluated part or the simulated cut against the reference (the design source in DF60, [reference-tools.md § Compare](modes/reference-tools.md#3-compare); the simulated cut in [deviation.md](modes/deviation.md)).
5. Agent API fixes from the test: result sizes, `job.wait` at tool changes, frames in the primer and the program header, the launcher, robust region offsets.

Tasks, exit criteria (an agent with MCP only recreates the enclosure base with four toe clamps, and the app measures the deviation) and questions Q37–Q46 (Q36, the slot, answered by the user): [plans/v0.4-llm-first.md](plans/v0.4-llm-first.md).

## v0.5 – Run: machine setup assistance

**Done** (closed 2026-11-28 on the virtual machine; accepted by delegation D88, proposed 2026-11-27 from the user's TG #481, started beside hardening's X1 and the follow-up's X3 per [Q216](plans/archive/v0.5-run.md#questions-for-the-user); Q220, the probing gear, is still open with the user). The steps left for the user's real machine: [plans/v0.5-run.md § Outcome](plans/archive/v0.5-run.md#outcome). The user asked for the next focus on Run mode: spindle control while jogging, calibration cuts on the open stock, a settings section, X/Y probing, the real work area with margins, homing repeatability, assistance setting the X/Y work zero (probing or touching the stock's edge), checking the stock's alignment (corners, edges, a perimeter trace with a gap), and surface probing with Z compensation (stock maps per setup, a reusable bed map). Toward the [direction](#direction)'s real-machine readiness. Uses only GRBL 1.1 (`G38.2`–`G38.5`, `$J=`, real-time overrides); no `$x=` writes.

Items with what exists and the gap, slices RV0–RV11, exit criteria and questions Q216–Q229: [plans/v0.5-run.md](plans/archive/v0.5-run.md).

## v0.6 – Import: DXF and STEP (accepted)

**Built** (proposed and accepted 2026-11-30, from the user's request to reference DXF or STEP files, with a wooden box job as the example; every recommendation of IQ1–IQ14 taken). DXF drawings into shapes (own parser, polyline arc fitting, layers mapped to suggested operations), STEP models as reference models through `occt-import-js` at import time with 2.5D recognition into suggested operations, both linked to their source file with "Update from file". Slices IM0–IM10, exit criteria and questions IQ1–IQ14 (answered): [plans/v0.6-import.md](plans/archive/v0.6-import.md); design: [modes/import.md](modes/import.md).

## Code mode – code execution over MCP (accepted)

**Accepted** (proposed 2026-12-01 from the developer's request TG #554 to replace the per-command MCP listing, at its 120 K budget; every recommendation of CQ1–CQ8 accepted the same day, TG #559). Agents discover a generated, typed `dfyom` API (`api_search`, `dfyom://api/…`) and run JavaScript against it (`execute`, `execute_read`) in a QuickJS-wasm sandbox in a worker; a small set of classic tools stays for session setup, stop and the runs. C0–C4 done 2026-12-01: code mode is the default listing (`dfyom mcp --tools code|all`, 17.9 K chars; the classic listing behind `--tools all`). C5 measured both in Claude Code: code mode halves the turns on the X3 task but saves only 20 % of tokens and costs more on small tasks, so the classic listing stays (CQ7); fixes and the default listing question (CQ9) are C7 ([note](research/2026-12-01-code-mode-measurements.md)); C7's fixes are done (2026-12-02), its re-measure waits on CQ9. Slices C0–C6, measurements and questions: [plans/proposal-code-execution-mcp.md](plans/proposal-code-execution-mcp.md).

## Plan workbench (accepted)

**Built** (accepted by the user 2026-12-06, proposed the same day from the user's request; PQ1–PQ8 on the recommendations). Selecting a plan operation puts its cutting at the centre: a drawing with movable dimensions, a simulation and the 3D view as canvas views, and a Passes/Feeds/Presets dock; Design produces operations, Plan produces passes (each setup owns its passes, shareable across operations with per-target overrides; roughing leaves Design), feeds levels, ranked presets, decorative finishes and a learning layer. Design and questions PQ1–PQ8: [plans/proposal-plan-workbench.md](plans/proposal-plan-workbench.md); progress: [plans/archive/plan-workbench.md](plans/archive/plan-workbench.md).

## Stages after the alpha

The order is in [plans/next.md](plans/next.md); this section holds each stage's goal, the user's decisions, what is open and when it is done. Single items are rows of the [backlog](plans/hardening.md#open-items) with the stage as their gate. How each stage went until 2026-12-26: [archive](plans/archive/stages-2026-12.md).

- **0b Chamfers and the part as cut** (user TG #1151): done. Later: RE9, a ball end mill for edges no V-bit bevels ([proposal](plans/proposal-real-edges.md)); the rest of DF1345; necks and corners in In process (DF1401).
- **0c Facing patterns** (accepted 2026-12-24, TG #1256, FPQ1–FPQ5 answered; the user called them important): FP1–FP6 built. Open: perlage by touch spots and brushing with the spindle off wait for a try on the machine; DF1367, DF1368. Done when the user has cut each pattern on scrap and kept the ones they like.
- **2 Toolpath engine**: shorter, steadier cutting from the stock model. Open: side entry (DF985, user TG #1123; DF1031), DF1100, the pace check at wood feeds (DF1050), the adaptive test cut (DF1044). Trochoidal channels (DF1040) only after TQ1 (patent status) and TQ2. Measured and not built now: DF401, DF402, DF416–DF418. Done when the reference parts take less time and air feed with clean oracles.
- **2a Near-optimal paths** (user TG #1164, 2026-12-22: the project's main selling point, a stage of its own): paths planned for the shortest time within the limits, from the known stock. Open: OP5 (DF1154), OP6's button (DF1155, in the alpha), OP7 after DF1044 (DF1156), DF1159, DF1426–DF1429. OQ1 is decided provisionally, to be confirmed after a test cut; the stage's place, with OP1–OP3 ahead of the rest of stage 2, is proposed (OQ4). Done when the measured slope pocket, roughing and finish, goes from 279 to about 155 s (estimate after OP2), no reference part is slower and the oracles are clean.
- **3 Workshop features**: what real jobs still miss. Open: run one operation or pass (DF992, user TG #1129; design accepted, RNQ1–RNQ3 taken as recommended 2026-12-29), DF1250. Each one is done when it is planned, simulated and covered by an e2e.
- **4 Laser** (accepted 2026-12-14): etch marks, then labels. Open: the laser measured and tried on the user's machine (DF234); LSQ3, the red pointer is probably about 2 mm beside the beam, to be measured with a burnt cross (DF823); then text marks (DF835). Done when marks are etched on the user's machine.
- **4a Shapes in features** (user TG #1254): Mark, Engraved pattern and Pattern follow shapes: done. The SVG artwork proposal (DF1264–DF1267) is parked: the user meant the shape choice. Later: tabs for a through outline (DF1371).
- **5 Fits and repeats** (FRQ1–FRQ5 taken as (a) 2026-12-17): done; DF874 is left.
- **6 UX round**: one design pass over everything new. Open: DF920–DF924, the next batches of U9, and the other rows with this gate. Done when the review is done with no S1 or S2 open.
- **6a Dogfood list, December**: what the user met while cutting the first two-sided part. Open: DF1219 with DF1260, DF1263, DF1328 and DF1432 (KEQ1–KEQ5 taken as recommended), DF1239, DF1240, DF1333, DF1400, DF1414, DF1416.
- **7 Stock and part** (user TG #1050, accepted 2026-12-18, PFQ answered): the part a frame inside its stock, the waste used by toolpaths. PF0–PF7 done. Open: PF8, DF927–DF929; DF934 is measured and left.
- **7a Tool stickout** (user TG #1093, TSQ1–TSQ4 all (a)): done.
- **8 V-carving and inlay**: V-carving with a V-bit, then inlay pairs (plug and pocket). Not designed yet; done by the criteria of its design.
- **9 Materials** (DF701): a good first cut in any common material, 304 stainless for cutting and laser among the first. Done by the criteria of its design.

### Why this order

- Stage 2 comes before features because the user put the stock model and its optimisation engine above small items (2026-12-07).
- Facing patterns come directly after the chamfers (accepted 2026-12-24).
- Laser comes before the UX round by the user's decision (2026-12-13).
- Fits and repeats before the UX round, and V-carving and inlay between it and Materials: assumed 2026-12-14 on a recommendation the user has not answered (Q258).
- Stock and part goes right after the UX round and ahead of V-carving because it changes the stock model's inputs and what the engine may cut; proposed 2026-12-18, the user can move it.
- Tool stickout comes after Stock and part and before V-carving because it is small and shows at every tool change; proposed 2026-12-19, the user can move it.
- Materials come last by the user's request (2026-12-13: not a priority, probably not before the end of the year).

## Later (unordered)

Not built, and without a place in the order.

### Run: devices and automation

The long-term direction of Run beyond sending programs. None of it is built or designed yet; whatever moves a real machine falls under [Run § Safety](modes/run.md#safety) first.

- **Sensors:** cameras, vibration, temperature, weight and pressure, distance, power consumption, flow, encoders, an external RPM monitor.
- **Actuators:** servos, solenoids, relays, alarms; usually reached through external controllers (MCUs) that the app talks to.
- **Noticing trouble:** chatter, loose parts, cutting air where the tool should cut, collisions; machine vision for people and foreign objects.
- **More from the machine:** external tool changers; coolant, mist, compressed air, dust extraction, vacuum table and ventilation ([a first draft of the outputs](modes/coolant-outputs.md)).
- **Lights-out cycles:** automatic setup changes, taking out finished parts, new stock.
- **Measuring and calibration:** resonant frequencies, motor load, thermal behaviour, tolerances.
- **Automations:** scripts (JS, TS, Python, Lua) by users or agents, and an agent session that watches a run ([llm-api.md](architecture/llm-api.md)).

### Plan: prediction

Finding chatter, a weak hold or a thin wall before cutting. Stock that is cut apart on the way, its pieces placed on their own in later setups.

### Design: vectors

V-carving is [stage 8](#stages-after-the-alpha); vector reliefs and tracing raster images to vectors have no place yet ([geometry.md § Carving and engraving](architecture/geometry.md#carving-and-engraving-vector-based)).

### Smaller items

Low priority: plan warnings, feeds messages and lock reasons in the project's unit system through a message catalogue, as DFM warnings already are (deferred from v0.1 on 2026-11-21; today they are English with canonical units, [plan-v0.1.md](modes/plan-v0.1.md#implementation-task-314)).

From the stages' list: rotary axis (SM-12), a part as a fixture (DF281), X/Y probing with the offset 3D probe, machine types (DF37), more pattern generators (DF92), saved agent scripts ([code mode](plans/proposal-code-execution-mcp.md) C6), text TX3 ([text.md](modes/text.md)).

**Special cutters** (keyhole, T-slot, dovetail, thread mill, tap, spot drill (a V-bit [spots](modes/design.md#spot-df1294) already), reamer, surfacing, form tools): not a priority by the user's decision (2026-12-15); first the engine work they need (cutter shapes beyond flat, ball and V; undercuts in the stock model and its checks).
