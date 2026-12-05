# Run: simulation mode (practice on a simulated machine and stock)

Status: accepted (by delegation, 2026-12-05: SMQ1–SMQ12 went unanswered, D100, so the recommended options are **accepted by delegation**; the user may veto; proposed 2026-12-05 for hardening [DF227](../plans/hardening.md#intake-user-feedback-goes-here); [SMQ1–SMQ12](#questions-for-the-user) taken on their recommendations; SM1 done 2026-12-05, [§ Implementation (SM1)](#implementation-sm1); SM2 done 2026-12-05, [§ Implementation (SM2)](#implementation-sm2); SM3 done 2026-12-05, [§ Implementation (SM3)](#implementation-sm3); SM4 done 2026-12-05, [§ Implementation (SM4)](#implementation-sm4); SM4b done 2026-12-05, [§ Implementation (SM4b)](#implementation-sm4b); SM5 done 2026-12-05, [§ Implementation (SM5)](#implementation-sm5); SM5b done 2026-12-05, [§ Implementation (SM5b)](#implementation-sm5b)) · Base: [grbl.md § Virtual machine](../architecture/grbl.md#virtual-machine-task-38) (the GRBL emulator, probe scene, homing scatter), [run-v0.1.md](run-v0.1.md) (machine host, clocks, virtual-machine rules), [run-probing.md](run-probing.md) (the virtual operator's stock and plate), [deviation.md](deviation.md) (the cut map `CutGrid`, `toolProfile`), [cut-state.md](cut-state.md) (already-cut operations), [stock-placement.md](stock-placement.md) (DF198), [run-operations.md](run-operations.md) (DF226) · Safety: [run.md § Safety](run.md#safety) · Terms: [glossary.md](../glossary.md)

**Accepted by delegation (D100); SM1–SM5b done** (on the recommendations; a different answer to SMQ1 reworks the navigator's connection section and `Simulation.tsx` only).

The user (Telegram 2026-12-05): "I think we're missing simulation mode in the Run mode for the user. So the user can jog, zero, home, run the plan, setup/tool changes, but without sending anything to the real machine and even without connecting to it. With something like the Render view from the cnc-code project to see how the real stock is shaped".

## Summary

- **One click to simulate.** Run gets a **Simulate** button beside Connect. It starts the virtual machine (the GRBL emulator DFYOM already has) with no port, no cable and no controller. Every Run control then works as on the real machine: home, jog, Go to, zero, Probe Z, X/Y probing, quick cuts, plans and files, tool and setup changes, holds, Stop, recovery. Nothing ever goes to a serial port ([§ Safety](#safety)).
- **A simulated stock that gets cut.** A **virtual operator** lays the setup's stock on the virtual bed. The machine's **executed motion** (every program line, jog, probe and Go to, including holds and stops part-way) removes material through the tool in the spindle. The Run viewport draws the stock as it is shaped, live, like cnc-code's Render view ([§ Prior art](#prior-art-cnc-codes-render-view)).
- **The model is a column map in the stock frame.** Each grid column of the stock has a material top and a material bottom. Top setups lower the top, bottom setups raise the bottom, and a through cut empties the column. This reuses the exact sweep of the deviation cut map ([`CutGrid`](../../src/core/toolpath/simulate.ts)) incrementally. Side setups and undercuts wait for a tri-dexel model ([SMQ2](#questions-for-the-user)).
- **Mistakes show the way they would.** The stock lies where the operator put it, not where G54 says. A wrong work zero, a forgotten touch-off after a tool change, or a rapid through material therefore cuts the simulated stock wrongly, and each produces a finding.
- **Setup changes carry the stock.** At a plan's setup change the operator turns the same cut stock the way the next setup says (top, bottom, or a tile push) and lays it again.
- **Compare with the design.** The stock can be coloured by deviation from the designed part, using deviation.md's sign convention and threshold (over-cut / under-cut).
- **Agents:** no new tool. The simulated stock is output in `run.status.get`, and a later slice adds one enum value to `design.reference.compare` ([§ Agent API](#agent-api)).

## What exists and what is missing

| Area              | Today (virtual machine)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Missing for a simulation mode                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Getting there     | The navigator's "Connect to" select has Serial port (the default since DF101, not remembered) and Virtual machine; a time scale (1×/10×/100×/Max) for virtual only; then "Connect" ([ui.md § Run-mode safety UI](../conventions/ui.md#run-mode-safety-ui)).                                                                                                                                                                                                                                                                                                               | A visible entry: "Virtual machine" is the second option of a select that defaults to serial, and the name is a developer's word.                                   |
| Machine behaviour | GRBL 1.1 protocol, planner timing, homing in time, soft and hard limits, holds, door, alarms, probing, `$J=` jogs, overrides, check mode ([grbl.md](../architecture/grbl.md#virtual-machine-task-38)); homing scatter and lost steps (RV8); fault hooks; "Simulate a lost connection" ([run-recovery.md](run-recovery.md)).                                                                                                                                                                                                                                               | Nothing for the controller itself.                                                                                                                                 |
| Stock             | **None that persists.** The virtual operator lays the plan's stock only while Set X/Y zero or a probe routine runs (`run.virtual.stock`, 3.2/−1.7 mm off G54, [run-probing.md](run-probing.md#set-xy-zero-rv5)) and the M4 plate only during Probe Z. The run scene draws the toolpaths, dimmed behind the tool (`advancePlayback`), the travel box, the work zero, workholding (DF133) and the holder ghost ([ui.md](../conventions/ui.md)).                                                                                                                             | A stock that stays on the bed, is cut by the motion, and is drawn as cut. A wrong zero or a crash is invisible today.                                              |
| Tools             | The emulator ignores `T`. One tool length; `setToolLength` (DF172) is a test hook. Touch-off on the virtual machine is a "Touch probe" button, not geometry.                                                                                                                                                                                                                                                                                                                                                                                                              | A tool in the virtual spindle with its shape and a length, so a touch-off matters.                                                                                 |
| Spindle           | State only (`M3`/`M5`, `S`, `A:S`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | A finding when the tool enters material with the spindle off.                                                                                                      |
| Setup changes     | A pause between two run jobs; the prompt shows the stock's new orientation as a picture ([plan-v0.2.md § Setup change in Run](plan-v0.2.md#setup-change-in-run)); nothing physical happens.                                                                                                                                                                                                                                                                                                                                                                               | The cut stock turned and laid again.                                                                                                                               |
| Plans             | The virtual machine emulates the machine copy it connected with, so the plan select is locked while it is connected ([run.md § DF178](run.md#a-plan-on-the-open-serial-connection-df178)).                                                                                                                                                                                                                                                                                                                                                                                | Changing the plan restarts the simulation instead of being refused.                                                                                                |
| Material removal  | Offline only: the deviation cut map `simulateHeightmap` (exact per-move sweeps, flat/ball/bull nose/V-bit and chamfer/drill/tapered ball, [deviation.md § S9](deviation.md#implementation-s9-v2)), with the test oracle `Heightmap.sweep` (`src/core/toolpath/testing/oracles.ts`, [plan-v0.3.md § Tests](plan-v0.3.md#tests)) and DF64's `StockHeights` upper bound ([safe-links.md](safe-links.md)). Opposite faces share through columns (V3). `CutGrid.cut` sweeps feed moves only. A surface map heat map exists in Run ([run-surface.md](run-surface.md#heat-map)). | Driven by live motion, rapids included; kept across setups; drawn in 3D.                                                                                           |
| Plan              | No visual stock simulation; [plan.md § Simulation](plan.md#simulation--prediction) is a goal. The deviation viewport colour map is "later" ([deviation.md § Display](deviation.md#display-later)).                                                                                                                                                                                                                                                                                                                                                                        | Out of scope here; Plan can reuse the kernel and the view later ([SMQ11](#questions-for-the-user)).                                                                |
| Safety            | The "Virtual machine · 10×" chip next to the state badge. Virtual connections are open to every source (Q50). The pre-flight runs on virtual too.                                                                                                                                                                                                                                                                                                                                                                                                                         | A presence that cannot be missed (a banner and a frame, not only a chip), wording that differs from the real machine's, and a tested rule that never opens a port. |

## Prior art: cnc-code's Render view

The sibling project `cnc-code` (a hobby G-code generator for a GRBL router, Electron + React + three.js) has a **Render** tab (its `docs/stock-sim.md` and `docs/render-preview.md`; code in `src/core/sim/` and `src/renderer/src/render/`). It shows the finished stock of the whole program, photo-like.

- **Licence:** it declares none (no LICENSE file, no `license` field, `"private": true`), but it is the user's own project, and the user allows copying it into DFYOM ("adopt it too, maybe even copy", Telegram #677; decision D103). Code taken from it is copied or ported under DFYOM's GPL-3.0-or-later, with a provenance comment naming the cnc-code file ([§ Implementation (SM4b)](#implementation-sm4b)).
- **Model:** a 2.5D heightmap (float32 height plus a machined flag per point) starting at the stock top. Undercuts are impossible, and a steep wall becomes a one-cell slope.
- **Grid:** the cell grows from a **point budget**, `max(cell, √(area / maxPoints))`. There are three presets: Fast (0.5 mm, 200 k points), Balanced (0.25 mm, 800 k) and Quality (0.05 mm, 2 M, 2× supersampled and tent-filtered back, so walls land between cells). A memory estimate is shown in its settings.
- **Tools:** flat, ball, V-bit (with an optional flat tip) and drill, each a radial profile lookup table. A straight piece is an exact capsule sweep (point-to-segment distance). Arcs become chords with a sagitta ≤ cell/4, and ramps become pieces changing Z by ≤ half a cell. **Rapids cut too.**
- **Driven by:** the parsed G-code text of the whole program. There is no playhead, animation or scrubbing, and each change re-simulates everything (debounced 250 ms) in a Web Worker with transferable buffers.
- **Drawing:** one vertex per point, each quad split along the diagonal whose heights are closer (smooth rims), and normals by Sobel or central differences. Colours are per material: raw vs machined, e.g. wood raw `#8f7656` / machined `#e6c58f`, with procedural grain in the shader. It uses a shadowed key light, a hemisphere fill and environment reflections. The reference model is a see-through ghost, with **no deviation colouring**.
- **Taken here:** the point budget with a memory estimate ([SMQ4](#questions-for-the-user)), raw vs machined colours, rapids that cut, and the worker with transferable buffers (SM3/SM4, as ideas); the material looks, procedural patterns, Sobel normals and environment reflections (SM4b, ported). The flatter-diagonal triangulation is not taken ([§ Implementation (SM4b)](#implementation-sm4b)). **Done differently:** DFYOM drives the model from the emulator's executed motion live and incrementally, not from the whole text. It keeps top and bottom in one column map across setups, and colours by deviation from the design.

## Model

### Frames and the stock's pose

- **Stock frame:** the plan's stock box with its origin at the stock's lower-left-bottom corner, axes as the part frame (deviation.md's face frames are derived from it). The simulated stock lives here, so it survives setup changes.
- **Pose:** where the virtual operator laid the stock on the bed, as a rigid transform from the stock frame to the **physical** machine frame. It has the setup's orientation (`setupOrientation`, top or bottom up, quarter turns), a translation, and with practice errors a small misplacement and twist ([SMQ5](#questions-for-the-user)). G54 is not the pose. G54 is what the user set; the stock does not care. That is how a wrong zero shows.
- **Physical tool tip** = the emulator's MPos + its slip (homing scatter and lost steps, RV8) − the installed tool's **length offset** (the virtual spindle's `setToolLength`, already in the emulator). Each segment is turned into the stock frame through the inverse pose.

### The column map

The stock is a grid over its footprint (the stock frame's X/Y). Each cell holds:

| Field   | Type    | Meaning                                                                                                                                                     |
| ------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `top`   | float32 | Material top, starts at the stock thickness; lowered by tools from above.                                                                                   |
| `bot`   | float32 | Material bottom, starts at 0; raised by tools from below (a bottom setup's tool comes from below in the stock frame). The column is empty when `top ≤ bot`. |
| `tool`  | uint8   | The index of the tool that last cut the cell (the Tool colours, [§ UI sketch](#ui-sketch)), 0 = raw.                                                        |
| `flags` | uint8   | Finding bits: cut by a rapid, cut with the spindle off.                                                                                                     |

This is a Z-**dexel** with one material interval per column. It represents every top and bottom setup exactly, through cuts included (deviation V3's "through columns" as one model). It cannot represent a pocket cut from the side, a side setup's work, or anything that leaves material over air. Side setups (±X/±Y faces) are cut into their own face map, drawn on that side of the stock and not merged, until a **tri-dexel** slice (columns along X and Y too, [SMQ2](#questions-for-the-user)) if the user needs side work simulated.

### The sweep

- **Kernel:** `CutGrid`'s exact per-segment sweep (`segment`, `toolProfile`) from [deviation.md § S9](deviation.md#implementation-s9-v2), generalised in place (one code path, no second kernel) by:
  - an incremental entry, **one executed segment at a time**;
  - **rapids too**, since a rapid into material cuts and is a finding;
  - a **direction**: lower `top` from above, or raise `bot` from below;
  - a **dirty rectangle** per call for the view.

  The oracle `Heightmap.sweep` stays the independent check.

- **Tool shapes:** whatever `toolProfile` knows: flat, ball and bull nose (`cornerRadius`), chamfer mill / V-bit (angle, tip Ø), drill (point angle), and the tapered ball end mill (DF124). The shank and holder are not swept (a collision with them is [later](#not-in-this-design)).
- **Arcs:** the emulator already splits `G2`/`G3` into chords within `$12` (0.002 mm default), as GRBL does, so the tap sees short straight segments with an error far below any cell. A helix is a run of chords. No arc code is needed in the tap.
- **Ramps and shaped tools:** as S9: a sloped segment of a shaped tool in pieces of ≤ 0.01 mm height, never too deep.
- **Which segments:** every motion the emulator executes, from its planner's executed blocks: program lines, `$J=` jogs (and their cancel point), probe moves up to the latched stop, homing, Go to. A block cut short (feed hold, Stop, reset, alarm, a probe contact) is swept only to the position where it stopped. This is the **motion tap**, a hook in the emulator beside its `trace` (which the host runs with `trace: false`). It emits `{ from, to, rapid, spindleOn }` in machine coordinates.
- **Why motion and not the program text** ([SMQ3](#questions-for-the-user)): the text does not contain the jogs, the probes, a hold's stop point, a resume's lead-in, a quick cut, an external file's own moves, or the overrides. The user asked to "jog, zero, home, run the plan" as on the machine, and only the executed motion covers all of them with one source. It is also the same stream a real controller's status would give, if a real-machine "shadow" view is ever wanted.

### The tool in the virtual spindle

- At the start the spindle holds the **chosen setup's first tool** (the plan) or the tool chosen in the Spindle tab's new "Tool in the spindle" select (library tools; no plan, or a file).
- **At a tool change** the virtual operator installs the tool the program asks for: the plan's tool copy for that operation (the line map, DF225), or a file's `T` matched to a library tool by number. If nothing matches, the tool-change dialog asks "Which tool did you put in?" once per `T`. Continuing records it.
- **Length:** with practice errors on ([SMQ5](#questions-for-the-user)), each installed tool gets a different length offset (seeded, up to ±10 mm). A Z zero kept from the previous tool then cuts too deep or in the air, as on the machine, until the user touches off or probes. With practice errors off every tool has the same length.

### Findings

Recorded on the simulated stock, listed in the simulation panel and marked in the 3D view ([SMQ8](#questions-for-the-user)):

| Finding           | When                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `rapidInMaterial` | A rapid segment lowered a cell (DF224/DF225's rule seen from the other side: the rapid already ran).                                   |
| `spindleOff`      | A segment cut material with the spindle stopped.                                                                                       |
| `outsideStock`    | A feed move below the stock top ran entirely beside the stock (air cut where the program expected material: usually a wrong X/Y zero). |
| `throughBottom`   | The tool reached below the stock bottom (into the virtual spoilboard).                                                                 |

Each finding has the line or the jog, the position, the tool, and the depth into material. The run is **not** stopped: practice goes on, and the findings tell the story afterwards. A finding never becomes an alarm of the emulator; the controller would not know either.

### Resolution and limits

- **Cell from a budget** ([SMQ4](#questions-for-the-user)): the cell is the larger of the preset's cell and √(stock footprint / budget). Presets are **Fast** (0.5 mm, 250 k cells), **Balanced** (0.25 mm, 1 M, the default) and **Fine** (0.1 mm, 4 M = `SIMULATE_CELLS_MAX`). A 300 × 200 mm stock is 0.25 mm in Balanced; an 800 × 400 mm board is 0.57 mm. The settings show the cell and memory.
- **Memory:** 10 bytes per cell in the host (two float32, two uint8), the same again in the renderer for the mesh heights. That is ≈ 20 MB at 1 M cells and ≈ 80 MB at Fine's 4 M.
- **Accuracy:** a cell's height is exact at its centre (S9's sampling); walls alias by up to one cell, as in every Z-map. The deviation colours use deviation.md's edge band to avoid painting that aliasing red.

## Where it runs

- **The model lives in the machine host** (utility process, or the headless worker), beside the emulator: `src/core/run/sim/` (headless, pure, no DOM or Node imports). Reasons:
  - the tap is synchronous with the emulator's clock, so nothing is lost at `Max`;
  - the probe scene can read the cut stock directly, so probing a pocket floor finds the floor;
  - agents and the CLI get it without a window.
- **The host sends dirty tiles** to the windows. The map is split into 64 × 64-cell tiles. A changed tile's `top`/`bot`/`tool` go as transferable buffers in a `simStock` message: at most 10 Hz, coalesced, at most 1 MB/s, with a full snapshot when a window subscribes or reconnects. `RunStatus` carries only the summary (cell, removed volume, findings count, revision).
- **The probe scene** gains a target `stockMap` (the column map behind the pose), replacing the box that `run.virtual.stock` lays today. Probe Z, Set X/Y zero, edge, corner and hole routines, the touch-off readout and surface maps all see the stock as cut. The M4 plate, corner plates and bed height field stay as they are. The bed the stock lies on is a probe surface too: Probe Z and the touch-off off the stock or through a through hole land on it ([§ Implementation (SM5b)](#implementation-sm5b)).

## Flows

### Enter simulation

1. In Run, with no connection open, the navigator's connection section shows **Connect** (with the "Connect to" select, unchanged) and beside it **Simulate** (icon `simulate`, secondary). Without any serial port found, Simulate is the primary button ([SMQ1](#questions-for-the-user)).
2. Simulate opens the virtual machine with the chosen plan's machine copy (or the "Machine" select's library machine without a plan), at the last chosen time scale (default 1×). It needs no port listing, so it is instant.
3. The virtual operator lays the stock of the chosen setup ([SMQ6](#questions-for-the-user)):
   - at the setup's **stock placement** on the travel (DF198) when the plan sets one;
   - else centred on the travel in X/Y, on the bed (Z at the machine's bed height from the travel, as the bed map does).

   The 3D view draws it at once, raw.

4. The machine starts as the real one does: "Needs homing" (or homed, for a machine without homing). The work zero is the one the virtual controller stored last time in this app run (DF167 behaviour); the first time it is 0, at the home corner.
5. Everything then works as on the machine. **Home** moves in time. **Jog** moves the tool, and a jog into the stock cuts it (a finding if the spindle is off). **Zero X/Y/Z, Probe Z, Set X/Y zero, Go to and quick cuts** work, and **Start run** opens the pre-flight. Tool changes and setup changes run their dialogs and wait for Continue. Holds, Stop, overrides and recovery practice all work.

### Watch the stock being cut

- The tool marker moves along the toolpaths as today, and the stock surface follows it. The toolpath lines can be hidden (the existing layer switch) to see only the stock.
- The time scale can change while running (as today). `Max` cuts a program in seconds; the view refreshes at ≤ 10 Hz.
- There is no rewind: this is a machine, not a player. To try again, **Reset stock** or **Restart simulation**.

### Reset

- **Reset stock** (simulation panel): the stock goes back to raw (or to the start state below), laid again where it lies now. Findings are cleared. The machine, homing and G54 are kept.
- **Start state** ([SMQ7](#questions-for-the-user)): **Raw stock**, or **As cut so far** when the part has already-cut operations ([cut-state.md](cut-state.md)). The latter is swept offline from those operations' toolpaths with the same kernel and frames as `simulateHeightmap`, then laid.
- **Restart simulation**: reconnects the virtual machine (as Disconnect then Simulate): not homed, stock raw.
- **Choosing another plan** while simulating asks "Restart the simulation with Plan 2? The simulated stock is reset." and does so. The emulator emulates one machine copy, so a restart is the honest path. It is never a refusal as on the virtual machine today.

### Tool changes

The tool-change dialog is the real one. "Change to _tool_" happens when the user presses Continue (the operator installed it; [§ Tool in the spindle](#the-tool-in-the-virtual-spindle)). "Touch probe" stays for the plate. With the stock map in the probe scene, the touch-off readout and Probe Z work on the real geometry. With practice errors on, a skipped touch-off shows as a too-deep or air cut and an `outsideStock` or depth finding.

### Setup changes carry the stock

- When a setup's run ends and the setup-change prompt opens, the virtual operator **takes the stock off and lays it again for the next setup**:
  - **Turned:** the pose's orientation becomes the next setup's `setupOrientation` (top ↔ bottom, quarter turns). In the column map a bottom setup's tool comes from below in the stock frame, so the work of setup 1 is seen from the other side, through cuts open.
  - **Placed** at the next setup's stock placement (DF198) when set, else at the same corner of the travel as before (a flip about the stock's centre, as an operator turns a board in place).
  - **Tiles** (DF184): a push moves the pose along the tile axis by the setup's push, without turning.
- The prompt's picture is unchanged; the 3D view shows the turned stock with the cut faces where they now are. The user sets the work zero again; nothing about it is automatic.
- **When the turn is not known** (an external file, a plan setup without a direction, a side setup until tri-dexel), the prompt's simulation note asks: "How did you turn the stock?" with **Keep as it is**, **Turn over (left–right)**, **Turn over (front–back)** and **Reset to raw**.
- Side setups: the stock is shown with the side work in its own face map ([§ The column map](#the-column-map)), with a note "Side work is shown on its face, not cut into the top and bottom" until tri-dexel.

### Compare with the design

- The simulation panel's colour select: **Material** (raw stock top vs machined surfaces, the default), **Deviation** (vs the designed part), **Tool** (the tool that last cut each cell).
- **Deviation** reuses deviation.md as is:
  - the part's map per direction (`reference.heightmap` over the evaluated part's mesh placed in the stock frame, the same grid);
  - per cell, simulated minus designed, positive = material left;
  - the threshold (default 0.1 mm) and edge band;
  - over-cut in `--danger`, under-cut in `--info`, neutral within the threshold. This is deviation.md's "Display (later)", built here for Run first.
- Below the select, the summary is deviation's `stats` (95 %, max over-cut, max under-cut, area over) for the live stock, recomputed on demand ("Compare now") and not on every tile, as deviation's own rule is to run on demand.

## UI sketch

- **Navigator, connection section:** "Connect to" select and Connect as today; **Simulate** beside Connect. While simulating, the section reads "Simulation" with the time scale, **Restart simulation** and **Stop simulation** (it disconnects). The Machine and Plan selects stay.
- **Simulation banner:** a full-width strip at the top of the Run viewport (above the 3D view, never overlaying it): "**Simulation** · nothing is sent to a machine · 10×", in the simulation colour (a proposed `--sim` token, a violet chosen so it differs from every safety colour, defined in ui.md with SM1) with a fine diagonal hatch. The viewport gets a 2 px `--sim` frame. In other modes, the toolbar's chip reads "Simulation · 10×" in `--sim` (it reads "Virtual machine" today).
- **Wording:**
  - the pre-flight's primary is "**Start simulation**" (real: "Start on the machine");
  - the run dialogs' titles get a "Simulated" tag;
  - the confirmations that guard real motion stay (they are practice too) and carry the same "Simulated" tag as the run dialogs; their primary keeps its label, so a confirmed action has one name in both (SM1 decision, instead of "(simulated)" in the primary);
  - the hint under Simulate: "Practise on a simulated machine and stock. Nothing is sent to a machine; no machine needs to be connected." (SM1 said "a simulated machine" until the stock existed; SM4 says "machine and stock").
- **Simulation panel:** a tool tab, **Simulation**, first while simulating. SM4 put it in the navigator's tab strip (DF215); since DF228 RL2 it is the dock's first tab, shown only while a simulation with a stock runs and selected the first time it shows in a window ([run-layout.md § Implementation (RL2)](run-layout.md#implementation-rl2)). It is a self-contained panel (`SimulationPanel`), taken over by the dock without changes. It contains:
  - the start state (Raw / As cut so far);
  - **Reset stock**;
  - colour select (Material / Deviation / Tool) with its legend;
  - quality preset (Fast / Balanced / Fine, with the cell and memory);
  - practice errors (on/off, [SMQ5](#questions-for-the-user));
  - "Lay stock at work zero" (the operator moves the stock so G54's corner is exact: a shortcut when practising something else);
  - the findings list (a row selects and frames its marker, as deviation's region rows do).
- **3D view:** the stock as a lit surface.
  - Material colours: the raw top `--vp-stock`; machined surfaces a lighter, less saturated mix of it; sides and the bottom as `--vp-stock` darker. These tokens follow the light and dark themes.
  - The stock box outline stays.
  - Finding markers are small red rings at the position, like the deviation region marker.
  - **Toolpaths** keep their DF225 role colours above the surface, dimmed behind the tool as today.
- **Accessibility:** the banner is a labelled `status` region ("Simulation: nothing is sent to a machine"), announced once on entry. Findings are announced politely, at most one per second. Reduced motion changes nothing in the stock (it is state, not an animation).

## Performance budget

Measured on the enclosure top program (26 185 lines, Ø6 flat, 250 × 200 mm stock), in the [S9 harness](deviation.md#implementation-s9-v2) extended for the tap.

| What              | Budget                                                                                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sweep in the host | The whole program at `Max` takes ≤ 1.2× the emulator alone at Balanced (S9's offline sweep was 175 ms at 0.25 mm). At 1× it is < 2 % of one core.                                                        |
| Tile messages     | ≤ 10 Hz, ≤ 1 MB/s; a full snapshot of 1 M cells (≈ 10 MB) once per subscription.                                                                                                                         |
| Renderer update   | ≤ 4 ms per refresh on the main thread for the changed tiles (height upload plus normals of the touched tiles), so orbiting stays at the display rate.                                                    |
| Frame             | 60 fps orbit at 1 M cells on an M-series Mac. The surface is one height texture per tile, displaced in the vertex shader on a fixed grid mesh, so a tile update is a texture sub-upload, not a new mesh. |
| Idle              | Zero work when no tile changed: no timer, no re-render ([research/2026-11-23-idle-cost.md](../research/2026-11-23-idle-cost.md)).                                                                        |
| Deviation compare | As deviation.md: < 0.5 s for the part's map; the subtraction < 50 ms.                                                                                                                                    |

## Agent API

`tools/list` is at 118,232 of 120,000 chars ([llm-api.md](../architecture/llm-api.md)). Target: **≤ +0.15 K over all slices** ([SMQ10](#questions-for-the-user)).

- **Enter:** no new tool. `run.connection.open { target: 'virtual' }` is the simulation; it lays and cuts the stock whenever a stock is known (a plan, or a library stock via the machine scope's existing arguments). Agents already may command virtual connections (Q50).
- **Read (output only, +0 K):** `run.status.get` → `simulation { cell, removedVolume, findings: [{ kind, line?, at, tool, depth }] (≤ 20, then `more`), revision }`. The map is never in a result (deviation's rule DV-C).
- **Reset:** close and open the connection (restart), or `run.virtual.stock` gains `reset` (internal today, not an agent tool; it stays internal).
- **Compare** (SM7): `design.reference.compare { source: { kind: 'simulation' } }`, one enum value (≈ +0.06 K). Same result shape as `kind: 'plan'`; refused with `run.notSimulating` when no simulation runs.
- Code mode lists the same `run` tools in its own budget; nothing new there.

## Safety

The simulation is the virtual machine under its existing rules ([run-v0.1.md § Safety](run-v0.1.md#safety-v01)); [run.md § Safety](run.md#safety) is not loosened anywhere.

- **Never a serial port.** Simulate constructs only `VirtualGrblTransport`. It does not list ports and never calls the serial port factory. A host invariant (`target: 'virtual'` ⇒ no `SerialTransport`) is enforced and tested: a spy on the factory records zero opens across a whole simulated plan run, tool and setup changes included.
- **One connection per app instance** (unchanged). Simulate is disabled while a real connection is open ("Disconnect from the machine to simulate."), and Connect to a serial port stops the simulation first, after a confirmation that names it. A simulation never becomes a real connection. The simulated stock, G54 and the findings never transfer.
- **Cannot be mistaken:** the banner, the frame, the toolbar chip in every mode, "Start simulation" wording, and the run dialogs' tag. The real machine's wording ("Start on the machine", the port name) never appears while simulating, and the simulation's never appears on a real connection. The e2e checks both ways.
- **Not a promise:** the panel's footer says what is not simulated: cutting forces, deflection, chatter, workholding strength, the holder and shank, chips, and a real spindle's speed. A clean simulation does not prove a real cut ([§ Not in this design](#not-in-this-design)).
- **Agents:** unchanged. The permission policy already allows every source on a connection the host reported as virtual; nothing here applies to a real connection.

## Tests

- **Core, pure (`src/core/run/sim/*.test.ts`):**
  - column-map sweeps against `simulateHeightmap` and the oracle `Heightmap.sweep` within one cell, for each tool shape, top and bottom, arcs as `$12` chords, ramps, through columns;
  - the pose (turns, placement, misplacement), the physical tip with slip and tool length;
  - the dirty rectangles and tiles;
  - each finding kind and its negative.
- **Emulator:** the motion tap:
  - its segments joined equal the trace's executed positions for a program with arcs, holds and a reset mid-block (the stop point, not the block end);
  - jogs and their cancel;
  - probes to the latch;
  - no segment at all in check mode (`$C`).
- **Host on the virtual machine:**
  - a plan's setup run cuts the column map equal (within a cell) to `simulateHeightmap` of the same toolpaths at the same pose and an exact zero;
  - a G54 off by 2 mm moves the cut by 2 mm and gives `outsideStock`;
  - a rapid through the stock gives `rapidInMaterial`;
  - a jog into the stock with the spindle off gives `spindleOff`;
  - a two-setup plan cuts the bottom through and the column empties;
  - Probe Z on a pocket floor reads the floor.
- **Safety:** the serial factory spy (zero opens) on the host and in the e2e; the wording both ways; Simulate disabled with a real connection open (loopback port).
- **Renderer:** `RunMode.test.tsx` (Simulate and its primary rule without ports, the banner, the tab, the findings rows, Reset stock; axe), `sim-surface.test.ts` (tile texture uploads, triangulation, colours by mode).
- **E2E (hidden, `DFYOM_HIDE_WINDOWS=1`):** `run-simulation.e2e.ts` runs the test part's two-setup plan through Simulate: home, zero, Probe Z, run, tool change, setup change, deviation colours, Reset stock. It asserts no serial open and renders `df227-run-simulation-{light,dark}.png`.
- **Performance:** `simulate.perf.ts` extended with the tap budget ([§ Performance budget](#performance-budget)).

## Slices

Priority order. Each slice keeps `npm run check` green, updates this doc and the hardening DF227 row, and can merge on its own.

| Slice | What                                                                                                                                                                                                                                                   | Done when                                                                                                | Status |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ------ |
| SM1   | **Entry and presence:** the Simulate button (primary without ports), the banner, frame and `--sim` token, the wording, Restart and Stop simulation, the plan change restarting the simulation, the never-serial invariant and its tests. No stock yet. | Renderer tests with axe; the serial spy at zero; ui.md amended.                                          | done   |
| SM2   | **Motion tap:** executed segments from the emulator (partial blocks, jogs, probes, homing) with the rapid and spindle flags, in the host.                                                                                                              | Emulator tests against the trace.                                                                        | done   |
| SM3   | **Column map in the host:** the generalised `CutGrid` sweep (incremental, rapids, from below, dirty tiles), the pose and physical tip, the tool in the virtual spindle and the tool-change pick, findings, `run.status.get` → `simulation`.            | Core and host tests above; `tools/list` measured (+0).                                                   | done   |
| SM4   | **The stock in the 3D view:** tile messages, the height-texture surface, Material colours, the Simulation tab with Reset stock, presets and findings.                                                                                                  | Renderer tests; the e2e's run part; the performance budget met.                                          | done   |
| SM4b  | **Render, framing, zero:** cnc-code's material looks (colours per Material, patterns, lighting), Fit on the simulated stock, the remembered quality, "Zero at stock corner" in the Simulation tab and the pre-flight.                                  | Renderer, core and host tests; the e2e Simulate → Home → Zero → run; frame time kept.                    | done   |
| SM5   | **Probing the cut stock:** the `stockMap` probe target replaces `run.virtual.stock`'s box; Probe Z, X/Y routines and touch-off on the real geometry.                                                                                                   | Probe tests on a cut stock; the e2e's Probe Z on a floor.                                                | done   |
| SM5b  | **The bed as a probe surface:** Probe Z and the touch-off beside the stock or through a through hole land on the bed the stock lies on (Z zero on the spoilboard), not `ALARM:5`.                                                                      | Host and stock tests: beside the stock and through a hole → the bed; on the stock and a floor unchanged. | done   |
| SM6   | **Setup changes carry the stock:** re-laying turned per setup, placements, tile pushes, the "How did you turn the stock?" note.                                                                                                                        | Two-setup through-cut test; the e2e's setup change.                                                      | todo   |
| SM7   | **Compare with the design:** Deviation and Tool colours, the stats on demand, `design.reference.compare` `source: simulation`.                                                                                                                         | Deviation tests on the simulated stock; `tools/list` measured (≤ +0.15 K).                               | todo   |
| SM8   | **Practice errors and start state:** misplacement and tool lengths (seeded), "Lay stock at work zero", "As cut so far" from already-cut operations.                                                                                                    | Tests per error; the e2e with errors on.                                                                 | todo   |
| SM9   | **Later:** tri-dexel for side setups and undercuts, holder and shank collisions (DF133's holder), Plan mode reuse (program-text driven, [SMQ11](#questions-for-the-user)).                                                                             | Only if the user wants them.                                                                             | todo   |

## Implementation (SM1)

Built 2026-12-05 (SMQ1 (a), accepted by delegation, D100). No stock yet: the simulation is the virtual machine with its new entry and presence.

- **Entry** (`modes/run/RunNavigator.tsx`, connection section): **Simulate** (icon `simulate`, `lg`) beside **Connect** in one row. Simulate is the section's primary when "Connect to" is Serial port and no port was found; otherwise Connect is. Simulate calls the store's `simulate()`: `run.connection.open { target: 'virtual', planId | machineId, timeScale }` at the store's last time scale, whatever "Connect to" says, without listing ports. The hint under the buttons says what Simulate does ("Practise on a simulated machine. …"); it is Simulate's description in every case. The "Connect to" choice stays as before with its second option renamed **Simulation** (so Connect with it is the same as Simulate).
- **While simulating:** the section shows "Simulation" (icon, `--sim-text`) with "Nothing is sent to a machine.", the time scale, **Restart simulation** (close, then `simulate()` again; not homed) and **Stop simulation** (close), both with the Disconnect gate; "Simulate a lost connection" mid-run as before. There is no Connect while simulating, so a serial connection can only follow a stopped simulation (the one-connection rule; `run.connection.open` refuses a second connection with `run.busy`).
- **On a real connection** Simulate shows disabled under Disconnect, described "Disconnect from the machine to simulate.".
- **Another plan while simulating:** the Plan select stays enabled (outside a run). Choosing another plan asks "Restart the simulation with Plan 2?" ("The simulated machine emulates one plan's machine, so it starts again with this plan's: not homed.", primary "Restart simulation", not destructive), then sets the plan and restarts. Cancel keeps both.
- **Banner and frame** (`modes/run/Simulation.tsx`, `SimulationBanner`, mounted in the shell viewport in Run mode): a 2 rem strip at the top, "**Simulation** · nothing is sent to a machine · 10×" on `--sim-subtle` with a fine 135° hatch of `--sim` at 14 %, a 1 px `--sim` bottom rule, the title in `--sim-text` bold and the scale in mono. The canvas starts below it (`--viewport-inset-top`, as the gCode panel's bottom inset), so it never covers the 3D view. A 2 px `--sim` frame (`pointer-events: none`) lines the whole viewport, the gCode panel included. The banner's `role="status"` region ("Simulation: nothing is sent to a machine") stays mounted in Run mode, so entering is announced once; the scale is visual only.
- **Tag:** `ui/Dialog` gained `DialogTagProvider`: a tag beside the title of every `Dialog` and `ConfirmDialog` below it, outside the title, so accessible names are unchanged. Run mode's navigator, inspector and run dialogs (`SimDialogTag`) pass a "Simulated" pill (`--sim-text` on `--sim-subtle`, `--sim` outline) while simulating.
- **Wording:** the pre-flight's primary "Start simulation" (plan and file; a start at a line keeps "Start at line n", which names no machine); the pre-flight's target "Simulation at 10×"; the toolbar chip "Simulation · 10×" in every mode (`--sim` outline, `--sim-subtle`, `--sim-text`); "The simulation: closes the probe input…", "Start the simulation" in the recovery panel, the command title of `run.connection.open` on the virtual target "Start the simulation". Agent-facing descriptions and the connection kind `'virtual'` are unchanged.
- **Never a serial port** (`core/run/host/host.ts`): every serial open and port listing goes through one guarded `SerialPorts`; while a virtual connection is open or being made it refuses with `internal.unexpected` before the factory. The renderer's `simulate()` never scans ports.
- **Tokens:** `--sim`, `--sim-subtle`, `--sim-text` ([ui.md § Colour](../conventions/ui.md#colour)).
- **Agent API:** nothing; `tools/list` unchanged (118,232 chars on this branch's base).
- **Tests:** `host.test.ts` (a serial spy at zero lists and opens across a simulated plan run with a tool change, the setup change's jog and zero and the next setup's job; a listing asked for meanwhile refused before the spy; the ports reachable again after Stop; a refused virtual connect leaves no guard behind), `RunMode.test.tsx` (Simulate primary without ports and secondary with one, no port scan for it, the chip; the banner region, frame and inset; Restart and Stop; the tag and "Start simulation" in the pre-flight, no real-machine wording; the plan change's confirmation, Cancel, restart with the new plan; Simulate disabled on a serial connection; axe), `tokens.test.ts` (the three tokens in every theme, APCA pairs, the violet ≥ 45° of hue from every safety and feedback colour). The existing renderer tests and e2e specs use the new names ("Simulation", "Stop simulation", "Start simulation").

## Implementation (SM2)

Built 2026-12-05. The motion tap exists in the emulator and the host; nothing consumes it yet (SM3 does), so nothing changes for the user.

- **Emulator** (`core/run/grbl/emulator/motion-tap.ts`, `GrblEmulator.setMotionTap`, `flushMotion`): the executed segments as [grbl.md § Motion tap](../architecture/grbl.md#motion-tap-df227-sm2) specifies: whole blocks, the part a hold, jog cancel, door, probe contact, soft limit, reset or alarm left, the homing cycle in straight pieces, arcs as `$12` chords. A segment carries `from`/`to` in reported MPos, `t0`/`t1`, `kind` (`feed`, `rapid`, `jog`, `probe`, `homing`), `rapid`, `spindleOn`, `spindleRpm`, `tool` (the modal `T`), `tipOffset` and `partial`, so SM3 computes the physical tip as `to + tipOffset` with the slip and tool length of that moment.
- **Decisions:**
  - **Segments in reported MPos plus `tipOffset`,** not the physical tip: the reports and the jog checks speak MPos, and the slip changes at a homing's end, so it travels with each segment.
  - **A synchronous listener, no buffer:** bounded memory by construction (SM3 sweeps each segment as it comes; the doc's "nothing is lost at Max"). No ring buffer: a lagging consumer would have to drop motion, which a stock model cannot afford.
  - **A probe stops at its contact plus the deceleration,** as the machine does (the latch is the contact; the tool goes a few µm further).
  - **The spindle as reported:** a door suspends it only once motion stopped, so the deceleration cuts with it turning.
  - **No line number:** the emulator's line index exists only with the trace on; SM3 attributes findings from the host's own executing-line estimate.
- **Host** (`core/run/host/host.ts`): `MachineHost.onMotion(listener)` returns its unsubscribe. While a listener exists the virtual connection's emulator taps (this connection and the next ones, so a restarted simulation keeps its consumer); at each status report the host flushes the running block, so a long cut follows live at the report rate. Without a listener the emulator has no tap (no cost). A serial connection has no emulator, so no tap; the never-serial guard (SM1) is unchanged.
- **Agent API:** nothing; `tools/list` unchanged.
- **Tests:** `motion-tap.test.ts` (G0/G1 chained with rapids flagged and the trace's line ends as times; G2/G3 chords on the circle, a helix; a feed override changes times only; a hold mid-block gives a partial segment, the resume continues from it; a soft reset mid-block stops at the reset position, not the block end; a soft-limit stop; a jog cancel part-way drops the queued jog; a probe stops at the contact, a miss runs to the target; homing in straight pieces then anchored at the homed position; a reset during homing; spindle, rpm, `T` and tool length; a door's deceleration with the spindle on; `flushMotion`; check mode taps nothing; no tap, a tap set mid-block); every trace sample lies on the tapped path. `host-motion.test.ts` (homing, jogs and a plan run with a tool change: kinds, rapids, spindle and rpm per tool, the chain ending at the reported position; a long block followed live by partial segments; unsubscribing stops the tap; a listener stays across a restart).

## Implementation (SM3)

Built 2026-12-05. The virtual machine cuts a simulated stock in the host and `run.status.get` reports it; nothing draws it yet (SM4), so the user sees no change but an agent reads `simulation`.

- **Sweep** (`core/toolpath/simulate.ts`): `CutGrid` generalised, not duplicated. It takes its storage (`h`, `by`, an `opposite` surface, `marks`), so one kernel serves the offline cut map (`Float64Array`, unchanged results and timings) and the column map (`Float32Array`). A cell write books removal only above the opposite surface (`stats`: cells, deepest and summed removal, touched bounds), and skips cells already at or below the piece's lowest tip.
- **Column map** (`core/run/sim/column-map.ts`, `ColumnMap`): `top` and `under` (= −bottom) as `Float32Array`, the last tool and the finding marks (`MARK_RAPID`, `MARK_SPINDLE_OFF`) as `Uint8Array`, so 10 bytes per cell. Two `CutGrid`s share it: from above on `top`, and from below on `under` with z′ = −z, each bounded by the other surface. A through cut empties the column (top ≤ bottom). There are 64 × 64 dirty tiles (`takeDirtyTiles`, for SM4), a removed volume and a revision. The cell comes from the presets (Balanced 0.25 mm and 1 M cells; Fast 0.5 mm and 250 k; Fine 0.1 mm and 4 M; coarser when a stock exceeds the budget).
- **Simulation** (`core/run/sim/stock-simulation.ts`, `StockSimulation`): a `SimulationSetup` (stock, direction `±z`, rotation, `corner` = MPos of the setup frame's origin, cell, the `T`-numbered tools, the spindle's tool). Each tapped segment's physical tip (`from`/`to` + `tipOffset`) maps to the stock frame through the setup frame. The tool in the spindle sweeps it, and the segment's findings come with the host's line.
- **Plan** (`core/run/sim/plan-setup.ts`): `run.connection.open { target: 'virtual', planId }` lays the plan's first setup. X/Y come from its placement (DF198) or are centred on the travel. The up face sits `STOCK_TOP_MARGIN` (5 mm) plus the workholding's clearance below the travel's top. `prepare` zeroes G54 on that same corner (`prepareWorkZero` = `simulatedStockCorner` + the setup's zero). The machine powers up above the laid stock. The tools are numbered as the export numbers them (1, 2, … in order of first use in the setup).
- **Host** (`core/run/host/host.ts`): a virtual target with `simulation` makes a `StockSimulation` per connection, so Restart simulation and another plan (a new connection) lay the stock raw. The host taps the emulator while a simulation or a listener exists. A Continue at a tool change installs the asked tool (`install(n)`) before the program resumes. `HostStatus.simulation` carries `summary()`: cell, removed volume, the spindle's tool, findings ≤ 20 then `more`, and revision. `run.status.get` passes it through.
- **Findings**, as [§ Findings](#findings), each with `kind`, `motion` (`feed`, `rapid`, `jog`, `probe` or `homing`), `line` (program motion only), `at` (work coordinates), `tool` and `depth`:
  - `rapidInMaterial` and `spindleOff` fire when a segment removed ≥ `FINDING_DEPTH` (0.02 mm). Their depth runs from the material level the motion entered at to its lowest tip, so a plunge flushed in pieces counts whole.
  - `outsideStock` fires for a feed beside the footprint more than 0.02 mm below the up face.
  - `throughBottom` fires when a segment ends past the far face by more than `THROUGH_ALLOWANCE` (1 mm, twice the default breakthrough) plus the tool's point length (a drill's, V-bit's or ball's tip goes deeper by design). The retract from a deep point is not a finding.
  - Consecutive segments of one motion and line merge into one finding at the deepest point.
- **Decisions:**
  - **Line from the host's executing-line estimate:** a `ProgramTracer` stepped lazily to `sent`, then `estimateExecuting` with the emulator's free planner blocks and the segment's WPos (DF84's estimator). It is computed only when a finding needs it. It may trail by one block while an `ok` waits to be pumped.
  - **A probe's overtravel is no finding** (it touches by design); probing still cuts its few µm.
  - **An unknown `T` keeps the tool in the spindle** (the operator can't fit a tool the setup doesn't list); no known tool means no cut.
  - **First setup only, `±z` only, a plan only:** a side setup gets no simulation until tri-dexel (SMQ2). Re-laying at a setup change (per-setup tool tables) is SM6. The library-stock path (no plan) is not built.
  - **Long moves are split** into pieces of max(4 R, 2 mm), so a move's bounding box stays tight. A segment whose reach misses the footprint, or that stays above the up face, returns at once (no cost for air moves).
  - **`prepareWorkZero` follows the stock placement** (DF198) now, where it used to centre always. Simulated and prepared corners are one function, so the zero lies on the laid stock.
- **Performance** (`stock-simulation.perf.ts`, the enclosure top program through the emulator with the tap, Balanced 0.25 mm, 800 k cells, 3 424 s of machine time):
  - The sweep takes 590–840 ms: **0.17–0.25 % of a core at 10×, 0.02 % at 1×**, inside the < 2 % budget.
  - Against the emulator alone (400–640 ms), the whole run at `Max` takes **2.4–2.7×**, not ≤ 1.2×. The emulator is cheaper than S9's budget assumed. The arcs arrive as `$12` chords (111 k segments for 26 k lines), each swept with its own slicing, so the sweep costs about 2× the offline cut map (351 ms).
  - Fast (0.5 mm) costs 290 ms (1.4×). At `Max` this costs time only, never motion.
  - Memory is 10 bytes per cell (8 MB at Balanced) plus the tracer. With no simulation there is no tap and no cost.
- **Agent API:** `run.status.get` → `simulation` (output only); `run.connection.open`'s inputs are unchanged. `tools/list` is unchanged (114,954 chars on its base).
- **Tests:**
  - `column-map.test.ts`: equal to the offline `simulateHeightmap` for flat, ball and V tools (within its Z step); rapids marked; partial pieces; arcs as chords; from below against the offline `-z` map; a through cut empties the column; `pastFar` and overlap; air moves change nothing; dirty tiles; volume; the presets.
  - `stock-simulation.test.ts`: top, bottom and quarter-turned poses; the tip offset; install and no tool; each finding and its negatives (a drill's point, a retract, a plunge in pieces, a probe); merging; the cap of 20 and `more`; reset.
  - `host-simulation.test.ts`: a run cuts with tool 1, finds the rapid at line 8, and Continue installs T2; a jog with the spindle off is a finding without a line; Restart lays raw; no stock means no simulation.
  - `commands.test.ts`: the agent's prepared plan run cuts the stock with no finding.

## Implementation (SM4)

Built 2026-12-05. The Run viewport draws the simulated stock as it is cut, and the Simulation tab shows its read-outs, Reset stock, the quality and the findings.

- **Tile messages** (`core/run/sim/tiles.ts`): a `simTiles` host message carries a header (an id per laid grid, `nu`/`nv`, cell, preset, stock size, the pose as a 3 × 4 stock → MPos matrix, `fromBelow`), the revision, `full`, and the tiles (64 × 64 cells: `top` as `Float32Array`, `under` only when not all 0, `tool` as `Uint8Array`). The host pushes them throttled with the status (100 ms), the oldest dirty tiles within `SIM_TILE_BYTES_PER_S` (1 MB/s, at least one tile a message); the rest stay owed and follow. A full snapshot goes at connect, Reset stock, a preset change, and when a window asks (`run.simSnapshot` IPC: a window that opens mid-simulation). Main forwards them to every window on `dfyom:run.simTiles` (structured clone keeps the typed arrays).
- **Actions:** `simStock { reset | preset | snapshot }` in the host, refused without a stock (`run.state`); the internal command `run.simulation.stock { reset?, preset? }` (not an agent tool, so `tools/list` is unchanged). The preset lays a new grid (`StockSimulation.setPreset`, new id, raw, findings cleared, the revision keeps counting); it is per simulation (SM4b remembers it in the app settings).
- **Window copy** (`renderer/modes/run/sim-stock-store.ts`, `viewport/sim-surface.ts`): one interleaved `Float32Array` (top, under per cell) and the tool bytes, written in place per message; the owed rectangles (or the whole texture after a full message) wait for the next frame. React re-renders only on a new grid; the layer subscribes to the copy.
- **Surface** (`viewport/SimStockLayer.tsx`): one RG32F `DataTexture` (nearest), and an instanced 65 × 65-vertex patch per tile, displaced in the vertex shader (`MeshStandardMaterial.onBeforeCompile`, `texelFetch`), normals from central differences on the GPU. Three draws: the top, the bottom (back faces, `under`) and the four walls (a strip per side, top and bottom heights from the border cells). A column emptied by a through cut is discarded (its vertices meet halfway and the fragment is dropped). An update is one `copyTextureToTexture` (a `texSubImage2D`) per owed tile in `useFrame`, so the CPU cost is the tile copy only; with the frame loop on demand, nothing runs while no tile changes. The pose matrix and the WCO offset place it in the run scene's work frame; the part mesh and the DF158 in-process stock are hidden while it shows, the toolpath lines stay in front of cut floors (polygon offset).
- **Material colours** (`simColours`, replaced by SM4b's looks): raw = `--vp-stock`; machined = it desaturated by half and mixed 45 % to white; the walls 30 % darker. Machined is by height (below the up face or above the bottom face), widened by one cell so the rim reads.
- **Simulation tab** (`modes/run/SimulationPanel.tsx`): Removed (cm³ / in³), Cell, Tool; Reset stock (its hint as the description); Quality (Fast / Balanced / Fine with each one's cell and memory for this stock at 20 B a cell; a change after a cut is confirmed: "Change the simulation quality?"); the findings as rows (kind, line or motion, depth). A row is pressed, its marker grows, the 3D view frames it (the viewport's `focus`, `useRunFocus`) and the gCode panel scrolls to its line. Explanations sit behind the (i) of each title. Findings are announced politely at most once a second (`SimFindingsAnnouncer`, with the banner). Finding markers are red rings drawn on top. The tab is a self-contained panel for the DF228 dock; `Tabs` now falls back to the first tab when the selected one leaves the strip.
- **Prior art:** ideas from cnc-code's Render view (raw vs machined colours, a memory estimate per preset, normals from neighbouring heights), written anew as § Prior art says; the fixed alternating diagonal replaces its flatter-diagonal choice (a fixed mesh cannot choose per quad).
- **Decisions:**
  - **Pushed, not polled:** tiles ride their own channel, separate from the status, so a status without the stock stays small.
  - **Lag at Max:** at 1 MB/s a fast run's view trails the machine and catches up after it; the status (removed volume, findings) is never late.
  - **Drawn at the physical pose** (MPos − WCO), not at the tip-offset frame: the stock lies where the operator put it.
  - **Tab first while simulating:** see § UI sketch.
- **Performance:** the e2e's 10× run at 1280 × 800 (the pocket plan, 100 × 60 mm, Balanced 0.25 mm, 96 k cells): frame intervals p50 8.3 ms, p95 10.2 ms, max 10.4 ms (the 120 Hz display rate), no long task over 3 s of cutting. Idle is no work (no timer; the layer's `useFrame` returns at once with nothing owed).
- **Agent API:** none; `tools/list` is unchanged (114,993 chars).
- **Tests:** `tiles.test.ts` (tile ranges, `under` omitted, the budget and the owed rest, full snapshots, the pose as `toStock`'s inverse, presets); `host-simulation.test.ts` (the full message at connect with the pose, the changed tile after a plunge, Reset stock, preset, snapshot, no stock means no tiles); `sim-surface.test.ts` (apply, owed rectangles, reset, a new grid, the patch and walls, colours, the matrix); `SimulationPanel.test.tsx` (read-outs, (i), quality cost, Reset stock, a preset with and without the confirmation, finding rows → marker and line, the announcer, axe); `Tabs.test.tsx` (the fallback). E2E: `run-simulation.e2e.ts` runs the plan at 10× through the Simulation tab, asserts the removed volume and the revision grow mid-run and after, the pocket's volume within 10 %, Reset stock, and with `DFYOM_SHOTS` takes top and iso captures, both themes, at 1280 × 800 and 1920 × 1080 (held mid-run, and after).

## Implementation (SM4b)

Built 2026-12-05. The simulated stock looks like its material, Fit frames it, the quality is remembered, and a simulation offers "Zero at stock corner".

- **Ported from cnc-code** (the user's own project; copying allowed, D103; each file names its source): from `src/renderer/src/render/looks.ts` the per-material roughness and metalness, and the raw and machined colour pairs (now design tokens); from its render shader the hash, value noise and 3-octave fBm, the wood ring pattern (rings along the stock's length, wavy), the plastic and metal patterns (fine speckle, brushed streaks along X), and Sobel normals (3 × 3 neighbours instead of central differences); from its scene the environment reflections (three's `RoomEnvironment` through `PMREMGenerator`). New here: plywood plies on the walls (veneers ≈ 1.6 mm with dark glue lines, end grain on alternate plies), an MDF fibre pattern, and a cavity term on the top (darker in pockets, by the heights 2 and 6 cells away and the depth below the stock top), which reads depth without a shadow pass.
- **Looks** (`viewport/sim-looks.ts`): the stock's library Material picks a class: `softwood`, `hardwood`, `aluminum` → aluminium, `brass`, `steel`; `sheetGood` → `mdf` when the name says MDF/HDF/particle/chipboard, else `plywood`; `plastic` → `acrylic` when the name says acrylic/PMMA/Plexi/Perspex, else `plastic`; `other` or none → neutral (`--vp-stock`, machined mixed 45 % to white). Each class has `--vp-mat-<class>` (raw) and `--vp-mat-<class>-cut` (machined) in both themes (dark: the light value's lightness × 0.86), a grain colour (cut darkened), roughness, metalness and reflection strength (wood 0.25, MDF 0.2, plastic 0.4, acrylic 0.7, metals 1). Machined is lighter than raw for wood and board and brighter for metal (a fresh cut). Acrylic is opaque (no transmission: a see-through stock would hide the cut).
- **Edges:** the dashed lines on the vertical and bottom edges were the design stock's dashed outline (`StockOutline`) on the simulated stock's faces, not a seam; the outline is hidden while a simulated stock shows.
- **Framing** (`viewport/sim-surface.ts` `simStockBox`, `RunScene.simBox`/`simFrame`): while a simulated stock exists, the viewport's bounds are its box in the work frame (pose + WCO), so Fit frames the stock, not the travel. The first stock of a simulation goes to the iso view on it; a new grid or a new G54 (e.g. Zero at stock corner) fits again.
- **Remembered quality:** the app setting `simQuality` (Fast / Balanced / Fine, default Balanced; a bad value reads as Balanced; [ui.md § Settings](../conventions/ui.md)). The Simulation tab saves it after each change; main's machine client lays it at the next Simulate or Restart (`MachineClient` option `simPreset`, the setup's `preset` and its cell), so no re-grid after connecting.
- **Zero at stock corner** (`modes/run/sim-zero.ts`): `run.connection.open` with a plan computes the setup's work zero on the laid stock (`prepareWorkZero`, the same function `prepare` uses: the stock corner from the virtual operator plus the setup's zero) and the host carries it in the tile header (`workZero`, internal). The Simulation tab shows "Zero at stock corner" next to Reset stock while simulating with that value; it sends `run.workZero.set { axes: x, y, z, values: MPos − target }` (G10 L20, the existing command), gated like the jog panel's zeroing (`runGates(...).workZero`: not while moving, in an alarm or a job). The pre-flight's soft-limit refusal shows the same action as a dialog notice ("The work zero is not on the simulated stock. …") until G54 is on the corner; the check runs again at the new G54. Not offered on a real machine. The zero ignores the homing scatter and tool length, like `prepare`.
- **Decisions:**
  - **No flatter diagonal:** cnc-code splits each quad along the diagonal whose heights are closer. The instanced patch shares vertices and has one index buffer, so a per-quad choice would need six unshared vertices per cell (≈ 6× vertex work) or a geometry shader; the alternating diagonal stays. Sobel normals soften the rims instead.
  - **No shadowed key light:** the cavity term plus the environment gives depth at no extra pass; a shadow map of a displaced surface would need a custom depth material and costs a pass per frame.
  - **UI-only zero:** no agent tool or argument (agents have `prepare`); the target rides the internal tile header.
  - **Wording:** the button is a label; its hint is the description; the dialog notice is a sentence (dialogs may use sentences).
- **Performance:** the e2e's 10× run at 1280 × 800 (Balanced 0.25 mm, 96 k cells): plywood p50 8.3 ms, p95 10.1 ms, p99 10.4 ms; aluminium p50 8.3 ms, p95 10.0 ms, p99 15.5 ms; max 16.7–17.6 ms, no long task (SM4: p50 8.3 ms, p95 10.2 ms). The patterns and cavity cost no measurable frame time at this size.
- **Agent API:** none; `tools/list` is unchanged (114,993 chars).
- **Tests:** `sim-looks.test.ts` (Material → class, every class has a look, tokens in both themes with machined lighter and grain darker, the fallback); `sim-surface.test.ts` (`simStockBox` through a turned pose); `sim-zero.test.ts` (MPos − target, the at-corner tolerance); `SimulationPanel.test.tsx` (a preset change saves `simQuality`; Zero at stock corner offered only with a target and on the virtual machine, its call, the gate); `store.test.ts` (`simQuality` default, refused and fallback values); `commands.test.ts` (the tile header's work zero equals `prepare`'s G54, the zero action gives it; a remembered Fast preset is laid at connect). E2E `run-simulation.e2e.ts`, plywood and aluminium: Simulate, Home, the pre-flight refuses and offers Zero at stock corner, it fixes it, the run cuts the pocket with no findings; Fast survives Restart simulation and is in `settings.json`; with `DFYOM_SHOTS`, `sm4b-{plywood,aluminium}-{mid,done}-{top,iso}-{1280x800,1920x1080}-{light,dark}.png`.

## Implementation (SM5)

Built 2026-12-05. In a simulation every probe sees the simulated stock as cut: Probe Z on a pocket floor reads the floor, a routine with the bit finds a cut wall, and the touch-off readout feels the cut surface.

- **Target** (`core/run/grbl/emulator/probe-scene.ts`): `stockMap { map, tool? }`, asked through a `ProbeSurface` (`touches(profile, p)` in the physical frame); `tool` is the physical tool's profile, else the scene's tip as a profile (`tipProfile`: a cylinder flat, a ball its lower half). The march and bisection of `firstChange` are unchanged.
- **Contact** (`core/run/sim/column-map.ts` `touches`, `highestUnder`; `StockSimulation.touches`, `surfaceUnder`, `box`, `spindleProfile`, `fromStock`): the tip goes into the stock frame through the inverse pose; a column within the tool's radius touches when `tip + surface(d) ≤ top` (from below mirrored, as the sweep), `d` its distance from the axis, emptied columns skipped. A column is its **cell centre**, as the sweep cuts by centres, stretched to the footprint's edge in the border cells. So a tool never touches what it just cut away, a raw stock edge is exact, and a cut wall reads up to one cell beyond the true one (0.25 mm at Balanced). A pointed tip (V-bit, drill) between centres reads by the nearest centres (its cone's rise at up to half a cell diagonal). Heights compare within `PROBE_EPS` (2e-5 mm, above `Float32Array` rounding), so a tool resting where it cut touches.
- **Host** (`core/run/host/host.ts`), on a virtual connection with a simulation:
  - **Probe Z:** the M4 plate lies on the highest material within the tool's radius under the physical tip (`surfaceUnder`, the tool in the virtual spindle; a point without one), its top `plateThickness` above. Nothing under the tool (beside the stock, over a through hole) lays no plate: the seek runs out and GRBL's `ALARM:5` follows (SM5b: the plate lies on the bed instead, [§ Implementation (SM5b)](#implementation-sm5b)). The tool already below the plate's top touches at once (`ALARM:4`).
  - **Routines:** `tool` probes `stockMap` with the bit in the virtual spindle (its real shape: the Ø the user typed only computes the result, so a wrong Ø shows as on the machine); `3d` with the ball tip; `xyzPlate`'s corner plate hooks on the laid stock's raw box (`box()`).
  - **Touch-off readout** (`run.virtual.stock` with `touch`) and **surface map points** see `stockMap` with the bit; the dialog's box is kept but not used. The **bed map** lies under the laid stock's bottom. **The tool setter and the repeatability target are unchanged** (their plates, not the stock).
  - Without a simulation (a virtual connection without a plan's stock) everything is as before: `run.virtual.stock`'s box, the plate on the work zero's reference surface.
- **Overtravel:** the motion tap splits a probe at its contact; the deceleration past it is `overtravel` ([grbl.md § Motion tap](../architecture/grbl.md#motion-tap-df227-sm2)). The simulation does not cut it, nor the way back out along the probe's line from it (`outOfDent`); a move dragging the tool sideways out of it cuts. Otherwise a fast seek's overtravel (≈ 0.13 mm at 300 mm/min) would dent the stock and the slow re-probe read the dent.
- **Decisions:**
  - **The physical tool, not the typed Ø,** touches: the simulation is the machine, the dialog's Ø is the user's claim.
  - **The plate under the tool's footprint** (the probe has no plate size): an operator lays it where the bit is. Probing on a faced or cut surface reads that surface, so `commands.test.ts`'s resumed run now probes the test part's faced top (0.5 mm down), and the agent's Probe Z test jogs over the stock first (the machine powers up at the travel's centre).
  - **Cell centres, not cell squares:** squares would make a tool touch the walls of its own slot (aliasing up to half a cell inward); centres keep the sweep's own rule at the cost of a wall read up to one cell long.
  - **UI:** no change; the dialogs' wording is unchanged.
- **Agent API:** none; `tools/list` is unchanged (114,993 chars).
- **Tests:** `stock-simulation.test.ts` (raw top, edges and corner exact, the body above the tip, the box and `surfaceUnder`; a pocket's floor, its wall within a cell by `firstChange`, no contact with what was cut; a through hole: nothing under it, a seek misses; ball and V-bit surfaces, a V point between centres; a bottom setup; the overtravel and the way back not cut, a sideways drag cut); `probe-scene.test.ts` (`stockMap` asks with the tool or the tip's profile, `tipProfile`); `motion-tap.test.ts` (the probe split at the contact, `overtravel`); `host-simulation.test.ts` (Probe Z on the pocket floor and on the raw top; over the through hole `ALARM:5`, G54 kept; a hole-centre routine with the bit finds the pocket's walls within half a cell; a corner routine on the raw stock exact, nothing cut; the touch readout on the cut floor ignoring the dialog's box; the tool setter unchanged); `commands.test.ts` as above. E2E `run-simulation.e2e.ts` (SM4's run): after the run, Probe Z over the pocket sets G54 Z 6 mm lower.

## Implementation (SM5b)

Built 2026-12-05. For a through cut the user zeros Z on the spoilboard (Z zero = bed). Since SM5 a simulated Probe Z beside the stock or over a through hole missed with `ALARM:5`, because nothing was modelled under it. Now the bed the virtual operator laid the stock on is a probe surface.

- **The bed** (`StockSimulation.bed`): a flat plane at the laid stock's bottom (`box().min[2]`, physical Z), over the whole travel. The stock lies on it in every pose, turned or not: SM3's pose (its up face `STOCK_TOP_MARGIN` plus the setup's workholding clearance below the travel's top) already puts the stock's bottom on the bed. DFYOM models nothing between them: the clearance is a height above the stock, not a spacer.
- **Probe Z** (`host.ts` `probeZ`, `StockSimulation.restUnder`): the plate lies on the highest material under the tool's footprint (SM5, unchanged on the stock and on a cut floor), else on the bed. Beside the stock or over a through hole at least as wide as the tool, G54 Z goes to the bed. With the tool's footprint half over the stock's edge, the plate lies on the stock, as a real plate would. `ALARM:5` is left for a seek that is too short.
- **Touch-off readout** (`touchScene`): the bit lowered beside the stock or through a through hole closes the input at the bed (a `plane` target beside `stockMap`). This is the paper or touch method on the spoilboard.
- **Unchanged:** X/Y routines (edge, corner, hole, boss) still see only the stock. A routine's Z step off the stock is not a case they handle, as on the machine with the plate on the stock. Also unchanged: surface map points, the tool setter and the repeatability target (their own plates), and a bed map, which still probes RV11's warped virtual bed (`virtualBed`, laid under the stock's bottom). The cut itself is unchanged: a through cut's breakthrough into the bed is not modelled as material (`throughBottom` past the allowance, as SM3).
- **Decisions:**
  - **A flat bed at the stock's bottom, not RV11's warped bed:** the simulated stock is a rigid flat box, so the bed under it is flat. With practice errors off ([SMQ5](#questions-for-the-user)) the simulation is exact, so a through cut zeroed on the bed breaks through by exactly its breakthrough. A bed map taken in a simulation still reads the warped field: the two disagree by up to the warp (under 0.8 mm on 800 × 600). One bed for both could come with SM8's practice errors.
  - **Bed holes ignored** ([bed-hole-pattern.md](bed-hole-pattern.md), DF198): a touch plate is far wider than a bolt hole (Ø 6–8 mm on the user's bed) and bridges it, so Probe Z over a hole reads the bed top. The pattern has no hole depth to model a bit probing into one, and only the bit's touch-off over a hole could tell. So the bed is solid everywhere.
  - **No workholding under the stock:** spacers or a fixture plate are not in the plan's model. When they are, the bed is the stock's bottom minus their height.
  - **UI:** no change; no string changed.
- **Agent API:** none; `tools/list` is unchanged (the `run.machine` Probe Z description still says "A miss is ALARM:5", true on a real machine).
- **Tests:** `stock-simulation.test.ts`: `bed` at the stock's bottom for a top and a bottom setup; `restUnder` on the raw top, half over the edge, on a pocket floor (unchanged) and beside the stock and over a through hole (the bed). `host-simulation.test.ts`: Probe Z over the through hole and beside the stock sets G54 Z on the bed, half over the edge on the stock, no finding; the touch readout closes at the bed in the hole and beside the stock, not 0.1 mm above. SM5's tests on the floor and the raw top are unchanged. The e2e is not extended: its test part has no through hole, and Probe Z beside the stock is covered in the host.

## Not in this design

- Cutting physics (forces, deflection, chatter, burn), chips, sound.
- Holder, shank, collet and clamp collisions (DF133's guard already keeps jogs off clamps; a swept-holder check is SM9).
- Rewind and scrubbing (a live machine has none; Plan's later reuse could have them).
- Keeping a simulated stock across app restarts ([SMQ12](#questions-for-the-user)).
- A "shadow" stock for a real connection driven by its status reports (possible from the same tap shape, not asked for).

## Questions for the user

Numbered SMQ for this doc (MQ, SQ, OQ and the others are taken). "SMQ1 ok" takes the recommendation; "all ok" takes every one.

1. **SMQ1 – How you get in.** (a) **A Simulate button beside Connect (the primary one when no serial port is found); "Virtual machine" is renamed "Simulation" everywhere in the UI.** (b) Only rename the select's option. (c) A fourth mode in the mode switcher (Design / Plan / Simulate / Run). _Recommendation: (a)._ One click without a port is what "without connecting" asks for. A separate mode would duplicate every Run panel, and the point is that everything works as in Run.
2. **SMQ2 – Stock model.** (a) **Column map in the stock frame (material top and bottom per cell): exact for top and bottom setups and through cuts; side setups shown on their own face until tri-dexel.** (b) Tri-dexel (columns along X, Y and Z) from the start. (c) A height map per setup, starting raw each setup. _Recommendation: (a)._ Your work is top and bottom setups and tiles. (a) reuses the deviation sweep as is, and (b) can follow without changing the flows. (c) cannot carry a cut stock through a flip.
3. **SMQ3 – What drives the cut.** (a) **The virtual machine's executed motion (programs, jogs, probes, Go to, holds and stops part-way).** (b) The program text up to the executing line. _Recommendation: (a)._ Only (a) cuts a jog into the stock, stops where a Stop stopped, and shows a wrong zero.
4. **SMQ4 – Resolution.** (a) **A cell from a budget: presets Fast 0.5 mm / Balanced 0.25 mm, 1 M cells (default) / Fine 0.1 mm, 4 M; coarser on big stock; cell and memory shown.** (b) Fixed 0.5 mm, as the deviation check. _Recommendation: (a)._ A V-bit engraving or a 1/8″ slot needs 0.25 mm to read well. The budget keeps a 1 m board responsive.
5. **SMQ5 – How honest the virtual operator is.** (a) Exact: the stock lies exactly where it is laid, and every tool has the same length. (b) Realistic: a few mm of misplacement and a small twist, and a different length per tool, so probing and touch-off matter. (c) **A "Practice errors" switch, off by default.** _Recommendation: (c)._ Off for checking a plan's result, on for practising the machine routine.
6. **SMQ6 – Where the stock lies at the start.** (a) **At the setup's stock placement (DF198) when set, else centred on the travel; "Lay stock at work zero" moves it under G54 on request.** (b) Always under the current work zero. _Recommendation: (a)._ With (b) zeroing could never be wrong, which hides the mistakes the simulation is for.
7. **SMQ7 – Start state.** (a) **Raw stock, with "As cut so far" offered when the part has already-cut operations.** (b) Always raw. _Recommendation: (a)._ It matches cut-state: adding a pocket to a finished part is simulated on the finished part.
8. **SMQ8 – A rapid or a spindle-off cut through material.** (a) **Cut it, record a finding with a marker, keep running.** (b) Stop the simulation like a crash (an alarm). (c) Ignore. _Recommendation: (a)._ The controller would not stop either; the findings list says what would have broken. A "stop at the first finding" switch can follow.
9. **SMQ9 – Colours.** (a) **Material (raw vs machined, default), Deviation from the design (over-cut / under-cut, deviation.md's threshold), Tool (last tool per cell).** (b) Material only. _Recommendation: (a)._ Deviation is the "how is the real stock shaped" check against the design; Tool shows which bit left a step.
10. **SMQ10 – Agent API.** (a) **No new tool: the virtual connection simulates, `run.status.get` returns the summary, `design.reference.compare` gets `source: simulation` (≈ +0.06 K).** (b) New `run.sim.*` tools (≈ +1 K). _Recommendation: (a)._ The list is 1.8 K under its budget, and agents already drive the virtual machine fully.
11. **SMQ11 – Plan mode.** (a) **Later: Plan reuses the kernel and the view, driven by the program text (with a scrubber).** (b) Now, with Run. _Recommendation: (a)._ Run is what you asked for. Plan's version needs no machine and can follow once the view exists.
12. **SMQ12 – Keeping the simulated stock.** (a) **In memory per simulation; lost on Restart or quit.** (b) Saved with the project. _Recommendation: (a)._ No document change from a simulation, and "As cut so far" rebuilds the real state from the cut marks.
