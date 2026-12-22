---
title: Faces
section: Design
aliases: face target, pick on, u v axes, face frame, face, face axes, plane, user plane, 3+2, tilted plane
---

Every operation and feature sits on a face of the part: the stock top, a floor or a side.

## In DFYOM

Select a face in the view (double-click a floor, or Alt+click it) and Add puts new operations on it. Depths are measured down from that face, into the material; positions are measured on it.

## On

**On** is the face an operation starts from: a stock face or an earlier operation's floor or tab top, grouped by the direction it faces. Choose it from the list, or press the pick button (Alt+P) and click the face in the view. Only earlier operations' faces are offered, so the design order stays readable from top to bottom.

## Face axes u and v

Each face has its own axes: u to the right and v away from you, seen from outside the face. On the top face they are X and Y; on a side or the bottom the labels read u and v. Positions start at the face's front-left corner.

## Anchor

The anchor is the point of the shape's bounding box the position fields give: a corner, an edge's middle or the centre. Changing it re-anchors without moving the shape. It is fixed while a position is a formula.

## Planes

A **plane** is a stock face tilted about one of its edges by an angle (more than 0°, less than 90°), the far side going into the stock: a bevel or a sloped face. Add it from Add › Plane (or on a selected face), then choose its face, the edge it **falls toward** (the opposite edge, its hinge, stays on the face) and the angle. A facing (the whole plane, a bevel from the hinge), a pocket, a drilling, a bolt hole or a profile can stand on it; positions are on the plane, u and v as on its face, depths square to the plane. A through hole or profile goes down to where the far side of the stock is deepest under it; a through profile on a plane has no tabs. A chamfer (a countersink too) bevels a round edge on it; face the plane first when the edge starts on the plane itself. In the viewport a plane is drawn through the part, from its hinge; a plane a sloped floor uses is drawn through that slope instead (the selected one's, else the first), its heavier line where the slope starts. The selected plane shows its angle and an arrow down the way it falls. Click its outline to select it (the outline is picked before the faces in front of it).

Plan cuts a plane's operations in a **tilted setup** of their own: the stock laid on a sine vise, an angle plate or a wedge so the plane faces the spindle, the work zero set again on the tilted stock (3+2 machining on a 3-axis machine).

## Construction surfaces

A face that a later operation cuts away is a [[construction-surface|construction surface]]: it is gone from the finished part, but operations on it still measure from its level, like a datum plane.

## Already cut

**Already cut** marks an operation or feature as done on the real stock, as the row menu's mark does, so Plan and Run leave it out until a new blank. See [[resume-from-line#cut-marks|cut marks]].
