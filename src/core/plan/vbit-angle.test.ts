// DF1404: a groove cut with a V-bit of another angle than its design has.
// Spec: docs/modes/plan-v0.2.md#a-v-bit-of-another-angle-df1404
import { describe, expect, it } from 'vitest'
import { findingKey } from './finding-key'
import { skinSheet, type SkinSheet } from './skin.fixture'

const V = (angle: number, more: object = {}) => ({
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

const library = async (s: SkinSheet, values: object) =>
  ((await s.run('library.tool.add', { values })) as { id: string }).id

const line = (depth: string, more: object = {}) => ({
  paths: [{ segment: { start: ['20', '40'], end: ['120', '40'] } }],
  depth,
  ...more,
})

/** A Line designed with `designed`, planned, then cut with `cutWith`. */
async function planned(designed: object, cutWith: object, args = line('0.7')) {
  const s = await skinSheet({ stock: { material: { name: 'Birch plywood', class: 'sheetGood' } } })
  const [a, b] = [await library(s, designed), await library(s, cutWith)]
  await s.run('design.line.add', { partId: s.partId, ...args })
  const id = s.d.doc.parts[s.partId]!.operations.at(-1)!.id
  await s.run('design.operation.tool.set', {
    partId: s.partId,
    operationId: id,
    tool: { kind: 'specific', toolLibraryItemId: a },
  })
  await s.planIt()
  await assign(s, b)
  return { s, a, b, id }
}

async function assign(s: SkinSheet, toolLibraryItemId: string) {
  for (const op of s.plan(s.planId).setups.flatMap((x) => x.operations))
    await s.run('plan.tool.assign', {
      planId: s.planId,
      planOperationId: op.id,
      toolLibraryItemId,
    })
}

describe('a V-bit of another angle than the design has (DF1404)', () => {
  it('says that the groove comes out wider, with both bits and widths', async () => {
    const { s, id } = await planned(V(60), V(90))
    const found = s.findings('plan.vBitAngle')
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ severity: 'warning', rule: 'wider', field: 'tool' })
    const p = found[0]!.params
    expect(p).toMatchObject({ operation: id, tool: 'V 90', angle: 90, designAngle: 60 })
    expect(String(p['designTool'])).toContain('V 60')
    // 2 · 0.7 · tan 45° and tan 30°
    expect(p['width']).toBeCloseTo(1.4, 6)
    expect(p['designWidth']).toBeCloseTo(0.808, 3)
  })

  it('says that it comes out narrower the other way round', async () => {
    const { s } = await planned(V(90), V(60))
    expect(s.findings('plan.vBitAngle').map((w) => w.rule)).toEqual(['narrower'])
  })

  it('is in the export too, unless dismissed, and gone with the right bit', async () => {
    const { s, a } = await planned(V(60), V(90))
    const exported = async () =>
      (await s.program()).warnings.filter((w) => w.code === 'plan.vBitAngle')
    const [w] = await exported()
    expect(w).toBeDefined()
    await s.run('plan.update', { planId: s.planId, dismissed: [findingKey(w!)] })
    expect(await exported()).toEqual([])
    expect(s.findings('plan.vBitAngle')).toEqual([])
    await s.run('plan.update', { planId: s.planId, dismissed: [] })
    await assign(s, a)
    expect(await exported()).toEqual([])
    expect(s.findings('plan.vBitAngle')).toEqual([])
  })

  it('counts an engraved pattern', async () => {
    const s = await skinSheet()
    const [a, b] = [await library(s, V(60)), await library(s, V(90))]
    await s.run('design.engraving.add', { partId: s.partId, depth: { min: '0.2', max: '1' } })
    const id = s.d.doc.parts[s.partId]!.operations.find((o) => o.kind === 'line')!.id
    await s.run('design.operation.tool.set', {
      partId: s.partId,
      operationId: id,
      tool: { kind: 'specific', toolLibraryItemId: a },
    })
    await s.planIt()
    expect(s.findings('plan.vBitAngle')).toEqual([])
    await assign(s, b)
    expect(s.findings('plan.vBitAngle').map((w) => w.params['operation'])).toEqual([id])
  })

  it.each([
    ['another V-bit of the same angle', V(60), V(60, { name: 'Other', diameter: '8' }), '0.7'],
    ['a 90° V-bit designed and cut', V(90), V(90, { name: 'Other' }), '0.7'],
    ['an angle within the tolerance', V(60), V(60.4), '0.7'],
    ['a hairline, whose width hardly differs', V(60), V(65), '0.2'],
  ])('is none for %s', async (_, designed, cutWith, depth) => {
    const { s } = await planned(designed, cutWith, line(depth))
    expect(s.findings('plan.vBitAngle')).toEqual([])
  })

  it('is none on a chamfer, which refuses the bit itself', async () => {
    const s = await skinSheet()
    const [a, b] = [await library(s, V(90)), await library(s, V(60))]
    await s.outline([100, 60], 100, 60)
    await s.run('design.chamfer.add', {
      partId: s.partId,
      edgeOf: s.d.doc.parts[s.partId]!.operations[0]!.id,
      width: '0.5',
    })
    const id = s.d.doc.parts[s.partId]!.operations.at(-1)!.id
    await s.run('design.operation.tool.set', {
      partId: s.partId,
      operationId: id,
      tool: { kind: 'specific', toolLibraryItemId: a },
    })
    await s.planIt()
    const op = s
      .plan(s.planId)
      .setups.flatMap((x) => x.operations)
      .find((o) => o.designOperationIds.includes(id))!
    await s.run('plan.tool.assign', {
      planId: s.planId,
      planOperationId: op.id,
      toolLibraryItemId: b,
    })
    expect(s.findings('plan.vBitAngle')).toEqual([])
    expect(s.findings('plan.check').map((w) => w.rule)).toContain('angle')
  })
})
