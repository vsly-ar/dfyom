---
title: Project variables
section: Design
aliases: variable, variables, parameter, parameters, named value, wall thickness
---

A project variable is a named value, such as `wall = 3 mm`, that formulas in Design use; change it once and every field that uses it follows.

## In DFYOM

The **Variables** group in the navigator lists the project's variables: name, value and how many fields use it. **+** adds one; a click on a row edits its name and value.

Type the name in any Design or Shape Editor field: `wall`, `wall * 2`, `lid_gap + 0.1 mm`. While you type a name, the field offers the variables.

## Values

A value is a plain number (`4`), a length (`3 mm`), an angle (`15°`), or a formula over other variables (`wall / 10`). A plain number counts as typed into the field: 3 in a millimetre part's length is 3 mm, in a count it is 3. A variable cannot use a surface (`pocket1.floor.z`) or a tool size.

A tolerance on a variable carries into the formulas that use it, but the size is cut at its nominal. To cut a fit at the middle of its limits, write the limits in the field ([[fits]]).

## Change, rename, delete

- **Change**: every pocket, hole, shape and feature using it is updated in one step; one Undo takes it all back. A value that breaks a field (a pocket deeper than the stock) is refused and names that field.
- **Rename**: every formula is rewritten to the new name. Plans stay up to date.
- **Delete**: only when no field uses it; the row's menu names the users.

## Names

A letter, then letters, digits or `_`, up to 32. Not a unit (`mm`, `in`, `W`) and not `stock`, `tool` or `machine`. Names are unique ignoring case.

## In Plan

A plan keeps the variables of its design copy. Changing a variable makes plans that use it out of date, like any design change; parts already cut keep their marks. Feeds, speeds and passes in Plan take no variables.
