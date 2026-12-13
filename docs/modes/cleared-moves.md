# Moves through cleared material: profile levels, approaches, links

Status: accepted by delegation (2026-12-13; hardening [DF698, DF699](../plans/hardening.md), stage 2 of [next.md](../plans/next.md)); profile levels (DF699) not yet built · Base: [stay-down between levels (DF241)](plan-v0.3.md#stay-down-between-levels-df241), [low entries (DF136)](plan-v0.3.md#low-entries-and-links-df136), [safe-links.md](safe-links.md), [air-cut trimming (SM-13)](../architecture/stock-model.md#air-cut-trimming-sm-13) · Terms: [glossary.md](../glossary.md)

Two questions: may offset clearing's links run at the machine's maximum feed (DF698), and may fed approaches through air run faster (DF699)? The measurement changed both answers:

| Item                                                                       | Recommendation    | Why                                                                                                                                                                                         |
| -------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Profile levels stay down](#profile-levels-stay-down-df699)                | **Build** (DF699) | Nearly all fed-approach air is one case: a profile lifts out of its own slot after every level and feeds back down. Removing the lift saves more than speeding it up, and no feed is raised |
| [Other fed approaches](#other-fed-approaches-do-not-build-df699)           | **Do not build**  | What is left is the last 2 mm above the stock: at most 1.9 % of the plans over 60 s, and it is the guard against a wrong Z zero or a thicker blank                                          |
| [Links at the maximum feed](#links-at-the-maximum-feed-do-not-build-df698) | **Do not build**  | More than half of the links cut material. The provable air is at most 0.9 % of every plan over 140 s                                                                                        |

## How it was measured

All seconds here are **estimates**: the toolpaths of the reference plans re-timed with the planner model ([grbl.md § Motion timing](../architecture/grbl.md#motion-timing)), machine 5000/5000/1000 mm/min, before the links between operations. A link or approach is air when the tool removes nothing along it from the in-process stock (cells of 0.1 or 0.2 mm, updated move by move). "Proven" adds the rule's margins and reads the stock **before** the move.

The first numbers in the plan (DF698: 4.0 % and 1.8 %; DF699: 6 % and 4.4 %) were upper bounds. DF698's raised every link, the cutting ones too.

## Profile levels stay down (DF699)

**Today.** A closed profile retracts after each level to the retract plane, rapids to the same start point and feeds down to the level above at the plunge rate (`region-profile.ts`, `profile.ts`; role `approach`). The region and v0.1 pockets stopped doing this with DF241. On the six-operation bracket the profile does it 19 times, 228 mm of air at 200 mm/min.

**Rule.** Between two roughing levels of one closed profile (levels k − 1 and k), the first that applies:

1. **Same ring.** The level is one ring: the tool starts level k **where it stands**, at the end of the last lap, with no move between. Entry `ramp`: the ring is turned to start there (`ringFrom`) and ramped as today (`walkRing`). Entry `plunge`: it plunges there.
2. **Several rings.** The tool feeds at level k − 1 from the last ring to the nearest point of the first ring, at the cutting feed (role `link`), when the straight way passes the exact test that links inside a level use (`canLink`: inside the roughed band). Then as 1.
3. **Low entry.** Else it lifts and rapids over as today, rapids down to the level above + `SLOT_CLEARANCE` (0.5 mm) and feeds the rest, as DF136's pockets.
4. **As today**, when a condition below fails.

**Conditions** for 1 to 3:

- The level above was cut **by this operation, in this toolpath**, over the same rings. No stock model, earlier operation, earlier setup or as-cut claim counts as proof.
- Neither level is a rest level (`restAfter`) or a level after an adaptive clearing, whose paths differ from level to level.
- No tab stands at level k − 1 or k (both at or above the tabs' top). The start point is chosen away from the tabs, and starts that move along the ring would lose that.
- For 3 only: level k − 1 is above the stock's bottom. Below it the part may be loose, and the tool does not rapid into the slot beside it.

**Unchanged:** the first level (from the retract plane at the plunge rate), all finishing passes, open paths (they stay down already), every feed, the rings and levels themselves.

**Why it is safe.** In 1 the tool does not move, so there is nothing to prove. In 2 its disc stays in the band that level k − 1 cleared, at that level's Z and at the cutting feed. In 3 the start point lies on a ring that level k − 1 cut over its full length (the lap after the ramp), so the column is clear down to that level; the rapid ends 0.5 mm above it. The lift out of the same slot is a rapid already. Clamps and the holder meet no new position: XY stays on paths the operation cuts, and Z is never below a level already cut there. Tilted and side setups work in the setup's own frame, so nothing changes for them.

**Cost: resume points.** A [pass start](run-recovery.md#choosing-where-to-resume) is found by its fed `approach`, so today every profile level is one. A level that stays down has none (pocket levels lost theirs with DF241), and an interrupted profile could only be resumed at its operation's start or at a typed line. The build must therefore also make the first move of such a level (role `ramp`, `plunge` or `link` after the level above ended) a resume point: the tool enters there from above as for any line, down to the level above, which is cut. See CM4.

**Expected saving** (estimate: the time of the removed lift, traverse and fed approach, from rest to rest). For several rings the new link's time is not subtracted. The last column is rule 3 alone, the fallback.

| Reference plan               |     Time | Levels re-entered | Stay down       | Low entry only |
| ---------------------------- | -------: | ----------------: | --------------- | -------------- |
| Lid, 8 operations            |  351.1 s |                28 | 60.1 s (17.1 %) | 13.8 s (3.9 %) |
| Bracket, 6 operations        | 1297.9 s |                19 | 100.1 s (7.7 %) | 52.5 s (4.0 %) |
| Ring, 5 operations           | 2783.9 s |                34 | 144.7 s (5.2 %) | 0              |
| Enclosure base, 6 operations |  978.8 s |                 6 | 29.8 s (3.0 %)  | 1.9 s (0.2 %)  |
| Enclosure base, 5 operations | 1125.3 s |                 6 | 30.2 s (2.7 %)  | 1.9 s (0.2 %)  |
| Lid, 4 operations            |  287.2 s |                 4 | 5.5 s (1.9 %)   | 0.2 s (0.1 %)  |
| Base, 7 operations           | 2659.1 s |                10 | 46.9 s (1.8 %)  | 7.4 s (0.3 %)  |
| Enclosure · 1, 4 operations  | 7413.1 s |                17 | 53.9 s (0.7 %)  | 0              |

Low entry alone saves nothing where the plunge rate is already the Z axis's maximum.

### Invariants and oracles

| Invariant                                                                                  | Caught by                                                                                                                                                           |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The final stock is the same as before the change                                           | Heightmap oracle: old and new program compared cell by cell (rough-only profiles included)                                                                          |
| A link at level k − 1 removes nothing                                                      | The same heightmap, read at every `link` between levels: removal 0                                                                                                  |
| No feed move meets more than one stepdown of material, no ramp is steeper than `rampAngle` | `pocketDeepCuts` of `testing/region-coverage.ts`, extended to profiles; `testing/rules.ts`                                                                          |
| No rapid enters material; a low entry ends ≥ 0.5 mm above it                               | `rapidClearance` in `testing/region-coverage.ts`; the export's travel check; the [replay on the virtual machine](safe-links.md#verification-on-the-virtual-machine) |
| No feed is above today's for the same kind of move                                         | `testing/rules.ts` (feed ≤ the operation's feed, vertical ≤ the plunge rate)                                                                                        |
| With tabs, rest levels, after an adaptive clearing: byte for byte today's toolpath         | The existing goldens of those cases must not change                                                                                                                 |

### Test plan

1. **Unit** (`region-profile.test.ts`, `profile.test.ts`): no rapid between levels for one ring with ramp and with plunge; the link and its fallback for several rings (inside, outside, a split ring); each condition alone switches it off.
2. **Mutations** that must fail a test: the link allowed outside the band; the low entry 0.6 mm lower; the tab condition dropped; level k − 1 replaced by level k.
3. **Property** (tagged `heavy`): the random profiles of the region corpus, old against new on the heightmap.
4. **Goldens:** every multi-level profile program changes between its levels. Parse old and new: the laps are the same rings at the same Z and feed; only their start point and the moves between differ.
5. **Virtual machine:** the exit-criteria programs replayed; every level that stays down is offered as a resume point, and a run resumed there enters through cleared material only.
6. **Time:** the table above again from the built code.

## Other fed approaches: do not build (DF699)

What remains is the descent from the retract plane to the stock's top (2 mm by default) at a first level, a hole or an engraved line, at the plunge rate. Keeping the last 0.5 mm fed, a rapid for the rest would save:

| Plan                                   | Saving (estimate)                                  |
| -------------------------------------- | -------------------------------------------------- |
| Lid, 4 operations (24 hole approaches) | 5.4 s (1.9 %)                                      |
| Lid engraving; coaster engraving       | 2.8 s (1.7 %); 1.9 s (1.2 %)                       |
| Lid, 8 operations                      | 7.7 s (2.2 %), 4.2 s of it in profile levels above |
| Bracket, 6 operations                  | 8.7 s (0.7 %), 7.5 s of it in the profile          |
| Every other plan over 600 s            | under 0.1 %                                        |

Those 2 mm are the only clearance that covers what no model knows: a Z zero set too low, a thicker or bowed blank, a chip under the stock. At the plunge rate that error is a deeper plunge; as a rapid it is a broken tool. Who wants the time can lower the retract height, a setting that shows what it does. **Never sped up**, whatever the stock model says: the last part before contact, descents over a surface this operation did not cut itself, and any descent beside a part that may be loose.

## Links at the maximum feed: do not build (DF698)

**What the links are.** Most links of offset clearing step from ring to ring and cut the crescent between them. In the aluminium region pocket 217 of 405 links cut all the way, 53 in part and 135 not at all; in the aluminium rectangle 1 of 271 is air. Raising the cutting ones would overload the tool.

| Plan (estimates)                     |     Time | All links raised | Truly air      | Proven, 0.5 mm beside the tool | Lifted 0.2 mm, no side margin |
| ------------------------------------ | -------: | ---------------- | -------------- | ------------------------------ | ----------------------------- |
| Bracket, aluminium region            | 2525.9 s | 101.4 s (4.0 %)  | 65.1 s (2.6 %) | **22.2 s (0.9 %)**             | 43.8 s (1.7 %)                |
| Bracket, aluminium rectangle         | 2248.9 s | 41.3 s (1.8 %)   | 1.4 s (0.1 %)  | **0**                          | 0                             |
| Bracket, 6 operations                | 1297.9 s | 9.6 s (0.7 %)    | 3.7 s (0.3 %)  | **1.6 s (0.1 %)**              | 0                             |
| Bracket, 3 operations                |  551.8 s | 10.9 s (2.0 %)   | 5.9 s (1.1 %)  | **4.7 s (0.9 %)**              | 3.7 s (0.7 %)                 |
| Bracket, rest pocket                 |  137.9 s | 16.7 s (12.1 %)  | 16.7 s         | **7.5 s (5.4 %)**              | 8.1 s (5.9 %)                 |
| Bracket, rest pocket, other settings |  130.4 s | 9.2 s (7.1 %)    | 9.2 s          | **0**                          | −4.6 s (slower)               |
| Large wood plans                     |          | ≤ 0.2 %          | ≤ 0.2 %        | ≤ 0.2 %                        | ≤ 0.1 %                       |

**Why a margin costs so much.** These links run on the floor just cut, so there is no clearance below the tool: a Z zero 0.05 mm off between two tools makes the link a cut at the maximum feed. A lift of 0.2 mm (as [adaptive clearing's links](../plans/proposal-adaptive-clearing.md#linking-stay-down)) solves that but costs a stop, a lift and a drop on links that are mostly a few millimetres long. Beside the tool, a link starts or ends at a ring whose uncut wall stands exactly one tool radius away.

**The rule, if it is ever built.** Recorded so that it is not derived again. A link runs at the maximum feed only when all of this holds; else it keeps the cutting feed:

- **Cleared** means: the disc of the tool + 0.5 mm, over the whole link, meets no material above the link's Z − 0.2 mm in the stock **before the move**. The stock is SM-13's field, lowered move by move by this operation. Cells off the stock, unknown cells and cells next to a through slot count as material.
- The link is lifted 0.2 mm, is at least max(1 mm, R) long, and is faster after re-timing with its lift and drop.
- SM-13's other conditions hold: only operations proven to be cut ([DF691](../architecture/stock-model.md#air-cut-trimming-sm-13)), the workholding and holder envelopes clear, no entered or locked feed, top and bottom setups only.
- Never: over islands or tabs (they are material in the field), in a tile's re-entry, in a recut that relies on an as-cut claim.

Its oracles would be SM-13's: an independent heightmap with zero removal on every raised link, and mutations (one ring left out of the field, margin 0, one unproven operation).

**When to look again:** a real plan of the user's where the proven links are over 3 % of the time. Rest pockets are the candidates.

## Decisions

Taken for this draft, to confirm with it:

1. DF699 becomes "profile levels stay down"; speeding up fed approaches is dropped.
2. Proof by construction (the same operation cut it one level above), not by the stock model: the case that matters needs no more, and it cannot be wrong about an earlier operation, zero or blank.
3. No move gets a higher feed than today. The low entry is a rapid, not a fed move at the maximum feed, because every rapid is checked against material at export and on the virtual machine.
4. DF698 is closed as measured, like DF400 (2026-12-13).

## Open questions

1. **CM1 – Chips in deep slots.** The lift after each level also clears chips a little. Stay down at any depth? _Recommendation:_ yes, as the pockets do since DF241; no setting. Watch it in the first real profile cut over 2 D deep in aluminium.
2. **CM2 – Start point.** With ramps the start moves along the ring by the ramp's length at each level. Without a finishing pass the small marks at the starts spread out instead of lying above each other. Accept? _Recommendation:_ yes; a visible wall has a finishing pass.
3. **CM3 – Tabs.** Levels at the tabs keep today's lift. Should they get the low entry (rule 3) later? _Recommendation:_ not now; none of the measured profiles has tabs.
4. **CM4 – Resume points.** Build them for the levels that stay down in the same slice, for profiles and pockets? _Recommendation:_ yes, before the profile change is merged; else a run stopped at level 18 of 20 cuts 17 levels of air.
