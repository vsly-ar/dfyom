# Run: layout (operations top-left, compact homing, the dock, labels not sentences)

Status: accepted by delegation (D101, 2026-12-05; the user may veto) for hardening [DF228](../plans/hardening.md#intake-user-feedback-goes-here); [OQ1–OQ3](#questions-for-the-user) resolved (a, a, a) · RL1 done ([§ Implementation (RL1)](#implementation-rl1)); next RL2, RL3, RL4 · Base: [run.md § Tool panels in tabs (DF215)](run.md#tool-panels-in-tabs-df215), [run.md § gCode panel (DF84)](run.md#gcode-panel-df84), [run-operations.md § UI sketch](run-operations.md#ui-sketch) (DF226), [run-simulation.md § UI sketch](run-simulation.md#ui-sketch) (DF227 banner, `--viewport-inset-top`) · UI rules: [ui.md § App shell](../conventions/ui.md#app-shell), [ui.md § Labels, not sentences](../conventions/ui.md#labels-not-sentences-df228), [info-tips.md](../conventions/info-tips.md) (plain and active (i), adopted from cnc-code), [inspector-layout.md § Info tips (DF105)](../conventions/inspector-layout.md#info-tips-df105), [ui.md § Accessibility](../conventions/ui.md#accessibility), [ui.md § Motion](../conventions/ui.md#motion) · Safety: [run.md § Safety](run.md#safety) · Terms: [glossary.md](../glossary.md) (dock, pane)

## Summary

The user's requests (Telegram #670, #672, #673 and #677, 2026-12-05), verbatim:

> reorganize the elements in the Run mode please.
>
> - move operations to the top-left
> - clean up vertical space in the homing section and hide the help text under (i)
> - let's utilize the collapsible section under the 3D view which now only shows gcode to move tabs (like calibration) there, making gcode one of the tabs (not default). And also let's dynamically utilize horizontal space in this area to allow placing two or more tabs side by side. Think hard about this section and make it advanced to get maximum usable space of it with very good UX

> and hide other plain text from the UI under (i)s to clean it up, including the "Nothing is sent to a machine". Avoid any sentences in the UI in general

> ...Avoid any sentences in the UI in general, except dialogs

> and please take a look at the rich active tooltip system in the cnc-code project aimed to make learning cnc easier. Let's adopt it too, maybe even copy

What changes, in one line each:

1. **Operations top-left:** DF226's current-operation card and operations list move from the inspector's Run group to the first section of the navigator, with the plan and setup selects; the list keeps a stable height so it never moves the jog pad ([§ 1](#1-operations-at-the-top-of-the-navigator)).
2. **Compact homing:** one row (Home, Unlock, Go to work zero) with the homed state as a chip in the section header and every explanation behind (i) ([§ 2](#2-homing-in-two-rows)).
3. **The dock:** the gCode collapsible under the 3D view becomes a tabbed **dock** holding Probing, Calibration, Spindle, Quick cuts and gCode (not the default tab); it collapses to its tab strip, resizes and maximises, and shows two or more tabs side by side in **panes** as the width allows ([§ 3](#3-the-dock-under-the-3d-view)).
4. **Labels, not sentences:** outside dialogs, Run shows labels, values and short status words; explanations move behind (i) buttons; blocking reasons become one short reason chip with the full sentence for screen readers ([§ 4](#4-labels-not-sentences)). The (i) system is adopted from cnc-code: plain (i) for hover text, active (i) for drawings, charts, animations and 3D highlights ([info-tips.md](../conventions/info-tips.md)). The app-wide rule is in [ui.md § Labels, not sentences](../conventions/ui.md#labels-not-sentences-df228).
5. **Agent API:** none; the layout is UI only ([§ 5](#5-agent-api)).

Nothing here changes a gate, a confirmation, a refusal or a Stop rule. The main toolbar's Stop, Feed hold and Resume and the machine state badge stay where they are, always visible ([ui.md § Run-mode safety UI](../conventions/ui.md#run-mode-safety-ui)).

## Today

Reference captures (hidden windows, the two-tool plan of `run-operations.e2e.ts`, simulation at 10×; scratch, not committed): `df228-before-{1280,1920}-disconnected.png`, `df228-before-1280-{connected,homed}.png`, `df228-before-{1280,1920}-running.png`.

| Region                                                    | What it holds today (code)                                                                                                                                                                                               | Problem seen                                                                                                                                                                                                                                         |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Navigator (16 rem, `RunNavigator.tsx`)                    | Plan, Setup, Connection, the reason notice, Homing, Jog, the tool tabs Probing · Calibration · Spindle · Quick cuts (`RUN_TOOL_TABS`, `Tabs` with "More tabs") and the alarm, door and lost-connection panels at the end | At 1280 × 800 the jog pad's bottom row and all the tool tabs sit below the fold; Homing alone takes about 11 rem (two rows of 44 px buttons, the chip on its own row, the Go to hint of three lines, a reserved reason line that repeats the notice) |
| Inspector (20 rem, `RunInspector.tsx`)                    | Position (DRO, quick slots, workholding, stock corner), Run group (title, expected tool, progress, `RunOperations`, Start run, Resume from…, recovery), Overrides, Machine settings, Reset                               | The operations card and list push Overrides below the fold during a run                                                                                                                                                                              |
| Under the 3D view (`GcodePanel.tsx`, `ShellViewport.tsx`) | The gCode collapsible: header 2 rem, open 6 rem to 60 % of the viewport, sets `--viewport-inset-bottom`                                                                                                                  | One panel only; at 1920 wide most of a 90 rem strip shows a gCode column of about 40 characters                                                                                                                                                      |
| Over the 3D view (`Simulation.tsx`)                       | The simulation banner "Simulation · nothing is sent to a machine · 10×", `--viewport-inset-top` 2 rem                                                                                                                    | A sentence in a banner                                                                                                                                                                                                                               |

## 1. Operations at the top of the navigator

**Decision:** the navigator's first section is **Operations**: the plan select (and the setup select when the plan has several setups) in its first row, then DF226's current-operation card and the operations list (`RunOperations`). Connection, the reason chip, Homing and Jog follow. The navigator gets shorter overall because the tool tabs leave it for the dock ([§ 3](#3-the-dock-under-the-3d-view)).

**Rationale:** the operations are the plan's, so the plan select belongs with them rather than in a section of its own; reading order then matches the workflow (what will be cut, then the machine, then homing and jog). DF226 [OQ6](run-operations.md#questions-for-the-user) put the operations in the inspector because the navigator was full of controls that must not move (DF34). That objection goes away once the tool tabs move to the dock and the list keeps a stable height (below).

### What moves, what stays

| Moves to the navigator's Operations section                                                                                                               | Stays in the inspector's Run group                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| The plan select (today's Plan section), the setup select (today's Setup section)                                                                          | The run's title (plan or file), the expected tool line (DF216)                                                                                      |
| The current-operation card: count, label, tool in bold, operation progress, phase, time left, **Stop and start next** with its reserved reason line (RO4) | The run's progress bar, line count, elapsed time and time left, the section label                                                                   |
| The operations list: rows, statuses, stop lines, the row's context menu (RO5's "Resume from where it stopped…")                                           | **Start run**, **Resume from…**, the wait line and **Show instructions**, the recovery panel, how the last run ended, the external file card (DF93) |

Start run and the run's progress stay on the right beside the DRO and the overrides: the Run group stays the inspector's primary section (DF215). Stop, Feed hold and Resume stay in the main toolbar.

### Stable height (DF34)

The list never changes height on its own while a run streams, so the Connection, Homing and Jog sections below it never move:

- **The card** reserves every line it can show (count, label, tool, progress, phase, the button and its reason line) whether or not it has content. Between operations it reads "Up next" in the same box.
- **The list** is a viewport of `min(n, 5)` rows for `n` operations, fixed when the plan, setup or record changes (each of these is a user action or a run start). It scrolls inside itself to keep the current row in view (an instant scroll under reduced motion). DF226's "4 done" collapse goes away: scrolling replaces it, because a collapse removes rows mid-run.
- **Expand:** a "Show all" toggle at the list's end lets the list grow to every row. It is the user's click, so it may move what lies below.
- **The navigator scrolls vertically** as today ([ui.md § App shell](../conventions/ui.md#app-shell)); there is no nested horizontal scroll.

### Disconnected, no plan, no project, a file

| State                              | Operations section                                                                                                                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A plan chosen, no job yet          | The setup's operations from the plan (`plan-info.ts`: label, tool, estimated time from Plan's tool runs), all pending, no card. This fills RO2's "Before a run the list is not shown yet". |
| A job of this setup, or its record | As DF226 RO2–RO5 build it.                                                                                                                                                                 |
| A plan of one operation            | Only the plan select; the run's progress bar in the inspector says it all (RO2's rule).                                                                                                    |
| No plan (manual control)           | The plan select and the machine select; no list, no empty-state sentence.                                                                                                                  |
| No project (DF80)                  | The section is **Machine** (the machine select) as today.                                                                                                                                  |
| An external gCode file (DF93)      | The file's operations once it is loaded (`programOperations` on the prepared file), else only the selects.                                                                                 |

The rows keep DF226's links. A row's click reveals the gCode tab ([§ 3.8](#38-auto-reveal-and-run-time-behaviour)) and focuses the operation's toolpath in the 3D view.

## 2. Homing in two rows

**Layout** (16 rem navigator):

```text
HOMING                                   [✓ Homed] (i)
[⌂ Home]  [Unlock]  [⌖ Go to work zero]
Stored zero  X −401.000  Y −401.000  Z −51.000   [After homing]      ← only before homing, DF167
[Home X] [Home Y] [Home Z]  Homed: X, Y                              ← only on an `H` build, DF173 G6
```

- **Header:** the title, then at its end the state chip (`StatusChip`: "Homed" success, "Not homed" warning, "Unverified" warning; shown only while connected) and the section's (i).
- **One row of buttons at the default size (28 px), not 44 px:** Home (primary while `needsHoming` or after a limit reset, DF46/DF134), Unlock (or "Reset and unlock" after a critical alarm, DF173 G2), and Go to work zero (icon and label; DF167). "Home anyway" (DF173 G4, advanced) joins the row when it applies. The row wraps only below the navigator's 12 rem minimum. The toolbar's 44 px run controls are unchanged; the 44 px homing buttons date from the time Home was the only next step (DF46) and the primary variant still marks it.
- **Removed lines:** Go to work zero's three-line hint becomes the button's tooltip and (i) text. Its reserved reason line (DF211) goes, because the shared reason chip says why ([§ 4.3](#43-blocking-reasons-and-errors)) and the button's `aria-describedby` carries the sentence. The DRO already shows the homed state, so the chip does not repeat it as a sentence.
- **(i) text:** what homing does, what Unlock is for (jogging off a switch), single-axis homing, and that a stored work zero becomes valid after homing.

Height at 1280 × 800: about 4.5 rem instead of about 11 rem.

**The same pattern elsewhere in Run:** every section header (Operations, Connection, Homing, Jog, Position, Run, Overrides and each dock tab) gets the same anatomy: title, then an optional state chip, then (i). Hints under controls go into the (i), as [§ 4.2](#42-run-inventory) lists per item.

## 3. The dock under the 3D view

### 3.1 Prior art and choice

| Tool          | Pattern                                                                                                                                                                                            | Taken / left                                                                                                                                                                                                                         |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| VS Code panel | One bottom panel with tabs (Problems, Terminal, Output); collapse, maximise, drag tabs between panel and sidebars; the editor area splits into groups by dragging a tab to an edge or with "Split" | **Taken:** the tabbed bottom panel, maximise, `Ctrl/Cmd+J`, splitting by drag or a split button, the remembered layout. **Left:** moving tabs to the side panels (Run's side panels hold the always-visible safety and jog controls) |
| Fusion 360    | Browser and palettes; the timeline at the bottom; floating palettes                                                                                                                                | **Left:** floating palettes, which cover the 3D view and lose their place                                                                                                                                                            |
| Blender areas | Any area splits and joins by dragging its corner; any editor goes in any area                                                                                                                      | **Taken:** panes as equal citizens of one strip. **Left:** free-form tiling, which is too much freedom for a machine-control screen where controls must stay put                                                                     |

**Choice:** a VS Code-style bottom dock whose content splits into side-by-side panes (like editor groups) inside the dock only. The user arranges the panes; the dock folds panes together when the width is short and unfolds them when it returns. The arrangement is remembered per window size class.

### 3.2 What goes into the dock

| Item                                                                                                                          | Where                                                            | Why                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Probing** (Probe Z, Set X/Y zero…, Check alignment…, Trace outline…, Map stock surface…, Undo zero change, the probe input) | Dock                                                             | Wide and short suits it: its buttons flow into columns in a wide pane. The jog pad stays visible in the navigator at the same time, so DF215's reason for keeping probing beside the jog pad still holds.                                  |
| **Calibration** (Work area…, Test homing repeatability…, Calibration cut…)                                                    | Dock                                                             | Named by the user; occasional use.                                                                                                                                                                                                         |
| **Spindle**                                                                                                                   | Dock                                                             | Used with the jog pad, which stays visible beside it. Its "on" dot shows on the tab in every dock state, the collapsed strip included (DF215). The DRO's spindle value keeps its accent.                                                   |
| **Quick cuts**                                                                                                                | Dock                                                             | A form plus a preview: wide content.                                                                                                                                                                                                       |
| **gCode**                                                                                                                     | Dock, **not the default tab**                                    | The user's request. Its header line moves to the strip while it is hidden ([§ 3.8](#38-auto-reveal-and-run-time-behaviour)).                                                                                                               |
| **Machine settings**                                                                                                          | Dock, last tab ([OQ1](#questions-for-the-user))                  | Configuration, not run-time state. Its sub-groups (tool setter, tool change, homing, probing) flow into columns in a wide pane. This frees the inspector for the run. Copy such as "Machine settings › Tool change" still names the place. |
| Overrides                                                                                                                     | **Inspector**, unchanged                                         | Used during the cut, beside the progress and the DRO; must not hide behind a tab.                                                                                                                                                          |
| Stop, Feed hold, Resume, the badge                                                                                            | **Main toolbar**, unchanged                                      | Safety: always visible, never in a collapsible region ([ui.md](../conventions/ui.md#run-mode-safety-ui)).                                                                                                                                  |
| Alarm, door, lost-connection and reconnect panels, the reason chip                                                            | **Navigator**, unchanged                                         | Safety messages stay with Home, Unlock and Jog, never behind a tab.                                                                                                                                                                        |
| DRO, quick slots, workholding, clearance chip, alignment step, stock corner                                                   | **Inspector**, unchanged                                         | Position is always visible.                                                                                                                                                                                                                |
| Operations                                                                                                                    | **Navigator** ([§ 1](#1-operations-at-the-top-of-the-navigator)) | The user's request.                                                                                                                                                                                                                        |

`RUN_DOCK_TABS = ['probing', 'calibration', 'spindle', 'quickCuts', 'gcode', 'machine']` replaces `RUN_TOOL_TABS`; each entry carries its label, its minimum pane width and its live state (`active` dot). Later tabs (simulation findings, the surface map) register the same way.

### 3.3 States

| State                       | Looks like                                                                                                                                                                                               | Canvas                                         |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| **Collapsed**               | The tab strip only (2 rem), every tab visible as a label with its dots; at the strip's end the hidden gCode tab's summary ("Line 27 / 537 · Cutting Pocket 1"), the split, maximise and expand buttons   | `--viewport-inset-bottom: 2rem`                |
| **Expanded** (first launch) | The strip and the panes, default height 15 rem, resizable                                                                                                                                                | inset = the dock's height                      |
| **Maximised**               | The dock fills the viewport region below the simulation banner, as VS Code's maximised panel (a 3D strip of a few rem would not be useful; the run's state stays in the toolbar badge and the inspector) | Hidden, its frame loop paused; the camera kept |

- **First launch:** expanded, one pane on Probing (narrow) or the size class default ([§ 3.6](#36-persistence)).
- **Clicking a tab** while collapsed expands the dock on that tab. Clicking the selected tab of an expanded single-pane dock does nothing: no accidental collapse.
- **Height:** min 8 rem expanded, max 70 % of the viewport region (today 60 %, raised because the content is now controls, not only a list); the 3D view keeps at least 12 rem. The height is remembered per size class.

### 3.4 Splitter, keys, double-click

- **The top edge is a splitter** (a 6 px hit zone on the strip's top border, `row-resize` cursor, a 2 px accent line on hover and drag). It follows the WAI-ARIA window splitter pattern: `role="separator"`, `aria-orientation="horizontal"`, `aria-valuenow/min/max` in rem, `aria-controls` the dock, named "Resize the dock". It is a Tab stop: `↑`/`↓` 1 rem, `Shift+↑/↓` 4 rem, `Home`/`End` to min/max, `Enter` collapse or restore. It generalises `ResizeHandle` of `GcodePanel.tsx`.
- **Double-click** on the splitter resets the default height (15 rem). Double-click on the strip's empty space toggles maximise, as in VS Code's panel title.
- **`Ctrl/Cmd+J`** toggles collapsed and expanded (VS Code's panel key; free in DFYOM). `Ctrl/Cmd+Shift+J` toggles maximise. Both are in the View menu ("Dock", "Maximise dock") and the shortcut list. Opening by key focuses the selected tab of the first pane; collapsing by key leaves the focus on that tab, which stays visible in the strip.
- **`Escape` does nothing in the dock.** While a job streams Escape is feed hold everywhere ([ui.md decision 11](../conventions/ui.md#decisions)); it still closes an open menu or popover first, as today.
- **`F6`** cycles the dock as its own region after the viewport ([ui.md § Accessibility](../conventions/ui.md#accessibility)).

### 3.5 Panes: two or more tabs side by side

A **pane** is a tab group with its own strip and one visible tab. The dock is a row of panes separated by vertical splitters. A tab lives in exactly one pane.

**Minimum pane widths** (rem, measured in RL5 against the built app; these are the starting values):

| Tab              | Min width | Reflow when wider                                                                                   |
| ---------------- | --------- | --------------------------------------------------------------------------------------------------- |
| Probing          | 18        | Buttons in columns, `repeat(auto-fit, minmax(14rem, 1fr))`; the probe input group in its own column |
| Calibration      | 16        | Buttons in a row                                                                                    |
| Spindle          | 18        | Readout and presets left, slider and Start/Stop right                                               |
| Quick cuts       | 24        | Form left, preview right                                                                            |
| gCode            | 28        | Line numbers, role and code columns widen; no reflow                                                |
| Machine settings | 22        | Sub-groups as columns, `minmax(20rem, 1fr)`                                                         |

A pane's minimum is the largest minimum of its tabs, so switching tabs never reflows the panes. Between panes there is a 6 px splitter with the same keyboard rules (`←`/`→`); its double-click shares the width evenly.

**How panes are made** (all three create the same layout):

1. **Split button** at the end of each pane's strip (icon `split`, "Show beside"): a menu of the tabs that are not visible, each one opening in a new pane to the right of this one. Disabled when the dock lacks the new pane's minimum width; its tooltip then reads "No room: widen the window or narrow the side panels" and it is described by the same text.
2. **Drag a tab** (pointer): onto another pane's strip to move it there (an insertion line between tabs); onto a pane's left or right **edge zone** (the outer 25 % of the pane, at least 4 rem) to make a new pane there. The drop zone shows a translucent `--accent-subtle` fill with a 2 px accent edge. A drop that does not fit the minimum widths shows the zone hatched and is refused (the tab springs back, as the reorder lists do, [ui.md decision 26](../conventions/ui.md#decisions)). Dragging a pane's last tab out removes the pane.
3. **The tab's context menu** (right-click, `Shift+F10`, the Menu key; [ui.md decision 27](../conventions/ui.md#decisions)) is the keyboard path for drag: "Move to new pane on the right", "Move to the pane on the left / right", "Merge pane into the left one". The pane strip's own menu adds "Close pane (merge into the left one)".

There are no automatic new panes: a pane appears only by the user's action or the size class default, so content never jumps into view during a run. At most 4 panes.

**Folding when narrow:** when the dock's width falls below the sum of its panes' minimums and the splitters (a window resize, a side panel dragged wider, the inspector overlay), the **rightmost pane folds** into its left neighbour. Its tabs join that strip after the neighbour's own, marked with a small fold glyph, and the neighbour keeps its selected tab, unless the folded pane held the focus, in which case its selected tab is selected. When the width returns by the sum plus 2 rem (hysteresis, so a drag near the edge does not flap), the pane unfolds with its tabs and widths as they were. Folding never changes the remembered arrangement; it is a view of it. When even one pane's tabs do not fit its strip, the existing "More tabs" overflow of `Tabs` takes over (DF172): the selected tab stays in the strip and a hidden tab's dot shows on `…`.

**Widths** are fractions of the dock, kept per size class, clamped to the minimums.

### 3.6 Persistence

UI state in the app settings (never in the project), per mode and window size class: `dockLayouts['run.narrow' | 'run.wide' | 'run.xwide']` = `{ state, height, panes: [{ tabs, selected, fraction }] }`. The size classes follow the window width, not the dock width, so dragging a side panel folds panes but never swaps layouts:

| Class  | Window width                                          | Default arrangement                                                                                                                          |
| ------ | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| narrow | < 1280 px (the inspector is an overlay, `WIDE_QUERY`) | One pane: Probing, Calibration, Spindle, Quick cuts, gCode, Machine settings; Probing selected                                               |
| wide   | 1280–1679 px                                          | Two panes ([OQ2](#questions-for-the-user)): [Probing, Calibration, Quick cuts, Machine settings] · [Spindle, gCode] with Spindle selected    |
| xwide  | ≥ 1680 px                                             | Three panes: [Probing, Calibration] · [Spindle, Quick cuts] · [gCode, Machine settings], with Probing, Spindle and Machine settings selected |

gCode is never the selected tab of a default pane. A layout that no longer names every tab (a tab added later) gets the missing tabs appended to its first pane. Reading a layout that does not parse resets that class to its default (pre-alpha, no migration).

The DF215 key `run.tools` is dropped; its remembered tab seeds the first pane's selection once.

### 3.7 The viewport

- **Insets:** the dock sets `--viewport-inset-bottom` to its height on the viewport element, as `GcodePanel` does today. The simulation banner keeps `--viewport-inset-top` (DF227 SM1). The canvas lies between them; the view cube, the toolpath legend and the toasts (`ToastAnchor`) sit above the dock.
- **Right edge:** in a narrow window the dock ends at the inspector overlay (`insetRight`), as the gCode panel does.
- **Resize cost:** a splitter drag resizes the canvas live, throttled to one resize per animation frame. Expanding and collapsing animate the dock, not the canvas ([§ 3.10](#310-motion)), so the WebGL buffer resizes once per change.
- **Camera:** a height change keeps the camera's target and distance (no refit), as a panel resize does today.

### 3.8 Auto-reveal and run-time behaviour

- **The dock never switches tabs or expands by itself during a run.** A run start does not select gCode; the tab the user is working in stays. gCode's Follow keeps running while the tab is hidden.
- **The gCode summary in the strip:** while gCode is not visible in any pane, the strip's end shows its header phrase (DF84/DF225 U1, held 400 ms, the executing line "Line 27 / 537" and "Cutting Pocket 1"), so the run's place is always visible. A click on it reveals gCode.
- **Reveal (user-initiated only):** an operation row's click (RO2 `revealLine`), a "Start at" preview (RC3), a loaded external file (DF93) and "Show in gCode" on how the last run ended reveal gCode: if it is visible, it scrolls; else its pane selects it, and a collapsed dock expands. They replace today's `gcode.open = true` writes in `run-store.ts`. The interrupted-run marks (RC6) are drawn but not revealed until asked.
- **Probe and spindle:** an in-flight probe or a confirmation keeps its state across tab switches and pane moves ([§ 3.11](#311-implementation-notes)).

### 3.9 Accessibility

- **Region:** the dock is a `region` named "Dock" after the viewport in `main`; `F6` reaches it.
- **Each pane's strip** is a `tablist` named "Dock tabs, pane 1 of 2" (one pane: "Dock tabs"), with Radix roving focus (arrows, `Home`/`End`), panels as `tabpanel`s labelled by their tab, and the inactive ones mounted but hidden, as every `Tabs`.
- **Buttons:** collapse/expand has `aria-expanded` and `aria-controls`; maximise has `aria-pressed`; split names its menu "Show beside".
- **Folding** announces nothing (no chatter during a resize); the folded tabs are in the strip. A pane created or closed by the user announces politely ("gCode beside Probing").
- **Drag** always has the context-menu equivalent ([§ 3.5](#35-panes-two-or-more-tabs-side-by-side)).
- **Live state:** the spindle dot's text ("Spindle, on") is in the tab name (DF215); the strip's gCode summary is a polite status with the same throttle as the header.
- **Zoom:** the minimum widths are in rem, so at 200 % zoom fewer panes fit and the rest fold.
- **axe** in the renderer tests for each state (collapsed, expanded with two panes, maximised, a drag in progress).

### 3.10 Motion

Neutral chrome with sparse accent ([ui.md § Motion](../conventions/ui.md#motion)):

- **Expand:** the dock slides up over the canvas (`--motion-base`, `--ease-emphasized`), then the inset applies. **Collapse:** the inset goes first (the canvas grows under the dock), then the dock slides down (`--motion-fast`, `--ease-exit`).
- **Maximise:** the dock's top edge moves to the top (`--motion-slow`); the canvas fades out under it.
- **Panes:** a new or unfolding pane slides in from its side with its splitter (`--motion-base`). A folding pane's tab labels travel into the neighbour's strip (FLIP, `--motion-base`). The tab indicator slides as `Tabs` does today.
- **Drag:** the dragged tab lifts (`--shadow-2`), the drop zone fades in (`--motion-fast`), and a refused drop springs back (`--motion-base`).
- **Reduced motion** (OS or app setting): every change is instant; the drop zone still shows.

### 3.11 Implementation notes

- **One component in the shell:** `shell/ViewportDock.tsx`, generic over a mode's tab registry; only Run registers tabs now. `GcodePanel` becomes the gCode tab's content (its header becomes the tab's toolbar row: Follow, the line count). The frame, `ResizeHandle` and the inset move to the dock.
- **Pure layout model:** `shell/dock-layout.ts` holds the arrangement, `fold(layout, widthRem, mins)`, the split, move and merge operations, the defaults per class, and the settings parse. It is unit-tested without a DOM and is not in `src/core` (UI only).
- **Tabs mounted once:** each tab's content renders once, through `createPortal`, into a stable host element that the dock appends to the pane currently showing it. A pane move or fold moves the DOM node, not the React tree, so a probe confirmation, a Quick cuts form or the gCode scroll keep their state.
- **Store:** `run-store.ts`'s `gcode` state (`open`, `height`) moves to the dock's settings state; `follow` and `gcodeReveal` stay with the gCode tab. RO5 edits the same store, hence the dependency. Done in RL1: `gcode` is `{ follow }`, and the reveal paths set `dockReveal`.

## 4. Labels, not sentences

The app-wide rule is in [ui.md § Labels, not sentences (DF228)](../conventions/ui.md#labels-not-sentences-df228); this section applies it to Run.

### 4.1 The (i)

The (i) system is adopted from cnc-code (user TG #677) and specified in [info-tips.md](../conventions/info-tips.md). In short:

- A **plain (i)** (grey) shows its text on hover or focus. A section's or read-out's (i) is a Tab stop; a field's keeps DF105.
- An **active (i)** (amber accent, OQ3) also opens an inline view in the section's `InfoSlot` on click, `Enter` or `Space`: a drawing from real data, a chart, an animation, a calculator, presets, or a highlight in the 3D view. Several views can be picked from its menu, and the pick is remembered.
- **Safety text stays announced:** where the text explains a disabled control or matters for safety, it is also that control's `aria-describedby`.

Run uses plain (i) everywhere in RL4. The first active views (homing, Probe Z, tool setter, overrides, Go to work zero) come in RL5 ([info-tips.md § Adoption](../conventions/info-tips.md#adoption)).

### 4.2 Run inventory

Every sentence Run shows outside dialogs, and its decision. Kinds: **(i)** = moves into an (i); **label** = replaced by a short label, value or chip; **tooltip** = an existing control's tooltip (hidden text) and description; **removed** = said elsewhere already. Message keys are in `messages/run.ts`.

| Where                                                                                               | Today                                                                                                        | Decision                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Navigator, no project                                                                               | `machineHint` "The machine profile sets the travel…"                                                         | (i) on Machine                                                                                                                                                                     |
| Navigator                                                                                           | `noMachines` "No machine in the library yet. Add one in the Library window."                                 | label "No machines" + button "Open Library"; sentence in (i)                                                                                                                       |
| Navigator                                                                                           | `setupHint` "One program per setup, run in this order."                                                      | (i) on Operations                                                                                                                                                                  |
| Connection                                                                                          | `connectHintSerial` "To a real GRBL controller on this port. The machine moves only when you start it here." | (i) on Connection, also Connect's description (safety)                                                                                                                             |
| Connection                                                                                          | `connectHint`, `connectHintNoPlan` "To a simulation of … Nothing is sent to a machine."                      | (i) on Connection (and Simulate's description)                                                                                                                                     |
| Connection                                                                                          | `sim.hint` "Practise on a simulated machine. Nothing is sent…"                                               | (i) on Connection, Simulate's description                                                                                                                                          |
| Connection                                                                                          | `sim.realOpen` "Disconnect from the machine to simulate."                                                    | tooltip and description of the disabled Simulate; visible line removed                                                                                                             |
| Connection                                                                                          | `sim.state` "Simulation" + `sim.stateHint` "Nothing is sent to a machine."                                   | label "Simulation" kept; `stateHint` removed (the banner's (i))                                                                                                                    |
| Connection                                                                                          | `reconnect.simulateHint` "Practise: pull the simulated machine's cable…"                                     | (i) beside "Simulate a lost connection"                                                                                                                                            |
| Reason notice                                                                                       | "Connect to a machine first.", "Ready to jog.", "Not while a run is going.", …                               | reason chip ([§ 4.3](#43-blocking-reasons-and-errors))                                                                                                                             |
| Reason notice                                                                                       | `next` steps "Home the machine." …                                                                           | (i) of the reason chip                                                                                                                                                             |
| Homing                                                                                              | `goToWorkZeroHint` "Rises to the safe height, then moves over the work zero (machine X…)."                   | tooltip and description of Go to work zero                                                                                                                                         |
| Homing                                                                                              | Go to's reserved reason "Not while a run is going."                                                          | removed (the reason chip; description)                                                                                                                                             |
| Homing                                                                                              | `storedWorkZero` "Work zero from the controller: X … — valid after homing. Homing keeps it."                 | label row "Stored zero X … Y … Z …" + chip "After homing" + (i)                                                                                                                    |
| Homing                                                                                              | `unhomedWorkZero` "Not homed: positions count from where…"                                                   | warning chip "Lost on homing" + (i)                                                                                                                                                |
| Homing                                                                                              | `workZeroAtHome` "The work zero is at machine 0, the home corner…"                                           | warning chip "Zero at home corner" + (i)                                                                                                                                           |
| Homing                                                                                              | `unverified` "Position unverified — re-home before cutting"                                                  | warning chip "Unverified" in the header + (i) (Start run's gate already blocks)                                                                                                    |
| Jog                                                                                                 | `jogHint` "Click to jog one step; hold to jog until released."                                               | (i) on Jog (stays the pad's description)                                                                                                                                           |
| Navigator end                                                                                       | `lost` "Connection to the machine lost. It may still be moving…"                                             | safety: headline "Connection lost" + action "Use the emergency stop" + (i); full sentence in the assertive announcement                                                            |
| Navigator end                                                                                       | Alarm panel explanations (`AlarmPanel`)                                                                      | title "Alarm 2: soft limit" + its actions; explanation in (i)                                                                                                                      |
| Navigator end                                                                                       | Reconnect `tryingHint`, `reconnectedHint`, `gaveUpHint`                                                      | status words "Reconnecting 2/5", "Reconnected", "Gave up" + (i)                                                                                                                    |
| Probing                                                                                             | `probing.hint` "Touch plate 10 mm: Z0 on the stock top."                                                     | label "Plate 10 mm" + (i)                                                                                                                                                          |
| Probing                                                                                             | `noPlate` "Set the machine's touch plate thickness in the Library…"                                          | chip "No plate" + button "Open Library"; sentence in (i)                                                                                                                           |
| Probing                                                                                             | Probe input prompt "Touch the plate to the bit to test the probe first."                                     | label "Touch plate to bit"; the sentence in Probe Z's description                                                                                                                  |
| Probing                                                                                             | `trace`/`check` hint lines (outline height, alignment)                                                       | value labels ("Outline at Z 5 mm") + (i)                                                                                                                                           |
| Position                                                                                            | `unknownHint` "Position unknown until homed."                                                                | removed: the em dashes plus the header chip "Not homed"                                                                                                                            |
| Position                                                                                            | `unhomedHint` "Not homed: positions count from power-up."                                                    | header chip "Not homed" + (i)                                                                                                                                                      |
| Position                                                                                            | `workZeroHint` "Set the work zero (G54) per axis…"                                                           | (i) on Position                                                                                                                                                                    |
| Position                                                                                            | "No workholding in this setup."                                                                              | label "Workholding: none"                                                                                                                                                          |
| Position                                                                                            | Stock corner "Stock corner at X … from the travel's left/front ends", "Planned: X anywhere · Y anywhere"     | label rows "Stock corner X … Y …", "Planned anywhere" + (i)                                                                                                                        |
| Run group                                                                                           | `idle` "No run yet. Connect, home, set the work zero, then start the run."                                   | readiness chips "Connected · Homed · Work zero", each ticked when done; the sentence in Start run's description                                                                    |
| Run group                                                                                           | How the last run ended (sentences)                                                                           | "Stopped · line 1234 · Pocket 2 62 %" + (i)                                                                                                                                        |
| Run group                                                                                           | Recovery panel prose                                                                                         | labels and values + (i); its dialogs keep their sentences                                                                                                                          |
| Overrides                                                                                           | `overrides.hint` "Overrides apply until reset or the program ends."                                          | (i) on Overrides                                                                                                                                                                   |
| Overrides                                                                                           | Spindle cap "Up to 133 %: the machine's max spindle speed is 24000 rpm."                                     | label "Max 133 %" + (i)                                                                                                                                                            |
| Banner                                                                                              | "Simulation · nothing is sent to a machine · 10×"                                                            | "Simulation · 10×" + (i) "Nothing is sent to a machine; no machine needs to be connected."; the region's accessible name keeps "Simulation: nothing is sent to a machine" (safety) |
| gCode tab                                                                                           | "The program shows here once a run starts."                                                                  | empty label "No program" + (i)                                                                                                                                                     |
| Operations                                                                                          | `rowHint` (a description, not visible)                                                                       | unchanged                                                                                                                                                                          |
| Dialogs (pre-flight, confirmations, tool and setup change, Stop and start next, Go to, calibration) | sentences                                                                                                    | **unchanged**: dialogs keep sentences (#673)                                                                                                                                       |
| Tooltips                                                                                            | sentences                                                                                                    | allowed: hidden text, like (i)                                                                                                                                                     |

RL4 checks this table against the screen; strings it finds that are not listed follow the same rule.

### 4.3 Blocking reasons and errors

Reasons and errors stay visible, in their shortest form:

- **The reason chip** replaces the navigator's reason notice box (DF34's one notice): one line, reserved height, `StatusChip` with a short reason: "Not connected", "Not homed", "Run in progress", "Moving", "Door open", "No plan", "Spindle on", "Alarm", or "Ready" when nothing blocks. The (i) after it holds the full sentence and the next steps. Every disabled control keeps the full sentence in its `aria-describedby`, so a screen reader hears "Home, dimmed, Connect to a machine first."
- **One short reason per control** where there is no shared chip (Stop and start next's reserved line, a dock tab's gated buttons): the same short words. Each dock tab with gated controls shows the shared reason chip at its top, so the navigator's chip need not be in view.
- **Errors** (`ErrorMessage`, refusals by rule): the title stays visible as a short phrase ("Refused: soft limit X"); "what happened, why, what to do" goes into its (i) or Details.
- **Safety warnings** (lost connection, alarm, door open, position unverified) keep a visible headline and, where an action is urgent, the action as a short imperative ("Use the emergency stop"). This is the only visible imperative phrase outside buttons. Assertive live regions still announce the full sentence ([ui.md § Accessibility](../conventions/ui.md#accessibility)).

### 4.4 Copy catalogue

The rule needs to be checkable. In `messages/run.ts`, explanation sentences move under `info` keys (`navigator.info.connection`, …) and dialog text under the existing dialog groups. `messages/copy.test.ts` gains a check that strings in panel catalogues outside `info`, dialog and description keys do not end in a full stop. The check has an allow-list of reviewed exceptions (safety headlines).

## 5. Agent API

None. The layout, the dock and the (i) texts are UI only and renderer state. `tools/list` is unchanged, and so are `run.status.get`, the commands and the agent's view of Run. The dock's state lives in app settings like the panel layouts, never in the project. Agents never move the user's dock (as they never switch the mode, [ui.md § Mode switching](../conventions/ui.md#mode-switching)).

## Safety

- The main toolbar's Stop, Feed hold, Resume and the badge are untouched and never in the dock ([ui.md § Run-mode safety UI](../conventions/ui.md#run-mode-safety-ui)). `Escape` stays feed hold while streaming; the dock binds no Escape.
- Alarm, door, lost-connection and reconnect panels stay in the navigator, visible, with short headlines and announced sentences ([§ 4.3](#43-blocking-reasons-and-errors)).
- No gate, confirmation or refusal changes; disabled controls keep their full reason in `aria-describedby`.
- Messages never move controls (DF34): the operations list keeps a stable height, the reason chip has a reserved line, and the dock changes height only by the user's action or a user-initiated reveal.
- The spindle "on" dot is visible on its tab in every dock state; the DRO's spindle value stays accent.

## Tests

- **Pure:** `dock-layout.test.ts`: defaults per class, fold and unfold with the hysteresis, split, move and merge, max panes, minimum widths, the settings parse and reset, missing tabs appended.
- **Renderer** (Testing Library + axe): `ViewportDock.test.tsx` (states, splitter keys and `aria-value*`, double-clicks, `Ctrl/Cmd+J`, Escape not handled, the inset variable, the strip's gCode summary, split menu, context-menu moves, portal state kept across a move, reduced motion), `RunMode.test.tsx` (Operations first with a stable height, before a run from the plan, the reveal paths, homing in one row, the reason chip and descriptions, the banner's (i) and region name, each inventory row's new form), `InfoButton.test.tsx` (hover tooltip, click pin, keyboard, focus return, description wiring), `copy.test.ts` (the catalogue check).
- **E2E (hidden windows, `DFYOM_HIDE_WINDOWS=1`):** `run-layout.e2e.ts`: at 1280 × 800 and 1920 × 1080, the default layouts, a split by menu, a fold when the window narrows and the unfold back, the dock height kept across a relaunch, a run with gCode hidden (the strip summary advances) and a row click revealing gCode. The existing e2e tests that select a tool tab (`run-spindle`, `run-work-area`, `run-repeatability`, `run-calibration`, `gcode-panel`, `run-operations`) select it in the dock. Captures `df228-<slice>-{1280,1920}-{light,dark}.png` with `DFYOM_SHOTS`.

## Slices

Implementation starts after [DF226 RO5](run-operations.md#slices) merges: RL1 and RL3 edit `run-store.ts` and `RunOperations.tsx`, which RO5 changes. Each slice keeps `npm run check` green, updates this doc and the DF228 row, and takes captures at 1280 × 800 and 1920 × 1080.

| Slice | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Done when                                                                                                                | Status |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------ |
| RL1   | **Dock frame with the gCode tab:** `ViewportDock`, collapsed/expanded/maximised, splitter (keys, double-click), `Ctrl/Cmd+J`, `Ctrl/Cmd+Shift+J`, View menu, the inset, persistence of state and height; `GcodePanel` as the tab; reveal paths through the dock; the strip summary.                                                                                                                                                                                  | Renderer tests + axe; `gcode-panel.e2e.ts` green on the dock; captures                                                   | done   |
| RL2   | **Tool tabs into the dock:** Probing (default), Calibration, Spindle, Quick cuts from the navigator; `RUN_DOCK_TABS`; the reason chip at a tab's top; spindle dot on the strip; portal mounting; DF215 section of run.md updated.                                                                                                                                                                                                                                    | Renderer tests + axe; the tab-selecting e2e updated; captures                                                            | todo   |
| RL3   | **Operations at the top of the navigator:** the section with the plan and setup selects, the card and list moved from the Run group, stable height and "Show all", the before-a-run list from the plan, the file's operations.                                                                                                                                                                                                                                       | `RunOperations`/`RunMode` tests + axe; `run-operations.e2e.ts` on the new place; captures                                | todo   |
| RL4   | **(a) Plain (i), labels not sentences in Run, compact homing:** `ui/info` (`Info` plain, `InfoSlot`, `infoChoice` ported), `InfoTip` shared with DF105, the reason chip, the homing rows, the readiness chips, the banner, every row of [§ 4.2](#42-run-inventory), the catalogue's `info` keys and the copy check for `messages/run.ts`.                                                                                                                            | Renderer tests + axe per item; `copy.test.ts`; captures                                                                  | todo   |
| RL5   | **(b) Active (i) in Run:** `ActiveInfo`, the view menu and `infoChoices`, `ui/explain` (`scale`, `Diagram`, `Chart`, `Anim`, `Compare` ported), `explain/` CNC views, `show` through `RunScene`; the first views of [info-tips.md § Adoption](../conventions/info-tips.md#adoption) (homing, Probe Z, tool setter, overrides, Go to work zero).                                                                                                                      | `infoChoice`/`scale` tests; renderer tests + axe per view; the import-layer test; hidden e2e opening each view; captures | todo   |
| RL6   | **Panes:** `dock-layout.ts`, the split menu, context-menu moves, pane splitters, fold/unfold with hysteresis, size-class defaults and persistence, measured minimum widths, content reflow (Probing, Spindle, Quick cuts columns).                                                                                                                                                                                                                                   | `dock-layout.test.ts`; renderer tests + axe; `run-layout.e2e.ts` split and fold parts; captures                          | todo   |
| RL7   | **Drag and motion:** tab drag between panes and to edges with drop zones and refusals; the fold FLIP, pane slide-ins, expand/collapse ordering; reduced motion.                                                                                                                                                                                                                                                                                                      | Renderer tests (drag with pointer events, reduced motion); e2e drag; captures                                            | todo   |
| RL8   | **Machine settings tab** (if OQ1 = a): the group moves from the inspector into the dock with column flow.                                                                                                                                                                                                                                                                                                                                                            | Renderer tests + axe; `run-settings.e2e.ts` on the tab                                                                   | todo   |
| RL9   | **Later dock tabs** (simulation findings, the surface map) as their features land.                                                                                                                                                                                                                                                                                                                                                                                   | Per tab                                                                                                                  | todo   |
| RL10  | **(c) Beyond Run, later:** the [ui.md](../conventions/ui.md#labels-not-sentences-df228) rule and the (i) system in Design, Plan, the Library window and the status bar: an inventory of on-screen sentences per screen, an audit of which (i) become active and with what view (cnc-code's helper views — ramps, tabs, chip load, RPM — rewritten against DFYOM's core), DF105 field tips revisited, the copy check for every catalogue. After the rule is accepted. | Inventory and audit recorded per area doc; copy check app-wide; captures                                                 | todo   |

## Implementation (RL1)

Done 2026-12-05 (D101). What RL1 ships, and where it settles details the sections above leave open:

- **Code:** `shell/ViewportDock.tsx` (the frame, generic over a mode's tabs), `shell/dock-layout.ts` (the pure model: size classes, defaults, `normalizeLayout`, clamps, collapse/maximise/reveal), `modes/run/RunDock.tsx` (`RUN_DOCK_TABS`: gCode alone, marked `notDefault`), `GcodePanel.tsx` (the tab's content and `GcodeSummary`). `ui/Tabs` gained a `dock` variant, a strip end slot, `collapsed` and `onTabClick`. Icons `maximise` and `restore`.
- **Settings:** `dockLayouts` in the app settings, keyed `<mode>.<class>` (`run.narrow`, `run.wide`, `run.xwide`); each entry is `{ state, height, panes[{ tabs, selected, fraction }] }`. A bad entry resets to the default alone (`.catch(null)`). A window reads an entry once and then keeps its own copy, so another window's change never moves this window's dock mid-run (DF34); a new window starts from the last one written.
- **Defaults:** expanded at 15 rem with one pane. With gCode the only tab it is selected (`notDefault` only ranks it last; RL2 adds Probing as the default).
- **Maximised:** the dock covers the viewport region below the banner. The canvas keeps the expanded inset (no WebGL resize), is hidden, and its frame loop is paused (`Viewport`'s `paused`, from the ui store's `viewCovered`). The splitter is not shown while maximised.
- **Splitter:** `aria-valuemin` is the strip (2 rem) so that a collapsed dock reads as its minimum; it cannot be dragged while collapsed (`↑` or `Enter` restores it). A drag shows its height at once and writes the setting on release.
- **Strip end:** the hidden tabs' summaries (gCode: `Line 27 / 537 · Cutting Pocket 1 · tool 1: Flat 6`, or `537 lines` before a run; a polite status holding a button that shows the tab), then **Maximise dock** (a pressed toggle, `maximise`/`restore` icon) and **Dock** (`aria-expanded`, `aria-controls` the dock, chevron).
- **Keys:** `Ctrl/Cmd+J` and `Ctrl/Cmd+Shift+J` come from the View menu's accelerators (and the window's key handler where the menu does not see them). Like the other `Ctrl/Cmd` keys they also work while a text field has the focus; never behind a modal dialog. A request made while the dock is not shown (another mode) is dropped. `F6` takes the innermost region, so the dock is its own stop after the viewport.
- **Reveal:** the run store's `dockReveal` (`{ tab, seq }`) replaces `gcode.open = true` in its writers (a loaded file, an operation row's click, Start at, a stop's resume, the recovery start). It selects the tab and expands a collapsed dock; a run's own progress never does.
- **Motion:** expand slides up (`--motion-base`, emphasized), collapse slides down (`--motion-fast`, exit), maximise and restore move the top edge (`--motion-slow`). The inset follows after a slide up and before a slide down. Reduced motion and jsdom: instant.
- **Toasts** sit above the dock (the toast anchor ends at `--viewport-inset-bottom`).
- **Copy:** the gCode tab's empty states became labels (`No program`, `Program no longer kept`).
- **Tests:** `dock-layout.test.ts`, `ViewportDock.test.tsx` (axe, keys, persistence, double-clicks, focus, summary, reveal, motion order), `RunDock.test.tsx`, `RunMode.test.tsx` (keys, F6, both insets); `gcode-panel.e2e.ts` covers the dock (collapse by key, the summary following the run without expanding, maximise) and takes the RL1 captures with `DFYOM_SHOTS`; `run-operations`, `run-file` and `run-start-at` e2e use the tab. No agent tool changed (`tools/list` unchanged).

## Questions for the user

1. **OQ1 – Machine settings.** (a) **Into the dock as its last tab** (configuration out of the run inspector, columns in a wide pane). (b) Stay a collapsible group at the end of the inspector. _Recommendation: (a)._ The inspector then holds only what matters during the cut (position, run, overrides), and the settings get the width their sub-groups need. **Resolved: (a)** (D101, by delegation; the user may veto): RL8.
2. **OQ2 – Default arrangement in a wide window.** (a) **Two panes by default** at 1280–1679 px and three at ≥ 1680 px ([§ 3.6](#36-persistence)), gCode never selected by default. (b) One pane until the user splits. _Recommendation: (a)._ Most users never discover splitting, and the user asked to use the width; the defaults are a starting point, and the user's arrangement is then kept. **Resolved: (a)** (D101): RL6; RL1's layout model already keeps panes per size class.
3. **OQ3 – The active (i)'s amber at rest.** (a) **The glyph's accent part (the "i") is amber at rest, the whole glyph while open**, as cnc-code's yellow (i); an exception to the icon rule "grey at rest, amber only while active" ([ui.md § Icons](../conventions/ui.md#icons)). (b) Grey at rest with a small amber corner mark. _Recommendation: (a)._ "Amber means there is more to see" is learnt at once and is still a part of an icon (decision 18 allows amber on icon parts); the active (i) are few per screen, so the accent stays sparse. **Resolved: (a)** (D101): [info-tips.md](../conventions/info-tips.md).
