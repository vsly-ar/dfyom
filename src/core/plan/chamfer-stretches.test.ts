// @module-tag heavy
// RE7: a V-bit follows the real edges of the part at their heights; what a wall keeps it from stays
// sharp and is said, the rest is cut.
// Spec: docs/modes/edge-chamfers.md#stretches
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { chamfer, pocket, rect } from '../design/edge-break.fixture'
import type { Move, Toolpath } from '../toolpath/model'
import { cut, vbit } from './chamfer-walls.fixture'
import { findingKey, splitDismissed } from './finding-key'
import { planOf, rim, slope, step, ui, type Features } from './left-out.fixture'

type Plan = Awaited<ReturnType<typeof planOf>>

const toolpathOf = (p: Plan): Toolpath =>
  (p.query('plan.toolpath.get', { planOperationId: p.op().id }) as { toolpath: Toolpath }).toolpath
const cuts = (tp: Toolpath) =>
  tp.passes.flatMap((x) =>
    x.moves.filter(
      (m): m is Extract<Move, { kind: 'line' | 'arc' }> =>
        (m.kind === 'line' || m.kind === 'arc') && m.role === 'cut',
    ),
  )
const own = (p: Plan) =>
  p.findings().filter((w) => w.planOperationId === p.op().id && w.severity !== 'info')
const reach = (p: Plan) => own(p).filter((w) => w.code.startsWith('plan.chamfer'))
const deepest = (tp: Toolpath) => Math.min(...cuts(tp).map((m) => m.to[2]))

async function generated(features: Features) {
  const p = await planOf(features)
  const operations = await p.generate()
  expect(operations.map((o) => o.status)).not.toContain('failed')
  expect(own(p).filter((w) => w.severity === 'error')).toEqual([])
  return p
}

describe('a chamfer on the real edges (RE7)', () => {
  it('an outline over a step: both levels are cut, only the step stays sharp', async () => {
    const p = await generated([...step, chamfer('profile1')])
    const tp = toolpathOf(p)
    // the bevel 0.5 mm down from −0.4 and from −6.4
    const at = (z: number) => cuts(tp).filter((m) => Math.abs(m.to[2] - z) < 1e-6)
    expect(at(-0.9).length).toBeGreaterThan(0)
    expect(at(-6.9).length).toBeGreaterThan(0)
    expect(deepest(tp)).toBeCloseTo(-6.9, 6)
    // the step at x = 30: from there the high level, up to there the low one but for the cone
    expect(Math.min(...at(-0.9).map((m) => m.to[0]))).toBeCloseTo(30, 1)
    expect(Math.max(...at(-6.9).map((m) => m.to[0]))).toBeLessThan(30)
    expect(reach(p)).toMatchObject([{ code: 'plan.chamferPartly', rule: 'wall' }])
    const { sharp, of } = reach(p)[0]!.params as { sharp: number; of: number }
    expect(of).toBeCloseTo(240, 0)
    expect(sharp).toBeGreaterThan(8)
    expect(sharp).toBeLessThan(14)
    expect(await p.export()).toHaveLength(1)
  })

  it('dismissed for one place, it comes back for another, not after a regeneration (DF1407)', async () => {
    const stepped = (...more: Features) =>
      generated([...step.slice(0, 2), ...more, step[2]!, chamfer('profile1')])
    const p = await stepped()
    const keys = reach(p).map(findingKey)
    const active = (x: Plan) => splitDismissed(reach(x), keys).active
    expect(active(p)).toEqual([])
    const again = await stepped()
    const named = (x: Plan) => reach(x).map((w) => w.params['scope'])
    expect(named(again)).toEqual(named(p))
    // a second step at the other end
    const both = await stepped(pocket(6, rect(85, 30, 30, 80, 3), { on: 'facing1.floor' }))
    expect(reach(both)).toHaveLength(1)
    const places = String(named(both)[0]).split('.')
    expect(places).toEqual(expect.arrayContaining(String(named(p)[0]).split('.')))
    expect(places.length).toBeGreaterThan(String(named(p)[0]).split('.').length)
  })

  it('a side lowered by a cut from another face is cut at its height', async () => {
    const lowered = pocket(20, rect(50, 22, 60, 10, 3), { on: 'stock.side[0]' })
    const whole = await generated([rim, lowered, chamfer('pocket1')])
    const zs = cuts(toolpathOf(whole)).map((m) => m.to[2])
    expect(Math.min(...zs)).toBeCloseTo(-3.5, 6)
    expect(zs.some((z) => Math.abs(z + 0.5) < 1e-6)).toBe(true)
    const side = await generated([rim, lowered, chamfer('pocket1', { sides: [0] })])
    expect(Math.min(...cuts(toolpathOf(side)).map((m) => m.to[2]))).toBeCloseTo(-3.5, 6)
  })

  it('only the picked stretch is cut', async () => {
    const p = await generated([
      rim,
      pocket(5, rect(50, 45, 10, 20, 3)),
      chamfer('pocket1', {
        at: { face: 'stock.top', ends: ['pocket1.corner[2]', 'pocket2.wall[1]'] },
      }),
    ])
    const xs = cuts(toolpathOf(p)).map((m) => m.to[0])
    expect(reach(p)).toEqual([])
    // the back side of 30…70 left or right of the second pocket at 45…55, not both
    expect(Math.min(...xs) > 50 || Math.max(...xs) < 50).toBe(true)
  })

  it('sharp inside corners are gone round, not lifted over', async () => {
    const shape = rect(50, 30, 60, 40)
    const p = await generated([
      ['profile', { side: 'inside', slotWidth: '6.3', shape }],
      chamfer('profile1'),
    ])
    const tp = toolpathOf(p)
    expect(tp.sharp).toBeUndefined()
    const plunges = tp.passes.flatMap((x) =>
      x.moves.filter((m) => m.kind === 'line' && m.role === 'plunge'),
    )
    expect(plunges).toHaveLength(1)
  })

  it('a wall beside a stretch: the rest is cut, and a narrower V-bit is named', async () => {
    // a ledge 1.5 mm wide at both ends, 3 mm below the top
    const walled: Features = [
      pocket(3, rect(50, 30, 43, 40, 3)),
      pocket(5, rect(50, 30, 40, 20, 3), { on: 'pocket1.floor' }),
      chamfer('pocket2'),
    ]
    const p = await generated(walled)
    expect(reach(p)).toMatchObject([{ code: 'plan.chamferPartly', severity: 'warning' }])
    const { sharp } = reach(p)[0]!.params as { sharp: number }
    expect(sharp).toBeGreaterThan(20)
    expect(reach(p)[0]!.params).not.toHaveProperty('better')
    const added = await p.d.dispatch(
      'library.tool.add',
      {
        values: {
          name: 'Chamfer 2',
          type: 'chamferMill',
          diameter: '2',
          angle: '90',
          fluteLength: '8',
          overallLength: '40',
          fluteCount: '2',
          toolMaterial: 'carbide',
        },
      },
      ui,
    )
    expectOk(added)
    expect(reach(p)[0]!.params).toMatchObject({ better: 'Chamfer 2' })
  })

  it('tabs are no walls: the stretches over them are left on purpose, nothing is said', async () => {
    const p = await generated([
      ['profile', { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 40, 3) }],
      chamfer('profile1', { on: 'stock.bottom' }),
    ])
    expect(cuts(toolpathOf(p)).length).toBeGreaterThan(8)
    expect(deepest(toolpathOf(p))).toBeCloseTo(-0.5, 6)
    expect(reach(p)).toEqual([])
  })

  it('a wide bevel over a step: roughing and bevel stay off the part at both levels', async () => {
    const p = await generated([
      step[0]!,
      pocket(3, rect(15, 30, 30, 80, 3), { on: 'facing1.floor' }),
      step[2]!,
      chamfer('profile1', {}, '7'),
    ])
    expect(reach(p)).toMatchObject([{ code: 'plan.chamferPartly' }])
    const { sharp } = reach(p)[0]!.params as { sharp: number }
    expect(sharp).toBeLessThan(20)
    const hits = p
      .findings()
      .filter((w) => /collision|material|cutInto/i.test(`${w.code} ${w.rule}`))
    expect(hits).toEqual([])
    expect(await p.export()).toHaveLength(1)
  })

  it('nothing in reach: no moves, one warning, and the rest of the plan is exported', async () => {
    const p = await generated([
      pocket(6, rect(50, 30, 41, 21, 3)),
      pocket(5, rect(50, 30, 40, 20, 3), { on: 'pocket1.floor' }),
      chamfer('pocket2'),
    ])
    expect(cuts(toolpathOf(p))).toEqual([])
    expect(reach(p)).toMatchObject([{ code: 'plan.chamferNone', severity: 'warning' }])
    const [program] = await p.export()
    expect(program).toMatch(/G1/)
  })

  it('a side alone ends at its corner before it runs into the offcut (RE8)', async () => {
    const outline: Features[number] = [
      'profile',
      { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 40) },
    ]
    const p = await generated([outline, chamfer('profile1', { sides: [0] }, '2')])
    expect(own(p)).toEqual([])
    const xs = cuts(toolpathOf(p)).map((m) => m.to[0])
    // the slot is at 3.7…10 left of the part: the cone, 2 mm wide at the face, stays in it
    expect(Math.min(...xs)).toBeGreaterThan(5.6)
    expect(Math.min(...xs)).toBeLessThan(10.01)
    expect(Math.max(...xs)).toBeGreaterThan(89.99)
    expect(Math.max(...xs)).toBeLessThan(94.4)
  })

  it.each([
    ['one side', { sides: [0] }],
    ['the whole outline', {}],
  ])(
    '%s with a bevel wider than the slot: how deep the offcut is cut is said (RE8)',
    async (_, on) => {
      const r = await cut(
        'edgeBreak1_edge1',
        vbit('20', { fluteLength: '12' }),
        async (run, id) => {
          const shape = rect(50, 30, 60, 30)
          await run('design.profile.add', { partId: id, side: 'outside', slotWidth: '6.3', shape })
          const targets = [{ edgeOf: 'profile1', ...on }]
          await run('design.edgeBreak.add', { partId: id, width: '7.5', targets })
        },
      )
      expect(r.errors).toEqual([])
      // 7.5 mm deep, the offcut 6.3 mm off
      const { warnings } = r.setup!.query('plan.warning.list', { planId: r.planId }) as {
        warnings: { code: string; rule?: string; params: { depth?: number } }[]
      }
      const said = warnings.filter((w) => w.code === 'plan.chamferOffcut')
      expect(said).toMatchObject([{ severity: 'warning', rule: 'offcut' }])
      expect(said[0]!.params.depth).toBeCloseTo(1.2, 1)
    },
  )

  it('where the edge climbs too steeply that is the reason said (RE8)', async () => {
    const p = await generated([...slope(45), chamfer('pocket2')])
    expect(reach(p)).toMatchObject([{ severity: 'warning', rule: 'steep' }])
    expect(reach(p)[0]!.params).not.toHaveProperty('better')
  })
})
