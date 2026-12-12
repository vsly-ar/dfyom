# Proposal: scratch outline – a shallow witness cut that checks the stock and the zero

Status: accepted (proposed 2026-12-11 from the user's request, Telegram 2026-12-12; slices **SO**, questions **SOQ**; the recommendations were taken 2026-12-12 without a reply from the user (D-so-1: [SOQ1–SOQ12](#questions-for-the-user) option (a), SOQ13 (b)); the user may still change any of them; progress in [§ Slices](#slices)) · Builds on: [run-quick-cuts.md](../modes/run-quick-cuts.md) (DF219: program, post, checks, Start, preview), [run-tool-setter-outline.md § R3](../modes/run-tool-setter-outline.md#r3--trace-outline-in-the-pre-flight) (Trace outline: the same idea with the spindle off), [alignment.md § Check alignment](../modes/alignment.md#check-alignment-rv6) (stock outline from the setup, plan-less stock fields), [run.md § Tool and setup change dialogs](../modes/run.md#tool-and-setup-change-dialogs-df206) (DF206–DF208, DF586), [run-calibration.md](../modes/run-calibration.md) (RV9: a small test cut DFYOM generates), [run-workholding.md § The guard](../modes/run-workholding.md#the-guard) (Q189's tool, DF198 bed bolts), [z-reference.md](../modes/z-reference.md) · Rules: [run.md § Safety](../modes/run.md#safety) · Terms: [glossary.md](../glossary.md) (witness mark, quick cut)

## The user's request

> "plan adding 'Scratch outline' to the setup change dialog and to probing tools. To use currently installed tool (after repositioning the stock and re-setting Z zero) to 'scratch' (cut) 0.1mm deep outline of the stock or the part."

## Summary

| Question          | Answer (recommended)                                                                                                                                                                                                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What is it        | A **quick cut of a new kind, `outline`**: one closed loop (or a few), one pass at 0.1 mm below the stock top of the current zero, with the tool already in the spindle; a visible witness line that shows where the program thinks the stock (or part) is                                                                              |
| Why a cut, not R3 | Trace outline (R3) hovers the bit with the spindle off: judged by eye against a moving bit. A scratch leaves a line you can look at, measure to the edge with a rule, and photograph; an error in X/Y shows as an uneven gap, a rotation as a gap that grows along an edge, a high Z as no line, a low Z as a deep groove at the start |
| What outline      | **Stock outline** at the setup's face, inset so the groove lands 1 mm inside the edges (default); **part outline** offset outward into the waste (when the setup has a through outside profile still to cut); both on request                                                                                                          |
| Depth             | 0.1 mm (0.004 in), one pass, relative to the stock top of the zero just set                                                                                                                                                                                                                                                            |
| Tool              | The tool in the spindle (Q189's rule; at a setup change the last tool of the setup before, DF208), editable; V-bit, ball, flat, bull nose; the groove width at 0.1 mm decides the offset                                                                                                                                               |
| Where             | Setup change dialog: an optional step card "Check the zero" with **Scratch outline…**; Run › Probing: **Scratch outline…** beside Trace outline and Check alignment. Both open one end-edge dialog with the 3D preview visible                                                                                                         |
| Safety            | Quick cut's every gate (homed, work zero, soft limits, work area, workholding guard, one confirmation, Hold and Stop); feeds capped at the tool's preset; clamp and bolt keep-outs skipped with a lift and a warning                                                                                                                   |
| Stock state       | Marks nothing cut; the Run simulation shows it because it sweeps executed motion (DF227)                                                                                                                                                                                                                                               |
| Agent API         | One check command, no start for agents (Q50); [§ Agent API](#agent-api)                                                                                                                                                                                                                                                                |

## Today

| Piece                       | What exists                                                                                                                                                                                                                                                                                                                                         |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Quick cuts (DF219)          | `quickCutProgram(spec, context)` in `src/core/run/quick-cuts.ts`: kinds `surface`, `drill`, `line`; tool types flat, bull nose, ball, drill (no V-bit); safe Z clamped to the machine top; `quickCutGuard` (jog guard on every move); `run.quickCut.check` / `.start` (UI only, `agentTool: false`); preview in the Run 3D view (`quickCutPreview`) |
| Trace outline (R3, OT1–OT2) | `src/core/run/outline-trace.ts`: program outline (hull or rectangle), trace height, start at the vertex nearest the spindle, counter-clockwise from above, guarded jogs, spindle off                                                                                                                                                                |
| Check alignment (RV6)       | `src/core/run/check-alignment.ts`: the run setup's stock seen from above, or plan-less length, width and zero corner fields; walk from the corner nearest the plan's zero                                                                                                                                                                           |
| Stock box in a setup        | `stockBoxIn(frame, stock)` (`core/geometry/plane.ts`), `setupStock` (`core/plan/workholding/setup.ts`); the height left after earlier facings `stockHeightLeft` (DF586)                                                                                                                                                                             |
| Part outline in a setup     | `partOutline(plan, setup)` (`core/plan/aids.ts`): the loops of closed through `outside` profiles along the setup's axis, setup frame X/Y; used by aids' `inPart` rule                                                                                                                                                                               |
| Groove width at a depth     | `grooveWidth(cutter, depth)` (`core/geometry/line.ts`): V-bit `dt + 2d·tan(α/2)`, ball `2√(d(D − d))`, flat `D`, tapered ball                                                                                                                                                                                                                       |
| Tool in the spindle         | Run store `spindleTool` (Q189: the last confirmed tool-change wait, else the setup's first tool); at a setup change `setupChangeTools` (renderer `plan-info.ts`) names "In the spindle"                                                                                                                                                             |
| Setup change prompt         | `SetupChangeDialog` (modal, `xl`): jog and zero controls left, step cards right; the alignment hand-over closes it and `setSetupChangeOpen(true)` reopens it (`AlignmentPanel`)                                                                                                                                                                     |
| Feeds                       | `feedsSpeeds.suggest` (quick cuts' Suggest feeds); aids in auto mode take the calculator at their own cut (DF192, DF222)                                                                                                                                                                                                                            |

## The outline

All geometry in the setup frame (X/Y of the work coordinates, Z0 per the setup's Z reference); lengths in the Run unit, commands in mm.

### Stock outline (default)

- **Source:** the run setup's stock box seen from above (`stockBoxIn` / `setupStock`; the X/Y extents, as Check alignment's stops). Without a plan: Check alignment's plan-less fields (length, width, zero corner), shared with that dialog.
- **Offset:** inward, so the groove lies on the top: the groove's **outer edge** sits `gap` inside each stock edge (default **1 mm**, 0.04 in); the tool centre runs at `gap + w/2` inside, `w = grooveWidth(tool, depth)`. The operator checks that the line runs the same distance from every edge ([SOQ3](#questions-for-the-user)).
- **Corners:** sharp (the centre path is a rectangle); the groove's outer corners are rounded by `w/2`, which is what a sharp centre path cuts.
- **Too small:** an inset rectangle narrower than 1 mm on a side is refused (`tooNarrow`).

### Part outline

- **Source:** `partOutline(plan, setup)`, restricted to profiles cut **in this setup or a later one** (an earlier one already left its kerf: the line would be in air; refused per loop as `outlineCut`, "Profile 1 is already cut: its edge shows the part"). Absent (no through outside profile): the choice is disabled with its reason.
- **Offset:** outward into the waste: the groove's **inner edge** `gap` outside the part (default 1 mm), centre at `gap + w/2` (a polygon offset of each loop, round joins). With the profile's tool wider than `gap + w` the scratch lies wholly in the profile's later kerf and disappears with it (the summary says so).
- **Clipped to the stock:** a stretch whose groove would leave the stock top (less than `gap` from an edge) is skipped like a keep-out ([§ Keep-outs](#keep-outs-clamps-and-bed-bolts)): nothing to see in air.
- **Into the part:** never: the offset is outward and checked; a self-intersection after the offset (two parts closer than `2·gap + w`) is merged (union), as the aids' `inPart` rule would otherwise fire.

### Both

The stock loop first, then each part loop, linked at the safe height. ([SOQ1](#questions-for-the-user))

## The cut

### Depth and Z

- **Depth:** default **0.1 mm**, or **0.004 in** in an inch Run unit (0.1016 mm; [SOQ4](#questions-for-the-user)); range 0.02–1 mm; one pass at the depth (no stepdown).
- **Relative to the stock top of the current zero:** Z target = `−s − depth`, `s` the setup's Z reference level of the tool run in the spindle (0 when Z0 is the stock top, the usual case at a setup change; z-reference.md). Plan-less: Z0 is the stock top.
- **Height left (DF586):** after an earlier facing the top is lower than the raw thickness; the stock box's top is the face the user zeroed on, so nothing changes in X/Y, and the summary names the height left as the setup change's fact does.
- **Warped stock:** 0.1 mm is below most boards' flatness. With a stock map of this setup ([run-surface.md](../modes/run-surface.md)) the dialog offers **Follow the surface map** (the program through the same `HeightMap` the run export uses); without one the summary says "No stock map: the line may skip where the top is low". ([SOQ8](#questions-for-the-user))

### Heights and moves

As every quick cut: **Safe Z** (the setup's clearance height with a plan, which already includes the workholding's tops; 5 mm without), clamped to the machine top (`safeZClamped`, `noClearance`); **retract** 1 mm above the top.

1. Spindle on (`M3 S…` and the post's dwell; a manual spindle pauses with "Set spindle to N rpm", as quick cuts).
2. Rapid at the safe Z to above the **start point**, rapid to the retract level.
3. **Plunge** at the plunge rate to the depth (0.1 mm needs no ramp; a V-bit plunges anyway).
4. Feed around the loop, closing at the start point; a skipped stretch lifts to the safe Z, rapids over, plunges again.
5. Next loop (Both): up to the safe Z, over, down. End: the post's end retract, `M5`, `M30`.

### Start point and direction

- **Start:** the loop corner nearest the spindle's current X/Y (the user usually just zeroed there), ties to the corner of the work zero; a part loop starts at its vertex nearest the spindle. The operator sees the first plunge where the zero was set: a wrong Z shows within the first millimetres ([SOQ6](#questions-for-the-user)).
- **Direction:** counter-clockwise seen from above (as Check alignment and Trace outline). A scratch is a full-width slot, so climb or conventional only differs at the sliver beside the edge; no control ([SOQ7](#questions-for-the-user)).

### Tool

- **Which tool:** the tool in the spindle, by Q189's rule; at a setup change `setupChangeTools`' "In the spindle" (the last tool of the setup before). The dialog shows it as a select prefilled with it: the plan's tools, the library's tools, or **Other** (Ø and type typed), as quick cuts.
- **Unknown** (no plan and no tool chosen, or the setup change says unknown): no default; the select reads "Choose the tool in the spindle" and Preview and Scratch are disabled (`noTool`). Never a guessed Ø: the offset depends on it ([SOQ5](#questions-for-the-user)).
- **Types and the groove** (at 0.1 mm, `grooveWidth`):

| Tool                     | Groove width at 0.1 mm                             | Note                                                                                  |
| ------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------- |
| V-bit 90°, pointed       | 0.2 mm                                             | The crispest line; the recommended tool when it is the one in the spindle             |
| V-bit 60°, pointed       | 0.115 mm                                           | Thin; hard to see on light wood: the summary suggests 0.2 mm depth when under 0.15 mm |
| V-bit with a flat tip dt | dt + 2·0.1·tan(α/2)                                | Engraving bits                                                                        |
| Ball Ø 6                 | 1.54 mm                                            | `2√(d(D − d))`                                                                        |
| Flat Ø 6, bull nose      | 6 mm (bull nose: its flat plus the corner's chord) | A wide shallow band: still shows the gap to the edge on its outer side                |
| Drill                    | refused (`notEndMill`)                             | Cannot cut sideways                                                                   |

`QUICK_CUT_TOOL_TYPES` gains the library's `chamferMill` (V-bit) and `taperedBallEndMill` for the `outline` kind only (the other kinds refuse them, `toolType`; [SO1–SO2 notes](#so1so2-implementation-notes)).

### Feeds and speed

- **Source:** with a plan, the tool's **resolved feeds** of the plan (presets adapted to the machine, DF139), as the calibration cut; plan-less, the library tool's first preset, or typed. **Suggest feeds** asks `feedsSpeeds.suggest` for a slot at 0.1 mm (a V-bit: its cut at that depth, as the auto aids, DF192).
- **Capped at the preset's feed** ([SOQ9](#questions-for-the-user)): the calculator at 0.1 mm suggests far more than the preset; the scratch runs at `min(suggested, preset feed)` and the preset's spindle speed. Why: the scratch exists because the zero may be wrong; if Z is low by millimetres, the cut must still be one the tool takes at its preset (and the user's extralong 1/4" compression stays at its 500 mm/min cap). Plunge at the preset's plunge rate.

## Keep-outs: clamps and bed bolts

- `quickCutGuard` runs on the program at the live zero with the run setup's workholding and the placed bed bolts (DF198, BH5's `runPlacement`), the tool's envelope, as for every quick cut.
- **Skip, not refuse:** before the program is built, each loop is split where the groove (`w/2` + the guard's margin) comes within the margin of a workholding item's prism at the cut depth; the stretch is replaced by a lift to the safe Z, a rapid over and a plunge at its far end. Stretches shorter than 2 mm between two skips are dropped too. The summary gets one warning per item: "Skips 18 mm at Toe clamp 2" (`skipped`, a chip with the sentence under (i)).
- **The rapids** over the gap are guarded like any move; a contact at the safe Z (a tall clamp under a low top) refuses as today's quick cut does. ([SOQ10](#questions-for-the-user))
- **Guard off, untrusted or no plan:** as quick cuts: "Not checked against workholding", Start still allowed on the user's confirmation.

## Where it appears

### Setup change dialog

- **Right column:** an **optional step card** between "Set the work zero" and the start card: "**Check the zero** (optional): scratch the stock outline 0.1 mm deep." with the button **Scratch outline…** (labels, not sentences; the rest under (i), [ui.md](../conventions/ui.md#labels-not-sentences-df228)).
- **Enabled** when connected, homed, Idle, no run job, and **X/Y and Z zeroed since the prompt opened** (`zeroSinceChange`: the zero controls, Probe Z, Set X/Y zero, or an alignment step's zero). Before: disabled, reason "Set the work zero first" ([SOQ11](#questions-for-the-user)).
- **Hand-over:** the press closes the prompt (the setup change stays pending; the toolbar badge still reopens it, DF210) and opens the **scratch dialog** at the window's end edge without a scrim, so the 3D view and the DRO stay visible. Its footer has **Back to setup change** (`setSetupChangeOpen(true)`, as `AlignmentPanel`). ([SOQ2](#questions-for-the-user))
- The tool is the setup change's "In the spindle"; the outline is the **next** setup's stock (and part), since the stock was just laid for it.
- **Not a gate:** Start setup N is never blocked or changed by a scratch; the start card gets one note line after a scratch: "Scratched 14:02".

### Run › Probing

- **Scratch outline…** beside Trace outline… and Check alignment… (the Probing group of X/Y routines). Enabled with a plan setup or plan-less stock fields, connected, homed, a work zero set, no run job. Opens the same dialog; no Back button.
- Not a fourth segment of the Quick cuts tab ([SOQ2](#questions-for-the-user)): one entry per place the user named; the program is a quick cut underneath.

### The scratch dialog

- **Outline:** segmented Stock / Part / Both (Part and Both disabled with their reason when the setup has no part outline to cut).
- **Gap** (quantity, default 1 mm), **Depth** (default 0.1 mm), **Tool** (select, [§ Tool](#tool)), **Feed**, **Plunge**, **Spindle** (filled, editable, Suggest feeds), **Follow the surface map** (only with a map).
- **Summary** (quick cuts' label: value rows): Outline ("Stock 250 × 100 mm, inset 1 mm"), Groove (width at the depth), Program (length, time), Bottom Z, Safe Z, Start (the corner), Skips (per item), Travel, Workholding.
- **Preview** (automatic 0.2 s after a change, as quick cuts): the program drawn in the Run 3D view (`quickCutPreview`), the groove's two edges as thin lines on the stock top in the preview colour, the start point marked. Leaving the dialog clears it.
- **Trace first** (secondary, [SOQ12](#questions-for-the-user)): runs Trace outline's kind of moves along the scratch loop at the trace height, spindle off, as a dry pass before the cut (`scratchTraceMoves`, [SO6 notes](#so6-implementation-notes)).
- **Scratch** (primary): quick cuts' Start gates and its one confirmation on a real connection: "Scratch the outline? The spindle starts at 18000 rpm and cuts 0.1 mm deep around the stock: the tool in the spindle must be Flat 6, its Z zero set on the top." Confirm **Scratch on the machine**.
- **While it runs:** progress, **Hold** (`job.pause`, feed hold) and Resume, **Stop** (`job.abort`), the toolbar's Stop; a manual spindle's Continue.
- **After:** "Done: look at the line against the edges." and **Scratch again** (the same path; a corrected zero cuts a second line beside the first, which shows the correction).

## Stock state

- **Marks nothing cut** and leaves no run to resume (quick cut rules): no plan or file about the job; the journal records a `program` job.
- **Plan's in-process stock** (cut-state.md C5): unchanged; 0.1 mm in the waste does not matter to any operation, and a part-outline scratch lies in the profile's kerf.
- **Run simulation** (DF227): shows the scratch on the simulated stock without anything new, because it sweeps executed motion.
- **Not a witness mark aid** ([alignment.md § Alignment aids](../modes/alignment.md#alignment-aids)): an aid is a plan operation cut before the setup that needs it; a scratch is a Run-side check after the fact. ([SOQ1](#questions-for-the-user) keeps them apart)

## Safety

| Risk                                                             | Mitigation                                                                                                                                                                                    |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Z zero too low** (the reason to scratch): the plunge goes deep | The start at the corner the user zeroed and watches; the plunge at the plunge rate; feeds capped at the tool's preset; the confirmation names the depth; Hold and Stop; Trace first available |
| Z zero stale from the previous setup                             | Setup change: enabled only after a zero since the prompt opened; Probing: quick cuts' `zeroUnset` and the host's `workZeroChanged` at job start                                               |
| Wrong tool assumed                                               | No guessed tool; the confirmation names the tool; the groove width shown                                                                                                                      |
| Clamp, screw or bed bolt in the path                             | Workholding guard on every move, keep-outs skipped with a lift and a warning, rapids over them guarded                                                                                        |
| Outside the travel or work area                                  | Quick cuts' `fileSoftLimits` check at the live G54, refused on a finding                                                                                                                      |
| Short Z travel (3020, DF214)                                     | Safe Z clamped to the machine top, `noClearance` below 1 mm                                                                                                                                   |
| Cutting into the part                                            | Stock loop inside the edges by the gap only; part loop offset outward, unioned, clipped to the stock                                                                                          |
| Agents moving a real machine                                     | Start is UI only (Q50); scripts never move a machine (ADR 0023)                                                                                                                               |

## Agent API

`tools/list` is at 114.7 K of 120 K chars. Options ([SOQ13](#questions-for-the-user)):

| Option                                                                                                                                                                                                                                              | Cost    | Recommendation                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) none: UI only, as quick cuts                                                                                                                                                                                                                    | 0       |                                                                                                                                                                                                          |
| (b) **one read command** `run.scratchOutline.check { planId, setupId?, outline?, depth?, gap?, toolId? }` (built as a query, [SO7 notes](#so5-and-so7-implementation-notes)), listed; its result is the program summary, the warnings and the skips | ≈ 0.5 K | **(b)**: an agent preparing a setup change can tell the user "scratch the stock outline with the V-bit: 0.2 mm line, skips Toe clamp 2", and code mode reaches it through `api_search` too (medium, 0.6) |
| (c) check and start, start allowed on the virtual machine only                                                                                                                                                                                      | ≈ 0.9 K | Not now: a start for agents waits for "agent-started real runs" (run.md § 2, later)                                                                                                                      |

The start stays `run.quickCut.start { cut }` with the `outline` kind, UI only. The spec builder `scratchOutlineSpec(plan, setup, options, tool)` is core and pure, so the agent command and the dialog build the same program.

## Implementation sketch

- **Core:** `src/core/run/scratch-outline.ts` (pure, headless): `scratchLoops(stockOrPlan, setup, { outline, gap, depth, tool })` → loops in work X/Y with their start points; `skipKeepOuts(loops, obstacles, envelope, margin)` → open runs and skips; `scratchOutlineSpec(...)` → a `QuickCutSpec` of kind `outline` (`loops: { points, closed, runs }[]`, `depth`, tool with `vBit`/`taperedBall`). `quick-cuts.ts` gains the `outline` kind's moves and summary ("Outline 250 × 100 mm, 0.1 mm deep, 2 skips").
- **Command:** `run.scratchOutline.check` (effect, `machine: false`, agent tool per [§ Agent API](#agent-api)) over `run.quickCut.check`.
- **Renderer:** `ScratchOutlineDialog.tsx` (end-edge, no scrim), the setup change's optional card and `zeroSinceChange`, the Probing tab button, messages `runMessages.scratch`.
- **Tests:** loops (inset by gap + w/2 per tool type; part offset outward, union, clipped, `outlineCut`), skips at a toe clamp and a bed bolt, start corner, the program golden `quick-cut-outline-*.nc` (V-bit and flat), the feed cap, refusals; the job on the virtual machine (headless), the dialog (axe), a hidden e2e through a setup change: flip, zero, scratch, back, start.

## Questions for the user

Each has a recommendation; "SOQ ok" takes them all.

**Taken 2026-12-12 (D-so-1):** no reply from the user within the timeout; every recommendation accepted by delegation: SOQ1–SOQ12 option (a), SOQ13 (b). The user may still change any of them.

| Id    | Question                             | Options                                                                                                                                               | Recommendation (confidence)                                                                                                   |
| ----- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| SOQ1  | Which outline?                       | (a) stock, part, or both, stock by default · (b) stock only · (c) part only                                                                           | **(a)**: stock checks the repositioning directly; part checks where the job lands, when a profile is still to cut (high, 0.8) |
| SOQ2  | Where in the UI?                     | (a) setup change step card + Probing button, one end-edge dialog with Back · (b) inline in the setup change modal · (c) also a Quick cuts tab segment | **(a)**: the 3D preview needs the view uncovered; the alignment hand-over already works this way (high, 0.75)                 |
| SOQ3  | Where does the line land?            | (a) gap 1 mm inside the stock edges / outside the part · (b) on the edge (half the groove off the stock) · (c) gap 2 mm                               | **(a)**: a whole line, close enough to judge the gap by eye and measure with a rule (medium, 0.65)                            |
| SOQ4  | Depth in inch                        | (a) 0.004 in · (b) 0.005 in · (c) exactly 0.1 mm shown as 0.0039 in                                                                                   | **(a)** (high, 0.8)                                                                                                           |
| SOQ5  | Tool in the spindle unknown          | (a) choose before Preview, no default · (b) assume the next setup's first tool                                                                        | **(a)**: the offset depends on the Ø; a guess cuts in the wrong place (high, 0.85)                                            |
| SOQ6  | Start point                          | (a) corner nearest the spindle, ties to the zero corner · (b) always the zero corner · (c) a pick                                                     | **(a)**: after zeroing the spindle is there, so a wrong Z shows at once where you look (medium, 0.7)                          |
| SOQ7  | Climb / conventional                 | (a) fixed counter-clockwise, no control · (b) a control as quick cuts                                                                                 | **(a)**: at 0.1 mm full width it makes no visible difference (high, 0.8)                                                      |
| SOQ8  | Warped stock                         | (a) offer Follow the surface map when the setup has one · (b) never · (c) require a map                                                               | **(a)** (medium, 0.65)                                                                                                        |
| SOQ9  | Feeds                                | (a) calculator at 0.1 mm capped at the tool's preset · (b) the preset as is · (c) the calculator as is                                                | **(a)**: still safe if Z is millimetres low (high, 0.75)                                                                      |
| SOQ10 | A clamp or bolt on the line          | (a) skip the stretch with a lift and a warning · (b) refuse the scratch                                                                               | **(a)**: the rest of the line still checks the zero (high, 0.8)                                                               |
| SOQ11 | Setup change: before the zero is set | (a) disabled until X/Y and Z are zeroed in the prompt · (b) enabled with a warning                                                                    | **(a)**: a scratch at the previous setup's zero checks nothing and may cut deep (medium, 0.7)                                 |
| SOQ12 | Dry pass                             | (a) optional "Trace first" button · (b) always trace first · (c) none                                                                                 | **(a)**: Trace outline's moves exist; one click when unsure, no cost otherwise (medium, 0.65)                                 |
| SOQ13 | Agent API                            | (a) none · (b) one listed read command `run.scratchOutline.check` (≈ 0.5 K) · (c) check and a virtual-machine start (≈ 0.9 K)                         | **(b)**: agents can plan the scratch, the user cuts it (medium, 0.6)                                                          |

Not asked (decided by rule): marks nothing cut (quick cut rule); start is UI only (Q50).

## Slices

Each slice ships on its own, doc first (run-quick-cuts.md and run.md amended in the same change), tests per slice. This table owns the status (hardening.md's Next up points here).

| Slice | Content                                                                                                                                                                                 | Tests / exit                                                                                                      | Size       | Status                                                               |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------- |
| SO0   | Docs: this proposal accepted; run-quick-cuts.md gains the `outline` kind; glossary _scratch outline_ (a shallow witness line around the stock or part, cut to check placement and zero) | `prettier --check`; links                                                                                         | XS         | done 2026-12-12 (branch)                                             |
| SO1   | **Core loops:** `scratch-outline.ts` stock loop (plan and plan-less), part loop (offset, union, clip, `outlineCut`), groove width per tool type, start point                            | unit tests per tool type and setup pose (top, bottom: DF560's pose), plan-less corners                            | S: 1 d     | done 2026-12-12 (branch, [notes](#so1so2-implementation-notes))      |
| SO2   | **Quick cut `outline` kind:** moves, plunge, Both linking, summary, feed cap, V-bit and tapered ball admitted for this kind, refusals                                                   | goldens `quick-cut-outline-vbit.nc`, `-flat.nc`; height-map oracle: groove only on the loop at the depth          | S: 1 d     | done 2026-12-12 (branch, [notes](#so1so2-implementation-notes))      |
| SO3   | **Keep-outs:** split at workholding prisms and placed bed bolts, guarded rapids, `skipped` warnings                                                                                     | toe clamp and bed bolt fixtures: no feed move within the margin, warnings named                                   | S: 1 d     | done 2026-12-12 (branch, [notes](#so3so4-implementation-notes))      |
| SO4   | **Probing tab dialog:** `ScratchOutlineDialog`, preview, summary, Scratch with the confirmation, Hold/Stop, Scratch again                                                               | dialog test with axe; virtual machine job headless; hidden e2e: zero, scratch, the simulated stock shows the line | M: 1–2 d   | done 2026-12-12 (branch, [notes](#so3so4-implementation-notes))      |
| SO5   | **Setup change:** optional step card, `zeroSinceChange`, hand-over and Back, "Scratched" note                                                                                           | `RunMode.test.tsx` cards and gate; hidden e2e through a flip                                                      | S: 1 d     | done 2026-12-12 (branch, [notes](#so5-and-so7-implementation-notes)) |
| SO6   | **Trace first and the surface map** (SOQ8, SOQ12)                                                                                                                                       | trace moves follow the scratch loop; mapped program's Z follows the map                                           | S: 0.5–1 d | done 2026-12-12 (branch, [notes](#so6-implementation-notes))         |
| SO7   | **Agent check** `run.scratchOutline.check`                                                                                                                                              | registry test; `tools/list` ≤ 120 K measured                                                                      | XS         | done 2026-12-12 (branch, [notes](#so5-and-so7-implementation-notes)) |

SO1–SO4 give the Probing tool; SO5 the setup change; SO6–SO7 are independent. SO3 can merge into SO2 when the guard split is small.

### SO1–SO2 implementation notes

Built 2026-12-12 on a branch. What the code decided where the sketch left room:

- **Where:** `src/core/run/scratch-outline.ts`: `stockScratchLoop`, `partScratchProfiles` (plan → profiles), `partScratchLoops` (offset, union, clip), `scratchLoops` (the choice, the groove width), `scratchOutlineSpec`, `scratchFeeds`, `scratchEngagement`, `scratchDepth`; `quick-cuts.ts`: the `outline` kind and `toolGrooveWidth`; `plan/aids.ts`: `partOutlineLoops` (`partOutline`'s loops with their profile's design operation id).
- **Tool types:** the library's names (`chamferMill`, `taperedBallEndMill`), not `vBit`/`taperedBall`, so a library tool's type passes straight through; the tool spec gains `angle`, `tipDiameter`, `taperAngle`, `cornerRadius` (optional). A bull nose without its corner radius counts its whole Ø as the groove (the line lands further in, never off the stock).
- **The spec:** `paths: { points, closed }[]` of tool-centre points (at most 200 paths of 20 000 points), `depth` 0.02–1 mm. A clipped part loop becomes open runs, and SO3's keep-out skips will split them the same way: a skip is the gap between two runs (lift, over, plunge). The summary counts one pass per path.
- **Already cut:** a profile whose plan operation sits in an earlier setup than the scratch's, or that is marked cut (`cutTest`), is left out with an `outlineCut` note naming it ("Profile 1 is already cut: its edge shows the part"); all of them cut: refused `outlineCut`. A profile the plan does not machine is left out.
- **Kerf:** a profile whose tool is at least `gap + w` wide gives an `inKerf` note (the line goes with the profile's cut).
- **Clipping:** the part loops are clipped to the stock's top inset by `gap + w/2` (the groove at least `gap` from every edge); runs under 2 mm are dropped; one `offStock` note with the length skipped; nothing left: refused `offStock`. A clipped loop's runs start with the one nearest the spindle, each counter-clockwise.
- **Start point:** with no spindle position (agent check, tests) the corner nearest the work zero; ties within 1 µm go to the corner nearest the work zero. SO4 refines a part loop's start: see the [SO3–SO4 notes](#so3so4-implementation-notes).
- **Feeds:** `scratchFeeds` caps the suggested feed at the preset's, with the preset's spindle speed and plunge; without a preset, the suggestion as is; the dialog (SO4) calls `feedsSpeeds.suggest` with `scratchEngagement`.
- **Z reference:** done in SO4 (the spec's `top`, [SO3–SO4 notes](#so3so4-implementation-notes)).

### SO3–SO4 implementation notes

Built 2026-12-12 on a branch. What the code decided where the sketch left room:

- **Keep-outs (SO3):** `skipKeepOuts(outline, { envelope, prisms, margin, names, offset })` in `scratch-outline.ts` splits each path where `jogGuard`'s rule (the tool envelope at the cut depth against each prism, the setup's margin) finds a contact: samples every 0.2 mm, the boundary bisected to 5 µm, the clear side kept. A split closed loop becomes open runs that keep its start; runs under 2 mm are dropped and counted with the item before them. One `skipped` note per item ("Skips 18 mm at Toe clamp 1", params `item`, `itemId`, `length`); nothing left: refused `keepOut`. No prisms: the outline unchanged. The rapids over a skip are the program's normal lift–over–plunge, checked by `quickCutGuard` like every quick cut (a contact at the safe Z refuses Start).
- **When:** the dialog splits only while the workholding guard is on and trusted (`guardActive`), with the run setup's prisms and placed bed bolts (`useRunWorkholding`), in work X/Y (the setup's zero as `offset`); the tool envelope's radius is at least the scratch tool's.
- **Z reference (SO4):** the `outline` spec gains `top` (work Z of the stock top, default 0): the cut is at `top − depth`, the retract `top + 1`, the safe Z counted from `top` (`noClearance` when the machine top is under `top` + 1 mm), the summary's bottom `top − depth`. The dialog passes `top = −zeroLevel` (the live zero's Z reference level: Z0 on the spoilboard, `s` = −thickness, so Z = `−s − depth`); a chip **Below the top** says so. Not refused.
- **Start point (SO4):** a closed part loop starts at a **corner**: the vertex nearest the spindle (or the work zero) among those beginning a straight stretch of at least 1 mm, so a rounded loop starts on a corner's tangent point, not in an arc (the flat golden's part loop moved from X12.944 Y8.561 to X15 Y7.5). The spindle's X/Y is rounded to 0.1 mm so the preview does not rebuild on jitter.
- **The dialog (SO4):** `ScratchOutlineDialog.tsx`, opened from Run › Probing (**Scratch outline…**, Check alignment's gate: connected, homed, X/Y zero set) at the window's end edge without a scrim; Stock / Part / Both; Gap, Depth (0.1 mm or 0.004 in); Tool: the tool in the spindle (the plan's, Q189), the library's end mills, V-bits and tapered balls, or **Other end mill** with a typed Ø; Spindle, Feed, Plunge filled on each tool choice (`feedsSpeeds.suggest` with `scratchEngagement`, then `scratchFeeds`; Material and Suggest feeds for library tools). Plan-less: Length, Width and the zero corner, local to the dialog. Check 0.2 s after a change, the program previewed in the 3D view (`quickCutPreview`, cleared on close). Summary rows as the sketch; notes as chips (`skipped` as "Lift at Toe clamp 1"), the sentences under (i). Scratch with the confirmation on a serial connection, Hold/Resume, Stop, Scratch again; Done/Stopped/Held chips.
- **Not yet (then):** the groove's two edge lines and the start marker in the 3D view, and Back to setup change: both done with SO5 ([notes](#so5-and-so7-implementation-notes)); Trace first and Follow the surface map stay in SO6.
- **Tests:** `scratch-outline-keepouts.test.ts` (a toe clamp and a placed bed bolt: no feed move within the margin by `jogGuard`, notes named, lengths add up, slivers dropped, `keepOut`; `top`; the corner start), `quick-cut-job.test.ts` (a split scratch at a lower Z0 on the virtual machine: held, resumed, done), `ScratchOutlineDialog.test.tsx` (gate, spec, preview, summary, Scratch and Scratch again, Below the top, Other tool, axe), `e2e/run-scratch-outline.e2e.ts` (hidden: the simulated stock loses the groove's volume).

### SO5 and SO7 implementation notes

Built 2026-12-12 on a branch. What the code decided where the sketch left room:

- **The card (SO5):** a step card between "Set the work zero" and the start card, **Check the zero** (optional), its number dashed, with **Scratch outline…** and an (i) (what the line shows); while disabled a reason chip "Last setup's zero" (hardening DF633, UX audit 2026-12-12 H4; "Zero not set" until then contradicted the simulation note's "on the stock corner"), the sentence under its (i) and in the button's description. In a simulation the note's Zero at stock corner stays enabled until X, Y and Z were zeroed in the change, so the card completes in place. Never a gate of Start.
- **`zeroSinceChange` (SOQ11):** the run store's axes zeroed since the setup change began (reset when a setup change to another setup begins, not when the prompt is reopened): an axis counts when its G54 changes while the change is pending (Zero X/Y/Z, Probe Z, Set X/Y zero, the alignment step, another window or an agent) or when `run.workZero.set` of it succeeds through the run store or the simulation's Zero at stock corner, so zeroing again on the same G54 counts too. The card needs X, Y and Z, plus Start's machine gate (connected, homed, Idle, no job).
- **Hand-over:** `scratchFromSetupChange` closes the prompt (the change stays pending, the badge still reopens it) and opens the scratch dialog with `scratchBack`; its footer's **Back** (in place of Close; named and tipped "Back to setup change", hardening DF632) and Esc reopen the prompt. Opened from Run › Probing it keeps Close.
- **Fits the window (hardening DF632, UX audit 2026-12-12 H3):** the 420 px end dialog never grows past its width (Dialog's `minmax(0, 1fr)` column); the footer keeps Stop at the start edge and wraps Close/Back · Trace first · **Scratch** at the end edge, the primary last; Spindle · Feed · Plunge share one row; the dialog stops below the DRO's X, Y and Z rows and scrolls under its footer. The e2e checks the buttons inside the window at 1280 × 800 from both entries. The summary writes sizes at their own digits ("Stock 100 × 60 mm · gap 1 mm", "Groove 6 mm") and coordinates with the minus sign ("Z −0.100 mm", DF636).
- **Tool:** while a setup change to the dialog's setup is pending (from either entry) the tool in the spindle is DF208's: the last tool of the setup before (`setupChangeTools`), not Q189's guard tool of the new setup; unknown: no default (SOQ5). The guard's envelope stays the setup's (`guardSetup`), its tool radius at least the scratch tool's.
- **The pending change survives the scratch (§ Risks):** a job without a plan or file (a quick cut, the scratch, a calibration cut) that the run store follows no longer clears `setupChange`; the run record and `toolChangeFirst` are untouched (Start computes it from the plan at the click). The inspector shows the quick cut's progress as before.
- **"Scratched 14:02":** a scratch that ends done while a setup change to its setup is pending sets `scratched` (local time, hours and minutes); the start card shows it as its note line.
- **Preview (SO4 review):** `scratchGrooveEdges` (core) offsets each closed path out and in by half the groove (each open run: its band with round ends) with the 2D port; the run store's `scratchPreview` (the edges and the first point, set with each check, cleared with the program's preview) draws them in the 3D view as thin lines on the stock top and a ring with a short tick at the start (`viewport/ScratchPath.tsx`, the preview colour, no depth test).
- **The agent check (SO7):** a **query** (read-only, idempotent) rather than an effect, so it lists as `readOnlyHint` and code mode's `execute_read` may call it (`RUN_READS`); project scope only (the machine scope has no document). Args `{ planId, setupId?, outline?, depth?, gap?, toolId? }`: `planId` required (no run plan to fall back on), `setupId` the first setup when absent, `toolId` a **plan** tool (its copy id, as operations name it), default Q189 at the setup's start (the last tool of the setup before, else the setup's first not-cut tool). Feeds: the tool's first preset (`scratchFeeds` without a suggestion; none: `noFeeds`). Keep-outs: the setup's workholding **as planned** (bed bolts at their planned holes; the dialog places them live), the tool's envelope with its planned stickout and holder. Z0 on the stock top (`top` 0). The result: `run.quickCut.check`'s without the program lines, plus `tool`, `groove` and `notes` (`skipped`, `inKerf`, `outlineCut`, `offStock`). `tools/list`: **115,368** chars (+660; 4.6 K headroom).
- **Tests:** `RunMode.run.test.tsx` (the card's place and dashed number, the gate through Zero X, Y, Z on an unchanged G54, the hand-over with the setup before's tool, Scratch, Back, the note, Start with `toolChangeFirst`; axe), `scratch-outline.test.ts` (groove edges), `scratch-outline-check.test.ts` (stock and both, a chosen tool, refusals, listed within the budget), hidden e2e `run-scratch-outline.e2e.ts` (a two-setup plan on the simulated machine: setup 1, the flip, the card waits for the zero, hand-over, the scratch cuts the simulated stock, Back with the note, Start setup 2).

### SO6 implementation notes

Built 2026-12-12 on a branch. What the code decided where the sketch left room:

- **Trace first (SOQ12):** `scratchTraceMoves(paths, { from, wco, zeroLevel, height, top, envelope })` in `scratch-outline.ts`: Go to's safe order (`goToMoves`, lift `safe`) to the **first path's start** (the scratch's start corner, where its plunge lands, not Trace outline's nearest hull vertex), then along each path's own points at the trace height (a closed path back to its start), the next path's start reached at the same height (a `link` leg, new in `TraceStep`); points within 0.05 mm of a straight jog are left out (`simplifyPath`, Douglas–Peucker: a rounded part loop's arcs), every step checked against the travel and the work area (`stepsViolation`). Refusals as Trace outline's: `noCuts`, `traceHeight`, `run.travel`.
- **The height:** Trace outline's default (`defaultTraceHeight`: the setup's clearance, else 5 mm, at least 2 mm) above the stock top of the current zero (`traceZ` with the live `zeroLevel`), capped at the machine top; no height field in the scratch dialog (the Trace outline dialog has one for a different height).
- **In the dialog:** a secondary **Trace first** button in the footer beside Scratch; gated by Trace outline's `traceGate` (connected, homed, Idle without a job, spindle off, a work zero), the scratch's loops (a tool, valid fields) and the workholding guard over the whole trace (`useMoveGuard`; a contact disables it with "The trace comes within the margin of …", no Go anyway here: Trace outline offers that). The jogs go through `moveTo` at the jog feed (Z capped at the machine's), followed to the end (`follow`); **Stop trace** (and Close or Esc) cancels the jog. The status chip shows Tracing, Traced or Trace stopped; a scratch, or a change of the loops, clears it. Scratch waits while the trace runs. The approach is drawn by nothing new: the scratch's preview already shows the loop and its start.
- **Follow the surface map (SOQ8):** shown when the run's plan setup has a stock map in app settings (`surfaceMaps`, `<planId>/<setupId>`), **ticked at first when the map is complete** (an incomplete one would be refused, so it starts unticked); the user's choice holds while the dialog is open. Ticked, the check and the start send `surfaceMap` (`followArg` with the follow limit, as the pre-flight); the quick cut follows it (`QuickCutContext.heightMap`, [run-quick-cuts.md § Scratch an outline](../modes/run-quick-cuts.md#scratch-an-outline)), anchored at the work zero X0 Y0 (a quick cut has no touch-off spot). A refusal (the zero moved, the range over the limit, a move more than a cell outside the grid) is the check's error, Scratch waits until the box is unticked or the map retaken. **Decided:** on by default here, unlike the run pre-flight's (off): a scratch is 0.1 mm deep, below most boards' flatness, so the map is the reason it shows; the box is one click away.
- **Summary row Surface:** "Map ± 0.288 mm" (the largest \|dz\|; its (i) the range), "Map not followed" (unticked, warning tone) or "No map" (a plan setup without one; its (i): "No stock map: the line may skip where the top is low", the sketch's sentence). Plan-less: no row (no setup to map).
- **Tests:** `scratch-outline-so6.test.ts` (the trace: approach, the loop's corners in order and back, the height over a lower zero and the machine top cap, a rounded part loop within the tolerance with fewer jogs and the Both link, refusals; the map: every cut point at `−depth + h(x, y) − h(0, 0)` on a warped map, the segments, the safe height untouched, a lower zero, `outlineOnly`, `range`, `run.quickCut.check` with `surfaceMap`), `ScratchOutlineDialog.test.tsx` (Trace first's jogs, no map, the map followed by the check and the start, unticked; axe), hidden e2e `run-scratch-outline.e2e.ts` (Trace first on the simulated machine: nothing cut, the spindle over the start corner above the top; a map falling 0.3 mm along X: the flat simulated stock loses more than the flat scratch's volume).

## Risks

- **Pending setup change and a quick cut job:** quick cuts require "no job"; a pending setup change is not a job, but SO5 must check that a quick cut's start and end leave the pending setup change, its run record and `toolChangeFirst` choice untouched (calibration cuts set the precedent for no plan about the job).
- **Part outline only from through outside profiles:** a part cut by pockets only, or from a side setup, has none; the choice says why.
- **A 0.1 mm line on rough stock** may not show; the depth field and the surface map cover it.
