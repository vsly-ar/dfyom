# Proposal: app hotkeys and their settings

Status: implemented (2026-12-17, [§ Implementation](#implementation)); accepted 2026-12-13 (user: "HK ok", option (a) of [HKQ1–HKQ5](#questions-for-the-user)) · Tracked as hardening [DF677](archive/log-2026-12.md#df677) · Stage: first part of the UX round ([next.md](next.md)) · Builds on: [ui.md § Keyboard shortcuts](../conventions/ui.md#keyboard-shortcuts), [§ Jog hotkeys](../conventions/ui.md#jog-hotkeys), [§ Keyboard and focus](../conventions/ui.md#keyboard-and-focus) · Safety: [run.md § Confirmations before motion](../modes/run.md#3-confirmations-before-motion)

The user's request: a key that opens or focuses the jog controls from anywhere in Run, also while a dialog is open (tool change, setup change), maybe from the other modes too; keys for Z probing, go to work zero, start, pause and stop; hotkeys configurable in the app settings; Enter confirms dialogs.

## Keys

The first proposal. The keys since DF1518 (2026-12-27) are in [ui.md § App hotkeys](../conventions/ui.md#app-hotkeys-df677): what moves an axis went from `Alt` to `Ctrl/Cmd+Shift` (`0`, `H`, and the probing itself, `P`), and the jog steps, jog feed and axis zeros got keys.

| Action                | Key today                                           | Proposed default                           | What it does                                                                                                                                                                    |
| --------------------- | --------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Jog**               | none (`Ctrl/Cmd+J` toggles Run's dock)              | `Ctrl/Cmd+J`, every mode                   | Focuses the jog pad of the open dialog if it has one, else opens the [jog overlay](#jog-overlay)                                                                                |
| Run's dock            | `Ctrl/Cmd+J`; maximise `Ctrl/Cmd+Shift+J`           | `Ctrl/Cmd+Shift+J`; maximise without a key | Makes room for Jog ([HKQ1](#questions-for-the-user))                                                                                                                            |
| **Start run**         | none (`Ctrl/Cmd+Enter` is Apply)                    | `Ctrl/Cmd+Enter` in Run, nothing to apply  | Opens the pre-flight "Start run?"; a second press (or Enter) starts. Never starts from one press ([HKQ2](#questions-for-the-user))                                              |
| **Pause** (feed hold) | `Escape` while a program streams                    | unchanged, not configurable                | –                                                                                                                                                                               |
| **Stop**              | none                                                | `Ctrl/Cmd+.`, every mode                   | The same as the Stop button                                                                                                                                                     |
| Resume                | none: a deliberate click                            | none ([HKQ3](#questions-for-the-user))     | –                                                                                                                                                                               |
| **Go to work zero**   | none (`G` opens Go to…; `Ctrl/Cmd+0` fits the zoom) | `Alt+0` in Run                             | X 0 and Y 0 in the [safe order](../modes/run-goto.md#the-move-safe-order); Z never goes down to the stock ([HKQ4](#questions-for-the-user))                                     |
| **Probe Z**           | none                                                | `Alt+P` in Run                             | Opens "Probe Z?"; the [touch before each probe](../modes/run-probing.md#a-touch-before-each-probe-z-df168) stays. In a dialog with its own Probe Z, presses that button (DF980) |
| Home                  | none                                                | `Alt+H` in Run                             | As the Home button, with its confirmation                                                                                                                                       |
| **Confirm a dialog**  | `Enter` and `Ctrl/Cmd+Enter`                        | unchanged                                  | Built (DF656, DF674), with deliberate exceptions: [ui.md § Keyboard and focus](../conventions/ui.md#keyboard-and-focus)                                                         |

## Rules

- **A key never does more than its button.** It runs the same handler behind the same gates and confirmations; when the button is disabled, the key does nothing and shows the button's reason.
- **No motion from one accidental press.** Start and Probe Z always pass through their dialog. Keys ignore auto-repeat.
- **A Run key that can move an axis is `Ctrl/Cmd+Shift` + key; an `Alt` key never moves an axis** (DF1518, the user's rule; it replaces "no `Shift` + key for machine actions", from when `Shift` alone jogged Z down; no modifier jogs now). A modifier pressed while a jog key is down drops the pending jog press.
- `Alt` keys match the letter on the key, else the physical key (`KeyboardEvent.code`: macOS types symbols with Option). Run's keys do nothing while typing in a field, Start and Stop excepted.
- The keys work while a DFYOM project window has the focus. No system-wide hotkeys ([HKQ5](#questions-for-the-user)).

## Jog overlay

- A small floating panel with the existing jog pad, the position and the Go to zero and Probe Z buttons, over any mode.
- Opening it gives it the focus, so the [jog keys](../conventions/ui.md#jog-hotkeys) work at once. `Ctrl/Cmd+J` again or `Escape` closes it and returns the focus; `Escape` still stops a jog first.
- Over a dialog without a jog pad it opens on top, and the dialog stays open.
- The jog gate is unchanged: not while a program streams, is held or waits at a program pause, and not during an automated move (probing, Go to). Then the overlay says why.

## Settings

Settings gets a **Hotkeys** page: every action by group, its key, **Record** (press the new key), **Reset** per row and for all.

- A key already in use names the other action and offers to swap. Keys the system or text editing needs are refused.
- The jog keys move here, with the "Custom" style that is still missing ([ui.md § Jog hotkeys](../conventions/ui.md#jog-hotkeys)).
- Tooltips, menus and the Keyboard shortcuts list read the same table, so they always show the chosen key.

## Tasks

| #   | Task                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------ |
| HK1 | One hotkey table (action, default key, where it works) behind menu, tooltips, shortcut list and key handlers |
| HK2 | Jog overlay and `Ctrl/Cmd+J` in every mode and over dialogs                                                  |
| HK3 | Start, Stop, Go to work zero, Probe Z, Home                                                                  |
| HK4 | Settings page: record, conflicts, reset; custom jog keys                                                     |

## Questions for the user

Answered 2026-12-13: option (a) of every row.

| #    | Question                         | Options (recommended first)                                                                                   |
| ---- | -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| HKQ1 | `Ctrl/Cmd+J` is Run's dock today | (a) Jog takes it, the dock moves to `Ctrl/Cmd+Shift+J`; (b) the dock keeps it, Jog gets another key           |
| HKQ2 | Start with `Ctrl/Cmd+Enter`      | (a) first press opens the pre-flight, second starts; (b) no key for start                                     |
| HKQ3 | Resume after a pause             | (a) stays a click, as the safety rules say; (b) `Ctrl/Cmd+Enter` resumes too                                  |
| HKQ4 | Go to work zero                  | (a) X and Y at the safe height, moves at once as the "→0" buttons do; (b) opens Go to… filled in, Enter moves |
| HKQ5 | "App hotkey"                     | (a) works in every mode while DFYOM is in front; (b) also system-wide while another app is in front           |

## Implementation

Done 2026-12-17 (stage 6 of [next.md](next.md)), HK1–HK4. The behaviour as built is in [ui.md § App hotkeys](../conventions/ui.md#app-hotkeys-df677) and [§ Jog overlay](../conventions/ui.md#jog-overlay-df677).

- **HK1:** `HOTKEYS` in `src/shared/hotkeys.ts` (default, where, whether it can move an axis), the chord format (`Mod+`, `Alt+`, `Shift+`, a `KeyboardEvent.code`), matching, labels, accelerators and the refusal rules; the `hotkeys` and `customJogKeys` settings. The native menu has View › Jog and View › Dock with accelerators from the settings and is rebuilt when they change; the machine keys are not menu items (a menu accelerator would fire while typing and over dialogs, past the guards).
- **HK2:** `JogOverlay` on a new `FloatingPanel` (`ui/Dialog`, a non-modal dialog): position, jog pad, Stop, Go to work zero, Probe Z. Home is not in it: Home's key presses the navigator's Home, which is always mounted in Run.
- **HK3:** buttons carry `data-hotkey`; the key `click()`s the button, so gates and confirmations are the click's. Stop calls the store's `stop()` behind `stopGate` from the capture phase, so it works in every mode. A disabled button's key shows a notice with the button's reason (a status line above the status bar, not a toast: one toast region at a time).
- **HK4:** Settings › Hotkeys (`HotkeysSettings.tsx`), the Jog keys select moved there with Custom enabled.
- **Decisions:** Start with the inspector collapsed shows it first (the key otherwise had nothing to press); Go to work zero and Probe Z with no button shown open the overlay and press its button. In a modal dialog only the keys of what the dialog shows itself act: its jog pad, its Probe Z behind a fresh touch (DF980), its zero buttons (DF1518); Stop acts everywhere.
- **Tests:** `src/shared/hotkeys.test.ts`, `shell/run-hotkeys.test.tsx` (DF1518: steps, custom step, feed, zeros, probing, Redo), `shell/app-hotkeys.test.tsx` (every guard: Stop everywhere and not on repeat, Start opens the pre-flight and yields to Apply, Alt keys not while typing nor on repeat nor with Shift, Probe Z's confirmation, the overlay over Design and over a modal dialog, Shift then Ctrl drops the jog), `jog-keys.test.tsx` (custom keys), `AppShell.test.tsx` (Settings › Hotkeys), `RunMode.serial.test.tsx` (the dock's new key), `e2e/hotkeys.e2e.ts` (the overlay on the virtual machine, Settings; captures with `DFYOM_HK_SHOTS=<dir>`).
