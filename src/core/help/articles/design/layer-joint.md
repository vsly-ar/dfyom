---
title: Layer joint
section: Design
aliases: V ridge, glue registration, ridge and groove, glue flat
---

A layer joint cuts a V ridge on one layer and a matching groove on the next, so glued layers line up.

## In DFYOM

Boxes and frames are often built from layers cut out of separate boards and glued on each other. A layer joint makes the glue joint self-aligning: the ridge on top of one layer's wall drops into the groove under the next layer. Each layer is its own part, with its own joint feature; give both the same outline shape and the same profile values and they fit.

The feature makes ordinary operations: two step [[pocket|pockets]] and two [[chamfer|chamfers]] for a ridge, one V-groove [[line-operation|line]] for a groove. You edit them through the joint.

## Ridge and groove

- **Ridge**: a V standing on the wall top, cut on the face the outline is cut from. Two steps clear the wall top down to the ridge's base, then two bevels meet at its sharp apex.
- **Groove**: the V-groove that takes the ridge, cut with a [[v-angle|V-bit]] along the wall's centre line, on the opposite face of the next layer.

## Outline and inner wall

The **outline** is the pocket or profile whose shape is the wall's outer face, usually the part's cut-out [[profile]]. Every cut of the joint is an offset of that shape, so a ridge and a groove made from the same outline line up, whatever the inner walls do.

The **inner wall** is optional: the pocket or profile of the wall's inner face. Only the wall check reads it, to warn when the ridge does not fit on the wall.

## Profile

- **Width**: the ridge's base. With the angle it sets the ridge's height: at 90° the ridge is half as tall as it is wide (4 mm wide, 2 mm tall).
- **Angle**: the V's [[v-angle|included angle]]. The groove is cut with a V-bit of exactly this angle, so pick one you have; 90° is the usual.
- **Glue flat**: the flat between the outline and the ridge. The layers rest on it and the glue holds there; about 1 mm.
- **Clearance** (groove only): how much deeper the groove is than the ridge is tall, so the ridge never bottoms out and the layers meet on their glue flats. 0.1–0.3 mm; a V that is 0.2 mm deeper is 0.4 mm wider at the face at 90°.
