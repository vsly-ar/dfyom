# Proposal: Plan mode UI revamp

Status: draft (2026-12-18, user TG #1055; slices **PR**, questions **PRQ**) · Tracked as hardening [DF893](hardening.md#intake-user-feedback-goes-here) · Stage: 6, first ([next.md](next.md)) · Builds on: [ui.md § Plan mode](../conventions/ui.md#plan-mode-task-37), [ui.md § Warnings and DFM](../conventions/ui.md#warnings-and-dfm), [proposal-plan-workbench.md § Layout](proposal-plan-workbench.md#layout), [inspector-layout.md](../conventions/inspector-layout.md)

**Proposal, not a plan of record.** The clear items (PR1–PR7) were asked for by the user and are built on a branch right away; the layout (PR8) and the overall polish (PR9) wait for the answers below.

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
- **PR2 – A dismissed finding is gone everywhere.** Dismiss (×) on a plan's soft note **and hard warning** (errors are never dismissible) stores the finding's key on the plan (`plan.dismissed`, saved with the project, undoable; `plan.findings.dismiss`, allowed in every status: dismissing changes no toolpath). The plan's findings split once, in the plan store: the active ones feed every count, dot and badge (status bar, navigator row badges, dock tab dots, field support areas, viewport markers, export blocks); the dismissed ones show only behind "n dismissed · Show" in the lists, each with Restore. A finding's key is its code, rule, operation, field and setup (`findingKey`), so it outlives a regeneration and returns when its cause changes place. Amends [ui.md decision 21](../conventions/ui.md#decisions) (hard warnings were not dismissible) for Plan; Design's DFM keeps its session dismissals.

### Inspector and dock (items 3, 7, 8, 9)

- **PR3 – Stats closed by default.** The Passes tab's pass stats (DF257) and the operation's metrics are one closed disclosure "Stats", its summary the pass time ("Stats · 2:14"), remembered open or closed (`rememberKey`).
- **PR5 – Tools, Rotation.** The setup's "Tool changes" group is "Tools": one row per tool run, the meta "2 changes" (none: "No change"); the export dialog and the plan total say "changes" the same way. "Rotation on the table" moves from Links and heights to On the machine (first: how the stock sits, then where); Links and heights' summary drops it.
- **PR6 – Side panel background.** The side panels' scroll box (the resizable panel) paints `--bg-app`, so content past the first screen height has the panel's background, not the window's.

### Navigator (items 4, 5)

- **PR4 – Operations tree.** The navigator's "Setups" section is "Operations": a root row for the plan (its name; selected while nothing else is: the plan's settings in the inspector), the setups under it, each with a disclosure chevron (collapsed setups keep their operation count and warning badge on the row; remembered per plan, this window), the operations indented under their setup with a guide line. Setup rows are set heavier (600, `--text`), operation rows regular. Escape (already, DF580), a click on the plan row, or a click on the empty space under the tree clears the selection. With a machine chosen, "Edit in library" and "New machine…" move into the machine row's "Machine actions" (⋯) menu; without one, "New machine…" stays a button.

### Pass order (item 6)

- **PR7 – Drag and drop, grouped.** The setup's Pass order rows drag by their grip (`ui/Reorder`, as the tool runs) besides Alt+↑/↓ and the buttons; a refused drop shakes and says why (the core's order rule, as today). Adjacent passes of one operation are one group: the operation's name once on a group header, the passes indented under it by pass name ("Clearing", "Walls"); a pass alone keeps "Pocket 1 · Walls".

### Layout and polish (items 1, 10): proposed, not built

- **PR8 – One operation editor.** See [PRQ1](#questions-for-the-user). Recommended (a): a selected operation edits in one column in the inspector, as CAM programs do (Fusion's operation dialog, Carbide Create's toolpath panel): the operation's tool and tool setup on top, then a pass strip (one chip per pass, with Add pass), then the chosen pass's parameters, its feeds and speeds as the next group, presets as a "Presets ▾" menu on the pass header; the bottom dock goes away in Plan and the canvas (Drawing, Simulation, 3D) gets the full height. On a wide window (≥ 1680 px) the inspector opens at 26 rem instead of 20 rem. Run keeps its dock.
- **PR9 – Polish and motion.** After PR8: one spacing scale for group headers, rows and fields in Plan; a short ease on selection changes (row wash, inspector cross-fade), the disclosure chevrons and the collapsing setups (`--motion-base`), and a grow-in for a dragged pass; nothing animates with reduced motion. A UX audit of the result ([UX audits](hardening.md#intake-user-feedback-goes-here)).

## Questions for the user

| #    | Question                                            | Options                                                                                                                                                                                                                                                                                         |
| ---- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PRQ1 | Where does a selected operation's editing live?     | **(a) recommended:** one column in the inspector (tool, pass strip, pass params, feeds, presets menu), no dock in Plan, full-height canvas; (b) keep the dock but one pane at a time (tabs Passes / Feeds / Presets across its full width); (c) keep today's three side-by-side panes, restyled |
| PRQ2 | "Tool changes": which reading? (built as (a))       | **(a) built:** the group is "Tools", one row per tool run, the meta counts changes ("2 changes"); (b) keep "Tool changes" and list only the changes (one row less than the tools)                                                                                                               |
| PRQ3 | Dismissed warnings: per plan, saved? (built as (a)) | **(a) built:** stored on the plan, saved and undoable, until restored; (b) for this window only, back on reopen                                                                                                                                                                                 |

## Slices

| #   | Slice                                                                 | Items | Status          |
| --- | --------------------------------------------------------------------- | ----- | --------------- |
| PR0 | This proposal, intake row DF893, next.md stage 6                      | –     | done 2026-12-18 |
| PR1 | Warning tokens yellow                                                 | 2     | built (branch)  |
| PR2 | Dismissed findings: on the plan, out of every count                   | 2     | todo            |
| PR3 | Stats behind a closed disclosure                                      | 3     | todo            |
| PR4 | Operations tree: plan row, collapsible setups, machine menu, deselect | 4, 5  | todo            |
| PR5 | Tools group with "n changes"; Rotation in On the machine              | 7, 8  | built (branch)  |
| PR6 | Side panel background past the first screen                           | 9     | built (branch)  |
| PR7 | Pass order drag and drop, grouped by operation                        | 6     | todo            |
| PR8 | Operation editor in the inspector (PRQ1)                              | 1     | waits for PRQ1  |
| PR9 | Polish and motion, then a UX audit                                    | 10    | after PR8       |

## Out of scope

- Run mode's dock and inspector (their own audit rows DF383, DF387, DF391, DF392).
- Design's DFM dismissals (session only, as today).
