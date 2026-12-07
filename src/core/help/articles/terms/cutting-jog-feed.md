---
title: Cutting jog feed
section: Terms
aliases: jog feed while cutting, spindle-on jog feed
---

The cutting jog feed is the slower jog feed used while the spindle turns, for light cutting by hand with the jog pad.

## In DFYOM

While the controller reports the spindle turning, the [[jog]] pad and the jog keys use the **Cutting jog feed** instead of the jog feed: the same slider, relabelled. It is remembered per Library machine. It also applies when another sender started the spindle, since DFYOM goes by the reported speed. Z still jogs no faster than its [[max-rate|max rate]].

Use it to face a spot, deburr an edge or clean a corner with the [[run-spindle|spindle on]].

## Typical values

600 mm/min by default. A fast jog into stock, such as 2000 mm/min, breaks small bits.
