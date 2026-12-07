---
title: Cutting presets
section: Library
aliases: preset, presets, recommended presets, cutting preset, recommended preset
---

A cutting preset is a named set of feeds and speeds for one tool: [[spindle-speed|spindle speed]], [[feed-rate|feed rate]], [[plunge-rate|plunge rate]] and, optionally, [[stepdown]] and [[stepover]]. A preset may be for one [[material-class|material class]].

## In DFYOM

A plan picks the tool's preset for its stock's class, else one for any material; without a preset it uses the feeds calculator. Each preset shows its [[chip-load|chip load]], worked out from the feed, the speed and the tool's [[flute-count|flutes]]: a quick check that the numbers make sense. The labels are short (Speed, Feed, Plunge); each has an (i).

## Recommended

A preset ticked **Recommended** follows the feeds calculator for this tool and material, for no particular machine; it changes when the tool changes. In a plan its values are adapted down to the plan's machine (its rigidity, max rates and spindle). Typing another value unticks it. It needs a material class and valid tool sizes.

## Starting values

Tick **Recommended** for a first preset: the calculator's values for your tool and material are a better start than numbers from a chart. To check typed values, compare the chip load with the ranges in [[chip-load]]; a chip load far below them [[rubbing|rubs]] and burns, and a narrow cut thins the chip further ([[chip-thinning|chip thinning]]).

## Pass presets

A plan can also save one pass's values, scaled to any tool of the type, as a pass preset in the Library and apply it in another operation: see [[plan-presets]].
