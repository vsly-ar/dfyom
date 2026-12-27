---
title: Design mode
section: Design
aliases: design, part design
---

Design mode makes the part: its stock, the shapes it is cut along and the operations and features that cut it.

## Parts and stock

A project holds one or more [[part|parts]]. Each part is cut from its own [[stock-setup|stock]], a block from the Library or one entered for the part alone. The part's [[tolerance|general tolerance]] applies to every size without one of its own.

## Operations and features

An **[[operation]]** is one cutting action: a [[facing]], a [[pocket]], a [[drilling]], a [[profile]], a [[chamfer]], a [[line-operation|line]] or a laser [[mark]]. A **[[feature]]** is a named design element that makes its own operations from a few sizes: a [[bolt-hole|bolt hole]], a [[pattern]] (with [[pattern-presets|presets]] for heatsinks), an [[engraved-pattern|engraved pattern]], a [[text]], a [[layer-joint|layer joint]] or [[clones]].

Every operation and feature sits on a [[face-target|face]] and names the tool it needs ([[tool-choice|tool choice]]). Profiles leave [[tabs]] so the part stays held; pockets leave [[island|islands]] standing; holes use a [[fit-class|fit class]], a [[counterbore]] or a [[countersink]].

## Navigator and inspector

The [[design-navigator|operation list]] on the left holds the operations in the order they are cut. The inspector on the right edits what is selected. Every field has an (i): hover it for a short tip, **More ›** opens its article here, and `F1` on a focused field does the same.

## Notes

An operation or a feature can carry a note, shown under its name: why a tool was chosen, what to watch while cutting. The pencil opens its text. In Plan, setups, plan operations and [[plan-passes|passes]] have notes of their own, and a plan operation shows the note from Design above its own. An assistant can write notes too.

The text is Markdown: `**bold**`, `*italic*`, lists with `-`, tables. Links are shown with their address and never opened; pictures are not loaded. A note changes nothing that is cut, and goes with its item when that is removed.

## The part in the 3D view

**Finished** and **In process** at the top left of the 3D view choose the part it draws:

- **Finished** always draws the finished part.
- **In process** follows the selection: the part once the selected operation or feature is cut, with everything before it in the design order cut too. A feature counts as one step with all its operations, a clone as its [[clones]]. Later operations are not drawn; select one in the list to go on to it. Faces still raw have the stock's colour. With nothing or a stock face selected it is the finished part.

While you pick a surface, a depth or an edge for an item, the view draws the part as it is before that item, whichever is chosen: what it is picked from may be cut away later.

## Selecting several

Shift-click or Cmd-click (Ctrl-click) rows to select several operations or features. The inspector then lists them and offers what applies to all of them: switch off, remove, make clones. An action that cannot apply to one of them says why in its (i).

## Shapes and drawings

[[shapes|Shapes]] are the outlines operations cut; the [[shape-editor|Shape Editor]] edits them segment by segment. [[import|Import]] brings shapes from DXF and SVG drawings and parts from STEP models.

## Reference and split

A [[reference-model|reference model]] shows a 3D model beside the part; [[reference-tools|reference tools]] read its levels, sections and holes into shapes and operations. [[split-parts|Split parts]] cuts a part too large for the stock or the machine into pieces that are joined after cutting.
