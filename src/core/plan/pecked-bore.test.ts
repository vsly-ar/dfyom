// Alpha stage 1d, TP1: a hole barely wider than its end mill was plunged to full depth in one go
// (Ø 6.6 for M6 with a Ø 6.22 one-flute flat: a steep spiral without a lift). It pecks now, in
// steps the tool and the material allow. Doc: docs/modes/plan-v0.1.md#a-bore-barely-wider-than-its-tool-tp1
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { feed, len, libraryInput, machineValues, num, rpm, watt } from '../library/library.fixture'
import { toGeneratorInputs } from '../toolpath/inputs'
import { generateRequest } from '../toolpath/request'
import { steps } from '../toolpath/testing/oracles'
import { planOperationInputs } from './inputs'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()

const preset = (materialClass: string, stepdown: string) => ({
  name: 'mine',
  materialClass,
  spindleSpeed: rpm('15600'),
  feedRate: feed('436'),
  plungeRate: feed('109'),
  stepdown: len(stepdown),
})

/** One hole of Ø `diameter`, 10 mm through, with a Ø 6.22 one-flute flat. */
async function bored(
  diameter: string,
  material: 'aluminum' | 'softwood',
  presets: object[] = [],
  helixPitch?: string,
) {
  const s = await planSetup({
    part: false,
    services: { region2d },
    stock: {
      name: 'Plate',
      shape: 'block',
      length: '60',
      width: '60',
      thickness: '10',
      material: { name: material, class: material },
    },
  })
  const add = async (kind: string, values: object) =>
    ((await s.run(`library.${kind}.add`, { values: libraryInput(values) })) as { id: string }).id
  const toolId = await add('tool', {
    name: 'Flat 1/4 1F',
    type: 'flatEndMill',
    diameter: len('6.22'),
    fluteLength: len('22'),
    overallLength: len('50'),
    maxStickout: len('32'),
    fluteCount: num('1'),
    toolMaterial: 'carbide',
    presets,
  })
  const { kind: _, ...m } = machineValues()
  const machineId = await add('machine', {
    ...m,
    name: '3020',
    maxFeedRate: { x: feed('3000'), y: feed('3000'), z: feed('1000') },
    spindle: {
      control: 'gcode',
      minSpeed: rpm('6200'),
      maxSpeed: rpm('29300'),
      power: watt('700'),
    },
    rigidity: 'hobby',
  })
  await s.run('design.hole.add', {
    partId: s.partId,
    center: ['30', '30'],
    diameter,
    fastener: null,
  })
  await s.run('design.operation.tool.set', {
    partId: s.partId,
    operationId: 'hole1_drill',
    tool: { kind: 'specific', toolLibraryItemId: toolId },
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: machineId })
  const op = s.plan(planId).setups[0]!.operations[0]!
  if (helixPitch !== undefined)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [{ type: 'drill', params: { helixPitch } }],
    })
  const [input] = expectOk(planOperationInputs(s.d.doc, planId, [op.id], region2d))
  const req = expectOk(toGeneratorInputs(input!, region2d))
  const tp = expectOk(generateRequest(req, undefined, () => Ok(region2d)))
  // how deep each descent goes below the last one, between two lifts out of the hole
  const bites: number[] = []
  let floor = 0
  let low = 0
  for (const { move } of steps(tp)) {
    const z = move.to[2]
    if (z > 1e-9 && low < floor) {
      bites.push(floor - low)
      floor = low
    }
    low = Math.min(low, z)
  }
  return { bites, depth: -floor, seconds: tp.stats.estimatedSeconds }
}

/** 2 × the calculator's slot stepdown (HELIX_PITCH_SLOTS): 0.5 · 6.22 · 0.12 (hobby, metal). */
const METAL_STEP = 2 * 0.06 * 6.22

describe('a hole barely wider than its end mill (TP1)', () => {
  it.each(['6.3', '6.6'])('Ø %s in aluminium pecks at most twice the slot stepdown', async (d) => {
    const { bites, depth } = await bored(d, 'aluminum')
    expect(depth).toBeCloseTo(10.5, 9)
    expect(Math.max(...bites)).toBeCloseTo(METAL_STEP, 6)
  })

  it("a preset's stepdown does not deepen the peck in metal", async () => {
    const { bites } = await bored('6.6', 'aluminum', [preset('aluminum', '3')])
    expect(Math.max(...bites)).toBeCloseTo(METAL_STEP, 6)
  })

  it('wood pecks a quarter of the diameter, or the stepdown of its preset', async () => {
    expect(Math.max(...(await bored('6.6', 'softwood')).bites)).toBeCloseTo(6.22 / 4, 6)
    const own = await bored('6.6', 'softwood', [preset('softwood', '3')])
    expect(Math.max(...own.bites)).toBeCloseTo(3, 6)
  })

  it('an entered pitch is the peck', async () => {
    const { bites } = await bored('6.6', 'aluminum', [], '1')
    expect(Math.max(...bites)).toBeCloseTo(1, 6)
  })
})
