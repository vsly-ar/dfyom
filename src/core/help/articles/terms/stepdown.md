---
title: Stepdown
section: Terms
aliases: DOC, depth of cut, step-down, ap
---

The stepdown (depth of cut, DOC, ap) is how deep the tool cuts in one pass along Z. A cut deeper than the stepdown is made in several levels.

## In DFYOM

A cutting preset may set it; empty uses the feeds calculator's stepdown for the tool, material and [[machine-rigidity|rigidity]]. Plans never cut deeper per pass than the stepdown or the [[flute-length|flute length]].

## Typical values

Up to about one [[tool-diameter|diameter]] in wood and sheet goods for a slot (less on a light machine), 0.1–0.25 × diameter in aluminium: about 1–3 mm with a 6 mm end mill. A shallower stepdown with a faster feed is often quicker and kinder to the machine than one deep pass. See also [[stepover]].
