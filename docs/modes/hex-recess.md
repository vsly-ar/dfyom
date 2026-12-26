# Hex nut recess on bolt holes

Status: implemented (hardening [DF180](../plans/archive/log-2026-11.md#df180), built on a branch 2026-11-30; decided by delegation under the developer's standing "take recommendations" (TG #341), the decisions below may be overturned) · Builds on: [design-v0.4.md § Hole feature](design-v0.4.md#hole-feature) (types, fastener table, expansion), [roughing.md](roughing.md) (roughing pass, rest by the operation, R3 clipping), [features.md](features.md) (A1–A6, owned shapes from [patterns.md](patterns.md#owned-shape-and-operations)), [plan-v0.4.md § Machining order v2](plan-v0.4.md#machining-order-v2) (tool runs) · Terms: [glossary.md](../glossary.md)

The developer (verbatim): "please implement 'hex recess' option for bolt holes, similar to how it's implemented in the 'cnc-code'. And I want the smaller tool (typ. 1/16" in my case) that cuts smaller radiuses for the hex nut, to be used as little as possible (basically just for the areas the main tool can't reach) because I want to preserve the tool life of the smaller tool, it cuts slower and makes more noise (because of the higher RPM)."

## What cnc-code does

cnc-code is the developer's own earlier project (one author, `vsly-ar`, no license file; the fastener values were already ported and relicensed for DFYOM, [design-v0.4.md § Fastener table](design-v0.4.md#fastener-table)). Its hole helper (`src/helpers/hole/`, doc `docs/helpers/hole.md` § The head) has a **hex recess** head type:

- **Sizes** (`heads.ts`): across flats = ISO 4032 nut width s + 0.2 mm clearance, depth = ISO 4032 m max, M1.6–M20; a rotation in degrees, counter-clockwise, 0 = two flats parallel to X.
- **Corner relief** (`section.ts` `hexCornerRelief`): an end mill leaves the six inside corners rounded to its radius r, and a nut's sharp corners would not go in, so the hexagon is cut wider across flats by r · (1 − sin 60°) per flat: just enough for the rounded corner to clear the nut's corner (0.21 mm per flat with a 1/8″).
- **Toolpath:** a `pocket` of the grown hexagon with a helix entry, cut before the hole; a recess narrower than the hole is skipped.
- **Smaller head tool:** with a head tool narrower than the hole tool (a 1/16″ for the corners), the hole is cut first and the head tool cuts only the **ring** between the hole and the hexagon (`hexRingIsland`: a round island 0.2 mm inside the hole). The small tool still goes round the whole ring at every level.

DFYOM keeps the sizes, the rotation and the relief, and goes one step further for the small tool: it cuts **only the six corners** the main tool cannot reach.

## Decisions

| Id   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HX-A | A fifth hole **type** `hexRecess` (as cnc-code's head type and DFYOM's `counterbore`), not a flag on another type: it has sizes of its own and expands differently. Clearance holes only (`tapDrillSimple`), round holes only (`notForSlot`).                                                                                                                                                                                                                                                                                                              |
| HX-B | **Sizes** `hexAcrossFlats`, `hexDepth`, `hexRotation`, `hexCornerRadius` ([§ Parameters](#parameters)); the fastener table gains the ISO 4032 nut's s and m. The cut hexagon is the across-flats size **plus the corner relief** of the corner radius, cnc-code's rule, so the corners clear the nut's corners whatever tool cuts them.                                                                                                                                                                                                                    |
| HX-C | **Two tools by default, through the roughing model:** the main tool clears the hexagon as a [roughing pass](roughing.md) (`<id>_hex_roughing`, walls and floor to size), the corner tool cuts the owned hex pocket (`<id>_hex`) **after it, on the rest only**. No new toolpath code: the pocket's [R3 rest clipping](roughing.md#implementation-r3) already cuts only the corner runs.                                                                                                                                                                    |
| HX-D | **No finishing ring for the corner tool.** The roughing leaves 0 on the walls, so the walls are finished by the main tool; a pocket whose roughing leaves **exactly 0 on the walls** defaults its finishing allowance to 0 (any pocket, [§ Rest only](#rest-only-the-corners)), and the corner tool's path is the six corner runs at the wall and nothing else. An entered finishing allowance in Plan still adds a finishing ring.                                                                                                                        |
| HX-E | **Main tool:** the hole's end mill when it fits (one tool fewer, as the [counterbore](design-v0.4.md#counterbore-tool)), else the largest end mill up to **0.8 × the cut across flats** (the general roughing share is 0.6; here the rest is only six small corners, so a bigger tool pays). A user choice locks it. The corner tool is the pocket's usual auto choice: the largest end mill that leaves no rest at the corner radius (1/16″ at 0.8 mm).                                                                                                   |
| HX-F | **The small tool is optional** (since v0.7 PW8: remove the hex pocket's Roughing pass in Plan, [notes](../plans/proposal-plan-workbench.md#implementation-pw8)): `hexRoughing: false` made the hex pocket one ordinary pocket cut by its own tool. To cut it with the main tool alone, set the corner radius to that tool's radius: the relief grows with it (0.43 mm per flat for a 1/4″) and the nut still drops in. Dog-bone corners are not offered: in a nut trap a dog-bone of the main tool's radius takes the material that stops the nut turning. |
| HX-G | **Order:** the drill stands on the hole's face to its full depth (not on the hex floor), so nothing ties it to the corner tool; [machining order v2](plan-v0.4.md#machining-order-v2) then runs the drilling first (drilling before pockets in a setup; a bored hole's end mill also roughs the hexagon in the same run), the main tool over every hole, then the corner tool **once** over every hole's corners (Clones are step-major).                                                                                                                  |
| HX-H | **Which side:** the recess is at the mouth on the hole's face, like every head. A nut trap on the underside is a bolt hole with a hex recess on the bottom face (a flipped setup), as for counterbores; no separate side field.                                                                                                                                                                                                                                                                                                                            |

## Parameters

Added to the [hole parameters](design-v0.4.md#parameters), `hexRecess` only (`notForType` otherwise):

| Parameter         | Kind   | Default                                                            | Rule                                                                                                                                                    |
| ----------------- | ------ | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hexAcrossFlats`  | length | table nut s + 0.2 mm / 0.008″ clearance (M5: 8.2 mm), else 1.6 × Ø | > `diameter` (`greaterThanDiameter`)                                                                                                                    |
| `hexDepth`        | length | table nut m max + `headSink` (M5: 4.9 mm), else 0.8 × Ø            | > 0; < `depth` for a blind hole (`lessThanDepth`)                                                                                                       |
| `hexRotation`     | angle  | 0°                                                                 | Counter-clockwise from +u; 0 = two flats parallel to u                                                                                                  |
| `hexCornerRadius` | length | 0.8 mm / 1/32″ (a 1/16″ end mill's radius fits)                    | > 0; < `hexAcrossFlats` / 4 (`cornerRadiusRange`); the cut grows by `hexCornerRadius` · (1 − sin 60°) on every flat                                     |
| `hexRoughing`     | –      | on                                                                 | Removed in v0.7 PW8: the main tool pass is the hex pocket's default Plan `rough` pass ([notes](../plans/proposal-plan-workbench.md#implementation-pw8)) |

`hexAcrossFlats` and `hexDepth` refill with the fastener as the other head sizes ([design-v0.4.md § Parameters](design-v0.4.md#parameters)); a hand edit shows `dfm.holeCustomSize`. Nut data in [`fastener/data.ts`](../../src/core/design/fastener/data.ts): ISO 4032:2012 s and m max, cross-checked with cnc-code's table.

## Expansion

`hexRecess` → in design order:

| Role           | Operation                                                                                                                                       |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `hex_roughing` | (with `hexRoughing`) roughing pocket: `roughing: true`, `roughingOf: <id>_hex`, `leave { wall: 0, floor: 0 }`, the hex pocket's shape and depth |
| `hex`          | pocket of the owned shape `<id>_hex` on the face, depth `hexDepth`, flat floor; with `hexRoughing` `roughingPass { wall: 0 }`                   |
| `drill`        | drilling on the face, `diameter`, `bottom`, `depth` from the face ([HX-G](#decisions))                                                          |

- **Owned shape `<id>_hex`** (A1 extended to shapes, as a pattern's `<id>_cells`): one polygon item, 6 sides, `diameter` = `hexAcrossFlats` + 2 · relief across flats, `cornerRadius` = `hexCornerRadius`, `rotation` = `hexRotation`, centred on the shape origin; the pocket places it at the hole centre (anchor centre). Clones move it with the pocket; mirrors mirror it.
- The pair follows the [roughing model](roughing.md#model) with ids by role: `roughingIdOf(<id>_hex)` = `<id>_hex_roughing` (it carries `roughingPass`), the roughing names its owner in `roughingOf`. The design's `syncRoughing` leaves feature-owned pairs alone; the expansion writes both.
- Field mapping (`fieldOf`): the pockets' `depth` → `hexDepth`, `shape.*` → `hexAcrossFlats`, the drill as for a simple hole.

## Rest only: the corners

- The roughing clears the hexagon opened by the main tool's radius, to size on walls and floor (`leave` 0/0). Its tool fit: it must enter the hexagon (rule `width`) and be at most `HEX_ROUGHING_SHARE` = 0.8 × the cut across flats (rule `roughingWidth`).
- The corner pocket's rings are pruned and clipped to the rest ([roughing.md § Implementation (R3)](roughing.md#implementation-r3)): its outer ring at its own radius from the wall keeps only the six corner runs; the flats lie within `REST_TOLERANCE` of the cleared region and are skipped.
- **Allowance 0 after a wall margin of 0 (any pocket):** a pocket whose `roughingPass.wall` is exactly 0 resolves an unset `finishAllowance` to 0. The roughing then cut the walls to size, a finishing ring would only re-cut them, and `plan.roughingWallThin` warned about exactly that configuration before. Plain pockets keep their default otherwise; an entered allowance wins.
- Feeds: each tool's own calculator values ([feeds-speeds.md](../architecture/feeds-speeds.md)); nothing new.
- **Measured** (M5, 8.2 mm across flats, 4.9 mm deep, 1/4″ main, 1/16″ corners, walnut; `plan/hex-recess.test.ts`): see [§ Implementation](#implementation).

## Tools and order

- `leaderOf` (design auto choice): the `hex_roughing` role follows the hole's `drill` role when that tool fits it (change reason `followsHole`), as the counterbore; a drill bit never fits a pocket, so a drilled hole's recess picks its own main tool.
- Plan: the roughing and the corner pocket are ordinary plan operations; machining order v2 groups tools into runs, so N holes (or a Clones of one) change to the corner tool once.

## Agent API

`design.hole.add` / `.update` gain `hexAcrossFlats`, `hexDepth`, `hexRotation`, `hexCornerRadius` (sources) (`hexRoughing` until v0.7 PW8: the main tool pass is a Plan `rough` pass, its tool `plan.operation.update { passes: [{ id, tool }] }`); `type` takes `hexRecess`. The owned operations' tools are set with `design.operation.tool.*` (`hole1_hex_roughing`, `hole1_hex`).

## UI

[ui.md § Hole inspector](../conventions/ui.md#hole-inspector): the Type control gains **Hex nut** (full name "Hex nut recess", icon `hole-hex-recess`: a hexagon around the bore, top view). Sizes: Diameter, Bottom/Depth, **Across flats**, **Recess depth**, **Hex rotation**, **Corner radius** (with an (i): the corner tool's radius), then the **Main tool first** switch with an (i): "A larger end mill clears the hexagon; the corner tool cuts only the six corners it leaves. Off: the corner tool cuts it all." The sources line adds "ISO 4032 nut". Tools: **Hex main tool** (`hex_roughing`), **Hex corners** (`hex`, with the note "Cuts only the corners the main tool cannot reach." while the switch is on), **Drill**. The section sketch draws the recess across flats like a counterbore, the nut a dashed silhouette on its floor ("M5 nut 0.2 mm below the face"). In the operation list the hex pockets show the hex icon.

## Tests

Hardening DF182: the owned names; 37 cloned recesses touching each other and past the stock edges cut nothing loose (roughing pockets build no solid, so a loose piece never names one); the corner tool's flute check (below) — `core/design/hex-recess.test.ts`; one grouped finding for cloned recesses — `Clones.test.tsx`, hidden e2e `hex-recess.e2e.ts`.

- **Corner tool flutes (DF182, checked):** the corner tool cuts the corners to the recess floor, so the [DF89 flute rule](../plans/archive/log-2026-11.md#df89) applies unchanged: depth ≤ flute length − 0.5 mm unless the shank is narrower than the cutter. A 1/16″ with 5 mm flutes and a 3/16″ shank does not cut an M5 recess (4.9 mm): its shank would sit ~1.6 mm into the corner walls. The warning is correct and kept.

- Core (`design/hex-recess.test.ts`): expansion and ids, table sizes M3–M12, inch defaults, the owned shape (relief, rotation), refusals (`notForType`, `greaterThanDiameter`, `lessThanDepth`, `cornerRadiusRange`, `notForSlot`, `tapDrillSimple`), `hexRoughing: false`, the main tool following the hole's end mill, Clones.
- Plan (`plan/hex-recess.test.ts`): M5 with a 1/4″ main tool, a 1/16″ corner tool and a Ø 5.5 drill: three tool runs, the corner tool only at the corners (every cutting move within 2 mm of a hexagon corner, no finishing pass, under 30 % of the 1/16″'s length alone and 40 % of its time, under 25 mm per level), heightmap oracle (nothing the corner tool reaches is left, no gouge), the GRBL export streams to Idle (golden `__golden__/hex-recess-m5.nc`); four holes change to the corner tool once.
- UI: `HoleInspector` component test with axe (Hex type, fields, switch), hidden e2e `hex-recess.e2e.ts`.

## Implementation

Built 2026-11-30 ([hardening DF180](../plans/archive/log-2026-11.md#df180)).

- **Model:** [`hole.ts`](../../src/core/design/hole.ts) (`hexRecess` head, `expandHexRecess`, `holeShapes`, `hexRelief`), [`hole-commands.ts`](../../src/core/design/hole-commands.ts) (params, refill), nut columns in [`fastener/data.ts`](../../src/core/design/fastener/data.ts), the owned `<id>_hex` shape in [`shape.dto.ts`](../../src/core/design/shape.dto.ts) and `shapesOptional` in [`feature.ts`](../../src/core/design/feature.ts) (a hole owns a shape only as a hex recess). Optional fields only, no schema bump.
- **Tools:** `leaderOf` in [`tool-commands.ts`](../../src/core/design/tool-commands.ts); `HEX_ROUGHING_SHARE` in [`tool-fit.ts`](../../src/core/geometry/tool-fit.ts), passed as the pocket geometry's `roughingShare` by [`geometry-input.ts`](../../src/core/design/geometry-input.ts).
- **Allowance 0 (HX-D):** `resolveStrategy` in [`strategy.ts`](../../src/core/plan/strategy.ts).
- **UI:** [`HoleInspector.tsx`](../../src/renderer/src/modes/design/HoleInspector.tsx), [`hole-view.ts`](../../src/renderer/src/modes/design/hole-view.ts), [`hole-section.ts`](../../src/renderer/src/viewport/hole-section.ts), icon `hole-hex-recess`.
- **Measured** (M5, walnut, `plan/hex-recess.test.ts`; re-measured 2026-12-04 for [DF220 A5](plan-v0.3.md#smaller-helix-before-a-polygon-ramp-df220-a5)): the 1/4″ cuts 140 mm in 8 s (it nearly fills the 8.4 mm hexagon: a Ø 2.06 entry helix at the inside-arc feed and a small ring; before A5 a ramp along the hexagonal ring at the full feed, 117 mm in 3 s by the estimate, while the virtual machine's planner time of the whole program stays 45 s: the old ramp crawled through its corners); the 1/16″ cuts **254 mm in 15 s**, 11 levels × 22 mm: the six corner runs and the links between them, no finishing ring. The 1/16″ alone (`hexRoughing: false`) cuts 900 mm in 47 s (905 mm in 43 s when first measured, before the arc slices), so the corner tool does **28 % of the length and 33 % of the time** it would alone, and removes the corner rest only: 6 × 0.0538 · (R² − r²) ≈ 3.0 mm² of the hexagon's 61.3 mm² (**5 % of the material**). Its length cannot fall below the main tool's here: the main tool's path is tiny because it fills the recess, and the corner tool must still visit six corners on every level of its own stepdown (0.45 mm by the calculator); a larger stepdown in Plan shortens it further.
- **Plan order:** drill, 1/4″, 1/16″ (drilling first in the setup); with several holes one change to each tool. Plan rows read "Bolt hole 1 · hex recess roughing" and "Bolt hole 1 · hex recess" (hardening DF182: readable role names, `roleName` in `core/design/feature.ts`; a name stored with the raw key still follows a rename).
