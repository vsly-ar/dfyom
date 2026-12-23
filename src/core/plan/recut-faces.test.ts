// @module-tag heavy
// DF1316: an operation on a side face or on a tilted plane, cut again after an edit, is exported
// like a new one where it is correct, and leaves the same part.
// Spec: docs/modes/safe-links.md#material-check-df224 (Recut units)
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { chamfer, pocket, rect } from '../design/edge-break.fixture'
import { deg, len } from '../library/library.fixture'
import { simulateStock } from '../stock/simulate-stock'
import { toolpathTool } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import { simulateTilt, type SimulateSetup } from '../toolpath/simulate'
import { mill, run } from './chamfer-recut.fixture'
import { setupTilt } from './inputs'
import { planOf, type Features } from './left-out.fixture'
import { loadPlan } from './plan'
import { setupDirection } from './setups'

const PLANE: Features[number] = ['plane.set', { hinge: 'vMin', angle: '15°' }]
type Case = readonly [
  name: string,
  id: string,
  features: (on: string) => Features,
  /** The edit, and the features a new plan has instead. */
  edit: readonly [string, object],
  edited: (on: string) => Features,
]
const box = (l = 30, w = 12) => rect(50, 10, l, w, 3)
/** A chamfer on a plane needs it faced. */
const faced = (on: string) => (on === 'plane1' ? [facing(on, '0')] : [])
const disc = { kind: 'circle', center: ['50', '10'], diameter: '14' }
const line = (on: string, depth: string): Features[number] => [
  'line',
  { on, paths: [{ segment: { start: ['30', '8'], end: ['70', '12'] } }], depth },
]
const facing = (on: string, depth: string, region?: object): Features[number] => [
  'facing',
  { on, depth, ...(region === undefined ? {} : { region }) },
]
const CASES: readonly Case[] = [
  [
    'a deeper pocket',
    'pocket1',
    (on) => [pocket(3, box(), { on })],
    ['pocket.update', { operationId: 'pocket1', depth: '6' }],
    (on) => [pocket(6, box(), { on })],
  ],
  [
    'a wider pocket',
    'pocket1',
    (on) => [pocket(3, box(), { on })],
    ['pocket.update', { operationId: 'pocket1', shape: box(44, 14) }],
    (on) => [pocket(3, box(44, 14), { on })],
  ],
  [
    'a deeper facing',
    'facing1',
    (on) => [facing(on, '1'), pocket(8, box(), { on })],
    ['facing.update', { operationId: 'facing1', depth: '3' }],
    (on) => [facing(on, '3'), pocket(8, box(), { on })],
  ],
  [
    'a deeper facing of a region',
    'facing1',
    (on) => [facing(on, '2', { shape: box() })],
    ['facing.update', { operationId: 'facing1', depth: '4' }],
    (on) => [facing(on, '4', { shape: box() })],
  ],
  [
    'a wider chamfer',
    'edgeBreak1',
    (on) => [...faced(on), pocket(6, disc, { on }), chamfer('pocket1', {}, '0.5')],
    ['edgeBreak.update', { featureId: 'edgeBreak1', width: '1.5' }],
    (on) => [...faced(on), pocket(6, disc, { on }), chamfer('pocket1', {}, '1.5')],
  ],
  [
    'a deeper Line',
    'line1',
    (on) => [line(on, '1')],
    ['line.update', { operationId: 'line1', depth: '2' }],
    (on) => [line(on, '2')],
  ],
]
const TOOLS = [
  mill('12'),
  { ...mill('6'), name: 'V-bit 60', angle: deg('60'), fluteLength: len('5') },
]
type Planned = Awaited<ReturnType<typeof planOf>>

async function programs(p: Planned) {
  for (const x of await p.generate()) expect(x).not.toMatchObject({ status: 'failed' })
  const plan = expectOk(loadPlan(p.d.doc, p.planId, 'test'))
  const setups: SimulateSetup[] = plan.setups.map((setup) => {
    const tilt = setupTilt(setup, plan)
    return {
      direction: setupDirection(setup),
      rotation: 0,
      zero: [0, 0],
      ...(tilt === undefined ? {} : { tilt: simulateTilt(tilt) }),
      toolpaths: setup.operations.map((op) => ({
        tool: toolpathTool(plan.tools.get(op.tool!)!, op.tool!),
        toolpath: (
          p.query('plan.toolpath.get', { planOperationId: op.id }) as { toolpath: Toolpath }
        ).toolpath,
      })),
    }
  })
  return setups
}
const STOCK = { length: 100, width: 60, thickness: 30 }
const volume = (setups: SimulateSetup[]) => {
  const m = expectOk(simulateStock({ stock: STOCK, cell: 0.25, setups })).model
  let v = 0
  for (let i = 0; i < STOCK.length / 0.25; i++)
    for (let j = 0; j < STOCK.width / 0.25; j++)
      for (const [lo, hi] of m.intervals('z', i, j)) v += (hi - lo) / 16
  return v
}

describe.each([
  ['a side face', 'stock.side[0]', []],
  ['the top face', 'stock.top', []],
  ['a tilted plane', 'plane1', [PLANE]],
] as [string, string, Features][])('cut again on %s (DF1316)', (_, on, before) => {
  it.each(CASES.filter(([name]) => on !== 'plane1' || !name.includes('region')))(
    '%s',
    async (title, id, features, [name, args], edited) => {
      const opts = { mill: false, tools: TOOLS, thickness: '30' }
      const p = await planOf([...before, ...features(on)], opts)
      const first = await programs(p)
      await p.program(true)
      await run(p, 'design.part.update', {
        partId: p.partId,
        // the pocket in a faced side: what the tool touches off on
        alreadyCut: id === 'facing1' && title === 'a deeper facing' ? [id, 'pocket1'] : [id],
        cutByRun: p.planId,
      })
      await run(p, `design.${name}`, { partId: p.partId, ...args })
      await run(p, 'project.apply', {})
      const again = await programs(p)
      const full = await planOf([...before, ...edited(on)], opts)
      const fresh = await programs(full)
      const outcome = async (x: Planned) => {
        const out: unknown[] = []
        for (const s of x.d.doc.plans[x.planId]!.setups) {
          const r = await x.exportedSetup(s.id)
          out.push(r.isErr() ? r.unwrapErr().message : r.unwrap().warnings.map((w) => w.rule))
        }
        return out
      }
      expect(await outcome(p)).toEqual(await outcome(full))
      expect((await outcome(full)).every(Array.isArray)).toBe(true)
      // nothing cut beyond the new part, nothing left of it
      const want = volume(fresh)
      expect(Math.abs(volume([...first, ...again]) - want)).toBeLessThan(3)
    },
    120_000,
  )
})
