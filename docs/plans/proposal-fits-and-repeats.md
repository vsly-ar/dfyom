# Proposal: fits and repeats

Status: accepted (2026-12-17: [FRQ1–FRQ5](#questions-for-the-user) taken as the recommended (a), Q259 unanswered; drafted 2026-12-14) · FR0 built 2026-12-14, FR1 and FR2 built 2026-12-17 ([fits.md](../modes/fits.md)), FR3 built 2026-12-17 ([rough-suggestion.md](../modes/rough-suggestion.md)), FR4 built 2026-12-17 ([design-v0.2.md § Tool choice fixes](../modes/design-v0.2.md#tool-choice-fixes-df51-df52-df54-df55)), FR5 built 2026-12-17 ([features.md § Outlines side by side](../modes/features.md#outlines-side-by-side-fr5)), FR6 built 2026-12-17 ([design-v0.3.md § Outlines and floors](../modes/design-v0.3.md#outlines-and-floors-fr6)), FR9 built 2026-12-17 ([edge-chamfers.md § Setups](../modes/edge-chamfers.md), [design-v0.3.md § Steps](../modes/design-v0.3.md#steps-blind-side-profiles-df53)), FR7 built 2026-12-17 ([variables.md](../modes/variables.md)), FR8 built 2026-12-17 ([design-v0.3.md § Repeat and mirror](../modes/design-v0.3.md#repeat-and-mirror-fr8)) · DF811–DF814 are in the [log](hardening-log.md#intake-rows) · Stage 5 of [next.md](next.md) · Builds on: [quantities.md](../architecture/quantities.md), [design.md](../modes/design.md), [features.md § Clones](../modes/features.md#clones), [roughing.md](../modes/roughing.md), [llm-api.md](../architecture/llm-api.md)

Typical parts were built with DFYOM to find what is missing (2026-12-14). Parts come out, but a bearing seat can't be brought to size, a small cutter does work a bigger one should, and a repeated part or tooth is entered many times. This stage closes those gaps and the four bugs found on the way. Line numbers are those of commit `a1248bbc`.

## Slices

Each one ships alone. Sizes: S up to a day, M two to three days, L about a week.

| #   | What                                                                        | Size | Needs | Accepted when (measured)                                                                                                                                                                                                                                                                              |
| --- | --------------------------------------------------------------------------- | ---- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR0 | [Tabs that merge, pins in a slot](#6-the-four-bugs) (DF811, DF812)          | M    | –     | The Ø 10 × 4 tabs example is cut to full depth between every two tabs, or a finding names it; no automatic pin hole is closer than 1 mm to any cut of any setup. **Done 2026-12-14** ([tabs](../modes/design.md#tabs-that-merge-df811), [holes](../modes/alignment.md#holes-clear-of-the-cuts-df812)) |
| FR1 | [Cut to the limits, size adjustment](#1-fits)                               | M    | –     | A Ø 22 +0.02/+0.01 pocket has its finishing wall at Ø 22.015 ± 0.001 in the toolpath; an adjustment of −0.03 moves it to 21.985; plans without either are unchanged. **Done 2026-12-17** ([fits.md](../modes/fits.md))                                                                                |
| FR2 | [Walls lap for helical bores](#1-fits)                                      | S    | FR1   | A toleranced bore ends with a lap over the whole wall; the wall in the toolpath is the target size ± 0.001 at every depth. **Done 2026-12-17** ([fits.md](../modes/fits.md#bores-fr2))                                                                                                                |
| FR3 | [Roughing tool suggested by time](#2-tool-choice-by-time)                   | M    | –     | The 92 × 62 × 21 mm ABS cavity goes from 3494 s to at most 950 s with one click; the suggestion shows the time of a generated toolpath. **Done 2026-12-17** ([rough-suggestion.md](../modes/rough-suggestion.md): 3492 s → 851 s)                                                                     |
| FR4 | [Slot width by time for new outlines](#2-tool-choice-by-time)               | S    | –     | A new lid outline (505 s today) takes at most 130 s with a 1/4" end mill in the library, no field touched. **Done 2026-12-17** (549.5 → 113.5 s, [tool choice fixes](../modes/design-v0.2.md#tool-choice-fixes-df51-df52-df54-df55))                                                                  |
| FR5 | [Outside profiles: duplicate and clone](#3-outside-profiles)                | M    | FR0   | 42 tags are one profile, one Clones feature and one plan operation "× 42"; each is cut free with its own tabs. **Done 2026-12-17** ([outlines side by side](../modes/features.md#outlines-side-by-side-fr5), DF871)                                                                                   |
| FR6 | [Outside profiles: several loops, start on a floor](#3-outside-profiles)    | L    | FR5   | One shape with three separate outlines is one profile; a blind outline on a floor 5 mm down starts cutting there, not at the stock top. **Done 2026-12-17** ([outlines and floors](../modes/design-v0.3.md#outlines-and-floors-fr6))                                                                  |
| FR7 | [Project variables](#4-project-variables)                                   | L    | –     | `wall` changed from 3 to 4 mm updates a pocket, a hole feature and a shape in one undo step; a rename leaves every plan up to date                                                                                                                                                                    |
| FR8 | [Repeat and mirror in a shape](#5-repeat-and-mirror-in-a-shape)             | L    | FR7\* | A box joint edge with 10 fingers and a 24-tooth wheel are one shape each; their area equals the hand-drawn shape within 0.001 mm²                                                                                                                                                                     |
| FR9 | [No needless setup, leftover band finding](#6-the-four-bugs) (DF813, DF814) | M    | –     | The DF813 example gives two setups; the DF814 example reports its four corner leftovers (17.2 mm², 5 mm high)                                                                                                                                                                                         |

\* Only for the room in `tools/list`, which FR7 makes ([budget](#room-in-toolslist)).

The order is the requested one, except that DF811 and DF812 come first: they are the ones that can spoil a part or hit a pin.

## 1. Fits

**Problem.** A 608 bearing seat drawn as `22 +0.02/+0.01` is cut at 22.00, outside its own limits. After measuring 21.96 there is no field to correct it: the user has to falsify the drawing (`22.05`).

**Today.**

- Toolpaths never read a tolerance; only the tool check does (`withinTolerance`, `src/core/plan/checks.ts:178`). [design-v0.4.md](../modes/design-v0.4.md) says so: nominal sizes are cut.
- The finishing allowance can't be negative (`src/core/plan/strategy.ts:1049`), and it is material the last lap removes, not a change of size.
- A helical bore goes down in one helix at the final radius with one circle at the bottom (`src/core/toolpath/drilling.ts`, helix branch): the wall is never finished.

### Cut size

**Cut size = middle of the limits + size adjustment.**

| Rule                                                     | Detail                                                                                                                                                                    |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which tolerance counts ([FRQ1](#questions-for-the-user)) | Only one written in the field itself. `22 ±0.1` still gives 22. The [general tolerance](../architecture/quantities.md#tolerance) never moves a wall                       |
| Which dimensions                                         | Sizes across walls: diameter, length, width, of operations and of shape items. Each by itself, so a length may move and a width not. Not positions, not radii, not depths |
| Depths                                                   | Cut at nominal. A depth whose nominal lies outside its own limits gets a finding                                                                                          |
| Drilled holes                                            | The drill decides. An adjustment is refused with "bore it with an end mill"                                                                                               |
| What stays nominal                                       | Design, its 3D model, DFM, formulas that refer to the surface, tabs and pin positions                                                                                     |

**Size adjustment** is one signed length on the operation's walls pass in the plan ([FRQ2](#questions-for-the-user)): `sizeAdjustment`, absent = 0, at most ± 0.5 mm. The sign follows the caliper, for holes and outer contours alike: **wanted minus measured**. Measured 21.96, wanted 22.015: enter `+0.055`, and each wall moves by half of it. One plan operation for a clone group means one adjustment for all its copies.

A roughing pass uses the adjusted wall too, so the finishing allowance stays what it says. Edge breaks keep following the nominal edge; above 0.1 mm of adjustment a finding says that their width changes.

**Bores.** A bore gets a walls pass when its diameter has a written tolerance or an adjustment: helix to the finishing allowance, then laps over the whole depth with the normal finishing stepdown. Other bores stay as they are, so a plain clearance hole takes no longer. If the tool is too big to leave an allowance, a finding says so.

**Simulation and checks.** Both see the real toolpath, so the simulated part has the cut size. The [deviation](../modes/deviation.md) map still compares with the nominal reference and names the operation's adjustment beside the value, so it isn't read as a gouge. An adjusted slot or pocket narrower than the tool is refused as today.

**UI.** In the walls pass, with the design's size unchanged in Design:

```text
 Walls
 Finishing allowance   [ 0.2 mm   ]
 Size adjustment       [ +0.055   ]  (i)   [Measured…]
 Cut size                Ø 22.07           limits 22.01 – 22.02
```

"Measured…" asks for the measured size and fills the field in, adding to an adjustment that is already there. After that the cut size may lie outside the limits: that is the correction, not an error.

**H7-like classes: not now.** They only look up two numbers the user can type (`22 +0.021/0`), and the table suggests an accuracy that a hobby router reaches by measuring, not by a class. A later field helper can write the same limits; nothing here blocks it.

**Data.** One optional key in the walls and bore pass parameters. **Existing projects:** an asymmetric written tolerance changes the cut size, so those toolpaths are generated again and parts already cut show as changed. Everything else is identical.

**API.** `plan.operation.update` takes the key through `passes`: about 0 characters; `plan.pass.types` describes it.

**Tests.** Generator tests on wall position for circle, rectangle with one toleranced side, shape and bore; a property test that adjustment 0 and symmetric limits are byte-equal to today; an inch case; the stock oracle.

## 2. Tool choice by time

**Problem.** A 92 × 62 × 21 mm ABS cavity with 2 mm corners takes 3494 s with the small cutter the corners need. A 1/4" roughing pass, added by hand, brings it to 861 s; nothing tells the user. A lid outline takes 505 s with 1/8" and 105 s with 6.35 mm, which the default 6 mm slot rules out.

**Today.** `fittingLibraryTools` (`src/core/design/tool-choice.ts`, sort near line 335) puts tools that leave no rest first and never looks at time. `defaultSlotWidth` (line 561) widens a new slot only when **no** tool fits 6 mm, so a 1/8" cutter keeps the slot at 6. Plan can rough with its own tool ([roughing.md](../modes/roughing.md)) but adds that pass by itself only for hex recesses, wide bevels and slopes.

### Roughing tool

| Option                                    | For                                 | Against                                                                   |
| ----------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------- |
| **Suggest, one click adds** (recommended) | The user knows about the extra tool | One click                                                                 |
| Add by itself                             | Fastest without thinking            | A tool change and a tool the user may not have at hand, in every new plan |
| Only show it in the tool list             | Small                               | Nobody finds it: the measured case                                        |

**How the estimate stays cheap:**

1. After an operation is generated, its real time is known. Operations under 3 minutes are skipped.
2. Arithmetic ranks the tools that `roughingTool` already allows: volume ÷ (stepover × stepdown × feed), plus the tool change. No geometry.
3. Only the best one is generated, in the background worker at low priority, cached by the operation's inputs. A changed plan drops it.
4. It is shown when it saves at least 60 s **and** 20 %, with the generated time. An estimate from step 2 is never shown.

The finding sits on the operation: `Roughing with 1/4" saves 44 min` · **Add**. It counts as a note, not a warning. The same tool already used in the setup costs no tool change, so it wins more often.

### Slot of a new outline

A new through outside profile takes the width of the fastest fitting flat end mill up to 1/4" (rounded up, 6.35 mm) instead of always 6 mm ([FRQ4](#questions-for-the-user)). It stays at 6 when the wider slot would leave the stock, touch another operation or not pass an inside corner of the outline. A slot width that was typed is never changed, and neither is an existing profile.

**Data.** None. **Existing projects:** unchanged; suggestions may appear.

**API.** `plan.warning.list` carries the finding with the arguments for `plan.operation.update`: about 0 characters. `design.profile.add` says how the default is found: about 60.

**Tests.** The two measured parts as fixtures with their times; no suggestion below the limits; a plan edit cancels the background job; a library with only 1/8" gives today's result.

## 3. Outside profiles

**Problem.** 42 key tags needed 42 profiles and 42 plan operations.

**Today.**

| Refused                   | Where                                                                          |
| ------------------------- | ------------------------------------------------------------------------------ |
| Clone                     | `src/core/design/clones/clones.ts:647`                                         |
| Duplicate                 | `src/core/design/duplicate.ts:114`                                             |
| More than one loop        | `profileOneLoop`, `src/core/design/validate.ts:500`                            |
| Start on an earlier floor | `stockOnly`, `validate.ts:352`; the message offers stock face plus added depth |

The workaround for the last one cuts air down to the floor.

**Proposal.**

- **Duplicate** (FR5) places the copy beside the source, one slot width apart.
- **Clone** (FR5): tabs and skin are copied. A copy may share the slot of its neighbour, but a slot that enters another copy's outline or tab is refused by the existing instance checks, naming both. Plan keeps one operation "× N"; parts are finished one by one so that none is left loose while its neighbours are roughed.
- **Several loops** (FR6): every outer loop is one outline. Tabs are counted **per outline**. A shape with holes is still refused, with "cut the holes with an inside profile": cutting them in the same operation would cut the part free before its holes are done.
- **Start on a floor** (FR6): blind profiles only. The slot band must lie on that floor; where it reaches past it the profile is refused, because the tool would enter full material sideways. A through cut, tabs and skin stay on stock faces.

FR6 as built (2026-12-17, [design-v0.3.md § Outlines and floors](../modes/design-v0.3.md#outlines-and-floors-fr6)): as proposed. Decided while building: several outlines for `outside` profiles only (`inside` and grooves keep one loop); entered tab positions run along the outlines one after the other; corner reliefs need one outline; the floors a blind profile may start on are a blind flat pocket's (band checked against its region less islands and floor fillet) and a whole-face facing's; the geometry keeps depths below the stock face and adds the floor's `onZ` for the toolpath. Tests `design/outline-loops.test.ts`, `plan/outline-loops.test.ts`, `e2e/outline-loops.e2e.ts`.

Split parts use "the one through outside profile" of the part (`src/core/design/split/layout.ts`). They accept exactly one outline as today and name the others.

**Rejected:** a separate "nest" or "tag sheet" operation. Clones already has the rows, limits and plan grouping.

**Data.** None: `on` and the clone source are stored already, only their rules widen. **Existing projects:** unchanged.

**API.** No new argument; shorter refusal texts. About 0 characters.

**Tests.** 42 tags as an e2e; clones with a shared slot and with a tab in a neighbour's slot; dependency order when the floor's pocket is moved or disabled; workholding and pin checks against every outline.

## 4. Project variables

**Problem.** An enclosure's wall of 3 mm is typed in a pocket, four bosses and a lid shape. Changing it to 4 means finding all of them.

**Today.** Formulas exist and may refer to surfaces (`pocket1.x.max - 3`). The grammar, cycle refusal and re-evaluation are ready for single names (`src/core/expression/`), but nothing stores a name, the resolver knows surfaces only (`SurfaceTable.resolver`, `src/core/design/surfaces.ts:424`), and shape items with formulas are not in the dependency graph. [quantities.md](../architecture/quantities.md#expressions-and-references) already names project variables.

**Proposal.**

| Topic            | Rule                                                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scope            | The project ([FRQ5](#questions-for-the-user)): box and lid share `wall`                                                                                        |
| Value            | A literal or a formula over other variables: length, angle or plain number. No surfaces, so a variable never depends on one part's operation order             |
| Name             | Letter first, then letters, digits, `_`; up to 32; unique ignoring case. Not a unit, function or reserved word (`stock`, `tool`, `machine`)                    |
| Against surfaces | A surface reference always has a dot, a variable never does: they can't be confused                                                                            |
| Units            | Kept as entered; kinds are checked where it is used. A tolerance on a variable spreads like any other, but does not count as [written in the field](#cut-size) |
| Used in          | Every quantity field in Design, features and shape items, counts included. Not in Plan: a plan field formula would make a plan change without a plan edit      |
| Change           | One undo step for the variable and everything recalculated. If any value becomes invalid, nothing changes and the fields are named                             |
| Rename           | Rewrites the formulas in the same step. Values are equal, so plans stay up to date                                                                             |
| Delete           | Refused while used, with the list of users                                                                                                                     |
| Cycle            | Refused with the chain (`a → b → a`), as for surfaces                                                                                                          |
| Plans            | A plan's copy of the design also copies the variables, so a plan-only edit still evaluates                                                                     |

**UI.** A small list in the project's panel in Design. Autocomplete in quantity fields offers names; a field that uses one shows its value as formulas do now.

```text
 Variables                        [+]
 wall         3 mm                5 uses
 lid_gap      wall / 10   0.3 mm  4 uses
```

**Data.** `variables?: [{ id, name, value }]` on the project and on a plan's design copy. **Existing projects:** absent = none.

**API.** `project.variable.set { name, value | null, rename? }` covers add, change, rename and delete: about 430 characters. `project.variable.list` with uses: about 180.

**Tests.** Property test: changing a variable equals typing the value everywhere; rename round trip; every place that builds a resolver (a lint-like test, since there are over ten); undo; CLI.

FR7 as built (2026-12-17, [variables.md](../modes/variables.md)): as proposed. Decided while building: a plain-number variable counts as typed in the field (3 is 3 mm in a mm part's length, 3 in a count); a value's kind is the first of plain number, length, angle that reads it; the Variables group sits in Design's navigator (Design has no separate project panel); [+] adds `var<n> = 0` with its name selected. Tests `design/variables.test.ts` (acceptance, the property, rename with an up-to-date plan, cycles, unknown and reserved names, refusals naming the field, tolerances, the resolver lint) and `e2e/variables.e2e.ts`.

## 5. Repeat and mirror in a shape

**Problem.** A box joint edge with 10 fingers, a toothed wheel or a symmetric plate is drawn tooth by tooth. Clones can't help: they repeat whole operations, keep the copies' direction, and leave 24 cuts instead of one closed outline.

| Option                                            | For                                                               | Against                                                     |
| ------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------- |
| **A repeat on the item it repeats** (recommended) | Nothing to select or keep in order; the item still looks like one | Repeating several items together needs a shape of their own |
| A repeat item that copies everything before it    | Simple rule                                                       | Repeats the plate along with the tooth                      |
| A repeat item that names other items              | Any selection                                                     | Links by position break when items are moved or removed     |

**Proposal.** Any closed item can have one **repeat**: linear, polar or mirror.

- **Linear:** count and step [x, y]. **Polar:** count, centre and angle between copies (default 360° ÷ count); copies turn with the circle. **Mirror:** a point and an angle for the line; the item and its image.
- **Boolean:** the copies are joined first, then the item's own op is applied once. With _subtract_ ten fingers are cut away; with _intersect_ the shape keeps what lies in any copy.
- **Several items together:** draw the tooth as its own shape and use the existing offset item with distance 0, repeated. Its cycle refusal already exists.
- **Limits:** 2 to 200 copies, and the existing limit of resolved elements per shape (`SHAPE_ELEMENTS_MAX`). An open path can't be repeated.
- Copies are never stored and not editable one by one. Skipping copies: later, if a part needs it.

**UI.** In the Shape Editor the repeat is a line under its item; copies are drawn thinner, with a handle on the second copy for step or angle, and a dashed line for a mirror.

```text
 Items
 ▭ Rectangle      add
 ▭ Rectangle 2    subtract
    ⋯ Linear ×10   12, 0
```

| Use                   | For                                                                 |
| --------------------- | ------------------------------------------------------------------- |
| **Repeat in a shape** | One outline with repeated detail: teeth, fingers, a symmetric plate |
| **Clones**            | Whole cuts or whole parts repeated over the stock                   |
| **Pattern**           | An area filled with cells                                           |

**Data.** `repeat?` on shape items. **Existing projects:** absent = one copy. An imported shape updated from its file loses repeats on replaced items; the update preview says so.

**API.** One shared definition on `design.shape.add` (about 880 characters) and a pointer to it on `design.shape.item.update` (about 70).

**Tests.** Area and element count against hand-drawn shapes; copies that only touch at a point or share an edge; mirror of arcs and splines; an edge break on a repeated outline; 200 copies within the interactive time budget.

FR8 as built (2026-12-17, [design-v0.3.md § Repeat and mirror](../modes/design-v0.3.md#repeat-and-mirror-fr8)): as proposed. Decided while building: in the API `repeat` is one flat object (`kind` plus the fields of that kind, checked per kind) rather than a union, to fit `tools/list`; a mirror's point is `center`, like a polar repeat's; `design.shape.item.update` takes `repeat: null` to remove it; count is a whole number 2–200; a zero linear step is refused (`repeatOverlaps`), a polar angle must lie in (0°, 360°]; copies without holes are joined in one normalise, copies with holes by unions; the source-update preview counts `repeatsLost` per shape. An emptied polar Angle in the Shape Editor removes it (360° ÷ count). Tests `design/shape-repeat.test.ts` (both exit-criterion shapes equal their hand-drawn ones, area and element count; touching copies; mirror of an arc and a Bézier; intersect; offset item of distance 0; 200 copies in ~40 ms; commands, undo titles, variables, edge breaks), `modes/design/shape-repeat-ui.test.ts`, hidden e2e `e2e/shape-repeat.e2e.ts`.

## 6. The four bugs

| Bug                                      | Root cause                                                                                                                                                                                                                                                                                                                                                         | Fix                                                                                                                                                                                                                                            |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **DF811** tabs merge on a small outline  | `tabsFit` (`src/core/design/validate.ts:571`) compares count × width with the perimeter and ignores the tool. The path lifts wherever the tool's disc touches a tab (`src/core/toolpath/tabs.ts`). On Ø 10 with 4 × 6 mm tabs and a 1/8" tool the path's farthest point from a tab is 1.21 mm, less than the tool's radius of 1.59: it is lifted all the way round | A plan finding read from the toolpath: two neighbouring tabs without full depth between them. In Design a warning when the gap is not wider than the tool. New profiles get fewer, then narrower tabs on a small outline, never fewer than two |
| **DF812** pin hole in the outline's slot | `suggestHoles`, `axisHoles` and `aidPlacementFindings` (`src/core/plan/aids.ts:827`, `:858`, `:652`) test against the part's outline only. They don't know the slot beside it or any other cut                                                                                                                                                                     | Test against the cut area of every operation of **every** setup plus 1 mm. The automatic place moves on; a hole placed by hand gets a finding that names the cut                                                                               |
| **DF813** three setups where two do      | `deriveSetups` (`src/core/plan/setups.ts:107`) always makes a new setup for operations that depend on another direction, even if a setup of their direction already comes later                                                                                                                                                                                    | Use that later setup and order it again; make a new one only when there is none ("Bottom 2" stays). Existing plans are unchanged until their setups are derived again                                                                          |
| **DF814** leftover band not reported     | `dfm.profileBandLeft` was never in the code: it is only in [design-llm-first.md](../modes/design-llm-first.md) and marked done in [v0.4-llm-first.md](v0.4-llm-first.md)                                                                                                                                                                                           | Build it: for a blind outside profile, the stock outside its band that no other operation removes, with area, height and place. Fix offered: widen the slot, or a pocket. Correct the plan's mark with it                                      |

Tests: each example from its row as a fixture, failing before the fix. No data or API change.

FR9 as built (2026-12-17): DF813 in `deriveSetups` (test `plan/setups-reuse.test.ts`: the example gives Bottom, Top with all three operations; the enclosure's "Bottom 2" test still passes). DF814 as `dfm.profileBandLeft`, a **warning** (the old text said info; the horns stay in the finished part), with pieces narrower than two slot widths only, so a wide frame left on purpose stays silent (test `design/band-left.test.ts`). The research script for the DF814 example was not kept, so the fixture is rebuilt to match its numbers: R 6.5 corners 3 mm in from the edge of a 140 × 100 lid, a 1/8" slot 5 deep, four horns of 17.16 mm². `tools/list` unchanged (findings are results, not schemas).

## Room in `tools/list`

Measured at `a1248bbc`: 119,242 of 120,000 characters, so 758 are free. The stage needs about 1,650: FR4 60, FR7 610, FR8 950, texts 30.

- FR7 starts by making room: in `library.machine.add` (5,648, the largest tool) the nested groups `bed`, `holder`, `probe` and `laser` (1,842) are listed as "as `library.machine.get` shows", the way other tools already [point to a full listing](../architecture/llm-api.md#schemas). That frees about 1,600; validation and arguments stay. To check first: `library.machine.update` points to this listing too, and `get` shows only groups that are set, so a refusal must name the fields it expects.
- This leaves about 700 free. The budget is not raised. In code mode nothing changes.
- FR4 used 61 (`design.profile.add`'s `slotWidth` text): 119,383 at 0.5.481; 119,483 with FR3 and DF860 merged. FR5 used none: 119,483 (its new texts are messages and findings, not schemas).
- FR7: `library.machine.add` went from 4,417 to 3,584 (−833; an earlier trim had already shortened these groups, so less than the 1,600 estimated; the pointer also names `dfyom://schema/library.machine.add`, since `get` shows only the groups that are set); `project.variable.set` 542 and `project.variable.list` 207 (+749). Total 119,401, so 599 are free. A refusal of a group sent by guess names the field (`library/commands.test.ts`). FR8 needs about 950: it makes room of its own first.
- FR8: `repeat` as one flat object with per-kind checks in code (a discriminated union listed 120,198, over); `design.shape.add` 3,922 → 4,291, the item update's pointer about 80. Room made in the shape tools' own texts: the summaries of `design.shape.add`, `.update`, `.item.update`, `.convert` and `.import` and the path's `closed` text shortened. Total 119,760, so 240 are free.

## Decided here

- The sign of the adjustment is wanted minus measured, on the size and not per wall.
- A plain bore keeps its single helix; only toleranced or adjusted ones get laps.
- No H7 classes, no adjustment for drills, no shift of depths.
- Suggestions show generated times only, from 60 s and 20 % saved.
- Holes of an outline are never cut by its outside profile.
- Variables don't see surfaces and don't work in Plan fields.
- A repeat belongs to its item; groups go through a shape of their own.
- No `schemaVersion` change and no migration ([pre-alpha](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)).

## Out of scope

V-carving and inlay (stage 7), nesting several parts, keyhole, T-slot and thread milling, 3D finishing, a constraint solver. Also later: cutting only the walls again after measuring (FR1 repeats the whole operation, mostly in air), and a measured cutter diameter for worn tools.

## Risks at the machine

| Risk                                                                | Answer                                                                                                                       |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| An adjustment with the wrong sign makes a hole too big for good     | "Measured…" computes it; the cut size is shown next to the field; ± 0.5 mm at most; advice under (i): first cut 0.1 mm small |
| A second cut after loosening the part is off by more than the fit   | (i) says: measure before unclamping                                                                                          |
| A bigger tool loads the spindle and the part's clamping more        | Feeds and the engagement check apply as for any pass; suggestion only from tools that pass them                              |
| A wider slot comes closer to clamps and screws                      | The existing keep-out check runs on the new width                                                                            |
| Many small parts cut free one after another can come loose          | Tabs per outline, at least two, and FR0 before FR5                                                                           |
| A profile starting on a floor that was not cut (operation disabled) | It is disabled with the floor, as other dependent operations are                                                             |
| A changed variable silently changes a part that is already cut      | The plan becomes out of date and the already-cut marks stay, as for any design edit                                          |

## Questions for the user

| #    | Question                                                                                           | Options (recommended first)                                                                                                                                               |
| ---- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FRQ1 | Which size is cut when a dimension has limits, such as 22 +0.021/0?                                | (a) the middle of the limits, 22.01; (b) the written 22.00 unless it lies outside its limits; (c) always the written number, only with a warning. Decided (a), 2026-12-17 |
| FRQ2 | Where is the correction after measuring kept?                                                      | (a) on the operation in this plan; (b) on the tool in this plan, for every cut it makes; (c) both, added together. Decided (a), 2026-12-17                                |
| FRQ3 | A bigger roughing tool would save minutes. What happens?                                           | (a) a note with the saved time and an Add button; (b) added by itself in new plans. Decided (a), 2026-12-17                                                               |
| FRQ4 | How wide is the slot of a new outline?                                                             | (a) as wide as the fastest fitting tool needs, up to 1/4"; (b) always 6 mm, with a note when a wider one is faster. Decided (a), 2026-12-17                               |
| FRQ5 | Do variables belong to the project or to one part?                                                 | (a) the project, so a box and its lid share them; (b) each part has its own. Decided (a), 2026-12-17                                                                      |
| FRQ6 | Are merged tabs (DF811) and a pin hole in the slot (DF812) urgent, before the laser stage is done? | (a) yes, FR0 now: a cutter can meet a steel pin; (b) no, with this stage. Settled: FR0 is built                                                                           |
