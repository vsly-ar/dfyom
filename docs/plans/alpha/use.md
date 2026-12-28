# Alpha review: design, plan, run, docs and agents

Status: accepted · Last updated: 2026-12-25

Findings of the review of 2026-12-25 on main at b4ad5fa7c; the order of work is in [alpha.md](../alpha.md). Severity runs from 0 to 10. A row is deleted when its fix is merged. "Source" and two-digit numbers name review reports that are not kept in the repository.

## 1. Run: a start, a key or a click on a wrong assumption

### UXR1 · Shift with any other key lowers the tool

sev 10 · gate: safety-before-DFYSM · effort S · breaks no · tracked no · checked yes
In the default jog key set, Shift alone is Z−. Only Ctrl, Cmd and Alt cancel a press, so Shift+2, Shift+Tab, `?` or a pan with Shift+arrow drives Z down, continuously while held.
Direction: cancel the press as soon as another key goes down, or give Z− a key that is not a modifier.
Code: `src/renderer/src/modes/run/useJogHotkeys.ts` (`onDown`). Source: 03.

### UXR2 · Marks left from the last piece make the tool plunge into a new blank, and the start dialog does not name them

sev 9 · gate: safety-before-DFYSM · effort S · breaks no · tracked DF1242 (S2, too low) · checked yes
Operations marked as cut in Design are left out of the program. The start dialog lists only pass marks made in Plan; design marks appear only when every operation of the setup is marked. A pocket on the floor of a skipped one then starts at full depth in solid material. This difference is deliberate (`docs/modes/cut-state.md`, "The design's marks differ on purpose"), but the test shows the reason is not safe enough.
Direction: always list skipped operations near the top of the start dialog with Clear marks, and ask whether this piece is already cut there when a remaining operation stands on one.
Code: `src/renderer/src/modes/run/PlanChecks.tsx` (`CutPassCheck`), `CutMarks.tsx` (`AllCutOffer`). Source: 03. Related: SP5, DIR6.

### UXR3 · One Enter starts the next side with the last side's work zero

sev 9 · gate: safety-before-DFYSM · effort S · breaks no · tracked no · checked yes
The setup-change dialog accepts Enter one second after it opens, even when nothing was zeroed since the change. The tool-change dialog blocks Enter in the same situation. Enter was added at the user's request (DF674); only the guard is missing.
Direction: no key starts while X, Y or Z is not zeroed since the change; the store already has `zeroSinceChange`. Treat the button as in the next row.
Code: `src/renderer/src/modes/run/SetupChangeDialog.tsx:281` against `RunDialogs.tsx:1155`. Source: 03.

### UXR4 · SF2 · A run continues after a tool change without a new Z zero

sev 8 · gate: safety-before-DFYSM · effort S · breaks no · tracked partly DF1217 (reopens DF204) · checked yes
Continue stays enabled while the app knows that Z is not set for this tool, and the core command does not refuse either. With practice errors on, 2 of 5 simulated runs drove the second tool into the stock. On a serial connection the same note also appears for the first tool, just after it was zeroed, which teaches people to ignore it.
Direction: replace Continue by "Set Z zero here" and "Z is already right" while Z is unset, let `run.job.continue` refuse without an explicit argument, and accept the zero just set for the first tool.
Code: `src/renderer/src/modes/run/RunDialogs.tsx:1175` (disabled for travel and offset only). Source: 03, 06.

### UXR9 · With a dialog open during a run, the first click on Feed hold only closes the dialog

sev 6 · gate: safety-before-DFYSM · effort S · breaks no · tracked no · checked yes
Only Stop is lifted above dialogs. Feed hold beside it looks usable, but the machine keeps cutting until a second click. Escape does hold.
Direction: lift the whole machine group above the overlay.
Code: `--z-safety` is used only in `src/renderer/src/ui/StopControl/StopControl.module.css`. Source: 03.

### UXR5 · After a lost connection the emergency-stop advice is behind the dialog

sev 6 · gate: safety-before-DFYSM · effort S · breaks no · tracked no · checked yes (texts; the layout not)
The dialog says calmly that the run was interrupted. The line that the machine may still move and the spindle may be on is dimmed in the inspector behind it, and the machine badge leaves the toolbar.
Direction: make that line the dialog's headline and keep a red "Connection lost" badge until it is dealt with.
Code: `src/renderer/src/messages/run.ts:3711-3722` (dialog) and `:3799` (the panel's line). Source: 03.

### UXR6 · After a hard limit the dialog says the controller was reset, which is not true

sev 5 · gate: before-DFYSM · effort S · breaks no · tracked no · checked yes
The sentence "DFYOM held the feed and reset the controller" is shown for every alarm, while the reset is a separate step the user must take. That step is out of sight at 1280×800 and 1440×900.
Direction: say that the controller stopped itself and must be reset, and put "Reset and unlock" in the dialog. Let the alarm badge lead there.
Code: `src/renderer/src/modes/run/RunDialogs.tsx:1565`, `messages/run.ts:3682`. Source: 03.

### UXR8 · The start dialog hides the reason why Start is disabled

sev 5 · gate: before-DFYSM · effort M · breaks no · tracked no · checked no
Blocking findings stand below the facts, out of the first screen. Without a work zero the advice is about tool-change heights instead of the zero. "Finalize and start" can also make the plan read-only without starting.
Direction: blocking findings first and repeated beside Start, only the missing zero while there is none, all checks before finalizing. The laser start dialog is the model.
Source: 03.

### UXR12 · After Stop and a restart of the app, nothing offers to continue

sev 4 · gate: before-DFYSM · effort S · breaks no · tracked no · checked no
The stop is remembered, but only as an entry in the start dialog's "Start at" list, while the default is Beginning. Before the restart the same screen offers "Resume from…".
Direction: show the stopped passes and "Resume from…" after reopening too.
Source: 03.

### UXR16 · After a normal stop the next simulation reports a crash that is not one

sev 3 · gate: alpha · effort S · breaks no · tracked no · checked no
The program's own lift out of the cut counts as a rapid in material. False alarms weaken the message that reveals UXR2.
Direction: ignore a straight lift out of a cut that is already there.
Source: 03.

## 2. Run: seeing what matters at the machine

### UXR11 · The end of a run and a waiting machine are silent

sev 5 · gate: alpha · effort S · breaks no · tracked no · checked no
A finished and a stopped job both show a grey "Idle" badge. No system notification was found for the end, a waiting tool change or an alarm.
Direction: "Done" and "Stopped" badges that stay until the next action, and a notification with an optional sound.
Source: 03.

### UXR7 · UXR10 · During homing and during a run, disabled controls cover what is needed

sev 5 · gate: before-DFYSM (Home), alpha (running layout) · effort S for Home, M for the layout · breaks no · tracked DF922 (closed "as designed", only about Time scale) · checked yes (pinned Jog), no (layout)
Right after connecting, the pinned and disabled Jog section covers Home at 1280×800 and 1440×900. During a run, time left, progress and overrides lie below the fold under disabled controls.
Direction: pin Jog only while jogging is possible. While a job runs, show large time left, current operation, next stop and overrides instead.
Code: `src/renderer/src/modes/run/RunNavigator.tsx:331`. Source: 03. Reopen DF922 with this evidence.

### UXR14 · Items still to do look done above Start run

sev 3 · gate: alpha · effort S · breaks no · tracked no · checked no
"Homed" and "Work zero" differ from their done state only by a small tick, and a zero that is off the stock counts as done.
Direction: name what is missing ("Not homed") and link to it.
Source: 03.

### UXR13 · Quick cuts suggest feeds for softwood whatever is on the machine

sev 4 · gate: before-DFYSM · effort S · breaks no · tracked no · checked yes
The material is fixed to softwood when the panel opens, although the plan's stock is known. The feeds themselves were not compared.
Direction: start with the plan's stock material, as Scratch outline does.
Code: `src/renderer/src/modes/run/QuickCutsPanel.tsx:125`. Source: 03.

### UXR15 · A real start takes three or four confirmations of equal weight

sev 3 · gate: later · effort M · breaks no · tracked no · checked no
With a manual spindle the speed is a separate dialog straight after the tool change.
Direction: make the spindle speed the last step of the tool-change dialog.
Source: 03.

### UXR17 · UI16 · Small fixes in Run

sev 3 · gate: alpha · effort S · breaks no · tracked no · checked no
The status bar shows the internal name `run.quickCut.start`. The connection choice returns to Serial port after a simulation and at every launch. Ctrl+3 does nothing while a drop-down has the focus. At 1280×800 the "Touching" buttons of Set X/Y zero are below the fold. "Not connected" and "Simulation" are each shown two or three times.
Source: 03, 15.

## 3. Design: recreating a part from a model

### UXD-01 · FT9 · Recreate ticks suggestions that cut into the part

sev 7 · gate: safety-before-DFYSM · effort M · breaks no · tracked no · checked yes
Every suggested row is ticked by default. On a sloped end, one flat step taken from the middle of the band cuts 1.9 mm into the slope; on a bracket, extra pockets remove material that should stay. The finder has a note for a suggestion that cuts into the part, but tests it only against the section in the middle of each band, so a slope escapes it. The dialog shows "Covers 84 %" and no warning.
Direction: check each suggestion against the model itself, show the volume cut away, and leave such rows unticked. The same number goes to agents.
Code: `src/renderer/src/modes/design/RecreateOperationsDialog.tsx:216`; `src/core/design/reference-operations.ts:760-790`. Source: 01, 09. The cause on the second real STEP part was not traced.
Done: every row is compared with the whole model ([import.md](../../modes/import.md#cuts-into-the-model)), the cause traced there.

### UXD-02 · A 2 mm thick part cannot be recreated

sev 6 · gate: before-DFYSM · effort S · breaks no · tracked no · checked yes (default value and check; the dialog text not)
The suggested outline gets the default 2 mm tabs, which must be thinner than the stock. The whole preview is refused and "Add" is disabled, with the reason only under Details.
Direction: limit the default tab thickness to the stock, or leave tabs out, and name the failing row and its reason.
Code: `src/core/design/operation.ts:853`, `src/core/design/reference-operations.ts:452`. Source: 01.
Done 2026-12-26: two thirds of thin stock ([design.md](../../modes/design.md#profile-with-tabs)); the dialog names the refused row and why.

### UXD-03 · A slope has to be calculated by hand

sev 5 · gate: alpha · effort M · breaks no · tracked no · checked no
There is no way to take a plane from a face of the reference, so the user works out angle, position and size on paper. The result is exact once the numbers are right.
Direction: "Plane from this face" on a picked reference face, filling in region and depth. Build it on the same face finder as DIR8.
Source: 01. Related: DIR8 (automatic recognition), SL5.
Done 2026-12-27: the Reference panel's Slopes group ([reference-tools.md](../../modes/reference-tools.md#plane-from-this-face)).

### UXD-14 · The recreate list is hard to judge

sev 4 · gate: alpha · effort M · breaks no · tracked no · checked no
Several rows read the same and nothing on the part shows which is which. Equal pockets are not grouped as clones, and unsupported places are described in internal terms.
Direction: highlight the hovered row's region, group equal pockets, use plain names.
Source: 01. Repeated findings afterwards belong to UXD-15.

## 4. Design: part size, stock and outline

### UXD-10 · SP2 · FT10 · The default margin is narrower than the default outline slot, so the frame and its tabs hold nothing

sev 7 · gate: safety-before-DFYSM · effort S · breaks no · tracked no (DF545 is about added profiles) · checked yes
A new part and a split piece get a 5 mm margin, while the default slot is 6 mm. The app's own "Add outline" frees the offcuts with 0 tabs, and split pieces are cut loose although they have tabs. For models, the margin is the smallest flat end mill plus 4 mm, which gives 5 mm with a 1 mm cutter.
Direction: one rule for all three places: the outline's slot plus at least 2 mm of frame. The 5 mm decision (PFQ4) should be replaced. Keep the part's sharp corners when adding the outline.
Code: `src/renderer/src/modes/design/split-view.ts:141`, `src/core/design/model-stock.ts:15`, `src/core/design/operation.ts:851`. Source: 01, 08, 09.

### UXD-05 · The outline does not follow the part size, and nothing says so

sev 6 · gate: safety-before-DFYSM (the warning) · effort S for the warning, M for the link · breaks no · tracked no · checked yes
"Add outline" copies the size once. After the part grew from 90 to 130 mm, the outline still cut at 90 and two corner holes fell into the offcut. The checks only ask whether some outline cuts the part free.
Direction: add a finding with a "Match the part" fix now; tie the outline to the part's border in the new model.
Code: `src/core/design/frame-findings.ts:85-110`. Source: 01.

### UXD-06 · The Stock dialog drops an invalid value and carries on

sev 5 · gate: safety-before-DFYSM · effort S · breaks no · tracked no · checked yes
With a red error under Length, "Update stock" and "Create part" still save, using the last valid value, and close. The plan then uses a stock size the user did not type.
Direction: keep the dialog open and focus the bad field.
Code: `src/renderer/src/modes/design/StockSetup.tsx:336` and `:364`. Source: 01.

### UXD-04 · FT6 · Formulas stop at part size, clone count and artwork scale

sev 5 · gate: breaking-window · effort M · breaks yes · tracked no · checked no
"Make the plate 20 mm longer" cannot be one variable, because sizes take none and nothing can name the part's length. Clone count, artwork scale and Plan fields take none either.
Direction: in the window, part size, clone count and scale become formulas, with names for the part's length and width. The stock half depends on the chosen model; Plan fields can wait.
Source: 01, 09.

### UXD-17 · QL12 · UI12 · The Stock dialog's defaults contradict each other

sev 3 · gate: alpha · effort S · breaks no · tracked no · checked no
Changing the class to Aluminium keeps the name "Birch plywood", which is all the rest of the app shows. A model import assumes plywood without asking. With a single stock in the library, "Not selected" is still preset. The note under Material name looks like a drop zone.
Direction: change a default name with its class, show the class beside the name, preselect the only stock. Fix these where the new model puts the stock.
Source: 01, 15.

## 5. Design: adding and editing operations

### UXD-07 · The part's outer edge cannot be chamfered when the outline stands below the chamfer

sev 4 · gate: alpha · effort M · breaks no · tracked no (stage 0b covers chamfer placement) · checked no
The picker offers edges of the raw stock, or leaves the outer edge out, and gives no reason. Moving the outline up cures it.
Direction: offer the edge and move the operation, or show it disabled with the reason.
Source: 01.
Done 2026-12-27: the edge is offered and a click moves the edge break below its operation ([ui.md](../../conventions/ui.md#pick-edges-eb3)).

### UXD-11 · A new pocket can land inside another and cut nothing, without a word

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked no
On a crowded part, placement falls back to the centre.
Direction: a "Cuts nothing" note for every operation that removes no material. SL12 needs the same note.
Code: `src/renderer/src/modes/design/add-place.ts`. Source: 01.

### UXD-12 · Imported and drawn shapes lead nowhere

sev 4 · gate: alpha · effort M · breaks no · tracked no · checked no
After an SVG import nothing appears on the part. The user must know to add a pocket and find the shape in its list. DXF does not say when the drawing is larger than the part.
Direction: "Pocket", "Profile" and "Engrave" on a shape and in the import result, and a note about the size.
Source: 01.

### UXD-13 · A refused Add command does nothing visible

sev 4 · gate: before-DFYSM · effort S · breaks no · tracked no · checked yes
"Layer joint" without an outline closes the menu and nothing happens. The text and plane functions ignore a refusal in the same way.
Direction: show the refusal as a toast, and disable the joint item with its reason.
Code: `src/renderer/src/modes/design/useAddOperation.ts:186-200`. Source: 01.
Done 2026-12-26 for every Add ([navigator and Add](../../conventions/ui.md#navigator-and-add)).

### UXD-09 · "Edit plane" deselects the operation instead of opening the plane

sev 4 · gate: before-DFYSM · effort S · breaks no · tracked no · checked yes
The button selects the bare plane id, while planes are selected by a face id.
Direction: use `faceSelectionId`, with a test.
Code: `src/renderer/src/modes/design/SlopeField.tsx:126`. Source: 01.
Done 2026-12-26.

### UXD-15 · UI2 · Warnings are counted, ordered and grouped differently in each place

sev 4 · gate: alpha · effort S · breaks no · tracked partly DF803 · checked no
The status bar says "0 warnings" beside a panel with two rows. Twelve pockets with one problem give 24 cards in Design and one card in Plan, and the fix must be clicked twelve times.
Direction: one count and one order everywhere, and Plan's grouped card with "fix all" in Design and in the recreate result.
Source: 01, 15.
Done 2026-12-27: a count is its list's cards ([ui.md](../../conventions/ui.md#warnings-and-dfm)).

### UXD-08 · Deleted operations leave warnings from an "Unknown operation"

sev 3 · gate: alpha · effort S · breaks no · tracked no · checked no
Three rows stay in the part panel until it is reopened; the core's list is right. Duplicate list keys are suspected, not proven.
Direction: unique keys. Fix it with UXD-15.
Source: 01.
Done 2026-12-27.

### UXD-18 · UI14 · Apply does not say what is pending

sev 3 · gate: later · effort S · breaks no · tracked DF28 (done) · checked no
The panel says "Part up to date" while the button says "Apply 45". Keeping Apply is a decision; only its wording is at issue.
Direction: name what waits, such as tools.
Source: 01, 15.

### QL7 · Several selected operations cannot be edited together

sev 3 · gate: later · effort M · breaks no · tracked no (recorded as "later, if asked") · checked no
Changing the depth of ten equal pockets takes ten edits.
Direction: for operations of one kind, show depth, corner radius and size, with "mixed" where they differ.
Source: 15.

### QL11 · Usual editing keys do nothing in the design list

sev 3 · gate: later · effort S for rename and select all, M for copy and paste · breaks no · tracked no · checked no
F2, double click, Ctrl+A, Ctrl+C and Ctrl+V have no effect.
Direction: rename in place and select all first. Copy between parts needs FT11.
Source: 15.

### UXD-16 · UXD-19 · UI4 · UI7 · UI9 · UI13 · Small fixes in Design

sev 3 · gate: alpha · effort S · breaks no · tracked no · checked yes (Cmd-click), no (rest)

- A failed import leaves an empty project named after the broken file.
- The hint says "Cmd-click" on Linux (`messages/design.ts:2053`).
- Views and Select edges have the same cube icon; Chamfer and Fillet are missing from the empty state.
- The view is not refitted when the stock grows, and at 1024 px a new operation does not open the folded inspector.
- A new path in the Shape Editor does not start in Draw. "Pocket" for a single-line font gives no reason on hover.
- Make Clones is only in the context menu.
- Long names touch the top of the inspector header, the (i) of Variables sits too high, and "General tolerance" is cut off.
  Source: 01, 15.

## 6. Plan: the right warning before the file is written

### UXP3 · Plan does not say that the last cut leaves the part or its offcuts loose

sev 6 · gate: safety-before-DFYSM · effort M · breaks no · tracked no · checked yes
Plan warns about a loose piece only when another operation follows the cut that frees it. When the outline comes last, as usual, the warning stays in Design. Plan shows only the dismissible note "No workholding", and the simulation ends without a remark.
Direction: repeat the design's finding on the outline in Plan, unless the setup is held on a surface such as tape. Offer tabs only where a frame is left to hold them. The fields themselves may move to Plan with the new model.
Code: `src/core/plan/order.ts:1007-1058`. Source: 02. Root of the test case: UXD-10.

### UXP17 · The export summary contradicts the plan

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked no
Tool changes and times differ between setup, plan and export (the plan's open warnings are counted in it since SF5).
Direction: one source for both numbers.
Source: 02.

### UXP12 · What stays uncut has a number but no picture, and the number can be negative

sev 4 · gate: alpha · effort M · breaks no · tracked no · checked no (the cause of the sign is unknown)
Metrics showed "Leftover −844 mm³". A negative value can mean material removed that the design keeps, and nothing says so.
Direction: show "left" and "cut too deep" as two values with their places, on the comparison that SL2 needs.
Code: `src/core/plan/metrics.ts:376`. Source: 02.

## 7. Plan: tools, passes and the setup

### UXP1 · Every drill you add yourself blocks the plan until you invent three numbers

sev 5 · gate: alpha · effort M · breaks no · tracked no (DF540 fixed the starter drill only) · checked yes
The feeds calculator has no drill data, a documented gap, so a new drill gives three errors and no suggestion.
Direction: careful drill values by diameter and material, marked as estimated. TP7 (prefer the matching drill) should come after this.
Code: `docs/architecture/feeds-speeds.md` (Gaps), `src/core/feeds-speeds/data.ts:192`. Source: 02.
Done 2026-12-27: careful values by diameter and material, their source in Show calculation ([feeds-speeds.md](../../architecture/feeds-speeds.md#drills-uxp1)).

### UXP4 · "Share with" offers a choice that the app then refuses

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked yes
The menu checks type, tool and parameters and leaves the order to the command, whose refusal is code text under Details.
Direction: use the order rule in the menu, and give the refusal a short cause.
Code: `src/renderer/src/modes/plan/workbench/workbench-model.ts:358`. Source: 02.
Done 2026-12-27: only joins the order allows, a refusal says its cause ([proposal-plan-workbench.md](../proposal-plan-workbench.md#implementation-pw8)).

### UXP5 · UXP9 · Added passes cannot be removed, and the roughing pass is titled "Clearing"

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked yes
An added pass can only be switched off, although a warning tells the user to remove it and the command exists. The roughing group has the same heading as the next pass, so the wrong one is easily edited. Added roughing picks the operation's own tool and then warns about it.
Direction: Remove in the pass menu, the pass's own name as title, a larger fitting tool or none preselected. More passes of one type (DIR7) need this first.
Code: `src/renderer/src/modes/plan/workbench/PassesTab.tsx:439`. Source: 02.
Done 2026-12-27: Remove pass in the row menu and on Delete, the group titled Roughing ([proposal-plan-workbench.md](../proposal-plan-workbench.md#implementation-pw8)), only a larger tool chosen by itself ([roughing.md](../../modes/roughing.md#tool-automatic-or-the-users-choice)).

### UXP6 · Ctrl+Enter presses the focused button instead of applying

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked yes
After a pass is added, focus is on "+", so Ctrl+Enter opens the menu again and the change stays pending.
Direction: menu and select triggers ignore Enter with Ctrl or Cmd.
Code: `src/renderer/src/shell/useAppCommands.ts:179-185`. Source: 02.
Done 2026-12-27: Ctrl/Cmd+Enter on a menu or select trigger applies, except in Run and in dialogs ([apply.md](../../architecture/apply.md#keyboard)).

### UXP7 · "New tool…" does not start from the tool the operation needs

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked no
For a 4 mm hole it opens as a 6 mm drill, so a beginner gets the same error again.
Direction: fill in type, largest fitting diameter and flute length from the failed check.
Source: 02.

### UXP8 · One small change makes the whole plan look outdated for ten seconds

sev 4 · gate: later · effort M · breaks no · tracked no (Apply itself is deliberate, DF28) · checked no
The simulation goes blank, all operations are marked and three apply buttons appear. Generating then takes two seconds.
Direction: apply pass edits after a short pause, keep the old picture dimmed, mark only what changed, show one button.
Source: 02.

### UXP10 · Clamp problems are reported far from the clamp

sev 3 · gate: later · effort M · breaks no · tracked no · checked no
The error has no link to the clamp, which is edited two screens down in the setup. A failed arrangement shows a paragraph written for agents.
Direction: a link that selects the clamp, and stock and holding in a place of their own in the new model.
Source: 02.

### UXP11 · Simulation can only be opened from an operation and never shows the whole job

sev 3 · gate: later · effort S for access, M for all setups · breaks no · tracked partly deliberate (`docs/plans/proposal-plan-simulation.md`) · checked no
With a setup or the plan selected, the switch disappears.
Direction: show it there with the scope Setup; later play the setups one after another.
Source: 02.

### UXP15 · UXP16 · UXP18 · Smaller plan advice that is missing or wrong

sev 3 · gate: alpha · effort S · breaks no · tracked no · checked yes (UXP16), no (rest)

- No time per operation in the list.
- "Already used in this plan" counts the operation's own use (`src/core/plan/suggest.ts:103`), and hidden tools are not mentioned.
- Starter tools with the default machine give "Tool rubs" in plywood, and the fix makes the plan much slower.
  Direction: leave the operation itself out, list tools that do not fit with their reason, and try the starter set against the app's own checks.
  Source: 02.

### UI6 · UI15 · UI20 · Small fixes in Plan's views

sev 3 · gate: alpha · effort S · breaks no · tracked no · checked no
In Split view at 2560 px the part is cut off on both sides. Metrics say "Not generated" above values that are there. The Z touch-off mark has no label and uses the selection colour.
Source: 15.

## 8. Between the modes, and the whole window

### QL1 · QL9 · After a crash the start screen does not offer the unsaved work, or not recognisably

sev 5 · gate: before-DFYSM · effort S · breaks no · tracked no · checked yes
A dead app's lock counts as live until its last sign of life is 30 seconds old, and the start screen asks only once. Whoever restarts at once believes the work is lost; it is not. Once offered, every unsaved project is called "Untitled project" beside a red Discard, so with two entries the choice is a guess.
Direction: ask again while the start screen is open, and show the project's name, time and number of parts.
Code: `src/renderer/src/shell/project/StartPanel.tsx:40` and `:97`; `src/main/persistence/lock.ts:27`. Source: 15.
Done: listed at once and asked for again ([persistence.md](../../architecture/persistence.md#crash-recovery)), with name, last change and parts ([ui.md](../../conventions/ui.md#project-files)).

### QL2 · After connecting in Run, Design and Plan show an empty view

sev 5 · gate: before-DFYSM · effort M · breaks no · tracked no · checked yes (the rule and the single first fit)
Run draws in machine coordinates and all modes share one camera, so the part is out of sight until Fit. `docs/conventions/ui.md:346` promises one camera per mode.
Direction: keep the same view of the part when the coordinates change, or one camera per mode as written.
Code: `src/renderer/src/viewport/Scene.tsx` (`FrameOnce`). Source: 15.
Done 2026-12-26 ([mode switching](../../conventions/ui.md#mode-switching)).

### UXP13 · QL3 · No way from a plan operation to its design operation, or back

sev 5 · gate: alpha · effort M · breaks no · tracked no · checked no
A plan error that is cured in Design has no link there, although Design has a one-click fix for the same pocket. The plan's copy is read-only in a draft and does not say where to edit.
Direction: "Show in Design" and "Show in Plan" on every operation and finding, by id, so that it also works from a placed copy later.
Source: 02, 15.
Done 2026-12-27: Show in Design and Show in Plan in the header, row menu and finding lists ([ui.md](../../conventions/ui.md#between-design-and-plan-uxp13)).

### QL4 · QL8 · The selected operation is lost at mode changes and after reopening

sev 4 · gate: alpha · effort S–M · breaks no · tracked DF362 (listed as done) · checked yes (QL8, by reading)
Each mode keeps its own selection by a written decision (`ui.md:346`), which no longer fits going back and forth on one feature. In a project with one plan, the plan's selection is not stored at all.
Direction: carry the selection over when the other mode has the matching operation, and store the plan actually shown.
Code: `src/renderer/src/shell/useProjectView.ts:32`. Source: 15. Shares its mapping with the row above.
Done 2026-12-27: the mode switch takes a new selection along ([ui.md](../../conventions/ui.md#the-selection-goes-along-ql4)). Design's own selection is not stored per file.

### QL6 · Long lists have no filter and hide Generate and Export

sev 4 · gate: alpha · effort M · breaks no · tracked no · checked no
With 46 operations Plan shows about 7 rows and Run 4 passes.
Direction: a filter by name, tool and warnings, pinned actions, and full height for Run's list. Build the final rows with the new model.
Source: 15.

### UI1 · Linux scroll bars look foreign and move the layout

sev 4 · gate: alpha · effort S · breaks no · tracked no (DF392 fixed dialogs only) · checked no
Panels narrow by 15 px when they start to scroll, and warning lists also scroll sideways.
Direction: one thin themed scroll bar, reserved space in every side panel.
Source: 15.
Done 2026-12-27 ([ui.md](../../conventions/ui.md#panels-and-inspectors)).

### QL5 · The simulation panel covers the cut at 1280×800

sev 4 · gate: alpha · effort M · breaks no · tracked partly DF923 · checked no
It lies over 240 of 640 px, and the part is centred behind it.
Direction: frame the scene in the free area and start folded in a narrow view.
Source: 15.

### QL10 · No zoom to the selection and no section view

sev 3 · gate: later · effort S for zoom, M for section · breaks no · tracked no · checked no
F always frames the whole part, and an inner floor cannot be looked at from the side.
Direction: F fits the selection first. A section plane later.
Source: 15.

### UI3 · UI5 · UI8 · UI10 · UI11 · UI18 · Small fixes across panels, settings and library

sev 3 · gate: later (UI5: alpha) · effort S · breaks no · tracked no · checked no

- The window jumps by 4 px while generating, and the job is named twice (UI5).
- Yellow warning numbers measure 3.0:1 at 11 px; add a text colour for warnings as was done for red (UI3).
- Panel headers and value fields each have several looks (UI8, UI10).
- Settings is one long list and mixes project and window settings (UI11).
- The library cuts tool names to 90 px beside a nearly empty column (UI18).
  Source: 15.

## 9. Before strangers download it

### DU2 · DU13 · There is nothing to download, and nothing checks a package

sev 7 · gate: public · effort M · breaks no · tracked no · checked yes
No tag or release exists, and the packager makes only an unpacked folder. CI runs on Linux only and never on a package.
Direction: a manually started workflow that builds one Linux download and one for macOS arm64, runs the packaged smoke test on both, and fills a draft release.
Code: `electron-builder.config.mjs:134,144`, `.github/workflows/ci.yml`. Source: 12.

### DU1 · The README is wrong about what the app does

sev 6 · gate: public (rewrite), alpha (false lines) · effort S · breaks no · tracked no · checked yes (four of the eight statements)
Last changed on 29 November. It denies STEP import and Linux packages, names a control that is gone, claims that every command is an agent tool, and its first steps stop at an empty library.
Direction: correct the false lines now; write the short front page after the model change.
Source: 12.

### DU3 · On Linux, missing permission for the serial port is shown as "Connection lost"

sev 6 · gate: public · effort S · breaks no · tracked no · checked yes (code; not tried on a port)
Any failure to open the port gets the same title and sentence, also when another sender holds it. The cause is only under Details, and the help does not mention the `dialout` and `uucp` groups.
Direction: separate texts for no permission, port in use and port gone, each with the next step, and a Linux paragraph in the help.
Code: `src/main/machine/serial-transport.ts:51`, `src/shared/errors/codes.ts:170`. Source: 12.

### DU4 · No guide leads from install to a first cut

sev 6 · gate: public · effort M · breaks no · tracked no · checked yes
`docs/guides` holds two private test scripts, and Getting started skips starter tools, making and planning a part, and the air pass.
Direction: one "Your first cut" page and a sample project, one source for app and GitHub. Write it after the model change.
Source: 12.

### DU8 · The Linux package may not start on Ubuntu 24.04

sev 5 · gate: public · effort S · breaks no · tracked no · checked no (suspected)
Ubuntu restricts what Chromium's sandbox needs, and the smoke test runs without the sandbox, so it cannot notice.
Direction: try the real download on a clean Ubuntu, then ship or document the fix. Do not advise turning the sandbox off.
Source: 12.

### DU7 · A downloaded macOS app will be blocked

sev 5 · gate: public · effort S for instructions, M for signing · breaks no · tracked no · checked yes (configuration; not tried on a Mac)
Signing and notarisation are off.
Direction: sign, or give exact steps and say that the app is unsigned. Without a Mac test, call macOS "from source" in this release.
Code: `electron-builder.config.mjs:138`. Source: 12.

### DU9 · Safety advice is scattered, and eye protection for milling is missing

sev 5 · gate: public · effort S · breaks no · tracked no · checked no
Glasses are named only for the laser and one finish. The README's link for the full rules leads to a developer document.
Direction: one Safety page in the app and on GitHub, linked from Getting started and the first real connection.
Source: 12.

### DU6 · UI22 · Nobody can find out how to report a problem

sev 4 · gate: public · effort S · breaks no · tracked no · checked no
Two messages say "This is a bug" and stop. Neither Help nor About gives an address, the version to copy or the log folder.
Direction: a small dialog with version, system, copy button, address as text and "Show logs folder", plus two issue forms.
Source: 12, 15.

### DU14 · AI5 · AI18 · The agent skill is not shipped, and connecting is explained for one program only

sev 4 · gate: public · effort M · breaks no · tracked no · checked yes (the skill is only in the home folder; `exec` refuses `--connect`)
The skill that makes agents work well holds one computer's paths and a helper for two gaps in the CLI. No help article says what agents may do, that they can never start a real machine, or how to turn them off. The dialog does not mention limiting the tool list.
Direction: ship the skill with the app and version it, add `dfyom primer` and `exec --connect`, add an "Agents" article and a general configuration example.
Code: `src/main/cli/main.ts:627`. Source: 12, 13.

### DU12 · The GitHub page and settings are not prepared

sev 3 · gate: public · effort S · breaks no · tracked no · checked no
Description, topics, contributing file, security policy and issue forms are missing. Private vulnerability reports are off, the unused wiki is on.
Direction: those first; Pages, Discussions and branch protection later.
Source: 12.

### DU10 · The screenshots show an old interface

sev 3 · gate: public · effort S · breaks no · tracked no · checked no
Direction: a script that opens the sample project of DU4 and writes the images at each release, after the model change.
Source: 12.

### DU15 · DU18 · Long help articles read as specifications, and the glossary is for developers

sev 3 · gate: later · effort M · breaks no · tracked no · checked no
Five articles have 1,700 to 2,100 words with the rules first. README readers land in a 21,000-word glossary.
Direction: start each long article with purpose and usual choice. Publish the in-app Terms as the user glossary; DD12 covers the developer one.
Source: 12.

### DU11 · Without a bump per commit, builds can no longer be told apart

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked no
Once the version changes only at a release, all builds between carry one number in About, logs and program headers.
Direction: add the short commit hash to builds that are not releases, and rewrite `versioning.md` in the same change.
Source: 12. DFYSM and main also need to be distinguishable (EX6).

### DU16 · DU17 · Texts with internal words, no next step, or an unusual spelling

sev 3 · gate: alpha · effort S · breaks no · tracked no · checked yes (DF233), no (rest)
One tip shows "hardening DF233" (`messages/run.ts:1979`), another says "the host", and four general errors name neither cause nor next step. The app writes "gCode" where the trade and the README write "G-code".
Direction: fix them, and let `copy.test.ts` refuse internal ids. The spelling is the user's choice.
Source: 12.

## 10. Agents: finding the way and getting true answers

### AI2 · Function search finds nothing for ordinary words

sev 5 · gate: alpha · effort S · breaks no · tracked no · checked yes
Only names and summaries are searched and every word must match, so 19 of 54 plausible queries came back empty, among them bevel, tabs and roughing. An agent concludes that the app cannot do it.
Direction: search arguments, values and help aliases too, fall back to any word, and return the nearest names. Keep a test list of shop words.
Code: `src/core/agent/api.ts:383-396`. Source: 13.

**Built 2026-12-27** ([how](../../architecture/llm-api.md#search)): of 137 queries written beforehand 31 had their function in the first five, now 136.

### AI4 · Clients may cut the primer after its first quarter

sev 5 · gate: alpha · effort M · breaks no · tracked no · checked no (never seen in a client)
It is 16,300 characters; Claude Code's documentation, as cited in the report, gives a limit of 4,096. Operation arguments, slopes, references and workholding would be lost, and the first part does not say where to read on.
Direction: under 4,000 characters with the rules every task needs, then topics on demand. Test the length.
Code: `src/core/agent/primer.ts`. Source: 13.

**Built 2026-12-27** ([how](../../architecture/llm-api.md#primer-and-guide)): 15,233 → 2,935 characters, code mode 16,656 → 3,328; the rest is a guide in 11 topics.

### AI1 · The API returns numbers but refuses them as input

sev 5 · gate: alpha · effort S · breaks no · tracked no · checked yes (the documented rule; the refusal not run)
A read gives `depth: 5`; sending it back fails, also in the documented recipe for reference suggestions. FT12 lists the same case among others.
Direction: accept a number in the unit the output uses. Decide first what it means in an inch project.
Code: `src/core/agent/primer.ts` (Quantities). Source: 13.

**Built 2026-12-27** ([rule](../../architecture/llm-api.md#values-sent-back)): a returned quantity is accepted as it is, in design, plan and library. In an inch project a plain number for a length or feed is refused with both ways to write it.

### AI12 · A design without a reference cannot be proven, and one plan proof reports a false error

sev 4 · gate: alpha · effort M · breaks no · tracked no · checked no
There is no list of the finished part's levels and holes to compare with a description. A plan comparison reported 108 mm of undercut in the slot beside the part, probably a measuring fault. The missing check of a plan against its own design is SL2.
Direction: let `find` read the evaluated part, and leave places outside the part out of side views. Do the second with SL2, or it will give false errors there.
Source: 13.

### AI11 · A script can record that a person confirmed a touch-off surface

sev 4 · gate: alpha · effort S · breaks no · tracked no (DF670 built the field) · checked yes
`zRef.manual` can be set freely, and the plan then says "as you chose". The plan does show a warning for a doubtful spot, and real runs stay closed to agents.
Direction: record who set it and say so in the plan, the export and the start dialog.
Code: `src/core/plan/z-reference.ts:843`. Source: 13.

### AI6 · AI9 · DU19 · Common mistakes and refusals get the least helpful messages

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked no

- An unknown function gives "not a function" without its name, and a script error leaves out its line.
- A misnamed argument is reported only as a missing one.
- The tilted-setup refusal points to candidates that are not there. Replacing a file says "set confirm: true", which scripts may not do.
- A chamfer error blames "another tile or a later operation" when a neighbouring pocket is the cause (from AI11).
- `dfyom tools | head` ends in a crash trace.
  Direction: suggest the nearest names, always give the line, report unknown keys, and name the `confirm` tool. FT12 is the same kind of work.
  Source: 12, 13.

**Built 2026-12-27** ([how](../../architecture/llm-api.md#refusals-with-the-next-step)), except the refusal of a tilted setup without a surface to touch off on: it goes with DF1562, which changes that code.

### AI13 · An edit reports a problem that the app has already fixed

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked no
The reply warned about a tool that the follow-up had already replaced, and did not mention the change. An agent will then choose and lock a tool for nothing.
Direction: return warnings as they are after the follow-up, with one line for what changed.
Source: 13.

### AI15 · Functions that start a job are typed as if they returned the result

sev 3 · gate: alpha · effort S · breaks no · tracked no · checked no
Direction: type them as a job of that result, and add one helper that starts and waits.
Source: 13.

### AI17 · No short page for script authors, and four commands are hidden from agents without a clear reason

sev 3 · gate: public · effort M · breaks no · tracked no · checked no
Skill and primer send agents to a 216,000-character developer document. `project.settings.update`, `design.text.detach`, `design.source.forget` and `design.cutMarks.update` are not offered to agents.
Direction: a page of two or three screens that also says which names stay stable; decide on the four. The size history is DD7.
Source: 13.

### AI16 · Applying the suggested operations takes 20 lines of the agent's own code

sev 3 · gate: later · effort S · breaks no · tracked no · checked no
Direction: `design.reference.recreate { rows? }`, after UXD-01 has made the suggestions safe. The slope part is DIR8.
Source: 13.

### AI8 · An agent cannot see the part, the paths or the simulation

sev 4 · gate: later · effort M · breaks no · tracked no · checked no
A hole in the wrong corner of a part drawn from a description goes unnoticed.
Direction: a read-only picture from a named direction, first in the running app; AI12 gives more proof for less work.
Source: 13.

## 11. Agents: changes that belong in the breaking window

### AI7 · A failed headless script saves its half-finished work

sev 5 · gate: breaking-window · effort S · breaks yes (CLI behaviour) · tracked no · checked yes
`dfyom exec --project` writes the file after an error too, and a new process has no undo. The accepted reason for "no rollback" (ADR 0023) relies on that undo. The earlier file should still be in the app's save history, which the reply does not mention.
Direction: do not save after a failure unless asked, and say so.
Code: `src/main/cli/main.ts` (`execCommand`, `finishProject` after an error). Source: 13.

### AI14 · Plan reads are large and differ between CLI and scripts

sev 4 · gate: breaking-window · effort S · breaks yes (reply shape) · tracked no · checked no
`plan.operation.list` returns 27,000 characters for 10 operations. `dfyom plan.get` prints the full record although the default is said to be the summary, and the types describe only the full one.
Direction: a summary for both, the same default everywhere, true types, one shared list of warning codes.
Source: 13.

**Built 2026-12-27** ([how](../../architecture/llm-api.md#result-size)), without the shared list of warning codes.

### AI names A–K · Names an agent trips over

sev 4 · gate: breaking-window · effort M · breaks yes · tracked no · checked no
Extra row: the report's table of additions to changes 22–29 in `00-direction.md`, which had no finding id. Worth doing: one way to name a face, also in saved files (A); ids returned under the argument's name (B); `operationId` never meaning a plan operation (C); `center`/`centre` (D); one form for quantities (E, F). Splitting the plan comparison (G) goes with SL2. H to K can wait.
Direction: do A to F together with DIR's changes, and answer old names with the new one. The overview would leave most renames for later; A and D touch files and are the ones to keep if the window shrinks.
Source: 13.

## Dropped

- QL13: only suspected, and probably two real changes in one undo step.
- UI17: name and status repeated in Plan; under 3, and the new model replaces that screen.
- UI19: two looks for a selected row; under 3, cosmetic.
- UI21: sentences on screen; under 3, and in the start dialog visible sentences are deliberate (DF702, DF1187).
