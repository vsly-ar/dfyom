---
title: Surface finish
section: Design
aliases: circular graining, decorative face, dial finish, finish operation, brushed finish, brushing, straight graining
---

A surface finish gives a flat face a look and leaves the face where it is. Its look is perlage or brushed.

## Finish

- **Perlage**: overlapping round spots, cut 0.02 to 0.05 mm deep with an end mill, as on a watch movement.
- **Brushed**: a straight grain, from a wire brush dragged over the face with the spindle off. **Angle** is the direction of the grain, from the face's X axis.

## In DFYOM

**Add › Surface finish** puts one on the selected face, or on the top. **On** is a stock face or the flat floor of a facing or a pocket. A finish has no depth, nothing can start on it, and depths measured from its face stay as they are.

## Area

**Whole face** covers the face up to its edges. **Shape** covers one [[shapes|shape]] on it: a rectangle, a circle, a shape of the part, or one from a drawing. The spots that cross the shape's edge are cut up to it. On a floor with walls the tool keeps clear of them, and of the clamps, so a narrow rim there stays plain.

## In Plan

The finish has one pass. Perlage's is [[decorative-finishes#perlee|Perlée]], with a flat end mill the plan already uses. It comes after the setup's other cuts, so no chip scratches it, and before the cut that frees the part. **Spot** swirls each spot or [[decorative-finishes#touch-spots|touches]] it down, waits and lifts. **Max depth**, **Spot Ø**, **Pitch** and **Angle** are set there too.

## Brushing

The pass **Brushing** needs an [[library-tool#brush|end brush]] in the library. It drags the brush in straight rows, half its diameter apart (**Spacing**), all one way: then the light falls on the whole face alike. **Zigzag** is quicker and leaves stripes. It takes nothing off, so every size stays.

The brush goes down beside the part, never onto it. Past the far edge it runs on until the bent bristles have let go: there they spring straight and flick off the edge. Where there is no room, at a clamp, a pocket wall or a shape inside the face, it eases on and off over 10 mm and the grain fades. It keeps clear of walls and clamps by its radius and the reach of the bent bristles, so a wide rim stays plain on a pocket's floor.

Touch off by hand: spindle off, a sheet of paper on the face, down until the bristle tips drag on it. Never on a tool setter or a touch plate: bristles bend before the plate moves.

**Wear eye protection.** A wire brush loses bristles, also when it does not turn.

## Press

**Press** is how far the bristles are pushed onto the face: 10 % of their free length, at least 1 mm. Allowed is 0.5 mm to 25 %; more leaves wire bent.

**Force** is an estimate for the whole brush, worked out from its wire and never measured. Its range is wide, because a wire whose tip catches pushes about eight times as hard as one that slides. Over 250 N DFYOM warns: a light machine may lose steps on Z, the shank may slip in the collet or the part may move. More press hardly raises it; thinner wire and longer bristles lower it much.

## Test strip

**Test strip** brushes only a few rows of up to 50 mm, each pressed harder than the one before: 1 mm, the default, half as much again, and the most. Run it on scrap, stop when Z or the part gives way, and enter the press of the row you like. Then turn it off.

## Spindle

The spindle stays off for the brush: the program stops it before the brush moves, or asks you to when it is switched by hand. **Spindle** **On** turns the brush, up to its **Max speed** from the library, and leaves arcs instead of a grain. The grain in the simulation is a picture; the stock does not change.

## What the spots look like

The simulation shows full discs. The end of a flat end mill is ground hollow, so on the machine a swirled spot is a set of rings and arcs and a touched one a single ring. How they look depends on the tool's end, how square the spindle stands to the table and the metal: cut one in scrap first, with the face [[facing|faced]] by the same setup.

## Checks

- A facing that lowers the face, or a pocket that takes all of it, takes the finish with it: put the finish on the new floor.
- A shape that lies wholly outside the face finishes nothing.
