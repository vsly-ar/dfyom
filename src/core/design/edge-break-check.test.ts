// DF1670, DF1671: every chamfer is checked against its own outline, not against the runs its bevel
// and its toolpath are made from: those were wrong together, and nothing said so.
// Spec: docs/architecture/geometry.md#the-check-of-an-edge-break
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { EdgeBreakResult } from '../geometry/edge-break-bevels'
import { edgeBreakCheck } from '../geometry/edge-break-check'
import { evaluatePart, type PartEvaluation } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import type { PartGeometryInput } from '../geometry/model'
import type { SolidKernel } from '../geometry/solid-port'
import { surfaceParts } from '../geometry/surface-shape'
import { chamfer, part, pocket, rect, region2d } from './edge-break.fixture'

let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

const evaluate = (input: PartGeometryInput): PartEvaluation =>
  expectOk(kernel.withSolids((s) => evaluatePart(input, s, undefined, region2d)))

/** The check with other runs or another mesh than the part's own. */
function checked(
  input: PartGeometryInput,
  e: PartEvaluation,
  results: readonly EdgeBreakResult[] = e.breaks,
  mesh: PartEvaluation = e,
) {
  const before = (input.edgeBreaks ?? []).map(
    (g) => e.edges.find((x) => x.operations.includes(g[0]!.operation)) ?? { runs: null },
  )
  return edgeBreakCheck({ input, before, results, part: mesh }).map((w) => ({
    code: w.code,
    ...w.params,
  }))
}

/** What was picked before DF1671: only the runs named after the chamfer's own operation. */
const named = (e: PartEvaluation, owner: string): EdgeBreakResult[] =>
  e.breaks.map((r) => ({
    ...r,
    runs: (r.runs ?? []).filter((x) => surfaceParts(x.wall).owner === owner),
  }))

describe('an edge on the outline that the toolpath does not follow', () => {
  const shape = rect(50, 30, 40, 20)

  it('a roughing and a finishing pocket on one outline: the old pick is found, with its length', async () => {
    const input = await part(pocket(3, shape), pocket(5, shape), chamfer('pocket1'))
    const e = evaluate(input)
    expect(checked(input, e)).toEqual([])
    // the solid names one side after one pocket, three after the other
    const sharp = ['pocket1', 'pocket2'].flatMap((owner) => {
      const found = checked(input, e, named(e, owner)) as unknown as { sharp: number }[]
      expect(found).toMatchObject([{ code: 'dfm.edgeBreakLeft', of: 120 }])
      return found.map((f) => f.sharp)
    })
    expect(sharp.sort((a, b) => a - b)).toEqual([20, 100])
  })

  it('a slot in the corner of a pocket: only the stretches of the other name', async () => {
    const input = await part(
      pocket(3, rect(50, 30, 40, 20)),
      pocket(5, rect(35, 25, 10, 10)),
      chamfer('pocket1'),
    )
    const e = evaluate(input)
    expect(checked(input, e)).toEqual([])
    const old = named(e, 'pocket1')
    const covered = old[0]!.runs!.reduce((n, r) => n + r.length, 0)
    expect(covered).toBeLessThan(119)
    const [found, ...more] = checked(input, e, old)
    expect(more).toEqual([])
    expect(found).toMatchObject({ code: 'dfm.edgeBreakLeft', of: 120 })
    expect((found as unknown as { sharp: number }).sharp).toBeCloseTo(120 - covered, 0)
  })

  it('one side forgotten is found, without any other operation', async () => {
    const input = await part(pocket(3, shape), chamfer('pocket1'))
    const e = evaluate(input)
    const [r] = e.breaks
    expect(checked(input, e, [{ ...r!, runs: r!.runs!.slice(1) }])).toMatchObject([
      { code: 'dfm.edgeBreakLeft', sharp: r!.runs![0]!.length, of: 120 },
    ])
  })

  it('no finding where the outline has no edge: an opening, a deeper cut across, sides left out', async () => {
    for (const features of [
      [pocket(3, shape), pocket(5, rect(75, 30, 20, 10)), chamfer('pocket1')],
      [pocket(3, shape), chamfer('pocket1', { sides: [0, 2] })],
      [pocket(2, rect(50, 30, 80, 50)), pocket(5, shape), chamfer('pocket2')],
    ]) {
      const input = await part(...(features as [string, object][]))
      expect(checked(input, evaluate(input))).toEqual([])
    }
  })
})

describe('a bevel that goes into the part', () => {
  const shape = rect(50, 30, 40, 20)
  const at = (width: string, ...before: [string, object][]) =>
    part(...before, pocket(3, shape), chamfer(`pocket${before.length + 1}`, {}, width))

  it('deeper than below its edge: by how much, and where', async () => {
    const input = await at('0.5')
    const e = evaluate(input)
    // the part as a wrong height makes it: the bevel 0.3 mm lower than the operation says
    const deep = evaluate(await at('0.8'))
    expect(checked(input, e)).toEqual([])
    expect(checked(input, e, e.breaks, deep)).toMatchObject([
      { code: 'dfm.edgeBreakInto', by: 0.3 },
    ])
  })

  it('away from its edge', async () => {
    const input = await part(pocket(3, shape), pocket(3, rect(15, 30, 10, 10)), chamfer('pocket1'))
    const other = await part(pocket(3, shape), pocket(3, rect(15, 30, 10, 10)), chamfer('pocket2'))
    const e = evaluate(input)
    expect(checked(input, e, e.breaks, evaluate(other))).toMatchObject([
      { code: 'dfm.edgeBreakInto', by: 0 },
    ])
  })
})
