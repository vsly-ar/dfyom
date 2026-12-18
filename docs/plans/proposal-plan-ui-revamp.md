# Proposal: Plan mode UI revamp

Status: accepted (2026-12-18, user TG #1055/#1057/#1059; slices **PR**, questions **PRQ**; PR1–PR9 built; PRQ1–PRQ4 taken as recommended, no reply in 10 min to TG #1063) · Tracked as hardening [DF893](hardening.md#intake-user-feedback-goes-here) · Stage: 6, first ([next.md](next.md)) · Builds on: [ui.md § Plan mode](../conventions/ui.md#plan-mode-task-37), [ui.md § Warnings and DFM](../conventions/ui.md#warnings-and-dfm), [proposal-plan-workbench.md § Layout](proposal-plan-workbench.md#layout), [inspector-layout.md](../conventions/inspector-layout.md)

**Proposal, not a plan of record.** The items the user asked for are built on a branch, each slice its own commit so a veto is a clean revert. TG #1057 opened the layout ("redesign it from scratch, leaving only the left sidepanel and the 3D view with its modes"), so the recommended layout (PR8) is built as the main slice; TG #1059 sets the rule for all of it: a desktop app, not a website ([ui.md decision 29](../conventions/ui.md#decisions)).

## The user's request

TG #1055 (2026-12-18), Plan mode on a wide screen:

1. The split bottom panel (Passes | Feeds | Presets) suits Run but maybe not Plan; the visual hierarchy is unclear on a wide screen.
2. Warnings are too red: yellow (the warning colour token). Dismissed warnings must not count or show anywhere (tab dots, counts, status bar, badges).
3. Hide the passes' stats somewhere still reachable.
4. Left sidebar: "Setups" becomes "Operations"; setups collapse; a clearer hierarchy of setups over operations. With a machine chosen, "Edit in library" and "New machine…" are rare: into a menu.
5. The plan's own settings (its name) show only with nothing selected, and nothing can be deselected: make them reachable (Escape, a click on empty space, a plan row).
6. Pass order: drag and drop; adjacent passes of one operation grouped.
7. "Tool changes": rename to "Tools", or make the count the changes. One meaning, everywhere.
8. "Rotation on the table" moves from Links and heights to On the machine.
9. Bug: below the first screen height, a scrolled side panel shows a brighter background.
10. Overall polish and slight animations.

Before: `.continuous/research/shots-plan-revamp/before-*.png` (40_clamp, 1920 × 1080: overview, operation selected, setup selected).

## What changes

### Findings (items 2)

- **PR1 – Warnings are yellow.** `--warning` (icon, card bar, status-bar triangle) and `--warning-subtle` (card) become a yellow (light `#ad8e00` on `#fdf5d2`, dark `#e6c440` on `#3a3519`), held to the same APCA pairs as before (`tokens.test.ts`). Hard warnings stay apart from the amber accent by hue (a greener yellow), usage and the triangle icon; errors stay red. The token is shared: Design's DFM cards and Run's warning rows turn yellow too.
- **PR2 – A dismissed finding is gone everywhere.** Dismiss (×) on a plan's soft note **and hard warning** (errors are never dismissible) stores the finding's key on the plan (`plan.dismissed`, saved with the project, undoable; built as `plan.update { dismissed }` rather than a new tool, since `tools/list` had 0.2 K left: allowed in every status when it is the only change, since dismissing changes no toolpath). The plan's findings split once, in `plan.warning.list` (`warnings` and `dismissed`), so agents and Run see the same: the active ones feed every count, dot and badge (status bar, navigator row badges, dock tab dots, field support areas, viewport markers, export blocks); the dismissed ones show only behind "n dismissed · Show" in the lists, each with Restore. A finding's key is its code, rule, operation, field and setup (`findingKey`), so it outlives a regeneration and returns when its cause changes place. Amends [ui.md decision 21](../conventions/ui.md#decisions) (hard warnings were not dismissible) for Plan; Design's DFM keeps its session dismissals.

### Inspector and dock (items 3, 7, 8, 9)

- **PR3 – Stats closed by default.** The Passes tab's pass stats (DF257) and the operation's metrics are one closed disclosure "Stats", its summary the pass time ("Stats · 2:14"), remembered open or closed (`rememberKey`).
- **PR5 – Tools, Rotation.** The setup's "Tool changes" group is "Tools": one row per tool run, the meta "2 changes" (none: "No change"); the export dialog and the plan total say "changes" the same way. "Rotation on the table" moves from Links and heights to On the machine (first: how the stock sits, then where); Links and heights' summary drops it.
- **PR6 – Side panel background.** The side panels' scroll box (the resizable panel) paints `--bg-app`, so content past the first screen height has the panel's background, not the window's.

### Navigator (PR4)

- **PR4 – Operations tree.** The navigator's "Setups" section is "Operations": a root row for the plan (its name; selected while nothing else is: the plan's settings in the inspector), the setups under it, each with a disclosure chevron (a collapsed setup's meta ends with its operation count; remembered per plan, this window; the selected operation's setup stays open), the operations indented under their setup with a guide line. Setup rows are set heavier (600, `--text`), operation rows regular. Escape (already, DF580), a click on the plan row, or a click on the empty space under the tree clears the selection. With a machine chosen, "Edit in library" and "New machine…" move into the machine row's "Machine actions" (⋯) menu; without one, "New machine…" stays a button.

### Pass order (PR7)

- **PR7 – Drag and drop, grouped.** The setup's Pass order rows drag by their grip (`ui/Reorder`, as the tool runs) besides Alt+↑/↓ and the buttons; a refused drop shakes and says why (the core's order rule, as today). Adjacent passes of one operation read as one group: the first row names it ("Pocket 1 · Clearing"), the rows after it only their pass ("Walls"), one indent step in on a guide line, the full name kept for assistive tech; no separate header row, so every row stays one drag item.

### Layout (PR8)

- **PR8 – One operation editor, no dock in Plan.** Kept as they are: the left navigator (apart from PR4) and the canvas with its views (Drawing, Simulation, 3D, Split). Changed: a selected operation edits in **one column in the inspector**, as CAM programs do (Fusion's operation panel, Carbide Create's toolpath panel), and the bottom dock goes away in Plan, so the canvas has the viewport's full height. Top to bottom: the operation header and its Checks; **Tool** (picker, Edit in library, New tool); **Passes** (a group: the pass list in machining order, enable box, icon, name, own-tool chip, Add pass `+` in the group header); the **shown pass's params** (its group, named after the pass: "Clearing"); its **Stats** (PR3, closed); **Feeds and speeds** of the cutting pass and each finishing pass's own; **Presets** (closed accordion, its summary the applied preset); **Tool setup** and **Part (plan copy)** (closed). A finding about a pass field chooses its pass and opens its group (as the dock's tab reveal did); the dock's tab dots go (every group is in view; a closed accordion shows its severity). `[` / `]` still step the shown pass, `W` the canvas. Run keeps its dock. Recommended next (PR9): the Plan inspector 24 rem by default on a wide window (≥ 1680 px), where it is 20 rem now.
- **PR9 – Polish and motion.** After PR8, under [decision 29](../conventions/ui.md#decisions) (desktop, not a website): one compact spacing scale for group headers, rows and fields in Plan (property-grid rows, 24 px list rows, no card boxes); a short ease on selection changes (row wash, inspector cross-fade), the disclosure chevrons and the collapsing setups (`--motion-base`), and a grow-in for a dragged pass; nothing animates with reduced motion. A UX audit of the result. **Built:** PRQ4 (a), the inspector opens 24 rem wide (`SIDE_DEFAULT`) so every mode's fields sit label | value on one row ([inspector-layout.md § Property grid](../conventions/inspector-layout.md#property-grid-df893-prq4)); a segmented control in the value column sets its options 8 px in so it fits, Design's sloped-floor Plane wraps its buttons; the always-open Passes and Feeds and speeds groups mark their findings after the title (FeedsGroup `severity('feeds')`, lost with the dock's tab dots); the navigator's sections and the Operations tree reach the panel's edges (names keep one line), its section titles set as the inspector's group titles, 24 px pass rows, More's list flush left; motion: the Plan inspector fades in on a new selection, a reordered row settles with a fading accent wash, dismissed findings slide in on Show, a row's selection edge fades (all token-timed, so instant with reduced motion; [ui.md § Plan mode](../conventions/ui.md#plan-mode-task-37)). Audit at 1440 × 900 and 1920 × 1080, light and dark: the segmented overflow fixed; logged DF896 (long Selects clip in the value column), DF897 (support areas wrap hard), DF898 (setup Overview facts not in the grid), DF899 (checks as cards), DF900 (navigator "PLAN" twice). Captures: `.continuous/research/shots-plan-revamp/pr9-*.png`.

## Questions for the user

| #    | Question                                                                 | Options                                                                                                                                                                                                                                                                                                  |
| ---- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PRQ1 | Where does a selected operation's editing live? (built as (a), TG #1057) | **(a) built:** one column in the inspector (tool, passes, pass params, feeds, presets accordion), no dock in Plan, full-height canvas; (b) keep the dock but one pane at a time (tabs Passes / Feeds / Presets across its full width); (c) keep today's three side-by-side panes, restyled               |
| PRQ2 | "Tool changes": which reading? (built as (a))                            | **(a) built:** the group is "Tools", one row per tool run, the meta counts changes ("2 changes"); (b) keep "Tool changes" and list only the changes (one row less than the tools)                                                                                                                        |
| PRQ3 | Dismissed warnings: per plan, saved? (built as (a))                      | **(a) built:** stored on the plan, saved and undoable, until restored; (b) for this window only, back on reopen                                                                                                                                                                                          |
| PRQ4 | Property grid in the Plan inspector? (TG #1059)                          | **(a) recommended:** the inspector opens 24 rem wide (20 rem now) so its fields sit label \| value on one row (the Field's narrow rule stacks them below 20 rem of content), as a CAD property grid; shell-wide, so Design and Run gain it too, a saved width wins; (b) keep 20 rem, labels above values |

## Slices

| #   | Slice                                                                 | Items | Status          |
| --- | --------------------------------------------------------------------- | ----- | --------------- |
| PR0 | This proposal, intake row DF893, next.md stage 6                      | –     | done 2026-12-18 |
| PR1 | Warning tokens yellow                                                 | 2     | built (branch)  |
| PR2 | Dismissed findings: on the plan, out of every count                   | 2     | built (branch)  |
| PR3 | Stats behind a closed disclosure                                      | 3     | built (branch)  |
| PR4 | Operations tree: plan row, collapsible setups, machine menu, deselect | 4, 5  | built (branch)  |
| PR5 | Tools group with "n changes"; Rotation in On the machine              | 7, 8  | built (branch)  |
| PR6 | Side panel background past the first screen                           | 9     | built (branch)  |
| PR7 | Pass order drag and drop, grouped by operation                        | 6     | built (branch)  |
| PR8 | Operation editor in the inspector, no dock in Plan                    | 1     | built (branch)  |
| PR9 | Polish and motion, then a UX audit                                    | 10    | built (branch)  |

## Out of scope

- Run mode's dock and inspector (their own audit rows DF383, DF387, DF391, DF392).
- Design's DFM dismissals (session only, as today).
