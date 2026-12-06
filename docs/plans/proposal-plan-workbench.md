# Proposal: the Plan operation workbench (passes, drawing, simulation, levels, presets)

Status: draft (proposed 2026-12-06 from the user's request of 2026-12-06; epic **PW**; awaits the user's answers to [PQ1–PQ8](#questions-for-the-user); nothing here starts before they are answered and PW0 is accepted) · Plan: [v0.7-plan-workbench.md](v0.7-plan-workbench.md) (stub) · Research: [code audit](../research/2026-12-06-plan-operation-audit.md), [CAM survey](../research/2026-12-06-cam-operation-config.md) · Base: [plan-v0.1.md § Pass strategies](../modes/plan-v0.1.md#pass-strategies-v01), [roughing.md](../modes/roughing.md), [feeds-speeds.md](../architecture/feeds-speeds.md), [library.md](../architecture/library.md), [run-layout.md § 3](../modes/run-layout.md#3-the-dock-under-the-3d-view), [run-simulation.md](../modes/run-simulation.md), [info-tips.md](../conventions/info-tips.md), [ui.md § Labels, not sentences](../conventions/ui.md#labels-not-sentences-df228), [proposal-toolpath-ir.md](proposal-toolpath-ir.md), [proposal-code-execution-mcp.md](proposal-code-execution-mcp.md), [migrations.md § Pre-alpha](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet) · Terms: [glossary.md](../glossary.md)

**Proposal, not a plan of record.** The user asked (2026-12-06) that selecting an operation in Plan should "focus on planning its cutting instead of the 3D view", with the 3D view kept "as an (not only) option" for moving between operations and seeing the setup; eventually a drawing-style 2D view with freely movable, remembered dimensions ("no automatic placement"), a rendered simulation like Run's, each pass type configured on its own and clearly separated, presets (built-in and user's, "finishing especially"), decorative finishes with slight Z variation, smarter strategies (cut direction, entry, pecking), a beginner recommendation engine with levels conservative / semi-conservative / normal / slightly aggressive, optional learning, and user presets per machine, tool, material and operation, ranked by relevance. "Not everything visible at once": tabs and accordions. "This requires some prep work (and some refactoring?) and it's a nice reason to focus on the cutting configuration and its model/architecture in code." Question ids `PQ`; slices `PW`.

Status values: `done` · `doing` · `todo` · `blocked` (say on what) · `dropped` (say why).

## Summary

- **Layout:** with a plan operation selected, the centre becomes the **workbench**: a canvas that shows the operation's **Drawing** (default), its **Simulation** or the **3D** setup view (`W` toggles Drawing and 3D), and under it a Plan **dock** (Run's `ViewportDock`, reused) with three tabs: **Passes**, **Feeds**, **Presets**. The inspector keeps what belongs to the whole operation (name, checks, tool setup, the Design copy). Everything per pass moves to the dock.
- **Model:** a plan operation gets an optional, ordered list of **passes**, each with a pass type, typed params, its own feeds and an optional preset ref. Absent, the passes are **derived** from today's `strategy`/`overrides`, so every existing project loads unchanged. Roughing becomes a **pass of the operation it serves, with its own tool allowed** (Vectric's clearance-tool pattern). Today's owned roughing design operations are read as that pass. Sequencing works per pass: **by tool** across operations by default (PQ2).
- **Generation:** today's `requestOf` switch becomes a **pass-type registry** in core (params schema, defaults, checks, engagement, generator). It lands first with byte-equal goldens.
- **Feeds:** one **level** control per pass on top of the machine's rigidity preset. It reduces depth and engagement first, never chip load below the rubbing floor, and never goes above tool-maker or machine limits.
- **Presets:** a new library kind `cuttingPreset`, per pass type, stored as ratios to the tool size, built-ins in code, ranked by a relevance score with provenance shown.
- **Order:** refactors first (PW1–PW4, nothing visible), then the workbench shell (PW5), then one user-visible step per slice.

## Goals and non-goals

**For whom:** hobbyists first, who need sane defaults, one control for aggressiveness and explanations one hover away. Experts should still find every standard parameter within two disclosure levels and recognise industry terms (Fusion's Passes/Linking vocabulary, G83 peck terms).

**Goals**

1. Selecting an operation puts its cutting at the centre. The 3D view stays one key away and keeps working for navigation.
2. Each pass type has its own clearly separated configuration: params, feeds and presets.
3. Existing projects keep loading and producing **byte-identical gCode** until the user changes something.
4. The cutting model in `src/core` becomes pass-centric and registry-driven, so new pass types (finishes, decorative) are additions, not edits to a switch.
5. Feeds recommendations that a beginner can trust. Each one shows its "why", uses all the data available and never exceeds limits.
6. Presets that build up with the user's experience and come back as ranked starting points.

**Non-goals (this proposal)**

- 3D carving strategies (ball-end raster or waterline over a model), V-carve with a clearing tool, tri-dexel simulation. These can be added as pass types later.
- Community or online presets. DFYOM is offline-first.
- Wizards. Interdependent CAM parameters don't fit staged steps ([survey § 6](../research/2026-12-06-cam-operation-config.md#6-learning-content-without-clutter)).
- A deflection model in the calculator (the audit notes it is missing; separate work).
- Any `schemaVersion` bump or migration ([CLAUDE.md](../../CLAUDE.md), pre-alpha).

## Layout

### What the centre shows

| Selection in Plan             | Canvas (centre)                                                                         | Dock                       | Inspector               |
| ----------------------------- | --------------------------------------------------------------------------------------- | -------------------------- | ----------------------- |
| Nothing, a setup, the summary | 3D, as today                                                                            | Hidden                     | As today                |
| A plan operation              | The canvas view last chosen (default **Drawing**; at ≥ 1680 px **Drawing \| 3D** split) | Passes · Feeds · Presets   | Operation level (below) |
| An operation, dock maximised  | Hidden, frame loop paused (Run's maximised state)                                       | Fills the centre ("focus") | Unchanged               |

- **Canvas views:** a segmented control at the canvas's top left: `Drawing` · `Simulation` · `3D`, plus `Split` (Drawing beside 3D) where the width allows. `Drawing` is SVG over the paused viewport. `Simulation` and `3D` share the one existing `Viewport` (never remounted; no second WebGL context), driven by two scenes. The chosen view is remembered per window size class (UI settings, like `dockLayouts`).
- **3D with an operation selected** gains what the audit found missing ([audit § 1](../research/2026-12-06-plan-operation-audit.md#1-plan-mode-ui-today)): the operation's toolpaths are drawn at full strength, the other operations' are dimmed, and the camera frames the operation on selection (`Viewport.focus`). A click on another operation's toolpath selects it, so the 3D view stays a way to move between operations. The navigator stays as it is.
- **No "workbench off" setting.** Picking 3D and collapsing the dock (`Ctrl/Cmd+J`) gives today's look with the params one click away. A setting would mean two inspector layouts to maintain.

### Inspector versus dock

| Stays in the inspector (operation level)                           | Moves to the dock (pass level)                                                             |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Header, name, read-only note, error                                | Pass list: add, remove, enable, reorder within the type rules                              |
| Checks (`WarningList`); a pass finding links to its pass and field | Per pass: params in sections, tool chip (with per-pass tools, PW7)                         |
| Main tool (the design tool field's tool), Why this tool            | Feeds per pass: level, fields with source tag, lock and reset, chip load, gauge, time, Why |
| Tool setup (stickout, Z reference) per tool used                   | Presets per pass: ranked list, provenance, Apply, Save as preset…                          |
| Design copy (`PlanCopyGroup`), alignment aids                      | –                                                                                          |

The inspector's `plan.op` tabs Cut / Feeds / Design shrink to a single column: Tool, Tool setup, Design. The Strategy group and the Feeds tab become the dock's Passes and Feeds tabs, which reuse `StrategyGroup`'s field logic and `FeedField`.

### The dock in Plan

`ViewportDock` and `dock-layout.ts` are generic over a mode's tab registry ([run-layout.md § 3.11](../modes/run-layout.md#311-implementation-notes)). Plan registers `PLAN_DOCK_TABS = ['passes', 'feeds', 'presets']`, so the tabs are static, which suits the layout model. The **pass** is a selection inside them (the "pass selection"), not a tab. All the dock's behaviour is reused: panes, folding, maximise, keys, persistence under `dockLayouts['plan.narrow' | 'plan.wide' | 'plan.xwide']`.

| Size class | Default arrangement              | Minimum widths (rem, to be measured as in RL6) |
| ---------- | -------------------------------- | ---------------------------------------------- |
| narrow     | One pane: Passes, Feeds, Presets | Passes 30 · Feeds 22 · Presets 22              |
| wide       | [Passes, Presets] · [Feeds]      |                                                |
| xwide      | [Passes] · [Feeds] · [Presets]   |                                                |

**Passes tab:** a vertical **pass list** (12 rem: enable box, type icon, name, tool chip, state dot) on the left, and the selected pass's params on the right. The params use the fixed section order of the survey ([§ Recommendations 1](../research/2026-12-06-cam-operation-config.md#recommendations-for-dfyom)): **Basics** (3–5 fields: stepdown, stepover, stock to leave, direction, or the pass type's equivalent) · **Entry** · **Depths** · **Linking**. Each section is an `InspectorGroup` (remembered open or closed) with its own `.More`. These are the only two disclosure levels.

### Sketches

**1280 px** (navigator 15 rem, inspector 20 rem; one dock pane folded from two):

```
┌ Navigator ──┬ [Drawing│Simulation│3D]   Pocket 1 · Roughing          ┬ Inspector ─────┐
│ Setup 1  ▾  │                                                        │ Pocket 1   (i) │
│  Facing     │      ┌──────────────────────────┐      ← 2.4 →         │ Checks  ⚠ 1    │
│ ●Pocket 1   │      │ ╭────────────────────╮   │                      │ Tool           │
│  Pocket 2   │      │ │ ╭──────────────╮   │   │ ↕ 0.3                │  T2 Ø6 flat ▾  │
│  Profile 1  │      │ │ ╰──────────────╯   │   │                      │  Why (i)       │
│  Drill 1    │      │ ╰────────────────────╯   │                      │ Tool setup  ▸  │
│             │      └──────────────────────────┘                      │ Design      ▸  │
│             │  ▁▁▁ section ▁▁▁  ⇣1.5 ⇣1.5 ⇣1.5  ⊥0.3                │                │
│             ├────────────────────────────────────────────────────────┤                │
│             │ Passes │ Presets ┊ Feeds                  ⫼  ⤢  ▾      │                │
│             │ ☑ Roughing   T4 │ Basics ▾                     (i)     │                │
│             │ ☑ Walls      T2 │  Stepdown  1.5   Stepover  2.4       │                │
│             │ ☐ Floor      T2 │  Stock to leave 0.3   Climb ▾        │                │
│             │ +               │ Entry ▸   Depths ▸   Linking ▸       │                │
└─────────────┴─────────────────┴──────────────────────────────────────┴────────────────┘
```

**≥ 1680 px** (Drawing | 3D split, three panes):

```
┌ Navigator ┬ [Drawing│Simulation│3D│Split]                                 ┬ Inspector ┐
│           │  Drawing                       ┊  3D (setup, op highlighted)  │           │
│           │   ┌────────┐  ← 2.4 →           ┊      ▟▀▀▀▀▙                  │           │
│           │   │ rings  │  ↕ 0.3             ┊     ▐ ≋≋≋ ▌  clamps          │           │
│           │   └────────┘                    ┊      ▜▄▄▄▄▛                  │           │
│           ├───────────────────────────────────────────────────────────────┤           │
│           │ Passes            │ Feeds                 │ Presets           │           │
│           │ ☑ Roughing  T4    │ Level ◦ ◦ ● ◦  (i)    │ ★ Ø6 flat · Oak   │           │
│           │ ☑ Walls     T2    │ Speed 18000  Feed 900 │   Proven · 3 d    │           │
│           │ Basics ▾ …        │ Load ▮▮▮▯▯  12 min    │ Save as preset…   │           │
└───────────┴───────────────────────────────────────────────────────────────┴───────────┘
```

Every string on screen is a label or a value. Explanations sit behind (i) ([ui.md](../conventions/ui.md#labels-not-sentences-df228)).

### Keyboard

| Key                       | Action                                                                            |
| ------------------------- | --------------------------------------------------------------------------------- |
| `W` (not in a text field) | Toggle the canvas between Drawing and 3D (free today: `F`, `D` and `G` are taken) |
| `Ctrl/Cmd+J`, `+Shift`    | Dock collapse/expand, maximise (Run's keys, now in Plan too)                      |
| `[` / `]`                 | Previous / next pass of the selected operation                                    |
| `↑`/`↓` in the navigator  | Previous / next operation (unchanged)                                             |
| `F`                       | Fit (the drawing, or the 3D view)                                                 |
| `Esc` in the drawing      | Cancel a dimension drag                                                           |

`F6` cycles navigator → canvas → dock → inspector. All keys go into the shortcut list.

### Motion

- **Op selected, 3D → Drawing:** the camera turns to top view framed on the operation (`--motion-slow`), and the drawing fades in registered over it (`--motion-base`). The flat drawing visibly comes out of the 3D view. The dock slides up (`--motion-base`, `--ease-emphasized`).
- **Pass switch:** the list indicator slides; the drawing's pass layer cross-fades (`--motion-fast`); the dimensions of the new pass draw in (`--motion-draw` shortened to 400 ms).
- **Dimension drag:** the label follows the pointer, and its extension lines stretch live. A dropped label settles (`--motion-fast`).
- Reduced motion: every change is a cut ([ui.md § Motion](../conventions/ui.md#motion)).

## Pass model (core, headless)

### Shape

```
PlanOperation (existing, kept)
  tool, toolSource, stickout, zRef, tileOf        unchanged: the operation's main tool
  strategy, overrides, locked, presetName, auto    today's fields: read only when passes is absent
  passes?: PassDto[]                               new, ordered; absent = derived
  drawing?: { [passId.dimKey]: Offset2 }           new, PW8 (PQ3)
PassDto
  id         stable: derived passes take their type as id ("rough", "walls"); later ones "walls-2"
  type       PassType (table below)
  enabled
  tool?      PW7: a tool snapshot id + stickout; absent = the operation's tool
  params     discriminated by type; absent keys = resolved defaults (never stored)
  feeds?     { level?, presetName?, auto?, overrides, locked }   today's per-op feeds, per pass
  preset?    { source: builtin | user | tool, id, revision }     the preset the values came from
```

- **One owner per value:** when `passes` is present it wins, and the first write that creates it removes `strategy`, `overrides`, `locked`, `presetName` and `auto` from the record. A record carries one shape or the other, never both.
- **Derivation:** `derivePasses(op, designOp, strategy)` (pure, `src/core/plan/passes/derive.ts`) turns today's fields into passes on every evaluation. A pocket or profile with a finishing allowance gives `rough` plus `walls`; drillings give `drill`; and so on. The finishing feed of DF74 becomes the `walls` pass's calculator default with unchanged numbers ([feeds-speeds.md § Finishing pass feed](../architecture/feeds-speeds.md#finishing-pass-feed-hardening-df74)). The test: for every fixture and golden, derived passes produce the same `SingleRequest` and the same gCode.
- **Data rule:** both shapes parse; nothing is converted on load; no `schemaVersion` bump. A project saved by a newer build and opened by an older one is out of scope (pre-alpha). This avoids the audit's trap, where one unloadable `plans/<id>.json` blocks the whole project ([audit § 6](../research/2026-12-06-plan-operation-audit.md#6-pain-points-and-coupling-a-pass-centric-model-meets)). If the developer later prefers a one-time silent conversion on load, that needs their word ([migrations.md](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)). This doc does not assume it.
- **Toolpath:** `Pass` in `toolpath/model.ts` gains `passId` beside `kind`. `Toolpath` is not persisted, so no migration is needed ([proposal-toolpath-ir.md](proposal-toolpath-ir.md) MQ1: no third layer).

### Pass types

GRBL constraints apply to every type: no canned cycles, so pecks and dwells are written out as G0/G1/G4. G2/G3 are fine, so helices and arc leads are cheap. There are no tool tables beyond G43.1, so another tool means an M0 tool change ([survey § 2](../research/2026-12-06-cam-operation-config.md#2-pass-types-and-standard-parameters)).

| Pass type (term)                    | For kinds                        | Params (Basics first; _More_ in italics)                                                                                                                                                               | Today's source                                                                         | Slice   |
| ----------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ------- |
| `rough` – roughing / clearing       | pocket, profile (in/out), facing | stepdown, stepover, stock to leave (radial, axial), direction (climb/conventional), pattern (offset/zigzag/one-way); _entry helix/ramp/plunge, helix Ø, ramp angle, corner radius, overshoot (facing)_ | `strategy` keys, `roughingPass` margins                                                | PW2     |
| `walls` – wall finishing            | pocket, profile                  | passes, finishing stepover, finishing stepdown (default full depth), direction; _spring pass, lead-in/out_                                                                                             | `finishAllowance`, `finishStepdown`                                                    | PW2/PW6 |
| `floor` – floor finishing           | pocket, facing                   | stepover, pattern, direction; _overlap with walls_                                                                                                                                                     | new (facing: [roughing.md](../modes/roughing.md#which-operations-get-a-roughing-pass)) | PW6     |
| `profile` – profiling / cut-out     | profile                          | stepdown, direction, breakthrough; tabs (design data, edited here through `plan.design.operation.update`); _entry ramp/plunge, ramp angle_                                                             | profile keys, tabs in Design                                                           | PW2     |
| `drill` – drilling                  | drilling                         | cycle (simple/peck/chip break/helix), first peck; _peck decrement, minimum peck, chip-break retract, full retract height, dwell at bottom, helix pitch_                                                | `cycle`, `peckDepth`, `chipBreakBack`, `helixPitch`                                    | PW2/PW6 |
| `chamfer` – chamfering              | chamfer                          | entry (plunge/contour/stepped); stepdown and corner lift (design data, shown here); _ramp angle, dwell_                                                                                                | chamfer keys, Design `stepdown`, `cornerLift`                                          | PW2     |
| `engrave` – engraving               | line                             | depth (design, incl. start → end and levels); _entry ramp/plunge, ramp angle, breakthrough_                                                                                                            | line keys                                                                              | PW2     |
| `clearing` – cross-feature clearing | the new clearing operation       | as `rough`, over several regions; later passes see rest material                                                                                                                                       | new                                                                                    | PW13    |
| decorative types                    | pocket floor, facing             | [§ Decorative finishes](#decorative-finishes)                                                                                                                                                          | new                                                                                    | PW14+   |
| `carve`, `vcarve`                   | –                                | not in this proposal                                                                                                                                                                                   | –                                                                                      | –       |

Tabs, a chamfer's stepdown and corner lift stay **design data** ([audit § 6.3](../research/2026-12-06-plan-operation-audit.md#6-pain-points-and-coupling-a-pass-centric-model-meets)). The pass panel shows and edits them through the existing plan-only design edit, so no data moves.

### Roughing is a pass, with its own tool

Decided (coordinator, 2026-12-06; the user may veto): roughing is a **pass of the plan operation it serves**, and it may have **its own tool**. Design operations stay geometry intent. The machining choice (rough plus finish, which tools) lives in Plan.

- **Compatibility read, not a rewrite:** today's DF122/DF108 model, a pocket's or profile's `roughingPass` owning the design operation `<id>_roughing` with `roughingOf` (`src/core/design/roughing.ts`, [roughing.md § Model](../modes/roughing.md#model)), is read by `plan/build.ts` as the owner's `rough` pass. The rough pass takes its tool from the owned operation's tool field, its stock to leave from `roughingPass`, and its feeds from the owned plan operation's `overrides`/preset when that plan has one. The owned operation then builds **no plan operation of its own**. Files are not touched, and the gCode stays byte-equal (the same toolpaths, in the same tool runs).
- **Retirement on the design side (PW7):** Design's Roughing toggle and the `roughing` arg of `design.pocket.add`/`.update`/pattern tools are removed. Roughing is added in Plan (Passes › `+` › Roughing), per plan, as other machining choices are. `syncRoughing` stops creating owned operations. Existing `roughingPass`, `roughing: true` and `roughingOf` fields stay optional in the schema, are read as above, and are dropped from a record the next time that operation is written through Design. A plan whose operation has materialised `passes` ignores the design-side roughing.
- **Rough pass tool auto choice:** the largest fitting flat or bull-nose end mill, using [roughing.md § Tool](../modes/roughing.md#tool-automatic-or-the-users-choice)'s rules (≤ 0.6 × narrowest width, `dfm.roughingNoGain`), now run in Plan.
- **Standalone clearing operation:** kept only for **multi-feature or region roughing**: one clearing across several pockets, or a reference region (Fusion-style). It is a plan-only operation over several design operations (`designOperationIds` already holds several for grouped drillings). The passes of later operations treat what it leaves as rest material. Facing stays its own operation.

### Per-pass tools and sequencing

Per-pass tools make **the pass, not the operation, the unit of sequencing**. This is the main refactor (PW7), and its ripple ([audit § 6.2](../research/2026-12-06-plan-operation-audit.md#6-pain-points-and-coupling-a-pass-centric-model-meets)):

| Area                                                                   | Change                                                                                                      |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Tool runs (`plan/tool-runs.ts:18`)                                     | Split where a **pass's** tool changes; a run is a list of `(op, pass)`                                      |
| Order ([machining order v2](../modes/plan-v0.4.md#machining-order-v2)) | Sequenced items are passes; a pass follows earlier passes of its operation and its operation's dependencies |
| Z reference and stickout                                               | Per tool run, as today, now keyed by the pass's tool                                                        |
| `Toolpath` (`toolpath/model.ts:171`)                                   | One per `(op, tool)`; `spindleSpeed` per pass                                                               |
| Export (`post/export.ts:171`)                                          | Tool numbering and M0 tool changes per pass tool; program labels "Pocket 1 · Roughing"                      |
| Run: operations list (DF226), resume (DF85), cut marks                 | Rows and resume points per `(op, pass)`; an operation is cut when all its enabled passes are                |
| In-process stock, checks, time                                         | The "already cut" predicate and findings per pass; time per pass                                            |
| Navigator                                                              | An operation row shows its pass tools as chips; the row stays one row                                       |
| Design tool field                                                      | Means the operation's **main (finishing) tool**; rough passes have their own auto choice                    |

**Default order: by tool** (PQ2). Machining order v2 already takes every ready operation of a tool into its run ([plan-v0.4.md](../modes/plan-v0.4.md#machining-order-v2)). Per pass, that becomes: all T4 roughing across the setup, then all T2 walls and floors. This minimises M0 changes on a manual-change router. **By operation** (each operation's passes back to back) is a per-plan option, `sequencing?: 'byTool' | 'byOperation'`, where absent means by tool, today's behaviour.

### Generation: from a switch to a registry

`src/core/plan/passes/registry.ts` holds one entry per pass type:

```ts
interface PassTypeDef<T extends PassType> {
  type: T
  kinds: readonly OperationKind[] // where it may appear
  params: z.ZodType<ParamsOf<T>> // persisted and agent schema, terse describes
  defaults(ctx: PassContext): ResolvedParams<T> // today's resolveStrategy pieces
  issues(ctx, params): Finding[] // today's strategyIssues pieces
  engagement(ctx, params): Engagement // for feeds (suggest.ts)
  generate(ctx, params, feeds): GeneratedPass[] // calls the existing generators
}
```

- **PW2:** `requestOf` (`toolpath/inputs.ts:319-923`) is rewritten as "for each enabled pass, `registry[type].generate`". In the first step, an operation's derived `rough` plus `walls` call the existing generator once, which already emits `Pass.kind rough/finish`. The adapter tags the moves with the pass ids. The goldens stay byte-equal.
- **PW6** splits a generator only where a pass gains its own params (separate `walls`/`floor` in `region-pocket.ts`/`region-profile.ts`, the peck schedule in drilling).
- `STRATEGY_KEYS` and `feedFieldsOf`, the renderer's contract today, are replaced by the registry's `params` schema and a `fieldsOf(type)` export. The renderer's `model.ts` reads those.

### Per-pass feeds

`resolveFeeds(op, pass, ctx)` (`plan/feeds.ts:480`) resolves in today's order (override → preset or calculator → fallback) with the pass's engagement and level. `ResolvedFeeds` gains `pass` and `why` ([§ Feeds levels](#feeds-levels-and-recommendation-engine)). Spindle speed becomes per pass in PW6 (an `S` change between passes; GRBL accepts `M3 S…` mid-program). Until then, the passes of an operation share the first pass's speed, as today.

## 2D drawing view

`OperationDrawing` (`modes/plan/workbench/drawing/`) is a drawing sheet of the selected operation in its setup's frame: a **plan view** (top) and a **section** strip (side) below it, sharing X.

| Pass type        | Plan view                                                                        | Section                                     | Default dimensions (keys)                                     |
| ---------------- | -------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------- |
| rough / clearing | Region outline, the pass's toolpath projected and coloured by role, entry marker | Stepdown levels, stock to leave band        | `stepover`, `stockRadial`, `stockAxial`, `stepdown`, `helixD` |
| walls            | Finished wall, the offset of each finishing pass, lead-in/out                    | Finishing stepdown levels                   | `allowance`, `finishStepover`, `finishStepdown`               |
| floor            | Floor raster or rings                                                            | Floor at depth                              | `stepover`, `depth`                                           |
| profile          | Cut side, tabs as markers, ramp                                                  | Depth, tab height, breakthrough             | `depth`, `tabWidth`, `tabHeight`, `breakthrough`              |
| drill            | Holes, helix circle                                                              | Peck schedule (each peck and retract drawn) | `firstPeck`, `decrement`, `minPeck`, `retract`, `depth`       |
| chamfer          | Edge, chamfer width band                                                         | V profile at depth, tip offset              | `width`, `depth`, `angle`                                     |
| engrave          | Line with depth colour                                                           | Depth along the path                        | `depth` (start, end)                                          |
| decorative       | Stroke field preview with depth colour scale                                     | Min/max depth, scallop                      | `depthMin`, `depthMax`, `pitch`, `scallop`                    |

- **Reuse:** the view math from `viewport/flat-view.ts`; pan, zoom, grid and snapping from `ShapeView.tsx`/`snap.ts` (extracted into a shared `FlatCanvas` in PW8, not copied); dimension drawing from `ui/explain/Diagram.tsx` (`DimArrow`, `DimChain`); section geometry from `viewport/sketch.ts`. The toolpath projection reads the cached toolpath (`plan.toolpath.get`) and its move roles (DF225).
- **Dimensions are movable, never auto-placed:** a dimension without a stored position is drawn at a **fixed rule offset** (outside the geometry's bounding box, on the side of its feature, 8 mm at sheet scale). That rule is deterministic, and there is no spreading or collision solver. Dragging a dimension moves its line and label, and the position is stored as an **offset in model millimetres from its anchor feature**, so it follows zoom and small geometry edits. Double-clicking the value edits the param in place (a quantity field). A dimension whose anchor disappears falls back to the rule offset.
- **Where positions live:** in the **project**, on the plan operation's `drawing` map keyed `passId.dimKey` (PQ3 recommendation). It is optional and additive, and undo is merged per drag. Choosing UI settings instead would change only the store.
- Labels on the drawing are values and short terms only; each dimension's (i) explains it.

## Simulation in Plan

The steps follow [audit § 4](../research/2026-12-06-plan-operation-audit.md#4-simulation-and-2d-drawings), and this delivers SM9's "Plan mode reuse" ([run-simulation.md § Slices](../modes/run-simulation.md#slices)):

1. **Start stock:** `inProcessStockInput` takes a predicate ("everything sequenced before this pass", earlier setups turned into this setup's frame) in place of the hard-coded `cutTest`.
2. **Sweep in a worker:** a core worker task (beside `simulateHeightmapTask`, `src/core/workers/tasks.ts:560`) sweeps the start stock into a `ColumnMap` (`columnsOf`, `ColumnMap.reset`), then the scope's moves. The renderer gets tiles, so nothing heavy runs on the main thread (fixing the audit's surprise).
3. **Moves:** the scope's machining program blocks (the neutral `MachiningProgram` with roles, from the same export path) become motion segments, honouring SMQ11's "program-driven": what is exported is what is simulated. No acceleration is modelled, and rapids cut as in Run.
4. **Source:** `PlanSimSource implements SimStockSource` (`get`/`subscribe`) with an identity pose feeds `SimStockLayer` in the shared viewport's simulation scene.
5. **Scope and scrubber:** `Operation` (all its passes) or `Pass` (the start stock includes earlier passes). A scrubber with play/pause and speed, and time from the planner-time model. `ColumnMap.sweep`'s dirty tiles make scrubbing incremental. Peck, ramp and lead moves are visible.
6. **Later:** Plan's CPU in-process stock mesh (`useInProcessStock.ts`) moves onto the same layer, so there is one stock renderer.

The performance budget is Run's (frames p50 ≤ 16 ms). The sweep's 2.4–2.7× emulator time is acceptable here, since there is no real-time constraint, but the first frame must arrive within 1 s for a typical operation, with an indicator after `--delay-indicator`.

## Feeds levels and recommendation engine

### Levels

One **level** per pass (`feeds.level`), with a default per machine (an optional `feedsLevel` on the machine item; absent = `normal`). It offsets the machine's rigidity preset ([feeds-speeds.md § Machine rigidity presets](../architecture/feeds-speeds.md#machine-rigidity-presets)) instead of replacing it: rigidity says what the frame can take, and the level says how much of that the user wants to use.

| Level               | a_p (× rigidity `apFactor`) | a_e (× stepover) | `rangePos` (chip load position) |
| ------------------- | --------------------------- | ---------------- | ------------------------------- |
| conservative        | 0.6                         | 0.75             | unchanged                       |
| semi-conservative   | 0.8                         | 0.9              | unchanged                       |
| **normal**          | 1.0 (today's numbers)       | 1.0              | unchanged                       |
| slightly aggressive | 1.2                         | 1.1              | +0.15, at most 1                |

**Rules** (tested core invariants in `feeds-speeds/levels.ts`):

1. "Conservative" means **shallower and narrower first**. Chip load is never lowered by the level, so it never drops into rubbing (`feeds.rubbing` floor, [hobby-machine realism](../architecture/feeds-speeds.md#hobby-machine-realism)).
2. Never beyond the tool maker: `rangePos ≤ 1`, a_p ≤ the material row's `apSlot` × 1 at rigidity `rigidMill`, a_p ≤ flute length.
3. Never beyond the machine: feed ≤ `maxFeedRate` (`$110`–`$112`) along the move's axes, rpm within the spindle range, power ≤ available power. DF139's adapt-down still applies to presets.
4. Locks win (a locked field is not scaled). A lock that a level change breaks goes inactive, as today (`feeds.lockInactive`).
5. `normal` reproduces today's values exactly, so the goldens don't move.

### Data the engine uses

Tool (type, Ø, flutes, flute length, tip angle, stickout, holder); material (class and name); machine (rigidity, spindle power and range, `$110`–`$112`, acceleration for time); the pass type's engagement (slot, stepover, plunge, ramp, drill, chamfer, taper); the pass's params (depth, stepover); the user's **proven presets** for similar combinations ([§ Presets](#presets)); and the operation's findings. All of these exist except the level and proven presets.

### The "why"

`ResolvedFeeds.why` is a list of `{ factor, effect }` labels such as "Extrusion frame · a_p 0.3×", "Ø 3.175 · chip load 0.025", "$110 · feed capped 2000", "Level conservative · a_p 0.6×". The Feeds tab shows them under a **Why** disclosure (closed by default, sentences allowed inside per ui.md), and the level control's active (i) opens a `chart` of the four levels' a_p, a_e and time with the current one marked. Next to the level: a **load gauge** (chip load in range, power share) and the pass's estimated time. Every number comes from the core functions that make the gCode ([info-tips.md § Real data only](../conventions/info-tips.md#view-kinds)).

## Presets

- **Store:** a new library item kind `cuttingPreset` (`LIBRARY_ITEM_KINDS` gains it; one file per item, so additive). An item that does not parse is skipped with a finding, never blocking the library (required by PW11; tested). Tool presets (`CuttingPresetDto` on the tool) stay and are ranked as source `tool`.
- **Key:** `passType` (required); `tool` (exact snapshot id, optional) or `toolType` + Ø + flutes (+ tip angle for V-bits and chamfer mills); `materialClass` (+ material name, optional); `machineId` (optional) + its rigidity at save time.
- **Values:** feeds as **ratios where sensible**: a_p/D, a_e/D, chip load per Ø band (fz), cutting speed vc (rpm computed), plunge as a factor of feed. The absolutes are kept for display. The pass params that are not feeds (stock to leave, direction, entry, finishing passes, spring pass, peck schedule) are optional. "Finishing especially": the built-in set is richest for `walls` and `floor`.
- **Built-ins:** in code, `src/core/presets/builtin.ts`, fixed ids, as `design/engraving/presets.ts` does. They are conservative, per pass type × tool type × material class, written as ratios.
- **Provenance:** `builtin` · `recommended` (calculated) · `user` · **`proven`** (the user marked it "Proven" after a cut; Run offers the mark when a job finishes, PW11 later). Shown as a chip.
- **Relevance score** (`src/core/presets/rank.ts`, generalising `plan/suggest.ts`): hard filters first (same pass type family; same tool type; same tip angle for V-bits), then points: tool (exact 40; Ø within ±25 % → up to 25; same flutes 5) + material (exact 25; same class 15; neighbouring class 5) + machine (same 15; same rigidity 8) + provenance (proven 10, user 6, builtin 4, recommended 2) + recency (≤ 5, half-life 90 days). Each row shows its match chips ("Same tool · Other oak"). Values are adapted down to the plan machine ([DF139](../architecture/feeds-speeds.md#recommended-presets-on-the-plan-machine-hardening-df139)) and scaled from ratios to the current tool.
- **Applying** copies the values into the pass and sets `preset: { source, id, revision }`. A later edit of the preset changes nothing silently: a "Preset changed" chip offers Update, mirroring snapshots' "Update from library".
- **UI:** the Presets tab shows the ranked list for the selected pass (top 8, then More), Apply, and **Save as preset…** (dialog: name, which keys to bind, defaulted on for this machine, tool and material). The pass list's (i) and the Feeds tab's group (i) open the same list as a `presets` view ([info-tips.md § View kinds](../conventions/info-tips.md#view-kinds)). The Library window gets a Presets list later.
- **Per operation templates** (a set of passes) come after per-pass presets (PQ5).

## Decorative finishes

These are pass types on a pocket floor or a faced area, each with **its own tool** (per-pass tools, PW7). Decorative finishing of a free region with no operation under it needs a design region, and that is left for later.

| Type                               | Params (Basics; _More_)                                                                                                         | Tools                         |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `texture` – texture                | max depth, min depth (% of max), stroke length (max, min %), stepover, angle; _overlap %, variation %, boundary offset, seed_   | ball, tapered ball, core box  |
| `raster` – decorative raster       | stepover or target scallop height, angle, depth; _Z jitter ± (min/max depth), seed_                                             | ball, tapered ball, bull nose |
| `crosshatch` – crosshatch finish   | as raster, two angles                                                                                                           | ball, tapered ball, V-bit     |
| `spiral`, `radial`                 | centre, pitch or scallop, depth; _Z jitter, seed_                                                                               | ball, tapered ball, V-bit     |
| `perlee` – perlée / engine turning | spot Ø, pitch (default ½ spot), overlap order (rows/spiral), depth (constant)                                                   | flat or ball (spot facing)    |
| fluting                            | today's Line with start → end depth ([engraved-patterns.md](../modes/engraved-patterns.md)); a built-in preset set, no new type | ball, V-bit, core box         |

- **Z variation** is always a **min/max depth pair** (Vectric's model), never a raw noise amplitude. Max depth ≤ the tool's pass depth and flute length (`passes.decorDepth`).
- **Seed:** an integer, by default derived from `op.id + pass.id`, so recalculation is reproducible (unlike Vectric). A Reseed button picks a new one.
- **Tool rules** go through the existing tool-fit machinery (`design/tool-choice.ts`): a flat end mill on texture or raster is refused with a reason. A core box bit is modelled as a ball end mill (no new tool type).
- The scallop height formula (h = R − √(R² − (s/2)²)) becomes a tested core function used by the drawing, the (i) sketch and the generator.

## Learning layer

Optional and quiet: no wizards, no sentences on screen, at most two disclosure levels.

- **Per pass type:** the pass header's active (i) offers `reference` (what the pass does, the G-code words, when to use it), `anim` (the pass's motion loop) and `sketch` (the pass with real values).
- **Per param:** (i) with a `sketch` from real data: stepover with its scallop, ramp angle, peck schedule, stock to leave, spring pass.
- **Explain overlay on the drawing:** a toggle in the canvas toolbar that annotates the drawing (stepover arrows, chip-thinning note, scallop cross-section). The info-tips `show` kind is extended to "the mode's canvas (3D view or drawing)"; that table is edited first (PW0).
- **"Show why" setting (PQ8):** when on, the Feeds tab's Why disclosure and the drawing's explain overlay start open. When off, everything stays behind (i).
- The glossary terms in labels are `Term`s that link to the wiki ([principles.md §5](../principles.md#5-user-friendly-beginner-friendly-highly-graphical)).

## Agent API

- **`plan.operation.update`:** `passes?: PassArg[]` **replaces** `strategy`, `overrides`, `locks`, `presetName` and `auto` (the audit's budget rule, [audit § 5](../research/2026-12-06-plan-operation-audit.md#5-agent-api-surface)). A `PassArg` is `{ id?, type, enabled?, tool?, params?, feeds?: { level?, preset?, overrides?, locks? } }`, and a partial pass merges by `id`.
- **Budget:** the classic listing has ~4,800 chars left of 120,000. To stay inside it, the listed schema types `params` as an object described in one line ("per-type keys; see plan.pass.types"), and a read-only command **`plan.pass.types`** returns each type's full param schema and defaults. Results don't count toward tools/list. Net: one small tool added, ~15 described strategy keys removed. The PW4 slice measures it, and `code-tools.test.ts` asserts it.
- **Presets:** there are no new preset tools. `library.add`/`list` are generic over kinds (`cuttingPreset`). The ranked list for a pass is part of `plan.operation.feeds.get`'s result. Applying one is `plan.operation.update { passes: [{ id, feeds: { preset } }] }`.
- **Sequencing:** `plan.update { sequencing }`. Rough passes replace Design's `roughing` args (removed in PW7, which also saves chars).
- **Code mode (DF186):** the typed `dfyom` API is generated from the same Zod ([proposal-code-execution-mcp.md](proposal-code-execution-mcp.md)), so code mode gets the full per-type union through `api_search` at no listing cost. **Order:** PW4 does not wait for DF186. C0–C5 are done, and the classic listing stays behind `--tools all` with its budget (CQ7). PW4 lands after C7's re-measure only if both touch `code-tools.test.ts` at the same time. Primer prose (`agent/primer.ts`) and `plan_get`/`plan.operation.list` shapes (`agent/shape.ts`) change in the same slice.

## Slices

PW1–PW4 are refactors with no visible change and byte-equal goldens. PW5 is the first visible step. Every slice ends with `npm run check`; UI slices add renderer tests with axe, a hidden-window e2e (`DFYOM_HIDE_WINDOWS=1`) and captures at 1280 and 1680 px.

| Slice | What                                                                                                                                                                                                                                                               | Tests / e2e / captures                                                                                        | Needs      | Status |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ---------- | ------ |
| PW0   | **Docs:** this proposal accepted; updates to plan.md, roughing.md (compatibility read, retirement), feeds-speeds.md (levels), library.md (`cuttingPreset`), info-tips.md (`show` on the drawing), run-layout.md (dock in Plan), ui.md (Plan workbench), llm-api.md | Docs review                                                                                                   | PQ answers | todo   |
| PW1   | **UI hygiene:** shared helpers out of `PlanInspector.tsx` (`NameField` ×3, `planWarningView`), typed snapshot values, `usePlanScene` split, stale `Section`/banners                                                                                                | Existing renderer tests and e2e unchanged; captures identical                                                 | –          | todo   |
| PW2   | **Pass registry + derived passes** (read-only): `derivePasses`, registry entries for today's kinds, `requestOf` → per-pass generate, `Pass.passId`; `STRATEGY_KEYS` → `fieldsOf`                                                                                   | Byte-equal toolpath and GRBL goldens; derive → request equality over every fixture                            | PW0        | done   |
| PW3   | **Per-pass feeds resolution:** `resolveFeeds(op, pass)`, the DF74 finishing feed as the `walls` default, `why` output                                                                                                                                              | Byte-equal goldens; feeds unit tests per pass                                                                 | PW2        | todo   |
| PW4   | **Persisted `passes?` + command:** optional field, one owner per value, `plan.operation.update { passes }` replacing flat args, `plan.pass.types`, primer and shapes                                                                                               | Load tests with both shapes (own fixtures shaped like the user's projects); tools/list budget; agent tests    | PW3        | todo   |
| PW5   | **Workbench shell:** Plan dock (Passes/Feeds/Presets with today's params and feeds), canvas segmented control (Drawing placeholder, 3D), `W`, `[`/`]`, inspector reduced to operation level, 3D highlight/dim/frame and click-to-select                            | Renderer + axe; e2e: select op → dock, toggle, keys; captures                                                 | PW1, PW4   | todo   |
| PW6   | **Separate finishing and drilling passes:** `walls` and `floor` with own params and feeds, spring pass, facing floor finish, peck schedule (first, decrement, minimum, retract, dwell) written out, per-pass spindle speed                                         | New goldens for the new options only; defaults byte-equal; heightmap oracles                                  | PW5        | todo   |
| PW7   | **Per-pass tools and by-tool sequencing:** rough pass with own tool, owned roughing operations read as passes, design Roughing retired, the ripple table above, `sequencing` option                                                                                | Byte-equal goldens for projects with today's roughing; tool-change counts; Run resume and cut-mark tests; e2e | PW6, PQ2   | todo   |
| PW8   | **2D drawing:** `OperationDrawing` (plan view + section), toolpath projection by role, per-pass dimensions, drag and persist (`drawing`), click-to-edit, shared `FlatCanvas`                                                                                       | Dimension model unit tests; renderer + axe; e2e drag survives reload and undo; captures                       | PW5, PQ3   | todo   |
| PW9   | **Plan simulation:** predicate start stock, worker sweep, `PlanSimSource`, Simulation canvas, scrubber, scope op/pass; SM9 row updated                                                                                                                             | Sweep oracle vs `simulateHeightmap`; perf test (first frame); e2e play/scrub; captures                        | PW5        | todo   |
| PW10  | **Feeds levels:** `level` in `CuttingInput`, machine default, per-pass level, gauge, time, Why, level chart (i)                                                                                                                                                    | Invariant tests (no rubbing, caps, `normal` = today); one golden per level                                    | PW3, PQ4   | todo   |
| PW11  | **Presets:** `cuttingPreset` kind, built-ins, `rank.ts`, Presets tab, Save as preset…, provenance, Update chip, skip unreadable items; "Proven" from Run later                                                                                                     | Ranking unit tests; library load tests; renderer + axe; e2e save → pick in another project                    | PW10, PQ5  | todo   |
| PW12  | **Advanced strategies:** direction per pass, lead-in/out options (exposing DF220's leads), order by depth or region, expanded entry                                                                                                                                | Goldens per new option; oracles                                                                               | PW6        | todo   |
| PW13  | **Cross-feature clearing operation:** plan-only `clearing` over several regions; later passes as rest machining                                                                                                                                                    | Rest oracles; goldens; e2e                                                                                    | PW7        | todo   |
| PW14  | **Decorative finishes 1** (PQ6): texture and raster/crosshatch with seed, min/max depth, tool rules, drawing and simulation views                                                                                                                                  | Reproducibility test (same seed, same gCode); tool-fit tests; captures                                        | PW7, PW8   | todo   |
| PW15  | **Decorative finishes 2:** spiral, radial, perlée; fluting presets                                                                                                                                                                                                 | As PW14                                                                                                       | PW14       | todo   |
| PW16  | **Learning layer:** pass `reference`/`anim`/`sketch` views, param sketches, drawing explain overlay, Show why setting                                                                                                                                              | Renderer + axe per view; text alternatives; reduced-motion tests                                              | PW8, PW10  | todo   |

PW8, PW9 and PW10 can run in parallel after PW5; PW11 follows PW10.

### Implementation (PW2)

Built 2026-12-06 on a branch (status `done` there; merged only after the user's OK), provisionally under PQ7's recommendation (a refactor with nothing visible). No persisted model, UI, agent API (tools/list +0) or gCode change.

- **Model (user, 2026-12-06): "Design produces operations, Plan produces passes."** A pass is a plan-level entity that targets **one or more** operations (later: one roughing over Pocket 1–3, one chamfer pass over several edges), or an operation gets its own pass. So the derived structure is `DerivedPass { id, type, enabled, targets: OperationRef[], tool, params, feeds }` (`src/core/plan/passes/model.ts`) and every generator takes the pass and its resolved targets, never one hard-wired operation. Today a pass targets its plan operation's design operations (several for grouped drillings, chamfers and clone groups) or, for an alignment aid, the aid (`OperationRef { kind: 'aid' }`).
- **Derivation** (`derive.ts`, `derivePasses(input)` over the plan operation's input: operations, resolved strategy, aid, tool snapshot, feeds): pocket → `rough` + `walls`; profile → `profile` + `walls`; an owned roughing profile (DF122 R4) or roughing pocket → `rough` + `walls`; facing → `rough`; drilling (and a registration hole) → `drill`; chamfer → `chamfer`; Line → `engrave`; witness mark → `mark` (a pass type added for the aid, no params). `walls` holds `finishAllowance`/`finishStepdown` and is disabled when the allowance is 0 (its stepdown is still passed, as before). Ids are the types. The roughing margin (`roughingLeave`) is already in the input's strategy, so a roughing operation's `walls` carries its wall margin.
- **Owned roughing operations stay their own plan operations** in PW2 (each derives its own `rough` pass); reading them as the owner's rough pass changes plan structure and tool runs, so it is PW7's.
- **Registry** (`registry.ts`): per pass type, the strategy fields it owns per operation kind (`fieldsOf(type, kind)`) and its request generator per kind (`src/core/toolpath/requests/`: `facing.ts`, `pocket.ts`, `profile.ts`, `drilling.ts`, `chamfer.ts`, `line.ts` with `mark`, shared `context.ts` and `params.ts`). `requestOf` (`toolpath/inputs.ts`) resolves the geometry, keeps the clone-group split, derives the passes and calls the one enabled pass with a generator; `walls` has none and is carried by the rough or profile generator, which already emits `Pass.kind` `rough`/`finish`. Generators read params and feeds from the passes, not from `input.strategy`/`input.feeds`.
- **`Pass.passId`** (`toolpath/model.ts`, schemas): set on the host by `ensureToolpath` (`tag.ts`: `rough` → the generating pass, `finish` → an enabled `walls`, else the generating pass, `drill` → `drill`). Not in the program or the agent summary.
- **`STRATEGY_KEYS` stays** as the flat `strategy` record's contract (commands and renderer) until PW4 removes the record; `fieldsOf` is tested to split each kind's keys over its pass types without loss or overlap. The renderer moves to `fieldsOf` with the dock (PW5).
- **Byte-equality:** during one full test run (668 files), every `toGeneratorInputs` call also ran the former switch (a temporary copy, not committed) and compared both results as JSON, raw and key-sorted: all 1960 requests (and the one refusal) were identical. The toolpath, GRBL and derivation goldens did not move, and the hidden golden-path e2e passed. Tests: `plan/passes/derive.test.ts` (per kind, aids, disabled walls, targets), `plan/passes/registry.test.ts` (one entry per type, every operation kind generated by exactly one enabled pass, fields split, tags).

## Questions for the user

Each has a recommendation. "PQ1 ok" takes it, and "PQ ok" takes all. The rest is decided above as stated assumptions: roughing as a pass with its own tool (coordinator's call, veto-able); derive instead of convert on load; dock reuse; per-pass presets stored as ratios; no "workbench off" setting.

1. **PQ1 – What the centre shows when an operation is selected.** (1) The drawing replaces the 3D view automatically, 3D one key away (`W`); the last choice is remembered. (2) 3D stays; the workbench opens on demand. (3) As (1), but at ≥ 1680 px the default is Drawing and 3D side by side. _Recommendation: (3)._ It is what you asked ("focus on planning its cutting"), and wide screens keep the setup in sight at no cost.
2. **PQ2 – Default sequencing once passes have their own tools.** (1) **By tool:** all roughing with T4 across the setup, then all finishing with T2; fewest tool changes. (2) **By operation:** each operation's passes back to back. Either way the other stays a per-plan option. _Recommendation: (1) by tool._ Fewer manual tool changes on the 3020, and it is what machining order v2 already does per operation today.
3. **PQ3 – Where dragged dimension positions are saved.** (1) In the project (the plan operation), so they travel with the file and undo works. (2) In your app settings, per computer. _Recommendation: (1)._ A drawing's dimension layout is part of the drawing, as in CAD.
4. **PQ4 – Default feeds level and what "normal" means.** (1) Normal = today's numbers, and it is the default; each machine can set its own default level. (2) Conservative is the default, so every new cut is shallower than today. (3) Ask once per machine when it is set up. _Recommendation: (1)._ Your proven cuts stay reproducible, and the rigidity presets already encode hobby realism; beginners pick Conservative in one click.
5. **PQ5 – Preset scope.** (1) Per pass type (one pass's feeds and params). (2) Per operation (a template of all its passes). (3) Per pass now, operation templates later. _Recommendation: (3)._ Per-pass presets are what "finishing especially" needs and rank cleanly; templates build on them.
6. **PQ6 – First decorative finishes.** (1) Texture plus raster/crosshatch. (2) Fluting plus perlée. (3) All at once. _Recommendation: (1)._ They cover the "hand-tooled" and the "scalloped" look with ball and tapered ball tools you already model; fluting already exists as a Line.
7. **PQ7 – When to start.** (1) PW0–PW4 (refactors, nothing visible) now beside hardening; visible slices after your X1 cut. (2) Everything after X1. (3) Everything now. _Recommendation: (1)._ The refactors don't change any gCode and make the later slices small.
8. **PQ8 – Learning switch.** (1) No switch; everything stays behind (i). (2) A "Show why" setting that opens the Why lines and the drawing's explain overlay by default. _Recommendation: (2)._ It costs one setting and helps while learning; off, the screen is as quiet as (1).

## Risks

- **Byte-equality during PW2–PW4.** The registry adapter could reorder moves. Mitigation: goldens are the gate, and derive → request equality is tested over every fixture.
- **PW7's ripple** reaches Run's resume and cut marks, which the user relies on at the machine. Mitigation: own slice, today's roughing projects must give identical programs, Run resume tests per `(op, pass)`, a virtual-machine run before merge.
- **Compatibility read of owned roughing** could double-cut if a plan materialises passes while the design still owns `<id>_roughing`. Mitigation: one rule (materialised passes ignore design roughing), tested.
- **tools/list budget.** Mitigation: `params` as a described object plus `plan.pass.types`; measured in PW4.
- **Screen space at 1280 × 800.** Canvas, dock and inspector compete. Mitigation: dock maximise as "focus", folding panes, measured minimum widths (RL6 method).
- **Simulation cost** on large operations. Mitigation: worker, first-frame budget, resolution from Run's limits.
- **Level misuse:** "slightly aggressive" on a weak frame. Mitigation: hard caps (tool maker, `$110`–`$112`, power) and DF139 adapt-down are invariants, not defaults.
- **Scope creep** (carving, V-carve, templates). Mitigation: listed as non-goals; each is a later pass type.
