---
title: Workholding in Plan
section: Plan
aliases: clamps, setup workholding, arrange clamps, keep-out
---

A setup's workholding lists what holds the stock: clamps, a vise, screws, blocks, the board under it and tape, vacuum or glue.

The plan keeps every cut out of the items, lifts the links over them and checks every move against them; a collision is an error that blocks the setup's export. Without items nothing is checked, and the setup says so.

## Adding items

**Add** offers the kinds:

| Item                                        | Use                                                  |
| ------------------------------------------- | ---------------------------------------------------- |
| [[toe-clamp\|Toe clamp]]                    | A strap clamp over a stock edge                      |
| [[vise\|Vise]]                              | Jaws on two opposite stock sides                     |
| Screw                                       | A screw through the waste into the spoilboard        |
| Block                                       | Stops, fixture blocks and anything else, as a box    |
| [[spoilboard\|Spoilboard]] or fixture plate | What the stock sits on; a spoilboard may be cut into |
| Tape, vacuum, glue                          | Holds the bottom face: [[surface-hold]]              |

A setup has at most one vise, one board and one tape, vacuum or glue hold.

## Arrange automatically

Places four toe clamps, two on each of two opposite edges, in the waste and clear of the setup's toolpaths. It replaces the toe clamps and keeps the other items. It needs the toolpaths first, and it refuses when the clamps do not fit or a vise holds the stock.

## Copy from another setup

**Copy from…** replaces this setup's items with another setup's, at the same edges and positions.

## Measured from

How an open item's position fields read: **X/Y from** the stock corner (front-left of the up face) or the work zero, **Heights from** the stock top or the stock bottom. It changes only how the fields read and are entered, not where the item is. Use the reference you measure from on the machine, for example the stock bottom with a caliper.

## Item fields

Each kind has its own fields: a toe clamp its edge, position along it, width, grip onto the stock, reach past the edge and top; a vise the closing axis, jaw length and thickness and how far the stock stands above the jaws; a screw its centre, head diameter and top; a block its left-front corner, size and top. Changing a block's length or width keeps that corner in place; of a turned block it is the corner of the box around it. Toe clamps can also be dragged along their edge in the view, or moved with the arrow keys.

Typical: toe clamp 30 mm wide, grip 10 mm, reach 50 mm, top 25 mm; stock 5 mm above the vise jaws.

## Surface hold

Tape, vacuum or glue hold the bottom face, so pieces cut free stay put: the setup then has no loose-piece warnings. Without one, a through cut without [[tabs]] that frees a piece nothing holds is a warning. A screw inside the piece, or clamps on the edges it runs off, also count as holding it.

## Bed bolts

A screw can sit on a hole of the machine's [[bed-holes|bed hole pattern]] instead of a typed centre: its position, head and top then come from the bed. Holes are labelled by column from the left (A, B, …) and row from the front (1, 2, …). The stock must be [[stock-placement|placed]] on the machine for the bolt to land at the right spot on the stock.

## Library devices

A device from the [[library-workholding|workholding in the Library]] is added as the setup's own item: edit it here without changing the Library. **Update from library** takes the Library's current version.

## Margin and clearance

The margin is kept clear around and above every item. The [[safe-height|clearance height]] follows the workholding: at least the highest item plus the margin. A clearance you set lower than that is an error.

Typical: margin 2 mm.
