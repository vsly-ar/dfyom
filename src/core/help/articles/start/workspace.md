---
title: The window
section: Getting started
aliases: workspace, main toolbar, toolbar, status bar, inspector, dock, pane, library window, mode switcher
---

Every project window has the same frame: the main toolbar on top, the navigator on the left, the [[3d-view|3D view]] in the middle, the inspector on the right and the status bar at the bottom.

## Main toolbar

- **File**: New project, Open project and Save, with their menu shortcuts. Save carries a dot while changes are unsaved ([[projects]]).
- **Undo** and **Redo**, then the tools of the mode, such as Design's part setup, and **Measure** (`D`) for distances in the 3D view.
- **Modes** in the middle: Design (`Ctrl/Cmd+1`), Plan (`Ctrl/Cmd+2`) and Run (`Ctrl/Cmd+3`). Switching is instant and never stops a job or a run.
- At the right: [[apply|Apply]] while edits are pending, the machine state and **Stop** while a machine is connected, the navigator and inspector toggles, the **Library** (`Ctrl/Cmd+Shift+L`) and [[app-settings|Settings]] (`Ctrl/Cmd+,`).

## Navigator and inspector

The navigator lists what the mode is made of: Design's operations, Plan's setups and passes, Run's operations, connection, homing and jog. The inspector edits what is selected. Both can be resized and hidden; a window narrower than 1280 px shows the inspector over the 3D view.

## Dock

In Run, the dock under the 3D view holds Probing, Calibration, Spindle, Quick cuts and the gCode in tabs. It folds to its tab strip (`Ctrl/Cmd+Shift+J`), resizes and maximises (View › Maximise dock). A wide window shows two or more tabs side by side in **panes**: drag a tab to an edge, or use its menu.

## Status bar

From the left: whether the project is saved, the mode's status (Design's evaluation and its warnings), the jobs that run, the project's [[unit-system|unit system]] and the agents that are connected.

## Library window

The Library keeps your [[library-machine|machines]], [[library-tool|tools]], [[stock]] and [[library-workholding|workholding]], shared by every project. It opens in its own window from the toolbar.
