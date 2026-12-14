# Onion skin: a thin skin instead of tabs on through profiles

Status: accepted (2026-12-13: the user took every recommendation; drafted 2026-12-09, from the feature research of 2026-12-09, candidate 6; model and geometry built 2026-12-14, the rest in progress; decisions [OSQ1–OSQ7](#open-questions)) · Base: [design.md § Profile with tabs](design.md#profile-with-tabs), [design.md § Retained regions](design.md#retained-regions-tabs-and-fillets), [geometry.md § Cutting-operation framework](../architecture/geometry.md#cutting-operation-framework) · Plan: [plan-v0.1.md § Profile with tabs](plan-v0.1.md#profile-with-tabs), [proposal-plan-workbench.md § Pass types](../plans/proposal-plan-workbench.md#pass-types) · Run: [run-operations.md](run-operations.md) · Terms: [Onion skin, Skin pass](../glossary.md)

Plywood and MDF cut-outs on a spoilboard: instead of tabs, a through profile stops a thin **skin** (0.2–0.5 mm) above the bottom, so every part stays in the sheet while the program runs. Either a final **skin pass** cuts the skin at the end, with the parts held (vacuum, tape, screws, or the skin's own last grip), or the user frees the parts by hand (knife, sanding) with no tab stubs to clean up.

## Summary

- A through profile gets **Hold: Tabs | Onion skin** (today: tabs only). Onion skin replaces the tabs over the whole profile: a retained region one skin thick along the full slot.
- Optional **skin pass:** a new pass type `skin` of profiles, shared by every profile of the setup (one tool run), always **last in the setup**, so all parts are cut to the skin before any comes loose.
- Findings and Run say plainly when parts come loose: in the skin pass, or by hand after the run.

## Model

| Field            | Kind / values                                                                                                                                           | Default         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `skin`           | Absent = tabs. Present: `{ thickness, pass, pause }`; tabs are not built (their fields are kept and not checked, so switching back restores them)       | absent          |
| `skin.thickness` | Length > 0, < the stock along the profile's normal; measured up from the slot's bottom (the stock bottom, or what an earlier setup left, DF50, as tabs) | 0.3 mm / 0.012″ |
| `skin.pass`      | Boolean: a [skin pass](#plan) cuts the skin at the end of the setup; `false`: it stays, the user frees the part by hand                                 | `true`          |
| `skin.pause`     | Boolean: a program pause before the skin pass (unused without one)                                                                                      | `true`          |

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

## Plan

- **Profile pass:** the cut depth of a skinned profile is `thickness − skin.thickness` measured as today (no `breakthrough`); depth levels as today, the last at the skin top. No tab lifts.
- **`skin` pass** (new type, [pass types](../plans/proposal-plan-workbench.md#pass-types)): targets skinned profiles of the setup, **shareable** (one tool run for all of them), ordered **after every other pass of the setup** (the order rule refuses moving it earlier, `skinLast`). It cuts the skin in **one level** on the part side of the slot, to the stock bottom + `breakthrough`, with the profile's tool by default; params: breakthrough, direction, feed scale (default 100 %), _entry ramp/plunge_. Part order: smallest parts first (they move first when freed).
- **Pause before it** (`skin.pause`, on by default when `pass`): one `M0 ;Skin pass next: check the hold-down` before the first skin cut, a [pause message](../architecture/grbl.md#pause-messages-hardening-df63), so the user can add tape or screws ([OSQ4](#open-questions)).
- **Feeds:** a full-width slot at a depth of the skin plus breakthrough: the calculator's slot engagement at that depth.

## Checks and findings

| Rule                      | Level   | When / text                                                                                                                                                               |
| ------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dfm.skinThin`            | warning | `thickness` < 0.2 mm / 0.008″: the tool may break through where the stock or spoilboard is low (a surface map is run data the design does not see, so it is not compared) |
| `dfm.skinThick`           | warning | > 1 mm / 0.04″ without a skin pass: hard to free by hand; or the skin reaches the stock face (an earlier setup left no more under the slot)                               |
| `plan.skinLoose`          | info    | With a skin pass: "Parts come loose in the skin pass (setup n): hold them down" – the counterpart of tabs' "the piece comes loose at the last pass"                       |
| `plan.skinByHand`         | info    | Without a skin pass: "Free the parts by hand after the run; the bottom keeps a 0.3 mm skin"                                                                               |
| existing `dfm.tabsUnused` | –       | Not raised while `skin` is set (tabs are off by design)                                                                                                                   |

Findings appear on the profile (Design) and in Plan's findings, grouped as other findings ([plan-v0.1.md](plan-v0.1.md#plan-record)).

## Run

- The **operations list** ([run-operations.md](run-operations.md)) shows the skin pass as its own row, "Skin pass · 6 parts", so the user sees it come and may stop before it ("Stop operation" marks the skinned profiles cut to the skin, the skin pass not done).
- The pause before the skin pass is a normal program pause with its message.
- **Cut state** ([cut-state.md](cut-state.md)): a run that stops before the skin pass marks the profiles cut **to the skin**; a recut plans the skin pass only.
- **Simulation** ([run-simulation.md](run-simulation.md)): the simulated stock keeps the skin until the skin pass; with no skin pass the parts stay attached in the view.

## UI (sketch)

Profile inspector, group Tabs becomes **Hold**: a segmented control **Tabs | Onion skin**. Onion skin shows Thickness, "Skin pass" (switch) and "Pause before" (switch). Plan's pass list shows the shared `Skin pass` last in the setup with the profiles it covers.

## Agent API

`skin` on `design.profile.add/update` (one optional object); the `skin` pass in the plan pass commands as any pass type. ≤ 0.2 K of `tools/list`.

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
