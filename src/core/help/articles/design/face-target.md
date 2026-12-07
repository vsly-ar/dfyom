---
title: Faces
section: Design
aliases: face target, pick on, u v axes, face frame, face, face axes
---

Every operation and feature sits on a face of the part: the stock top, a floor or a side.

## In DFYOM

Select a face in the view (Alt+click for a floor) and Add puts new operations on it. Depths are measured down from that face, into the material; positions are measured on it.

## On

**On** is the face an operation starts from: a stock face or an earlier operation's floor or tab top, grouped by the direction it faces. Choose it from the list, or press the pick button (Alt+P) and click the face in the view. Only earlier operations' faces are offered, so the design order stays readable from top to bottom.

## Face axes u and v

Each face has its own axes: u to the right and v away from you, seen from outside the face. On the top face they are X and Y; on a side or the bottom the labels read u and v. Positions start at the face's front-left corner.

## Anchor

The anchor is the point of the shape's bounding box the position fields give: a corner, an edge's middle or the centre. Changing it re-anchors without moving the shape. It is fixed while a position is a formula.

## Construction surfaces

A face that a later operation cuts away is a [[construction-surface|construction surface]]: it is gone from the finished part, but operations on it still measure from its level, like a datum plane.

## Already cut

**Already cut** marks an operation or feature as done on the real stock, as the row menu's mark does, so Plan and Run leave it out until a new blank. See [[resume-from-line#cut-marks|cut marks]].
