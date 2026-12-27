---
title: Split parts
section: Design
aliases: split, pieces, joints, split part, split to fit, detach
---

Split parts cuts a part too large for the stock or the machine into pieces that are joined after cutting.

## In DFYOM

**Split part…** in the part inspector (or the part menu) adds a first level at half the stock's height. You keep designing the whole part, the **source**; every piece is a part of its own that follows it. The preview pulls the pieces apart in Top and Front, so you see each one with its blank.

A piece is read-only: its operations come from the source or are made by the split. **Edit the split** goes back to the source. **Detach** turns a piece into a plain part you can edit; the split no longer changes it (Undo brings it back).

## Lines and levels

- A **line** ([[split-line|split line]]) is a vertical cut across the part, at an X or a Y. The pieces sit side by side and are joined edge to edge. A line can also follow an open shape of the part (**Add curved line**, **Line along shape**), edited in the [[shape-editor|Shape Editor]].
- A **level** ([[split-level|split level]]) is a horizontal cut at a Z below the stock top. The layers are cut from separate boards and glued on top of each other: 80 mm of height from two 40 mm boards is one level at −40 mm.

Drag a line in Top or a level in Front, or type its value. Keep lines clear of holes and pockets: a finding under the field says when a cut runs too close to a feature or leaves a thin [[glue-face|glue face]].

## Joints on lines

How pieces meet at a line:

- **Butt**: flat faces glued together ([[butt-joint|butt joint]]). Simple, but it relies on the glue alone.
- **Puzzle** and **dovetail**: a key on one piece and a matching socket on the other, so the pieces lock in plane ([[puzzle-joint|puzzle joint]]).
- **Finger**: interlocking fingers along the whole line ([[finger-joint|finger joint]]), with [[t-bone|T-bones]] for the outline tool's radius.
- **Half lap**: each piece keeps half the thickness over an overlap ([[half-lap-joint|half-lap joint]]); the upper piece is cut from its bottom, which needs a flip.

The read-out under the joint says how many keys or fingers fit and the largest tool their corners allow; a key's [[key-neck|neck]] is its weakest point.

## Clearance

The clearance is the gap cut on the socket side only; the key keeps its drawn size. Too little and the pieces will not go together; too much and they rattle. Most hobby routers need 0.1–0.3 mm; DFYOM uses 0.15 mm unless you set it. It depends on your machine's accuracy, the tool and the material, so measure it with a test fit.

## Test fit

**Test fit…** adds a small two-piece [[test-fit-coupon|coupon]] with the same key as a new part, at the split's clearance or at three clearances side by side. Cut it on scrap, try which fits best, then set that clearance here.

## Dowels on levels

Levels are joined by a glued butt joint or by dowels ([[dowel-joint|dowel joint]]). DFYOM spreads the holes over each glue face, clear of features; each hole is 0.2 mm larger than the dowel and is drilled from its glue face, so the upper piece is drilled from its bottom (a flip).

- **Dowel Ø**: 6 or 8 mm are common; 3–10 mm work.
- **Hole depth**: in each piece; unless set 2.5 × Ø + 1 mm (16 mm for a 6 mm dowel), so a dowel 5 × Ø long has 1 mm of glue room at each end.
- **Positions**: each hole's X and Y; **Place dowels again** spreads new ones.

## Blanks

Each piece is cut from its own blank: the piece's size plus the **blank margin** on every side, room for holding it and for the outline cut. The default is 9 mm (0.35″): the outline's slot and a frame for its tabs. Keep it at least the slot's width plus 2 mm.

With **Use library stocks** each piece is cut from the smallest Library [[stock]] of the part's material class that holds it (a thicker board is faced down); off, each piece gets a block of its own. A piece chip's menu picks the blank for that piece. **Split to fit…** chooses a Library stock and sets the fewest levels, then lines, so every piece fits it and the machine's [[travel]].

## Pieces

The chips under the preview number the pieces, grouped by blank. Each piece gets its own plans, setups and program; Plan and Run treat it as any other part.
