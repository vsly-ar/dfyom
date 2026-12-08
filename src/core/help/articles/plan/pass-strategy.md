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

On a facing, **Zigzag** cuts in both directions and **One way** cuts in one direction and returns above the stock. **Rows along** sets the axis the rows run along, X or Y.

Typical: zigzag, stepover 0.75 × the tool diameter.

## Overshoot

How far a facing's cut edge runs past each side of the stock, so the edges come out clean.

Typical: 1 mm.

**Clip to work area** keeps the facing inside the machine's work area on X, Y or both, 0.5 mm in from the ends of the travel. On a setup not placed on the machine the work area is taken centred on the stock; a plate wider than the work area starts at its left (front) edge, where the work zero goes, so set the zero within 0.5 mm of the travel's end. A plate wider than the work area is faced where the tool reaches; Findings name the strip left uncut. A facing longer than the travel is an error: the export refuses it until the overshoot fits or the facing is clipped.

## Entry

How the tool gets down into the material at each level: a **helix** (spiral down), a **ramp** (slope down along the path) or a straight **plunge**. A pocket tries the helix first and falls back to a ramp, then a plunge, where there is no room. See [[ramp-entry]].

Typical: helix Ø 0.8 × the tool diameter; ramp angle 3° (0.5–30°).

## Finishing allowance

The material the clearing leaves on the walls for the walls pass to take in one light cut. See [[finishing-allowance]].

Typical: 0.2 mm; 0.5 mm in softwood and hardwood.

## Finish stepdown

The depth of each level of the walls pass. By default one level the full depth, at most the tool's [[flute-length|flute length]] (and at most 2 × the diameter in wood).

Typical: the full depth of the pocket.

## Clearing strategy

How a pocket's clearing (and its roughing) takes the material out. **Offset** cuts rings that follow the walls, starting with a full-width slot. **Adaptive** enters by a helix, then cuts passes that keep the tool's engagement at the stepover (no slot, no overloaded corners), then a loop round the walls. Between passes and down to the next level the tool stays down, just over the floor, in the area already cut; it lifts only where the way round would be long. A part too narrow for the tool to turn in, or with corners too sharp for the loop, keeps the rings. The floor pass and rest machining after a roughing tool keep the rings.

A profile's slot can be cleared the same way when it is wider than the tool, and so can a profile's roughing: adaptive clears the slot, leaving the allowance on the wall, then the profile's own pass finishes the wall. With tabs, adaptive stops at the top of the tabs and the profile's passes cut below it. A slot narrower than about twice the tool keeps the profile's passes.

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
