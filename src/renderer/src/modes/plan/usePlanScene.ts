// The viewport's plan scene (task 3.7): the toolpaths of the window's setup in machining order
// (feeds, rapids and plunges in their colours) with the work zero marker, placed on the part by
// the setup's WCS (`setupFrame`, v0.2 task F6: a bottom or side setup lands on the part), drawn
// by the run layer without playback (nothing done, no tool marker). `null` outside plan mode.
// This hook composes the scene from its parts:
// - toolpaths, outdated ones dimmed, DF64 L3's linked moves, DF135's cut ones hidden:
//   plan-scene-toolpaths.ts;
// - DF69's Z reference surface and draggable touch-off spot: useZRefOverlay.ts;
// - DF78's alignment points, Q106's flip axes and S22's pick targets: useAlignmentOverlays.ts;
// - DF83's alignment aids as drag handles: useAidOverlay.ts;
// - the workholding (items, keep-out, collision hits) with X2-6's toe clamp drag:
//   useClampDrag.ts and plan-scene-workholding.ts;
// - the frame, DF184's tile window, DF198 SP4's reach and BH2–BH4's bed holes:
//   plan-scene-placement.ts;
// - DF122's rest region (`shownRest`), DF132 H5's holder ghost (plan-scene-holder.ts); PW14b: the decorative passes' reliefs
//   (useDecorOverlays.ts); PW15b: a decorated floor without its clearing lines while its
//   decorative pass is shown or cut (plan-scene-toolpaths.ts `decoratedFloors`); DF280 slice 3:
//   a finished sloped floor without its walls' level rings either (`slopedFloors`).
// - DF306/DF560: a setup other than an unrotated top one posed as it sits on the machine, with
//   its chip: plan-scene-pose.ts;
// - v0.7 PW5: with a plan operation selected, its toolpath at full strength and the others faded
//   (`focused`); a click on a drawn toolpath selects its operation (`onToolpathClick`); the
//   framing is workbench/usePlanFocus.ts.
// - v0.7 PW10: the workbench's Simulation view: the simulated stock (Run's `SimStockLayer`, fed by
//   workbench/sim/plan-sim-store.ts) instead of the part, and the tool marker at the playhead
//   (DF614: the playhead operation's tool shape, plan-scene-sim-tool.ts). SV4: the Show switches
//   (workbench/sim/sim-show.ts) decide what it draws; its toolpath is the scope's, split at the
//   playhead (workbench/sim/sim-lines.ts), the setup's other toolpaths faded beside it.
// - DF1125: the decorative reliefs and laser lines of the 3D view up to the selected step
//   (usePlanStep.ts).
// The snapshot scene's part is usePlanPartScene.ts, the deviation marker usePlanDeviationScene.ts.
// Docs: docs/conventions/ui.md#plan-mode-task-37, docs/modes/plan-v0.2.md#plan-only-edits-and-the-snapshot-scene,
// docs/modes/z-reference.md#implementation-notes-df69, docs/modes/workholding.md#ui-summary,
// docs/modes/roughing.md#plan-viewport-rest-shading, docs/modes/tool-holder.md#implementation-h5,
// docs/modes/stock-placement.md#ui-sketch,
// docs/modes/bed-hole-pattern.md#2-see-the-bed, docs/modes/safe-links.md#where-it-runs
import { useCallback, useMemo, useState } from 'react'
import type { AppMode } from '../../../../core/modes'
import { laserMarksOf } from '../../../../core/plan/laser-marks'
import { isLaserWorkType } from '../../../../core/plan/passes/model'
import { loadMachiningPlan, type LoadedPlan } from '../../../../core/plan/plan'
import { useRegion2d, useReplica, useUi } from '../../shell/ShellContext'
import { keptToolpathLines, type RunScene } from '../../viewport'
import { simStockBox } from '../../viewport/sim-surface'
import { burntShare, laserDrawings } from './laser-scene'
import { currentSetup, planStockSize, setupZeroOf, shownRest } from './model'
import { fixtureGlyph } from './plan-scene-fixture'
import { usePlanSelection } from './usePlan'
import { usePlanCommand, usePlanData, usePlanState, usePlanStore } from './plan-store'
import { holderOverlay } from './plan-scene-holder'
import { placementOverlays } from './plan-scene-placement'
import { playheadUnit, unitHolderGhost, unitTool, unitToolShape } from './plan-scene-sim-tool'
import { setupPose } from './plan-scene-pose'
import {
  decoratedFloors,
  sceneToolpaths,
  simCut,
  slopedFloors,
  withoutFloorLines,
} from './plan-scene-toolpaths'
import { sceneWorkholding } from './plan-scene-workholding'
import { useAidOverlay } from './useAidOverlay'
import { useAlignmentOverlays } from './useAlignmentOverlays'
import { useClampDrag } from './useClampDrag'
import { useDecorOverlays } from './useDecorOverlays'
import { useShownStep } from './usePlanStep'
import { planSimStore, usePlanSim } from './workbench/sim/plan-sim-store'
import { simDone, simLines } from './workbench/sim/sim-lines'
import { useSimShow } from './workbench/sim/sim-show'
import { useCanvasView } from './workbench/PlanWorkbench'
import { passesHere } from '../../../../core/plan/passes/persisted'
import { ownerPlanOperation } from '../../../../core/plan/passes/roughing'
import { useScenePlan } from './useScenePlan'
import { useZRefOverlay } from './useZRefOverlay'

export function usePlanScene(mode: AppMode): RunScene | null {
  const replica = useReplica()
  const region2d = useRegion2d()
  const plan = useScenePlan(mode)
  const data = usePlanData(plan?.id)
  const selected = useUi((s) => s.selection.plan)
  const [, select] = usePlanSelection()
  const last = usePlanState((s) => s.lastSelection)
  const preview = usePlanState((s) => s.zRefPreview)
  // DF198 BH3: the bed-hole pick panel's placement, drawn instead of the stored one while open
  const placementPreview = usePlanState((s) => s.placementPreview)
  const bedPicks = usePlanState((s) => s.bedPicks)
  // DF198 BH4: a bed hole picked in the view (a bolt's Hole)
  const bedHolePick = usePlanState((s) => s.bedHolePick)
  const openItem = usePlanState((s) => s.workholdingItem)
  const showCut = usePlanState((s) => s.showCutToolpaths)
  const call = usePlanCommand()
  const planStore = usePlanStore()
  const doc = replica.status === 'open' ? replica.doc : undefined
  const setup = plan === undefined ? undefined : currentSetup(plan, selected, last)
  const units = doc?.unitSystem ?? 'mm'
  const zRef = useZRefOverlay({ plan, data, setup, selected, preview, units, call })
  // DF78: the setup's zero (the frame's origin) and its alignment points
  const info = data?.alignment.find((a) => a.setupId === setup?.id)
  const { alignment, flipAxes, targets } = useAlignmentOverlays({
    plan,
    data,
    setup,
    info,
    units,
    call,
  })
  const aids = useAidOverlay({ plan, setup, info, selected, units, call })
  const { holding, heldClamp, clamps } = useClampDrag({ doc, plan, setup, info, units, call })
  // PW5: a toolpath clicked in the view selects its operation (not framed: the user looks at it)
  const pickToolpath = useCallback(
    (id: string | undefined) => {
      if (id === undefined || id === selected) return
      planStore.getState().pickedInView(id)
      select(id)
    },
    [planStore, select, selected],
  )
  // v0.7 PW10: the workbench's Simulation view: the simulated stock (Run's layer, the plan
  // simulation's source; its pose is the setup's WCS) and the tool at the playhead
  const sim = planSimStore()
  const simView = usePlanSim((s) => s.active)
  const simStockId = usePlanSim((s) => s.stockId)
  const simTip = usePlanSim((s) => s.tip)
  const simMaterial = usePlanSim((s) => s.material)
  // SM-10f: a tilted setup plays on the truth: its surface drawn opaque as the stock
  const simMesh = usePlanSim((s) => (s.active && s.tilted ? s.tiltedMesh : undefined))
  // a tilted job's rapid marks (rapids cut, as the axis setups'), Run's finding rings
  const simMarks = usePlanSim((s) => (s.active && s.tilted ? s.rapidMarks : undefined))
  const simLayer = useMemo(() => {
    if (!simView || simStockId === undefined) return undefined
    const header = sim.source.get()?.header
    const offset = [0, 0, 0] as const
    return {
      simStock: {
        source: sim.source,
        offset,
        ...(simMaterial === undefined ? {} : { material: simMaterial }),
      },
      ...(header === undefined ? {} : { simBox: simStockBox(header, offset) }),
    }
  }, [sim, simView, simStockId, simMaterial])
  const simTool =
    simView && (simStockId !== undefined || simMesh !== undefined) ? (simTip ?? null) : null
  // DF614, DF888: the tool marker is the tool of the playhead's unit (a roughing pass's own), by
  // unit, so a frame of play rebuilds nothing until the unit changes
  const simTime = usePlanSim((s) => s.time)
  // (a new job comes with a new key: read again)
  usePlanSim((s) => s.key)
  const simJob = simTool === null ? undefined : sim.job()
  const simUnit = simJob === undefined ? undefined : playheadUnit(simJob.units, simTime)
  const simBare = simUnit?.toolId === ''
  // SV4: the Show switches (view state, remembered per window)
  const [show] = useSimShow()
  const simHolder = simView && show.has('holder')
  // U9: the workbench's Drawing covers the 3D view (not Split, which shows it beside)
  const drawingCovers = useCanvasView()[0] === 'drawing'
  const simToolShape = useMemo(
    () =>
      doc === undefined || plan === undefined
        ? undefined
        : unitToolShape(doc, plan, simUnit, simHolder, region2d),
    [doc, plan, simUnit, simHolder, region2d],
  )
  const simUnitTool = useMemo(
    () =>
      doc === undefined || plan === undefined || !simHolder
        ? undefined
        : unitTool(doc, plan, simUnit, region2d),
    [doc, plan, simUnit, simHolder, region2d],
  )
  // SV4: the scope's toolpath as the simulation plays it, split at the playhead
  const simScope = useMemo(() => (simJob === undefined ? null : simLines(simJob)), [simJob])
  const simScopeOps = useMemo(
    () =>
      new Set(
        simJob?.units
          .filter((u) => u.inScope)
          .map((u) => ownerPlanOperation(u.planOperationId) ?? u.planOperationId),
      ),
    [simJob],
  )
  const simDoneAt = simScope === null ? 0 : simDone(simScope.ends, simTime)
  // PW14b: the decorative passes' reliefs: in the Simulation view those cut by the playhead (a
  // tilted job's truth is drawn as it is), in the 3D view every generated one
  const decorAll = useDecorOverlays(doc, plan, setup, data)
  const simTilted = usePlanSim((s) => s.tilted)
  const step = useShownStep(plan)
  const decor = useMemo(() => {
    const cut = step?.planOperationIds
    if (cut !== undefined) return decorAll.filter((d) => cut.has(ownerPlanOperation(d.id) ?? d.id))
    if (!simView) return decorAll
    const job = sim.job()
    if (simTilted || job === undefined || simStockId === undefined) return []
    return decorAll.filter((d) =>
      job.units.some((u) => u.planOperationId === d.id && u.end <= simTime + 1e-6),
    )
  }, [decorAll, step, simView, simTilted, simStockId, simTime, sim])
  // LZ6: what the laser passes draw (a mark's strokes come with its aid's handle): in the
  // Simulation view as far as the playhead has run
  const zero = setup === undefined ? undefined : setupZeroOf(setup, info)
  const [zeroX, zeroY] = zero ?? [0, 0]
  const machining = useMemo(
    () =>
      plan?.setups.some((s) => s.passes.some((p) => isLaserWorkType(p.type) && p.enabled)) === true
        ? loadMachiningPlan(plan, units, 'plan laser drawings').mapOr<LoadedPlan | undefined>(
            undefined,
            (p) => p,
          )
        : undefined,
    [plan, units],
  )
  const laserShares = useMemo(() => {
    if (machining === undefined) return ''
    const job = simView ? sim.job() : undefined
    const cut = step?.planOperationIds
    const drawn = (of: string): number => (simView || (cut !== undefined && !cut.has(of)) ? 0 : 1)
    return machining.setups
      .flatMap((s) => laserMarksOf(s))
      .map((o) =>
        o.laser === undefined
          ? `${o.id} 0`
          : `${o.id} ${job === undefined ? drawn(o.laser.of) : burntShare(job.units, o.id, simTime)}`,
      )
      .join('|')
  }, [machining, step, simView, simTime, sim])
  const laser = useMemo(() => {
    if (machining === undefined || setup === undefined) return []
    const shares = new Map(laserShares.split('|').map((s) => s.split(' ') as [string, string]))
    return laserDrawings(machining, setup.id, [zeroX, zeroY], region2d, (o) =>
      Number(shares.get(o.id) ?? 0),
    )
  }, [machining, setup, zeroX, zeroY, region2d, laserShares])
  // PW15b: a decorated floor's clearing lines hidden while its decorative pass is the one shown,
  // or (Simulation) once the playhead has cut it (DF280 slice 3: or the scope starts after it)
  const passChoice = usePlanState((s) => s.passChoice)
  const floors = useMemo(() => {
    if (setup === undefined) return { floors: new Set<string>(), slopes: new Set<string>() }
    const job = simView && !simTilted ? sim.job() : undefined
    const cut = job === undefined ? () => false : simCut(job.units, setup, simTime)
    const here = { passes: plan === undefined ? setup.passes : passesHere(plan, setup) }
    return {
      floors: decoratedFloors(here, selected, passChoice, cut),
      slopes: slopedFloors(here, selected, passChoice, cut),
    }
  }, [plan, setup, selected, passChoice, simView, simTilted, simTime, sim])
  // SM-10e: a tilted setup's fixture under the stock, and the pose. Kept while the simulation
  // plays: the viewport frames and checks its view again for a new one, so one made at every frame
  // ran into React's update limit (DF1562)
  const { fixture, posed } = useMemo((): {
    fixture?: ReturnType<typeof fixtureGlyph>
    posed?: ReturnType<typeof setupPose>
  } => {
    if (doc === undefined || plan === undefined || setup === undefined) return {}
    const size = planStockSize(doc, plan)
    return {
      fixture: size === undefined ? undefined : fixtureGlyph(setup, plan.design.part.planes, size),
      posed: setupPose(plan, setup, size),
    }
  }, [doc, plan, setup])
  // DF1212: the lines are made again only when a drawn toolpath changed
  const [linesOf] = useState(keptToolpathLines)
  const [fadedLinesOf] = useState(keptToolpathLines)
  return useMemo(() => {
    if (data === undefined || plan === undefined || setup === undefined || doc === undefined)
      return null
    const { toolpaths, outdated, owners } = withoutFloorLines(
      sceneToolpaths(plan, setup, data, showCut),
      floors.floors,
      floors.slopes,
    )
    // PW5: the selected operation's toolpath stands out, the others fade
    // (all of them: a roughing pass's toolpath with its operation's)
    const focused = owners.flatMap((id, i) => (id === selected ? [i] : []))
    const placement = placementOverlays({
      doc,
      plan,
      setup,
      info,
      alignmentSources: data.alignmentSources,
      placementPreview,
      bedPicks,
      bedHolePick,
      holding,
      units,
      onPickEnd: () => planStore.getState().pickBedHole(undefined),
    })
    const workholding = sceneWorkholding({
      setup,
      zero: setupZeroOf(setup, info),
      selected,
      openItem,
      warnings: data.warnings,
      drag: { holding, heldClamp, clamps },
    })
    // DF122: the selected owner's (or its roughing's) rest region
    const rest = shownRest(plan, setup, selected, data.toolpaths)
    // DF132 H5: the shown operation's holder ghost; DF887: none in the Simulation view (the
    // playhead's tool marker is the one tool there); U9: none under the Drawing, whose sheet
    // covers the 3D view but not its chips (the stickout chip showed, clipped, on the drawing)
    const ghost =
      simView || drawingCovers
        ? undefined
        : holderOverlay({ doc, plan, setup, selected, preview, data, units, port: region2d })
    // SV4: the Simulation view draws the scope's toolpath (split at the playhead) and, by the
    // Show switches, the setup's other toolpaths faded beside it; until its job is ready, the
    // setup's as elsewhere
    const scoped = simView && simScope !== null
    const others = toolpaths.filter((_, i) => !simScopeOps.has(owners[i]!))
    // DF1366: a setup that only lasers has no tool in the spindle
    const toolShown = (!simView || show.has('tool')) && !simBare
    const shownTool = toolShown ? simTool : null
    const simHolderGhost = shownTool === null ? undefined : unitHolderGhost(simUnitTool, shownTool)
    const stockShown = !simView || show.has('stock')
    const holdingShown = !simView || show.has('workholding')
    const toolpathView: Pick<
      RunScene,
      | 'lines'
      | 'done'
      | 'doneShown'
      | 'aheadShown'
      | 'fadedLines'
      | 'hiddenGroups'
      | 'outdated'
      | 'focused'
      | 'onToolpathClick'
    > = scoped
      ? {
          lines: simScope.lines,
          done: simDoneAt,
          doneShown: show.has('behind'),
          aheadShown: show.has('ahead'),
          ...(show.has('others') && others.length > 0 ? { fadedLines: fadedLinesOf(others) } : {}),
          ...(show.has('rapids') ? {} : { hiddenGroups: ['nonCutting'] }),
        }
      : {
          lines: toolpaths.length === 0 ? null : linesOf(toolpaths),
          done: 0,
          ...(outdated.some(Boolean) ? { outdated } : {}),
          ...(focused.length === 0 ? {} : { focused }),
          ...(owners.length === 0
            ? {}
            : { onToolpathClick: (i: number) => pickToolpath(owners[i]) }),
        }
    return {
      ...toolpathView,
      tool: shownTool,
      ...(shownTool === null || simToolShape === undefined ? {} : { toolShape: simToolShape }),
      ...(simView && !show.has('projection') ? { toolProjection: false } : {}),
      ...(simView ? { simPart: show.has('part') ? 'ghost' : 'hidden' } : {}),
      ...placement,
      ...(zRef === undefined ? {} : { zRef }),
      ...(alignment.length === 0 ? {} : { alignment }),
      ...(targets.length === 0 ? {} : { alignmentTargets: targets }),
      ...(flipAxes.length === 0 ? {} : { flipAxes }),
      ...(aids === undefined ? {} : { aids }),
      ...(workholding === undefined || !holdingShown ? {} : { workholding }),
      ...(rest === undefined ? {} : { rest: { patch: rest.patch, level: rest.level } }),
      ...(ghost === undefined ? {} : { holder: ghost }),
      ...(simHolderGhost === undefined ? {} : { holder: simHolderGhost }),
      ...(fixture === undefined || !holdingShown ? {} : { fixture }),
      // DF306: a tilted setup is shown as it lies on its fixture (the scene in its WCS); DF560:
      // so is a bottom, side or turned setup, with its chip
      ...(posed === undefined ? {} : { pose: posed.pose, poseLabel: posed.label }),
      // U9: the Simulation's panel and bar replace the legend (the bar covered it)
      ...(simView ? { noLegend: true as const } : {}),
      ...(!stockShown
        ? {}
        : simMesh !== undefined
          ? { inProcessStock: { mesh: simMesh, operations: 1, solid: true } }
          : {}),
      ...(stockShown ? simLayer : {}),
      ...(simMarks === undefined || simMarks.length === 0
        ? {}
        : { simFindings: { points: simMarks } }),
      ...(decor.length === 0 ? {} : { decor }),
      ...(laser.length === 0 ? {} : { laserMarks: laser }),
    }
  }, [
    linesOf,
    fadedLinesOf,
    fixture,
    posed,
    decor,
    laser,
    simMarks,
    floors,
    simMesh,
    simLayer,
    simView,
    drawingCovers,
    simTool,
    simBare,
    simToolShape,
    simUnitTool,
    simScope,
    simScopeOps,
    simDoneAt,
    show,
    placementPreview,
    bedPicks,
    bedHolePick,
    planStore,
    preview,
    units,
    data,
    plan,
    setup,
    doc,
    zRef,
    info,
    alignment,
    targets,
    flipAxes,
    aids,
    openItem,
    selected,
    holding,
    heldClamp,
    clamps,
    showCut,
    pickToolpath,
    region2d,
  ])
}
