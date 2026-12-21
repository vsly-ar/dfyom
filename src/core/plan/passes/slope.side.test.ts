// @module-tag heavy
// SE-c: a sloped pocket's levels open at the stock's edge and too narrow for adaptive clearing are
// cut by side passes, the walls' ring after them. Proven on a height field over the complete
// operation, against the same operation generated without them (`tiled`): nothing stands that was
// cut before, the slope keeps its leave, no rapid meets or passes beside the stock. Levels side
// passes are not for stay byte-equal.
// One file of the slope*.test.ts family; the plan, the height field and the tools: slope.fixture.ts.
// Spec: docs/plans/proposal-side-entry.md#se-c-implementation-notes
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { loadProjectFilesReset } from '../../project/layout'
import { toGeneratorInputs } from '../../toolpath/inputs'
import type { Toolpath } from '../../toolpath/model'
import { toolpathOverreach } from '../../toolpath/overreach'
import type { RegionPocketInput } from '../../toolpath/region-pocket'
import { generateRequest, GeneratorRequestSchema } from '../../toolpath/request'
import { rapidsBesideStock } from '../../toolpath/testing/beside-stock-oracle'
import { planOperationInputs } from '../inputs'
import { slopeTruth } from '../tilt-truth'
import type { UpstreamEntry } from '../truth-before'
import { Field, port, sloped } from './slope.fixture'

const OLD = { tiled: true }

/** The largest height `a` stands above `b` (mm). */
const higher = (a: Field, b: Field): number =>
  a.z.reduce((most, z, i) => Math.max(most, z - b.z[i]!), 0)

const sidesOf = (request: unknown): RegionPocketInput[] =>
  (request as { inputs: RegionPocketInput[] }).inputs.filter((i) => i.operation.side !== undefined)

type Pockets = Parameters<typeof sloped>[0]

async function pocket(pockets: Pockets, clearing: 'adaptive' | 'offset') {
  const x = await sloped(pockets)
  if (clearing === 'adaptive')
    await x.update(x.ops()[0]!.id, { passes: [{ type: 'clear', params: { clearing } }] })
  return x
}

describe('a narrow sloped strip open at the stock edge (SE-c)', () => {
  it.each([false, true])(
    'cut from the side, its walls after: nothing stands that was cut before (truth %s)',
    async (truth) => {
      // 40 × 10 at the back edge, 1 deep at v = 40, 45° falling to the open side
      const { chain } = await pocket(
        [{ center: ['40', '45'], length: '40', width: '10', depth: '1', angle: '45°' }],
        'adaptive',
      )
      const now = chain(truth)[0]!
      const old = chain(truth, OLD)[0]!
      expect(sidesOf(now.request)).toHaveLength(1)
      expect(sidesOf(old.request)).toHaveLength(0)
      const [a, b] = [new Field(0.1, [80, 50]), new Field(0.1, [80, 50])]
      expect(a.sweep(now.tp, now.cutter)).toBeLessThanOrEqual(1e-6)
      b.sweep(old.tp, old.cutter)
      expect(higher(a, b)).toBeLessThanOrEqual(0.01)
      expect(rapidsBesideStock(now.tp, now.cutter.diameter / 2, [80, 50])).toEqual([])
      // never into the slope (no slope pass: no leave)
      let lowest = Infinity
      for (let u = 20.05; u < 60; u += 0.1)
        for (let v = 40.05; v < 50; v += 0.1) lowest = Math.min(lowest, a.at(u, v) + 1 + (v - 40))
      expect(lowest).toBeGreaterThanOrEqual(-0.02)
      // walls included, and every return over the retract height (112 s before, 93 s now)
      expect(now.tp.stats.estimatedSeconds).toBeLessThan(0.85 * old.tp.stats.estimatedSeconds)
    },
    120_000,
  )

  it.each([
    ['closed', 'adaptive', ['40', '25'], '40', '20', '30°'],
    ['closed', 'offset', ['40', '25'], '40', '20', '30°'],
    ['open, offset rings', 'offset', ['40', '45'], '40', '10', '45°'],
    ['open, wide enough for adaptive', 'adaptive', ['40', '35'], '60', '30', '20°'],
  ] as const)(
    '%s (%s): byte-equal to before',
    async (_name, clearing, center, length, width, angle) => {
      const { chain } = await pocket(
        [{ center: [center[0], center[1]], length, width, depth: '1', angle }],
        clearing,
      )
      const [now, old] = [chain(true)[0]!, chain(true, OLD)[0]!]
      expect(JSON.stringify(now.request)).toBe(JSON.stringify(old.request))
      expect(now.tp).toEqual(old.tp)
    },
    120_000,
  )
})

// the user's part (`e2e/fixtures/clamp-40.dfyom`): Facing 1, then Pocket 1 down its 45° slope
const FIXTURE = new URL('../../../../e2e/fixtures/clamp-40.dfyom', import.meta.url)
const POCKET_1 = 'planOp-071645a4-5863-457d-bbf7-b5b3b6ca5644'

/** Pocket 1 after the operations before it, as Plan generates them. */
function clamp(change: object) {
  const proc = (
    globalThis as unknown as {
      process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL): Uint8Array } }
    }
  ).process
  const z = unzipSync(proc.getBuiltinModule('node:fs').readFileSync(FIXTURE))
  const files = new Map(
    Object.entries(z)
      .filter(([n]) => n !== 'manifest.json')
      .map(([n, b]) => [n, strFromU8(b)]),
  )
  const { doc } = expectOk(loadProjectFilesReset(files))
  const all = expectOk(planOperationInputs(doc, Object.keys(doc.plans)[0]!, undefined, port))
  const at = all.findIndex((i) => i.planOperationId === POCKET_1)
  const before = all.slice(0, at)
  const done: UpstreamEntry[] = before.map((input) => ({
    input,
    toolpath: expectOk(
      generateRequest(expectOk(toGeneratorInputs(input, port)), undefined, () => Ok(port)),
    ),
  }))
  const first = expectOk(toGeneratorInputs(all[at]!, port)) as unknown as {
    inputs: RegionPocketInput[]
  }
  const { stock, tool } = first.inputs[0]!
  const truth = slopeTruth(all[at]!.setup, stock, done)
  if (truth === undefined) throw new Error('no truth before Pocket 1')
  const request = expectOk(toGeneratorInputs({ ...all[at]!, slopeTruth: truth, ...change }, port))
  const tp: Toolpath = expectOk(generateRequest(request, undefined, () => Ok(port)))
  const field = new Field(0.1, [stock.length, stock.width])
  for (const d of done) {
    const r = expectOk(toGeneratorInputs(d.input, port)) as unknown as {
      inputs: RegionPocketInput[]
    }
    field.sweep(d.toolpath, r.inputs[0]!.tool)
  }
  const worst = field.sweep(tp, tool)
  return { request, tp, tool, stock, field, worst }
}

describe('the 40_clamp’s slope (SE-c)', () => {
  it('every level enters from the front; nothing stands that was cut before; walls included, sooner', () => {
    const now = clamp({})
    const old = clamp(OLD)
    const sides = sidesOf(now.request)
    const levels = new Set(
      (now.request as unknown as { inputs: RegionPocketInput[] }).inputs.map(
        (i) => i.operation.depth,
      ),
    )
    expect(sides).toHaveLength(levels.size)
    // no level fell back to the rings: each has its side passes, with the engagement measured
    expect(now.tp.passes.filter((p) => p.engagement !== undefined)).toHaveLength(sides.length)
    // no ramp or helix at roughing depth in the metal
    const ramps = (t: Toolpath) =>
      t.passes.filter(
        (p) => p.kind === 'rough' && p.moves.some((m) => m.kind !== 'drill' && m.role === 'ramp'),
      ).length
    expect(ramps(now.tp)).toBe(0)
    expect(ramps(old.tp)).toBeGreaterThan(0)
    expect(now.worst).toBeLessThanOrEqual(1e-6)
    expect(
      rapidsBesideStock(now.tp, now.tool.diameter / 2, [now.stock.length, now.stock.width]),
    ).toEqual([])
    expect(higher(now.field, old.field)).toBeLessThanOrEqual(0.01)
    // the same slope left for its finish, closed walls untouched: no deeper than before either
    expect(higher(old.field, now.field)).toBeLessThanOrEqual(0.3)
    // 349 s against 463 s (746 s before DF1070 cut the tiles' narrow pieces at the offset rating)
    expect(now.tp.stats.estimatedSeconds).toBeLessThan(old.tp.stats.estimatedSeconds - 100)
    // the returns in front count in the reach the header and Plan show
    const reach = (c: typeof now) =>
      toolpathOverreach(c.tp, c.tool.diameter, [c.stock.length, c.stock.width]).yMin
    expect(reach(now)).toBeGreaterThan(reach(old))
    const lowest = Math.min(
      ...now.tp.passes.flatMap((p) =>
        p.moves.flatMap((m) => (m.kind === 'drill' || m.to[2] >= 0 ? [] : [m.to[1]])),
      ),
    )
    expect(reach(now)).toBeGreaterThanOrEqual(-lowest + now.tool.diameter / 2 - 1e-6)
  }, 300_000)

  it('a clamp modelled in front blocks the side: the levels are still cut', () => {
    // a bar along the whole front edge, 3 mm off it
    const bar = {
      itemId: 'bar',
      zMax: 5,
      footprint: {
        kind: 'polygon' as const,
        points: [
          [-20, -20],
          [145, -20],
          [145, -3],
          [-20, -3],
        ] as [number, number][],
      },
    }
    const keepOut = { zones: [bar], margin: 1 }
    const now = clamp({ keepOut })
    const old = clamp({ keepOut, ...OLD })
    const R = now.tool.diameter / 2
    for (const p of now.tp.passes.filter((x) => x.engagement !== undefined))
      for (const m of p.moves)
        if (m.kind !== 'drill' && m.to[2] < 6) expect(m.to[1] - R).toBeGreaterThanOrEqual(-2 - 1e-6)
    expect(higher(now.field, old.field)).toBeLessThanOrEqual(0.01)
    expect(now.worst).toBeLessThanOrEqual(1e-6)
  }, 300_000)

  it('the worker’s schema keeps what the side passes need', () => {
    const { request } = clamp({})
    const parsed = GeneratorRequestSchema.parse(JSON.parse(JSON.stringify(request)))
    expect(sidesOf(parsed).map((i) => i.operation.side)).toEqual(
      JSON.parse(JSON.stringify(sidesOf(request).map((i) => i.operation.side))),
    )
  }, 300_000)
})
