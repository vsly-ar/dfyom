// DF166 (X1, the user's real cut): four Ø 5.5 through bolt holes in a 100 × 60 × 10.1 6061 plate,
// helically bored with the WEXME 1/8" 22 mm one-flute flat (Ø 3.1, stickout 32) on the user's
// "3020 Nova" (extrusion, 700 W, 6200–29 300 rpm, X/Y 3000 mm/min), auto mode. Rebuilt from a
// copy of the project the user ran (`plate-live-copy.dfyom`). Before DF166 the helix fed F372 at
// the tool centre: the edge at the wall cut 2.29 × the planned 0.0127 mm chip (0.029 mm, above
// the 1/8" band's 0.0254), and the user ran it at 60 % feed override.
// Spec: docs/research/2026-11-29-x1-small-tool-feeds.md, docs/architecture/feeds-speeds.md (F13)
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { feed, len, libraryInput, machineValues, num, rpm, watt } from '../library/library.fixture'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { Move } from '../toolpath/model'
import { generateRequest } from '../toolpath/request'
import { planOperationInputs } from './inputs'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()

const PLATE = {
  name: 'Plate',
  shape: 'block' as const,
  length: '100',
  width: '60',
  thickness: '10.1',
  material: { name: '6061-T6', class: 'aluminum' as const },
}

/** The user's tool copy (no presets: auto mode). */
const WEXME_18 = {
  name: 'WEXME 1/8" 22mm 1F',
  type: 'flatEndMill' as const,
  diameter: len('3.1'),
  shankDiameter: len('1/8"'),
  fluteLength: len('22'),
  overallLength: len('50'),
  maxStickout: len('32'),
  fluteCount: num('1'),
  toolMaterial: 'carbide' as const,
  presets: [],
}

/** The 1/8" aluminium chip-load band (DF131): [0.5 × 0.001", 0.001"] per tooth. */
const BAND_MAX = 0.0254

interface Explained {
  fields: Record<string, { value: number } | null>
  inputs: { engagement: { kind: string; ap?: number } }
  used: { Q: number; Pc: number }
  arc: { wallDiameter: number; factor: number; feedRate: number; edgeChip: number } | null
}

async function bores(stickout?: string) {
  const s = await planSetup({ part: false, services: { region2d }, stock: PLATE })
  const add = async (kind: string, values: object) =>
    ((await s.run(`library.${kind}.add`, { values: libraryInput(values) })) as { id: string }).id
  const toolId = await add('tool', WEXME_18)
  const { kind: _, ...m } = machineValues()
  const machineId = await add('machine', {
    ...m,
    name: '3020 Nova',
    maxFeedRate: { x: feed('3000'), y: feed('3000'), z: feed('1000') },
    spindle: {
      control: 'gcode',
      minSpeed: rpm('6200'),
      maxSpeed: rpm('29300'),
      power: watt('700'),
    },
    rigidity: 'extrusion',
  })
  await s.run('design.hole.add', {
    partId: s.partId,
    center: ['20', '17'],
    diameter: '5.5',
    fastener: null,
  })
  await s.run('design.operation.tool.set', {
    partId: s.partId,
    operationId: 'hole1_drill',
    tool: { kind: 'specific', toolLibraryItemId: toolId },
  })
  await s.run('design.clones.add', {
    partId: s.partId,
    source: { featureId: 'hole1' },
    rows: [{ kind: 'offset', count: 3, du: '20', dv: '0' }],
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: machineId })
  const op = s.plan(planId).setups[0]!.operations.find((o) => o.designOperationIds.length === 4)!
  if (stickout !== undefined)
    await s.run('plan.operation.update', { planId, planOperationId: op.id, stickout })
  const explained = s.query('plan.operation.feeds.get', {
    planId,
    planOperationId: op.id,
  }) as Explained
  const [input] = expectOk(planOperationInputs(s.d.doc, planId, [op.id], region2d))
  const req = expectOk(toGeneratorInputs(input!, region2d))
  const tp = expectOk(generateRequest(req, undefined, () => Ok(region2d)))
  const warnings = (
    s.query('plan.warning.list', { planId }) as {
      warnings: { code: string; rule?: string; planOperationId?: string; message: string }[]
    }
  ).warnings.filter((w) => w.planOperationId === op.id)
  return { explained, tp, warnings }
}

const arcs = (moves: readonly Move[]) =>
  moves.filter((m): m is Extract<Move, { kind: 'arc' }> => m.kind === 'arc')

describe('the user\'s 1/8" bores (DF166)', () => {
  it('R1: the helix feeds the centre so the edge at the Ø 5.5 wall makes the planned chip', async () => {
    const { explained, tp } = await bores()
    const n = explained.fields['spindleSpeed']!.value
    const vf = explained.fields['feedRate']!.value
    expect(n).toBe(29300)
    expect(vf).toBeCloseTo(372.11, 1) // the planned edge feed: 0.0127 mm/tooth
    const arc = explained.arc!
    expect(arc.wallDiameter).toBe(5.5)
    expect(arc.factor).toBeCloseTo(2.4 / 5.5, 9)
    // centre feed F162 (F372 before), inside the F160–F230 the user's 60 % override ran fine
    expect(arc.feedRate).toBeGreaterThan(160)
    expect(arc.feedRate).toBeLessThan(230)
    expect(arc.edgeChip).toBeCloseTo(0.0127, 4)
    expect(arc.edgeChip).toBeLessThanOrEqual(BAND_MAX)
    // every circle of the program runs at that centre feed: edge chip = feed · Dw/(Dw − Dc)/n
    const all = arcs(tp.passes.flatMap((p) => p.moves))
    expect(all.length).toBeGreaterThan(4 * 20)
    for (const a of all) {
      expect(a.feed).toBeCloseTo(arc.feedRate, 6)
      expect((a.feed * 5.5) / 2.4 / n).toBeLessThanOrEqual(BAND_MAX)
    }
  })

  it('R2: the helix descends at most 2 × the slot stepdown (0.31 mm), and F6/F7 use it', async () => {
    const { explained, tp } = await bores()
    // the calculator's slot stepdown here: 0.5 × 3.1 × 0.1 (extrusion, metal) = 0.155 mm
    expect(explained.inputs.engagement.kind).toBe('helix')
    expect(explained.inputs.engagement.ap).toBeCloseTo(0.31, 9)
    // 0.395 mm the 3° ramp allows on ρ = 1.2, 0.775 (0.25 D) the old default
    let previousZ = Infinity
    let deepest = 0
    for (const m of tp.passes.flatMap((p) => p.moves)) {
      if (m.kind === 'arc' && m.to[2] < previousZ - 1e-9 && previousZ !== Infinity)
        deepest = Math.max(deepest, previousZ - m.to[2])
      if (m.kind !== 'drill') previousZ = m.to[2]
    }
    // an arc move is half a turn (at most 180°)
    expect(2 * deepest).toBeLessThanOrEqual(0.31 + 1e-9)
    expect(2 * deepest).toBeGreaterThan(0.29)
    // Q = D · ap · vf at the pitch the toolpath descends (894 mm³/min at the 0.775 default)
    expect(explained.used.Q).toBeCloseTo(3.1 * 0.31 * 372.11, 0)
    // four holes ≈ 6.7 min (150 s before DF166; 326 s with R1 alone)
    expect(tp.stats.estimatedSeconds).toBeGreaterThan(360)
    expect(tp.stats.estimatedSeconds).toBeLessThan(450)
  })

  it('R3: the Ø 3.1 set 32 mm out, its 22 mm flutes clear at 23 mm, warns with the stiffness to gain', async () => {
    const { warnings } = await bores()
    const long = warnings.filter((w) => w.rule === 'longStickout')
    expect(long).toHaveLength(1)
    expect(long[0]).toMatchObject({ code: 'plan.check', severity: 'warning', field: 'stickout' })
    expect(long[0]!.message).toContain(
      'the Ø3.1 mm tool is set 32 mm out (10.3 × Ø) but can go down to 23 mm with the collet clear of its 22 mm flutes: chucked at 23 mm it is 2.7 × stiffer and deflects that much less; chuck it shorter and set the stickout, or set the stickout to how it is chucked',
    )
    // no derate: the feeds stay the band minimum at the edge (R1) whatever the stickout
    const { explained } = await bores('17')
    expect(explained.arc!.feedRate).toBeCloseTo((372.11 * 2.4) / 5.5, 1)
  })

  it('R3: no warning chucked near the need, nor within 4 × Ø', async () => {
    // 17 mm is below the 23 mm its flutes allow (DF707)
    expect((await bores('17')).warnings.filter((w) => w.rule === 'longStickout')).toEqual([])
    // 12.4 = 4 × Ø: not slender (and shorter than the need: shortStickout instead)
    const short = (await bores('12.4')).warnings
    expect(short.filter((w) => w.rule === 'longStickout')).toEqual([])
    expect(short.some((w) => w.rule === 'shortStickout')).toBe(true)
  })
})
