---
title: App settings
section: Getting started
aliases: preferences, settings dialog
---

Settings are your preferences for DFYOM itself: they apply to every window at once and are kept for the next start. They are not part of any project. Open them with the gear in the main toolbar or `Ctrl/Cmd+,`. The dialog has the tabs **General** (appearance, agents and experimental functions), **Design**, **Run**, **Hotkeys** and, while a project is open, **Project**. The app's version is at the bottom of the dialog.

## Settings that cannot be read

When a part of the saved settings is damaged, only that part goes back to its default. DFYOM says which at the start and keeps the file as it was beside the settings; **Show in folder** opens it.

## Project

Shown while a project is open. These belong to the project and are saved with it; changing one is a step you can undo.

### Mark as cut after a run

Off by default. On, a real run to the end marks the operations it cut [[already-cut|already cut]] in Design by itself, with Undo in the run section: right for a one-off part, so the next plan builds on what is cut. Off, the run section lists them with **Mark cut** instead: in a batch every blank needs the same cuts again.

## Appearance

- **Theme**: Light, Dark or System; System follows the operating system and switches with it.
- **Reduce motion**: panels, tips and the [[3d-view|3D view]] change at once instead of sliding or fading. It is also on whenever the operating system asks for reduced motion.

### Show why

Off by default. On, Plan opens explanations by itself: the Feeds tab's **Why** under the values, and the drawing's **Explain** overlay (where each kind of entry starts, the feed direction, every stepover; see [[plan-drawing#explain-overlay]]). Either can still be closed; off, both wait behind their buttons. The (i) views of the pass fields always open on a click only.

## Editing

### Auto-apply after

Your edits are in the model at once; the follow-up work (tool choice, draft plans, toolpaths) waits for [[apply|Apply]]. With a delay set, pending edits apply by themselves after that long without another edit, as if you pressed Apply; the button counts down. Off: Enter in a field, `Ctrl/Cmd+Enter` or the button apply. The default is 10 s.

### Default anchor

Which point of a new pocket or profile its position gives, seen from above: the centre (the default) or a corner or edge middle. Agents choose their own.

### Turn to the selected side

Design turns the part so the side of the selected operation or feature is up, as Plan shows a setup: an operation on the bottom shows the part bottom up, with **Bottom up** in the view's corner. On by default. The part stays that way while nothing is selected; click the part's name in the navigator for the top. Names, axes and coordinates stay the part's. Off: the top stays up, and the view cube shows the other sides.

### Snap grid

How far apart the grid points are that handles and tab markers [[snap]] to when nothing nearer is in reach: 1 mm in mm projects and 1/16 in in inch projects by default. Each [[unit-system|unit system]] keeps its own step.

## Run

### Homing confirmation

[[homing|Homing]] a real machine asks first. "Don't ask again" in that dialog turns it off for one machine; **Ask again for every machine** brings it back for all of them.

### Reconnect automatically

When the connection drops during a run, DFYOM connects to the same machine again for up to 2 minutes. It only reads the controller: nothing moves until you say so.

### Stop spindle on feed hold

Off by default. When on, the spindle stops by itself once a run's [[feed-hold|feed hold]] has brought the machine to a stop, as if you had pressed **Spindle off** in the toolbar. **Resume** starts it again and waits for it to reach speed before the cut goes on. Not in laser mode, and not for a router switched by hand.

### Advanced user

Skips the routine confirmations before Home, Start spindle and Move to touch-off spot. The run's pre-flight, [[probe-z|Probe Z]]'s touch check and every confirmation that guards your data stay.

### Controller work zero before homing

Off by default. On, Go to may use the [[work-coordinates|work zero]] the controller kept from an earlier session before you home. Before homing, positions count from where the machine was switched on, so that zero is only right if it was switched on at its home position. Runs still need homing.

### Back-off distance

How far **Unlock and back off** jogs off a [[limit-switch|limit switch]] after a hard limit: 3 mm by default, 0.5–10 mm.

### Surface map limit

A run follows a stock surface map only when its heights vary by at most this much: 1 mm by default, 0.1–5 mm. A bigger range points to a warped or badly held stock.

### Bed map age

A bed map older than this shows a warning but is still used: spoilboards move with humidity and get surfaced. 30 days by default.

## Hotkeys

The keys of the machine actions and of jogging. A key does what its button does, with the same checks and confirmations; when the button cannot be used now, the key says why at the bottom of the window.

| Action                  | Default                      | Where                                                                          |
| ----------------------- | ---------------------------- | ------------------------------------------------------------------------------ |
| Jog                     | `Ctrl/Cmd+J`                 | Every mode: the open dialog's jog pad, else the jog panel                      |
| Dock                    | `Ctrl/Cmd+Shift+J`           | Plan and Run: folds or opens the dock                                          |
| Start run               | `Ctrl/Cmd+Enter`             | Run, when nothing waits to apply: opens **Start run?**, never runs             |
| Stop                    | `Ctrl/Cmd+.`                 | Everywhere, also in a field or a dialog                                        |
| Go to work zero         | `Ctrl/Cmd+Shift+0`           | Run                                                                            |
| Home                    | `Ctrl/Cmd+Shift+H`           | Run                                                                            |
| Go to work X, Y, Z zero | `Ctrl/Cmd+Shift+X`, `Y`, `Z` | Run                                                                            |
| Probe Z                 | `Alt+P`                      | Run: opens **Probe Z?**; never probes                                          |
| Probe                   | `Ctrl/Cmd+Shift+P`           | Run: opens **Probe Z?**; there and in a change dialog it probes, after a touch |
| Set X, Y, Z zero        | `Alt+Shift+X`, `Y`, `Z`      | Run: at once                                                                   |
| Set work position       | `Alt+Z`                      | Run: opens its dialog                                                          |
| Set X/Y zero            | `Alt+X`                      | Run: opens its dialog                                                          |
| Check alignment         | `Alt+T`                      | Run: opens its dialog                                                          |
| 1st to 7th jog step     | `Alt+1` to `Alt+7`           | Run: the steps in the row, from the smallest                                   |
| Jog step 1/2 D, 1 D     | `Alt+8`                      | Run: the tool's half and full diameter in turn                                 |
| Custom jog step         | `Alt+9`                      | Run: hold it to edit the step; Enter takes the new one                         |
| Jog feed down, up       | `Alt+-`, `Alt+=`             | Run: by 100 mm/min                                                             |
| Feed −10 %              | `Alt+R`                      | Run                                                                            |

In Run, the keys that move an axis have `Ctrl/Cmd`; an `Alt` key never moves one. `Ctrl/Cmd+Shift+Z` is Redo in Design and Plan only: in Run use `Ctrl+Y` or the button.

**Record** takes the next key you press (Escape cancels). Every key needs `Ctrl/Cmd` or `Alt`, one that moves an axis `Ctrl/Cmd`, and keys that copy, paste, undo or that DFYOM already uses are refused. A key another action has offers **Swap**. **Reset** puts one key back, **Reset all** every one. Run's keys, except Start and Stop, do nothing while you type in a field; held keys never repeat an action. Pause stays `Escape`.

The jog panel (`Ctrl/Cmd+J`) floats over any mode and over a dialog, with the position, the jog pad, Stop, Go to work zero and Probe Z. `Ctrl/Cmd+J` again or Escape closes it; Escape while jogging stops the jog first.

### Jog keys

The keys that [[jog]] the machine in Run mode, and in the jog panel, while it is connected and no run is going: Videogame (WASD, Space for Z up, Q for Z down), gSender (the arrows, Page Up/Down for Z; without gSender's Shift), the arrow keys (`'` for Z up, `/` for Z down), Custom, or Off. **Custom** shows a row per direction: record one key each, without modifiers. Shift, Ctrl, Cmd or Alt never jogs, alone or with another key. A short press jogs one step, holding jogs until you let go; Escape stops a jog. Never while you type in a field.

With a wireless keyboard, use short presses: if its link drops while you hold a key, the release may never arrive, and the jog goes on to the edge of the travel. Stop on the screen ends it.

## Agents

**Allow local agents to connect** lets AI agents on this computer work in DFYOM through the same commands as you; their changes appear in place and can be undone. Off, none can connect, and turning it off disconnects those that are.

## Functions

### Experimental

Off by default. On, DFYOM also offers what is not finished: now a round bar as the shape of a [[stock]]. Projects made with it still open when it is off.
