# Proposal: side entry and stepping up (open sides, steady engagement)

Status: accepted (2026-12-20, hardening [DF985](hardening.md#intake-user-feedback-goes-here), user TG #1123; SEQ1–SEQ3 taken as recommended, the user had not answered TG #1127; **SE-a** ([notes](#se-a-implementation-notes)), **SE-b** ([notes](#se-b-implementation-notes)) and **SE-c** ([notes](#se-c-implementation-notes)) built 2026-12-20, its low returns (DF1030) the same day; **SE-d** ([notes](#se-d-implementation-notes)) built 2026-12-20 for the stock's edge, its pass ends measured and not built, open pockets with room for adaptive ([DF1065](#wide-open-pockets-df1065)) 2026-12-22; **SE-e** ([notes](#se-e-implementation-notes)) built 2026-12-20 where the waste leads to the air and beside earlier cuts, the ramp in the waste measured and not built; slices **SE-a** to **SE-g**) · Stage: 2 ([next.md](next.md)) · Takes in: [DF932](hardening.md#intake-user-feedback-goes-here) (offset rings of an open pocket enter inside), [DF934](hardening.md#intake-user-feedback-goes-here) (air at cutting feed) · Builds on: [sloped-floor.md § Roughing](../modes/sloped-floor.md#roughing-stepped-levels), [plan-v0.3.md § Open sides](../modes/plan-v0.3.md#open-sides-df61), [proposal-adaptive-clearing.md](proposal-adaptive-clearing.md) (equal force, AC2b), [proposal-stock-and-part.md § PF7](proposal-stock-and-part.md#implementation-pf7) and [DF931](proposal-stock-and-part.md#open-at-the-stock-edge-df931), [safe-links.md](../modes/safe-links.md)

The user, after cutting the 40_clamp in 6063 on a 3020: "roughing of the slope was good, esp. the last 2-3 steps since it entered from the side, instead from the top. It was a joy seeing good and steady tool engagement and properly sized chips. Wanna see more tool engagement like this (and enters from the side) where the stock allows. I'd even like to start this particular pocket from the bottom side and step up through the pocket."

**In short.** The cut the user liked is an accident of two rules, not a strategy. Make it one: cut a narrow open strip by passes from its open side inward, at a bounded load, at every level. On this slope that is about 160 s of clearing in place of 360 s, with no ramp in the metal. Stepping up saves nothing by itself: at the same cutting force it takes as long as stepping down or longer, and at full height in one pass it loads this tool up to 3.6 times its rating. What stepping up is good for is **finer steps** on the slope after the levels, which the finish then has less to remove from.

## What was measured

The user's plan (a copy), Bottom setup, operation **Slope**: a 70 mm long 45° floor, closed at both ends and at its top, open at the front stock edge; Ø6.22 one-flute end mill (20 mm flutes, 21 mm stickout), 6063, machine class hobby, 700 W. Regenerated with the app's own code and swept move by move over a 0.1 mm height map of the stock (0.25 mm steps): the engagement is the arc of the tool's rim in material. Times are the planner model's ([motion-time.ts](../../src/core/toolpath/motion-time.ts), the machine's accelerations).

The clearing takes 447 s in four levels 1.7 mm apart:

| Level (Z) | Strip of stock it cuts | How it enters                                       | Engagement, median | Depth per pass | Removal rate, median | Time       |
| --------- | ---------------------- | --------------------------------------------------- | ------------------ | -------------- | -------------------- | ---------- |
| −2.1      | 5.6 mm wide            | a helix in the strip, then 6 ring laps, each ramped | 132° (to 178°)     | 0.28 mm        | 381 mm³/min          | 144 + 46 s |
| −3.8      | 3.9 mm                 | a ramp in the strip from the level above, 6 laps    | 84° (to 118°)      | 0.28 mm        | 319 mm³/min          | 131 + 43 s |
| −5.5      | 2.2 mm                 | **from the front, past the stock edge**, one pass   | **70°**, steady    | **1.7 mm**     | **759 mm³/min**      | 31 s       |
| −7.2      | 0.5 mm                 | from the front, one pass                            | 28°                | 1.7 mm         | 165 mm³/min          | 29 s       |

The second figure of a time is the walls pass round the level. About a third of the rings' length on the first two levels cuts nothing.

## What the code does today

| Clearing      | Entry                                                                                                                                                                                                                          | From an open side?                                                                                                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Offset rings  | [`region-pocket.ts`](../../src/core/toolpath/region-pocket.ts) `leafMap`: a helix, ramp or plunge at the **innermost** ring, rings outward. Later levels ramp down inside what the level above cleared (DF241)                 | No (DF932). The open region only lets the rings run past the edge. Slots as wide as the tool do enter at an open end (`cutSlots`)                                                                                                  |
| Adaptive      | Closed: helix, spiral out. Open: `openPad` ([`region-open-entry.ts`](../../src/core/toolpath/region-open-entry.ts)), a plunge past the stock edge, or a ramp in the waste; the air and the truth's cleared area seed the level | Yes (PF7, DF931), when the request passes `entryFrom`; round workholding and in a partly cleared region since [DF933](proposal-adaptive-clearing.md#workholding-and-open-recuts-df933). Not with a rest, **nor on a sloped floor** |
| Sloped levels | [`requests/slope.ts`](../../src/core/toolpath/requests/slope.ts) `slopeRoughRequest`: each level is a region pocket of its own, never with `entryFrom`. Open sides are read at the stock's edge only, not at a part frame      | Only by accident, below                                                                                                                                                                                                            |
| Facing        | [`facing.ts`](../../src/core/toolpath/facing.ts) `enterRow`: a plunge where the tool's disc is clear of the stock, else a 3° ramp along the row                                                                                | Yes where a row starts past the edge. A row ending just inside the edge ramps, though the air is a few mm away (this plan's Facing 2)                                                                                              |
| Profile       | [`region-profile.ts`](../../src/core/toolpath/region-profile.ts): a ramp along the ring, or a plunge; adaptive profiles a helix in the slot; the finishing pass leads in from roughed air                                      | No                                                                                                                                                                                                                                 |

**Why the last levels entered from the side and the first did not:**

1. The clearing is set to Adaptive, but every level falls back to offset rings with reason `narrow`: adaptive needs a tool-centre region that holds a circle of the tool's own radius (`ADAPTIVE_NARROW`), and the widest strip here leaves 2.3 mm. The rings run at the slot values, so each 1.7 mm level becomes six laps of 0.28 mm. Passing `entryFrom` does not help: tried on all four levels, the same fallback and the same times.
2. On the first two levels the tool fits between the slope's step and the reach band, so the ring generator runs, and it enters at the deepest point of its region, over the stock.
3. On the last two the strip is too narrow for that, so DF903 widens the region past the edge. An earlier operation (Facing 2) makes the plan read the real stock (`slopeTruth`), and the part of the level that still holds material, grown by the tool's reach, is then narrower than the tool (strips under about R less the allowance). `slopeRoughRequest` therefore leaves the **roughing out** and keeps only the walls pass, clipped to where it meets material (`keptRuns`). That run starts and ends in the air in front of the part.

So the good cut is a **finishing ring taking a whole roughing strip** at 1.7 mm deep and the finishing feed (202 mm/min, 38–71 mm/min round the ends), which was rated for a 0.2 mm skim. Two consequences:

- It depends on the operation before it. The same two levels generated without the stock read (a slope with nothing before it) take 266 s and 225 s by ring laps instead of 31 s and 29 s.
- Its force happens to be right: about 0.93 of the slot's rated mean force. Its chip is thin, about 0.012 mm against the rated 0.028 mm, near the 0.013 mm the calculator treats as the least for small tools. The user judged the chips good; the calculator would feed faster.

## Design

### Side passes: the new way to cut an open strip

For a level's region with at least one open side that is too narrow for adaptive:

- The passes are curves at constant distance from what must stand (the closed walls, the step's edge, islands), from the farthest that still touches material to the wall less its allowance. This is the family `region-facing.ts` already builds (the material outside, grown by R). Each is clipped to where the tool meets present material, plus a run-in and run-out.
- **Outermost first.** Every pass then cuts with air on its other side: no slot, no helix, and no thin web left standing at the open edge, which rings from the inside leave until their last lap.
- **Load.** The spacing is adaptive's optimal load, the feed and stepdown its equal-force rating ([F14](proposal-adaptive-clearing.md#stepdown-and-feed-the-equal-force-rule)). Inside corners at the pocket's ends are rounded and slowed as the walls pass does now (`engagedPieces`).
- **One way** (climb), with the return in the air in front of the part or through cleared area, as a link. Both ways follows adaptive's own option.
- **Entry and exit:** straight down in the clear, then into the cut along an arc. Straight moves into the corner peaked at about 120° in the sweep, so the arc is part of the slice, not a later polish.

An open region wide enough for adaptive takes side passes at adaptive's own load, with adaptive in the corners they leave, where that is shorter; otherwise adaptive entered from outside ([DF1065](#wide-open-pockets-df1065)). A pocket set to Offset gets the same order: that is DF932's answer.

### Where a side counts as open

Read per level from the stock at that moment, in this order of preference:

| Open to                                           | Entry                                                   | State today                                                                   |
| ------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------- |
| The stock's edge                                  | straight down in the air                                | built for adaptive; missing for slopes, rings and profiles                    |
| A region already cut to this level or below       | straight down in it, or a link along its floor          | the seed (`AdaptiveSeed`, `slopeTruth`) knows it; no generator enters from it |
| The waste round a part frame, where it may be cut | a ramp in the waste, outside the part, then in sideways | built for adaptive (PF7); missing for slopes and rings                        |
| None of these                                     | helix or ramp, as now                                   | a closed pocket always needs one entry from the top per level                 |

An earlier **level** of the same pocket never opens a side for the next one down: it leaves a floor there, not air. Only an earlier operation that went as deep, or an order that cuts the deep part first, does.

### Stepping up the slope

Stepping up means cutting the low end first: the strip by the open edge down to its floor, then the next strip uphill, and so on to the top. The slope's section is the same triangle either way, so the metal removed is the same; only its slicing changes. Simulated on this slope with straight one-way passes at a 0.56 mm load, the walls pass left out:

| Order                                                   | Depth per pass | Clearing time | Mean force against the rating | Peak tooth force (estimate) |
| ------------------------------------------------------- | -------------- | ------------- | ----------------------------- | --------------------------- |
| Today, its rings and the last two levels                | 0.28 / 1.7 mm  | 358 s¹        | 0.6–0.9                       | 11–33 N                     |
| **A.** Side entry, levels down                          | 1.7 mm         | **162 s**     | 0.9                           | 64 N                        |
| **B.** Step up, each strip in 1.7 mm depths             | 1.7 mm         | 170 s         | 0.9                           | 64 N                        |
| **C.** Step up, full height, load cut to hold the force | up to 6.8 mm   | 214 s         | at most 1.0                   | not comparable²             |
| **D.** Step up, full height, same load                  | up to 6.8 mm   | 77 s          | **0.9–3.6**                   | up to **255 N**             |
| **E.** A, then two finer step-ups on every step         | 1.7 mm         | 224 s         | up to 0.9                     | 64 N                        |

¹ 447 s less the walls pass of the first two levels. A–E would add a walls pass over the three closed sides, about 90 s (estimate), so A is about 250 s against 447 s. ² At 5.1 mm the load is 0.08 mm, at 6.8 mm 0.05 mm: both past the calculator's chip-thinning limit of ×3, so the chip is 70 % and 50 % of the rated one.

What that says:

- **B equals A.** The same blocks in another order, plus a few vertical moves. It also rubs the fresh wall above each deeper pass a second time. No reason to build it here; on slopes in softer materials deep layers with fine steps up do pay ([OP4](proposal-optimal-paths.md#the-other-two-orders-op4)).
- **C is slower.** At equal mean force the removal rate is the same whatever the depth, while the passes multiply and each brings a return. Above 11.7 × the rated slot stepdown (here 3.5 mm, 0.56 D) the feed can no longer make up the thin chip, and the tool starts to rub.
- **D is the tempting one**, and the wrong one here. The flutes (20 mm) and the power (65 W of 298 W available at 15 600 rpm) allow it, so neither check would stop it. The load on the tool would: about 43 µm of bending of the tool alone at 255 N, against 11 µm at 64 N and 6 µm in the cut the user liked (estimates: a 5 mm solid carbide core, 21 mm out, the force at the tip; the machine's own give comes on top and is not known). A one-flute tool takes that as a blow once per turn. Deep contact is also what starts chatter on a light frame.
- **Low speed makes it worse.** The spindle's torque is about 0.18 Nm at any speed in the calculator's model, so the 298 W at 15 600 rpm are 118 W at 6200 rpm, and at the same feed the chip is 2.5 times thicker there. A side cut needs the speed kept up: the thinned feed (761 mm/min here) must never be reached by lowering the speed. Where a tool's max feed is below it, the load goes up and the chip thinning down, as adaptive already does for the machine's limit (`rctfInverse`).
- **E is where stepping up earns its place.** It leaves steps of 0.57 mm in place of 1.7 mm for 62 s more. The slope finish now takes the tall steps in six extra layers ([DF904](../modes/sloped-floor.md#taking-the-steps-df904)), about 25 s each (estimate from the program). Net gain perhaps 50–90 s (estimate), and a gentler V-bit cut. [DF983](hardening.md#intake-user-feedback-goes-here), in work, may remove some of those layers for free: measure again after it.

This matches how 3D roughing is usually done: deep levels down first, then smaller **step-ups** on what they left.

**Full-height step-up must not be used** when any of these holds:

- the strip is taller than the equal-force stepdown at the load used (the chip-thinning limit included), or than the flutes less 0.5 mm. A shank wider than the cutter rubs any wall above the flutes, and this tool's is (6.35 on 6.22 mm);
- the low side is not open to air: a closed low end needs a full-depth entry from the top;
- the pocket's low end or what stands beside it is a thin wall, or the waste in front of it holds the part;
- the tool is long for its diameter (the calculator's [long-stickout derate](../architecture/feeds-speeds.md#long-stickout-hardening-df877-df884) applies first, and lowers the limit).

It stays sensible for shallow slopes, where the whole height fits in one rated pass: there it is the same cut as A with fewer levels.

## Safety

- **Beside standing stock.** Coming straight down past the edge, the tool passes a full-height side. Today's program does this at rapid with its edge **0.3 mm** from the nominal stock side (X 74.3, Y −3.41, to Z −3.3), and `openPad` aims for 0.02 D plus the allowance. A stock 0.3 mm oversize or set slightly askew turns that into a rapid plunge into metal. The material check does not see it: it reads the height under the tool, 1 mm inside its radius, not the gap beside it. Rule: a rapid below the top of material within `TRAVEL_MARGIN` (1 mm) sideways is not allowed; the tool goes down 1 mm clear, or at the plunge feed.
- **Links and returns** in front of the part stay at the level only where the tool's whole path is past the edge by that margin or over area cut to the level; else they lift ([safe-links.md](../modes/safe-links.md)).
- **Workholding.** A side entry reaches about a tool diameter and 1 mm past the edge, farther than the reach band. A side whose entry or return meets a keep-out, with its margin, is not open: try the next side, then enter from the top. Without a workholding model the header's "Tool reaches past stock" line carries the new reach (here about 7.2 mm in front, 6.6 mm today).
- **Tabs and skin.** The waste is open only above what holds the part (`openFaceOf`, `holdZ`), as now. A region an earlier through cut freed is never entered: its piece may have moved.
- **Other parts'** frames on a shared stock stay closed (`keptFromOthers`).
- **Checks that must hold,** on the exported program: no gouge into the slope plus its leave; no rapid into or beside material; no fed move meeting material above the flutes; engagement within the limit except the named corner allowance; every level's plunge in clear air; each cut within the depth its feeds were rated for. The last one is new, and would have caught today's walls pass doing the roughing.

## Decisions

| #    | Decision                                                                                                                                                                                            | Why                                                                                                                         |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| SED1 | Side entry is automatic wherever a side is open; no new switch. Entry (Helix, Ramp, Plunge) stays, for closed regions                                                                               | It is safer and faster in every case measured; nobody should have to ask for it                                             |
| SED2 | Narrow open strips are cut by side passes, outermost first; wide ones by adaptive, or by side passes at its load with adaptive in the corners they leave where that is shorter (DF1065, 2026-12-22) | Adaptive cannot turn in a strip under 2 D; its proofs stay untouched. With room, no pass may exceed the load adaptive holds |
| SED3 | Roughing is never left to the walls pass. A strip wider than the walls' allowance gets side passes at roughing values                                                                               | Removes the dependence on the operation before                                                                              |
| SED4 | Levels go down by default; the step-up is the finer second stage (E), not a reversed order                                                                                                          | A and B are equal, C slower, D over the rating                                                                              |
| SED5 | The load is the calculator's adaptive rating, and follows the feeds levels and the load slider                                                                                                      | One source of cutting values. The rating's own test cut (AC3t) is still open, hence SEQ1                                    |

## Questions for the user

| #    | Question                                        | Options                                                                                                                                                                                                                                                                                                           | Recommended                                 |
| ---- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| SEQ1 | How hard should side passes cut at first?       | (a) the calculator's rating: many light passes, 0.56 mm wide at 761 mm/min, full chips; (b) like the cut you liked: up to 2.2 mm wide, 1.7 mm deep at about 200 mm/min, thin chips, known to work on your machine. Both remove about the same per minute; (a) has about twice the peak force per tooth (estimate) | (a), first cut at 60 % load                 |
| SEQ2 | Stepping up the slope from its low side         | (a) levels down, all from the side, then finer step-ups on the steps; (b) also an Order option, Step up, that cuts each strip at full height from the low end and is offered only where that stays within the tool's rating: on this slope it would refuse                                                        | (a); (b) later if shallow slopes ask for it |
| SEQ3 | How much room in front of an open side is free? | (a) assume it is free unless a clamp is modelled there, as now, and say the reach in Plan and the header; (b) ask for the free distance per setup                                                                                                                                                                 | (a)                                         |

## Slices

Each slice updates [sloped-floor.md](../modes/sloped-floor.md), [plan-v0.3.md](../modes/plan-v0.3.md) and the goldens it changes. "Changes gCode" names existing programs.

| Slice | Content                                                                                                                                                                                                                                                      | Tests                                                                                                                                                                                     | Changes gCode                                                                                                                                                                                                          |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SE-a  | **Built.** [DF987](hardening-log.md#intake-rows). Descents beside stock: the 1 mm sideways rule in the generators that enter past an edge, and in the material check                                                                                         | A rapid 0.3 mm beside a full-height side is reported, 1 mm is not; the clamp's two deep levels and DF931's pocket come down clear                                                         | Entries of open adaptive pockets and sloped levels; stock-edge pockets' low entries                                                                                                                                    |
| SE-b  | **Built.** Side passes as a generator of its own (region, walls, present material, load), headless, not wired                                                                                                                                                | Strip, strip with closed ends, L, island at the edge; seeded random strips: no gouge, everything reachable cut, engagement within the limit, first contact from the air                   | None                                                                                                                                                                                                                   |
| SE-c  | **Built.** Sloped levels open at the stock's edge use it at every level, with or without the stock read; roughing no longer left to the walls pass                                                                                                           | The clamp: no ramp or helix in metal, four side-entered levels, same slope left for the finish, the setup exports; levels alike with and without Facing 2; time recorded before and after | Sloped pockets and facings open at a side: all levels. Closed ones byte-equal                                                                                                                                          |
| SE-d  | Offset and narrow adaptive pockets open at the stock's edge (DF932), and pass ends trimmed where they cut under 0.01 mm³/mm (DF934). Built for the stock's edge; pass ends measured, not built ([notes](#se-d-implementation-notes))                         | PF7's test pocket with rings: no entry over the pocket; air at cutting feed before and after; DF931's oracles                                                                             | Open offset pockets (the enclosure's relief, ring pockets and notch among them); open adaptive ones by pass ends. Built: no golden changed (none of theirs is a flat pocket open at the stock's edge as SE-d takes it) |
| SE-e  | Open to the waste at a part frame, and to regions cut by earlier operations (read from the seed). Built where the pad lies in the air and beside earlier cuts ([notes](#se-e-implementation-notes))                                                          | Framed slope and ring pocket; a pocket beside a deeper one enters from it; tabs, skin, keep-outs and a freed piece each close the side                                                    | Framed pockets on rings; pockets next to deeper cuts                                                                                                                                                                   |
| SE-f  | **Built** as [OP4](proposal-optimal-paths.md#the-other-two-orders-op4). Finer step-ups on the slope's steps, sized so the finish needs no layers where that is shorter; after DF983                                                                          | Steps at most the set height; clearing and finish time together less than without, else not done; the clamp's layers before and after                                                     | Sloped floors with a slope pass whose steps now need layers                                                                                                                                                            |
| SE-g  | Facing rows that end within reach of the air start there (whole-face One way facings: [DF1003](../modes/plan-v0.1.md#one-way-rows-enter-beside-the-stock-df1003), built 2026-12-20); profiles and their adaptive slots within reach of an edge enter from it | Facing 2 of the clamp: no ramp where the air is in reach; an outline beside the stock edge; goldens reviewed one by one                                                                   | Region facings and outside profiles near an edge                                                                                                                                                                       |

Order: SE-a first (it also makes today's programs safer), then SE-b and SE-c, which give the user this cut on every level; a real cut of the clamp's slope before SE-d. SE-d to SE-g each stand alone. The sloped-floor, pocket and feeds code is being changed by DF981–DF983 now; SE-c starts from their result.

### SE-a implementation notes

Built 2026-12-20 as [safe-links.md § Beside the stock](../modes/safe-links.md#beside-the-stock-df987). Against the Safety section above: the rule runs over every generator's finished toolpath, not only the three kinds named, and always takes the plunge feed rather than moving the entry 1 mm out. `openPad`'s line stays 0.02 D + the allowance past the edge: its first level was already fed down from the retract plane, and deeper levels rapid only in the column that feed cleared. SE-b and SE-c may choose entries 1 mm clear to keep the rapid; the rule lets them.

### SE-b implementation notes

Built 2026-12-20: `generateSidePasses` ([side-passes.ts](../../src/core/toolpath/side-passes.ts)), wired by SE-c. It takes levels (Z, the material's top, the region, the material present), what is blocked, the tool and the cutting values, and returns a toolpath with a report per level.

How it fills in the sections above:

- **The curves** are the boundary of what stands, grown by the pass's distance and rounded inside to adaptive's minimum cutting radius. The distances are spread evenly, so the spacing is at most the load.
- **Corner passes.** At an even spacing the corners of the clamp's pocket read 96° to 125°. Where a corner would pass the allowance, the pass first takes a wider corner, then the same distance again with a tighter one, cutting in the corner alone. The wall's own corner is reached last.
- **Corner allowance:** 90°, adaptive's `LOOP_MAX_DEG`, with the feed lowered by the measured engagement, to the load's mean force ([DF1090](#force-in-the-corners-df1090)). At 65° the clamp takes 75 s longer; at 50° it cannot be cut this way.
- **Entry and exit.** The tool comes down with its edge 1 mm past the stock's, so SE-a's rule keeps the rapid there. The entry arc is the curve's own rounded corner; a strip without closed ends is entered along the pass. Cleared area is crossed by the shortest way out, and passes are joined in front of the part at the level, else over the retract height (SE-c: always over the retract height, [Returns](#se-c-implementation-notes)).
- **Held.** A stretch that would pass the allowance (a mouth the tool would slot, a channel behind an island) is not cut. It and what lies behind it are reported as `held` and stand for every level below, so no level cuts deeper than its feed is rated for. SE-c gives these to today's entry from the top.

Decided here, where the text above left it open:

| Question                                  | Decision                                                                                                                                                                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SEQ1's "first cut at 60 % load"           | The first pass of **every level** takes 60 % of the load (`FIRST_LOAD`): the stock's real edge is not known. Whether the user's first real cut also runs the whole operation at 60 % is a setting of the load slider, not of the generator |
| SEQ3                                      | Room in front is free unless `blocked` says otherwise; a blocked place is never entered, at any height                                                                                                                                     |
| Return in the air at the level            | At rapid: wholly 1 mm past the stock's edge. Replaced in SE-c: a return lifts, or runs low where proven clear ([SE-c notes](#se-c-implementation-notes))                                                                                   |
| A level deeper than the feed's stepdown   | Refused (`atMost`), not cut slower                                                                                                                                                                                                         |
| Both ways, waste and earlier cuts as open | Not built: one way only, and only the stock's edge is open (SE-e)                                                                                                                                                                          |

Measured on the clamp's slope, the geometry, tool, feeds and machine of the user's plan ([clamp-slope.ts](../../src/core/toolpath/testing/clamp-slope.ts)), both programs swept over the same 0.04 mm height field, times by the planner model:

| Measure                                               | Today                        | Side passes                                      |
| ----------------------------------------------------- | ---------------------------- | ------------------------------------------------ |
| Time                                                  | 449 s, with its walls passes | 225 s, without a walls pass                      |
| Engagement while cutting: mean, median, 95 %, largest | 81°, 90°, 137°, 154°         | 32°, 33°, 69°, 88° (the load is 35°)             |
| Ways down at feed                                     | 17, most in the metal        | 4, one per level, all in the air in front        |
| Fed with no metal under the tool                      | 383 mm                       | 271 mm                                           |
| Rapids                                                | 290 mm                       | 2400 mm (62 s), the returns in front of the part |

- The side passes leave the walls' 0.2 mm; today's program takes it in its walls passes. Those take 164 s today, two of them doing the roughing of the two deep levels. With the 90 s estimated above, the new total is about 315 s; with all 164 s, 388 s.
- 225 s is more than the 162 s simulated for A: the corner passes and the returns are the difference.
- Generating the four levels took about 5 s; since SE-c's first commit it takes 0.7 s (0.9 s cold) with the same passes and engagement: corners are tested first, straights sampled every 0.3 mm, and a pass's own cut is read from its pieces.

### SE-c implementation notes

Built 2026-12-20: `slopeRoughRequest` ([requests/slope.ts](../../src/core/toolpath/requests/slope.ts)) marks a level's input with `operation.side`; `generateSideClearing` ([side-clearing.ts](../../src/core/toolpath/side-clearing.ts)) cuts it by side passes, or by the rings as before. The walls' finishing ring follows in an input of its own, unchanged.

- **Which levels.** Open at the stock's edge, the pass set to Adaptive, the level too narrow for it (`ADAPTIVE_NARROW`, the generator's own test), a flat end mill. A framed part's waste stands unless the level's region covers it (opening into it: SE-e). Generated as before, byte-equal: closed levels, levels wide enough for adaptive (SED2), offset clearing and facings, tilted and tiled setups, other tools, and levels below the stock's bottom, whose returns would run at rapid in what the stock lies on.
- **Nothing counts as cut that stands.** A piece of a level is cut by the rings, whole, when anything of it is `held`, or when the rings would reach material the side passes do not: a neck the tool passes only without the walls' allowances (the walls pass would slot it), and, where no walls pass follows (a `rough` pass), a corner the side passes round more than the rings. Proven on a height field over the complete operation, walls pass included, against the same operation without side passes.
- **Workholding.** Every zone that reaches down to the level, with its margin, is never entered or crossed, in front of the part too; within 50 mm of one (`HOLDER_REACH`, DF1142) a return lifts to the clearance height, not the retract height. It then comes down, clear of every zone, at rapid to the retract height and is fed from there (DF1140), as without workholding. With **Advanced user** on, the room outside the stock that no zone comes near counts as free ([DF1157](../modes/safe-links.md#nothing-but-the-setup-df1157)): what this section says of a clamp nobody modelled holds with it off.
- **Returns.** The room in front of the part is never taken as free at depth: with no clamp modelled a clamp may still stand there (SEQ3 covers the entries, not travel). A return lifts to the retract height (the clearance height [near workholding](#returns-near-workholding-and-round-corners-df1142)), or runs low where that is proven clear ([Low returns](#low-returns-df1030)), and comes down at rapid only in a column a fed move of the operation cleared, to 0.5 mm above where it was; from there it is fed down and on to the next start, at most √(8 R · 0.05 mm) away (1.1 mm for Ø6.22), so the way over sweeps no more than a plunge at the start would but a sliver of 0.05 mm (`RETURN_SLIVER`). Anywhere else the tool is fed straight down from the height it travelled at. A pass starts as close past the edge as the other entries from there (`openPad`: 0.02 D + the allowance), no longer 1 mm out: its column is fed first, and SE-a's rule lets a later rapid use it.
- **Reach.** The entries count in "Tool reaches past stock" in the header and in Plan (`toolpathOverreach` takes every move below the stock's top).
- **Walls.** When side passes cut every piece of a level whole, the walls' ring after them (`afterSide`) cuts only its runs whose tool reaches what stands, grown by R, the allowance and 0.2 D for the passes' corners (`SideClearingResult.keep`, used as `finishKeep`): not along the open side, which they cut. A piece the rings cut keeps the whole ring.

Decided here: the slice's "all levels" is read with SED2 and SED5. Forced on every open level, side passes were slower where adaptive has no rating or has room (walnut, Ø6 mm, the whole clearing with its walls):

| Pocket                                   | As before | Side passes on every level  |
| ---------------------------------------- | --------- | --------------------------- |
| 40 × 10 mm strip at 45°, offset clearing | 86 s      | 185 s                       |
| 60 × 30 mm at 20°, offset clearing       | 156 s     | 680 s, a minute to generate |

So a sloped pocket set to **Offset** still enters from above on its upper levels; SE-d decides what its side passes cut at. Built as it is, the same part gives:

| Pocket, adaptive clearing, walls included                                     | Before | Now   |
| ----------------------------------------------------------------------------- | ------ | ----- |
| 40 × 10 mm strip at 45°                                                       | 112 s  | 84 s  |
| 30 × 10 mm strip at 55°                                                       | 108 s  | 79 s  |
| 80 × 15 mm at 30°, its rounded corners on the stock's edge: back to the rings | 49 s   | 51 s  |
| 50 × 14 mm at 35°, the same                                                   | 106 s  | 108 s |
| 14 × 8 mm at 30°, a mouth the tool would slot: back to the rings              | 6 s    | 7 s   |

The last three are slower because the level is two inputs, each with its own way in and out.

On the real part, whole setups as exported, walls and returns included:

| Bottom setup                        | Before                                    | Now                                            |
| ----------------------------------- | ----------------------------------------- | ---------------------------------------------- |
| The user's plan                     | 1860.5 s                                  | 1813.7 s                                       |
| The fixture (`clamp-40.dfyom`)      | 2153.4 s                                  | 1777.5 s                                       |
| Ways down at feed, the user's slope | 16, all over or beside the stock          | 4 in front, one per level; 4 of the walls pass |
| Reach past the stock, the user's    | left 1.3, front 6.6, back 1 mm            | left 1.3, front 7.7, back 1 mm                 |
| Reach past the stock, the fixture   | left 6.7, right 4.3, front 6.3, back 1 mm | left 7.6, right 4.3, front 7.5, back 1 mm      |

The user's plan gains 47 s, not the 220 s of the clearing alone: the walls pass stays as long as it was, though on the two deep levels it no longer does the roughing, and the returns in front are about 2.2 m at rapid. The deepest level alone takes longer than before (36 s against 30 s of feed): it was one walls pass at full roughing width. The Top and Front setups do not change.

After review, the returns lift and the walls' ring is trimmed (both above). Measured the same ways:

| Measure                                                      | At rapid at the level, whole ring | Returns lifted, ring trimmed |
| ------------------------------------------------------------ | --------------------------------- | ---------------------------- |
| The user's slope, side passes alone (clamp-slope.ts): passes | 162.0 s                           | 157.3 s                      |
| Its returns: up, down, across, plunges, fed tails, links     | 62.7 s (59 s across at depth)     | 104.7 s (31 s up and down)   |
| Generating its four levels                                   | 0.6–0.8 s                         | 0.6–0.65 s                   |
| The fixture's Pocket 1, its first walls ring                 | 64.1 s                            | 36.5 s                       |
| The fixture's Bottom setup as exported                       | 1777.5 s                          | 1757.4 s                     |
| Reach past the stock, the fixture                            | left 7.6, front 7.5 mm            | left 6.7, front 6.6 mm       |
| 40 × 10 mm strip at 45° (walls included; 112 s before SE-c)  | 84 s                              | 93 s                         |

In the fixture the passes start past the front and end past the left side, so its returns already crossed over the retract height; there the change is the nearer entries and the shorter ring. Where starts and ends lie on one side, as on the user's slope, the lift costs about 42 s; the low returns below take back what can be proven.

#### Low returns (DF1030)

Built 2026-12-20 ([hardening log DF1030](hardening-log.md)). A return runs below the retract height only over ground the operation's own fed moves prove clear; else it lifts as above.

- **The proof.** Fed moves at a depth z had the tool's disc there: nothing stands above z within it, and no clamp stands in a column the tool and its holder went down (a disc inside their discs keeps its holder inside theirs too). Outside the stock nothing stands, but a clamp may: there only the columns count. So the tool's disc along the whole way must lie where fed moves at z or deeper went, or outside the stock where any fed move of the operation went, grown by `RETURN_SLIVER` (the sliver SE-c already allows in front). It travels `TRAVEL_MARGIN` (1 mm, TV-1's travel margin) over the deepest z it needs: normally the level it is cutting, never a level that is not cut yet. Only this operation's moves count: earlier operations and the walls pass after it are not read.
- **Exact.** The proof is a region difference on the swept bands (`offsetPath` of each pass and its link, exact arcs), not a raster: a way along a straight the tool cut runs on that cut's edge, and the area left over must stay under 10⁻⁴ mm² (`PROOF_AREA`). A sampled test rules out most ways first. A chord across an arc of the pass, 0.025 mm off it, fails the proof wherever material stands beside it: rapid at 1 mm over the floor, it would graze the shell the next pass cuts. The first version, with a sampled test that let the rim's 0.05 mm go, did that; the height field over the 40_clamp's plan found it.
- **The way.** Straight rapids at one height: up where the pass ended, back along its own leg (its pieces' ends, arcs in straights within 0.025 mm), across, out along the leg of the pass whose start or end the tool comes down at, down there. Up to 12 pieces of each leg are tried (`LEG_POINTS`), shortest way first; a way longer than the straight by more than the Z it saves (twice the drop below the retract height) is not taken. Below that height the tool comes down as before: at rapid to 0.5 mm over where it was, fed from there, or fed all the way at a start no fed move reached.
- **Where it works.** Passes whose start and end lie on one side, with legs along straights: the user's slope. Since [DF1142](#returns-near-workholding-and-round-corners-df1142) also passes whose legs curve round a standing corner, back along their whole length. Where the start and end lie far apart and the pass is longer than `LEG_POINTS` pieces, or its other side is not cut yet (a level's first pass), no way is proven and nothing changes.
- **Not done:** a way through the air in front where the workholding is modelled (free there by SEQ3; DF1031), diagonal rapids (safe-links Q100).

Measured by the planner model (the user's machine: 150/150/100 mm/s², 3000/3000/1000 mm/min):

| Measure                                               | Returns lifted | Low returns |
| ----------------------------------------------------- | -------------- | ----------- |
| The user's slope, side passes alone (clamp-slope.ts)  | 261.8 s        | 253.4 s     |
| Its returns: of 38, low                               | none           | 31          |
| Its rapids                                            | 2717 mm        | 2527 mm     |
| Generating its four levels (warm)                     | 0.63 s         | 0.80 s      |
| The fixture's Bottom setup as exported; Top and Front | 1757.4 s       | byte-equal  |

The returns at the level (SE-b, 62.7 s) are out of reach by proof: every way still goes up and down 1 mm and turns at both legs. A straight return 1 mm over the level in front, were that air known free, would take about 242 s (the same passes with their returns rewritten straight: 238 s at 0.5 mm over the level, 248 s at 2 mm), about 11 s less than the proven ones.

#### Returns near workholding and round corners (DF1142)

Built 2026-12-22. In the user's sloped pocket, open at both ends with an 18 mm high clamp about 60 mm away, every pass lifted to Z20 and came back over the pocket: over 180 lifts at its 0.348 mm stepdown, half of the time. Two causes:

- **The low return was never proven.** Such a pass curves round the standing corner at each end. The return's chords of those arcs lay on the inside, up to 0.025 mm into the shell the next pass cuts, and the proof rightly refused them. A leg's arc is now followed on the side away from what stands: by its tangents' corners where its centre lies on the standing side, by chords as before elsewhere, still within 0.025 mm. The proof itself is unchanged.
- **Any workholding that reached down to the level raised every lift**, however far away. Now only a return whose straight way comes within 50 mm of a blocked zone (its margin included) lifts to the clearance height (`HOLDER_REACH`). Without a stated holder the distance is past the widest spindle body of the library's holders (Ø80 mm); a trusted setup knows a [stated one](#the-stated-holder-df1163). Farther away it crosses at the retract height, as without workholding. The collision check reads every link against the workholding, holder included, as before.

Below the retract height outside the stock the rule is the same: only where a fed move has been. So a level's first passes, and a start no fed move reached, still go over the retract height and are fed down from there.

Rapids at 3000 mm/min in XY and 800 in Z, plus the feed moves; the cuts are identical, move for move:

| Case                                                       | Lifts to the clearance height | Time            |
| ---------------------------------------------------------- | ----------------------------- | --------------- |
| Three steps open at both ends, 25 passes, clamp far (test) | 17 → 1 (the way out)          | 3.26 → 2.47 min |
| The same, clamp 40 mm from the stock's edge                | 17 → 13                       | 3.26 → 3.04 min |
| The user's pocket, automatic stepdown                      | 39 → 3                        | 5.1 → 3.2 min   |
| The user's pocket, 0.348 mm stepdown                       | 184 → 17                      | 24.1 → 15.3 min |

The lifts left then were between levels (DF1144); [§ Staying down](#staying-down-df1151) joined them.

### Staying down (DF1151)

Built 2026-12-22 (OP2 of [proposal-optimal-paths.md](proposal-optimal-paths.md#links-when-the-tool-must-lift), with DF1144). No lift while the next start can be reached over ground this operation has cut:

- **Next pass, same level** (`stayDown`): 0.2 mm up (`LINK_LIFT`), back along the lane of the pass **before** (one load clear of the fresh wall), across in front of the stock to the next start, fed at the X/Y maximum. If that lane does not prove, the lane that starts nearest to the next pass, then the one just cut (a level's first pass has no other).
- **Next level** (DF1144): the same way back, then straight down beside the cut, fed at the plunge rate, one stepdown only. Each level of a slope is an input of its own, so a call hands on where it stopped and the ground it cut (`SideTrack`) to the next one, and the retract between them is left out. Only when nothing moved in between (a walls' ring with a cut does) and the same workholding stands: a deeper level's keep-out may have a lower clamp more, whose top the levels above went over.
- **The proof** is [the low returns'](#low-returns-df1030), at the level itself: nothing but ground cut to that level or deeper, and in front of the stock ground the operation's fed moves have been on (all of it but near workholding with [Advanced user](../modes/safe-links.md#nothing-but-the-setup-df1157) on, where the tool then goes down beside the stock at rapid).
- **Not farther than lifting is worth:** at most twice the height a lift would climb, as for low returns. Else, or without a proof: a low return, the retract height, or the clearance height near workholding, as before.
- **Passes more than `linkMost` apart** (1.1 mm for Ø 6.22) stay down in front of the stock only in a trusted setup: the way from one start to the next would sweep a sliver of over 0.05 mm that nobody said is free.
- **Slope finish rows** ([one way](../modes/sloped-floor.md#one-way-climb-df982)): up 1 mm, back over the row just cut, and across to the next one at the height that clears what the truth holds there (`SlopeRow.over`), not at the retract height. As before near workholding (`HOLDER_REACH`), on rows up the fall, without a truth, and beside the stock unless the setup is trusted.

| Case (clearing of a pocket, a high clamp beside it) | Lifts over 5 mm | Time            |
| --------------------------------------------------- | --------------- | --------------- |
| Automatic stepdown                                  | 8 → 1           | 3.2 → 2.8 min   |
| Automatic stepdown, Advanced user on                | 6 → 1           | 2.8 → 2.5 min   |
| 0.348 mm stepdown                                   | 32 → 5          | 15.3 → 12.8 min |
| 0.348 mm stepdown, Advanced user on                 | 27 → 4          | 13.5 → 12.3 min |

Tests: `side-passes.test.ts` (every way that stays down is checked against the swept ground by an oracle of its own; levels cut call after call equal one call), `slope.climb.test.ts` (no rapid in material).

### Offset rings (DF1162)

Built 2026-12-22: `core/toolpath/level-joins.ts`, for a slope's clearing by offset rings (`levels` of the request). Each level is a toolpath of its own that ended at the clearance height; the next one came down again at the plunge rate from over the stock, through air.

- **The way.** From where the tool stops to where it goes down next, between levels and within one: 0.2 mm up (`LINK_LIFT`), across at the X/Y maximum, straight or with one or two bends on points where it ran at that level, and down from there with the entry as it was. No farther than lifting is worth, as [above](#staying-down-df1151).
- **The proof** is the low returns', stricter: the tool's whole width stays on ground **this operation** has fed over **at that level or deeper**, outside the stock too. What earlier operations cut does not count. The holder is then nowhere it was not as low before (a disc covered by the tool's discs keeps the holder's disc in theirs), so workholding nearby needs no exception.
- **Else it lifts as before**, and inside the stock comes down at rapid to 0.5 mm over the depth it has cut in that column itself.
- Side passes keep [their own links](#staying-down-df1151); their cuts count as ground.

| Two mirrored slopes, about 5 mm deep (clearing and finish) | Lifts over 5 mm | Time        |
| ---------------------------------------------------------- | --------------- | ----------- |
| The one far from workholding, Advanced user on             | 23 → 9          | 376 → 298 s |
| The one within 50 mm of it, Advanced user on               | 26 → 12         | 400 → 321 s |
| Advanced user off, both                                    | 26 → 12         | 400 → 305 s |

The lifts left lead to runs of the walls' ring at ground not cut yet, and to the slope finish. Adaptive clearing takes 167 and 214 s there; Plan [says so](proposal-optimal-paths.md#checked-by-generated-time-df1159). Tests: `slope-joins.test.ts` (same cuts, links meet nothing on a height field, a rapid is no cut ground).

### The stated holder (DF1163)

Built 2026-12-22, for setups trusted by **Advanced user** only; with it off nothing changes. Of two mirrored slopes one lay within 50 mm of a clamp: there side passes lost the free room outside the stock and lifted to the clearance height, 18 lifts against 2.

- **The distance** is `holderReach` ([keep-out.ts](../../src/core/toolpath/keep-out.ts)): the widest part of the collision check's own envelope (`toolEnvelope`: tool or shank, nut, body, each from its height over the tip at the plan's stickout) that hangs below the highest item's top and margin when the tip is at the operation's deepest level, and 0.1 mm for the 2D offsets. The check's margin is in the blocked zones already. A body that passes over the item at that depth does not count.
- **Not stated:** 50 mm (`HOLDER_REACH`). A holder's sizes are stored all or none, so a stated one is complete.
- **Where:** side passes (returns, free room outside the stock), the ways between the slope finish's rows, entries beside the stock ([DF1158](../modes/safe-links.md#nothing-but-the-setup-df1157); there every part counts, at any height).
- **Found on the way:** a rapid down beside the stock (DF1157) kept the tool off the workholding, not the holder; the export's check refused such a program. Near an item it is now fed down at the pass's start, as without the setting. Holders not stated: 50 mm here too.

| The slope near the clamp, Advanced user on | Lifts over 5 mm | Time (clearing and finish) | Its mirror image, far from it |
| ------------------------------------------ | --------------- | -------------------------- | ----------------------------- |
| Adaptive clearing                          | 18 → 4          | 214 → 177 s                | 2 lifts, 167 s                |
| Offset rings                               | 12 → 9          | 321 → 300 s                | 9 lifts, 298 s                |

The two lifts more that adaptive clearing keeps have nothing to do with the clamp. Climb cutting runs the other way along the mirror image, so two of its levels end at the far end from where the next one starts, and the way back crosses at the retract height.

Tests: `holder-reach.test.ts` (a tall clamp: a reach without the body is refused by `checkWorkholding`, the generated links are not).

### SE-d implementation notes

Built 2026-12-20 for pockets open at the **stock's edge**; the waste round a part frame stays SE-e. `pocketRequest` ([requests/pocket.ts](../../src/core/toolpath/requests/pocket.ts), `sideEntry`) decides per pocket; the rest is the generators' as before.

- **Which pockets.** Flat pockets (no slope), a flat end mill without a corner radius, not on a plane, not tilted or tiled, no workholding keep-out, no partly cleared region (a recut), not through the stock's bottom, open at the stock's edge (`openRegion`, DF61) and not into a frame's waste. Every other pocket is generated as before, byte-equal.
- **Offset clearing: rings entered from the edge (DF932).** Side passes at the offset rating were far slower (0.37 mm stepdown: many passes, each with its way in and out): a 60 × 9 mm rebate 627 s → 2857 s, a 30 × 6 mm strip 179 s → 1185 s. So the rings stay, in their order, and each leaf of each level is entered by a straight at the level from a pad past the stock's edge (`RegionPocketOperation.fromEdge`, `edgeEntry` in [region-pocket.ts](../../src/core/toolpath/region-pocket.ts)): the pad's disc lies past the edge by `openPad` (0.02 D + the allowance), the straight runs inside the pocket grown into the air beyond the edge (`linkInside`), to the nearest point of the leaf's outermost ring, and that ring is cut from there. Where no straight fits (a leaf behind a neck), the leaf keeps its helix or ramp.
- **Adaptive clearing, too narrow for it: side passes** (SED2), as SE-c's sloped levels: the same `generateSideClearing`, the walls' ring after them trimmed to the walls. A piece goes back to the rings, whole, when side passes would slot it (`held` on its first level, probed before the rest are generated) or leave what the rings reach (`missedBySide`). Where no piece is cut by side passes the input is generated as before, walls included, and the walls' input is left out (`SideClearing.alone`, `SideClearingResult.walls`): a fallback costs nothing. Those rings enter from the edge too.
- **Adaptive clearing with room: as DF931** (entered from outside, PF7); since DF1065 [by whichever is shorter](#wide-open-pockets-df1065). Where adaptive falls back to the rings (narrow), they enter from the edge.

Measured on the 100 × 60 test block, Ø 6 flat, the 40_clamp's 6063 values (adaptive 2.13 mm × 0.389 mm at 877 mm/min; rings 0.373 mm × 2.49 mm at 436 mm/min), the planner model of the user's machine (150/150/100 mm/s², 3000/3000/1000 mm/min), clearing and walls; "in metal": plunges, ramps and helixes whose tool meets the stock:

| Pocket (open at the stock's edge)         | Clearing | Before  | Now     | In metal, before → now | Notes                                      |
| ----------------------------------------- | -------- | ------- | ------- | ---------------------- | ------------------------------------------ |
| PF7's test pocket, 16 × 20 r 4, a channel | offset   | 335.1 s | 352.5 s | 18 → 0                 | engagement p95 156° → 180° (the first lap) |
| Rebate 60 × 9                             | offset   | 626.9 s | 600.5 s | 18 → 0                 | air at cutting feed 1105 → 1020 mm         |
| Strip 30 × 6                              | offset   | 179.1 s | 176.4 s | 18 → 0                 | air at cutting feed 387 → 96 mm            |
| Corner 15 × 15                            | offset   | 370.5 s | 387.4 s | 18 → 0                 |                                            |
| Slot 20 × 10                              | offset   | 150.0 s | 153.8 s | 18 → 0                 |                                            |
| Strip 30 × 6                              | adaptive | 479.0 s | 231.4 s | not counted → 0        | side passes; p95 28° → 64°, max 86°        |
| Slot 10 wide, 17 deep (a channel: `held`) | adaptive | 453.4 s | 466.6 s | 34 → 0                 | back to the rings (narrow), from the edge  |
| PF7's pocket, rebate, corner              | adaptive | as is   | as is   | 0                      | DF931; byte-equal (until DF1065)           |

The rings from the edge cost a retract and a way round per level where the ramp went straight down the middle: within ±5 %, faster where the ramp was long. No rapid meets or passes beside the stock (SE-a's oracle). Generating the side passes: 1.4–5 s. The fixture `e2e/fixtures/clamp-40.dfyom` has no flat pocket open at the stock's edge: its three setups export byte-equal. No golden changes: none of the golden flows' pockets is open at the stock's edge today (checked on the CLI exit flows; the enclosure's open pockets of the DF61 notes are not among the goldens).

- **Pass ends (DF934): measured, not built.** On PF7's framed pocket (planSetup's values) adaptive feeds 745 mm in the air, 500 mm from the stock's edge. Of the 745: 372 mm at the heads of passes (256 of it removing nothing by the volume meter), 245 mm mid-pass, 13 mm at the tails, 96 mm whole passes in the air; from the edge 287 / 6 / 99 / 77 mm. The tails are already trimmed by adaptive's own rule (DF261's lead), stricter than 0.01 mm³/mm at depth. The heads are passes curving into the material along an earlier pass's rim at 2–11°, already at 1.5 × the feed; trimming them into links would make links graze (AC1's oracle: links cut nothing) for 2–3 % of the time. A looser lead (≤ `AIR_DEG`) saved about 5 mm. DF934 stays open, re-scoped.
- **Not done here:** side passes on open adaptive pockets with room: [DF1065](#wide-open-pockets-df1065), built 2026-12-22. Rings of a pocket open into a frame's waste entered from there: SE-e, [DF1066](hardening.md#intake-user-feedback-goes-here). Keep-outs and recuts, adaptive: [DF933](proposal-adaptive-clearing.md#workholding-and-open-recuts-df933); not by side passes.

Oracles: [open-edge.test.ts](../../src/core/plan/open-edge.test.ts) (height field equal to before both ways, no rapid into or beside the stock, no entry in the metal, every level's plunge past the edge, the fallback's single walls pass, closed and framed pockets byte-equal).

#### Wide open pockets (DF1065)

Built 2026-12-22. SE-d had measured side passes much faster than adaptive on pockets with room (the 60 × 9 rebate 1269 → 524 s). **Part of that came from exceeding the load adaptive respects**, so it is not built that way. Those passes let inside corners reach 90° (`SIDE_CORNER_DEG`), at adaptive's stepdown. Forced on the same shapes, by the engagement oracle (limit 29.5°):

| Side passes with corners to 90° | Cutting length / time over the limit + 4° | Highest | Mean force, highest, × the rating | Adaptive: length / time over |
| ------------------------------- | ----------------------------------------- | ------- | --------------------------------- | ---------------------------- |
| Rebate 60 × 9                   | 6.8 % / 20.8 %                            | 87°     | 3.17                              | 0.1 % / 0.4 %                |
| Corner 15 × 15                  | 16.2 % / 37.3 %                           | 88°     | 3.29                              | not measured                 |

What is built (`widePiece` in [side-clearing.ts](../../src/core/toolpath/side-clearing.ts), `SidePassStrategy.steady` in [side-passes.ts](../../src/core/toolpath/side-passes.ts)), for the pockets SE-d takes, per piece with room:

- **Side passes at adaptive's load.** Each distance is cut once, its inside corners as wide as keeps every reading within the limit + 2° (the oracle then stays within adaptive's own limit + 4°).
- **Adaptive in the corners they leave,** entered from outside and seeded with exactly what the side passes swept, with what the stock before the operation shows cleared.
- **Chosen per piece by time:** both are generated and the shorter roughing by the planner model is kept. A piece the side passes cannot cut without exceeding the load (`held`), or whose rest falls back to rings, stays adaptive alone, byte-equal. The rest is not generated where the side passes' time already exceeds their share of the area.

Pockets open into a frame's waste (PF7's framed pocket) never come here and stay adaptive.

Measured as [above](#se-d-implementation-notes), clearing and walls; engagement of all cutting, p95 / highest; air at the cutting feed:

| Pocket                          | Time, before → now | Engagement, before → now | Air at feed, before → now | Rapids, before → now |
| ------------------------------- | ------------------ | ------------------------ | ------------------------- | -------------------- |
| Rebate 60 × 9                   | 1247 → 882 s       | 28° / 79° → 31° / 77°    | 8392 → 3211 mm            | 152 → 3563 mm        |
| Corner 15 × 15, front left      | 732 → 390 s        | 29° / 70° → 31° / 32°    | 4362 → 1438 mm            | 80 → 1744 mm         |
| Step 23 deep across the stock   | 2410 → 1960 s      | 29° / 33° → 30° / 30°    | 22756 → 1147 mm           | 322 → 20210 mm       |
| Rebate 60 × 23                  | 1898 s, adaptive   | unchanged                | 13354 mm                  | 152 mm               |
| PF7's shape at the stock's edge | 808 s, `held`      | unchanged                | 4927 mm                   | 88 mm                |

**Adaptive alone caught up (DF1091).** These times are of 2026-12-22, when adaptive alone started in the middle of the open edge. [Since then](#where-the-passes-start-df1091) it is faster than side passes with their rest on the rebates and at every corner, so those are cut adaptive alone again; the choice by time stays, and the step across the stock keeps its side passes. Other shapes measured then: a 7 mm deep rebate 60 long 1182 → 730 s, a step 16 deep along the right edge 1331 → 883 s, the front half of the stock 3049 → 2521 s, the rebate cut conventional 1258 → 910 s; kept adaptive: a 35 × 30 corner, a 12 × 40 and a 40 × 14 recess, a 30 × 12 rebate, a channel across the stock.

**Walls.** The walls ring is as before, at the same feeds. In the front left corner adaptive's corner rule now leaves it 0.46 mm instead of 0.20 mm, so it reads 81° instead of 62° over 0.8 mm at 42 mm/min; at the rebate it is unchanged.

Planner time: generating takes about 1.1–6 × as long as before (the rebate 2.5 → 5.8 s, a 35 × 30 corner 1.2 → 5.7 s), also where adaptive is kept. A level like the one before it reuses its passes.

**Tried and not built:** more, tighter corner passes at each distance instead of adaptive in the corners. At a 60° corner limit the rebate took 15393 mm of rapids and over 38 s to generate; at the steady load every number of extra passes cost more than it saved (rebate, side + rest: one pass 388 + 449 s, up to seven 773–3225 + 67–360 s).

The narrow side passes (SE-c, SE-d) still take corners to 90°, their feed lowered by force: [DF1090](#force-in-the-corners-df1090).

Oracles: [open-edge.test.ts](../../src/core/plan/open-edge.test.ts) (sooner, height field equal both ways, engagement, rapids, entries, the request through the worker's schema, the held pocket equal to before) and [side-passes.test.ts](../../src/core/toolpath/side-passes.test.ts) (`steady`).

#### Force in the corners (DF1090)

Built 2026-12-23. Side passes of strips too narrow for adaptive take inside corners to 90° at adaptive's stepdown. The feed was lowered for the chip alone (`sin φ`), so the mean force (F14: a_e × a_p × feed) rose to about 3 × what the pass is rated for. **It is now lowered until the mean force is the load's**, a_e as `1 − cos φ` (`engagementFeedFactor` in [region-adaptive.ts](../../src/core/toolpath/region-adaptive.ts)). Adaptive's boundary loop shares the rule, so its corners hold it too (up to 3.05 × before, on 0.3 % of the length at most). There only the corner is slowed: a side is split where its reading passes the limit (`cornerStretches`), where before one reading slowed the whole side.

**Still cut by side passes** since DF1091: strips up to about 7 mm deep along an edge (Ø 6), a 6 × 6 corner and a 30 × 6 strip in one, and a sloped pocket's narrow levels. Rebates 8 and 9 mm deep and corners from 8 × 8 on are adaptive alone.

Measured on 6 mm deep pockets, Ø 6 in 6063 (876.83 mm/min, stepdown 2.13 mm, load 0.38875 mm), with walls; force by the engagement oracle, highest, × the rating; share of the cutting length over 1.25 ×:

| Shape                            | Time, before → now | Force, before → now | Over 1.25 ×, before → now |
| -------------------------------- | ------------------ | ------------------- | ------------------------- |
| Strip 30 × 6                     | 229.8 → 267.6 s    | 3.11 → 1.03         | 3.9 % → 0                 |
| Strip 60 × 6                     | 366.6 → 403.4 s    | 3.11 → 1.03         | 1.6 % → 0                 |
| Strip 60 × 7                     | 410.1 → 456.1 s    | 3.23 → 1.05         | 1.9 % → 0                 |
| Strip 60 × 4                     | 259.4 → 277.6 s    | 2.93 → 1.01         | 1.2 % → 0                 |
| Strip 20 × 5                     | 157.5 → 185.3 s    | 3.17 → 1.04         | 7.4 % → 0                 |
| Corner 6 × 6                     | 132.1 → 144.0 s    | 3.17 → 1.03         | 10.9 % → 0                |
| Corner strip 30 × 6              | 233.6 → 252.7 s    | 3.05 → 1.10         | 1.2 % → 0                 |
| The 40_clamp's slope (generator) | 250.1 → 259.1 s    | 2.84 → 1.06         | 1.2 % → 0                 |
| Rebate 60 × 9, adaptive          | 616.2 → 604.5 s    | 2.99 → 1.03         | 0.1 % → 0                 |
| Corner 8 × 8, adaptive           | 128.4 → 129.1 s    | 3.05 → 1.17         | 0.3 % → 0                 |
| Corner 15 × 15, adaptive         | 318.6 → 316.8 s    | 2.63 → 1.10         | 0.0 % → 0                 |

**Weighed against it:** corners held at the load, the rest cut by adaptive or rings: 308 s on the 30 × 6 strip, 451 s on 60 × 6, 490 s on 20 × 5, 360 s on the 6 × 6 corner. Tighter corners by more passes: 415 s (75°) and 567 s (60°) on the 30 × 6 strip. Adaptive alone takes 260 s on the 30 × 6 strip (3 % less), as long on the corner strip, 434 s on 60 × 6 (8 % more), and falls back to rings on the narrower ones (419–743 s): not worth a choice per shape. At equal force the material leaves at the same rate either way, and slowing down needs no extra travel.

Details: up to 4° over the limit, what a reading may be off, the chip rule stays (at most 1.17 × the force). Below half the feed the factor steps by 0.01 instead of 0.05 (3–6 % of the time on short strips). Side passes no longer stop at the plunge rate, which broke the limit at small loads. **The price:** a thin chip in the corner itself, 0.15 × the rated one at the least (0.19 before).

Tests: `side-passes.test.ts` (every case's force), `region-adaptive-feeds.test.ts` (the rule, the split, and a pass with its loop).

#### Where the passes start (DF1091)

Built 2026-12-23. Adaptive alone took 732 s on the 15 × 15 corner at the stock's front left and 377–441 s at the other three. **Cause: where the passes start along the material's edge.** With climb the passes run along that edge one way. A pass that starts part of the way along leaves the material behind its start to the passes after it, which then cross it one by one: 477 runs and 3537 moves per level at the front left against 111 runs and 876 moves. Two things put the start there:

- **The entry.** The pad lay at the middle of the opening. At a corner of the stock the opening was also measured wrongly (only vertices beside one side of the frame counted), so the pad sat at an end of the band: at the front left the end the passes run towards, at the other corners a better one.
- **Every later start.** The next pass began at the first point of the last one that still saw material, a little farther along each time, so the strip left behind grew during the level. This is in every adaptive pass: closed, seeded (rest) and open.

Built:

- **The entry at the end the passes come from** (`openPad`, [region-open-entry.ts](../../src/core/toolpath/region-open-entry.ts)): the opening is the length of the region's edge past the frame, followed round the stock's corners to the end the climb (or conventional) passes come from. From outside the stock the start lies 0.75 R further out, in the air (tried 0 to 1 R; 0.75 R was the best over the corners and recesses).
- **Later passes from the edge's end** (`edgeStart`, [region-adaptive.ts](../../src/core/toolpath/region-adaptive.ts)): from the start found as before the material's edge is followed backwards to its end, and the pass starts there. Where that pass cuts nothing the start found before is used; an end nearer than R is not worth the way (tried 0 to 8 R: 0 / 0.5 / 1 / 2 R 35346 / 34940 / 35064 / 35358 s over the 30 shapes below, but the lid's band, below, 1328 s at 0.5 R and 1295 s at 1 R). Not for the return passes of both ways, nor for scraps.

The engagement limit, the feeds and the stepdown are as before. Measured with the planner model at DF1065's values, in seconds, climb:

| Shape                                                | Adaptive alone, before → now                  | What the app cuts, before → now     |
| ---------------------------------------------------- | --------------------------------------------- | ----------------------------------- |
| Corner 15 × 15, front left                           | 732 → 319                                     | 385 (side passes) → 319             |
| Corner, front right / back left / back right         | 377 / 435 / 441 → 317 / 315 / 322             | 377 / 391 / 441 → the same as alone |
| Rebate 60 × 9, front / back                          | 1247 / 1244 → 616 / 620                       | 869 / 893 (side passes) → 616 / 620 |
| Rebate 40 × 9, left / right                          | 844 / 831 → 449 / 451                         | 721 / 739 (side passes) → 449 / 451 |
| Rebate 60 × 23                                       | 1917 → 1397                                   | the same as alone                   |
| PF7's pocket at the left / right / front / back edge | 808 / 840 / 817 / 821 → 493 / 488 / 493 / 507 | the same as alone                   |
| Recess 15 × 40                                       | 1003 → 685                                    | the same as alone                   |
| Corner 35 × 30, front left / back right              | 1185 / 1365 → 1130 / 1135                     | 1185 / 1158 → 1130 / 1135           |
| Step across the stock, front / back                  | 1339 / 1911 → 1323 / 1324                     | 1026 (side passes), as before       |

Other shapes were slowed by the same cause, rests most: 30 closed and seeded shapes 55103 → 35049 s together, none slower (the rest of a half-cleared 40 × 30 pocket 1443 → 774 s, a strip 80 × 20 from its left end 3198 → 1473 s, an L 1884 → 978 s, a closed 40 × 30 pocket 1139 → 1116 s). Closed pockets from scratch gain little, since they spiral out from the entry ([AC2's corpus](proposal-adaptive-clearing.md#starts-at-the-edges-end-df1091)). Cut conventional the open shapes gain the same, none slower.

**Widened profile slots (AC7b).** The 24 × 18 part in 6061 at 50 % takes 1087 → 838 s with 20 mm of offcut and 928 → 737 s with 8 mm; the lid's outline at 100 % 1278 → 1295 s, the one shape found slower (1.3 %). At 50 % the lid's outline fell back to its offset passes (`boundary`, 424 s) and is now cut adaptive as asked, 2647 s: 6 × the offset passes, as [AC7b measured](proposal-adaptive-clearing.md#ac7b-implementation-notes) for the others.

Oracles: [open-edge.test.ts](../../src/core/plan/open-edge.test.ts) (the same corner at all four corners of the stock within 8 %, climb and conventional; the times and the engagement of DF1065's shapes).

### SE-e implementation notes

Built 2026-12-20 for offset rings ([DF1066](hardening-log.md#intake-rows)) and for the rest of a partly cleared pocket. `pocketRequest` ([requests/pocket.ts](../../src/core/toolpath/requests/pocket.ts)) marks the inputs, under SE-d's conditions (`edgeEntryFits`: a flat end mill on an axis face, not tilted or tiled, no workholding modelled, a floor within the stock); `cutRegionPocket` ([region-pocket.ts](../../src/core/toolpath/region-pocket.ts), `edgeOf`) finds each leaf's way in once, the same at every level.

- **The waste at a part frame (DF1066).** A pocket open into the waste (PF3) cut by offset rings, and an adaptive one's fallback rings (PF7's `fallbacks`), get `fromEdge` with the frame (`entryFrom`). Each root takes PF7's pad (`openPad`). Where that pad lies past the stock's edge (`outside`: the edge within R past its line), each leaf is entered as SE-d's: fed down in the air past the edge, then a straight at the level through the pad's slot and the band into the leaf's ring (`edgeEntry`, the room the region, the slot and the air). Where the pad lies in the waste, the leaf keeps its own entry.
- **The ramp in the waste: measured, not built.** A ramp at the ramp angle out along the pad's line and back (at least D), then the straight: still an entry in the metal, the same engagement, and longer (below). The waste is material until a cut or the seed proves it gone: nothing comes down in it but a fed entry, and none at rapid.
- **Beside an earlier cut.** A partly cleared pocket ([DF61](../modes/plan-v0.2.md#material-left-for-later-cuts-df61)'s `partial`) cut whole, or its rest above the cleared level when that is one piece, gets `beside` with the claim. The seed reads the truth as [DF995](../modes/plan-v0.3.md#across-an-earlier-cut-df995) does (`crossable`, [adaptive-seed.ts](../../src/core/stock/adaptive-seed.ts)), but round the region and the claim (their box grown by 2 R + the allowance + 1 mm): the area cleared down to the input's floor, a cell short, past the stock's edge air. Each leaf is fed down where its disc and the allowance lie in that area, then runs a straight at the level in the region or the area into its ring (`clearedEntry`). Not read, nothing found, or a rest in pieces (DF995's crossing): as before.
- **Back at the level above.** From the second level on, the tool goes back to such a leaf's way down at the level above's height, from where that level ended to the ring's point and back along the straight (all cut by the level above), at the machine's X/Y maximum as AC2's stay-down links, instead of over the retract plane. SE-d's entries from the stock's edge do the same now.
- **Why it holds.** A leaf's straight is the same at every level, so it cuts at most a level below what it cut at the level above; its way down is air past the stock's edge or what the truth proves cleared to the floor, the allowance kept from those walls.
- **Found with it (DF1080, fixed):** the generator request's schema, which every worker task parses, dropped SE-d's `fromEdge` and `side.alone`: in the app SE-d's flat pockets were cut as before, while its generator tests passed. Both are in the schema now, with `beside`.

Measured by the planner model (the user's machine: 150/150/100 mm/s², 3000/3000/1000 mm/min, 35 blocks) on the 100 × 60 test block, Ø 6 flat, the 40_clamp's 6063 ring values (0.373 mm × 2.49 mm at 436 mm/min), clearing and walls; "in metal": plunges and ramps whose tool meets the stock:

| Pocket                                                               | Before  | Now     | In metal, before → now | Engagement p95 |
| -------------------------------------------------------------------- | ------- | ------- | ---------------------- | -------------- |
| PF7's 16 × 20 r 4 on the frame, the frame 2 mm from the stock's edge | 350.6 s | 367.1 s | 18 → 0                 | 170° → 180°    |
| A 6 × 30 strip on the frame, the frame 1 mm from the stock's edge    | 304.3 s | 302.1 s | 18 → 0                 | 182° → 182°    |
| PF7's pocket, the frame 20 mm in: the ramp in the waste (not built)  | 350.6 s | 388.6 s | 18 → 34, in the waste  | 170° → 181°    |
| The strip, the frame 20 mm in: the same (not built)                  | 304.3 s | 315.8 s | 18 → 34, in the waste  | 182° → 182°    |
| PF7's pocket at the stock's edge (SE-d), back at the level above     | 369.3 s | 361.0 s | 0                      | 180°           |
| The strip at the stock's edge (SE-d), the same                       | 312.4 s | 299.0 s | 0                      | 182°           |
| A 20 × 10 r 3 pocket 4 mm deep beside an 8 mm one (a plan, the rest) | 46.9 s  | 22.6 s  | 16 → 0, from the first | 177° → 180°    |

The 40_clamp (`e2e/fixtures/clamp-40.dfyom`) Bottom setup as exported: 1757.4 s → 1748.9 s, its `Pocket 3 copy` (a rest beside the earlier copies) entered from their cut; the same findings, the export's material check clean; Top and Front byte-equal. Goldens: `heatsink-pins-square.nc` changed by DF1080 (SE-d reaching the app): its pocket open on all four sides now enters each leaf from past the stock's edge (its export estimate 3268 → 1698 s; the planner harness's baseline 3191 → 1618 s); its reach past the stock 2 → 2.3 mm; inside plunges 189 → 192 (three arc–line–arc blends gone), the others past the edge in air; `exit-criteria-shapes-2-top.nc`'s `Pocket 2` (Ø 6 beside the Ø 12 `Pocket 1`) is entered from `Pocket 1`'s floor, 35 mm deep there, by SE-e.

- **Not done:** rings of a pocket far from the stock's edge entered in the waste, measured above ([DF1081](hardening.md#intake-user-feedback-goes-here)); the pieces of a rest across an earlier cut (DF995) entered from it at their first level, where they still helix ([DF1082](hardening.md#intake-user-feedback-goes-here)); keep-outs and recuts (adaptive ones enter from outside since [DF933](proposal-adaptive-clearing.md#workholding-and-open-recuts-df933)). DF1000 (a framed pocket closed over tabs of the other face) is a rule of where the waste opens, not of the entry: left.

Oracles: [open-waste.test.ts](../../src/core/plan/open-waste.test.ts) (the framed pocket against SE-d's bypass on height fields: the part cut as before, the waste no deeper than the floor, no rapid into the material or beside the stock, every way down a plunge past the edge; far frames and adaptive PF7 as before; the rest beside a deeper pocket from a plan: every way down where the first pocket cleared below it, the stock after both the same as before).

## Not covered or not known

- Measured: today's toolpath and the sweeps above. The alternatives A–E are hand-built straight passes, not a generator's output, so corners and entry arcs will cost a little more.
- Forces are the calculator's power model turned into a tooth force. The frame's stiffness, real chatter limits and the spindle's real torque curve are not measured.
- Which steps the user means by "the last 2-3" is read from the program: two levels enter from the front; the third from last is already open on one side.
- Closed strips too narrow for adaptive, ball and bull-nose tools, and tilted setups are left as they are.
