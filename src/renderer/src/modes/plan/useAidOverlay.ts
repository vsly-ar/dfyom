// DF83: the plan scene's alignment aids of the window's setup as drag handles (`RunScene.aids`,
// setup frame → WCS: less the zero). aid-drag.ts snaps a dragged aid (registration holes onto the
// flip axes); a drop commits one `plan.aid.set` and is held until the plan re-reads it; a click
// selects the aid. Doc: docs/modes/alignment.md#alignment-aids
import { useEffect, useMemo, useState } from 'react'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { lengthSource } from '../../messages/dfm'
import { planMessages } from '../../messages/plan'
import type { AidOverlay } from '../../viewport'
import { isLaserMark, markDiameter, setupXY, stockSizeOf } from '../../../../core/plan/aids'
import { laserStrokes } from '../../../../core/plan/laser-marks'
import { loadPlanDTO } from '../../../../core/plan/plan'
import { aidAnchor, movedAidArgs, snapAid } from './aid-drag'
import { allows, setupZeroOf } from './model'
import type { SetupAlignmentView } from './plan-store'
import { usePlanSelection } from './usePlan'
import { samePoint, type PlanCall, type ScenePoint } from './useScenePlan'

/** A dragged or dropped aid (setup frame), with its distance off the flip axis (holes). */
interface HeldAid {
  readonly id: string
  readonly at: ScenePoint
  readonly dragging: boolean
  readonly offAxis?: number | undefined
}

type WitnessMark = Extract<
  NonNullable<SetupDTO['operations'][number]['aid']>,
  { kind: 'witnessMark' }
>

/** The mark moved by `d` (setup frame), as it is dragged. */
function movedAid(aid: WitnessMark, d: ScenePoint): WitnessMark {
  const by = (p: ScenePoint): [number, number] => [p[0] + d[0], p[1] + d[1]]
  return 'at' in aid ? { ...aid, at: by(aid.at) } : { ...aid, from: by(aid.from), to: by(aid.to) }
}

export function useAidOverlay({
  plan,
  setup,
  info,
  selected,
  units,
  call,
}: {
  plan: PlanDTO | undefined
  setup: SetupDTO | undefined
  /** The setup's zero and flip axes (`data.alignment`). */
  info: SetupAlignmentView | undefined
  selected: string | null
  units: UnitSystem
  call: PlanCall
}): AidOverlay | undefined {
  const [heldAid, setHeldAid] = useState<HeldAid | null>(null)
  const [, selectPlan] = usePlanSelection()
  const aidOps = useMemo(
    () => (setup?.operations ?? []).filter((o) => o.aid !== undefined),
    [setup],
  )
  useEffect(() => {
    if (heldAid === null || heldAid.dragging) return
    const op = aidOps.find((o) => o.id === heldAid.id)
    if (op === undefined || samePoint(aidAnchor(op.aid!), heldAid.at)) setHeldAid(null)
  }, [heldAid, aidOps])
  // DF234 LZ4: the stock's up face, which the laser's strokes end at
  const size = useMemo(() => {
    if (plan === undefined || setup === undefined || !aidOps.some(isLaserMark)) return undefined
    const loaded = loadPlanDTO(plan, units, 'plan.scene.laserMarks')
    return loaded.isErr() ? undefined : setupXY(setup, stockSizeOf(loaded.unwrap()))
  }, [plan, setup, aidOps, units])
  return useMemo((): AidOverlay | undefined => {
    if (plan === undefined || setup === undefined || aidOps.length === 0) return undefined
    const zero = setupZeroOf(setup, info)
    const axes = info?.flipAxes ?? []
    const wcs = (p: ScenePoint): ScenePoint => [p[0] - zero[0], p[1] - zero[1]]
    const m = planMessages.aid
    return {
      draggable: allows(plan, 'plan.operation.update'),
      handles: aidOps.map((op) => {
        const aid = op.aid!
        const mine = heldAid?.id === op.id ? heldAid : undefined
        const anchor = mine?.at ?? aidAnchor(aid)
        const shift: ScenePoint = [anchor[0] - aidAnchor(aid)[0], anchor[1] - aidAnchor(aid)[1]]
        const line = aid.kind === 'witnessMark' && 'from' in aid
        const off =
          mine?.offAxis ??
          (aid.kind === 'registrationHole' && axes.length > 0
            ? snapAid(aid, anchor, axes).offAxis
            : undefined)
        return {
          id: op.id,
          kind: aid.kind === 'registrationHole' ? 'hole' : line ? 'line' : 'spot',
          at: wcs(anchor),
          ...(line ? { to: wcs([aid.to[0] + shift[0], aid.to[1] + shift[1]]) } : {}),
          radius: (aid.kind === 'registrationHole' ? aid.diameter : markDiameter(aid)) / 2,
          caption: m.dragCaption(
            aid.name,
            lengthSource(anchor[0], units),
            lengthSource(anchor[1], units),
            off === undefined
              ? undefined
              : off < 0.05
                ? m.onAxis
                : m.offAxis(lengthSource(off, units)),
          ),
          selected: op.id === selected,
          dragging: mine?.dragging ?? false,
          ...(size === undefined || aid.kind !== 'witnessMark' || !isLaserMark(op)
            ? {}
            : {
                strokes: laserStrokes(movedAid(aid, shift), size).map(
                  ([a, b]) => [wcs(a), wcs(b)] as const,
                ),
              }),
        }
      }),
      onSelect: (id) => selectPlan(id),
      onDrag(phase, id, point) {
        const op = aidOps.find((o) => o.id === id)
        if (op === undefined) return
        const aid = op.aid!
        if (phase === 'cancel') return setHeldAid(null)
        // back to the setup frame (the inspector's positions)
        const p: ScenePoint = [point[0] + zero[0], point[1] + zero[1]]
        if (phase === 'start') return setHeldAid({ id, at: aidAnchor(aid), dragging: true })
        const snapped = snapAid(aid, p, axes)
        if (phase === 'move')
          return setHeldAid({ id, at: snapped.at, dragging: true, offAxis: snapped.offAxis })
        if (samePoint(snapped.at, aidAnchor(aid))) return setHeldAid(null)
        setHeldAid({ id, at: snapped.at, dragging: false, offAxis: snapped.offAxis })
        void call('plan.aid.set', {
          planId: plan.id,
          planOperationId: id,
          aid: movedAidArgs(aid, snapped.at),
        }).then((r) => {
          if (!r.ok) setHeldAid(null)
        })
      },
    }
  }, [plan, setup, aidOps, info, heldAid, selected, units, size, call, selectPlan])
}
