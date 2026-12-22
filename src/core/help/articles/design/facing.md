---
title: Facing
section: Design
aliases: face milling, surfacing the stock, facing operation, facing region
---

A facing flattens the stock top to an even height before the other cuts.

## In DFYOM

A facing cuts a face of the stock down by its **Depth** in rows with a flat end mill or a surfacing bit. Its floor becomes the face later pockets and drillings start from (their [[face-target|On]]). Plan cuts it first in its tool run.

## Depth

How much the facing takes off: enough to clean up saw marks, warp and the skin of the sheet; more removes material for nothing. With a [[reference-model|reference model]] the Depth field offers the depth down to the reference's highest point.

Typical: 0.3–1 mm on sheet goods and plastic, 1–3 mm on a rough sawn board.

## Sloped floor

**Floor** Sloped faces the stock to an inclined plane, parallel to a plane of the part: at depth 0 the facing cuts the plane itself (its bevel), on the ordinary top setup, stepping down the slope; at a negative depth the face stays flat up to where the slope starts; a **Slope finish** pass smooths it. See [[pocket#sloped-floor|Pocket › Sloped floor]].

## Region

**Whole face** faces the whole stock face. **Band** faces a strip from one stock edge (**From edge**), as wide as **Width**: "22 mm from the front edge". **Shape** faces inside a rectangle, circle or shape, placed like a pocket's shape.

A side of the region on the stock edge is open: the rows run off the stock. A side inside the face is a boundary: the tool stays inside and leaves a step as high as the depth, with inside corners rounded by the tool radius.
