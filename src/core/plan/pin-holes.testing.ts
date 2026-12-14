// Test-only: how near each operation's cutter comes to a registration hole, read off the real
// toolpaths (an oracle that shares nothing with `pin-holes.ts`' regions). Not app code.
// Doc: docs/modes/alignment.md#holes-clear-of-the-cuts-df812
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import type { Region2dPort } from '../geometry/2d/port'
import type { Vec3 } from '../geometry/model'
import { toGeneratorInputs } from '../toolpath/inputs'
import { generateRequest } from '../toolpath/request'
import { aidOf, flipAxis, setupMap, stockSizeOf } from './aids'
import { setupZero } from './alignment'
import { planOperationInputs } from './inputs'
import { loadPlan } from './plan'
import type { PlanSetup } from './plan.fixture'
import { setupDirection } from './setups'
import { below, checkMoves, moveSegments } from './workholding/check'
import { checkOperations } from './workholding/findings'

export interface CutterGap {
  readonly hole: string
  readonly setup: string
  readonly planOperationId: string
  readonly kind: string
  /** The cutter's edge to the hole's centre where it is below the stock's top (mm). */
  readonly gap: number
  /** The lowest Z (0 = the setup's top) where it reaches the hole's disc, if it does. */
  readonly z: number | undefined
}

/** Every milled operation of the setups along the holes' axis against every registration hole. */
export function cutterGaps(s: PlanSetup, planId: string, port?: Region2dPort): CutterGap[] {
  const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
  const stock = stockSizeOf(plan)
  // the aids themselves are left out: their feeds may be open, and they are what is measured
  const milled = plan.setups.flatMap((u) => u.operations.filter((o) => aidOf(o) === undefined))
  const inputs = expectOk(
    planOperationInputs(
      s.d.doc,
      planId,
      milled.map((o) => o.id),
      port,
    ),
  )
  const out: CutterGap[] = []
  for (const setup of plan.setups) {
    const mine = inputs.filter((i) => i.setup.id === setup.id && i.aid === undefined)
    const ops = checkOperations(
      mine.map((input) => ({
        input,
        toolpath: expectOk(
          generateRequest(
            expectOk(toGeneratorInputs(input, port)),
            undefined,
            port && (() => Ok(port)),
          ),
        ),
      })),
      setupZero(plan, setup, port),
    )
    for (const from of plan.setups) {
      const along =
        setupDirection(from) === setupDirection(setup) || flipAxis(from, setup, stock) !== undefined
      if (!along) continue
      const map = setupMap(from, setup, stock)
      for (const h of from.operations) {
        const aid = aidOf(h)
        if (aid?.kind !== 'registrationHole') continue
        const c = map(aid.center)
        const r = aid.diameter / 2
        ops.forEach((op, k) => {
          // a V-bit as wide as it is at the stock's top, any other tool its Ø
          const tool = mine[k]!.tool
          const cone = tool.angle.mapOr(undefined, (q) => Math.tan((q.canonical * Math.PI) / 360))
          const reach = (low: number) =>
            tool.type === 'chamferMill' && cone !== undefined
              ? Math.min(op.tool.diameter / 2, tool.tipDiameterMm / 2 - low * cone)
              : op.tool.diameter / 2
          let gap = Infinity
          let z: number | undefined
          let at: Vec3 | undefined
          for (const m of checkMoves(op)) {
            if (at !== undefined)
              for (const seg of moveSegments(at, m)) {
                const low = below(seg, -1e-6)
                if (low === undefined) continue
                const d = pointSegment(c, low.a, low.b) - reach(Math.min(low.a[2], low.b[2]))
                gap = Math.min(gap, d)
                if (d < r) z = Math.min(z ?? 0, low.a[2], low.b[2])
              }
            at = m.to
          }
          const kind = mine[k]!.kind
          out.push({
            hole: h.id,
            setup: setup.name,
            planOperationId: op.planOperationId,
            kind,
            gap,
            z,
          })
        })
      }
    }
  }
  return out
}

function pointSegment(p: readonly number[], a: Vec3, b: Vec3): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const l2 = dx * dx + dy * dy
  const t =
    l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0]! - a[0]) * dx + (p[1]! - a[1]) * dy) / l2))
  return Math.hypot(p[0]! - a[0] - t * dx, p[1]! - a[1] - t * dy)
}
