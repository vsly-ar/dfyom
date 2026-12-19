# Proposal: margins on the slope finish (stop short of chosen sides)

Status: implemented (accepted 2026-12-18, PMQ1–PMQ4 taken as (a): no reply in 10 min to TG #1071; PM1–PM3 done 2026-12-18; hardening [DF891](hardening-log.md#intake-rows), done; the clearing's own gap found on the way: [DF903](hardening-log.md#intake-rows), done; what was left of the refusal: [DF904](hardening-log.md#intake-rows), done: the slope pass takes the steps in layers, [sloped-floor.md § Taking the steps](../modes/sloped-floor.md#taking-the-steps-df904)) · Stage: 6, the UX round ([next.md](next.md)) · Builds on: [sloped-floor.md § Finishing: the slope pass](../modes/sloped-floor.md#finishing-the-slope-pass), [safe-links.md § Material check](../modes/safe-links.md#material-check-df224), [proposal-plan-workbench.md § Pass model](proposal-plan-workbench.md#pass-model-core-headless), [ui.md § Warnings and DFM](../conventions/ui.md#warnings-and-dfm) · Related: hardening DF715 (a bevel stopped short of a step), [proposal-plane-placement.md](proposal-plane-placement.md) (DF890, the same part) · Terms: [glossary.md](../glossary.md)

The user's report (TG #1048, the 40_clamp part): the 90° V-bit's slope finish is (rightly) refused where it would meet uncut material, and the plan offers no way out short of cutting the profile from the other side first. Let the pass stop and turn around a set distance before chosen ends or edges, leaving them to a later operation.

## The case

On the clamp's bottom setup the pocket **Slope** (`pocket1`, 70 × 13 mm, a 45° floor on `plane1` that breaks out through the far face) has a slope pass with the 90° V-bit 1/4" (`slopeTool`: its flank matches 45°, flank passes). The cone is only R ≈ 3.2 mm tall; the slope falls to the full 10.1 mm. Where the passes run beside material the bottom setup leaves standing (the pocket's ends, stock the top setup's profile removes later), the tool goes deeper than its cone beside it, so the shank would rub it. The material check refuses the pass: **Cut under uncut material**. The only way out today is to reorder setups or reshape the pocket.

**Reproduced** (2026-12-18, `e2e/fixtures/clamp-40.dfyom`, the explanation above was inferred): the refusal is the slope pass's second row, not the pocket's ends. Pocket 1 is 82 × 13 on `facing2.floor` (Z −0.4), the plane falling 45° to its open front side (the stock edge, v = 0 in the bottom face's frame, Z −7.9 there). Its clearing (Ø 6.22 flat, 0.2 mm allowance) cuts one level, Z −2.44, and no deeper: every lower level's strip between the stock edge and the slope is narrower than the tool plus its allowance (`slopeRoughRequest` skips a level whose inset is empty). The V-bit (Ø 6.35, cone 3.175 tall) then runs three rows across the slope at Z −3.58, −5.74 and −7.90. The first hit is the link down to row 2 at its left end (X 0.001 Y 2.261 Z −5.737, material −2.44, limit −2.56): the clearing's floor stands 3.3 mm over the tip, above the cone, along the whole row. A margin at the row ends cannot clear it; one at the foot (Front, 2.5 mm) drops the deep rows and does. So **Add margin** searches the sides (below) instead of taking the one nearest the hit. That the clearing stops at the first level on a narrow open-sided slope is its own issue (hardening DF903, done 2026-12-18: the clearing now cuts −2.44, −4.48 and −6.52; the pass was still refused there, by the steps' corners over the cone, and needed 2.5 mm at Front; since DF904, done 2026-12-18, the slope pass takes the steps in layers first and the clamp needs no margin).

## What exists

| Area            | Today                                                                                                                                                                                                                              | Missing                             |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Generator       | `generateSlopeFinish` (`core/toolpath/slope-finish.ts`): rows across (along the hinge) or along the fall over the tool-centre area (`input.operation.area`, `flattenRegion`), `TRIM` inside it, zigzag, links down when inside     | Ends or rows short of a chosen side |
| Params          | `resolveDecor` (`core/plan/passes/decor.ts`) for `slope`: `angle`, `scallop`, `stockAxial` (`DecorStrategy`, `core/toolpath/decorative.ts`); tool rules `slopeIssues`/`slopeTool` (`core/plan/passes/slope.ts`)                    | A margin                            |
| Refusal         | `materialCheck` (`core/toolpath/material-check.ts`, the cutting-height rule) → `materialFindings` (`core/plan/material-check.ts`): error `plan.check`, rule `cutIntoMaterial`, params `x y z material role`; the export refuses it | A fix                               |
| One-click fixes | `finding-fixes.ts` (renderer, DF300): `slopeSteps` → **Add slope finish**, spindle, feed, roughing; one undo step per group                                                                                                        | **Add margin**                      |
| Stock           | The simulation and the material check sweep the toolpaths (Z-dexel, tri-dexel); design readers see the flat floor at its shallowest point (SF6)                                                                                    | A note of what the margin leaves    |

## Design

### Options considered

| Option                       | For                                                                | Against                                                                             |
| ---------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| One number, both pass ends   | One field                                                          | Leaves a strip at an end that needed none; cannot stop short of the top or the foot |
| **One number, chosen sides** | One field and a side picker; the fix can choose only the sides hit | A side picker to learn                                                              |
| A number per side            | Different widths per side                                          | Four fields for a rare need; the fix rarely needs two widths                        |
| Per outline edge (picked)    | Exact on any outline                                               | Picking in the view for a plan param; an edge's id changes with the shape           |

### The parameter

Two params on the **slope pass** (plan, not design: leaving a strip is a machining choice; [PMQ1](#questions-for-the-user)):

| Param         | Meaning                                                                                                         | Default  |
| ------------- | --------------------------------------------------------------------------------------------------------------- | -------- |
| `margin`      | How far short of the region's side the tool stops (mm, horizontal, from the outline)                            | **0 mm** |
| `marginSides` | The sides it applies to: any of `uMin`, `uMax`, `vMin`, `vMax` (the operation's face frame), shown by part side | none     |

Default 0 and no sides: every existing plan and golden is unchanged ([PMQ2](#questions-for-the-user)).

### The toolpath

- The tool-centre area loses a band `margin` wide on each chosen side: the area ∩ the region's box shrunk by `margin` on those sides (the 2D port's intersection, before `flattenRegion`). Today's centre stays R from the wall, so the strip left is `margin` wide at the cut top.
- Across passes (along the hinge): a side across their direction **shortens** each row, so the tool stops and turns round there (zigzag links as today, down when inside); a side along them **drops** rows.
- Along passes: the same with the roles swapped.
- **Sides of any outline.** A side is the region's box side in the face frame, so a round or named outline loses the band of its box: on a rectangle this is the edge itself.
- **The foot of a breakout** (SF8) is open (the tool already stops at the clamp height there); a margin at the foot still trims, as on any side.
- **Too large:** a margin that leaves no area is refused on the pass (error `slopeMarginEmpty`, "Margin leaves no slope to finish"), as `slopeNoTool` is.
- The clearing is unchanged: the strip keeps the clearing's steps (up to one stepdown + `stockAxial` above the slope).

### Add margin

The `cutIntoMaterial` finding of a slope pass gains the fix **Add margin** ([PMQ3](#questions-for-the-user)):

- Core `slopeMarginFix`: the least multiple of 0.5 mm for which the pass's moves pass the cutting-height check over the same field (only this pass re-checked). As built the sides are searched (each alone, then both ends of an axis), not taken from the hit's nearest side: the check reports the first hit only, which on the clamp is a row's end of a row hit along its length ([sloped-floor.md § Add margin](../modes/sloped-floor.md#add-margin-df891)). None found: no fix (the finding stays as today).
- The fix is one `plan.operation.update` (`passes: [{ type: 'slope', params: { margin, marginSides } }]`), one undo step; a group of such findings gets **All n** as other fixes do.
- Label "Add margin"; its tooltip "4 mm at Left, Right".

### What the stock model does with the strip

- **Truth:** nothing new. The simulation, Run's stock and the material check sweep the toolpaths, so the strip stands where the margin left it, and a later operation (another setup's profile, a pocket) is checked against it as against any material.
- **Design readers** (claims, bands, Z reference) keep SF6's flat-at-the-shallowest view: they never claimed the slope, so nothing over-claims.
- **The note** ([PMQ4](#questions-for-the-user)): an info finding `slopeMargin` on the pass, "Slope left short: 4 mm at Left, Right", its (i) saying a later operation must cut it; the Simulation panel's **Cut so far** shows the strip.

## UI rules

- Slope pass in Plan's Passes tab: under Stock to leave, a **Margin** row: a `QuantityInput` (length) and four `ToggleButton`s by part side (Left, Right, Front, Back as the face sees them), each with a tooltip and accessible name; help under (i) with More › to the sloped-floor help article.
- The 3D view draws nothing new: the toolpath shows where it stops. The fix button uses the warning list's fix style (DF300).
- No sentences on screen; neutral chrome.

## Agent API

No new tool. `plan.operation.update` takes `margin` (a length source) and `marginSides` (as built: a comma-separated text of the four sides, as every pass param is a text) in a slope pass's `params`; `plan_get` returns them (the sides as an array); the `cutIntoMaterial` finding's params gain `fixMargin` and `fixSides` when one exists (as built: flat, finding params are numbers and texts), so an agent applies it with the same update. tools/list unchanged.

## Questions for the user

| #    | Question                              | Options (recommended first)                                                                                                          |
| ---- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| PMQ1 | The margin's shape                    | (a) one length and the sides it applies to; (b) a length per side (four fields); (c) one length at both ends of the passes only      |
| PMQ2 | Its default                           | (a) 0, no sides: nothing changes until set or the fix sets it; (b) the tool's radius at both ends for every V-bit slope finish       |
| PMQ3 | The fix on "Cut under uncut material" | (a) **Add margin**: the least margin that clears it, on the sides hit, one click; (b) open the pass with Margin focused, you type it |
| PMQ4 | The strip it leaves                   | (a) an info note on the pass and the strip shown in the simulation; (b) a warning until a later operation is known to cut it         |

## Slices

| Slice | What                                                                                                                                             | Tests                                                                                                                                                                       |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PM1   | `margin`, `marginSides` in the slope pass (persisted, resolved, cache key), the generator's band; the `slopeMargin` note; glossary "Pass margin" | Toolpath: across and along, each side shortens or drops rows, no point of a row within `margin` + R of a chosen side; margin 0 byte-identical goldens; persisted round trip |
| PM2   | `slopeMarginFix` and **Add margin** (finding params, `finding-fixes.ts`, group fix)                                                              | Core: the clamp fixture (`e2e/fixtures/clamp-40.dfyom`) gets a fix whose margin clears every `cutIntoMaterial` of its slope pass; renderer: one click, one undo step; axe   |
| PM3   | The Margin row in the Passes tab, help article                                                                                                   | Renderer: the row writes both params, toggles by part side, remembered per pass; e2e hidden on the clamp: refused, fixed, export passes; captures light and dark            |

## Design review (U9 batch 2, 2026-12-19)

At the inspector's 24 rem the four **Margin sides** toggles overflowed the value column: Back was cut off and the inspector scrolled sideways. The label column now narrows for a `ToggleSet` as for a segmented control, below the default 9.5 rem where it must (down to 6 rem, `useFieldLabelWidth`), so the four sides fit and a long label clips instead. [Findings](../research/2026-12-19-design-review-plan-revamp.md).
