// @module-tag heavy
// Hardening DF691 (docs/modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691):
// the operations whose start height and levels come from the truth itself (a tilted setup, SM-10h;
// a pocket with a sloped floor, DF280), when the operation before them was not cut: no cutting
// move takes more than its stepdown of the stock as it stands.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { Vec3 } from '../toolpath/model'
import { createToolpathCache } from '../toolpath/cache'
import { planOperationInputs, type PlanOperationInput } from '../plan/inputs'
import { sloped } from '../plan/passes/slope.fixture'
import { TILTED_STOCK, tiltedPlan } from '../plan/tilted.fixture'
import type { ProjectDoc } from '../project/document'
import { loadPlan } from '../plan/plan'
import { machiningSections } from '../plan/passes/sections'
import { exportPlan, type PlanExportOptions } from './plan-export'
import { Stock } from './standing-stock.testing'

const region2d = nodeRegion2d()

function of(doc: ProjectDoc, planId: string) {
  const services = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  return {
    inputs: expectOk(planOperationInputs(doc, planId, undefined, region2d)),
    exported: (opts: PlanExportOptions) => exportPlan(doc, planId, services as never, opts),
    lines: async (opts: PlanExportOptions) =>
      expectOk(await exportPlan(doc, planId, services as never, opts)).lines,
  }
}

const stepdown = (i: PlanOperationInput) => i.feeds.fields.stepdown.mapOr(0, (f) => f.value)
const proven = (...ids: string[]) => ({ proven: new Set(ids) })

/** The top of the whole stock box over (x, y) of a tilted setup's frame (−50: none). */
function boxTop(input: PlanOperationInput): (x: number, y: number) => number {
  const f = input.setup.tilt!.frame
  const size = [TILTED_STOCK.length, TILTED_STOCK.width, TILTED_STOCK.thickness]
  const origin: Vec3 = [f.origin[0], f.origin[1], f.origin[2] + TILTED_STOCK.thickness]
  return (x, y) => {
    let lo = -Infinity
    let hi = Infinity
    for (const k of [0, 1, 2] as const) {
      const p = origin[k] + x * f.u[k] + y * f.v[k]
      if (Math.abs(f.n[k]) < 1e-9) {
        if (p < 0 || p > size[k]!) return -50
        continue
      }
      const ends = [-p / f.n[k], (size[k]! - p) / f.n[k]]
      lo = Math.max(lo, Math.min(...ends))
      hi = Math.min(hi, Math.max(...ends))
    }
    return lo < hi ? hi : -50
  }
}

describe('levels from the truth, past an operation that was not cut (DF691)', () => {
  it('a tilted setup starts at the stock, not at the floor of the pocket before it', async () => {
    const t = await tiltedPlan({ cover: true })
    const p = of(t.d.doc, t.planId)
    const op = p.inputs.find((i) => i.setup.tilt !== undefined)!
    const before = p.inputs.filter((i) => i.setup.id !== op.setup.id).map((i) => i.planOperationId)
    const radius = op.tool.diameter.canonical / 2
    const walk = (lines: readonly string[]) => {
      const s = new Stock([100, 60], boxTop(op))
      const hits = s.run(lines, radius)
      return { deepest: s.deepest, hits }
    }
    const setupId = op.setup.id
    const planned = walk(await p.lines({ setupId, earlier: proven(...before) }))
    expect(planned.deepest).toBeGreaterThan(stepdown(op) + 1)
    const now = walk(await p.lines({ setupId, earlier: proven() }))
    expect(now.deepest).toBeLessThan(stepdown(op) + 0.1)
    expect(now.hits).toEqual([])
  })

  it('a pocket with a sloped floor clears the levels the pocket before it did not', async () => {
    const { s, planId } = await sloped([
      { center: ['40', '25'], length: '60', width: '40', depth: '6' },
      { center: ['40', '25'], length: '40', width: '24', depth: '8', angle: '10°' },
    ])
    const p = of(s.d.doc, planId)
    const at = p.inputs.findIndex((i) =>
      i.operations.some((o) => 'slope' in o && o.slope !== undefined),
    )
    const op = p.inputs[at]!
    const before = p.inputs.slice(0, at).map((i) => i.planOperationId)
    expect(before.length).toBeGreaterThan(0)
    const walk = (lines: readonly string[]) => {
      const stock = new Stock([80, 50])
      const hits = stock.run(lines, op.tool.diameter.canonical / 2)
      return { deepest: stock.deepest, hits }
    }
    const resumeFrom = op.planOperationId
    const planned = walk(await p.lines({ resumeFrom, earlier: proven(...before) }))
    expect(planned.deepest).toBeGreaterThan(stepdown(op) + 1)
    const now = walk(await p.lines({ resumeFrom, earlier: proven() }))
    expect(now.deepest).toBeLessThan(stepdown(op) + 0.1)
    expect(now.hits).toEqual([])
    // DF1186: the finish is told apart from its pocket by its pass
    const comments = (await p.lines({})).filter((l) => /^\(Pocket 2/.test(l))
    expect(comments).toContainEqual(expect.stringMatching(/Slope finish\)$/))
    expect(comments.length).toBeGreaterThan(1)
  })
})

describe('a pocket whose passes are apart in the program (DF1225)', () => {
  /** A sloped pocket and one beside it (or `nested`: in it), their passes in the order given. */
  const apart = async (order: readonly string[], nested = false) => {
    const { s, planId } = await sloped([
      { center: ['25', '25'], length: '36', width: '36', depth: '6', angle: '6°' },
      nested
        ? { center: ['25', '25'], length: '24', width: '24', depth: '9' }
        : { center: ['64', '25'], length: '20', width: '30', depth: '5' },
    ])
    const setup = s.plan(planId).setups[0]!
    const [one, two] = setup.operations.map((o) => o.id)
    const passOrder = order.map((x) => x.replace(/^1/, one!).replace(/^2/, two!))
    await s.run('plan.setup.update', { planId, setupId: setup.id, passOrder })
    expect(s.plan(planId).setups[0]!.passes.map((p) => p.id)).toEqual(passOrder)
    const sections = machiningSections(expectOk(loadPlan(s.d.doc, planId, 'test')).setups[0]!)
    const last = new Map(sections.map((x, i) => [x.planOperationId, i]))
    /** What a run that stopped in section `k` has proven: the passes and operations before it. */
    const before = (k: number) =>
      sections
        .slice(0, k)
        .flatMap((x) => [
          ...x.passes.map((p) => p.id),
          ...(last.get(x.planOperationId)! < k ? [x.planOperationId] : []),
        ])
    return { p: of(s.d.doc, planId), sections, before }
  }
  const ORDERS = [
    // the other pocket between its roughing and its finish
    ['1.clear', '2.clear', '2.walls', '1.walls', '1.slope'],
    // the other pocket's walls after the slope finish
    ['2.clear', '1.clear', '1.walls', '1.slope', '2.walls'],
  ]

  it.each(ORDERS.map((o) => [o]))('%j: a start at a line of every pass', async (order) => {
    const { p, sections, before } = await apart(order)
    const e = expectOk(await p.exported({ earlier: proven() }))
    expect(e.operationLines.map((o) => o.planOperationId)).toEqual(
      sections.map((x) => x.planOperationId),
    )
    e.operationLines.forEach(({ fromLine }, k) => {
      const at = (cuts: object) =>
        e.startAtLine(fromLine + 25, undefined, true, { ...proven(), ...cuts })
      // stopped there, all before it done; or the operator says so
      expectOk(at(proven(...before(k))))
      expectOk(at({ all: true }))
      // nothing before the first; the others count on cuts nobody knows of
      if (k === 0) expectOk(at({}))
      else expect(at({}).isErr()).toBe(true)
    })
  })

  it('the program keeps its lines after a stop, whatever the record proves by then', async () => {
    const { p, sections, before } = await apart(
      ['1.clear', '2.clear', '2.walls', '1.walls', '1.slope'],
      true,
    )
    const { lines } = expectOk(await p.exported({ earlier: proven() }))
    const later = expectOk(await p.exported({ earlier: proven(...before(sections.length)) }))
    expect(later.lines).toEqual(lines)
  })
})
