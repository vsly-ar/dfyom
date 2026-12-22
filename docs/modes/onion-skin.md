# Onion skin: a thin skin instead of tabs on through profiles

Status: accepted (2026-12-13: the user took every recommendation; drafted 2026-12-09, from the feature research of 2026-12-09, candidate 6; built 2026-12-14; decisions [OSQ1–OSQ7](#open-questions)) · Base: [design.md § Profile with tabs](design.md#profile-with-tabs), [design.md § Retained regions](design.md#retained-regions-tabs-and-fillets), [geometry.md § Cutting-operation framework](../architecture/geometry.md#cutting-operation-framework) · Plan: [plan-v0.1.md § Profile with tabs](plan-v0.1.md#profile-with-tabs), [proposal-plan-workbench.md § Pass types](../plans/proposal-plan-workbench.md#pass-types) · Run: [run-operations.md](run-operations.md) · Terms: [Onion skin, Skin pass](../glossary.md)

Plywood and MDF cut-outs on a spoilboard: instead of tabs, a through profile stops a thin **skin** (0.2–0.5 mm) above the bottom, so every part stays in the sheet while the program runs. Either a final **skin pass** cuts the skin at the end, with the parts held (vacuum, tape, screws, or the skin's own last grip), or the user frees the parts by hand (knife, sanding) with no tab stubs to clean up.

## Summary

- A through profile gets **Hold: Tabs | Onion skin** (today: tabs only). Onion skin replaces the tabs over the whole profile: a retained region one skin thick along the full slot.
- Optional **skin pass:** a new pass type `skin` of profiles, shared by every profile of the setup (one tool run), always **last in the setup**, so all parts are cut to the skin before any comes loose.
- Findings and Run say plainly when parts come loose: in the skin pass, or by hand after the run.

## Model

| Field            | Kind / values                                                                                                                                     | Default         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `skin`           | Absent = tabs. Present: `{ thickness, pass, pause }`; tabs are not built (their fields are kept and not checked, so switching back restores them) | absent          |
| `skin.thickness` | Length > 0, < the stock along the profile's normal; measured up from [the bottom as the earlier setups leave it](#the-skins-bottom)               | 0.3 mm / 0.012″ |
| `skin.pass`      | Boolean: a [skin pass](#plan) cuts the skin at the end of the setup; `false`: it stays, the user frees the part by hand                           | `true`          |
| `skin.pause`     | Boolean: a program pause before the skin pass (unused without one)                                                                                | `true`          |

- Only for **through** profiles (`outside` or `inside` without `depth`). A blind profile, a profile `on`, or an `inside` profile whose slot clears the whole opening (no offcut, [design.md](design.md#profile-with-tabs)) refuses `skin` (`model.invariant`, rule `skinNotThrough`). A named or turned opening that its slot covers is accepted: its width is a 2D-layer check, and the skin then covers the whole opening.
- A profile on a user plane refuses it (the slot's bottom is oblique there, as for tabs, [stock-model.md](../architecture/stock-model.md#features-on-a-plane-df405df408)).
- **Bevels from below:** a chamfer or fillet of the profile's bottom edge, or of the stock outline on that face, runs along the skin and would free the part in the middle of a setup: refused whichever comes second (rule `skinBevel`). Breaks of the top edge are free; their tool stays above the skin.
- Clones, patterns of profiles, split pieces (from the source's outline) and the Test fit coupon carry `skin` along.
- Absent `skin` keeps old records byte-identical; no `schemaVersion` change (pre-alpha rule).

## Geometry

- **`skin.pass: false`**: the profile is read as a **blind** one that ends at the skin's top (`skinTopDepth`, [`through-depth.ts`](../../src/core/geometry/through-depth.ts)), so every reader of a blind cut (tool reach, material bands, in-process stock, toolpaths) leaves the skin without a rule of its own. The design solid shows the part joined to its surround, and the loose-piece check finds no loose piece. It still counts as the part's outline (`outlinesPart`: waste, edge heights, part outline).
- **`skin.pass: true`**: the design solid is the finished part (no skin): the skin is a plan-time **stage**, as roughing stock is. The loose-piece check joins the pieces a skinned profile separates (they hang together until the skin pass), and reports only what nothing holds.
- **Retained region:** either way the slot footprint one skin thick is checked as tabs are (`dfm.retainedRemoved`, region `skin`): another operation that cuts it frees the part early. Another skin pass does not count, it runs at the end too.
- `skin` crosses the worker boundary in `ProfileGeometrySchema` (typed against `ProfileSkin`, so a missing field does not compile).

### The skin's bottom

Hardening DF964, the skin's counterpart of the tabs' [DF953](plan-v0.2.md#material-removed-by-earlier-setups). The slot's bottom is its through depth: only what earlier setups cleared under the **whole** slot raises it. A facing inside a part frame or a pocket up to the outline does not, but the part the skin holds then has a higher bottom: before DF964 a 0.3 mm skin after a 0.5 mm facing was cut through 0.2 mm above the part's bottom, and the part was loose before the pause.

- **Measure:** `tabLifts` takes the deepest opposite clearing of the earlier setups that reaches any of the slot or 0.1 mm into the part along it. The skin's top is `thickness + lift` above the slot's bottom (`skinHeight`); the slot's depth, and the skin pass's, do not change.
- **One height per profile:** the skin is **nowhere thinner than set**. Where the bottom is lower (waste still on the raw bottom, a pocket under part of the slot) it is thicker, by up to the lift. The skin pass cuts a thick one in levels of its stepdown; freed by hand, `dfm.skinThick` counts the full height. A deep pocket under the slot makes it nearly as thick as the pocket is deep, so the slot is hardly cut before the skin pass: the plan says so with the real thickness (`plan.skinThick`, DF1214) and names [tabs](design.md#profile-with-tabs), which each stand on the bottom at their own place. A skin that follows the bottom does not exist.
- **Order:** the design reads the default setup order, the plan its own, for the skin's top and for what the skin pass finds cut. A skin that **stays** after the run (no skin pass in the plan, or one switched off) also counts what **later** setups clear (`beforeStaying`): it is thicker until they run and as set at the end. One with a skin pass counts of them only what is [already cut](cut-state.md) (DF971) and is gone before the rest; a later setup then works on a loose part (`plan.cutoutBeforeSetup`).
- **What follows it:** the profile's toolpath (so the program and the simulation), its roughing, the kept skin's solid and the retained region, the tip room of a bevel on the profile's edge. A pocket open at a part frame stays closed down to the skin ([DF970](../plans/proposal-stock-and-part.md#what-holds-the-part-df970)).
- **No room** (`skinsGone`): a clearing that leaves no more than the skin's thickness is not counted, so the profile cuts through there. Never silently: `plan.skinGone` in the plan, `dfm.skinThick` in the design (a clearing through the whole stock: `dfm.retainedRemoved`). When the whole slot has no room, the toolpath is refused as well.
- Without the 2D port only whole facings count.

## Plan

Code: [`skin.ts`](../../src/core/plan/passes/skin.ts) (the machining view, the pause, the findings), [`skin-order.ts`](../../src/core/plan/passes/skin-order.ts) (parts by area).

- **Profile pass:** in the machining view a skinned profile is a blind one down to the skin's top (no `breakthrough`); depth levels, finishing and roughing passes as on any blind profile, the last at the skin's top. No tab lifts.
- **`skin` pass** (type of its own, [pass types](../plans/proposal-plan-workbench.md#pass-types)): one per setup, its targets all the setup's profiles with `skin.pass`. Planning adds it and keeps it in step with the design; it can be switched off (`plan.skinByHand` then says what stays) but not removed, and is **always last**: an order that puts any pass after it is refused (`skinLast`). It cuts to the stock bottom + `breakthrough`. Params: breakthrough, direction, entry, ramp angle, feeds and an optional tool of its own ([OSQ5](#open-questions)); what is not set is the profile's.
- **Machined as** one operation per part, `<op>_skin` (as a roughing pass's `<op>_rough`), so the program, Run's list, the run record and a resume know each part's skin by itself.
- **Counts on the profile only when that is cut** ([DF691](run-operations.md#starting-past-an-unfinished-operation-hardening-df691)): with the profile cut before it or proven, the skin goes in one level; else the same pass cuts down from the stock top in the usual levels.
- **Pause before it** (`skin.pause`, on when any part the rest of the pass frees asks for it): spindle off, up to the clearance height, `M0 ;Skin pass next: check the hold-down` ([pause messages](../architecture/grbl.md#pause-messages-hardening-df63)), then every mode and the spindle stated again. A manual spindle's message starts with "Stop the spindle." and the set-speed stop follows. A program that starts in the middle of the skin pass stops before its first cut too.
- **Feeds:** the profile's with its tool; with a tool of its own, that pass's.
- A **tiled** setup makes no skin pass (no tile knows the part is whole before the last): the skins stay, `plan.skinByHand` says so.

### What keeps a freed part from being hit

A part is loose from the moment its ring closes, with the tool still in the slot beside it. So:

1. **Order:** by the area the profile encloses, smallest first. An opening or a part inside another always comes before the one around it: nothing is cut in a part that is already loose. The rest hang on their own skins meanwhile ([OSQ7](#open-questions)).
2. **One ring.** The skin is cut one tool wide, on the part side of the slot. A second ring, in a slot wider than the tool, would run beside a part that the first one freed; the offcut side keeps the rest of its skin.
3. **End of the ring:** the entry ramp is in the slot, over the skin; the ring closes over the ramp with nothing left to cut beside the freed part, and the tool goes straight up. No lead-out, no finishing lap, no spring pass.
4. **Links** between parts are at the clearance height, also where other links stay low ([safe-links.md](safe-links.md)).

What it cannot do: a part that tips or lifts can still touch the tool in the last millimetres of its own ring. That is what the pause and the hold-down are for.

## Checks and findings

| Rule                      | Level   | When / text                                                                                                                                                                                                                                                                  |
| ------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dfm.skinThin`            | warning | `thickness` < 0.2 mm / 0.008″: the tool may break through where the stock or spoilboard is low (a surface map is run data the design does not see, so it is not compared)                                                                                                    |
| `dfm.skinThick`           | warning | > 1 mm / 0.04″ (with its [lift](#the-skins-bottom)) without a skin pass: hard to free by hand; or the skin reaches the stock face (an earlier setup left no more under the slot)                                                                                             |
| `plan.skinLoose`          | info    | With a skin pass, unless a surface (tape, vacuum, glue) holds them: "Parts come loose in the skin pass (setup n): hold them down" – the counterpart of tabs' "the piece comes loose at the last pass"                                                                        |
| `plan.skinByHand`         | info    | Without a skin pass: "Free the parts by hand after the run; the bottom keeps a 0.3 mm skin"                                                                                                                                                                                  |
| `plan.skinGone`           | warning | Another setup leaves no more than the skin at a place of the slot or the part's wall: "Another setup leaves only 0.2 mm at the slot, no room for the 0.3 mm skin: the part comes loose there"                                                                                |
| `plan.skinThick`          | warning | DF1214: with a [lift](#the-skins-bottom), a skin over 1 mm / 0.04″, with a skin pass or without: "The skin is up to 7.5 mm thick, not 0.3 mm: another setup cuts 7.2 mm deep under the slot … Hold the part with tabs instead". `params`: `height`, `thickness`, `lift` (mm) |
| existing `dfm.tabsUnused` | –       | Not raised while `skin` is set (tabs are off by design)                                                                                                                                                                                                                      |

Findings appear on the profile (Design) and in Plan's findings, grouped as other findings ([plan-v0.1.md](plan-v0.1.md#plan-record)).

## Run

- The **operations list** ([run-operations.md](run-operations.md)) shows the skin pass as a row per part, "Profile 1 · skin", last and in cutting order, so the user sees it come, may stop before it and start at any of them.
- The pause before it is a normal program pause with its message. An [air pass](run-air-pass.md) keeps it.
- **Cut state** ([cut-state.md](cut-state.md#onion-skin)): a run that stops before the skin pass marks the profiles cut **to the skin** (`toSkin`); the plan then holds only their skin pass. The skin counts as cut only when a run finished it, or the user says so.
- **The same piece or a new one:** a start at the skin pass counts on the profiles only when the run record proves them in this piece; on a new piece the program cuts down in levels from the top ([Plan](#plan)).
- **Simulation** ([run-simulation.md](run-simulation.md)): the simulated stock keeps the skin until the skin pass; with no skin pass the parts stay attached in the view.

## With other features

| Feature                                                                                     | With an onion skin                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Depth levels that stay down, lead-ins, finishing and spring passes, roughing of the profile | Work; all end at the skin's top. Adaptive widening is not used on a skinned profile                                                                                                           |
| Chamfers, fillets on the top edge, walls around them                                        | Work; they run before the skin pass, their tips stay above the skin                                                                                                                           |
| Chamfers, fillets on the bottom edge                                                        | Refused, rule `skinBevel` ([Model](#model))                                                                                                                                                   |
| Pass sharing                                                                                | The skin pass is shared by the setup's profiles by itself; the profiles' other passes share as before                                                                                         |
| Clones, patterns, split pieces, Test fit coupon                                             | Carry the skin; a clone group's skins are one operation. Outside profiles are cloned with their skin (FR5)                                                                                    |
| Two-sided jobs                                                                              | Work; planning puts the side that frees last. Moved before another setup it warns (`plan.cutoutBeforeSetup`): a setup after a skin pass works on loose parts                                  |
| Tiling                                                                                      | The skins stay, to be freed by hand ([Plan](#plan))                                                                                                                                           |
| User planes (tilted setups)                                                                 | Refused ([Model](#model)): the bottom of the slot is oblique there                                                                                                                            |
| Workholding                                                                                 | Clamps, devices and plates are checked against the skin pass's own moves and depth. Parts no item holds: `plan.skinLoose` with the pause, the warning `plan.workholding.partLoose` without it |
| Surface map, air pass                                                                       | Work, the pause kept                                                                                                                                                                          |
| Corner reliefs                                                                              | Not built yet; a relief must end at the skin's top in the profile and go through in the skin pass                                                                                             |

## UI

- **Design, profile inspector:** the group Tabs is **Hold**, with "Hold with" **Tabs | Onion skin** on through profiles `outside` or `inside`. Onion skin shows Skin thickness, "Skin pass" and, with one, "Pause before". Switching back shows the tabs as they were.
- **Design, a profile already cut:** "Skin cut" under "Already cut" says whether its skin is gone ([cut state](cut-state.md#onion-skin)).
- **Plan, Passes tab** ([`SkinPass.tsx`](../../src/renderer/src/modes/plan/workbench/SkinPass.tsx)): the skin pass is last in each profile's list, with its enable box, the profiles it covers, its tool ("Profile's tool" or a flat or bull nose end mill of the library) and its direction, entry, ramp angle and breakthrough. The drawing, presets and statistics are those of its own cut. With a tool or a preset of its own, the Feeds tab holds its feeds; else it cuts with the profile's.
- **Plan, Pass order:** the skin pass is listed last; moving it is refused.
- **Run:** [above](#run); the marks of a finished run name a profile whose skin is left "Profile 1 · to the skin".

## Agent API

`skin` on `design.profile.add/update` (one optional object, `null` for tabs again); `skinsCut` beside `alreadyCut` on `design.part.update`; the `skin` pass in the plan pass commands as any pass type (`tool: null` for the profile's). The plan summary gives each profile's `skinMetrics` beside its `metrics`. `tools/list` grew 0.7 K (the design said 0.2 K): the object is in three tools ([llm-api.md](../architecture/llm-api.md)).

## Testing

- **Oracle** ([`skin.fixture.ts`](../../src/core/plan/skin.fixture.ts)): a sheet is planned by the commands, its toolpaths made behind the worker's zod schemas, its program exported; then only the program's text is read. Its moves sweep a height field of the sheet: the deepest point before the pause, the pieces the sheet falls into, and every point where the tool is over a part already loose.
- `onion-skin-faced.test.ts` (plan): both setups' programs swept, the skin measured between the two faces ([the skin's bottom](#the-skins-bottom)).
- `onion-skin.test.ts` (design): model, solid, checks. `onion-skin-plan.test.ts`, `onion-skin-combinations.test.ts` (plan): order, depth, links, every row of [the table above](#with-other-features). `onion-skin-run.test.ts` (run): marks, the next program, starts.

## Builds on

- Tabs as retained regions: [`src/core/toolpath/tabs.ts`](../../src/core/toolpath/tabs.ts), the profile request [`src/core/toolpath/requests/profile.ts`](../../src/core/toolpath/requests/profile.ts), `operation.ts` (`tabs`).
- Pass model and order: `src/core/plan/passes/` (registry, derive, share) of the plan workbench.
- Loose-piece check (`decompose()`, [geometry.md](../architecture/geometry.md#evaluation-checks)); run operations and cut marks (`src/core/run/cut-marks.ts`).

## Slices and effort

Overall **S** (≈ 2 small slices).

| Slice | Scope                                                                                            | Effort |
| ----- | ------------------------------------------------------------------------------------------------ | ------ |
| OS1   | `skin` without a skin pass: retained region, profile depth, findings, inspector Hold, agent args | S      |
| OS2   | The shared `skin` pass last in the setup, the pause, Run operations row, cut state               | S      |

## Open questions

Answered 2026-12-13: the user took the recommendation of every row.

| Id   | Question                          | Options                                                                 | Recommendation                                                                                 |
| ---- | --------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| OSQ1 | Tabs and skin together?           | (a) one or the other; (b) both (tabs taller than the skin)              | **(a):** simpler to explain; tabs plus a skin pass is what tabs already do                     |
| OSQ2 | Default thickness                 | (a) 0.3 mm; (b) 0.5 mm; (c) from the material                           | **(a)** for sheet goods on a faced spoilboard; the warning covers uneven stock                 |
| OSQ3 | Skin pass on by default?          | (a) yes; (b) no (free by hand)                                          | **(a):** parts come out finished; the pause before it gives the moment to hold them            |
| OSQ4 | Pause before the skin pass        | (a) on by default; (b) off                                              | **(a):** the one moment parts start to move; the user turns it off once their hold-down is set |
| OSQ5 | Skin pass tool                    | (a) the profile's tool; (b) any tool (a down-cut bit for clean bottoms) | **(a) by default, (b) allowed** as any pass's tool (one tool change)                           |
| OSQ6 | Skin pass on non-through profiles | (a) no; (b) yes as a finish-to-depth pass                               | **(a):** a blind profile has nothing to free                                                   |
| OSQ7 | Order of parts in the skin pass   | (a) smallest first; (b) the profile order                               | **(a):** small parts move first when freed; big ones keep the sheet stiff longest              |
