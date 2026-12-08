---
title: Presets in Plan
section: Plan
aliases: pass presets, pass preset, save as preset, preset changed, built-in presets, proven preset
---

A pass preset is one pass's [[feeds-and-speeds|feeds and speeds]], and optionally its parameters, saved so another operation can start from them. The Plan dock's **Presets** tab shows the presets that fit the shown pass, best first.

## How presets are ranked

A preset is listed only for the same family of pass (roughing, clearing and profiles; walls and floors; drilling; chamfers and engraving) and the same tool type; a V-bit's tip angle must match too. The list then puts first:

- the exact tool, else a tool of about the same diameter (within a quarter) and flute count;
- the stock's material, else its [[material-class|material class]], else a neighbouring class;
- the plan's machine, else one as rigid ([[machine-rigidity]]);
- proven presets, then your own, then the built-ins, and recently saved ones.

The chips on each row say what matched. Up to eight presets of the pass's own type show; **More** lists the rest, other passes of the family included (a profile preset on a pocket's clearing pass).

## Provenance

- **Built-in**: shipped with DFYOM; conservative starting values for common tools and materials. The **Adaptive clearing** and **Adaptive roughing** built-ins (a flat end mill, per material) also switch the pass to adaptive clearing, at its [[feeds-and-speeds#optimal-load|optimal load]]; they are listed only for a pocket's clearing and roughing, after the offset built-in of the same match. Switching such a pass back to offset clearing removes the preset, since its raised feed would overload the first, full-width ring.
- **Recommended**: saved from the feeds calculator's values.
- **Mine**: saved from values you entered or chose.
- **Proven**: marked after a good cut.

The tool's own [[cutting-presets|cutting presets]] are not in this list: the **Tool preset** select above it picks one of them (or the feeds calculator) for the cutting pass. An applied pass preset stands in for the tool preset until you remove it.

## Applying a preset

**Apply** copies the preset into the pass: its speed and feed are worked out for this pass's tool (the same surface speed and [[chip-load|chip load]] per diameter; stepdown and stepover as a share of the diameter), then lowered to the plan machine's spindle and feed limits. A Recommended preset (saved from auto mode) also has its stepdown fitted to the spindle's power, as auto mode does. Values you entered still win. Its parameters, such as the [[finishing-allowance|finishing allowance]], are set as well.

The pass's [[feeds-level|feeds level]] still applies: a gentler level lowers the stepdown and stepover; the speed and feed stay. Changing the operation's tool removes the copy.

## Preset changed

The copy keeps cutting with the values it was applied with. When the preset is saved again in the Library, the tab shows **Preset changed**; **Update** applies the new values. A preset that was removed shows **Preset removed**; the copy stays until you remove it.

## Save as preset

**Save as preset…** saves the shown pass's values in use, the level's scaling included, with its parameters. Choose what it is for: the exact tool or any tool of this type and size, the material's name or only its class, and this machine. Saving under the name of one of your presets for the same pass type replaces it, and passes that use it show **Preset changed**.

## Unreadable presets

A preset file in the Library that does not load is left out of the list; the tab counts them. Open the Library folder to fix or remove the file.
