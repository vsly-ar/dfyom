# Onion skin: a thin skin instead of tabs on through profiles

Status: accepted (2026-12-13: the user took every recommendation; drafted 2026-12-09, from the feature research of 2026-12-09, candidate 6; not built yet; decisions [OSQ1–OSQ7](#open-questions)) · Base: [design.md § Profile with tabs](design.md#profile-with-tabs), [design.md § Retained regions](design.md#retained-regions-tabs-and-fillets), [geometry.md § Cutting-operation framework](../architecture/geometry.md#cutting-operation-framework) · Plan: [plan-v0.1.md § Profile with tabs](plan-v0.1.md#profile-with-tabs), [proposal-plan-workbench.md § Pass types](../plans/proposal-plan-workbench.md#pass-types) · Run: [run-operations.md](run-operations.md) · Terms: [Onion skin, Skin pass](../glossary.md)

Plywood and MDF cut-outs on a spoilboard: instead of tabs, a through profile stops a thin **skin** (0.2–0.5 mm) above the bottom, so every part stays in the sheet while the program runs. Either a final **skin pass** cuts the skin at the end, with the parts held (vacuum, tape, screws, or the skin's own last grip), or the user frees the parts by hand (knife, sanding) with no tab stubs to clean up.

## Summary

- A through profile gets **Hold: Tabs | Onion skin** (today: tabs only). Onion skin replaces the tabs over the whole profile: a retained region one skin thick along the full slot.
- Optional **skin pass:** a new pass type `skin` of profiles, shared by every profile of the setup (one tool run), always **last in the setup**, so all parts are cut to the skin before any comes loose.
- Findings and Run say plainly when parts come loose: in the skin pass, or by hand after the run.

## Model

| Field            | Kind / values                                                                                                                          | Default         |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `skin`           | Absent = tabs (today). Present: `{ thickness, pass }`; tabs are not built (their fields are kept, so switching back restores them)     | absent          |
| `skin.thickness` | Length > 0, < the slot's material; measured up from the slot's bottom (the stock bottom, or what an earlier setup left, DF50, as tabs) | 0.3 mm / 0.012″ |
| `skin.pass`      | Boolean: add the `skin` pass in Plan                                                                                                   | `true`          |

- Only for **through** profiles (`outside` or `inside` without `depth`). A blind profile, a profile `on`, or an `inside` profile whose slot clears the whole opening (no offcut, [design.md](design.md#profile-with-tabs)) refuses `skin` (`model.invariant`, rule `skinNotThrough`).
- Absent `skin` keeps old records byte-identical; no `schemaVersion` change (pre-alpha rule).

## Geometry

- **`skin.pass: false`** – the skin is a **retained region** like a tab, the full slot footprint from its bottom up to `thickness` ([geometry.md](../architecture/geometry.md#cutting-operation-framework)). The design solid shows the part joined to its surround by the skin, and the loose-piece check finds no loose piece.
- **`skin.pass: true`** – the design solid is the finished part (no skin): the skin is a plan-time **stage**, as roughing stock is. Plan's in-process stock and the simulation keep the skin until the `skin` pass runs.

## Plan

- **Profile pass:** the cut depth of a skinned profile is `thickness − skin.thickness` measured as today (no `breakthrough`); depth levels as today, the last at the skin top. No tab lifts.
- **`skin` pass** (new type, [pass types](../plans/proposal-plan-workbench.md#pass-types)): targets skinned profiles of the setup, **shareable** (one tool run for all of them), ordered **after every other pass of the setup** (the order rule refuses moving it earlier, `skinLast`). It cuts the skin in **one level** on the part side of the slot, to the stock bottom + `breakthrough`, with the profile's tool by default; params: breakthrough, direction, feed scale (default 100 %), _entry ramp/plunge_. Part order: smallest parts first (they move first when freed).
- **Pause before it** (`skin.pause`, on by default when `pass`): one `M0 ;Skin pass next: check the hold-down` before the first skin cut, a [pause message](../architecture/grbl.md#pause-messages-hardening-df63), so the user can add tape or screws ([OSQ4](#open-questions)).
- **Feeds:** a full-width slot at a depth of the skin plus breakthrough: the calculator's slot engagement at that depth.

## Checks and findings

| Rule                      | Level   | When / text                                                                                                                                                                                    |
| ------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dfm.skinThin`            | warning | `thickness` < 0.2 mm / 0.008″, or less than the stock's flatness when a surface map exists ([run-surface.md](run-surface.md)): the tool may break through where the stock or spoilboard is low |
| `dfm.skinThick`           | warning | > 1 mm / 0.04″ without a skin pass: hard to free by hand                                                                                                                                       |
| `plan.skinLoose`          | info    | With a skin pass: "Parts come loose in the skin pass (setup n): hold them down" – the counterpart of tabs' "the piece comes loose at the last pass"                                            |
| `plan.skinByHand`         | info    | Without a skin pass: "Free the parts by hand after the run; the bottom keeps a 0.3 mm skin"                                                                                                    |
| `dfm.skinNotThrough`      | error   | As the model rule above                                                                                                                                                                        |
| existing `dfm.tabsUnused` | –       | Not raised while `skin` is set (tabs are off by design)                                                                                                                                        |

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
