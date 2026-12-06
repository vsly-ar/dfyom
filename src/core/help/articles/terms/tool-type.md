---
title: Tool type
section: Terms
aliases: cutter type, flat end mill, ball end mill, ball nose, bull nose, end mill
---

The tool type is the shape of the cutter's end. It decides which sizes the tool has, which operations it can make and how toolpaths and feeds treat it.

| Type                  | End                       | Used for                                    |
| --------------------- | ------------------------- | ------------------------------------------- |
| Flat end mill         | square, flat bottom       | profiles, pockets, slots, facing            |
| Bull nose end mill    | flat with rounded corners | pockets with a fillet at the floor          |
| Ball end mill         | a half ball               | 3D surfaces, round-bottom grooves           |
| Drill                 | a cone ([[point-angle]])  | holes of the drill's size                   |
| Chamfer mill (V-bit)  | a cone of a [[v-angle]]   | chamfers, engraving, V-carving              |
| Tapered ball end mill | a small ball on a cone    | fine 3D carving ([[tapered-ball-end-mill]]) |

## In DFYOM

Picking a type shows its sizes: a [[corner-radius|corner radius]] for a bull nose, a point angle for a drill, an included angle for a chamfer mill. A V-bit is entered as a chamfer mill: a 90° V-bit is a 90° chamfer mill. Every type has a [[tool-diameter|diameter]], a [[flute-length|flute length]] and a [[flute-count|flute count]].
