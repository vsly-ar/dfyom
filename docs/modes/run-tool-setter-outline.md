# Run: tool setter re-zero and outline trace

Status: draft (proposed 2026-12-05 for hardening [DF172](../plans/hardening.md#intake-user-feedback-goes-here) items R2 and R3 of the [gSender research](../research/2026-11-30-gsender-reuse.md#ranked-list); the report's Q1 (no gSender code) and Q2 (order) were taken on their recommendations by delegation D93; [RQ1–RQ11](#questions-for-the-user) open) · Base: [run-probing.md](run-probing.md) (cycle runner, probe check, DF168 touch, DF170 seek), [run-machine.md § Probing and re-zero (M4)](run-machine.md#probing-and-re-zero-m4), [grbl.md § Tool-change position (DF169)](../architecture/grbl.md#tool-change-position-hardening-df169), [z-reference.md](z-reference.md) (reference level `s`, `zeroLevel`), [run-goto.md](run-goto.md) (safe order, machine top, DF214), [alignment.md § Check alignment](alignment.md#check-alignment-rv6) (the perimeter trace), [run-workholding.md](run-workholding.md) (the guard), [run.md § Work area](run.md#work-area-rv7), [run-recovery.md](run-recovery.md) · Safety: [run.md § Safety](run.md#safety) · Terms: [glossary.md](../glossary.md)

**Ideas only.** gSender is GPL-3.0-only; nothing here is ported from it (report Q1, D93). The behaviour is described from the research report and GRBL's own documentation; the design, names and code are DFYOM's.

## Summary

Two Run additions for a 3020-class GRBL router with a single Z touch plate:

- **R2 · Re-zero on the tool setter.** The touch plate lies at a **fixed machine X/Y off the stock** (on the spoilboard) and serves as a **tool setter**. Once per setup, with Z zeroed on the stock, the current tool is probed on the setter and DFYOM keeps the **setter height**: where the setter's contact lies in the setup frame. At every later tool change the new tool is probed on the setter and G54 Z is set from that height. No stock surface is needed (vacuum table, faced or cut-away top, offcuts, a resume after a broken bit), the plate's thickness cancels out, and the exported gCode does not change.
- **R3 · Trace outline.** In the pre-flight, a button traces the **program's XY outline** (the convex hull of its cutting moves, or its bounding rectangle) with the spindle off, at the safe height, as guarded, cancellable jogs. The operator sees where the job lands on the real stock before it cuts. It reuses Go to's safe order and Check alignment's outline walk.

Both are UI compositions on the existing jog, probe-cycle and guard paths. No new agent tool; `tools/list` grows by about 0.3 K (the machine field, [§ Agent API](#agent-api)).

## The user's hardware (facts this design assumes)

| Fact                                                                                                                                                      | Consequence here                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Z touch "pill" plate only (probe kind `zPlate`)                                                                                                         | The same plate zeroes tool 1 on the stock and then becomes the setter: it is moved once per setup, then must stay put until the setup ends.                                                                                                                                                        |
| A 3D probe later, mounted on the Z carriage as an **offset probe** ([Q220](../plans/v0.5-run.md#questions-for-the-user))                                  | It cannot measure tool length (it is not the tool), so it does not replace the setter. GRBL 1.1 has **one probe input** (A5): plate and 3D probe share it. If the probe's tip hangs below the bit, it can touch the spoilboard first during a setter probe and stop it early: [§ Safety](#safety). |
| GRBL 1.1f (Monport), `[OPT:VMZHL,35,254]`: **forced origin** (`Z`), homing towards + on every axis ([DF174](../architecture/grbl.md#build-options-df174)) | Every axis spans `[−travel, 0]` with MPos 0 at the pulled-off home position; the **machine top Z is 0** (DF214). All positions here are machine coordinates from the envelope, so nothing special-cases the build.                                                                                 |
| Homing on all axes, **switches at both ends** of every axis                                                                                               | A probe that misses can reach the **Z bottom switch** before `ALARM:5`: a hard limit (`ALARM:1`) loses the position. Seeks are bounded by the work area or a known contact, not only by `$132` ([§ Seek bound](#the-seek-bound)).                                                                  |
| 3020-class machine: short Z travel, a few mm above the stock with long tools (DF214)                                                                      | The tool-change wait is near the top; moves to the setter go at the tool-change height, never lifting above the top; the trace height is capped at the top with a note.                                                                                                                            |

---

## R2 · Re-zero on the tool setter

### Problem

Every tool change re-zeroes Z for the new tool's length. Today DFYOM guides a touch-off on the tool run's [Z reference surface](z-reference.md) (Probe Z with the plate on it, or Set Z zero there). That needs a flat, reachable patch of the stock: DF69 finds one on faced floors, but it fails or gets fiddly with a vacuum table and a fully cut top, with small offcuts, after a cut-off, and in recovery after a broken bit when the surface under the spot is already machined away. A fixed tool setter needs no surface at all ([z-reference.md § Not covered](z-reference.md#not-covered-later), Q89); the touch plate placed at a fixed spot on the spoilboard is a free one.

### Model

| Symbol / name            | Meaning                                                                                                                                                                                               |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Setter spot**          | Machine X/Y where the plate lies as a tool setter: machine field `toolSetter: { x, y }` (lengths, machine coordinates within the travel, X and Y both; [RQ2](#questions-for-the-user)).               |
| `c`                      | Machine Z of a setter contact (the slow probe's contact, as Probe Z, [run-probing.md](run-probing.md#probe-z-from-any-height-df170)).                                                                 |
| `g`                      | G54 Z (machine) when the contact was measured.                                                                                                                                                        |
| `ℓ`                      | `zeroLevel`: the level of the surface G54 Z was last set on, in the setup frame (0 = stock top, `s` < 0 for a lower surface, [z-reference.md](z-reference.md#implementation-notes-df69)).             |
| **Setter height** `h`    | `h = c − (g − ℓ)`: the contact's Z in the **setup frame** (stock top = 0). Independent of the tool (the tool length is in `c` and `g` alike) and of the plate's thickness.                            |
| **Re-zero** at level `s` | Probe the new tool on the setter (contact `c′`), then `G10 L2 P1 Z<c′ − h + s>` and `zeroLevel = s`. `s` is the tool run's reference level (0 for the stock top), so DF69's export shift still holds. |

Worked example: stock 18 mm on the spoilboard, a 10 mm plate on the spoilboard. Tool 1 is zeroed on the stock top (`ℓ` = 0). Its setter contact is 8 mm below the stock top: `h` = −8.000. Tool 2 touches off on Facing 1 floor (`s` = −0.5): its setter contact `c′` gives G54 Z = `c′` + 8.000 − 0.5, which is the faced floor for tool 2, exactly as Probe Z on that floor would give.

**Why this survives re-homing and lost Z steps:** `h` is a physical height difference. A later contact `c′` is read in the frame of that moment, so a homing offset or lost Z steps between the measurement and the re-zero cancel out: the re-zero puts Z0 where the stock top really is for the new tool. It does not survive the plate or the stock moving.

**Why not `G43.1` (dynamic tool length offset):** the post never emits it ([grbl.md § Output dialect](../architecture/grbl.md#output-dialect)), other senders would not know about it, and G54 Z is already what DFYOM's tool-change flow, the run journal, recovery and the run scene follow. Writing G54 Z keeps one zero.

### The reference and when it is stale

The **setter reference** is `{ h, setupId, tile?, measuredAt, tool }` kept by the machine host per connection ([RQ5](#questions-for-the-user) for keeping it longer). It is valid only for the setup (and tile) it was measured in, and becomes **stale** when:

- a **setup change** begins (the stock was turned, moved or replaced; the new setup's first tool is zeroed on the stock again, then the reference is measured again);
- **G54 Z is written by anything but the setter re-zero** (Set Z zero, Probe Z, a quick slot or the recovery's "Restore work zero"): the tool may be the same but `g − ℓ` moved, so `h` is wrong. The navigator says "Z zero changed after the setter reference was measured: measure the reference again.";
- the connection closes (unless RQ5 (a) keeps it);
- the operator presses **Clear**.

A **Check** (re-probe the tool in the spindle on the setter before changing it, [RQ1](#questions-for-the-user)) compares the new `h` with the kept one: within 0.05 mm it is refreshed silently ("Setter reference checked: 0.012 mm off, updated."); beyond, a warning: "The setter reads 0.430 mm off the reference: has the plate moved? Measure the reference again with Z zeroed on the stock." and the reference turns stale.

### Flows

**A · Measure the reference** (once per setup, right after Z is zeroed on the stock; navigator Probing tab, setup-change prompt, or the first tool-change dialog before the old tool comes out):

1. The plate is on the stock for tool 1's Probe Z as today (or the operator set Z zero by hand).
2. The operator puts the plate at the setter spot (the dialog says where: "Put the plate on the spoilboard at the tool setter (machine X −280.000 Y −20.000) and leave it there until this setup is done.").
3. **"Measure on the tool setter"**: the move to the setter ([§ The moves](#the-moves)), the DF168 touch, the probe (seek and slow probe), the retract. DFYOM keeps `h`; G54 is not written.
4. Back to where the move started (the tool-change wait, or the position before).

**B · Re-zero at a tool change** (the tool-change dialog, or the resume's tool wait):

1. With a valid reference: optional **Check** before the old tool comes out ([RQ1](#questions-for-the-user)). Without one: the dialog leads with flow A for the tool still in the spindle ("Before you change the tool, measure it on the tool setter.") when Z is still valid for it, else offers only the surface touch-off of today.
2. The operator changes the tool (the jog pad and cards as today).
3. **"Re-zero on the tool setter"**: the move to the setter, the DF168 touch, the probe; the host writes `G10 L2 P1 Z<c′ − h + s>` with the tool run's level `s` and records `zeroLevel = s`; the retract.
4. **Return** to the wait position ([RQ6](#questions-for-the-user)): up to the tool-change height, then X/Y back to where the wait began, so the program continues exactly as written (its next lines are `G0 Z<clearanceZ>` in the new WCS, then the next X/Y).
5. **Continue** as today; the `zUnset` warning clears as after Probe Z.

**Manual control and external files:** the same flows with `s` = 0 and no setup id (the reference belongs to the connection and turns stale on any other G54 Z write). An external file's `M6` wait gets flow B like a plan's tool change.

**First tool of a setup** (`toolChangeFirst`, [run.md DF208](run.md#tool-and-setup-change-dialogs-df206)) and the **resume** lead-in's tool wait ([run-recovery.md § The lead-in](run-recovery.md#the-lead-in)): flow B when a valid reference exists for that setup; else today's touch-off.

### The moves

All motion is guarded jogs (`run.machine.jog { to }`, one `$J=G21 G53 G90 … F…` per step, machine targets from the live `WCO`), built by a pure `setterMoves` beside `goToMoves` and sent through the run store's `moveTo`, as "Move to touch-off spot" does:

1. **Up** to the tool-change height (`Machine.toolChangeAt()` Z, never above the machine top: 0 on the user's forced-origin build) when lower; Z never moves down before X/Y.
2. **X/Y** to the setter spot at that height, at the jog feed.
3. The **probe** itself (not a jog): the host's probe-cycle runner with `G38.2` toward a work-coordinate target (GRBL rejects `G53` with `G38.x`), seek then slow probe, retract by `retract` with `G53 G0 Z` (as Probe Z, [run-probing.md](run-probing.md#the-cycle-runner-rv3)).
4. **Return** (flow B step 4, flow A step 4): up to the tool-change height, X/Y back.

The host command probes **only at the setter spot**: it refuses when the machine's X/Y is more than 0.5 mm off it (rule `notAtSetter`), so a stray click cannot probe over the stock with the setter's arithmetic.

### The seek bound

[RQ4](#questions-for-the-user). The seek starts high (the tool-change height) and must stop before anything but the plate:

- **First contact at the setter in this connection:** DF170's bound: homed, down to the bottom of the Z travel, cut to the **work area** (RV7) and to 1 mm above a known bed (RV11). On the user's machine the bottom switch sits at the end of Z: without a calibrated Z work area ([DF221](run.md#work-area-calibration-df221)) a miss can trip the Z− hard limit instead of `ALARM:5`. The setter's settings line says so until Z's far side is marked: "Calibrate the Z work area first: a missed probe would otherwise run into the Z bottom switch."
- **Later contacts:** at most **30 mm below the lowest setter contact of this connection** (a tool up to 30 mm shorter than any measured), also cut to the bound above. A longer tool simply touches sooner. The confirmation states the bound: "The bit moves down at most to machine Z −62.000, 30 mm below the last contact on the setter."

### Checks and gates

| Check                                    | Refusal / finding                                                                                                                                                                                                                             |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Homed in this connection                 | "Home the machine first: the tool setter is a machine position." (the spot is machine X/Y)                                                                                                                                                    |
| Setter spot set                          | Buttons absent without it; Machine settings › Tool change sets it.                                                                                                                                                                            |
| Spot inside the travel and the work area | Go to's travel finding on the step ("X would leave the work area: …"); the field's `machineCoordinate` rule at save.                                                                                                                          |
| Spot off the stock                       | With a plan setup and G54 X/Y set: the spot (with `probePlateSize` / 2 around it) inside the stock's footprint at the live zero is a finding `setterOnStock` with Go to's "Go anyway"; the plate on the stock is not a setter.                |
| Workholding guard                        | The move at the tool-change height **and the probe column** (from there down to the seek bound, the tool's envelope) through the guard, as Check alignment's Measure ([run-workholding.md](run-workholding.md#go-to-and-the-touch-off-spot)). |
| Idle, no motion, spindle off             | Go to's gate (`goToGate`), plus the probe runner's guards (spindle 0 rpm, probe input open).                                                                                                                                                  |
| Probe check and DF168 touch              | As every Probe Z: the probe buttons enable after a touch of the plate to the bit since the dialog opened ([run-probing.md](run-probing.md#a-touch-before-each-probe-z-df168)).                                                                |
| Re-zero needs a valid reference          | "No setter reference for setup 2: measure one with Z zeroed on the stock." / the stale reasons above.                                                                                                                                         |
| At a run's tool change: inside the wait  | Allowed while the run waits at a tool change (nothing of the program is in GRBL's buffers, M4's rule), or Idle without a run.                                                                                                                 |

### UI sketch

- **Machine settings › Tool change** (Run inspector, beside DF169's tool-change position; and the Library window's Machine tab): a group **"Tool setter"** with X and Y (machine, project unit), **"Use current position"** (homed, Idle: takes the live machine X/Y), **"Clear"**, and the hint "Where the touch plate lies as a tool setter, off the stock. Tool changes can then re-zero Z on it without touching the stock." When the tool-change X/Y is unset, a link "Wait for tool changes here too" sets it to the same spot (the wait then sits right above the setter).
- **3D view (Run):** while homed and the spot is set, a small disc of the plate's size at the setter spot on the bed (`--vp-info`), labelled "Tool setter" on hover; with a reference, a tick on the disc at the setter height. The move's path preview is Go to's dashed path while a setter button is hovered or focused.
- **Navigator, Probing tab:** a row **"Tool setter"**: the reference line ("Setter: 8.012 mm below the stock top · setup 1 · 14:02", "No reference", or the stale reason in the warning tone), **"Measure on the tool setter"** and **"Clear"**.
- **Tool-change dialog** (left column, [run.md DF206](run.md#tool-and-setup-change-dialogs-df206)): with a setter spot, a block **"Tool setter"** above "Move to touch-off spot", in this order: the reference line; **"Check on the setter"** (valid reference, before the change) or **"Measure on the setter"** (none yet); **"Re-zero on the setter"** (valid reference). The DF204 inline probe touch serves both. Below a rule, today's surface controls stay ("Move to touch-off spot", "Set Z zero here", Probe Z) as the fallback.
- **Cards** (right column): with a valid reference the touch-off card reads "**Re-zero the new tool on the tool setter**: DFYOM moves to it, probes and sets Z for _Facing 1 floor_. The plate must not have moved since 14:02." Without one, a first card "**Measure Flat 6 on the tool setter** before you take it out: DFYOM keeps where the setter lies." The DF69 surface stays named in the program and in the card's details line, for the record.
- **Confirmation** (rule 3, motion the operator has not seen): each setter button opens no separate dialog; it shows its steps under it before the press, as Go to's steps list ("1 · Up to machine Z 0.000 · 2 · To the setter X −280.000 Y −20.000 · 3 · Probe down at most to Z −62.000 · 4 · Back to the wait position"), and the press is the confirmation, enabled after the DF168 touch. The steps name the plate: "The plate must lie at the setter, the clip on the bit, the spindle off."
- **Missed probe:** the alarm panel at the dialog's bottom, as M4: "No contact on the tool setter (Alarm 5): is the plate at machine X −280.000 Y −20.000 and the clip on the bit? Unlock, then try again." Nothing is written; the run keeps waiting.

---

## R3 · Trace outline in the pre-flight

### Problem

The pre-flight checks the program against the travel, the work area and (with the guard) the workholding, in numbers. The operator still cannot **see** where the job lands on the real stock: whether the stock is where the plan thinks, whether a clamp or screw sits under the path, whether a small offcut is big enough. [Check alignment](alignment.md#check-alignment-rv6) traces the **stock's** outline; R3 traces the **program's**.

### Model

- **The outline:** the XY of every **feed move** (`G1`/`G2`/`G3`; arcs sampled within 0.05 mm) of the program that will stream, tool centre, in work coordinates. Rapids are left out (they run at the clearance height, which the plan already checks). Shape ([RQ7](#questions-for-the-user)): the **convex hull** (default) or the **bounding rectangle**. The hull is simplified to at most 64 vertices, each dropped vertex moving the boundary inward by at most 0.5 mm. The steps say "the bit's centre follows the outermost cut; the cut reaches one bit radius (3.000 mm) further".
- **Which program:** exactly what `run.job.check` checks: the plan's export for the run's setup, a resume or "Start at line…" from its start line on, a calibration program, a quick cut, an external file (its feed moves as the soft-limit check reads them). Multi-tool programs: one outline of all tools' cuts (the largest radius is named).
- **Trace height** ([RQ8](#questions-for-the-user)): a height **above the stock top of the current zero** (`WCO Z − zeroLevel`, as Go to's safe height), default the setup's **clearance height** (5 mm without a plan), never lower than 2 mm; capped at the machine top, with Go to's note when it does ("The top is only 3.000 mm above the stock top …").
- **Order:** start at the hull vertex nearest the spindle's current X/Y, walk counter-clockwise seen from above (as Check alignment), end back at the start vertex.
- **Feed:** the jog feed slider, Z capped at the machine's Z max rate (Q155's rule); the dialog shows the length and "about N s".

### The moves

A pure `outlineTraceMoves({ outline, from, wco, zeroLevel, height, top, envelope })` in `src/core/run/outline-trace.ts`:

1. **To the start vertex** in Go to's safe order (`goToMoves`: Z up first when below the trace height, then X/Y, never down before X/Y), ending at the trace height.
2. **Each hull edge** as one jog at the trace height, closing at the start vertex. GRBL queues the `$J=` lines (the host's `jogQueue`, DF214); one jog cancel (`0x85`) drops them all.
3. The spindle stays at the start vertex at the trace height when done.

Every jog is a machine target (`$J=G21 G53 G90 X… Y… Z… F…`), so the build's frame (forced origin, homing direction) comes from the envelope like every other move; nothing is written to the program and no `G0` is sent.

### Checks and gates

- **Gates:** connected, **homed** (the trace is machine moves; not homed → "Home the machine first: the position is unknown."), a work zero set (G54 set in this connection or allowed by DF177), Idle, not jogging, spindle not reported on (`goToGate`), no run job (the pre-flight opens before the job starts).
- **Travel and work area:** every step's end (`stepsViolation`); a refused step disables Go with Go to's text.
- **Workholding guard:** every step at the trace height, the incoming tool's envelope; a contact is Go to's finding with "Go anyway (the clamps are not where the plan says)". A convex hull can bridge over a clamp that sits in a notch of the part: the guard is what catches it, the rectangle catches more.
- **Spindle:** a hand-switched router reports nothing: the footer says "Make sure the spindle is off." on a real machine.
- **Nothing to trace:** no feed moves (an empty program) → the row says "The program has no cutting moves."

### UI sketch

- **Pre-flight ("Start run?"):** a row **"Outline"** under the soft-limit row: "Trace where the job cuts, spindle off, at Z 10.000 above the stock top." and a button **"Trace outline…"** (enabled with the gates above, else disabled with the reason). On a real connection the air-cut hint gains "… or trace the outline first." The trace is optional ([RQ10](#questions-for-the-user)).
- **Pressing it** closes the pre-flight and opens the **trace dialog** at the window's end edge without a scrim (as Go to and Check alignment), so the 3D view and the DRO stay visible:
  - **Shape** segmented control "Hull" / "Rectangle"; **Height above the stock top** (quantity field); the facts: vertices, length, feed, "about 25 s".
  - **Steps list:** "1 · Up to Z 10.000 · 2 · To the start corner X 12.000 Y 4.000 · 3 · Around the outline, 14 corners, 486.000 mm".
  - **Go** (Enter) starts; while moving the footer's **Stop** (the jog cancel), Escape and Close stop; a stop short says "Stopped at X … Y … Z … (work)." and Go starts again from the nearest vertex. At the end: "Back at the start: the trace is done." with **Trace again**.
  - **"Back to Start run?"** (primary once the trace is done) closes the dialog and reopens the pre-flight, whose checks run again (the work zero may have been changed meanwhile).
- **3D view:** while the pre-flight or the trace dialog is open, the outline as a dashed polygon at the trace height (`--vp-selected`, no depth test, Go to's path style) and its projection on the stock top as a thin line; the path to the start vertex as Go to's path.
- **Navigator:** "Trace outline…" also in the Probing tab beside Check alignment ([RQ9](#questions-for-the-user)), enabled with a plan setup or a loaded file and a work zero.

---

## Safety

| Risk                                                                             | Mitigation                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Plate missing or clip off** at the setter: the bit plunges into the spoilboard | DF143 probe check and the DF168 touch before every setter probe; the seek bound ([above](#the-seek-bound)): 30 mm below a known contact, else the work area or 1 mm above a known bed; the confirmation names the bound.                                                                                      |
| **Missed probe reaches the Z bottom switch** (switches at both ends)             | Bound by the calibrated Z work area (DF221) or the last contact; until Z's far side is marked, the setter row warns. A hard limit still stops the machine safely (GRBL `ALARM:1`), but the position is lost: home again, [run-machine.md § After a hard limit](run-machine.md#after-a-hard-limit-df134).      |
| **Missed probe** (`ALARM:5`) at a tool change                                    | As M4: the alarm stays for the operator, the run keeps waiting (nothing of the program is buffered), the position stays homed, **nothing is written**; Unlock, fix, probe again or fall back to the surface touch-off. A failed re-zero after a successful Check leaves G54 Z the old tool's: `zUnset` warns. |
| **Plate moved** between reference and re-zero                                    | Wrong Z by the move: the reference line and the card say "the plate must not have moved since 14:02"; the Check before the change measures drift (0.05 mm warns and marks it stale); fixing the plate (a shallow pocket in the spoilboard, tape) is advised in the setter hint.                               |
| **Offset 3D probe below the bit tip** (Q220, shared probe input)                 | It would touch the spoilboard first and stop the probe early: a contact far above the expected one (more than 30 mm above the last contact) is refused as "implausible: is another probe connected?"; the 3D probe's own doc must keep its tip retracted above the bit during Z probes.                       |
| **Stale reference** after a setup change or another G54 Z write                  | Marked stale by rule ([above](#the-reference-and-when-it-is-stale)); Re-zero is disabled with the reason.                                                                                                                                                                                                     |
| **Crash on the way** to the setter or along the trace                            | Machine-frame jogs only (`$J=` with `G53` targets), checked against the travel and work area per step, through the workholding guard at the height they run, at the tool-change or trace height; X/Y never moves before Z has risen; nothing ever lifts above the machine top (DF214).                        |
| **Spindle running**                                                              | Refused when `FS` reports rpm; on a hand-switched router the footer asks.                                                                                                                                                                                                                                     |
| **Soft limits off**                                                              | The host's own travel and work-area checks apply to every jog either way ([run-goto.md § Checks](run-goto.md#checks)); probes are cut to the travel only with soft limits on (runner rule), so the setter's bound above is what limits them.                                                                  |
| **Machine-frame positions before homing**                                        | The setter spot and the trace need a homed machine; "Use current position" is refused unhomed (positions count from power-up).                                                                                                                                                                                |
| **G53 in programs**                                                              | None added: the post's only `G53` stays the DF169 tool-change lift ([grbl.md](../architecture/grbl.md#output-dialect)); the setter and the trace are Run-side jogs and probes, so exports and goldens do not change and other senders keep the surface touch-off comments.                                    |
| **Agents**                                                                       | Motion and probing on a real connection stay UI only (Q50): the setter command is UI-only and the trace is jogs, which agents may send on the virtual machine only.                                                                                                                                           |

## Agent API

Budget: about 2 K headroom in `tools/list`; this design spends about **0.3 K**.

- **Machine field:** `library.machine.{add,update}` gain `toolSetter: { x, y }` (lengths; one-line description "Tool setter spot, machine X/Y"), reusing the `toolChange` point's shape (+~0.3 K; the only `tools/list` growth). `library.machine.get` shows it (output schema).
- **Setter probe:** a new host command `run.machine.probeSetter { step: 'measure' | 'check' | 'rezero' }` with **`agentTool: false`** (UI-only, like `run.machine.spindle`, [llm-api.md](../architecture/llm-api.md)), `machine: true`, a job like Probe Z: 0 chars in `tools/list`. It probes at the current position (refused off the spot, `notAtSetter`) with the bound and the level `s` the host knows from the run. The moves are `run.machine.jog { to }`.
- **State:** `run.status.get` gains `toolSetter: { height, setupId, measuredAt, stale? } | null` (output schema only; not in `tools/list`), so an agent watching a run sees whether the next change can re-zero on the setter.
- **Trace:** no command; `run.job.check`'s result gains `outline: { hull: [x, y][], rect: [x, y][] }` (work coordinates, mm; output schema only), which the pre-flight and an agent read. The trace's moves are `run.machine.jog { to }`.
- **Rejected:** a `run.machine.goTo`/`trace` tool (Q156's reasoning: agents cannot move a real machine; the step builders are headless and reusable later).

## Tests plan

- **Core, pure:** `tool-setter.test.ts`: `h` from `c`, `g`, `ℓ`; the re-zero line for `s` = 0 and `s` < 0 (G54 equals what Probe Z on that surface gives); invariance under a Z frame shift between measure and re-zero (homing offset, lost steps); stale rules (setup change, other G54 writes, check drift above/below 0.05 mm); the seek bound (first contact: work area / bed floor / travel; later: 30 mm below the lowest contact; the implausible contact); `setterMoves` (up first, never above the top: 0 on a forced-origin frame and −pull-off on the default build; X/Y at the tool-change height; return). `outline-trace.test.ts`: hull of lines, arcs and helices, rapids excluded, rectangle, simplification within 0.5 mm and ≤ 64 vertices, the start vertex nearest the spindle and counter-clockwise order, a resume's outline from its start line, the height (default clearance, 2 mm minimum, capped at the top), travel and work-area refusals per step, both homing frames.
- **Host, emulator:** `host-serial.test.ts`: a virtual setter (a plate in the probe scene at a fixed machine X/Y, [grbl.md § Probe scene](../architecture/grbl.md#probe-scene-rv3), new obstacle kind) → measure, tool swap (the emulator's tool length changed), re-zero: the new tool's tip at work Z 0 lands on the stock top within 0.001 mm, and on a faced floor with `s`; `notAtSetter`; a miss → `ALARM:5` at the bound, nothing written, homed kept; the run keeps waiting at the tool change after the miss.
- **Commands:** `commands.test.ts`: `run.machine.probeSetter` is not in the agent registry (parity test), refused for agent sources on a real target, `run.status.get` reports `toolSetter`; `run.job.check` returns `outline`; a trace's jogs on the virtual machine end at every hull vertex at the trace height within 0.01 mm and never pass the top.
- **Renderer:** `ToolSetter.test.tsx` and `RunMode.test.tsx` (the settings group and "Use current position" gate, the Probing row, the tool-change block's order and gates, the steps text, the DF204 touch gating, the stale reasons, the missed-probe panel; axe); `OutlineTraceDialog.test.tsx` (pre-flight row and its gate, shape and height, the steps, Go, Stop → "Stopped at", Trace again, Back to Start run? re-runs the check, the guard finding and Go anyway; axe).
- **E2E (hidden, virtual machine):** `run-tool-setter.e2e.ts`: a two-tool plan, tool 1 probed on the stock, reference measured, tool change re-zeroed on the setter, the run finishes and the second tool's cuts match the unshifted program's in setup-frame Z (as DF69's e2e). `run-outline-trace.e2e.ts`: pre-flight → Trace outline → the trace visits the hull → back → Start run. Light/dark renders with `DFYOM_RENDERS=1`.
- **Real machine (the user's):** measure the reference, swap two bits, re-zero on the setter, compare with a Probe Z on the stock (within 0.02 mm); a trace over a clamped offcut.

## Slices

Priority order. Each slice keeps `npm run check` green, updates this doc (an implementation section) and the hardening DF172 row, and can merge on its own; the doc moves to `accepted` when RQ1–RQ11 are answered.

| Slice | What                                                                                                                                                                                                                              | Done when                                                                                                                    |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| TS1   | **Setter core and host:** `toolSetter` machine field and rules; `tool-setter.ts` (height, re-zero, stale, bound, `setterMoves`); `run.machine.probeSetter` (UI-only); `run.status.get` `toolSetter`; the emulator's setter plate. | Core and emulator tests above; `tools/list` measured and logged in llm-api.md (≤ +0.4 K).                                    |
| TS2   | **Setter UI:** Machine settings › Tool setter, the Probing row, the tool-change dialog block and cards, the steps preview, the 3D disc, the missed-probe panel; resume and first-tool waits.                                      | Renderer tests with axe; `run-tool-setter.e2e.ts`; glossary and run.md links final.                                          |
| OT1   | **Outline core and pre-flight:** `outline-trace.ts`; `run.job.check` `outline`; the pre-flight row, the trace dialog, Stop and Back.                                                                                              | Core and dialog tests; commands test of the jogs on the virtual machine.                                                     |
| OT2   | **Outline polish:** the 3D outline and projection, the navigator entry (RQ9), renders.                                                                                                                                            | `run-outline-trace.e2e.ts`; `df172-outline-{light,dark}.png`.                                                                |
| TS3   | **Kept reference** across reconnect, re-home and recovery (RQ5 (a)): the run journal's `toolSetter`, the offer after reconnect and at the resume's tool wait.                                                                     | Recovery tests: an interrupted run, reconnect, home, resume at a tool change with a new bit re-zeroed on the kept reference. |
| TS4   | **The user's machine:** the real-machine checks of [§ Tests plan](#tests-plan).                                                                                                                                                   | Recorded in the DF172 row.                                                                                                   |

## Questions for the user

Numbered RQ for this doc (the research report's Q1–Q3 are separate; Q1 and Q2 were taken by recommendation, D93). "RQ1 ok" takes the recommendation; "all ok" takes every one.

1. **RQ1 – Setter flow at a tool change.** (a) Probe the old tool on the setter before every change and the new one after (two probes per change, nothing kept between changes, gSender-like). (b) **A reference measured once per setup, kept; each change probes only the new tool; an optional "Check" re-probes the old tool first and refreshes the reference (drift > 0.05 mm warns).** (c) Reference only, no Check. _Recommendation: (b)._ One probe per change normally, and the Check gives (a)'s robustness when the operator wants it; (c) has no way to notice a moved plate.
2. **RQ2 – Where the setter spot lives.** (a) **A machine field `toolSetter { x, y }` (machine coordinates, library, beside DF169's tool-change position), with "Use current position".** (b) Run-only, picked per session. (c) The tool-change X/Y itself. _Recommendation: (a)._ The spot is a property of the shop (where the plate sits on the spoilboard); (c) forces the wait onto the setter, which a user may not want, so a link offers it instead.
3. **RQ3 – How the tool-change dialog offers it.** (a) **When the setter spot is set, the setter block leads and today's surface touch-off stays below it as the fallback; the exported gCode is unchanged.** (b) A machine setting choosing one method per machine. (c) Change the export (a setter comment or move before the `M0`). _Recommendation: (a)._ No golden changes, other senders keep the surface instructions, and the fallback is one glance away.
4. **RQ4 – Seek bound at the setter.** (a) **First probe: DF170's bound cut to the work area and the bed; later probes: at most 30 mm below the lowest setter contact of the connection; a warning until Z's work area is calibrated.** (b) Always DF170's bound. (c) A machine field for the setter's machine Z. _Recommendation: (a)._ With switches at both ends a miss should never reach the Z bottom switch; (c) adds a field the first contact already gives.
5. **RQ5 – Keeping the reference beyond the connection.** (a) **Keep it in the run journal and per library machine and setup; after a reconnect or in recovery, offer it ("Use the setter reference from 14:02? The plate must not have moved.") when G54 Z is unchanged; never use it silently.** (b) Per connection only. _Recommendation: (a), as slice TS3._ The setter is most valuable after a broken bit mid-run, when the surface is gone; the reference survives re-homing by construction.
6. **RQ6 – After the re-zero.** (a) **Lift to the tool-change height and return to where the wait began, so the program continues exactly as written.** (b) Stay over the setter and let the program's own moves go on from there. _Recommendation: (a)._ The program's first move after the `M0` is `G0 Z<clearanceZ>` at the current X/Y: from the setter that is a rapid down beside the stock, which the plan never checked.
7. **RQ7 – Outline shape.** (a) **Convex hull of the feed moves (tool centre), with a "Rectangle" choice in the dialog.** (b) Rectangle only. (c) A concave hull. _Recommendation: (a)._ The hull shows a round or L-shaped part honestly; the rectangle is the soft-limit box; a concave hull needs a tuning parameter (and `concaveman` or our own code) for little gain.
8. **RQ8 – Trace height and feed.** (a) **The setup's clearance above the stock top (5 mm without a plan), editable down to 2 mm, capped at the machine top; the jog feed slider.** (b) Check alignment's sighting height (2 mm) at its trace feed (500 mm/min). _Recommendation: (a)._ The safe height is what the request asked for and what the plan's rapids already clear; lower is a choice, guarded.
9. **RQ9 – Where the trace starts.** (a) **"Trace outline…" in the pre-flight (it closes the pre-flight, the trace dialog has "Back to Start run?"), and in the Probing tab beside Check alignment.** (b) The pre-flight only. _Recommendation: (a)._ The pre-flight is where it belongs; the tab entry lets the user check placement before clamping the last screw, without opening "Start run?".
10. **RQ10 – Required or optional.** (a) **Optional; the air-cut hint mentions it.** (b) Required before the first real run of a program. _Recommendation: (a)._ A required step trains clicking through; the soft-limit, work-area and guard checks already refuse what they can compute.
11. **RQ11 – Agent API.** (a) **No new agent tool: `toolSetter` on the machine (≈ +0.3 K), a UI-only `run.machine.probeSetter`, output-only `toolSetter` in `run.status.get` and `outline` in `run.job.check`.** (b) Agent tools for the setter and the trace. _Recommendation: (a)._ Agents cannot move or probe a real machine (Q50) and `tools/list` has about 2 K left.
