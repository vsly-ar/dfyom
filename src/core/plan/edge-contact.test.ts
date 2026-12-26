// @module-tag heavy
// DF1418: metal an operation left stands at the edge of the next one's tool, further out than the
// material check's field is read. Rapids are raised over it, whatever the tool, and a V-bit's shank
// (what is above its listed flutes) is kept out of it or refused. Read from the exported gCode alone.
// Spec: docs/modes/safe-links.md#rapids-at-the-tools-edge-df1388,
// docs/modes/edge-chamfers.md#room-for-the-shank-beside-steps-and-slopes
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { rect } from '../design/edge-break.fixture'
import { deg, len } from '../library/library.fixture'
import { fluteHeight } from '../toolpath/material-check'
import type { ToolpathTool } from '../toolpath/model'
import { chamferMill } from '../toolpath/testing/fixtures'
import { samples, steps } from '../toolpath/testing/oracles'
import { programCuts, sweptStock } from '../toolpath/testing/stock-oracle'
import { toolProfile } from '../toolpath/tool-profile'
import { CELL, SIZE } from './bevel-program.fixture'
import { mill } from './chamfer-recut.fixture'
import { planOf, type Features } from './left-out.fixture'
import { flat6 } from './plan.fixture'

const bit = (d: number, angle: number, flutes: number) => ({
  ...mill(String(d), String(flutes)),
  angle: deg(String(angle)),
})
const cone = (d: number, angle: number, flutes: number): ToolpathTool => ({
  ...chamferMill(d, angle, 0),
  fluteLength: flutes,
})
const long = { ...flat6(), name: 'Long', fluteLength: len('60'), overallLength: len('100') }

/** A slope of 60° down to a floor 3 mm deep: 1.73 mm wide, too narrow for the mill, which leaves it. */
const beside: Features = [
  ['plane.set', { hinge: 'uMin', angle: '60°' }],
  [
    'pocket',
    {
      depth: '0',
      slope: 'plane1',
      shape: rect(-4.13, 30, 11.73, 80, 3.5),
      on: 'stock.top',
    },
  ],
  ['pocket', { depth: '3', shape: rect(55.87, 30, 108.27, 80, 3.5), on: 'stock.top' }],
]
/** How deep rapids, and the V-bit above its flutes, go into stock (mm), 0.05 mm inside the radius. */
function contact(text: string, vbit?: ToolpathTool): { rapid: number; shank: number } {
  const name = vbit === undefined ? '' : `V-bit ${vbit.diameter}`
  const stock = sweptStock([], { size: SIZE, cell: CELL, tolerance: 0.03 })
  const out = { rapid: 0, shank: 0 }
  for (const { tool, tp } of programCuts(text, vbit === undefined ? {} : { [name]: vbit })) {
    const R = tool.diameter / 2
    const surface = toolProfile(tool).surface
    const flutes = tool.type === 'chamferMill' ? fluteHeight(tool) : Infinity
    for (const s of steps(tp)) {
      const rapid = s.move.kind === 'rapid'
      for (const q of samples(s, CELL)) {
        const range = (v: number, n: number) => [
          Math.max(0, Math.floor((v - R) / CELL)),
          Math.min(n - 1, Math.floor((v + R) / CELL)),
        ]
        const [i0, i1] = range(q[0], stock.nx) as [number, number]
        const [j0, j1] = range(q[1], stock.ny) as [number, number]
        for (let j = j0; j <= j1; j++)
          for (let i = i0; i <= i1; i++) {
            const over = stock.z[j * stock.nx + i]! - q[2]
            if (over <= 0) continue
            const rho = Math.hypot((i + 0.5) * CELL - q[0], (j + 0.5) * CELL - q[1])
            if (rho > R - 0.05) continue
            if (rapid) out.rapid = Math.max(out.rapid, over - surface(rho))
            else out.shank = Math.max(out.shank, over - flutes)
          }
        if (!rapid) stock.stamp(tool, q)
      }
    }
  }
  return out
}

const plan = async (features: Features, tools: object[]) => {
  const p = await planOf(features, { mill: false, tools })
  await p.evaluate()
  await p.generate()
  return p
}
const sharp = (p: Awaited<ReturnType<typeof planOf>>): number =>
  p
    .findings()
    .filter((f) => f.code === 'plan.chamferPartly')
    .reduce((n, f) => n + Number(f.params?.['sharp']), 0)

describe('beside metal an operation left (DF1418)', () => {
  /** A bevel 5.18 mm wide whose edge is 1.93 mm off the slope, by a Ø 4 V-bit of 120° alone. */
  const bevel = async () => {
    const features: Features = [
      ...beside,
      ['pocket', { depth: '9', shape: rect(22.04, 30, 36.76, 20.07, 7.72), on: 'pocket2.floor' }],
      ['edgeBreak', { width: '5.18', angle: '120°', targets: [{ edgeOf: 'pocket3' }] }],
    ]
    const p = await planOf(features, { mill: false, tools: [bit(4, 120, 2.311), long] })
    const planOperationId = p.op().id
    for (const pass of [{ type: 'rough', remove: true }, { params: { tipOffset: '1 mm' } }])
      await p.run('plan.operation.update', { planOperationId, passes: [pass] })
    await p.evaluate()
    await p.generate()
    return p.exported()
  }

  it('a bevel whose shank would run in it is refused', async () => {
    const e = (await bevel()).unwrapErr()
    expect(e.issues?.[0]?.rule).toBe('cutIntoMaterial')
  })

  it('a Line with a flat end mill: its rapid goes over the metal too', async () => {
    const line = { segment: { start: ['4.2', '32'], end: ['4.2', '52'] } }
    const p = await plan(
      [...beside, ['line', { on: 'pocket2.floor', paths: [line], depth: '2' }]],
      [long],
    )
    const setupId = p.d.doc.plans[p.planId]!.setups[0]!.id
    expect(contact(expectOk(await p.exportedSetup(setupId)).text).rapid).toBeLessThan(0.05)
  })
})

describe('a bevel of one level over a step in its edge (DF1418)', () => {
  it('ends before the higher side where the shank would stand in it', async () => {
    const ledge: Features = [
      ['pocket', { depth: '3', shape: rect(50, 30, 51.62, 20.39, 5.41), on: 'stock.top' }],
      ['pocket', { depth: '3', shape: rect(34.19, 30, 20, 50, 3.5), on: 'pocket1.floor' }],
      ['pocket', { depth: '10', shape: rect(50, 30, 31.62, 18.29, 4.81), on: 'pocket1.floor' }],
      ['edgeBreak', { width: '3.76', angle: '60°', targets: [{ edgeOf: 'pocket3' }] }],
    ]
    const made = async (flutes: number) => {
      const p = await plan(ledge, [bit(8, 60, flutes)])
      const { text } = expectOk(await p.exported())
      return { ...contact(text, cone(8, 60, flutes)), sharp: sharp(p) }
    }
    const [short, longer] = [await made(8.002), await made(12)]
    expect(short.shank).toBeLessThan(0.05)
    // a little more of the edge stays sharp, and it is said; with flutes for it nothing changes
    expect(short.sharp).toBeGreaterThan(longer.sharp)
    expect(short.sharp - longer.sharp).toBeLessThan(2)
  })
})
