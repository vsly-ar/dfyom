---
title: Feeds and speeds
section: Plan
aliases: speeds and feeds, feeds calculator, feed lock
sources:
  - General Machining Guidelines (facts cited; our own words) | Harvey Tool | vendor data, no licence stated | https://www.harveytool.com/resources/general-machining-guidelines
  - Speeds & Feeds, Miniature End Mills, Square, Stub & Standard, 2 Flutes (series 139xx, 502xx) (facts cited; our own words) | Harvey Tool | vendor data, no licence stated | https://harveyperformance.widen.net/content/pnhfzhydtu/pdf/SF_13900.pdf
  - Start With The Right Speeds And Feeds, Table I Unit Horsepower (facts cited; our own words) | Modern Machine Shop | no licence stated | https://www.mmsonline.com/articles/start-with-the-right-speeds-and-feeds
  - 2 Flute Solid Carbide CNC Spiral Ball Nose Router Bits, speed chart (facts cited; our own words) | Amana Tool | vendor data, no licence stated | https://www.amanatool.com/pub/media/productattachments/Spiral-Ball-Nose-Speed-Chart-v6.pdf
  - 2 & 4 Flute Solid Carbide Spiral Ball Nose for Plastics, speed chart (facts cited; our own words) | Amana Tool | vendor data, no licence stated | https://www.amanatool.com/pub/media/productattachments/Spiral-Ball-Nose-for-Plastics-Speed_Chart-v7.pdf
  - Drill Feeds and Speeds (facts cited; our own words) | Viking Drill & Tool | vendor data, no licence stated | http://www.vikingdrill.com/viking-Drill-FeedandSpeed.php
  - Cutting Data Recommendations, Soft Wood, catalog p. 114, series 52-200/57-200 (facts cited; our own words) | LMT Onsrud | vendor data, no licence stated | https://onsrud.com/images/Soft%20Wood.pdf
  - Cutting Data Recommendations, Hard Wood, catalog p. 115, series 52-200/57-200 (facts cited; our own words) | LMT Onsrud | vendor data, no licence stated | https://onsrud.com/images/Hard%20Wood.pdf
  - Cutting Data Recommendations, MDF, catalog p. 116, series 52-200/57-200 (facts cited; our own words) | LMT Onsrud | vendor data, no licence stated | https://onsrud.com/images/MDF.pdf
  - Cutting Data Recommendations, Soft Plywood, catalog p. 117, series 52-200/57-200 (facts cited; our own words) | LMT Onsrud | vendor data, no licence stated | https://onsrud.com/images/Soft%20Plywood.pdf
  - Cutting Data Recommendations, Hard Plywood, catalog p. 118, series 52-200 (facts cited; our own words) | LMT Onsrud | vendor data, no licence stated | https://onsrud.com/images/Hard%20Plywood.pdf
  - Cutting Data Recommendations, Soft Plastic, catalog p. 120, series 52-200B/BL (facts cited; our own words) | LMT Onsrud | vendor data, no licence stated | https://onsrud.com/images/Soft%20Plastic.pdf
  - Cutting Data Recommendations, Hard Plastic, catalog p. 121, series 52-200B/BL (facts cited; our own words) | LMT Onsrud | vendor data, no licence stated | https://onsrud.com/images/Hard%20Plastic.pdf
---

Feeds and speeds are how fast the tool turns and moves: [[spindle-speed|spindle speed]], [[feed-rate|feed rate]], [[plunge-rate|plunge rate]], [[stepdown]] and [[stepover]].

## Where a value comes from

Each field takes the first of these that has a value:

1. A value you entered.
2. The calculator, when the operation is in auto mode.
3. The tool's [[cutting-presets|cutting preset]]: the one for the stock's [[material-class|material class]], else one for any material.
4. The strategy's default (stepdown and stepover only).

A field reads **Recommended** when it follows the preset or the calculator, and **Entered** when you typed it, with the recommended value beside it and **Use …** to go back to it.

## Locks

A lock holds one value and makes the others follow it: lock the spindle speed and the feed is worked out for that speed. Spindle speed, feed rate and stepdown can be locked; stepover only on a facing; a drilling's spindle speed and feed too. Plunge rate and the stepover of pockets and profiles have no lock. Typing a value never locks it.

A lock is not offered when the value cannot lead: it is invalid, outside the spindle range, above the machine's feed limit, too deep for the tool's length, a stepover wider than the tool, or more than the spindle's power allows. A stored lock that no longer works is shown inactive with **Unlock**.

## Adapted to the machine

A recommended value is lowered when the plan's [[plan-mode#machine|machine]] cannot run it, in this order:

1. **Spindle range**: a speed outside it is clamped and the feed scaled with it, so the [[chip-load|chip load]] stays.
2. **X/Y max feed**: a feed above it is capped and the spindle speed lowered with it.
3. **Z max feed**: caps the plunge rate.
4. **Power**: the stepdown is reduced, then the feed, until the cut fits the [[spindle-power|spindle power]].
5. The results are rounded down.

The field says what changed, for example "Adapted for 3020: feed 1402 → 1100 mm/min (X/Y max feed)".

## Chip load

The chip load is the thickness each cutting edge takes per turn: feed ÷ (spindle speed × [[flute-count|flutes]]). DFYOM works it out from the fields and shows it ("Chip load 0.05 mm per tooth"). Too thin a chip rubs and heats the tool; too thick a chip breaks it. See [[chip-load]] and [[chip-thinning]].

Typical: 0.05–0.25 mm per tooth in wood with Ø 3–12 mm end mills; 0.01–0.05 mm in aluminium.

## Spindle speed

The turns per minute of the spindle. For wood and plastic the calculator starts from a router's usual speed; for metals, and for every drill, it works the speed out from the [[surface-speed|surface speed]] and the tool diameter.

Typical: 18,000 rpm on a wood router; lower for large tools and for metals.

## Feed rate

How fast the tool moves sideways while cutting: spindle speed × flutes × chip load. Ramps run at the feed rate; straight plunges and drilling run at the plunge rate.

Typical: 800–3,000 mm/min with a Ø 3–6 mm end mill on a hobby router.

## Plunge rate

How fast the tool moves straight down into the material. A plunge cuts with the tool's end, which clears chips badly, so it is slower than the feed.

Typical: a third to a half of the feed rate.

## Stepdown and stepover

[[stepdown|Stepdown]] is the depth of each level; [[stepover|stepover]] the sideways step between neighbouring passes. Both come from the preset, the calculator or the strategy's default, and the calculator scales the stepdown by the machine's [[machine-rigidity|rigidity]].

Typical: stepdown 0.25–0.5 × the tool diameter in wood on a hobby router; stepover 0.4 × the diameter in pockets, 0.75 × on facings.

## Typical values by material

The calculator's chip load per tooth for flat end mills, by tool diameter. The machine's rigidity picks the point in each range: a light extrusion router takes the low end, a rigid mill the high end.

| Material     | up to Ø 3    | up to Ø 6      | up to Ø 12    | up to Ø 25   |
| ------------ | ------------ | -------------- | ------------- | ------------ |
| Softwood     | 0.08–0.13 mm | 0.13–0.18 mm   | 0.18–0.23 mm  | 0.23–0.28 mm |
| Hardwood     | 0.05–0.10 mm | 0.08–0.13 mm   | 0.13–0.18 mm  | 0.18–0.23 mm |
| MDF, plywood | 0.08–0.13 mm | 0.13–0.18 mm   | 0.15–0.20 mm  | 0.20–0.25 mm |
| Plastic      | 0.05–0.10 mm | 0.05–0.10 mm   | 0.08–0.13 mm  | 0.15–0.20 mm |
| Aluminium    | –            | 0.013–0.025 mm | 0.025–0.05 mm | 0.05–0.10 mm |

Wood and plastic rows assume a router spindle at 18,000 rpm. Aluminium runs at a surface speed of 150–300 m/min. Small tools in metal have no data, so the calculator gives no value there.

A drill feeds by the turn: 1–2 % of its diameter in wood and plastic, 0.8–1.5 % in metal, at the low end of the speed for the material. These are careful values; the ones for wood are estimates. In a hole deeper than 4 diameters the drill turns half as fast and feeds half as much per turn, because chips and heat leave it badly; an operation takes the values of its deepest hole. Try a hole in scrap first and enter your own when the chips allow more.

## Feeds level

The [[feeds-level|feeds level]] scales a cutting pass's cut on top of the machine's [[machine-rigidity|rigidity]]: Conservative, Semi-conservative, Normal or Slightly aggressive. A pass takes the machine's default unless it has its own.

- In auto mode the calculator works at the level: stepdown and stepover follow it, and Slightly aggressive also moves the chip load up its range.
- With a preset, the level only lowers the preset's stepdown and stepover; its speed and feeds stay.
- An entered or locked value always wins.
- A level never thins the chip: where a narrower or shallower cut would at the same feed (a preset's feed, the machine's feed limit, a bull-nose corner), the pass keeps the normal stepover, or all of Normal's values, and **Why** says so.

The level's (i) charts each level's stepdown, stepover and time for the pass; the gauge beside it is the spindle load. Finishing passes follow their cutting pass's level.

**Cut load** is the same scale as a slider, 25–120 %: the levels are its stops (Conservative 60 %, Semi-conservative 80 %, Normal 100 %, Slightly aggressive 120 %), and a load between them scales the cut in between (the level shows the nearest, tagged Custom). Below 60 % the stepdown and stepover keep falling and the chip load moves down its range too, to the tool data's lowest chip at 25 %, never into rubbing: the way to start a first cut gently and step up. An adaptive pass in a metal starts at 50 % until you save a proven preset. Choosing a level returns the slider to its stop.

An adaptive pass (Strategy › Adaptive) is fed for its bounded engagement: the feed is raised so the thinnest-engaged chip still equals the slot's chip (chip thinning), the stepdown is deeper at the same cutting force as a slot (equal force), and each move's feed follows the engagement measured along it, up to 1.5 × and the machine's limit. Its helix entry, and any part the pass clears by offset rings instead, run at the slot's values. **Why** lists these.

## Optimal load

An adaptive pass shows its **Optimal load** under the cut load: the stepover it holds everywhere (a_e), the angle φ the tool's edge stays in the material over each turn, and the factor its feed is raised by for chip thinning. Its (i) draws both: the tool over the crescent it cuts, and the chip along the engaged angle against a slot's chip at the same chip load. The drawing's **Engagement** overlay shows where the generated pass actually holds that angle.

## Feed by engagement

Facing, pockets and profiles cleared by offset feed each stretch of a cut by how much of the tool is in the material. Where a pass cuts less than it was rated for (the light side of a ring, a return through a narrow slot, a row past the stock edge), the chip gets thinner, so the feed rises until the chip is the rated one again: at most 1.5 × and never past the machine's limit. A full-width slot keeps its feed. A profile's finishing pass slows where it cuts more than its allowance, in inside corners. The engagement is measured on the stock as this operation cuts it (earlier operations are not subtracted, so the rise is never more than the real cut allows). An entered or locked feed is left as entered. The Feeds tab shows **Feed by engagement** when it applies: the limit at first, and once the toolpath is generated the factors it really uses (inside corners, which feed slower, included) and the share of the cut length fed faster; the time and the program follow.

## Air trimmed

A facing's or pocket's offset clearing is checked against the stock as the earlier operations of the plan leave it (earlier setups, tilted ones and operations already cut included). Where a stretch of a pass would cut only air (with at least 1 mm beside the tool and 0.5 mm below its tip), it is crossed as a fast link at the same depth: one straight move where that is in the air too, else along the pass. Nothing retracts, the final stock is the same, and the toolpath is changed only if it gets faster. The Feeds tab shows **Air trimmed** with the time saved. It keeps the workholding margin from every clamp, vise or screw of the setup. Adaptive clearing, finishing passes, ball-nose tools, side setups and stock a through cut freed are left as they are; so is an operation whose feed rate is entered or locked.

## Optimize

**Optimize**, under a pocket's time, searches quicker values: the other clearing strategy, a ramp as entry, other stepovers and, on a slope, more and shallower levels. Each try is a generated toolpath, timed with its roughing and its slope finish and checked as the plan is. One that adds a warning or that the export would refuse is left out. The result reads as time now → time found; **Apply** sets the values as one undo step and generates, **Discard** drops them. Nothing changes before Apply.

- Values you entered stay, and so does a proven preset's pair: then only the entry is tried.
- **Cancel** keeps the best found so far. A change of the plan ends the search and takes its result away.
- The times are the planner's estimate, not measured on the machine.

## Finishing passes

A walls [[plan-passes|pass]] takes its own spindle speed and feed; a floor pass also its own plunge rate and stepover. A finishing pass has no preset, auto mode or locks of its own: it starts from the operation's values. When its spindle speed differs, the program sets the new speed before that pass.

## The calculation

In auto mode the calculator:

1. Takes the chip load range for the material and the tool diameter and picks a point in it by the machine's rigidity.
2. Takes the spindle speed (a router's speed for wood and plastic, the surface speed for metals) within the spindle range.
3. Works out the feed: speed × flutes × chip load.
4. Sets the stepdown from the tool diameter scaled by the rigidity.
5. Checks the power the cut needs ([[material-removal-rate|removal rate]] × the material's unit power) against the power available at that speed (about 80 % of the rated power, less below the spindle's top speed).
6. [[feeds-and-speeds#adapted-to-the-machine|Adapts]] the result to the machine.
