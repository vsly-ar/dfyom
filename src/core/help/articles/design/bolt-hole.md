---
title: Bolt hole
section: Design
aliases: hole feature, screw hole, fastener hole
---

A bolt hole is a hole sized from its screw: simple, counterbored or countersunk.

## In DFYOM

Pick the screw size and the hole type, and DFYOM fills the diameter and the head's sizes from its [[fastener-table|fastener table]] (ISO metric, M1.6 to M12). The feature makes its own operations, a [[drilling]] or a round pocket for the hole and [[pocket|pockets]] or a [[chamfer]] for the head, so you edit the screw size instead of each operation. The hole sits on a [[face-target|face]] at its centre.

## Hole types

- **Simple**: a plain hole.
- **[[counterbore|Counterbore]]**: a flat-bottomed wider recess so a socket head cap screw sits flush or below the face.
- **[[countersink|Countersink]]**: a cone so a flat head screw sits flush.
- **[[recessed-countersink|Recessed countersink]]**: a countersink at the floor of a flat recess, for a screw head below the face of a thick part.
- **[[hex-nut-recess|Hex nut recess]]**: a hexagonal pocket that holds a nut from turning (a nut trap).

The **bottom** of a simple hole is **Through** (past the stock bottom, a [[through-hole|through hole]]), **Flat** (an end mill's flat floor) or **Drill point** (the cone a twist drill leaves). A [[blind-hole|blind hole]] has a **depth**.

## Clearance or tap drill

A **[[clearance-hole|clearance hole]]** lets the screw pass through; its [[fit-class|fit class]] says how loosely. A **[[tap-drill|tap drill]]** hole is smaller, and a tap cuts the thread into it afterwards; it is always a simple hole.

| Screw | Tap drill | Close | Normal | Loose |
| ----- | --------- | ----- | ------ | ----- |
| M3    | 2.5 mm    | 3.2   | 3.4    | 3.6   |
| M4    | 3.3 mm    | 4.3   | 4.5    | 4.8   |
| M5    | 4.2 mm    | 5.3   | 5.5    | 5.8   |
| M6    | 5.0 mm    | 6.4   | 6.6    | 7.0   |

## Sizes from the fastener table

With a size chosen, the diameter and head sizes come from the table (clearance ISO 273, socket heads ISO 4762, counterbores DIN 974-1, countersunk heads ISO 10642, nuts ISO 4032); a line under the fields names the standards. A value you type stays yours and is marked as custom. **Custom** as the size keeps all your own sizes.

| Screw | Counterbore Ø × depth | Countersink Ø | Hex nut (across flats × height) |
| ----- | --------------------- | ------------- | ------------------------------- |
| M3    | 6.5 × 3 mm            | 6.7 mm        | 5.5 × 2.4 mm                    |
| M4    | 8 × 4 mm              | 9.0 mm        | 7 × 3.2 mm                      |
| M5    | 10 × 5 mm             | 11.2 mm       | 8 × 4.7 mm                      |
| M6    | 11 × 6 mm             | 13.4 mm       | 10 × 5.2 mm                     |

## Slotted holes

A **[[slotted-hole|slotted]]** hole is long, so the part can be adjusted before the screw is tightened. The **slot length** is the travel between the slot's end centres; **overall** is the slot end to end (slot length plus diameter); **rotation** turns it. It is cut as round pockets, and a countersink follows its outline.

## Hex nut recess

The recess is the nut's width [[across-flats|across flats]] plus a little clearance, and its height deep. An end mill leaves round inside corners, so the hexagon's corners get a relief, and a smaller corner tool may cut only the corners the main tool cannot reach (Plan's roughing pass). The **corner radius** is the largest radius that corner tool may have.

## Tools

Each owned operation has its own tool field. A [[stepped-countersink|stepped countersink]] can use the drill's end mill, so no tool change is needed; with its own end mill the plan changes tools between the bore and the countersink.

## Defaults

The closed **Defaults** group holds the values used when sizes are filled from the table: the **[[head-sink|head sink]]**, how far the head sits below the face (0–0.5 mm), and a stepped countersink's stepdown.
