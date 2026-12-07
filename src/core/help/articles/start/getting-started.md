---
title: Getting started
section: Getting started
aliases: help, start
---

DFYOM designs a part, plans how your CNC router cuts it, and runs the program on the machine. This help explains the words and numbers the app shows, in plain language.

## How DFYOM is organised

- **Design**: the part, its stock and the operations that shape it ([[design-mode|Design mode]]).
- **Plan**: tools, [[feed-rate|feeds]], [[spindle-speed|speeds]] and the order of the cuts ([[plan-mode|Plan mode]]).
- **Run**: connect to the [[grbl|controller]], [[homing|home]], set zero with a [[probe]] and cut ([[run-mode|Run mode]]).
- **Library**: your [[library-machine|machines]], [[library-tool|tools]], [[stock]] and [[library-workholding|workholding]], shared by every project.

## The window

The [[workspace|window]] has a main toolbar, the navigator on the left, the [[3d-view|3D view]] in the middle, the inspector on the right and a status bar. [[projects|Projects]] are files you open, save and reopen from the recent list; [[app-settings|Settings]] are your preferences for every window.

## Finding your way here

- Every (i) in the app has a short [[help-tip|help tip]]; **More ›** opens the full article here.
- Underlined terms in labels and tips open their article. `F1` on a field opens the field's article.
- Search finds titles, abbreviations and codes: try `$27`, `DOC` or `G0`.
- The machine settings your controller reports are listed under [[grbl-settings|GRBL settings]].

## Before your first cut

1. Enter your machine in the Library: [[travel]], [[max-rate|max rates]] and the [[spindle-speed|spindle]].
2. Import your controller's [[settings-dump|$$]] list so DFYOM knows its real limits.
3. [[homing|Home]] the machine, then touch off with a [[touch-plate]] ([[probe-z|Probe Z]]).
4. Practise the run in the [[simulation]] before the first real cut.
