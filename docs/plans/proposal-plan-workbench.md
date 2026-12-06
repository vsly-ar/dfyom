# Proposal: the Plan operation workbench (passes, drawing, simulation, levels, presets)

Status: accepted by the user 2026-12-06 ("ok great!", terminal; PQ1–PQ8 taken on the recommendations, TG #695) · was draft (proposed 2026-12-06 from the user's request of 2026-12-06, revised the same day to the user's model decisions (Plan produces passes, owned per setup, shareable with per-target overrides); epic **PW**; awaits the user's answers to [PQ1–PQ8](#questions-for-the-user); nothing user-visible starts before they are answered and PW0 is accepted) · Plan: [v0.7-plan-workbench.md](v0.7-plan-workbench.md) (slice status) · Research: [code audit](../research/2026-12-06-plan-operation-audit.md), [CAM survey](../research/2026-12-06-cam-operation-config.md) · Base: [plan-v0.1.md § Pass strategies](../modes/plan-v0.1.md#pass-strategies-v01), [roughing.md](../modes/roughing.md), [feeds-speeds.md](../architecture/feeds-speeds.md), [library.md](../architecture/library.md), [run-layout.md § 3](../modes/run-layout.md#3-the-dock-under-the-3d-view), [run-simulation.md](../modes/run-simulation.md), [info-tips.md](../conventions/info-tips.md), [ui.md § Labels, not sentences](../conventions/ui.md#labels-not-sentences-df228), [proposal-toolpath-ir.md](proposal-toolpath-ir.md), [proposal-code-execution-mcp.md](proposal-code-execution-mcp.md), [migrations.md § Pre-alpha](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet) · Terms: [glossary.md](../glossary.md)

**Proposal, not a plan of record.** The user asked (2026-12-06) that selecting an operation in Plan should "focus on planning its cutting instead of the 3D view", 3D kept "as an (not only) option"; then a drawing-style 2D view with movable, remembered dimensions ("no automatic placement"), a simulation like Run's, each pass type configured separately, presets ("finishing especially"), decorative finishes with slight Z variation, smarter strategies, a beginner recommendation engine with four levels, optional learning, and user presets per machine, tool, material and operation, ranked by relevance. "Not everything visible at once." Question ids `PQ`; slices `PW`.

Status values: `done` · `doing` · `todo` · `blocked` (say on what) · `dropped` (say why).

## Summary

- **Model (decided by the user, 2026-12-06):** **Design produces operations, Plan produces passes.** Each setup owns an ordered list of **passes**; a pass has one or more **targets** (operations). An operation's machining is the passes that target it. A **shared pass** serves several operations (one roughing across three pockets, one chamfer along several operations' edges); a target may carry **pass overrides** (depths, stock to leave, entry, direction, tabs, feed scale, spindle speed under gCode control), and any operation can get a **separate pass**, its own copy, for a different tool or many differences. Roughing leaves Design entirely.
- **Data:** from PW4, persisted `setup.passes` is the **only** form; the flat strategy/feeds fields and Design's `<id>_roughing` operations are removed from the schema when their slice lands (the user, 2026-12-06: "pre-existing plans may break"). Until PW4, PW2 derives passes in memory from today's fields as the refactor's step. A plan that no longer loads is **reset on its own** (design kept, plan rebuilt with default passes) after confirmation. No conversion, no `schemaVersion` bump.
- **Layout:** with an operation selected, the centre becomes the **workbench**: a canvas (**Drawing** by default, **Simulation**, **3D**) over a Plan **dock** (Run's `ViewportDock`) with **Passes**, **Feeds**, **Presets**. The navigator gains a **Passes** view: each setup's passes in machining order.
- **Generation:** a **pass-type registry** in core replaces `requestOf`'s switch; generators take the pass's targets. It lands first with byte-equal goldens.
- **Feeds:** one **level** per pass over the machine's rigidity preset; depth and engagement drop first, never chip load below rubbing, never above tool-maker or machine limits.
- **Presets:** a new library kind `cuttingPreset`, per pass type, stored as ratios, ranked by relevance with provenance shown.
- **Order:** refactors first (PW1–PW4, nothing visible), the workbench shell (PW5), then one user-visible step per slice.

## Goals and non-goals

**For whom:** hobbyists first: sane defaults, one aggressiveness control, explanations one hover away, and passes wired automatically. Experts find every standard parameter within two disclosure levels, in industry terms (Fusion's Passes/Linking, G83 peck terms).

**Goals**

1. Selecting an operation puts its cutting at the centre; 3D stays one key away and keeps working for navigation.
2. Each pass type has its own clearly separated params, feeds and presets.
3. The refactor slices keep today's programs **byte-identical** (goldens guard the refactor, not old files); pre-existing plans may break once persisted passes land, and then only that plan is reset, never the project's design.
4. The cutting model in `src/core` becomes pass-centric and registry-driven, so new pass types are additions, not edits to a switch.
5. Feeds a beginner can trust: each shows its "why" and never exceeds limits.
6. Presets that build up with the user's experience and come back as ranked starting points.

**Non-goals:** 3D carving (ball-end raster or waterline over a model), V-carve with a clearing tool, tri-dexel simulation (later pass types); community presets (offline-first); wizards ([survey § 6](../research/2026-12-06-cam-operation-config.md#6-learning-content-without-clutter)); a deflection model; any `schemaVersion` bump or migration ([CLAUDE.md](../../CLAUDE.md)).

## Layout

### What the centre shows

| Selection in Plan              | Canvas (centre)                                                                         | Dock                                 | Inspector               |
| ------------------------------ | --------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------- |
| Nothing, a setup, the summary  | 3D, as today                                                                            | Hidden                               | As today                |
| A plan operation               | The canvas view last chosen (default **Drawing**; at ≥ 1680 px **Drawing \| 3D** split) | Passes · Feeds · Presets             | Operation level (below) |
| A pass (navigator Passes view) | As for an operation, framed on all the pass's targets                                   | Passes (that pass) · Feeds · Presets | The pass's targets      |
| Dock maximised                 | Hidden, frame loop paused (Run's maximised state)                                       | Fills the centre ("focus")           | Unchanged               |

- **Canvas views:** a segmented control at the canvas's top left: `Drawing` · `Simulation` · `3D`, plus `Split` where the width allows. `Drawing` is SVG over the paused viewport. `Simulation` and `3D` share the one existing `Viewport` (never remounted; no second WebGL context). The chosen view is remembered per window size class (UI settings, like `dockLayouts`).
- **3D with an operation selected** gains what the audit found missing ([audit § 1](../research/2026-12-06-plan-operation-audit.md#1-plan-mode-ui-today)): its toolpaths at full strength, the others dimmed, the camera framing it (`Viewport.focus`). A click on another operation's toolpath selects it.
- **No "workbench off" setting.** 3D plus a collapsed dock (`Ctrl/Cmd+J`) gives today's look; a setting would mean two inspector layouts.

### Inspector versus dock

| Stays in the inspector (operation level)                           | Moves to the dock (pass level)                                                             |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Header, name, read-only note, error                                | Passes touching the operation: add, remove, enable, Separate, Share with…                  |
| Checks (`WarningList`); a pass finding links to its pass and field | Per pass: targets and their overrides, params in sections, tool chip                       |
| Main tool (the design tool field's tool), Why this tool            | Feeds per pass: level, fields with source tag, lock and reset, chip load, gauge, time, Why |
| Tool setup (stickout, Z reference) per tool used                   | Presets per pass: ranked list, provenance, Apply, Save as preset…                          |
| Design copy (`PlanCopyGroup`), alignment aids                      | –                                                                                          |

The inspector's `plan.op` tabs Cut / Feeds / Design shrink to one column: Tool, Tool setup, Design. The Strategy group and Feeds tab become the dock's Passes and Feeds tabs, reusing `StrategyGroup`'s field logic and `FeedField`.

### The dock in Plan

`ViewportDock` and `dock-layout.ts` are generic over a mode's tab registry ([run-layout.md § 3.11](../modes/run-layout.md#311-implementation-notes)). Plan registers `PLAN_DOCK_TABS = ['passes', 'feeds', 'presets']`; the **pass** is a selection inside them, not a tab. Panes, folding, maximise, keys and persistence (`dockLayouts['plan.narrow' | 'plan.wide' | 'plan.xwide']`) are reused.

| Size class | Default arrangement              | Minimum widths (rem, to be measured as in RL6) |
| ---------- | -------------------------------- | ---------------------------------------------- |
| narrow     | One pane: Passes, Feeds, Presets | Passes 36 · Feeds 22 · Presets 22              |
| wide       | [Passes, Presets] · [Feeds]      |                                                |
| xwide      | [Passes] · [Feeds] · [Presets]   |                                                |

**Passes tab:** a **pass list** (14 rem) of every pass targeting the selected operation, in machining order (enable box, type icon, name, tool chip, `⧉ n` when shared, state dot), and the selected pass's params on the right. A shared pass's header reads **Shared · n operations**, lists its targets (each a link that selects it) and offers **Separate**; an unshared one offers **Share with ▾** (only compatible passes listed, [§ Sharing rules](#sharing-rules)). Params follow the survey's section order ([§ Recommendations 1](../research/2026-12-06-cam-operation-config.md#recommendations-for-dfyom)): **Basics** (3–5 fields) · **Entry** · **Depths** · **Linking**, each an `InspectorGroup` with its own `.More`: the only two disclosure levels.

**Navigator Passes view:** a segmented `Operations | Passes` control on top of the navigator. Passes lists, under each setup, that setup's passes **in machining order**, grouped into tool runs, each row with its targets. Drag reorders within the [order rules](#order); `Order ▾` reorders all by tool or by operation. Selecting a pass selects its targets in the canvas.

### Sketches

**1280 px**, an operation selected, its shared roughing pass open:

```
┌ Navigator ──┬ [Drawing│Simulation│3D]   Pocket 1 · Roughing          ┬ Inspector ─────┐
│[Operations│ │      ┌──────────────────────────┐      ← 2.4 →         │ Pocket 1   (i) │
│    Passes]  │      │ ╭────────────────────╮   │  ┌ ┄ ┄ ┐ Pocket 2    │ Checks  ⚠ 1    │
│ Setup 1  ▾  │      │ │ ╭──────────────╮   │   │  ┆     ┆ (dimmed)    │ Tool           │
│  Facing     │      │ │ ╰──────────────╯   │   │  └ ┄ ┄ ┘             │  T2 Ø6 flat ▾  │
│ ●Pocket 1   │      │ ╰────────────────────╯   │ ↕ 0.3                │  Why (i)       │
│  Pocket 2   │      └──────────────────────────┘                      │ Tool setup  ▸  │
│  Pocket 3   │  ▁▁▁ section ▁▁▁  ⇣1.5 ⇣1.5 ⇣1.5  ⊥0.3                │ Design      ▸  │
│  Profile 1  ├────────────────────────────────────────────────────────┤                │
│             │ Passes │ Presets ┊ Feeds                    ⫼  ⤢  ▾    │                │
│             │ ☑ Roughing T4 ⧉3 │ Shared · 3 operations  Separate (i) │                │
│             │ ☑ Walls    T2    │  Pocket 1 ●1 · Pocket 2 · Pocket 3  │                │
│             │ ☑ Chamfer  T5 ⧉2 │ Basics ▾                            │                │
│             │ +                │  Stepdown 1.5   Stepover 2.4        │                │
│             │                  │  Stock to leave 0.4 ●↺  Climb ▾     │                │
│             │                  │ Entry ▸   Depths ▸   Linking ▸      │                │
└─────────────┴──────────────────┴─────────────────────────────────────┴────────────────┘
```

`●` marks a field Pocket 1 overrides, `↺` resets it to the pass value; in the target list `●1` reads "Pocket 1 · 1 override" in full where it fits. Selecting **Walls** (unshared) shows `Share with ▾` in place of `Separate`.

**Navigator Passes view** (per setup):

```
┌ Navigator ─────────────────────┐
│ [Operations│Passes]            │
│ Setup 1                     ▾  │
│ ── T1 ─────────────────────────│
│  Facing         Facing         │
│ ── T4 ─────────────────────────│
│  Roughing  ⧉3   Pocket 1·2·3   │
│ ── T2 ─────────────────────────│
│  Walls          Pocket 1       │
│  Walls          Pocket 2       │
│  Walls ⧉2       Pocket 3·Prof 1│
│  Profile        Profile 1      │
│ ── T5 ─────────────────────────│
│  Chamfer   ⧉2   Pocket 1·Prof 1│
│ Order ▾                        │
└────────────────────────────────┘
```

**≥ 1680 px:** Drawing | 3D split above three panes, [Passes] · [Feeds] · [Presets].

Every string on screen is a label or a value; explanations sit behind (i) ([ui.md](../conventions/ui.md#labels-not-sentences-df228)).

### Keyboard

| Key                       | Action                                                                            |
| ------------------------- | --------------------------------------------------------------------------------- |
| `W` (not in a text field) | Toggle the canvas between Drawing and 3D (free today: `F`, `D` and `G` are taken) |
| `Ctrl/Cmd+J`, `+Shift`    | Dock collapse/expand, maximise (Run's keys, now in Plan too)                      |
| `[` / `]`                 | Previous / next pass of the selected operation                                    |
| `↑`/`↓` in the navigator  | Previous / next operation, or pass in the Passes view                             |
| `F`                       | Fit (the drawing, or the 3D view)                                                 |
| `Esc` in the drawing      | Cancel a dimension drag                                                           |

`F6` cycles navigator → canvas → dock → inspector. All keys go into the shortcut list.

### Motion

- **3D → Drawing:** the camera turns to top view framed on the operation (`--motion-slow`) and the drawing fades in registered over it (`--motion-base`); the dock slides up (`--motion-base`, `--ease-emphasized`).
- **Pass switch:** the pass layer cross-fades (`--motion-fast`) and its dimensions draw in. **Separate / Share:** the row splits off or folds into its new pass (`--motion-base`). **Dimension drag:** follows live, settles on drop.
- Reduced motion: every change is a cut ([ui.md § Motion](../conventions/ui.md#motion)).

## Pass model (core, headless)

### Passes belong to the setup

Decided by the user (2026-12-06, [verbatim](#decisions-and-assumptions)): Design produces operations, Plan produces passes, and **a setup owns its passes** (a pass can't go to another setup). Which passes cut an operation, with which tools and in which order, is Plan's.

```
Setup (existing)
  operations: PlanOperation[]       unchanged: tool, toolSource, stickout, zRef, tileOf,
                                     strategy/overrides/locked/presetName/auto: removed in PW4
  passes: PassDto[]                 new (PW4), machining order; the only form
PlanOperation
  drawing?: { [passId.dimKey]: Offset2 }   new, PW9 (PQ3)
PassDto
  id        unique in the setup; derived passes "<opId>.<type>" ("pocket1.rough"), new ones "<type>-<n>"
  type      PassType (table below)
  targets   { op: OperationRef, overrides?: Partial<PassParams>, reach?: TargetReach }[] (≥ 1):
            operations of this setup (a validation rule, not a type limit: see § Later: cross-setup targets);
            reach absent = the whole operation (the only value before cross-setup targets)
  enabled
  tool?     tool snapshot id + stickout; absent = the main tool of its (first) target
  params    discriminated by type; absent keys = resolved defaults (never stored)
  feeds?    { level?, presetName?, auto?, overrides, locked }   today's per-op feeds, per pass
  preset?   { source: builtin | user | tool, id, revision }
```

- **An operation's machining** = the enabled passes of its setup whose `targets` include it, in order, each with that target's overrides applied. An operation with no pass targeting it is a check finding (`passes.untargeted`), not an error.
- **One owner per value:** from PW4 `setup.passes` is the only place a pass value lives; `strategy`, `overrides`, `locked`, `presetName` and `auto` leave the plan operation schema in the same slice (no dual shape, nothing kept alive for old files).
- **Derivation (PW2–PW3, in memory only):** until PW4 replaces the source of truth, `derivePasses(setup, design)` (pure, `src/core/plan/passes/derive.ts`) turns today's fields into passes on every evaluation, **one-for-one and never shared**, so the refactor is proven byte-equal; in PW4 the same function builds a new or reset plan's **default passes** and is no longer a load path: a pocket or profile with a finishing allowance gives `rough` plus `walls`; drillings give `drill`; and so on. Today's owned roughing operations (`<id>_roughing` with `roughingOf`, its owner's `roughingPass`; `src/core/design/roughing.ts`, [roughing.md § Model](../modes/roughing.md#model)) read as a `rough` pass **targeting their owner**, with the owned operation's tool, `roughingPass` margins as stock to leave, and the owned plan operation's feeds. The DF74 finishing feed becomes the `walls` pass's calculator default with unchanged numbers ([feeds-speeds.md § Finishing pass feed](../architecture/feeds-speeds.md#finishing-pass-feed-hardening-df74)). Test: for every fixture and golden, derived passes produce the same requests and gCode.
- **Data rule** (the user, 2026-12-06: "pre-existing plans may break, no need to do much effort for backwards compatibility while still in alpha"): one shape, changed in place; no conversion, no migration, no `schemaVersion` bump ([migrations.md](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)). A plan in the old shape fails to parse and is reset.
- **Scoped plan reset (PW4):** today one unloadable `plans/<id>.json` blocks the whole project and the only way out is the project-wide "Discard and start fresh" ([audit § 6](../research/2026-12-06-plan-operation-audit.md#6-pain-points-and-coupling-a-pass-centric-model-meets)). From PW4 a plan that fails to load **resets only that plan** after confirmation: the design and the other plans load, the plan keeps its id, name, machine and setups where they parse and is rebuilt with default passes; otherwise it is recreated from the design. The project opens with the plan marked "Not loaded" and a Reset action; agents pass an explicit confirmation flag. The rule is written in [migrations.md § Pre-alpha](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet). Opening a newer file in an older build is out of scope (pre-alpha).
- **Toolpath:** `Pass` in `toolpath/model.ts` gains `passId` beside `kind`. `Toolpath` is not persisted ([proposal-toolpath-ir.md](proposal-toolpath-ir.md) MQ1: no third layer).

### Shared and separate passes

| Action                                              | Effect                                                                                                                                                              |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edit a shared pass                                  | Changes it for all targets. The header says **Shared · n operations** and lists them.                                                                               |
| **Separate**                                        | Removes the selected operation from the shared pass's targets and inserts a copy (same params, feeds, tool, preset) targeting only it, right after the shared pass. |
| **Share with…**                                     | Moves the operation into a compatible pass's targets; that pass's params win. The operation's own pass is removed when it has no targets left.                      |
| `+` › type                                          | Joins a compatible pass of that type if one exists (one click, undoable), else creates a separate one placed by the [order rules](#order).                          |
| Override (edit a field with the operation selected) | Stores the value in that target's `overrides`; only [overridable](#pass-overrides) fields. Editing a pass-wide field offers **Separate** instead.                   |
| Remove target / disable operation                   | A pass with no enabled targets generates nothing; one with no targets at all is deleted.                                                                            |

#### Pass overrides

Decided by the user (2026-12-06): overrides **and** separate passes, both.

| Overridable per target                                                                                                                                                    | Pass-wide only (a different value means Separate)                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Depth limits (top, bottom, final depth), stock to leave / allowance, entry (ramp, helix, plunge), direction, tabs, feed scale; spindle speed when the spindle is in gCode | Tool; for a shared clearing the params defining the one union clearing (stepover, pattern/strategy) |

- **Spindle speed:** overridable only when the machine controls the spindle in gCode (`planSpindleControl(plan) === 'gcode'`, `src/core/run/job.ts:343`, PWM `M3 S`): the overridden target gets its own `S` word within the same tool run. With a manually switched spindle (`'manual'`) it stays pass-wide: the field shows a reason chip ("Manual spindle") and offers Separate.
- **UI:** with an operation selected, its overridden fields show `●` and a reset `↺`; the shared pass's target list reads "Pocket 2 · 2 overrides". The navigator's Passes view edits the pass values.
- **Model:** `overrides` holds only keys that differ; a reset deletes the key, an empty map is dropped. The registry's params schema marks each key overridable or pass-wide, so the rule lives in one place in core.

#### Sharing rules

Two passes, or an operation and a pass, are **compatible** when all hold: same type; same tool; same setup (so the same face and Z reference); equal pass-wide params; every other difference fits as [overrides](#pass-overrides) (roughing: each target's floor reachable within the tool's flute length; chamfer: the same tip geometry). `shareable(pass, op)` is a pure core function returning the failed rule as a finding key; the UI lists only compatible passes and the (i) on a greyed entry says why.

**Defaults:** when operations are added (or a plan is created) in a setup with materialised passes, the plan **auto-creates their passes and shares them only where the operations' differences fit as overrides**, otherwise one pass per operation. Beginners never wire passes by hand. Until PW8 the default passes are one-for-one (as PW2's derivation); the Passes view's `Order ▾` menu offers **Share where safe** to apply the defaults to an existing plan.

### Order

Machining order **is the order of each setup's `passes`**, setups in their existing order; a pass never moves to another setup. A pass may not come before an earlier pass of any of its targets that it depends on (rough before walls before chamfer for the same operation) nor before its targets' dependencies (machining order v2's rules, [plan-v0.4.md](../modes/plan-v0.4.md#machining-order-v2)); a drag that breaks this snaps back with the reason in (i). Grouping by tool largely **falls out of shared passes**: one roughing pass is one tool run. The default place of a **new or unshared** pass is PQ2 (recommended: after the last pass of the same tool that the rules allow, i.e. by tool). `Order ▾ › By tool | By operation` rewrites the whole order once; there is no persisted sequencing mode.

### Pass types

GRBL constraints apply to every type: no canned cycles, so pecks and dwells are written out as G0/G1/G4; G2/G3 are fine, so helices and arc leads are cheap; another tool means an M0 tool change ([survey § 2](../research/2026-12-06-cam-operation-config.md#2-pass-types-and-standard-parameters)).

| Pass type (term)                           | Targets                          | Shareable                    | Params (Basics first; _More_ in italics)                                                                                                                               | Today's source                                                                         | Slice   |
| ------------------------------------------ | -------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------- |
| `rough` – roughing (PW8: its own tool)     | pocket, profile (in/out)         | yes                          | stock to leave (radial, axial), its tool; _direction, entry, helix Ø, ramp angle, corner radius_                                                                       | `roughingPass` margins                                                                 | PW8     |
| `clear` – clearing (PW8 name; was `rough`) | pocket, profile (in/out), facing | yes                          | stepdown, stepover, direction (climb/conventional), pattern (offset/zigzag/one-way); _entry helix/ramp/plunge, helix Ø, ramp angle, corner radius, overshoot (facing)_ | `strategy` keys                                                                        | PW2     |
| `walls` – wall finishing                   | pocket, profile                  | yes (one tool run, per wall) | passes, finishing stepover, finishing stepdown (default full depth), direction; _spring pass, lead-in/out_                                                             | `finishAllowance`, `finishStepdown`                                                    | PW2/PW6 |
| `floor` – floor finishing                  | pocket, facing                   | yes, at equal floor depth    | stepover, pattern, direction; _overlap with walls_                                                                                                                     | new (facing: [roughing.md](../modes/roughing.md#which-operations-get-a-roughing-pass)) | PW6     |
| `profile` – profiling / cut-out            | profile                          | no (tabs are per operation)  | stepdown, direction, breakthrough; tabs (design data, edited through `plan.design.operation.update`); _entry ramp/plunge, ramp angle_                                  | profile keys, tabs in Design                                                           | PW2     |
| `drill` – drilling                         | drilling                         | yes (same Ø and depth)       | cycle (simple/peck/chip break/helix), first peck; _peck decrement, minimum peck, chip-break retract, full retract height, dwell, helix pitch_                          | `cycle`, `peckDepth`, `chipBreakBack`, `helixPitch`                                    | PW2/PW6 |
| `chamfer` – chamfering                     | chamfer, any edge chamfer        | yes: all targets' edges      | entry (plunge/contour/stepped); stepdown and corner lift (design data, shown here); _ramp angle, dwell_                                                                | chamfer keys, Design `stepdown`, `cornerLift`                                          | PW2     |
| `engrave` – engraving                      | line                             | yes (one tool run)           | depth (design, incl. start → end and levels); _entry ramp/plunge, ramp angle, breakthrough_                                                                            | line keys                                                                              | PW2     |
| decorative types                           | pocket floor, facing             | yes                          | [§ Decorative finishes](#decorative-finishes)                                                                                                                          | new                                                                                    | PW14+   |
| `carve`, `vcarve`                          | –                                | –                            | not in this proposal                                                                                                                                                   | –                                                                                      | –       |

Tabs, a chamfer's stepdown and corner lift stay **design data** ([audit § 6.3](../research/2026-12-06-plan-operation-audit.md#6-pain-points-and-coupling-a-pass-centric-model-meets)), shown and edited in the pass panel through the existing plan-only design edit. The former standalone "cross-feature clearing operation" is gone: a shared `rough` pass is that clearing.

### Roughing leaves Design

Roughing is cutting optimisation, not design (the user, 2026-12-06), so in the slice that lands shared passes (PW8):

- Design's Roughing toggle, the `roughing` arg of `design.pocket.add`/`.update`/pattern tools and the owned-operation concept (`syncRoughing`, `<id>_roughing`) are removed. Roughing is a Plan pass, added by the defaults or `+` › Roughing.
- `roughingPass`, `roughing: true` and `roughingOf` are **removed from the schema** in the same slice; no reading of old fields, no drop-on-write. A design or plan that still holds them fails to load and is reset after confirmation (pre-alpha; plans by the [scoped reset](#passes-belong-to-the-setup)).
- **Rough pass tool auto choice:** the largest fitting flat or bull-nose end mill by [roughing.md § Tool](../modes/roughing.md#tool-automatic-or-the-users-choice)'s rules (≤ 0.6 × narrowest width over **all targets**, `dfm.roughingNoGain`), now run in Plan. The design tool field means the operation's main (finishing) tool.
- Facing stays its own operation.

### Generation: from a switch to a registry

`src/core/plan/passes/registry.ts` holds one entry per pass type:

```ts
interface PassTypeDef<T extends PassType> {
  type: T
  kinds: readonly OperationKind[] // which operations it may target
  params: z.ZodType<ParamsOf<T>> // persisted and agent schema, terse describes
  defaults(ctx: PassContext): ResolvedParams<T> // today's resolveStrategy pieces
  issues(ctx, params): Finding[] // today's strategyIssues pieces
  shareable(ctx, targets): Finding | undefined // the sharing rules per type
  engagement(ctx, params): Engagement // for feeds (suggest.ts)
  generate(
    ctx,
    targets: readonly OperationRef[],
    paramsOf: (op) => ResolvedParams<T>,
    feeds,
  ): GeneratedPass[]
}
```

- **PW2:** `requestOf` (`toolpath/inputs.ts:319-923`) becomes "for each enabled pass, `registry[type].generate(ctx, pass.targets, …)`". Derived passes have one target and call the existing generators (which already emit `Pass.kind rough/finish`); the adapter tags moves with pass ids. Goldens stay byte-equal.
- **Shared `rough`:** clears the **union region** of its targets, each to its own floor less its axial stock (stepdown levels shared, deeper targets continue alone), one linked toolpath. Later passes of each target compute **rest material** from what it cut (the in-process stock predicate below), as DF108's rest machining does today.
- **Shared `chamfer`, `engrave`, `walls`, `drill`:** follow all targets' edges, paths or holes in **one tool run**, linked nearest-first.
- **Overrides:** the caller resolves `paramsOf(op)` = pass params ⊕ that target's overrides. An overridden target is generated as **its own region within the same tool run** (same tool, consecutive), outside the union clearing.
- **PW6** splits a generator only where a pass gains its own params (separate `walls`/`floor`, the drilling peck schedule).
- `STRATEGY_KEYS` and `feedFieldsOf` are replaced by the registry's `params` schema and a `fieldsOf(type)` export, read by the renderer's `model.ts`.

### Per-pass feeds

`resolveFeeds(pass, ctx)` (`plan/feeds.ts:480`) resolves in today's order (override → preset or calculator → fallback) with the pass's engagement and level; for a shared pass the engagement is the most demanding over its targets; a target's feed-scale override scales its own moves. `ResolvedFeeds` gains `pass` and `why`. Spindle speed becomes per pass in PW6 (`M3 S…` mid-program); until then an operation's passes share the first pass's speed, as today.

### Ripple: passes as the unit of machining

The pass, not the operation, becomes the unit of sequencing, tool runs and Run (PW7, [audit § 6.2](../research/2026-12-06-plan-operation-audit.md#6-pain-points-and-coupling-a-pass-centric-model-meets)):

| Area                                 | Change                                                                                                                                                                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tool runs (`plan/tool-runs.ts:18`)   | A run is consecutive passes with the same tool; split where a pass's tool changes                                                                                                                                           |
| Z reference and stickout             | Per tool run as today, keyed by the pass's tool; a shared pass has one Z reference (its setup's)                                                                                                                            |
| `Toolpath` (`toolpath/model.ts:171`) | One per pass; `spindleSpeed` per pass                                                                                                                                                                                       |
| Export (`post/export.ts:171`)        | Tool numbering and M0 changes per tool run; program labels name the pass and its targets ("T4 Roughing · Pocket 1, 2, 3")                                                                                                   |
| Run: operations list (DF226)         | Lists **passes** in program order, grouped by tool run, each row "Roughing · Pocket 1, 2, 3"; an unshared pass reads "Pocket 1 · Walls". A filter chip shows one operation's passes. The list is renamed **Passes** in Run. |
| Run: resume (DF85)                   | Resume points per pass (a shared pass resumes inside its one toolpath as today inside an operation)                                                                                                                         |
| Cut marks                            | Stored per pass; an operation is **cut** when every enabled pass targeting it is; a partly cut shared pass marks no target cut                                                                                              |
| In-process stock, checks, time       | The "already cut" predicate and findings per pass; time per pass, summed per operation for the navigator                                                                                                                    |
| Navigator (Operations view)          | An operation row shows its pass tools as chips, `⧉` on shared ones; one row per operation                                                                                                                                   |

With one-for-one default passes this is byte-equal for a freshly built plan: each pass is today's operation-or-roughing toolpath in today's order (goldens guard the change; old plan files are not a constraint).

### Later: cross-setup targets

Idea from the user (2026-12-06, terminal): a pass in one setup may (partly) rough an operation of **another** setup where it is reachable from this setup's tool axis – e.g. a 2 mm pocket from the top meets a side setup's bolt hole or pocket, and its top can be cleared from here. Most useful with arbitrary planes, when setups differ by a few degrees. Not automatic at first; automation (reachability analysis, then suggestions, then auto-sharing) much later. Not scheduled; the model keeps it open:

- **A pass belongs to the setup it runs in** (work zero, tool axis, fixture); only its **targets** may name operations of other setups, as a **partial target**: `reach` limits the material removed to what this setup's tool axis reaches (a depth/region limit, later computed from the stock and the axis).
- **"Targets of this setup only" is a validation rule** (`passes.targetOtherSetup` refused until this lands), not a limit of `PassDto`'s type, so relaxing it needs no reshape.
- **Rest material across setups:** the other setup's passes cut only what is left. That needs Plan's simulated stock carried from setup to setup and generators that take the incoming stock (rest-material generation) – the same groundwork shared roughing's union clearing and finishing-after-roughing need (PW8, PW10), built there setup-aware.
- **Order:** a cross-setup target makes the other setup depend on this one; the setups' order already runs in sequence, so a pass may only target operations of **later** setups.

## 2D drawing view

`OperationDrawing` (`modes/plan/workbench/drawing/`) is a drawing sheet of the selected operation in its setup's frame: a **plan view** (top) and a **section** strip below, sharing X. For a shared pass, the other targets are drawn dimmed and its union region outlined.

| Pass type  | Plan view                                                         | Section                                     | Default dimensions (keys)                                     |
| ---------- | ----------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------- |
| rough      | Region (union if shared), toolpath coloured by role, entry marker | Stepdown levels, stock to leave band        | `stepover`, `stockRadial`, `stockAxial`, `stepdown`, `helixD` |
| walls      | Finished wall, each finishing offset, lead-in/out                 | Finishing stepdown levels                   | `allowance`, `finishStepover`, `finishStepdown`               |
| floor      | Floor raster or rings                                             | Floor at depth                              | `stepover`, `depth`                                           |
| profile    | Cut side, tabs as markers, ramp                                   | Depth, tab height, breakthrough             | `depth`, `tabWidth`, `tabHeight`, `breakthrough`              |
| drill      | Holes, helix circle                                               | Peck schedule (each peck and retract drawn) | `firstPeck`, `decrement`, `minPeck`, `retract`, `depth`       |
| chamfer    | Edges, chamfer width band                                         | V profile at depth, tip offset              | `width`, `depth`, `angle`                                     |
| engrave    | Line with depth colour                                            | Depth along the path                        | `depth` (start, end)                                          |
| decorative | Stroke field preview with depth colour scale                      | Min/max depth, scallop                      | `depthMin`, `depthMax`, `pitch`, `scallop`                    |

- **Reuse:** `viewport/flat-view.ts`; `ShapeView.tsx`/`snap.ts` extracted into a shared `FlatCanvas`; `DimArrow`/`DimChain` from `ui/explain/Diagram.tsx`; `viewport/sketch.ts` for sections; `plan.toolpath.get` with move roles (DF225).
- **Dimensions are movable, never auto-placed:** without a stored position a dimension sits at a **fixed rule offset** (outside the bounding box, on its feature's side, 8 mm at sheet scale); no collision solver. A drag stores an **offset in model millimetres from its anchor feature**, so it follows zoom and small edits. Double-clicking the value edits the param in place. A lost anchor falls back to the rule offset.
- **Where positions live:** in the project, on the plan operation's `drawing` map keyed `passId.dimKey` (PQ3); optional, additive, one undo step per drag.

## Simulation in Plan

Following [audit § 4](../research/2026-12-06-plan-operation-audit.md#4-simulation-and-2d-drawings), this delivers SM9's "Plan mode reuse" ([run-simulation.md § Slices](../modes/run-simulation.md#slices)):

1. **Start stock:** `inProcessStockInput` takes a predicate ("every pass before this one", earlier setups turned into this setup's frame) in place of the hard-coded `cutTest`.
2. **Sweep in a worker:** a core worker task (beside `simulateHeightmapTask`, `src/core/workers/tasks.ts:560`) sweeps the start stock into a `ColumnMap`, then the scope's moves; the renderer gets tiles.
3. **Moves:** the scope's `MachiningProgram` blocks (with roles, from the export path) become motion segments: what is exported is what is simulated (SMQ11). No acceleration; rapids cut as in Run.
4. **Source:** `PlanSimSource implements SimStockSource` feeds `SimStockLayer` in the shared viewport's simulation scene.
5. **Scope and scrubber:** `Operation` (all passes targeting it, a shared pass clipped to it) or `Pass`; play/pause, speed, time from the planner-time model; incremental via `ColumnMap.sweep`'s dirty tiles.
6. **Later:** Plan's CPU in-process stock mesh (`useInProcessStock.ts`) moves onto the same layer.

Budget: frames p50 ≤ 16 ms; first frame ≤ 1 s for a typical operation.

## Feeds levels and recommendation engine

### Levels

One **level** per pass (`feeds.level`), defaulting per machine (optional `feedsLevel` on the machine item; absent = `normal`). It offsets the machine's rigidity preset ([feeds-speeds.md § Machine rigidity presets](../architecture/feeds-speeds.md#machine-rigidity-presets)): rigidity says what the frame can take, the level how much of it to use.

| Level               | a_p (× rigidity `apFactor`) | a_e (× stepover) | `rangePos` (chip load position) |
| ------------------- | --------------------------- | ---------------- | ------------------------------- |
| conservative        | 0.6                         | 0.75             | unchanged                       |
| semi-conservative   | 0.8                         | 0.9              | unchanged                       |
| **normal**          | 1.0 (today's numbers)       | 1.0              | unchanged                       |
| slightly aggressive | 1.2                         | 1.1              | +0.15, at most 1                |

**Rules** (tested invariants in `feeds-speeds/levels.ts`):

1. Conservative means **shallower and narrower first**; the level never lowers chip load, so never into rubbing (`feeds.rubbing`, [hobby-machine realism](../architecture/feeds-speeds.md#hobby-machine-realism)).
2. Never beyond the tool maker: `rangePos ≤ 1`, a_p ≤ the material row's `apSlot` at `rigidMill`, a_p ≤ flute length.
3. Never beyond the machine: feed ≤ `$110`–`$112` along the move's axes, rpm within range, power ≤ available. DF139's adapt-down still applies.
4. Locks win; a lock a level change breaks goes inactive, as today (`feeds.lockInactive`).
5. `normal` reproduces today's values exactly.

### Data and the "why"

The engine uses tool, material, machine, the pass's engagement and params, **proven presets** and the findings; all exist except the level and proven presets. `ResolvedFeeds.why` is a list of `{ factor, effect }` labels ("Extrusion frame · a_p 0.3×", "$110 · feed capped 2000", "Level conservative · a_p 0.6×"), shown under a closed **Why** disclosure; the level's active (i) opens a `chart` of the four levels' a_p, a_e and time. Beside the level: a **load gauge** and the pass's time. Every number comes from the functions that make the gCode ([info-tips.md](../conventions/info-tips.md#view-kinds)).

## Presets

- **Store:** library kind `cuttingPreset` (one file per item, additive). An unparsable item is skipped with a finding, never blocking the library (tested). Tool presets (`CuttingPresetDto`) stay, ranked as source `tool`.
- **Key:** `passType` (required); exact `tool` or `toolType` + Ø + flutes (+ tip angle); `materialClass` (+ name); `machineId` (optional) + its rigidity at save time.
- **Values:** feeds as **ratios** (a_p/D, a_e/D, fz per Ø band, vc, plunge factor); optional non-feed params. Built-ins are richest for `walls` and `floor` ("finishing especially").
- **Built-ins:** `src/core/presets/builtin.ts`, fixed ids, conservative, per pass type × tool type × material class.
- **Provenance:** `builtin` · `recommended` · `user` · **`proven`** (marked after a cut; Run offers it when a job finishes, later). Shown as a chip.
- **Relevance score** (`src/core/presets/rank.ts`, generalising `plan/suggest.ts`): hard filters (pass type family, tool type, tip angle), then points: tool (exact 40; Ø ±25 % up to 25; flutes 5) + material (exact 25; class 15; neighbour 5) + machine (same 15; same rigidity 8) + provenance (proven 10, user 6, builtin 4, recommended 2) + recency (≤ 5, half-life 90 days). Rows show match chips ("Same tool · Other oak"); values adapt down to the plan machine (DF139) and scale to the current tool.
- **Applying** copies the values into the pass (all its targets, if shared) and sets `preset`. A later preset edit shows a "Preset changed" chip with Update.
- **UI:** the Presets tab: ranked list (top 8, then More), Apply, **Save as preset…** (name, keys to bind). Operation templates (a set of passes) come later (PQ5).

## Decorative finishes

Pass types on a pocket floor or faced area, each with its own tool; shareable across operations like any pass. Free regions with no operation need a design region (later).

| Type                               | Params (Basics; _More_)                                                                                                       | Tools                         |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `texture` – texture                | max depth, min depth (% of max), stroke length (max, min %), stepover, angle; _overlap %, variation %, boundary offset, seed_ | ball, tapered ball, core box  |
| `raster` – decorative raster       | stepover or target scallop height, angle, depth; _Z jitter ± (min/max depth), seed_                                           | ball, tapered ball, bull nose |
| `crosshatch` – crosshatch finish   | as raster, two angles                                                                                                         | ball, tapered ball, V-bit     |
| `spiral`, `radial`                 | centre, pitch or scallop, depth; _Z jitter, seed_                                                                             | ball, tapered ball, V-bit     |
| `perlee` – perlée / engine turning | spot Ø, pitch (default ½ spot), overlap order (rows/spiral), depth                                                            | flat or ball (spot facing)    |
| fluting                            | today's Line with start → end depth ([engraved-patterns.md](../modes/engraved-patterns.md)); a built-in preset set            | ball, V-bit, core box         |

- **Z variation** is a **min/max depth pair** (Vectric's model), max ≤ the tool's pass depth and flute length (`passes.decorDepth`).
- **Seed:** an integer derived from the pass id by default, so recalculation is reproducible; Reseed picks a new one.
- **Tool rules** via `design/tool-choice.ts`: a flat end mill on texture or raster is refused with a reason; a core box bit is modelled as a ball end mill.
- The scallop formula (h = R − √(R² − (s/2)²)) becomes a tested core function shared by drawing, (i) sketch and generator.

## Learning layer

Optional and quiet: no wizards, no sentences on screen, at most two disclosure levels.

- **Per pass type:** the header's active (i) offers `reference`, `anim` and `sketch` (real values; a shared pass shows one pass serving several outlines). **Per param:** a `sketch` from real data (stepover with scallop, ramp angle, peck schedule).
- **Explain overlay on the drawing:** a canvas toolbar toggle (stepover arrows, chip thinning, scallop section). The info-tips `show` kind is extended to "the mode's canvas" (PW0).
- **"Show why" setting (PQ8):** opens the Why disclosure and the explain overlay by default.
- Glossary terms in labels are `Term`s linking to the wiki ([principles.md §5](../principles.md#5-user-friendly-beginner-friendly-highly-graphical)).

## Agent API

The classic tools/list has ~4,800 chars left of 120,000; this extends existing commands and adds one read-only tool.

- **`plan.operation.update { passes?: PassArg[] }`** edits **the passes targeting that operation** and replaces the flat `strategy`, `overrides`, `locks`, `presetName`, `auto` args (the audit's budget rule, [audit § 5](../research/2026-12-06-plan-operation-audit.md#5-agent-api-surface)). `PassArg = { id?, type?, enabled?, tool?, params?, feeds?: { level?, preset?, overrides?, locks? }, override?: object | null, separate?: true, join?: passId, remove?: true }`: with `id` it merges into that pass (a shared pass changes for all targets; the result lists `sharedWith`); `override` sets or (null) clears this operation's overrides, and a pass-wide key is an `AppError` suggesting `separate`; without `id`, `type` adds a pass by the [defaults](#sharing-rules) (joins a compatible pass or creates one); `separate` splits the operation off; `join` shares into another pass; `remove` drops the operation from the pass's targets.
- **`plan.setup.update { passOrder?: passId[] | 'byTool' | 'byOperation' }`** reorders a setup's passes under the [order rules](#order) (a violation is an `AppError` naming the rule).
- **`plan.pass.types`** (new, read-only) returns each type's full param schema, defaults and sharing rules; the listed schema types `params` as an object described in one line ("per-type keys; see plan.pass.types"). Results don't count toward tools/list.
- **Reads:** `plan.get`/`plan_get` and `plan.operation.list` (`agent/shape.ts`) show each setup's passes with targets, and each operation's pass ids; the primer (`agent/primer.ts`) gets two lines on shared passes.
- **Removed:** Design's `roughing` args (PW8), ~15 described strategy keys. Net budget is measured in PW4 and asserted in `code-tools.test.ts`.
- **Presets:** no new tools: `library.add`/`list` cover `cuttingPreset`; the ranked list is in `plan.operation.feeds.get`'s result; applying is `passes: [{ id, feeds: { preset } }]`.
- **Code mode (DF186):** the typed `dfyom` API comes from the same Zod ([proposal-code-execution-mcp.md](proposal-code-execution-mcp.md)), so `api_search` gets the full union at no listing cost. PW4 does not wait for DF186.

## Slices

PW1–PW4 are refactors with no visible change and byte-equal goldens. PW5 is the first visible step. Every slice ends with `npm run check`; UI slices add renderer tests with axe, a hidden-window e2e (`DFYOM_HIDE_WINDOWS=1`) and captures at 1280 and 1680 px.

| Slice | What                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Tests / e2e / captures                                                                                                                                               | Needs      | Status                                                |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------- |
| PW0   | **Docs:** this proposal accepted; updates to plan.md (passes), roughing.md (read as passes, leaves Design), feeds-speeds.md (levels), library.md (`cuttingPreset`), info-tips.md (`show` on the drawing), run-layout.md (dock in Plan, Run's Passes list), ui.md, llm-api.md                                                                                                                                                                                | Docs review                                                                                                                                                          | PQ answers | done                                                  |
| PW1   | **UI hygiene:** shared helpers out of `PlanInspector.tsx` (`NameField` ×3, `planWarningView`), typed snapshot values, `usePlanScene` split, stale `Section`/banners                                                                                                                                                                                                                                                                                         | Existing renderer tests and e2e unchanged; captures identical                                                                                                        | –          | done (2026-12-06, [notes](#implementation-notes-pw1)) |
| PW2   | **Pass registry + derived passes** (read-only): `derivePasses`, registry entries for today's kinds, `requestOf` → per-pass generate, `Pass.passId`; `STRATEGY_KEYS` → `fieldsOf`                                                                                                                                                                                                                                                                            | Byte-equal toolpath and GRBL goldens; derive → request equality over every fixture                                                                                   | PW0        | done (2026-12-06, [notes](#implementation-pw2))       |
| PW3   | **Per-pass feeds resolution:** `resolveFeeds(pass)`, the DF74 finishing feed as the `walls` default, `why` output                                                                                                                                                                                                                                                                                                                                           | Byte-equal goldens; feeds unit tests per pass                                                                                                                        | PW2        | done (2026-12-06, [notes](#implementation-pw3))       |
| PW4   | **Persisted setup passes + commands:** `setup.passes` with targets and overrides as the only form (flat strategy/feeds fields removed, no derive-on-read), default passes for new plans, **scoped plan reset** (a plan that fails to load resets only that plan after confirmation, design kept), `plan.operation.update { passes }` (incl. `override`/`separate`/`join`/`remove`), `plan.setup.update { passOrder }`, `plan.pass.types`, primer and shapes | Load tests of the new shape; an old-shape plan resets alone (design and other plans load); goldens rebuilt from fixtures byte-equal; tools/list budget; agent tests  | PW3        | done (2026-12-06, [notes](#implementation-pw4))       |
| PW5   | **Workbench shell:** Plan dock (Passes/Feeds/Presets with today's params and feeds), canvas segmented control (Drawing placeholder, 3D), `W`, `[`/`]`, inspector reduced to operation level, 3D highlight/dim/frame and click-to-select                                                                                                                                                                                                                     | Renderer + axe; e2e: select op → dock, toggle, keys; captures                                                                                                        | PW1, PW4   | built on a branch, awaiting X1                        |
| PW6   | **Separate finishing and drilling passes:** `walls` and `floor` with own params and feeds, spring pass, facing floor finish, peck schedule written out, per-pass spindle speed                                                                                                                                                                                                                                                                              | New goldens for the new options only; defaults byte-equal; heightmap oracles                                                                                         | PW5        | built on a branch, awaiting X1                        |
| PW7   | **Passes as the unit of machining:** per-pass tools, order = `setup.passes`, owned roughing operations machined as their owner's rough pass (no plan operation of their own), the [ripple table](#ripple-passes-as-the-unit-of-machining) incl. Run's Passes list, resume and cut marks per pass                                                                                                                                                            | Byte-equal goldens for today's projects incl. roughing; tool-change counts; Run resume and cut-mark tests; virtual-machine run; e2e                                  | PW6        | built on a branch, awaiting X1                        |
| PW8   | **Shared passes; Roughing leaves Design:** sharing rules and defaults, per-target overrides (`●`/`↺`), Separate / Share with… / `+` joins, `Share where safe`, union-region roughing with rest material, shared chamfer/walls/drill/engrave runs, navigator Passes view with `Order ▾`, Design's Roughing toggle, args, `<id>_roughing` operations and roughing fields removed from the schema (old data resets)                                            | `shareable` unit tests; union and rest-material oracles; goldens for shared passes; one-for-one fixtures byte-equal; e2e: share, separate, reorder, reload; captures | PW7, PQ2   | todo                                                  |
| PW9   | **2D drawing:** `OperationDrawing` (plan view + section), toolpath by role, shared targets dimmed, per-pass dimensions, drag and persist (`drawing`), click-to-edit, shared `FlatCanvas`                                                                                                                                                                                                                                                                    | Dimension model unit tests; renderer + axe; e2e drag survives reload and undo; captures                                                                              | PW5, PQ3   | todo                                                  |
| PW10  | **Plan simulation:** predicate start stock, worker sweep, `PlanSimSource`, Simulation canvas, scrubber, scope operation/pass; SM9 row updated                                                                                                                                                                                                                                                                                                               | Sweep oracle vs `simulateHeightmap`; perf test (first frame); e2e play/scrub; captures                                                                               | PW5        | todo                                                  |
| PW11  | **Feeds levels:** `level` in `CuttingInput`, machine default, per-pass level, gauge, time, Why, level chart (i)                                                                                                                                                                                                                                                                                                                                             | Invariant tests (no rubbing, caps, `normal` = today); one golden per level                                                                                           | PW3, PQ4   | todo                                                  |
| PW12  | **Presets:** `cuttingPreset` kind, built-ins, `rank.ts`, Presets tab, Save as preset…, provenance, Update chip, skip unreadable items; "Proven" from Run later                                                                                                                                                                                                                                                                                              | Ranking unit tests; library load tests; renderer + axe; e2e save → pick in another project                                                                           | PW11, PQ5  | todo                                                  |
| PW13  | **Advanced strategies:** direction per pass, lead-in/out options (exposing DF220's leads), order by depth or region, expanded entry                                                                                                                                                                                                                                                                                                                         | Goldens per new option; oracles                                                                                                                                      | PW6        | todo                                                  |
| PW14  | **Decorative finishes 1** (PQ6): texture and raster/crosshatch with seed, min/max depth, tool rules, drawing and simulation views                                                                                                                                                                                                                                                                                                                           | Reproducibility test (same seed, same gCode); tool-fit tests; captures                                                                                               | PW7, PW9   | todo                                                  |
| PW15  | **Decorative finishes 2:** spiral, radial, perlée; fluting presets                                                                                                                                                                                                                                                                                                                                                                                          | As PW14                                                                                                                                                              | PW14       | todo                                                  |
| PW16  | **Learning layer:** pass `reference`/`anim`/`sketch` views, param sketches, drawing explain overlay, Show why setting                                                                                                                                                                                                                                                                                                                                       | Renderer + axe per view; text alternatives; reduced-motion tests                                                                                                     | PW9, PW11  | todo                                                  |

PW9, PW10 and PW11 can run in parallel after PW5; PW12 follows PW11.

## Decisions and assumptions

- **Plan produces passes; passes can be shared** (the user, 2026-12-06, verbatim: "agreed that a pass is more fitting. My initial vision for the project was that design produces operations, plan mode produces passes. So I'd even remove the roughing operation entirely, since it's about cutting optimization, not the design part. But Roughing of several operations sounds very reasonable to have. In a framework of the Plan mode producing passes, one pass can be shared between multiple operations. So several operations can share one roughing pass. Same logic makes sense for chamfering. But optionally any operation may be configured have separate pass with different params"). Consequences above: passes with targets, Separate/Share, roughing removed from Design, no standalone clearing operation.
- **A setup owns its passes** (the user, 2026-12-06: "more like a setup has a list of passes, not the plan. Since a pass can't go to another setup"): `setup.passes`, targets only from that setup, order per setup.
- **Overrides and separate passes, both** (the user, 2026-12-06: "how about overrides to a pass for operation? Instead of or in addition to having its own (copy of the) pass."; decided: both): per-target overrides for depths, stock to leave, entry, direction, tabs, feed scale; tool and a clearing's union params stay pass-wide; Separate for a different tool or many differences.
- **Spindle speed overridable with gCode spindle control** (the user, 2026-12-06): own `S` word per overridden target when `planSpindleControl(plan) === 'gcode'`; pass-wide with a manual spindle (reason chip, Separate offered).
- **Old plans may break; no backwards-compatibility effort** (the user, 2026-12-06, terminal: "pre-existing plans may break, no need to do much effort for backwards compatibility while still in alpha"): from PW4 persisted `setup.passes` is the only form; the flat strategy/feeds fields (PW4) and Design's `<id>_roughing` operations and roughing fields (PW8) are removed when their slice lands, with no derive-on-read, no fields kept alive and no drop-on-write. PW2's in-memory derivation stays as the refactor's step until PW4. The pre-alpha rule is unchanged: no `schemaVersion` bump, no migrations, incompatible data reset after confirmation ([migrations.md](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)); PW4 adds the **scoped plan reset** (only the failing plan, design kept). PW2's byte-equal goldens stay: they guard the refactor, not compatibility. Supersedes the earlier "derive, don't convert on load; old roughing fields optional and dropped on write".
- **Cross-setup targets kept open, not scheduled** (the user's idea, 2026-12-06: "passes are tied to a setup, theoretically we might want them to reference or be referenced from another setups … Not necessarily automatically"): a pass runs in its setup; targets may later name operations of later setups with a partial `reach`; same-setup is a validation rule; rest material flows between setups ([§ Later: cross-setup targets](#later-cross-setup-targets)).
- **Auto-sharing only where safe;** one-for-one default passes until PW8.
- **No persisted sequencing mode:** order is the passes' order; PQ2 only places new or unshared passes.
- Dock reuse; per-pass presets as ratios; no "workbench off" setting (coordinator, veto-able).

### Implementation notes (PW1)

Done 2026-12-06, started provisionally under PQ7's recommendation (an invisible refactor; no behaviour, command, schema, core or `tools/list` change). All in `src/renderer/src/modes/plan/` unless named:

- **Inspector split.** `PlanInspector.tsx` only routes the selection: `PlanSummary.tsx` (no selection), `SetupInspector.tsx`, `OperationInspector.tsx` (header, Checks, aids, the Cut / Feeds / Design tabs). The tabs' groups are their own components for PW5's dock: `ToolGroup.tsx` (tool picker, `useSuggestions`, cutting preset), `ToolSetupGroup.tsx` (stickout, Z reference), `FeedsGroup.tsx` (the Feeds tab) with `FeedField.tsx` (one field). `operation-fields.ts` holds which fields are feeds and a finding's field label (`FEED_FIELDS`, `fieldLabel`); `machine-limits.ts` the adapted-preset limits and step caps.
- **Shared helpers.** `plan-warnings.ts` (`planWarningLabels`, `planWarningView`, the DF182 repeat group) no longer comes from the inspector. One commit-on-blur `NameField` (`modes/design/NameField.tsx`, with an optional `readOnly`) replaces Plan's copy. The Library's `NameField` (`library/fields.tsx`) is a controlled form field with validation messages, not a copy, and stays.
- **Typed snapshot values.** `snapshot-values.ts` (`toolValues`, `machineValues`, `stockValues`) narrows a copy's `values` by its `kind`; the inspector, `StrategyGroup.tsx`, `AidFields.tsx` and `model.ts` (`defaultPresetName`) no longer cast. `ToolChanges.tsx` keeps its defensive reads.
- **Scene hook split.** `usePlanScene.ts` composes the scene from `useScenePlan.ts` (the shown plan, shared types), `useZRefOverlay.ts`, `useAlignmentOverlays.ts`, `useAidOverlay.ts`, `useClampDrag.ts` and the pure `plan-scene-toolpaths.ts`, `plan-scene-placement.ts`, `plan-scene-workholding.ts` and `plan-scene-holder.ts` (`shownHolderOperation` moved here). `usePlanPartScene.ts` and `usePlanDeviationScene.ts` are their own files. The in-process stock still sweeps on the renderer main thread (`useInProcessStock.ts`); moving it to a worker is PW9.
- **Navigator.** Its section is `NavigatorSection.tsx`; the inspector's misplaced banners went with the split.
- **Verification.** Hidden captures at 1280 px, light (plan summary, operation Cut tab with Tool setup open, Feeds tab, Design tab, setup) are pixel-identical before and after. New unit tests: `snapshot-values.test.ts`, `plan-scene-toolpaths.test.ts`; the existing renderer tests and Plan e2e specs pass unchanged.

### Implementation (PW2)

Built 2026-12-06 on a branch (status `done` there; merged only after the user's OK), provisionally under PQ7's recommendation (a refactor with nothing visible). No persisted model, UI, agent API (tools/list +0) or gCode change.

- **Model (user, 2026-12-06): "Design produces operations, Plan produces passes."** A pass is a plan-level entity that targets **one or more** operations (later: one roughing over Pocket 1–3, one chamfer pass over several edges), or an operation gets its own pass. So the derived structure is `DerivedPass { id, type, enabled, targets: OperationRef[], tool, params, feeds }` (`src/core/plan/passes/model.ts`) and every generator takes the pass and its resolved targets, never one hard-wired operation. Today a pass targets its plan operation's design operations (several for grouped drillings, chamfers and clone groups) or, for an alignment aid, the aid (`OperationRef { kind: 'aid' }`).
- **Derivation** (`derive.ts`, `derivePasses(input)` over the plan operation's input: operations, resolved strategy, aid, tool snapshot, feeds): pocket → `rough` + `walls`; profile → `profile` + `walls`; an owned roughing profile (DF122 R4) or roughing pocket → `rough` + `walls`; facing → `rough`; drilling (and a registration hole) → `drill`; chamfer → `chamfer`; Line → `engrave`; witness mark → `mark` (a pass type added for the aid, no params). `walls` holds `finishAllowance`/`finishStepdown` and is disabled when the allowance is 0 (its stepdown is still passed, as before). Ids are the types. The roughing margin (`roughingLeave`) is already in the input's strategy, so a roughing operation's `walls` carries its wall margin.
- **Owned roughing operations stay their own plan operations** in PW2 (each derives its own `rough` pass); reading them as the owner's rough pass changes plan structure and tool runs, so it is PW7's.
- **Registry** (`registry.ts`): per pass type, the strategy fields it owns per operation kind (`fieldsOf(type, kind)`) and its request generator per kind (`src/core/toolpath/requests/`: `facing.ts`, `pocket.ts`, `profile.ts`, `drilling.ts`, `chamfer.ts`, `line.ts` with `mark`, shared `context.ts` and `params.ts`). `requestOf` (`toolpath/inputs.ts`) resolves the geometry, keeps the clone-group split, derives the passes and calls the one enabled pass with a generator; `walls` has none and is carried by the rough or profile generator, which already emits `Pass.kind` `rough`/`finish`. Generators read params and feeds from the passes, not from `input.strategy`/`input.feeds`.
- **`Pass.passId`** (`toolpath/model.ts`, schemas): set on the host by `ensureToolpath` (`tag.ts`: `rough` → the generating pass, `finish` → an enabled `walls`, else the generating pass, `drill` → `drill`). Not in the program or the agent summary.
- **`STRATEGY_KEYS` stays** as the flat `strategy` record's contract (commands and renderer) until PW4 removes the record; `fieldsOf` is tested to split each kind's keys over its pass types without loss or overlap. The renderer moves to `fieldsOf` with the dock (PW5).
- **Byte-equality:** during one full test run (668 files), every `toGeneratorInputs` call also ran the former switch (a temporary copy, not committed) and compared both results as JSON, raw and key-sorted: all 1960 requests (and the one refusal) were identical. The toolpath, GRBL and derivation goldens did not move, and the hidden golden-path e2e passed. Tests: `plan/passes/derive.test.ts` (per kind, aids, disabled walls, targets), `plan/passes/registry.test.ts` (one entry per type, every operation kind generated by exactly one enabled pass, fields split, tags).

### Implementation (PW3)

Built 2026-12-06 on a branch (merged only after the user's OK), provisionally under PQ7's recommendation. No persisted model, UI, agent API (tools/list +0, no result-schema change) or gCode change.

- **Per-pass resolution:** `resolvePassFeeds(input, passes)` (`plan/feeds.ts`) gives each pass a `PassFeeds` (`ResolvedFeeds` + `pass` + `why`) from the operation's inputs (per-pass inputs are PW4's). Cutting passes resolve as the operation (`resolveFeeds`: preset, overrides, locks, the DF139 adaptation, the DF189 depth-following, the final-value check, at the operation's engagement). `walls` takes the cutting pass's values with the DF74 finishing feed as its feed rate (source `calculator`, `finish` set) at its own allowance and finish stepdown, and owns the `finishRubbing` check; without an allowance or data it runs at the cutting feed. It has no entries, locks or recommendations of its own until PW4 and shares the spindle speed until PW6. Details: [feeds-speeds.md § Per-pass feeds](../architecture/feeds-speeds.md#per-pass-feeds-pw3-built).
- **Where:** `evaluateOperation` derives the passes' shapes (`passShapes`, `plan/passes/derive.ts`, the same function `derivePasses` uses) and resolves their feeds once (`OperationEvaluation.passFeeds`, carried as `PlanOperationInput.passFeeds`); `derivePasses` attaches each pass's own. The generators' `milling(pass, passes)` takes `finishFeedRate` from the `walls` pass instead of the operation's `finish`. `resolveFeeds` no longer takes `finishAllowance`/`finishStepdown`.
- **The operation's view is unchanged:** `OperationEvaluation.feeds` (`plan.operation.feeds.get`, `plan.operation.list`, `plan.warning.list`, the inspector) is the cutting pass's feeds with the walls pass's `finish` and warnings joined, in the former order. Machine findings (`feedFindings`) stay per operation: the passes share speed and plunge, and the finishing feed is capped at the X/Y limit.
- **`why`:** `{ factor, effect }` labels from the values' sources (calculator, preset and whether it follows the cut depth, entered, locked, defaults, plan-machine adaptation, the calculator's limiting steps; for walls the finishing feed and a feed cap). Core only, canonical units; shown with the Why disclosure (PW11).
- **Not yet:** the pass type's own engagement and a shared pass's most demanding target (with shared passes, PW8); a target's feed-scale override (PW4).
- **Byte-equality:** during one full test run (671 files, 7313 tests), every evaluation also ran the former `resolveFeeds` (a temporary copy, not committed) and every `toGeneratorInputs` request was also generated the former way (all passes on the operation's feeds, `finishFeedRate` from its `finish`), each compared as JSON, raw and key-sorted: all 63,644 operation feed resolutions and all 1,928 requests were identical, and no pass lacked its own feeds. The toolpath, GRBL and derivation goldens did not move. Tests: `plan/feeds-passes.test.ts` (rough vs walls, walls off and without data, the feed-limited `finishRubbing` on walls only, locked and entered values, an adapted recommended preset, a chamfer in levels, a tapered ball's DF189 depth-following), `plan/passes/derive.test.ts` (each pass's own feeds).
- **Found (kept for byte-equality):** an owned roughing pocket or profile's finishing feed is computed at its own resolved finishing allowance (the default, e.g. 0.5 mm), while its walls pass cuts at the roughing wall margin (`roughingLeave`, e.g. 0.3 mm); in the suite 8 requests differ so, 3 of them with the walls pass enabled (the others carry an unused `finishFeedRate`). Listed in [v0.7 known issues](v0.7-plan-workbench.md#known-issues).

### Implementation (PW4)

Built 2026-12-06 on a branch (merged only after the user's OK), provisionally under PQ7's recommendation, to the user's rule for old plans ("pre-existing plans may break, no need to do much effort for backwards compatibility while still in alpha"). No visible change (PQ7); gCode byte-equal for fresh plans.

- **One shape, changed in place:** `setup.passes` (`PassDTO`: `id`, `type`, `targets: [{ op, overrides? }]`, `enabled`, `params`, `feeds?`; parked operations keep theirs in `parked[].passes`) is the only source of an operation's strategy and feeds. `strategy`, `overrides`, `locked`, `presetName` and `auto` left the plan operation schema. No `schemaVersion` bump, no migration, no derive-on-read ([migrations.md § Pre-alpha exception](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)). Code: `plan/plan.dto.ts`, `plan/passes/persisted.ts`.
- **Default passes, one-for-one:** a new plan and a new operation get the operation's own passes (never shared; sharing by default is PW8): facing `rough`; pocket `rough` + `walls`; profile `profile` + `walls` (a roughing profile `rough` + `walls`); drilling `drill`; chamfer `chamfer`; line `engrave`; an aid `drill` or `mark`. Ids `<planOperationId>.<type>`. A setup's passes follow its operations' machining order (`orderedPasses`).
- **The operation's view stays flat:** `settingsOf(plan, op)` folds an operation's passes back to `{ strategy, overrides, locked?, presetName?, auto? }` (params ⊕ the target's overrides; feeds from its cutting pass; a pocket or profile without an enabled `walls` pass finishes nothing, allowance 0). `evaluateOperation`, the input hashes, the feeds, Apply's pending keys (`strategy.<key>`, `overrides.<field>` as before) and the inspector read it, so every consumer and generator is unchanged. An operation without an enabled cutting pass is a `plan.check` error (rule `untargeted`).
- **Passes follow their operations:** the document hook `plan.passesFollow` (after `plan.tilesFollow`; [commands.md](../architecture/commands.md#dispatcher-pipeline)) moves targets with their operations across setups, parks and unparks them, gives a new operation its defaults and keeps each setup's order.
- **Commands:** `plan.operation.update { passes: [{ id? | type?, enabled?, params?, override?, feeds?: { presetName?, auto?, overrides?, locks? }, separate?, join?, remove? }] }` replaces the flat `strategy`, `overrides`, `locks`, `presetName` and `auto` args (an entry without `id` or `type` is the operation's cutting pass; `type` alone adds the operation's own default pass of that type). Refusals (`plan.pass`): `lastCut` (an operation keeps its cutting pass: switch the operation off instead), `noFeeds` (walls has no feeds of its own until PW6), `notShareable`, `targetOtherSetup`, `otherType`, `otherCut`, `aid`, `unknownPass`, `notForOperation`; keys are checked per pass type (`notForPass`; a key no type of the kind takes stays `notForKind`) and per override (`notOverridable`), issue paths `passes.<n>.<part>.<key>`. `plan.setup.update { passOrder }` (the pass ids, or `byTool` / `byOperation`) reorders the setup's operations; each operation's passes stay together and walls follows its cut until PW7 (`passesApart`, `wallsBeforeCut`; refused in a tiled setup). New read-only `plan.pass.types` lists each type's kinds, params (described) and overridable keys. `plan.operation.list` and `plan_get` name the passes; the primer has two lines. **tools/list 115,199 → 114,995 chars (−204**: `plan_operation_update` 3,606 → 2,898, `plan_setup_update` 1,929 → 2,132, `project_open` 543 → 589, `plan_pass_types` +254), under the 120,000 budget asserted in `code-tools.test.ts`.
- **Scoped plan reset:** the plans load one by one after the project (`loadProjectFilesReset`, `project/plan-reset.ts`); a plan that fails its schema fails the open with `plan.incompatible` naming it, and `project.open { reset: true }` resets only those plans (rebuilt with default passes, else recreated from the part, else removed), saving the file at once ([persistence.md § Open](../architecture/persistence.md#open), [ui.md § Project files](../conventions/ui.md#project-files)). The renderer shows one confirmation naming the plans.
- **Renderer:** the inspector reads `flatOperation(plan, op)` and writes `plan.operation.update { passes }` (`passArgsFor`: each key to its pass type's pass, feeds to the cutting pass). Plan screen captures before/after at 1280×800, light (summary, pocket Cut/Feeds/Design, drill Cut/Feeds): no visible difference; pixel differences stay within the run-to-run noise of two captures of the base commit.
- **Decisions:** the feeds arg names stay `presetName`/`auto` (the proposal's `level`/`preset` come with the feeds levels, PW6); no per-pass `tool` (the operation's tool, as today); `join` shares params and feeds while generation stays per operation (true shared toolpaths are PW8); `passOrder` moves whole operations (pass interleaving is PW7).
- **Byte-equality:** the toolpath, GRBL, derivation and feeds goldens (149 files) did not move, the golden-path e2e exports are unchanged; there are no stored plan files in the repo to regenerate. Tests: `plan/passes/persisted.test.ts` (defaults, list, params/feeds, cut pass, notForPass, walls remove and return, lastCut, noFeeds, join/override/separate, notShareable, split setup, passOrder, `plan.pass.types`), `project/plan-reset.test.ts` (alone, rebuilt, recreated, removed, the project-wide frame kept), `locks.test.ts` (pass feeds invariants), the converted command tests; e2e `plan-reset.e2e.ts` (an old-shape plan file: the dialog, reset, design and other plan kept, saved).

### Implementation (PW5)

Built 2026-12-06 on a branch, awaiting the user's X1 cut (PQ7): merged only after it. No core, command or gCode change; tools/list unchanged.

- **Where it lives:** `modes/plan/workbench/`: `PlanWorkbench.tsx` (mounted by `ShellViewport` in plan mode: canvas control, Drawing placeholder, keys, the dock; renders nothing unless a plan operation is selected), `PlanDock.tsx` (`ViewportDock mode="plan"` with `PLAN_DOCK_TABS`), `PassesTab.tsx` (pass list and the shown pass's params), `usePlanFocus.ts` (3D framing), `workbench-model.ts` (pure: tab registry and default arrangements, canvas views, pass rows, `[`/`]` stepping, the dock tab of a finding's field, the toolpath box). `useOperationUpdate.ts` is the inspector's and the dock's shared write path (`plan.operation.update { passes }`).
- **Canvas control:** `Drawing` · `3D` at the canvas's top left, **3D by default while the Drawing is a placeholder** (PW9 makes Drawing the default, PQ1 (3)); remembered per window size class in the app settings' `inspectorTabs` (`plan.canvas.<cls>`), as the dock layouts are per class. No `Simulation` (PW10) and no `Split` (PW9) yet. The placeholder is a drawing sheet over the 3D view (between the banner and the dock) with a title block (operation, pass, setup, tool) and one status label whose (i) says what comes; the 3D frame loop is not paused under it.
- **Dock:** Passes · Feeds · Presets with the proposal's minimum widths and default arrangements; panes, folding, maximise, `Ctrl/Cmd+J` (`+Shift`) and persistence (`dockLayouts['plan.*']`) are Run's. A tab with a finding about one of its fields shows its severity dot (`DockTab.severity`, new in `ViewportDock`, passed to `Tabs`).
- **Passes tab:** the pass list (14 rem): enable box (the cutting pass's box is disabled with the `lastCut` reason as its tip; a `walls` pass switches off and on), type icon, name (facing's `rough` reads "Facing"), the operation's tool as the chip, `⧉ n` when shared, an `Off` chip; an add menu lists the default pass types the operation no longer has. The shown pass is remembered per operation in the plan store (`passChoice`). Its params are today's `StrategyGroup` filtered to the pass type's keys (`fieldsOf`) and titled with the pass's name; a pass whose keys are all rare (walls) shows them open, without a More row; a pass switched off is read-only. Deferred: the Basics/Entry/Depths/Linking sections, the per-pass state dot (per-pass toolpaths, PW7), Separate / Share with (PW8).
- **Feeds and Presets tabs:** today's feeds card of the operation's cutting pass (walls has no feeds of its own until PW6) and today's cutting-preset select (`PresetField`, moved out of `ToolGroup`) until ranked presets (PW12).
- **Inspector:** header, read-only note, error, Checks, aids, Tool, Tool setup and the plan copy as a closed accordion (formerly the Design tab); no tabs. A finding whose field is in the dock (`strategy.*`, feeds, `presetName`) is forwarded (`plan-store.revealField`): the dock shows its tab, chooses its pass and focuses the field.
- **Keys:** `W` toggles Drawing and 3D, `[`/`]` show the previous / next pass (stopping at the ends); never with a modifier, on key repeat, in a text field, inside a menu or list box, or under a modal dialog. In the shortcut list (group "Plan: selected operation"); the dock keys now name Plan too.
- **3D:** the selected operation's toolpath at full strength and the others faded (`RunScene.focused`, Run's `FOCUS_DIM`); framed once per selection when its toolpath is drawn (`Viewport.focus`, box grown to at least 30 mm), not when the selection came from a click in the view (`plan-store.viewPick`); the deviation panel's region wins when it is the newer request. A click (not a drag) on a hovered move (DF225's move hover) selects its toolpath's operation (`RunScene.onToolpathClick`, `toolpathOfSegment`). The view exposes `data-toolpath-focused` for tests.
- **Tests:** `workbench/workbench-model.test.ts`, `workbench/Workbench.test.tsx` (dock and control only with an operation, inspector level, pass list and enable, keys, Drawing, axe on each state); the Plan tests that used the inspector's Cut / Feeds / Design tabs or the Strategy region now use the dock (`test/inspector.ts`: `openDockTab`, `showPass`, `typeInDock`); e2e `plan-workbench.e2e.ts` (hidden: nothing / setup / operation, tabs, `[`/`]`, `W`, `Ctrl/Cmd+J`, narrow, click-to-select; captures with `DFYOM_PW5_SHOTS=<dir>`).

### Implementation (PW6)

Built 2026-12-06 on a branch stacked on PW5, awaiting the user's X1 cut (PQ7): merged only after it. Every existing golden is byte-equal; the new options are off by default.

- **`floor` pass** (new pass type, `PASS_TYPES` after `walls`; shareable, overridable `floorAllowance`): **optional**, not a default, so today's operations keep their passes. The user adds it to a pocket (not a roughing one) or a facing (`plan.operation.update { passes: [{ type: 'floor' }] }`, the Passes tab's Add pass; `optionalPassTypes` / `passTypesOf` in `passes/persisted.ts`); it switches off and is removed like `walls`. Its one param, `floorAllowance` (default 0.2 mm / 0.008"; `positive`; refused on a through pocket, `throughFloor`), resolves only while the pass is enabled (`StrategyContext.floor`, set from `settingsOf`'s new `floor` flag).
  - **Pocket:** rough → walls → floor. The roughing levels stop at floor + allowance and the walls ring goes down to there (one request input, as today, the slot split and the v0.1 analytic path off); the floor is a further `regionPocket` input (`requests/pocket.ts` `withFloor`) over the same region from floor + allowance to the floor in one level, `finishAllowance` 0, `floorPass: true` (its passes are `kind: 'floor'`), whose outer ring also takes the bottom band of the walls. The request's inputs are joined (`request.ts` `joinedParts`; `regionPocket` up to 3 inputs).
  - **Facing:** the facing stops at depth − allowance and a second input (`facing` up to 2 inputs; the keep-out `regionPocket` form too) cuts the last level at the face's depth with `floorPass: true` (`requests/facing.ts`).
- **`walls` pass:** new param `springPass` (`off` | `on`, default off; pocket and profile): the finishing ring once more at its last level with the same feeds (`common.ts` `springLevels`, in `pocket`, `region-pocket`, `profile`, `region-profile`).
- **Peck schedule written out:** the drill pass gains `peckDecrement` (default 0: equal pecks, today) and `minPeck` (default 0.25 DC; only with a decrement): each peck shorter by the decrement, never below the minimum (`stats.ts` `peckDepths`, used by `expandDrill`, so the program and the time estimate agree). GRBL has no canned cycles, so the pecks were always written out; the drill move now carries `decrement` / `minPeck`.
- **Finishing feeds of their own:** a `walls` or `floor` pass takes entered values (`feeds.overrides` only): `walls` its spindle speed and feed rate (the ring plunges at the cutting pass's plunge rate), `floor` also its plunge rate and stepover (`FINISH_FEED_FIELDS`). Its preset, auto mode and locks stay the cutting pass's: refused with `noFeeds`, naming the fields it enters. `resolvePassFeeds` applies them over the pass's resolution (source `override`, chip load recomputed, a `why` entry each, `finishOverrides` in `FeedsInput` from `settingsOf`'s new `finishFeeds`); an entered walls feed rate replaces the DF74 finishing feed. A `floor` pass resolves as the cutting pass with its stepdown the floor allowance (source `strategy`, a `why` entry) until its own engagement comes with the feeds levels (PW11). `settingsOf` adds `floor` and `finishFeeds` only when present, so today's input hashes do not move.
- **Per-pass spindle speed:** `tagPasses` gives a finishing toolpath pass its own `spindleSpeed` where its pass's resolved speed differs from the toolpath's; the export writes `M3 S…` (clamped to the machine) before that pass, which starts above the material, and the next pass or operation writes its own speed again (`post/export.ts`). The toolpath schema and the golden render (`pass <kind> S…`) carry it only when set.
- **Fit at 1280 and 1024 (review polish):** the Passes pane's least width is 36 rem (was 30), measured at 1280 × 800: the wide arrangement's Passes pane then holds the pass list and params where a field's note keeps its way back ("Entered · Use default") beside the 124 px label; in a Passes pane under 42 rem the pass list narrows to 12 rem (`@container` on the dock's slot). In any field, a note's fix button that wraps under its text (support area under 260 px) wraps its label inside the button instead of overflowing (`Field.module.css`). An entered feeds value reads in its unit, formatted as a preset's or the calculator's ("400" → "400 mm/min", `model.ts` `enteredQuantity`). e2e checks no button in the drill params ends past the pane, at 1280 × 800 and 1024 × 700.
- **UI (dock):** the Add pass menu offers Floor; the pass params show Spring pass (a segmented control in the More row), Floor allowance, Peck decrement and Minimum peck (the last two in the More row; Minimum peck only with a decrement). The Feeds tab shows, below the cutting pass's card, one group per enabled walls or floor pass with its own fields (`workbench/FinishFeeds.tsx`, today's `FeedField` over `plan.operation.list`'s new `finishFeeds`), each entry one `passes: [{ id, feeds: { overrides } }]`.
- **Agent API:** **tools/list 114,995 → 115,019 chars (+24**, `plan_operation_update` 2,898 → 2,922: the `feeds` and `remove` descriptions), under the 120,000 budget. The new strategy keys are pass params (described in `plan.pass.types`, a query result); `plan.operation.list` rows gain `finishFeeds` (results do not count).
- **Kept / deferred:** the PW3 known issue (an owned roughing's finishing feed at the default allowance) stays for PW7/PW8, as [v0.7-plan-workbench.md](v0.7-plan-workbench.md#known-issues) says; finishing stepover and several radial finishing passes, the floor's pattern and direction (PW13), overlap with walls, lead-in/out (PW13), dwell (no time quantity or dwell move yet), full retract height, floor passes for roughing pockets and profiles, and the pass params' sections (Basics · Entry · Depths · Linking; the new keys sit in the type's group and its More row).
- **Goldens:** no existing golden moved (toolpath, GRBL, derivation, feeds, the CLI exit-criteria programs). New, for the new options only: `toolpath/__golden__/pocket-circle-spring`, `profile-outside-spring`, `drilling-peck-decrement`, `facing-floor` (each `.txt` + `.roles.txt`).
- **Tests:** `plan/passes/finishing-passes.test.ts` (through the public commands: a facing's and a pocket's floor pass with heightmap oracles — the face equals the one without it, nothing below the pocket floor and the floor reached —, the floor's own feeds and the `noFeeds` refusals, the spring pass, walls feeds, `peckDepths` and a drilling's written-out schedule), `registry.test.ts` (fields split with the floor pass, a finishing pass's own speed), `persisted.test.ts` (`plan.pass.types` with `floor`), `post/export.test.ts` (`M3 S…` before a finishing pass and after it), the four golden cases, `workbench/Workbench.test.tsx` (Add pass → Floor, its allowance, the Feeds tab's walls and floor groups, an entered floor feed, axe); e2e `plan-workbench.e2e.ts` (a floor pass and its feeds, a drilling's peck schedule; captures with `DFYOM_PW6_SHOTS=<dir>`).

### Implementation (PW7)

Built 2026-12-06 on a branch stacked on PW6, awaiting the user's X1 cut (PQ7): merged only after it. Every existing golden is byte-equal: a setup in the default pass order exports exactly as before.

- **Order = `setup.passes`.** `orderedPasses` (`plan/passes/persisted.ts`) keeps the stored order: an operation's first pass is placed by its operation's index, each later pass follows the pass stored before it, so passes moved apart stay apart when operations are added or moved, and a pass added later lands after its operation's last (`insertPass`). `plan.setup.update { passOrder }` takes passes apart (rough both pockets, then their walls); it refuses only walls or floor before its operation's cut (`wallsBeforeCut`) and a pass before any pass of an operation it starts from (`dependency`, `operationDependencies` in `plan/order.ts`: `on` and edge dependencies, not rest machining). The operations follow their first passes. `byOperation` and `byTool` put each operation's passes back together. The old `passesApart` refusal is gone.
- **Sections.** `machiningSections(setup, splitAt?)` (`plan/passes/sections.ts`) cuts the pass order into **sections**: consecutive passes of one operation (a shared pass joins its first target's section). The export (`exportPlan`, `machiningUnits`) has one unit per section: an operation that is one section keeps its own input, toolpath and label (so the default order is the old program), and an operation cut in sections gets each section's toolpath. That toolpath comes from `sectionToolpath`: the section's passes, each pass whose neighbour was left out entered and left straight down and up at clearance, with stats recomputed. The section also gets its own links-cache hash (`#<pass ids>`) and the label "Pocket 1 · Walls". Links, the material check and tool runs work on the units, so they are exact for the program.
- **Per-pass tools:** a pass machines with its operation's tool (separate passes with their own tool are PW8). A tool taken again after another operation's pass is one more tool change: `setupToolChanges` counts tool runs over the sections.
- **Line map:** every block names its pass (`Block.pass`), and `ProgramExport` gains `linePasses` and `passes` (id, label: the operation's label, plus the pass's name when the operation has several enabled passes). `SenderProgram` carries them (shifted by a start at a line), as `ProgramPass` with the plan operation (`passOperation`: the id before the dot).
- **Run's Passes list:** `programOperations` gives one row per pass (`RunOperation.passId`, `index` = the pass's index in `passes`, the same in every program of the setup). It falls back to one row per operation when a pass's lines are not one run or an operation line names no pass. The list is labelled **Passes** for a plan ("Pass 3 of 7" on the card); a file's stays Operations. The run record's entries carry `passId`. Rows are not grouped by tool run: each row shows its tool, and the tool-change rows in the gCode panel mark the runs. **Legible rows** (polish after the first captures, where "Pocket 1 · Roug…" was cut short at 1280 wide): a pass of an operation with several rows (`splitPasses`: the label split at its last " · ") takes two lines, the operation's name and its tool on the first, the pass's name muted (with " · Line 503" when stopped) and the status on the second, which wraps the status under the pass, right-aligned, beside a stopped row's resume button; an operation of one pass keeps its one-line row. The list's viewport rows grow to 2.25 rem when it has such rows. The navigator section is titled **Passes** while a plan is chosen (Operations for manual control and files). Before a run the rows follow the pass order, the first pass named too ("Pocket 1 · Roughing", as the export labels it), and each pass shows **its share of its operation's estimated time** (`passSeconds`, `plan/passes/sections.ts`): the stored stats are per toolpath, not per pass, so the toolpath's time is split by each pass type's feed time (rapids not weighed); the program's rows, once a run is timed, are exact.
- **Resume and skip per pass:** `run.job.start` / `run.job.check { from }` accept a pass id (`OPERATION_OR_PASS_PATTERN`, unlisted like record ids). `exportPlan { resumeFrom: <pass id> }` splits the operation's section there, so a resume at the walls cuts no roughing level again. Stop and start next goes to the next row's pass. "Resume from…" offers an operation's later passes ("Pocket 1 · Walls") and preselects the stopped section's first pass: `lastRun.passId` is set when the stopped operation is cut in sections.
- **Cut marks per section:** `finishedOperations` takes the stopped section's first line, so an operation is finished only when all its sections come before the stop. `completedStoppedOperations` holds an operation as completed (stopped) when one of its passes is and the others are done, at the lowest progress (cut-state.md C2 is unchanged otherwise).
- **Plan:** the setup inspector's **Pass order** (`PassOrder.tsx`, after Tool changes): one row per pass, Move earlier / Move later (and Alt+↑/↓), a refusal under the list, **By operation** while passes are apart, the rule under (i). The refusal on screen is a label, "Needs Pocket 1 first" (from the issue's `params.first`), with the sentence under its (i) (`ReorderStatus { info }`); the core's messages name the pass: "Chamfer 1 comes after every pass of Pocket 1" (`dependency`), "Pocket 1 · Walls comes after Pocket 1 · Roughing" (`wallsBeforeCut`).
- **The PW3 known issue, fixed:** a roughing pocket's or profile's `walls` feed is computed at the wall margin its toolpath cuts (`roughingWall`, as `roughingLeave`), not at the default allowance. No golden moves: where the suite has such a pass, the feed is clamped at the machine's maximum either way.
- **Deferred to PW8:** owned roughing operations (`<id>_roughing`) keep their own plan operation; Run names them "Pocket 1 · roughing" as before. Folding them into the owner's `rough` pass would touch about 30 consumers (order, rest machining, labels, checks, tool resolution, clones, patterns, the hex recess, the Plan UI). PW8 removes `<id>_roughing` altogether, so the fold is done once there.
- **Known gaps:** Plan's tool-change rows (`ToolChanges`), its link preview and the setup's times stay per operation for an order with passes apart. The export and Run are exact.
- **API:** tools/list 115,019 → 115,027 chars (+8: `run_job_start`'s `from` description).
- **Tests:** `plan/passes/sections.test.ts` (order stability, sections, `sectionToolpath`, `passSeconds`, the refusals and their messages naming the passes, an export with passes apart vs the default program, resume at a pass, tool changes), `run/passes.test.ts` (rows per pass, fallback, finished and completed (stopped) per section), `plan/roughing-walls-feed.test.ts`, `RunOperations.test.tsx` (the Passes list, two-line pass rows with the stop line beside the pass), `ToolChanges.test.tsx` (Pass order; the refusal label and its (i)), hidden e2e `run-operations.e2e.ts` (the pass rows not cut short; the refusal label; `DFYOM_SHOTS` captures `pw7-{passes-running,passes-stopped,pass-order}-{light,dark}.png`), `run/commands.test.ts` (RO1 with rows per pass).

### Implementation (PW8)

In progress 2026-12-06 on a branch. **Part 1 built** (shared passes): the `clear` rename and the `rough` type with its params and `tool` in the schema (not yet machined: no command adds it, see below); `machiningSections` cutting a shared pass target by target at its place; `passes/share.ts` (`share`, `joinTarget`, `orderIssue`, `shareWhereSafe`, `separateUnlike`, `sameCutOf`); the default sharing in `syncPasses`; a join keeping the operation's own values as overrides (`otherParams` when a pass-wide value or the feeds differ) and the order rules (`wallsBeforeCut`, `dependency`); `passOrder: 'share'`; a target whose tool changes leaving its shared pass; Run's rows per target (`ExportPass.planOperationId`); the dock's shared bar (targets, Separate, own values ↺) and Share with ▾, the Pass order's Share where safe. A feeds edit on a shared pass changes every target (feeds are pass-wide). **Part 2 not built yet:** the roughing fold (`machiningPlan`, Design's roughing removed, the hex recess default, `plan.roughingNoGain`), as decided below.

The choices the proposal left open, decided here (the user's rule for old data stands: "pre-existing plans may break"):

- **Pass type names.** The operation's own clearing pass (a pocket's, a facing's) is renamed `clear` ("Clearing"; a facing's reads "Facing"); `rough` ("Roughing") is now the pass with **its own, larger tool** that clears the bulk first, after which the operation's clearing cuts only the rest (rest machining, [roughing.md § Rest by the operation](../modes/roughing.md#rest-by-the-operation)). Why: an operation has one pass of a type, and its own Ø 3 clearing could not be "Roughing" beside a Ø 8 roughing of it; clearing / roughing / rest machining are the CAM terms ([glossary](../glossary.md)).
- **The `rough` pass.** Targets pockets (plain, pattern cells, hex recesses) and `inside`/`outside` profiles. Params: `stockRadial` (default the target's finishing allowance), `stockAxial` (default 0; a through profile's skin as R4), the clearing keys (direction, entry, helix Ø, ramp angle, corner radius, breakthrough); its own `tool` (a tool copy of the plan, required: chosen when the pass is added, the first plan suggestion that fits every target's roughing, R1's fit rules). Stock to leave, direction, entry are overridable per target; the tool and corner radius are pass-wide. `plan.roughingNoGain` (warning) when its tool is not larger than a target's.
- **Machined through internal roughing operations, not stored.** `machiningPlan` (`plan/passes/roughing.ts`) builds, for each enabled `rough` pass and target, the R1–R5 roughing operation in memory (`<design operation>_roughing` in the plan's loaded part, a plan operation `<plan operation>_rough` with the pass's tool, feeds and params, at the pass's place in the order) and the owner's `roughingPass`. Everything that machines or measures reads it (`loadPlan`: toolpaths, export, Run, checks, times, tool runs); commands edit the stored plan (`loadPlanDTO`), which never holds them. Why: R1–R5's tool fit, rest machining (R3 clipping), skin, feeds, checks and tool runs carry over unchanged, so the roughing goldens stay byte-equal, while the files hold only passes.
- **Shared passes are cut target by target in one tool run:** at the pass's place, each target's own section (its region, levels and overrides) follows the other, so a shared pass is consecutive work with one tool; one union clearing over touching regions is later ([known issues](v0.7-plan-workbench.md#known-issues)). Run lists a shared pass once per target (its section), so resume and cut marks stay per operation.
- **Default sharing ("where safe").** A new operation's single pass (drilling, chamfer, Line, facing) joins the pass of the operation right before it in the setup when they are compatible (`shareable`): sharing then moves no cut, so programs stay byte-equal. A new `rough` pass joins a compatible `rough` pass of the setup (one tool run for the roughing tool, as machining order v2 grouped roughing operations). Pockets' and profiles' own clearing, walls and floor stay one-for-one by default: sharing them would take their passes apart. `plan.setup.update { passOrder: 'share' }` ("Share where safe") applies the rule to a whole setup.
- **Roughing is not a default pass,** except on a hex nut recess (the HX-C decision, below): it is added with the dock's Add pass › Roughing or `passes: [{ type: 'rough', tool? }]`, joining a compatible roughing pass when there is one.
- **Hex nut recess (HX-C):** the feature-owned pair `<id>_hex_roughing` leaves Design with the other roughing operations; the hole's `hexRoughing` is removed. The hex pocket's default passes in Plan start with a `rough` pass with stock to leave 0 / 0 and the hex main tool rule (the hole's end mill when it fits, else the largest end mill within 0.8 × the cut across flats, HX-E), shared by the setup's hex recesses: two tools by default, as before, now as Plan's default. Removing the pass is the former `hexRoughing: false`.
- **Design:** `roughing`, `roughingPass`, `roughingOf` and `leave` (pocket, profile), a pattern's `roughing` and a hole's `hexRoughing` are refused when a file holds them (the part fails to load and is reset after confirmation), and the args, the Roughing accordion and the roughing rows are gone. The design model keeps the fields for the plan's machining view only.
- **Deferred:** the navigator's Passes view with `Order ▾` (the setup inspector's Pass order offers Share where safe), a tool of its own for other pass types, the union clearing, the feed-scale and spindle-speed overrides, a stickout and Z reference of the roughing tool run (the defaults apply).

## Questions for the user

Each has a recommendation. "PQ1 ok" takes it, and "PQ ok" takes all.

1. **PQ1 – What the centre shows when an operation is selected.** (1) The drawing replaces the 3D view automatically, 3D one key away (`W`); the last choice is remembered. (2) 3D stays; the workbench opens on demand. (3) As (1), but at ≥ 1680 px the default is Drawing and 3D side by side. _Recommendation: (3)._ It is what you asked ("focus on planning its cutting"), and wide screens keep the setup in sight at no cost.
2. **PQ2 – Where a new or unshared pass goes in the order.** Shared passes already group work by tool; this only decides where a pass that can't be shared lands (e.g. a deeper pocket's own walls pass). (1) **By tool:** after the last pass with the same tool that the order rules allow; fewest tool changes. (2) **By operation:** right after its operation's previous pass. Either way you can drag it, or reorder all by tool or by operation once. _Recommendation: (1) by tool._ Fewer manual tool changes on the 3020, and it is what machining order v2 already does today.
3. **PQ3 – Where dragged dimension positions are saved.** (1) In the project (the plan operation), so they travel with the file and undo works. (2) In your app settings, per computer. _Recommendation: (1)._ A drawing's dimension layout is part of the drawing, as in CAD.
4. **PQ4 – Default feeds level and what "normal" means.** (1) Normal = today's numbers, and it is the default; each machine can set its own default level. (2) Conservative is the default, so every new cut is shallower than today. (3) Ask once per machine when it is set up. _Recommendation: (1)._ Your proven cuts stay reproducible, and the rigidity presets already encode hobby realism; beginners pick Conservative in one click.
5. **PQ5 – Preset scope.** (1) Per pass type (one pass's feeds and params). (2) Per operation (a template of all its passes). (3) Per pass now, operation templates later. _Recommendation: (3)._ Per-pass presets are what "finishing especially" needs and rank cleanly; templates build on them.
6. **PQ6 – First decorative finishes.** (1) Texture plus raster/crosshatch. (2) Fluting plus perlée. (3) All at once. _Recommendation: (1)._ They cover the "hand-tooled" and the "scalloped" look with ball and tapered ball tools you already model; fluting already exists as a Line.
7. **PQ7 – When to start.** (1) PW0–PW4 (refactors, nothing visible) now beside hardening; visible slices after your X1 cut. (2) Everything after X1. (3) Everything now. _Recommendation: (1)._ The refactors don't change any gCode and make the later slices small.
8. **PQ8 – Learning switch.** (1) No switch; everything stays behind (i). (2) A "Show why" setting that opens the Why lines and the drawing's explain overlay by default. _Recommendation: (2)._ It costs one setting and helps while learning; off, the screen is as quiet as (1).

## Risks

- **Byte-equality of the refactors (PW2–PW4, PW7)** and **PW7's ripple** into Run's resume and cut marks. Mitigation: goldens gate (rebuilt from fixtures, not old files); derive → request equality over every fixture; default passes one-for-one until PW8; per-pass resume tests and a virtual-machine run before merge.
- **Shared roughing correctness:** union regions over targets of different depths, and rest material for each target's later passes. Mitigation: conservative sharing rules (same top, same stock to leave), union and rest oracles against the heightmap simulation, Separate always available.
- **Double cutting** if a plan's `rough` passes and a design `<id>_roughing` coexist. Mitigation: PW8 removes `<id>_roughing` from the schema in the same slice that adds shared roughing, so both can't load together (tested).
- **Lost plan edits** when an old plan resets. Accepted by the user (pre-alpha); the reset is scoped to that plan and asks first.
- **tools/list budget.** Mitigation: extend existing commands, `params` as a described object plus `plan.pass.types`; measured in PW4.
- **Screen space at 1280 × 800:** dock maximise, folding panes, measured minimum widths. **Simulation cost:** worker, first-frame budget. **Level misuse:** hard caps are invariants. **Scope creep:** non-goals are later pass types.
