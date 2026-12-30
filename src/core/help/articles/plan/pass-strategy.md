---
title: Pass strategy
section: Plan
aliases: strategy, pass parameters, toolpath strategy
---

A pass's strategy is how its toolpath is laid out: direction, pattern, entry, allowances and depths.

## Cut direction

**Climb** or **Conventional**: which side of the tool meets the material first. See [[climb-milling]].

Typical: climb.

## Pattern and rows

On a facing, **Zigzag** cuts in both directions and **One way** cuts in one direction: each row comes down beside the stock where there is room, goes in at depth, runs off the far edge and returns just above the stock. A floor pass has its own **Pattern** for the last level; by default the clearing's. A new facing in metal whose face stays is finished with a One way floor pass, the levels above zigzag. **Rows along** sets the machine axis the rows run along, X or Y, whatever the setup's rotation; by default the axis the stock's length lies on.

Typical: zigzag, stepover 0.75 × the tool diameter.

## Overshoot

How far a facing's cut edge runs past each side of the stock, so the edges come out clean.

Typical: 1 mm.

**Clip to work area** keeps the facing inside the machine's work area on X, Y or both, 0.5 mm in from the ends of the travel. On a setup not placed on the machine the work area is taken centred on the stock; a plate wider than the work area starts at its left (front) edge, where the work zero goes, so set the zero within 0.5 mm of the travel's end. A plate wider than the work area is faced where the tool reaches; Findings name the strip left uncut. A facing longer than the travel is an error: the export refuses it until the overshoot fits or the facing is clipped.

## Entry

How the tool gets down into the material at each level: a **helix** (spiral down), a **ramp** (slope down along the path) or a straight **plunge**. A pocket tries the helix first and falls back to a ramp, then a plunge, where there is no room. See [[ramp-entry]].

Typical: helix Ø 0.8 × the tool diameter; ramp angle 3° (0.5–30°).

**Helix angle** gives the helix its own slope; empty, it follows the ramp angle. A shallower helix is gentler in a small bore, where the tool cuts all round.

## Finishing allowance

The material the clearing leaves on the walls for the walls pass to take in one light cut. See [[finishing-allowance]].

Typical: 0.2 mm; 0.5 mm in softwood and hardwood.

## Size adjustment

Changes the size the walls are cut at, after measuring: wanted minus measured. See [[fits|Fits and cut size]].

## Finish stepdown

The depth of each level of the walls pass. By default one level the full depth, at most the tool's [[flute-length|flute length]] (and at most 2 × the diameter in wood).

Typical: the full depth of the pocket.

## Walls direction and leads

The walls pass can run the other way from the clearing: its own **Cut direction**, empty to follow the clearing's. Conventional on the last light cut can leave a cleaner wall where the grain tears.

**Lead-in/out** is how it meets and leaves the wall. **Arc** comes in on a tangent arc from the cleared side, and falls back to a line, then none, where the arc does not fit. **Line** comes straight in along the wall's normal. **None** goes down on the wall itself. **Lead radius** sets the arc's radius; smaller arcs fit tighter corners.

Typical: arc, radius 0.5 × the tool diameter.

## Order

With separate regions in one pass (a pattern's cells, a shared roughing over several pockets): **By depth** cuts each level across all of them, then the next level. **By region** takes each region down to its floor before moving on, so the tool travels and lifts less, but it cuts beside walls that already stand free on their other side.

Where the walls between the regions are thick for their height (at least a quarter of the depth) and by region is clearly faster, the plan says so, with both times.

Typical: by depth; by region for many small pockets.

## Clearing strategy

How a pocket's clearing (and its roughing) takes the material out. **Offset** cuts rings that follow the walls, starting with a full-width slot. **Adaptive** enters by a helix (a pocket open at the stock's edge or into the waste round a part: from outside, by a plunge in the air or a ramp in the waste), then cuts passes that keep the tool's engagement at the stepover (no slot, no overloaded corners), then a loop round the walls. Between passes and down to the next level the tool stays down, just over the floor, in the area already cut; it lifts only where the way round would be long. A part too narrow for the tool to turn in, or with corners too sharp for the loop, keeps the rings. The floor pass and rest machining after a roughing tool keep the rings.

A profile's slot can be cleared the same way when it is wider than the tool, and so can a profile's roughing: adaptive clears the slot, leaving the allowance on the wall, then the profile's own pass finishes the wall. With tabs, adaptive stops at the top of the tabs and the profile's passes cut below it. A slot narrower than about twice the tool keeps the profile's passes. A through outside profile's roughing set to adaptive widens its slot into the waste to about 2.2 × the tool so adaptive can turn; it keeps clear of the clamps, the part's other features and the alignment holes, and stops at the stock's edge. Where a clamp leaves too little room it keeps the profile's passes and says which clamp. The wider slot removes more material, so it takes longer than the profile's passes: choose it for an even load on the tool, not for speed.

Typical: offset. Adaptive in metal, with a stepover of about 0.1 × the tool diameter.

## Both ways

With adaptive clearing: where a pass ends with material still beside it, the next pass turns round there and cuts back at half the stepover instead of linking back over cut ground. The way back cuts [[climb-milling|conventional]], which is why it takes half the load. In narrow channels and round islands the toolpath gets shorter by about a fifth. Off, every pass cuts in the cut direction.

Typical: off (climb only). On after a clean test cut, in aluminium and plastics.

## Ring corner radius

The rounding of the clearing rings' corners, so the tool does not stop and turn sharply. The finishing ring keeps the true corners.

Typical: 0.25 × the tool diameter.

## Drilling cycle

**Simple** drills in one move. **Peck** retracts out of the hole every peck depth to clear the chips; **Chip break** backs off a little instead. A flat end mill cuts a hole as a helical bore. GRBL has no drilling cycles, so the program writes each peck out. See [[peck-drilling]].

Typical: peck when the hole is deeper than 3 × its diameter; peck depth 1 × the diameter; chip-break retract 0.5 mm.

## Breakthrough and cut depth

A through cut goes this far below the stock bottom, so no skin is left. The cut depth is the thickness plus the [[breakthrough]]; the two fields follow each other.

Typical: 0.5 mm.

## Spring pass

A repeat of the finishing ring at its last level with the same feeds. It takes off what the tool's bending left the first time.

Typical: off; on for walls that must be exact. See [[spring-pass]].

## Floor allowance

The material the clearing leaves on the floor for a floor pass. Only with a floor pass.

Typical: 0.2 mm.

## Finish pattern

A facing's last level is finished in **Lines** (its rows) or in a pattern over the whole face, cut down to its size with a flat or bull nose end mill. The clearing leaves the **Floor allowance** for it. **Stepover** is the distance between rows or rings, at most 90 % of the flat end's diameter.

- **Crosshatch**: two sets of crossing rows. The angles are measured from the machine's X axis and must be 15° apart.
- **Rings**: circles about one centre, from the inside out. **Centre X** and **Centre Y** move it from the middle of the face, also past its edge. A small eye stays visible at the centre; it is on size.
- **Outline rings**: round in the middle, changing ring by ring into the outline of the face. **Morph** says how long they stay round: 1 changes evenly, higher stays round for longer. In a U or a C, where no point sees the whole outline, they follow the outer shape and one more ring runs along the edge.

At an open edge the tool runs past it. At a wall, a clamp or another part the pattern stops, and one contour along it cuts the rest to size: it stays visible as a frame, one tool wide. Under a clamp nothing is cut; a check says how much stays.

The floor of a blind, flat pocket takes the same patterns; **Offset** is its own rings. The contour runs along the pocket's wall and round its islands. In a pocket Crosshatch always cuts both ways, with the pocket's own tool.

On a facing, **Floor tool** finishes with another end mill than the one that clears. Where a larger one does not reach, in corners and narrow places, the clearing cuts to size, without the pattern.

The sheen depends on the machine's tram, the tool's end grind and the material, and the simulation cannot show it. Cut a test piece.

Typical: stepover 40 % of the tool diameter, 45° and 135°, floor allowance 0.05 mm.

## Tip offset

A V-bit's point has no surface speed: it scrapes rather than cuts. A chamfer's tip offset runs the point this far below the bevel, in air the earlier cuts left (the pocket or hole below, the slot of a profile), and moves the path out by the same amount × tan(half the angle), so the side of the cone cuts the same bevel.

The offset used is never deeper than the air, and keeps the point 0.2 mm above a pocket's or hole's floor (halfway to it where there is less than 0.4 mm): a floor, a tab or the board's bottom under the edge, the cutting edge's length, the edge's corners, a narrow place across the air, the profile's slot, a bottom chamfer's tabs and the walls around make it smaller, down to 0. The field shows the default as used; the feeds calculation shows the offset used (o), why (limit), and the smallest diameter in contact (Dmin) with its surface speed. Plunged countersinks, Lines and witness marks cut with the point and have none.

Typical: 0.5 mm (default) · 0.2–1 mm.
