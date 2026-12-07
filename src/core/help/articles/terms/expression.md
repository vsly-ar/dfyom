---
title: Expression
section: Terms
aliases: expressions, quantity, formula, quantity input
---

An expression is a value entered as arithmetic over numbers, units and named values, such as `D/2 ±0.01` or `tool.diameter`.

## In DFYOM

Every size field takes a quantity: a number with an optional unit and [[tolerance]]. Type `1/16"`, `25.4 mm`, `3 + 0.5` or a reference to another value; the field keeps what you typed and, while you type, a line under it shows how it is read: `= 1.588 mm`, or `= 3 mm (from pocket1.floor.z)` for a reference. A value in another unit or from an expression shows its result in muted text beside it.

An error shows on leaving the field or on Enter, with the place underlined, never mid-word. `↑` and `↓` step a plain number but not an expression.
