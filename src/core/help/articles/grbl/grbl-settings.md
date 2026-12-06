---
title: GRBL settings
section: GRBL settings
aliases: grbl settings, $ settings, settings
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

[[grbl|GRBL]] keeps its configuration as numbered settings, `$0` to `$132`. Type `$$` in a console, or import the [[settings-dump|$$]] list in the Library, to see your controller's values. DFYOM reads them; to change them, see [[grbl-settings-write|Writing GRBL settings]].

| Setting                                                    | What it is                |
| ---------------------------------------------------------- | ------------------------- |
| [[grbl-0\|$0]]                                             | Step pulse length         |
| [[grbl-1\|$1]]                                             | Motor hold after a move   |
| [[grbl-2\|$2]]                                             | Step signal flip          |
| [[grbl-3\|$3]]                                             | Direction flip per axis   |
| [[grbl-4\|$4]]                                             | Driver enable flip        |
| [[grbl-5\|$5]]                                             | Limit input flip          |
| [[grbl-6\|$6]]                                             | Probe input flip          |
| [[grbl-10\|$10]]                                           | Status report contents    |
| [[grbl-11\|$11]]                                           | Junction deviation        |
| [[grbl-12\|$12]]                                           | Arc tolerance             |
| [[grbl-13\|$13]]                                           | Report in inches          |
| [[grbl-20\|$20]]                                           | Soft limits               |
| [[grbl-21\|$21]]                                           | Hard limits               |
| [[grbl-22\|$22]]                                           | Homing on                 |
| [[grbl-23\|$23]]                                           | Homing direction          |
| [[grbl-24\|$24]]                                           | Homing slow speed         |
| [[grbl-25\|$25]]                                           | Homing search speed       |
| [[grbl-26\|$26]]                                           | Homing switch settle time |
| [[grbl-27\|$27]]                                           | Homing pull-off           |
| [[grbl-30\|$30]]                                           | Max spindle speed         |
| [[grbl-31\|$31]]                                           | Min spindle speed         |
| [[grbl-32\|$32]]                                           | Laser mode                |
| [[grbl-100\|$100]], [[grbl-101\|$101]], [[grbl-102\|$102]] | Steps per mm X, Y, Z      |
| [[grbl-110\|$110]], [[grbl-111\|$111]], [[grbl-112\|$112]] | Max rate X, Y, Z          |
| [[grbl-120\|$120]], [[grbl-121\|$121]], [[grbl-122\|$122]] | Acceleration X, Y, Z      |
| [[grbl-130\|$130]], [[grbl-131\|$131]], [[grbl-132\|$132]] | Travel X, Y, Z            |
