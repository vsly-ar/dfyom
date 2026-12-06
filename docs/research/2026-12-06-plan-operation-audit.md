# Plan operation configuration: audit before the "operation workbench" redesign

Status: draft (research, read-only code and docs audit, 2026-12-06; user request 2026-12-06, the Plan operation workbench) · Base: [plan-v0.1.md § Pass strategies](../modes/plan-v0.1.md#pass-strategies-v01), [plan-v0.1.md § Feeds and speeds](../modes/plan-v0.1.md#feeds-and-speeds), [roughing.md § Model](../modes/roughing.md#model), [feeds-speeds.md](../architecture/feeds-speeds.md), [library.md § Tool](../architecture/library.md#tool), [run-simulation.md](../modes/run-simulation.md), [proposal-toolpath-ir.md](../plans/proposal-toolpath-ir.md), [ui.md](../conventions/ui.md), [inspector-layout.md](../conventions/inspector-layout.md), [llm-api.md](../architecture/llm-api.md) · Terms: [glossary.md](../glossary.md)

What exists today and what a pass-centric workbench would have to change. This is not a design: nothing here is decided. Paths are relative to the repo root; renderer paths start with `src/renderer/src`. Line numbers are from `main` at `3f845d62`.

## The request in short

When a plan operation is selected, the user wants:

- an **operation workbench** in place of the 3D view, with the 3D view still available as an option (for moving between operations and seeing the setup);
- a **drawing-style 2D view** of the operation, with dimension overlays the user can drag and that stay where they are put;
- a **rendered simulation** of the operation, like Run's (DF227);
- **each pass type configured on its own**, clearly separated (roughing, finishing, wall finishing, profiling/cut-out, drilling/pecking, chamfering, carving, engraving), each with its own parameters and its own presets (built-in and user);
- **decorative finishing patterns**, including slight Z variation (these need particular tool types);
- **more strategy choices:** cut direction, entry (ramp, helix, plunge) and pecking;
- a **recommendation engine** for beginners, with levels from conservative to slightly aggressive;
- optional **learning content**;
- **user presets** per machine, tool, material and operation, offered later as starting points sorted by relevance;
- **progressive disclosure** throughout.

## 1. Plan mode UI today

| Part                | Where                                                                                                                                                                                                   | Notes                                                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shell               | `shell/AppShell.tsx:258-311`                                                                                                                                                                            | Navigator, viewport and inspector in one `PanelGroup` (react-resizable-panels). The viewport never remounts. Below 1280 px the inspector overlays the viewport (`WIDE_QUERY` :43). Plan has **no bottom dock**; only Run registers dock tabs. |
| Mode routing        | `modes/ModePanels.tsx:96-106` (navigator), :135-137 (inspector), :173-181 (scene)                                                                                                                       | Picks `PlanNavigator`, `PlanInspector` and `usePlanScene`.                                                                                                                                                                                    |
| Navigator           | `modes/plan/PlanNavigator.tsx` (setup list :239; "Show cut toolpaths" and "Show in-process stock" :508-577); `modes/plan/SetupList.tsx` (`SetupList` :117, `SetupOperations` :539, `OperationRow` :573) | Each row shows icon, name, tool, a stale badge, toolpath state and finding counts. Rows drag to reorder and have a context menu.                                                                                                              |
| Selection           | `state/ui-store.ts:129, 388-391` (`selection.plan`)                                                                                                                                                     | One id: a setup or a plan operation. `PlanInspectorBody` (`modes/plan/PlanInspector.tsx:233-289`) shows the setup inspector, the plan summary or the operation inspector.                                                                     |
| Operation inspector | `modes/plan/PlanInspector.tsx:495-907` (`OperationInspector`)                                                                                                                                           | See below.                                                                                                                                                                                                                                    |

**Operation inspector, from top to bottom:**

1. Header, read-only note and error.
2. **Checks** (`WarningList`, only when there are findings, :864).
3. `AidFields` for alignment aids (:875).
4. Remembered sticky `Tabs` `plan.op` (:886):
   - **Cut**
     - **Tool** group (:641): a tool `Select` ranked by `plan.tool.suggest`, a Library link, the new-tool dialog, "Why this tool", and the **Cutting preset** `Select` (:689: Default, Auto, then the presets of the tool copy).
     - **Strategy** group: `modes/plan/StrategyGroup.tsx:227-238`. It shows only the parameters that apply (`modes/plan/model.ts:766-801`, filtered by core's `STRATEGY_KEYS`). Rare keys (helix Ø, ramp angle, finish allowance, finish stepdown, corner radius, overshoot) sit behind **More** (`RARE_KEYS` :242). A through cut shows "Cut depth" linked to Breakthrough.
     - **Tool setup** accordion, closed by default (:744): stickout and Z reference (Z from, touch-off X/Y).
   - **Feeds** (:801): one `FeedField` per feeds field of the kind, each with a source tag, lock and reset. Below them: adapted feeds, chip load, and "Show calculation".
   - **Design**: `PlanCopyGroup`, which reuses Design's `OperationFields` (plan-only edits).
5. Specs: [ui.md](../conventions/ui.md) ~:694-722 and [inspector-layout.md](../conventions/inspector-layout.md) :254 and :336 (S5). Open question at :358: should the Design tab become an accordion? [plan.md](../modes/plan.md) is a 40-line goal statement at `draft`.

**What the 3D view does when an operation is selected** (`modes/plan/usePlanScene.ts:451-616`):

- It picks the previewed setup (:169).
- It shows that tool run's Z surface and touch-off spot (:171).
- It shows the roughing rest region (`shownRest` :557) and the holder ghost (:559).
- It hides or locks the clamps (:546).
- It does **not** highlight or isolate the operation's toolpath: every toolpath of the setup is drawn alike.
- It does **not** move the camera. `Viewport`'s `focus` prop (`viewport/Viewport.tsx:171, 531`) is used only by the deviation panel.
- In-process stock is a global toggle, not tied to the operation.

**Layout primitives a workbench can reuse:**

- `shell/ViewportDock.tsx` with `dock-layout.ts`: a generic tab dock under the viewport. It has side-by-side panes, maximise (which pauses the 3D view) and per-mode persistence (`dockLayouts`). Only Run uses it today (`modes/run/RunDock.tsx:101`).
- `ui/Tabs`.
- `ui/InspectorGroup` (accordion plus `.More`, remembered through settings `inspectorGroups`/`inspectorTabs`, `src/shared/settings.ts:292-294`).
- `ui/Panel`, `ui/Popover`, `ui/Dialog`, `ui/SegmentedControl`.
- `Viewport` reads no stores (it is driven by props), and `gallery/ViewportDemo.tsx:27` already mounts a second one. A second canvas is therefore possible, at the cost of a second WebGL context.

## 2. The model: how an operation's machining is represented

### Design operation and plan operation

| Layer                 | Schema                                                                                                                                                                                                                                                                                          | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Design operation**  | `src/core/design/part.dto.ts:322` (`OperationDtoSchema`): `facing` :149, `pocket` :163, `drilling` :184, `profile` :194, `chamfer` :225, `line` :305                                                                                                                                            | **Geometry and intent**: `on`, shape, depth, floor radius, side, slot width, `through`. Also, surprisingly, the **tool field** (`common.tool`/`toolLocked` :111-122, generalized or specific), **tabs** (profile :208-215), the **roughing pass** (`roughingPass {wall, floor}` → an owned design operation `<id>_roughing` with `roughing: true`/`roughingOf`/`leave`, :158-183, :216-223), a chamfer's `stepdown` (stepped, :236) and `cornerLift`. |
| **Feature**           | `src/core/design/feature.ts:260` (registry), kinds in `hole.ts`, `pattern/`, `engraving/`, `joint/`, `clones/`                                                                                                                                                                                  | Owns several design operations (`<featureId>_<role>`, :267). Example: a bolt hole is a drilling, a counterbore pocket and a chamfer.                                                                                                                                                                                                                                                                                                                  |
| **Plan operation**    | `src/core/plan/plan.dto.ts:159-213`                                                                                                                                                                                                                                                             | `designOperationIds` (several only for grouped drillings and chamfers, `plan/build.ts:86-177`), `tool` (snapshot id) with `toolSource design\|plan`, `stickout`, **one** `presetName` or `auto`, `locked[]`, **one** `overrides` (5 feeds fields, :83), **one flat `strategy` bag** (:112-131), `zRef`, `tileOf`.                                                                                                                                     |
| **Resolved strategy** | `src/core/plan/strategy.ts:178-248` (`ResolvedStrategy` per kind), `resolveStrategy` :314, `strategyIssues` :572                                                                                                                                                                                | Defaults are resolved on every evaluation and never stored (wood allowance, finish stepdown within the flutes, and so on).                                                                                                                                                                                                                                                                                                                            |
| **Generator input**   | `src/core/plan/inputs.ts:50` (`PlanOperationInput`) → `src/core/toolpath/inputs.ts:319-923` (`requestOf`, a ~600-line switch) → `src/core/toolpath/request.ts:75-103` (`SingleRequest` kinds: facing, pocket, drilling, profile, regionPocket, regionProfile, chamfer, edgeChamfer, mark, line) | One plan operation becomes one generator request.                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Toolpath**          | `src/core/toolpath/model.ts:171` (`Toolpath`: one `tool`, one `spindleSpeed`, `passes[]`); `Pass` :131 (`kind: rough\|finish\|drill`); `MoveRole` :28 (DF225 roles, done)                                                                                                                       | Not persisted (in-memory cache keyed by input hash, `toolpath/cache.ts`), so its shape can change without a migration.                                                                                                                                                                                                                                                                                                                                |

### Parameters per kind today (`STRATEGY_KEYS`, `strategy.ts:42-62`)

| Kind     | Strategy keys                                                                                                               | Feeds fields (`feedFieldsOf`, plan.dto.ts:77) |
| -------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| facing   | direction, pattern (zigzag/oneWay), axis, overshoot                                                                         | all 5                                         |
| pocket   | direction, entry (helix/ramp/plunge), helixDiameter, rampAngle, finishAllowance, finishStepdown, cornerRadius, breakthrough | all 5                                         |
| profile  | direction, entry (ramp/plunge), rampAngle, breakthrough, finishAllowance, finishStepdown, cornerRadius                      | all 5                                         |
| drilling | cycle (simple/peck/chipBreak/helix), peckDepth, chipBreakBack, helixPitch, rampAngle, breakthrough                          | speed, feed, plunge                           |
| chamfer  | entry (plunge/contour), rampAngle                                                                                           | speed, feed, plunge                           |
| line     | entry (ramp/plunge), rampAngle, breakthrough                                                                                | all 5                                         |

### What is not a parameter today

- **Passes are implicit.** "Rough plus finish" means a nonzero `finishAllowance` and `finishStepdown` inside one plan operation, with one tool and one feed set. The finishing feed is derived, never stored (DF74, `model.ts:217`).
- There is no separate wall/floor finish, and no finishing direction distinct from roughing.
- There are no lead-in or lead-out settings. Leads, links and U-turns are generator-internal (DF220 A2, [plan-v0.1.md § Leads, links and U-turns](../modes/plan-v0.1.md#leads-links-and-u-turns-df220-a2)).
- Drill retract heights and dwell are missing (chamfer `dwell` is "later", `strategy.ts:58`).
- Facing has no finishing pass ([roughing.md](../modes/roughing.md#which-operations-get-a-roughing-pass)).
- There is no carving or 3D finishing strategy at all (no ball-end raster or waterline). Engraving is the `line` kind (V-bit or tapered ball), plus pattern/engraving features built on pocket and line.
- There are no decorative patterns with Z variation. The nearest is the Line's variable depth (`{start, end}`, `{min, max}` levels, `part.dto.ts:291`).
- Round-over appears only as a DXF layer word in import (`src/core/import/dxf/layer-words.ts`), not as an operation.
- **A different roughing tool** exists only as a _second design operation_ (`roughing.md` § Model, which states why: "A second toolpath per plan operation would need a second tool per plan operation everywhere (tool changes, feeds, checks, Run's tool list)"). That rationale is the main constraint on a pass-centric model.

### Commands

- `plan.operation.update` (`src/core/plan/commands.ts:1000-1070`) carries everything: `presetName`, `auto`, `stickout`, `overrides`, `locks`, `strategy` (`StrategyArgSchema`, `strategy.ts:87-115`) and `zRef`.
- The other operation commands are:
  - `plan.operation.move` :1328
  - `plan.tool.assign` :1382
  - `plan.operation.list` :1683
  - `plan.operation.feeds.get` :1827
  - `plan.tool.suggest` :2066
  - `plan.design.operation.update`/`revert` (:613/:656, design `OPERATION_UPDATE_ARGS`)
  - `plan.toolpath.generate`/`get` (`src/core/toolpath/generate.ts:151/229`)
- The renderer imports `STRATEGY_KEYS` and `feedFieldsOf` directly (`modes/plan/model.ts:13, 27, 729, 801`). They are the shared contract between core and UI.

### Toolpath IR

[proposal-toolpath-ir.md](../plans/proposal-toolpath-ir.md) is accepted. DF225 is done in every slice (hardening row), so `Move.role` exists alongside `Pass.kind`. A pass-centric model fits as **more values of `Pass.kind`** (or a `Pass.passId` reference to the configured pass), not as a new layer (MQ1 already rejected a third IR layer).

## 3. Feeds and speeds, presets, materials

| Topic                      | Where                                                                                                                                                                                                                                                                           | State                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Formulas F1–F13            | `src/core/feeds-speeds/formulas.ts`. Speed :22, feed :28, chip thinning :31/:87/:94 (capped ×3), effective Ø :38/:48/:68, power :98-150, plunge `kPlunge·vf` :157, inside-arc feed :167                                                                                         | Table in [feeds-speeds.md](../architecture/feeds-speeds.md):11-25.                                                                                                                                                                                                                                                                                             |
| Calculator                 | `suggest.ts`: `CuttingInput` :123, `Engagement` :55 (slot, stepover, drill, chamfer, taper), `MachineLimits` :102/:112, `CuttingSuggestion` :208, checks `checkCutting` :1151 (`feeds.rubbing`, `feeds.chipLoadHigh`), display `cuttingAt` :1190, finishing `finishingAt` :1269 | Ignores stickout, holder and coating. No deflection model.                                                                                                                                                                                                                                                                                                     |
| Resolution                 | `src/core/plan/feeds.ts:480` (`resolveFeeds`)                                                                                                                                                                                                                                   | Order: override → preset or calculator → strategy fallback (:316: stepover 0.75 D facing, else 0.4 D; stepdown 0.25 D). `ResolvedFeeds.recommended` gives a per-field "what if nothing were entered" value (~:140).                                                                                                                                            |
| Locks                      | `src/core/feeds-speeds/locks.ts` (`LOCK_RULES` :20); `op.locked`                                                                                                                                                                                                                | Auto mode only. A lock that a later change breaks becomes inactive (`feeds.lockInactive`).                                                                                                                                                                                                                                                                     |
| Material data              | `src/core/feeds-speeds/data.ts:198-242` (`MATERIAL_DATA`, row :49)                                                                                                                                                                                                              | Code, not user data. Keyed by **material class** (fixed enum, `src/core/library/item.ts:25`: softwood, hardwood, sheetGood, plastic, aluminum, brass, steel, other). Carbide only, no drill `fn` data. Stainless is `other` and has no data.                                                                                                                   |
| "Aggressiveness"           | `data.ts:259-280`                                                                                                                                                                                                                                                               | The only knob is **machine rigidity** (six levels, `extrusion` to `rigidMill`). It sets both `apFactor` and `rangePos` (the position within the chip-load range). Unset means `extrusion`. Spindle speed is always the top of the range.                                                                                                                       |
| Tool types                 | `src/core/library/tool.dto.ts:9-17`                                                                                                                                                                                                                                             | flatEndMill, bullNoseEndMill, ballEndMill, drill, chamferMill (also V-bits and engraving cutters), taperedBallEndMill. There is no surfacing, engraving, compression or up/down-cut flag.                                                                                                                                                                      |
| Presets                    | `CuttingPresetDtoSchema`, `tool.dto.ts:50-64`                                                                                                                                                                                                                                   | Stored **on the tool only**: name, optional `materialClass`, 3 to 5 values, `recommended`. Recommended presets are rewritten on each tool save at the `extrusion` level (`feeds-speeds/preset.ts:160`, :76). In a plan, `adaptPreset` (:252) only **lowers** them to fit the machine. The library starts empty ([library.md](../architecture/library.md):104). |
| Preset choice              | `pickPreset`, `plan/feeds.ts:301-313`                                                                                                                                                                                                                                           | The named preset; else the first preset matching the material class; else the first preset without a class. **No scoring.** Auto is the default when nothing matches (`plan/evaluate.ts:131`). UI order is the tool's stored order (`PlanInspector.tsx:581-720`).                                                                                              |
| Relevance logic            | `src/core/plan/suggest.ts` (header :1-7), `src/core/design/tool-choice.ts:263`                                                                                                                                                                                                  | Ranks **tools only**: design-tool match, then a preset for the material, then already used in the plan, then size/reach. `library/used.ts` is a "used in this project" set, not recency.                                                                                                                                                                       |
| Built-in presets precedent | `src/core/design/engraving/presets.ts`                                                                                                                                                                                                                                          | Fixed-id built-in presets in code (engraving parameters). This is a pattern for shipped cutting presets.                                                                                                                                                                                                                                                       |

**Gaps for the request:**

- There is no recommendation level independent of the machine.
- There are no user presets keyed by machine, material or operation.
- There is no per-pass feed set: roughing and finishing share speed and feed, and there is no ramp feed or finishing rpm.
- Materials stop at the class.
- There are no built-in presets.

## 4. Simulation and 2D drawings

### Run's simulation

Doc: [run-simulation.md](../modes/run-simulation.md). SM1–SM8 are done; SM9 is open.

- **SM9 is the hook for this work.** It includes "Plan mode reuse (program-text driven)", and SMQ11 (:501) says to reuse the kernel and view with a scrubber.
- **Model:** a Z-dexel `ColumnMap` (`src/core/run/sim/column-map.ts:98`, `sweep` :180, 10 B per cell, up to 4 M cells at 0.5/0.25/0.1 mm :24). It is built on the generalised `CutGrid` (`src/core/toolpath/simulate.ts:138`).
- **Input:** the emulator's executed motion segments ("motion tap"), in machine coordinates, plus a pose. It is not toolpaths and not gCode.
- **Where it runs:** in the machine host (a utility process).
- **Rendering:** `viewport/SimStockLayer.tsx:463`, an RG32F height texture with instanced 65×65 patches displaced on the GPU.
- **Coupling:**
  - The store `modes/run/sim-stock-store.ts` is fed by host `simTiles` messages and imports `runStoreOf`.
  - The layer's offset is MPos→WCO (:69-83).
  - The layer is mounted only from `RunLayer.tsx:487`.
- **But the layer needs only the narrow `SimStockSource` interface** (`get`/`subscribe`, sim-stock-store :49) plus a `SimTilesHeader`. A Plan-side source with an identity-like pose would feed it with no machine connection.
- **Performance:** the sweep is 2.4–2.7× the emulator's time, against a ≤1.2× target (doc :321-368). Frames run at p50 8.3 ms.

### Plan's stock today

- `src/core/plan/in-process-stock.ts:77` (`inProcessStockInput`, already-cut operations only, a hard-coded `cutTest`) feeds `simulateHeightmap` (`simulate.ts:476`, feed moves only, `CutMap.by` = last toolpath per cell).
- The result goes through `stampAsCut` :196 and `inProcessStockMesh` :268 to a CPU mesh capped at 150 k cells and ≥0.5 mm.
- This runs **on the renderer main thread** (`modes/plan/useInProcessStock.ts:91`). The renderer has no workers.

### One operation's simulation in a Plan panel

1. Make the before-state: `inProcessStockInput` with an "operations before X" predicate in place of `cutTest`.
2. Sweep the before-state, convert it with `columnsOf` (`src/core/run/sim/start-state.ts:28`), then `ColumnMap.reset`.
3. Sweep the selected operation's toolpath (from the cache, `plan.toolpath.get`) through `setupWcs`/`fromWcs`. `ColumnMap.sweep` is incremental with dirty tiles, which gives a scrubber almost for free.
4. Expose it as a `SimStockSource` and mount `SimStockLayer` in a Plan canvas.
5. Move both sweeps to a core worker task (`src/core/workers/tasks.ts:560` already has `simulateHeightmapTask`).

The two render paths (Plan's CPU mesh, Run's GPU texture) would then be one.

### 2D drawing

| What              | Where                                                                                                                                                                                                                                                                                 | Reusable for                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Shape Editor      | `modes/design/ShapeEditorWindow.tsx` → `ShapeEditorView.tsx` → `viewport/ShapeView.tsx` (1115 lines, SVG): pan, zoom, grid, draggable handles with value chips, snapping (`viewport/snap.ts`), measure (`Dimension2d`, `viewport/MeasureTool.tsx`), view math `viewport/flat-view.ts` | The 2D canvas, view math and snapping of a drawing-style operation view.               |
| Explain diagrams  | `ui/explain/Diagram.tsx` (`DimArrow` :131, `DimChain` :216), label spreading `ui/explain/scale.ts:64`; used by `TileSketch`, `SetterSketch`, `library/ToolDrawing.tsx`, `HolderDrawing`, `WorkholdingDrawing`                                                                         | Dimension drawing style, and automatic placement as the default before the user drags. |
| Section sketches  | `viewport/sketch.ts`, `SketchView.tsx`                                                                                                                                                                                                                                                | A side or section view of depth, stepdowns and allowance.                              |
| 3D slot dimension | `viewport/SlotDimension.tsx`                                                                                                                                                                                                                                                          | –                                                                                      |

**Missing pieces:**

- There is **no persisted dimension or label placement** anywhere ("Nothing is stored").
- There is **no 2D toolpath preview**. Toolpaths are drawn only in 3D (`viewport/toolpath-lines.ts`).
- Where dragged dimension positions should live is a decision to make:
  - **Per-user UI settings**, like `dockLayouts`: no project data, no migration, but they don't travel with the project.
  - **The plan record**: shared, but adds schema.

## 5. Agent API surface

- **Budget:** `TOOLS_LIST_BUDGET_CHARS = 120_000` (`src/core/agent/tools.ts:80`), asserted in `src/core/agent/code-tools.test.ts:87-91` (`JSON.stringify({tools}).length`). Code mode has its own `CODE_TOOLS_LIST_BUDGET_CHARS` (:33-43). The current size is **115,199** (last recorded at [llm-api.md](../architecture/llm-api.md):699). That leaves **~4,800 chars**.
- **How schemas are made:** tool schemas come from Zod (`src/core/commands/json-schema.ts`, then `tools.ts:287` `z.toJSONSchema` and `compactSchema`). Every `.describe()` counts against the budget. There is no tools/list golden.
- **What a model change touches:**
  - `plan.operation.update` args (`commands.ts:1000`): the largest operation schema; `StrategyArgSchema` alone is ~15 described keys.
  - `PlanOperationDtoSchema`/`StrategyDtoSchema` (persisted).
  - `plan.operation.list` and `plan_get` result shapes (`src/core/agent/shape.ts`).
  - Primer prose (`src/core/agent/primer.ts:45`).
  - `.nc` goldens only if defaults or generated output change.
- **Budget implication:** a per-pass model must **replace** the flat strategy and overrides args, not add beside them. One generic `passes: [{ type, … }]` arg with a discriminated union per pass type, described tersely, could come out near today's size. Keeping both would blow the budget.
- **Another proposal in flight:** [proposal-code-execution-mcp.md](../plans/proposal-code-execution-mcp.md) (DF186, CQ1–CQ8 answered) changes the agent surface itself. A typed `dfyom` API discovered by search would relieve the budget, so the order of the two matters.

## 6. Pain points and coupling a pass-centric model meets

1. **Tool on the design operation.** The design tool field (`part.dto.ts:111-122`) decides the plan tool (`toolSource: 'design'`, [plan-v0.2.md § Tool resolution](../modes/plan-v0.2.md#tool-resolution-from-the-design-tool-field)). Per-pass tools need a rule for what the design tool field means: "the finishing tool"? "the operation's main tool"?
2. **Roughing is a design operation** (`roughing.md` § Model; `roughingOf`, `<id>_roughing`). It already gives roughing its own tool, plan operation, feeds, tool run, navigator row and program label. A pass model either:
   - (a) keeps this "one tool per plan operation" invariant and presents the owned operations _as passes_ in the workbench; or
   - (b) makes passes with their own tools inside one plan operation. Then the tool runs (`src/core/plan/tool-runs.ts:18`, split where `op.tool` changes), tool changes, Z references per tool run (`zRef`), stickout, `Toolpath.tool`/`spindleSpeed` (`model.ts:171`), the export's tool numbering (`src/core/post/export.ts:171`), Run's tool list and operations (DF226) and resume (DF85) all become per pass.
3. **Tabs, chamfer stepdown and cornerLift live in Design.** These are cutting choices stored as geometry. A workbench showing "profiling: tabs" edits design data, today through `plan.design.operation.update` (plan-only edits, `DesignSnapshotDtoSchema.part`).
4. **One feed set per operation.** `overrides`, `locked`, `presetName`/`auto` and `ResolvedFeeds` are per operation. The finishing feed is derived. Per-pass feeds mean per-pass resolution, locks and explain output.
5. **The flat strategy bag** (`StrategyDtoSchema`) mixes pass parameters (`finishAllowance`, `finishStepdown`), entry, direction and drilling cycle. `STRATEGY_KEYS` is the contract shared by core, renderer and agent.
6. **`requestOf` is a ~600-line switch** (`src/core/toolpath/inputs.ts:319-923`) mapping kind to generator. Pass types want a registry, one generator per pass type.
7. **Duplicated or misplaced UI code:**
   - Shared helpers are exported from `PlanInspector.tsx`: `NameField` :389 (three copies in total), `planWarningView`, `planWarningLabels`.
   - The inspector casts untyped snapshot `values` (:582, :196, :220; `StrategyGroup.tsx:128`).
   - `usePlanScene` is a 754-line hook in one `useMemo`.
   - `PlanNavigator.tsx:64` still has an old `Section`.
   - Section banners are misplaced ("── plan ──" sits above `OperationInspector`).
8. **Simulation runs on the main thread**, and Plan and Run use two different stock renderers (§ 4).
9. **Presets live only on tools, are machine-free, and are adapted only downwards.** The rigidity level mixes machine stiffness with how aggressive to be.

**Pre-alpha rule** ([migrations.md](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)):

- Schemas may change in place with no `schemaVersion` bump.
- But data that no longer loads is reset **for the whole project**: one incompatible `plans/<id>.json` makes the project `project.incompatible` ([persistence.md](../architecture/persistence.md):91), and the only offer is "Discard and start fresh".
- The user's real projects (clamps_40, the jewellery box, the X1 lid) would be lost.
- Past changes (roughing DF122, DF76) were therefore made **additive**: an optional field, where absent means today's behaviour.
- The pass model should be introduced the same way:
  - `passes?` absent → derive passes from today's `strategy`/`overrides`;
  - or convert silently on load, which the rule does not forbid. It forbids migrations as a maintained mechanism, so this needs the developer's confirmation.
  - A hard replacement means a reset prompt on every existing project.
- The library is global app data: user presets in the library hit the same reset behaviour for library files.

## 7. Candidate pass model, mapped onto what exists

A sketch to discuss, not a decision. It keeps "one tool per plan operation" (option (a) above) as the first step, because that is what tool runs, export, Run and resume are built on.

```
PlanOperation (existing record, kept)
  tool, stickout, zRef, tileOf                      — unchanged (tool run level)
  passes?: Pass[]                                   — new; absent = derived from strategy/overrides
Pass
  id            stable within the operation (for program labels, resume, dimension memory)
  type          rough | finish | wallFinish | floorFinish | profile | drill | chamfer | engrave | carve | texture …
  enabled
  params        discriminated by type (entry, direction, stepdown/stepover, allowance, peck, pattern, Z variation …)
  feeds         { presetRef?, auto?, level?, overrides, locked }   — today's per-op feeds, moved down
  presetRef     { source: builtin | user | tool, id }
```

| Request item                                                         | Today                                                               | Keep / change                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Roughing with its own tool                                           | Owned design operation `<id>_roughing` (DF122)                      | **Keep.** The workbench shows the owner and its roughing operation as one group, "Roughing" plus "Finishing".                                                                                                                                                                    |
| Roughing and finishing in one operation                              | `finishAllowance`, `finishStepdown`, derived finishing feed         | **Change** into two `Pass` entries with their own params and feeds. Generators already emit `Pass.kind rough/finish`.                                                                                                                                                            |
| Wall and floor finishing apart                                       | Not modelled                                                        | New pass types. Needs generator work in `region-pocket.ts` and `region-profile.ts`.                                                                                                                                                                                              |
| Profiling and cut-out, tabs                                          | Profile kind; tabs in Design                                        | Pass params for cutting choices; tabs stay design data, but are shown and edited in the pass panel.                                                                                                                                                                              |
| Drilling and pecking                                                 | `cycle`, `peckDepth`, `chipBreakBack`, `helixPitch`                 | Move into `drill` pass params almost 1:1. Add retract and dwell later.                                                                                                                                                                                                           |
| Chamfer                                                              | `entry`, `rampAngle`; `stepdown` and `cornerLift` in Design         | `chamfer` pass params.                                                                                                                                                                                                                                                           |
| Engraving and carving                                                | `line` kind (V-bit, tapered ball); no 3D carving                    | `engrave` pass maps to `line`. `carve` needs new generators and is out of scope for the refactor.                                                                                                                                                                                |
| Decorative finishing with Z variation                                | Line depth levels only                                              | New `texture` pass type over a floor region. It needs tool-type rules (ball or tapered ball, V-bit) via the existing tool-fit machinery (`design/tool-choice.ts`).                                                                                                               |
| Entry, direction, leads                                              | Per-kind `entry`, `direction`; leads internal                       | Pass params. Expose leads only if the user asks (DF220 MQ10 spirit).                                                                                                                                                                                                             |
| Presets: built-in and user, by machine, tool, material and operation | Tool presets only; `pickPreset` with no scoring                     | New preset store (library item kind `cuttingPreset`, keyed by pass type plus optional machine, tool, tool type/Ø, material class). Built-ins in code like `engraving/presets.ts`. A relevance score generalises `plan/suggest.ts` ranking (exact match > class match > recency). |
| Recommendation levels                                                | Machine rigidity only (`data.ts:259`)                               | Add a level axis that scales `rangePos` and `apFactor` separately from rigidity. `resolveFeeds` and `CuttingInput` gain `level`. Conservative must stay the default.                                                                                                             |
| Learning content                                                     | (i) notes, `ui/explain` diagrams                                    | Hang it off pass types (one explain page per type). It stays under (i), as the UI rules require: no sentences on screen.                                                                                                                                                         |
| 2D drawing with remembered dimensions                                | Shape Editor view, explain dimensions; nothing persisted            | New `OperationDrawing` from `flat-view.ts`, `ShapeView` parts and `DimChain`. Label offsets stored per (plan, operation, pass, dimension key), preferably in UI settings.                                                                                                        |
| Simulation of one operation                                          | Run `ColumnMap` + `SimStockLayer`; Plan CPU mesh on the main thread | Plan `SimStockSource` from a worker sweep: before-state, then this operation (§ 4). This also delivers SM9's Plan reuse.                                                                                                                                                         |
| Workbench host                                                       | Inspector plus 3D canvas                                            | `ViewportDock` for Plan (tabs: Drawing, Simulation, 3D), or a second `Viewport`. The navigator stays for moving between operations.                                                                                                                                              |

### Refactors worth doing first, whatever the UI

1. Move the shared helpers out of `PlanInspector.tsx` and type the snapshot values.
2. Split `usePlanScene`.
3. Add a pass-type registry in core: params schema, defaults (today's `resolveStrategy` pieces), issues, feeds engagement and generator, replacing the `STRATEGY_KEYS` and `requestOf` switches. Keep byte-equal goldens.
4. Move feeds resolution behind a per-pass call, with one pass per operation at first, so outputs are unchanged.
5. Move the in-process stock sweep to a worker, and make `inProcessStockInput` take a predicate.
6. Decide the agent arg shape for passes within the budget, or sequence the work after code-mode MCP.

## Open questions

- (a) or (b): do passes inside one plan operation get their own tools? (a) keeps tool runs, export, Run and resume unchanged; (b) is what "everything about its cutting" suggests for the user.
- Do existing plans convert on load (needs the developer's word under the pre-alpha rule), or does `passes` stay optional and derived?
- Where do dragged dimension positions live: UI settings or the plan record?
- Where do user presets live (library, global) and what is their key? Is a preset per pass type, or per operation (a set of passes)?
- What scale do the recommendation levels use, and how do they combine with machine rigidity?
- Does this work wait for code-mode MCP (DF186) because of the tools/list budget?

## Surprises

- The **tool, tabs, chamfer stepdown and roughing** are design-operation data, not plan data.
- **Roughing and finishing share one feed set**; the finishing feed is derived.
- Plan's in-process stock **sweeps on the renderer main thread**, although the file header says "off the render". The renderer has no workers.
- Plan and Run draw nearly the same data with **two different stock renderers**: a CPU mesh capped at 150 k cells versus a GPU texture of up to 4 M cells. `simulateHeightmap` ignores rapids; Run's column map cuts them.
- **Recommended presets always use the most conservative (`extrusion`) level**, whatever the machine. Plan adapts them only downwards.
- `library/used.ts` is not recency.
- No preset is shipped (the library starts empty).
- **One incompatible plan file blocks the whole project** under the pre-alpha reset rule.
- run-simulation.md's SM8 records tools/list as 115,069; the current figure is 115,199.
- Stale copies of the source sit under `.claude/worktrees/`. Exclude them when searching.
