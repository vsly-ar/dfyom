// @module-tag heavy
// SE-d: flat pockets open at the stock's edge are entered from there. Adaptive clearing too narrow
// for adaptive: side passes, as a sloped level's (SE-c); with room for it side passes at its load
// where they are shorter (DF1065); offset rings: each leaf entered by a
// straight at the level from past the edge (DF932). Proven on a height field against the same
// pocket generated as before (`tiled`): nothing stands that was cut before, nothing is cut that
// was not, no rapid meets or passes beside the stock, no entry comes down in the metal. Pockets
// it is not for stay byte-equal.
// Spec: docs/plans/proposal-side-entry.md#se-d-implementation-notes
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { CuttingParams, Toolpath, ToolpathTool } from '../toolpath/model'
import type { RegionPocketInput } from '../toolpath/region-pocket'
import { generateRequest, GeneratorRequestSchema, type GeneratorRequest } from '../toolpath/request'
import { rapidsBesideStock } from '../toolpath/testing/beside-stock-oracle'
import {
  engagementAngle,
  measureEngagement,
  rasterMaterial,
  summarise,
} from '../toolpath/testing/engagement'
import { planOperationInputs } from './inputs'
import { Field, port } from './passes/slope.fixture'
import { opsOf, planSetup } from './plan.fixture'

/** The 40_clamp's Ø 6.22 one-flute in 6063 (its Pocket 1's adaptive values, its pocket's rings). */
const ADAPTIVE: CuttingParams = {
  spindleSpeed: 15598.2,
  feedRate: 876.83,
  plungeRate: 106.12,
  stepdown: 2.13,
  stepover: 0.38875,
  finishFeedRate: 181.51,
  adaptive: {
    slotFeedRate: 424.49,
    slotPlungeRate: 106.12,
    slotStepdown: 0.1866,
    slotStepover: 1.555,
    maxFeed: 3000,
  },
}
const OFFSET: CuttingParams = {
  spindleSpeed: 15598.2,
  feedRate: 435.81,
  plungeRate: 108.95,
  stepdown: 0.3732,
  stepover: 2.488,
  finishFeedRate: 843.05,
}

type Clearing = 'adaptive' | 'offset'
const SIZE: [number, number] = [100, 60]

/** The pocket's plan input on the 100 × 60 test block (Ø 6 flat), its clearing set. */
async function pocketInput(shape: object, clearing: Clearing, frame?: [string, string]) {
  const s = await planSetup({ part: false })
  if (frame !== undefined)
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['60', '40'], at: frame },
    })
  await s.run('design.pocket.add', { partId: s.partId, shape, depth: '6' })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const pocket = opsOf(s.plan(planId)).find((x) => x.designOperationIds.includes('pocket1'))!
  await s.run('plan.operation.update', {
    planId,
    planOperationId: pocket.id,
    passes: [{ id: `${pocket.id}.clear`, params: { clearing } }],
  })
  return expectOk(planOperationInputs(s.d.doc, planId, [pocket.id], port))[0]!
}

type Made = {
  request: GeneratorRequest
  inputs: RegionPocketInput[]
  tp: Toolpath
  tool: ToolpathTool
}

/** The toolpath now, or as before SE-d (`old`), at the 40_clamp's values. */
function generate(
  input: Awaited<ReturnType<typeof pocketInput>>,
  clearing: Clearing,
  old: boolean,
  direction?: 'climb' | 'conventional',
) {
  const request = expectOk(toGeneratorInputs(old ? { ...input, tiled: true } : input, port))
  // a closed rectangle keeps the v0.1 generator (its inputs alike)
  const inputs = (request as { readonly inputs: readonly RegionPocketInput[] }).inputs.map((i) => ({
    ...i,
    cutting: clearing === 'adaptive' ? ADAPTIVE : OFFSET,
    ...(direction === undefined ? {} : { strategy: { ...i.strategy, direction } }),
  }))
  const tp = expectOk(
    generateRequest({ ...request, inputs } as GeneratorRequest, undefined, () => Ok(port)),
  )
  return { request, inputs, tp, tool: inputs[0]!.tool } satisfies Made
}

/** The largest height `a` stands above `b` (mm). */
const higher = (a: Field, b: Field): number =>
  a.z.reduce((most, z, i) => Math.max(most, z - b.z[i]!), 0)

/** The clearing's feeds down into the material: plunges and ramps whose tool meets the stock. */
function entriesInStock(tp: Toolpath, R: number): number {
  let n = 0
  for (const p of tp.passes.filter((x) => x.kind === 'rough'))
    for (const m of p.moves) {
      if (m.kind === 'drill' || m.kind === 'rapid') continue
      if (m.role !== 'plunge' && m.role !== 'ramp') continue
      const [x, y] = m.to
      // past a corner of the stock the disc clears it diagonally
      const out = Math.hypot(Math.max(-x, x - SIZE[0], 0), Math.max(-y, y - SIZE[1], 0))
      if (out < R - 1e-6) n++
    }
  return n
}

/** Both toolpaths on height fields, and the oracles every case holds. */
function compare(now: Made, old: Made) {
  const R = now.tool.diameter / 2
  const [a, b] = [new Field(0.1, SIZE), new Field(0.1, SIZE)]
  // no rapid meets the material
  expect(a.sweep(now.tp, now.tool)).toBeLessThanOrEqual(1e-6)
  b.sweep(old.tp, old.tool)
  // nothing stands that was cut before; nothing is cut that was not (the walls and floor alike)
  expect(higher(a, b)).toBeLessThanOrEqual(0.01)
  expect(higher(b, a)).toBeLessThanOrEqual(0.01)
  expect(rapidsBesideStock(now.tp, R, SIZE)).toEqual([])
  return { R }
}

const seconds = (m: Made) => m.tp.stats.estimatedSeconds

/** PF7's test pocket: 16 × 20 r 4 at the stock's left edge (a mouth with a channel behind it). */
const PF7 = { kind: 'rectangle', center: ['8', '20'], length: '16', width: '20', cornerRadius: '4' }
/** A strip 30 × 6 along the front edge (drawn 3 mm past it): open along its length. */
const STRIP = {
  kind: 'rectangle',
  center: ['40', '1.5'],
  length: '30',
  width: '9',
  cornerRadius: '3.5',
}
/** A slot 10 wide, 17 deep into the left edge: too narrow for adaptive, a channel. */
const SLOT = {
  kind: 'rectangle',
  center: ['7', '30'],
  length: '20',
  width: '10',
  cornerRadius: '4',
}
/** A rebate 60 × 9 along the front edge (drawn 3 mm past it). */
const REBATE = {
  kind: 'rectangle',
  center: ['50', '3'],
  length: '60',
  width: '12',
  cornerRadius: '3.5',
}
/** The stock's corner, 15 × 15. */
const CORNER = {
  kind: 'rectangle',
  center: ['6', '6'],
  length: '18',
  width: '18',
  cornerRadius: '3.5',
}
/** A step 12 deep along the whole front edge. */
const ACROSS = {
  kind: 'rectangle',
  center: ['50', '4.5'],
  length: '120',
  width: '15',
  cornerRadius: '3.5',
}
/** A closed pocket. */
const CLOSED = {
  kind: 'rectangle',
  center: ['50', '30'],
  length: '20',
  width: '16',
  cornerRadius: '4',
}

describe('a flat pocket open at the stock edge (SE-d)', () => {
  it('offset rings: each level enters from past the edge, nothing else changes', async () => {
    const input = await pocketInput(PF7, 'offset')
    const [now, old] = [generate(input, 'offset', false), generate(input, 'offset', true)]
    expect(now.inputs.map((i) => i.operation.fromEdge)).toEqual([true])
    const { R } = compare(now, old)
    // before: a helix, then ramps down inside, every level in the metal; now none
    expect(entriesInStock(old.tp, R)).toBeGreaterThan(10)
    expect(entriesInStock(now.tp, R)).toBe(0)
    // every level comes down past the edge, its disc in the air
    const downs = now.tp.passes
      .filter((p) => p.kind === 'rough')
      .flatMap((p) => p.moves)
      .flatMap((m) => (m.kind === 'line' && m.role === 'plunge' ? [m] : []))
    expect(downs.length).toBeGreaterThanOrEqual(16)
    for (const m of downs) expect(m.to[0] + R).toBeLessThan(0)
    // a retract per level instead of the ramp: within 6 % (planner model: 335 s → 353 s)
    expect(seconds(now)).toBeLessThan(1.06 * seconds(old))
  }, 120_000)

  it('adaptive, too narrow for it: side passes from the front, walls after', async () => {
    const input = await pocketInput(STRIP, 'adaptive')
    const [now, old] = [generate(input, 'adaptive', false), generate(input, 'adaptive', true)]
    const sides = now.inputs.filter((i) => i.operation.side !== undefined)
    expect(sides).toHaveLength(1)
    expect(now.inputs.filter((i) => i.operation.afterSide === true)).toHaveLength(1)
    const { R } = compare(now, old)
    expect(entriesInStock(now.tp, R)).toBe(0)
    // the side passes cut it: their engagement measured, no ring of the clearing
    expect(now.tp.passes.some((p) => p.engagement !== undefined)).toBe(true)
    // DF1090: with their corners at the load's force 258 s, adaptive alone 250 s here (without
    // acceleration); a strip twice as long 403 against 434 s with it, a shorter one 185 against 419
    expect(seconds(now)).toBeLessThan(1.1 * seconds(old))
  }, 120_000)

  it('adaptive, narrow with a channel the side passes cannot cut: as before, its rings from the edge', async () => {
    const input = await pocketInput(SLOT, 'adaptive')
    const [now, old] = [generate(input, 'adaptive', false), generate(input, 'adaptive', true)]
    expect(now.inputs.some((i) => i.operation.side !== undefined)).toBe(true)
    compare(now, old)
    // adaptive falls back to the rings as before (narrow); they are generated with their walls,
    // the walls' input left out: one finishing pass, as before
    expect(now.tp.adaptiveFallbacks).toEqual(old.tp.adaptiveFallbacks)
    const finishes = (t: Toolpath) => t.passes.filter((p) => p.kind === 'finish').length
    expect(finishes(now.tp)).toBe(finishes(old.tp))
    expect(entriesInStock(old.tp, now.tool.diameter / 2)).toBeGreaterThan(10)
    expect(entriesInStock(now.tp, now.tool.diameter / 2)).toBe(0)
  }, 120_000)

  // DF1065: with room for adaptive, side passes at its load, then adaptive in the corners they
  // leave, where that is shorter (planner model without acceleration here); else adaptive alone.
  // DF1091: adaptive runs the whole opening from the end its passes come from, so the rebate and
  // the corner stay with it (before, with side passes: 805 s and 365 s)
  it.each([
    ['a rebate, two inside corners: adaptive along it', REBATE, 1.001, 650],
    ['a corner: adaptive round it', CORNER, 1.001, 330],
    [
      'a step across the stock, nothing left for adaptive: side passes, sooner',
      ACROSS,
      0.9,
      Infinity,
    ],
  ] as const)(
    'adaptive with room, within its load: %s',
    async (_name, shape, share, most) => {
      const input = await pocketInput(shape, 'adaptive')
      const [now, old] = [generate(input, 'adaptive', false), generate(input, 'adaptive', true)]
      const { R } = compare(now, old)
      expect(entriesInStock(now.tp, R)).toBe(0)
      expect(now.tp.adaptiveFallbacks).toBeUndefined()
      expect(seconds(now)).toBeLessThan(share * seconds(old))
      expect(seconds(now)).toBeLessThan(most)
      // the load adaptive holds (AC1's proof): its passes within the limit + 4°, its loop's corners
      // (a share of a percent of the way) within 90°
      const limit = engagementAngle(ADAPTIVE.stepover, 2 * R)
      const bounds = { min: [0, 0] as const, max: SIZE }
      const e = measureEngagement(now.tp, rasterMaterial({ radius: R, bounds, cell: 0.05 }), {
        step: 0.1,
      })
      expect(e.rapidsInMaterial).toBe(0)
      const read = summarise(e, (m) => now.tp.passes[m.pass]!.kind === 'rough' && m.maxDeg > 2)
      expect(read.p99).toBeLessThanOrEqual(limit + 4)
      expect(read.max).toBeLessThanOrEqual(90)
      // the app's worker parses the request: the same toolpath through the schema (DF1080)
      const parsed = GeneratorRequestSchema.parse({ ...now.request, inputs: now.inputs })
      expect(parsed).toEqual({ ...now.request, inputs: now.inputs })
    },
    120_000,
  )

  // DF1091: the front left corner took about twice the other three's time and three times the moves
  it.each(['climb', 'conventional'] as const)(
    'adaptive in a corner of the stock (%s): the same at all four corners',
    async (direction) => {
      const times: number[] = []
      for (const [x, y] of [
        ['6', '6'],
        ['94', '6'],
        ['6', '54'],
        ['94', '54'],
      ]) {
        const input = await pocketInput({ ...CORNER, center: [x, y] }, 'adaptive')
        times.push(seconds(generate(input, 'adaptive', true, direction)))
      }
      expect(Math.max(...times)).toBeLessThan(1.08 * Math.min(...times))
    },
    120_000,
  )

  it('adaptive with room, a mouth the side passes would slot: adaptive from outside as before', async () => {
    const input = await pocketInput(PF7, 'adaptive')
    const [now, old] = [generate(input, 'adaptive', false), generate(input, 'adaptive', true)]
    expect(now.inputs.some((i) => i.operation.side !== undefined)).toBe(true)
    expect(now.inputs[0]!.operation.entryFrom).toEqual(old.inputs[0]!.operation.entryFrom)
    expect(now.tp).toEqual(old.tp)
  }, 120_000)

  // open into the waste at a part frame: SE-e (`open-waste.test.ts`)
  it.each([
    ['closed', 'offset', CLOSED, undefined],
    ['closed', 'adaptive', CLOSED, undefined],
  ] as const)(
    '%s (%s): byte-equal to before',
    async (_name, clearing, shape, frame) => {
      const input = await pocketInput(shape, clearing, frame as [string, string] | undefined)
      const [now, old] = [generate(input, clearing, false), generate(input, clearing, true)]
      expect(JSON.stringify(now.request)).toBe(JSON.stringify(old.request))
      expect(now.tp).toEqual(old.tp)
    },
    120_000,
  )
})
