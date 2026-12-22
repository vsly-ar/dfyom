---
title: Operation list
section: Design
aliases: navigator, design order, operation list, part menu
---

The operation list in the navigator holds a part's operations and features in the order they are cut.

## In DFYOM

The navigator on the left starts with the part row: the part's name (select it to edit the part) and its [[stock-setup|stock]] read-out (click it to change the stock). Under it is the **Operations** list; **Add** puts a new operation or feature on the selected [[face-target|face]], or on the stock top.

## Rows

Each row is an [[operation]], or a [[feature]] with its own operations nested under it (a [[bolt-hole|bolt hole]]'s drilling and counterbore, the instances of [[clones]]). Click a row to select it: the 3D view and the inspector follow. A row shows a warning badge with the count of its [[dfm|DFM]] findings, and an error marker where the part's evaluation failed.

## Design order

The list's order is the design order: later operations cut into what earlier ones left. Drag a row by its grip, or press Alt+↑ / Alt+↓, to move it. A move that would put an operation before what it builds on (a chamfer before its edge, a pocket on a floor that is not cut yet) is refused, and the reason is shown. Plan may still cut in another order per setup.

## Sides

A part with operations on more than one side lists them under **Top**, **Bottom** and so on, then its [[face-target#planes|planes]]. Click a side's header to fold it (or press ← and → on it). A row moves among the rows of its own side.

## Row menu

Right-click a row or press Shift+F10 on it for its actions: Chamfer, Make Clones…, Disable, Mark as already cut and Remove. Removing shows an Undo toast instead of a confirmation. Shift-click and Cmd-click (Ctrl-click) select several rows ([[design-mode#selecting-several|selecting several]]).

## Disabling

**Disable** keeps an operation or feature in the list but leaves it out of the 3D model, the checks, Plan and export. Its row shows **Off**. What builds on it is off too, until you enable it again ([[disabled]]).

## Already cut

**Mark as already cut** says the stock no longer has that material: it was cut by a program, by hand, or was missing when the stock arrived. Plans keep it as removed and export nothing for it. A run that finishes an operation marks it with the date; if you edit it afterwards the row shows **Changed** and plans cut only the difference. The part menu's **Clear cut marks** starts again on a new blank. See [[already-cut|Already cut]].

## Planes

A part with [[face-target#planes|planes]] lists them under the operations. The eye in the list's header shows or hides them all in the 3D view; the arrow before its title folds the list.

## Parts

The part menu after the name switches between the project's parts, adds a part (New part…) and removes one. Pieces of a [[split-parts|split part]] are listed under their source; a piece's list is read-only. The **Imports** group under the list holds the drawings and models linked to the part ([[import]]).
