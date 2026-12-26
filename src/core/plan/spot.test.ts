// DF1294: a spot in the plan: one operation for many centres, its feeds, depth, order and checks.
// Spec: docs/modes/plan-v0.1.md#a-spot-with-a-v-bit-df1294
import { describe, expect, it } from 'vitest'
import { motions, rect, skinSheet, type SkinSheet } from './skin.fixture'

const vBit = (angle: number, more: object = {}) => ({
  name: `V ${angle}`,
  type: 'chamferMill',
  diameter: '6',
  angle: String(angle),
  overallLength: '60',
  fluteCount: '2',
  fluteLength: '20',
  toolMaterial: 'carbide',
  ...more,
})
const DRILL = {
  name: 'Drill 3',
  type: 'drill',
  diameter: '3',
  pointAngle: '118',
  overallLength: '60',
  fluteCount: '2',
  fluteLength: '30',
  toolMaterial: 'carbide',
}
const CENTRES = [
  ['20', '20'],
  ['60', '20'],
  ['60', '60'],
  ['20', '60'],
] as const

const library = async (s: SkinSheet, values: object) =>
  ((await s.run('library.tool.add', { values })) as { id: string }).id
const add = (s: SkinSheet, args: object) =>
  s.run('design.drilling.add', { partId: s.partId, ...args })
const operations = (s: SkinSheet) => s.plan(s.planId).setups.flatMap((x) => x.operations)
const errors = (s: SkinSheet) => s.findings().filter((w) => w.severity === 'error')

/** The lowest point of every plunge below the top: [x, y, z]. */
const bottoms = (lines: readonly string[]) => {
  const out = new Map<string, number>()
  for (const m of motions(lines))
    for (const [x, y, z] of m.points)
      if (z < -1e-6) {
        const k = `${x.toFixed(2)} ${y.toFixed(2)}`
        out.set(k, Math.min(out.get(k) ?? 0, +z.toFixed(4)))
      }
  return out
}
const textOf = async (s: SkinSheet) => (await s.program()).lines

describe('a spot in the plan (DF1294)', () => {
  it('cuts all the centres of one spot and its clones in one operation', async () => {
    const s = await skinSheet()
    await library(s, vBit(90, { tipDiameter: '0.2' }))
    await add(s, { center: CENTRES[0], bottom: 'spot', diameter: '2' })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['drill1'] },
      rows: CENTRES.slice(1).map(([u, v]) => ({ kind: 'point', u, v })),
    })
    await s.planIt()
    expect(operations(s)).toHaveLength(1)
    expect(errors(s)).toEqual([])
    const at = bottoms(await textOf(s))
    expect(at.size).toBe(4)
    // (2 − 0.2) / 2 / tan 45°
    expect([...at.values()]).toEqual([-0.9, -0.9, -0.9, -0.9])
  })

  it("feeds with the V-bit's plunge rule, not a drill's", async () => {
    const s = await skinSheet()
    await library(s, vBit(90))
    await add(s, { center: CENTRES[0], bottom: 'spot', diameter: '2' })
    await s.planIt()
    const [op] = operations(s)
    const feeds = s.query('plan.operation.feeds.get', {
      planId: s.planId,
      planOperationId: op!.id,
    })
    expect(feeds).toMatchObject({
      inputs: {
        engagement: {
          kind: 'chamfer',
          depth: expect.closeTo(1, 9) as number,
          plungeEdgeDiameter: 0,
        },
      },
    })
  })

  it.each([false, true])(
    'spots before the holes on its centres (spot added last: %s)',
    async (last) => {
      const s = await skinSheet()
      await library(s, vBit(90))
      await library(s, DRILL)
      const holes = async () => {
        for (const center of CENTRES) await add(s, { center, diameter: '3' })
      }
      const spots = async () => {
        for (const center of CENTRES) await add(s, { center, bottom: 'spot', diameter: '1.5' })
      }
      for (const f of last ? [holes, spots] : [spots, holes]) await f()
      await s.planIt()
      const ops = operations(s)
      expect(ops).toHaveLength(2)
      const bottomOf = (i: number) => {
        const d = s.d.doc.parts[s.partId]!.operations.find(
          (o) => o.id === ops[i]!.designOperationIds[0],
        )
        return d?.kind === 'drilling' ? d.bottom : undefined
      }
      expect([bottomOf(0), bottomOf(1)]).toEqual(['spot', 'through'])
      // (the calculator has no data for this drill)
      const noData = ['unresolved', 'feeds.noData']
      expect(
        s.findings().filter((w) => w.severity !== 'info' && !noData.includes(w.rule ?? '')),
      ).toEqual([])
      // the other way round is allowed
      await s.run('plan.operation.move', {
        planId: s.planId,
        planOperationId: ops[1]!.id,
        toIndex: 0,
      })
      expect(s.findings('plan.order')).toEqual([])
    },
  )

  it.each([
    ['another angle', vBit(60), 'spotAngle'],
    ['a narrower V-bit', vBit(90, { name: 'Small', diameter: '1.5' }), 'spotDiameter'],
    ['a flat tip as wide', vBit(90, { name: 'Blunt', tipDiameter: '2' }), 'spotTip'],
    ['a drill', DRILL, 'toolType'],
  ])('refuses %s', async (_, other, rule) => {
    const s = await skinSheet()
    await library(s, vBit(90))
    await add(s, { center: CENTRES[0], bottom: 'spot', diameter: '2' })
    await s.planIt()
    await s.run('plan.tool.assign', {
      planId: s.planId,
      planOperationId: operations(s)[0]!.id,
      toolLibraryItemId: await library(s, other),
    })
    expect(errors(s).map((w) => w.rule)).toContain(rule)
  })

  it('refuses a V-bit on a hole and names what works', async () => {
    const s = await skinSheet()
    const v = await library(s, vBit(90))
    await library(s, DRILL)
    await add(s, { center: CENTRES[0], diameter: '3' })
    await s.planIt()
    await s.run('plan.tool.assign', {
      planId: s.planId,
      planOperationId: operations(s)[0]!.id,
      toolLibraryItemId: v,
    })
    const [found] = errors(s)
    expect(found).toMatchObject({ rule: 'toolType' })
    expect(found!.message).toContain('drill or a flat end mill')
  })

  it('starts on the floor it stands on and keeps off its wall', async () => {
    const s = await skinSheet()
    const v = await library(s, vBit(90))
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { ...rect([60, 60], 40, 30), cornerRadius: '4 mm' },
      depth: '3',
    })
    await add(s, { center: ['60', '60'], on: 'pocket1.floor', bottom: 'spot', diameter: '2' })
    await add(s, { center: ['42', '60'], on: 'pocket1.floor', bottom: 'spot', diameter: '1' })
    // the wall is 2 mm from the second centre, the body 3 mm wide: no tool is chosen for it
    await s.run('design.operation.tool.set', {
      partId: s.partId,
      operationId: 'drill2',
      tool: { kind: 'specific', toolLibraryItemId: v },
    })
    await s.planIt()
    const wall = errors(s).filter((w) => w.code === 'plan.check')
    expect(wall).toHaveLength(1)
    await s.run('design.operation.remove', { partId: s.partId, operationId: 'drill2' })
    await s.planIt()
    expect(errors(s)).toEqual([])
    expect(bottoms(await textOf(s)).get('60.00 60.00')).toBe(-4)
  })
})
