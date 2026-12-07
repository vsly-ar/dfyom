---
title: Peck drilling
section: Terms
aliases: peck, chip break, canned cycle
---

Peck drilling drills a hole in steps, pulling the drill out between them to clear the chips.

A chip-break cycle backs the drill off only a little between steps, which breaks the chip without leaving the hole. Many controllers have these as canned cycles (G83, G73); GRBL does not.

## In DFYOM

A drilling's cycle is **Simple**, **Peck** or **Chip break**: see [[pass-strategy#drilling-cycle]]. For GRBL every peck is written out as moves.

Typical: peck when the hole is deeper than 3 × its diameter; peck depth 1 × the diameter.
