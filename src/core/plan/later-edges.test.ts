// @module-tag heavy
// DF1337: a chamfer moved before the cut that lowers its edge: Plan and the export refuse it when it
// goes much deeper than its feeds are for, and name the cut that comes first; a little metal, and
// the right order, are left alone.
// Spec: docs/modes/safe-links.md#material-check-df224
import { describe, expect, it } from 'vitest'
import { chamfer, pocket, rect } from '../design/edge-break.fixture'
import { mill, vbitOnly } from './chamfer-recut.fixture'
import { planOf, type Features } from './left-out.fixture'

const rim = pocket(8, rect(50, 25, 40, 20, 3))
/** Over the whole of the rim, `depth` deep. */
const over = (depth: number, on = 'stock.top') => pocket(depth, rect(50, 28, 80, 46, 3), { on })
const step = (depth: string): Features[number] => [
  'facing',
  { depth, region: { band: { edge: 'right', width: '40' } } },
]
const groove = (depth: string): Features[number] => [
  'line',
  { paths: [{ segment: { start: ['0', '30'], end: ['100', '30'] } }], depth, on: 'stock.top' },
]
const side = (width: string): Features[number] => [
  'edgeBreak',
  { width, targets: [{ edgeOf: 'line1', edgeSide: 'left' }] },
]

/** The plan in its default order, its toolpaths made. */
async function planned(features: Features, d: string) {
  const p = await planOf(features, { mill: false, tools: [mill(d)] })
  await vbitOnly(p)
  await p.evaluate()
  await p.generate()
  const errors = () =>
    p.findings().filter((w) => w.severity === 'error' && w.planOperationId === p.op().id)
  return { p, errors, exported: await p.exported() }
}

describe('a chamfer before the cut that lowers its edge (DF1337)', () => {
  it.each([
    ['a pocket’s rim', [over(2), rim, chamfer('pocket2', {}, '0.8')], 'Pocket 1'],
    ['a groove', [step('2'), groove('6'), side('0.8')], 'Facing 1'],
    ['a through Line’s groove', [step('2'), groove('through'), side('0.8')], 'Facing 1'],
  ] as const)('%s: refused in Plan and in the export', async (_n, features, first) => {
    const right = await planned([...features] as Features, '8')
    expect(right.errors()).toEqual([])
    expect(right.exported.isOk()).toBe(true)
    const ops = right.p.d.doc.plans[right.p.planId]!.setups[0]!.operations
    const lowering = ops.find((o) => ['facing1', 'pocket1'].includes(o.designOperationIds[0]!))!
    // the cut that lowers it to the end
    const wrong = right.p
    await wrong.run('plan.operation.move', {
      planOperationId: lowering.id,
      toIndex: ops.length - 1,
    })
    await wrong.evaluate()
    await wrong.generate()
    const found = right.errors()
    expect(found).toMatchObject([
      { code: 'plan.check', rule: 'cutTooDeep', params: { later: first, planned: 0.8 } },
    ])
    expect(found[0]!.params!['depth']).toBeGreaterThan(2.5)
    const e = (await wrong.exported()).unwrapErr()
    expect(e.code).toBe('plan.check')
    expect(e.issues[0]).toMatchObject({ rule: 'cutTooDeep' })
    expect(e.message).toContain(`Cut ${first} first`)
  })

  it('a little metal is only the warning', async () => {
    const { p, errors } = await planned([step('0.2'), groove('6'), side('0.8')], '8')
    const ops = p.d.doc.plans[p.planId]!.setups[0]!.operations
    const facing = ops.find((o) => o.designOperationIds.includes('facing1'))!
    await p.run('plan.operation.move', { planOperationId: facing.id, toIndex: ops.length - 1 })
    await p.evaluate()
    await p.generate()
    expect(errors()).toEqual([])
    expect(p.findings().map((w) => w.rule)).toContain('beforeWall')
    expect((await p.exported()).isOk()).toBe(true)
  })

  it('levels do not hide it (DF1338): the whole depth counts', async () => {
    const { p, errors } = await planned([step('0.35'), groove('through'), side('0.8')], '8')
    const ops = p.d.doc.plans[p.planId]!.setups[0]!.operations
    await p.run('plan.operation.move', { planOperationId: p.op().id, toIndex: 0 })
    expect(ops.length).toBe(3)
    await p.evaluate()
    await p.generate()
    expect(errors()).toMatchObject([
      { rule: 'cutTooDeep', params: { later: 'Facing 1', planned: 0.8 } },
    ])
    expect(errors()[0]!.params!['depth']).toBe(1.2)
  })

  it('the cut in a later setup of the same side counts too', async () => {
    const { p, errors } = await planned([step('2'), groove('6'), side('0.8')], '8')
    const setup = p.d.doc.plans[p.planId]!.setups[0]!
    const facing = setup.operations.find((o) => o.designOperationIds.includes('facing1'))!
    await p.run('plan.setup.split', { setupId: setup.id, planOperationIds: [facing.id] })
    expect(p.d.doc.plans[p.planId]!.setups).toHaveLength(2)
    await p.evaluate()
    await p.generate()
    expect(errors()).toMatchObject([{ rule: 'cutTooDeep', params: { later: 'Facing 1' } }])
    expect((await p.exported()).unwrapErr().issues[0]).toMatchObject({ rule: 'cutTooDeep' })
  })

  it('above the V-bit’s cutting height too it names the cut that comes first', async () => {
    const { p, errors } = await planned([step('4'), groove('8'), side('0.8')], '4')
    const ops = p.d.doc.plans[p.planId]!.setups[0]!.operations
    const facing = ops.find((o) => o.designOperationIds.includes('facing1'))!
    await p.run('plan.operation.move', { planOperationId: facing.id, toIndex: ops.length - 1 })
    await p.evaluate()
    await p.generate()
    expect(errors()).toMatchObject([{ rule: 'cutIntoMaterial', params: { later: 'Facing 1' } }])
    expect((await p.exported()).unwrapErr().message).toContain('Cut Facing 1 first')
  })

  it('an edge lowered from a side face: refused before that cut, not after it', async () => {
    const lowered: Features = [
      groove('6'),
      [
        'pocket',
        {
          on: 'stock.side[2]',
          depth: '45',
          shape: { kind: 'rectangle', center: ['50', '20'], length: '120', width: '4' },
        },
      ],
      side('0.8'),
    ]
    const { p, errors, exported } = await planned(lowered, '8')
    const setups = () => p.d.doc.plans[p.planId]!.setups
    const own = setups().findIndex((s) => s.operations.some((o) => o.id === p.op().id))
    const other = setups().findIndex((s) =>
      s.operations.some((o) => o.designOperationIds.includes('pocket1')),
    )
    // the side first: its metal is gone before the V-bit comes
    expect(other).toBeLessThan(own)
    expect(errors()).toEqual([])
    expect(exported.isOk()).toBe(true)
    await p.run('plan.setup.move', { setupId: setups()[own]!.id, toIndex: other })
    await p.evaluate()
    await p.generate()
    expect(errors()).toMatchObject([
      { rule: 'cutTooDeep', params: { later: 'Pocket 1', planned: 0.8, depth: 2.8 } },
    ])
    expect((await p.exported()).unwrapErr().issues[0]).toMatchObject({ rule: 'cutTooDeep' })
  })
})
