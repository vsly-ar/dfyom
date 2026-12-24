// DF1410: a place that one operation leaves uncut is named only when no operation of the plan
// clears it to the needed depth. The exported program is swept through a height field, which knows
// nothing of the plan. Doc: docs/architecture/grbl.md#cut-by-another-operation-df1410
import { describe, expect, it } from 'vitest'
import { len, libraryInput } from '../library/library.fixture'
import type { PlanWarning } from './checks'
import { flat6 } from './plan.fixture'
import { Field, motions, skinSheet, type SkinSheet } from './skin.fixture'
import { uncutSummary } from './uncut-findings'

type At = readonly [number, number]

const endMill = async (s: SkinSheet, diameter: number) =>
  (
    (await s.run('library.tool.add', {
      values: libraryInput({
        ...flat6(),
        name: `Flat ${diameter}`,
        diameter: len(String(diameter)),
        presets: [],
      }),
    })) as { id: string }
  ).id

const box = (center: At, length: number, width: number, cornerRadius = 0) => ({
  kind: 'rectangle',
  center: center.map((v) => `${v} mm`),
  length: `${length} mm`,
  width: `${width} mm`,
  cornerRadius: `${cornerRadius} mm`,
})

async function pocket(s: SkinSheet, shape: object, diameter: number, more: object = {}) {
  const { operationId } = (await s.run('design.pocket.add', {
    partId: s.partId,
    shape,
    depth: '2 mm',
    ...more,
  })) as { operationId: string }
  await s.run('design.operation.tool.set', {
    partId: s.partId,
    operationId,
    tool: { kind: 'specific', toolLibraryItemId: await endMill(s, diameter) },
  })
  return operationId
}

/** Two 30 mm squares joined by a neck 4 mm wide (X 55 to 85 at Y 60): a Ø6 leaves the neck. */
async function dumbbell(s: SkinSheet) {
  const items = [box([40, 60], 30, 30, 4), box([70, 60], 40, 4), box([100, 60], 30, 30, 4)]
  const { shapeId } = (await s.run('design.shape.add', { partId: s.partId, items })) as {
    shapeId: string
  }
  return { kind: 'named', shapeId, center: ['70 mm', '60 mm'] }
}

const uncut = (s: SkinSheet): PlanWarning[] =>
  s.findings().filter((w) => ['plan.restMaterial', 'plan.workholding.unmachined'].includes(w.code))

/** A plan of the neck pocket and what `also` adds. */
async function withNeck(also: (s: SkinSheet) => Promise<unknown>): Promise<SkinSheet> {
  const s = await skinSheet()
  await pocket(s, await dumbbell(s), 6)
  await also(s)
  await s.planIt()
  return s
}

/** The findings before and after generating, and in the export, with the swept program. */
async function told(s: SkinSheet) {
  const before = uncut(s)
  const field = new Field(0.25)
  let exported: PlanWarning[] = []
  let first = true
  for (const setup of s.plan(s.planId).setups) {
    const e = await s.program({ setupId: setup.id })
    if (first) exported = [...e.warnings]
    if (first)
      for (const m of motions(e.lines)) {
        const r = radiusAt(e.lines, m.line)
        field.cut(m, r)
      }
    first = false
  }
  return { before, after: uncut(s), exported, field }
}

const radiusAt = (lines: readonly string[], line: number): number => {
  for (let i = line; i >= 0; i--) {
    const m = /^\(DFYOM TOOL CHANGE \d+: .*?, ([\d.]+) mm /.exec(lines[i]!)
    if (m !== null) return Number(m[1]) / 2
  }
  throw new Error('no tool')
}

const area = (w: PlanWarning | undefined) => Number(w?.params['area'])

describe('a neck one operation leaves (DF1410)', () => {
  it('is named when nothing else cuts it', async () => {
    const s = await withNeck(() => Promise.resolve())
    const { before, after, exported, field } = await told(s)
    for (const found of [before, after, exported.filter((w) => w.code === 'plan.restMaterial')]) {
      expect(found).toMatchObject([{ rule: 'restMaterial' }])
      expect(area(found[0])).toBeCloseTo(115.8, 0)
    }
    expect(field.at(70, 60)).toBe(0)
  })

  it.each([
    ['a pocket as deep', { depth: '2 mm' }],
    ['a deeper pocket', { depth: '4 mm' }],
  ])('is not named when %s clears it', async (_, more) => {
    const s = await withNeck((s) => pocket(s, box([70, 60], 40, 5, 2), 3, more))
    const { before, after, exported, field } = await told(s)
    expect(before).toEqual([])
    expect(after).toEqual([])
    expect(uncutSummary(s.plan(s.planId), exported)).toBeUndefined()
    for (const x of [57, 70, 83]) expect(field.at(x, 60)).toBeLessThanOrEqual(-2 + 1e-6)
  })

  it('is not named when a later operation cuts the same shape with a smaller tool', async () => {
    const s = await skinSheet()
    const shape = await dumbbell(s)
    await pocket(s, shape, 6)
    await pocket(s, shape, 3)
    await s.planIt()
    const { before, after, exported } = await told(s)
    expect(before).toEqual([])
    expect(after).toEqual([])
    expect(uncutSummary(s.plan(s.planId), exported)).toBeUndefined()
  })

  it('stays when the other one is too shallow', async () => {
    const s = await withNeck((s) => pocket(s, box([70, 60], 40, 5, 2), 3, { depth: '1.9 mm' }))
    const { before, after, field } = await told(s)
    for (const found of [before, after]) {
      expect(found).toHaveLength(1)
      expect(area(found[0])).toBeCloseTo(115.8, 0)
    }
    expect(field.at(70, 60)).toBeCloseTo(-1.9, 6)
  })

  it('stays with the smaller area and its own place when the other cuts a part of it', async () => {
    // X 50 to 70: half of the neck
    const s = await withNeck((s) => pocket(s, box([60, 60], 20, 5, 2), 3))
    const { before, after, field } = await told(s)
    for (const found of [before, after]) {
      expect(found).toHaveLength(1)
      expect(area(found[0])).toBeGreaterThan(50)
      expect(area(found[0])).toBeLessThan(66)
      expect(Number(found[0]!.params['u'])).toBeGreaterThan(72)
    }
    expect(field.at(77, 60)).toBe(0)
  })

  it('stays whole when the other one only touches it', async () => {
    const s = await withNeck((s) => pocket(s, box([70, 66], 20, 8, 3), 3))
    const { before, after } = await told(s)
    for (const found of [before, after]) expect(area(found[0])).toBeCloseTo(115.8, 0)
  })

  it('stays when the other tool does not fit there either', async () => {
    // a Ø5 in the same shape: the neck is 4 mm wide
    const s = await skinSheet()
    const shape = await dumbbell(s)
    await pocket(s, shape, 6)
    await pocket(s, shape, 5)
    await s.planIt()
    const { before, after } = await told(s)
    for (const found of [before, after]) expect(found.map((w) => w.rule)).toHaveLength(2)
  })

  /** A Ø6 slot over the whole neck, along the top of an outline (Y 57 to 63; from the bottom the same). */
  const outline = async (s: SkinSheet, more: object) => {
    const { operationId } = (await s.run('design.profile.add', {
      partId: s.partId,
      shape: box([70, 45], 60, 24),
      slotWidth: '6 mm',
      tabs: { count: '0' },
      ...more,
    })) as { operationId: string }
    await s.run('design.operation.tool.set', {
      partId: s.partId,
      operationId,
      tool: { kind: 'specific', toolLibraryItemId: await endMill(s, 6) },
    })
  }

  it.each([
    ['a cut through the stock', 'stock.top', {}, 0],
    ['a groove less deep', 'stock.top', { depth: '1.5 mm' }, 1],
    ['a cut through from the opposite face', 'stock.bottom', {}, 0],
    [
      'a groove from the opposite face that does not come through',
      'stock.bottom',
      { depth: '5.5 mm' },
      1,
    ],
  ] as const)('with %s', async (_, on, more, named) => {
    const s = await withNeck((s) => outline(s, { on, ...more }))
    const { before, after } = await told(s)
    expect([before.length, after.length]).toEqual([named, named])
  })

  it('counts one that is already cut, not one that is disabled', async () => {
    const s = await withNeck((s) => pocket(s, box([70, 60], 40, 5, 2), 3))
    await s.run('plan.update', { planId: s.planId, disabled: ['pocket2'] })
    expect(uncut(s)).toHaveLength(1)
    await s.run('plan.update', { planId: s.planId, disabled: [] })
    expect(uncut(s)).toEqual([])
    await s.run('design.part.update', { partId: s.partId, alreadyCut: ['pocket2'] })
    await s.run('project.apply', {})
    expect(uncut(s)).toEqual([])
    const e = await s.program()
    expect(uncutSummary(s.plan(s.planId), e.warnings)).toBeUndefined()
  })
})

describe('a whole region one operation leaves (DF1410)', () => {
  /** A circle of 10 mm and one of 5 mm, which a Ø6 does not enter; and what `also` adds. */
  const circles = async (more: { depth: string; size: At; at?: At }) => {
    const s = await skinSheet()
    const circle = (x: number, d: number) => ({
      kind: 'circle',
      center: [`${x} mm`, '60 mm'],
      diameter: `${d} mm`,
    })
    const { shapeId } = (await s.run('design.shape.add', {
      partId: s.partId,
      items: [circle(40, 10), circle(80, 5)],
    })) as { shapeId: string }
    await pocket(s, { kind: 'named', shapeId, center: ['58.75 mm', '60 mm'] }, 6)
    await pocket(s, box(more.at ?? [80, 60], ...more.size, 2), 3, { depth: more.depth })
    await s.planIt()
    return s
  }

  it.each([
    ['is not named when another one clears it', { depth: '2 mm', size: [8, 8] }, 0],
    ['stays when the other is less deep', { depth: '1.5 mm', size: [8, 8] }, 1],
    ['stays when the other cuts most of it', { depth: '2 mm', size: [8, 8], at: [83, 60] }, 1],
  ] as const)('%s', async (_, more, named) => {
    const s = await circles(more)
    const { before, after } = await told(s)
    expect(before.map((w) => w.rule)).toEqual(named === 0 ? [] : ['regionUncut'])
    expect(after.map((w) => w.rule)).toEqual(named === 0 ? [] : ['regionUncut'])
  })
})

describe('material under a clamp (DF1410)', () => {
  const clamp = {
    kind: 'toeClamp',
    edge: 'uMin',
    at: '60',
    grip: '10',
    width: '10',
    reach: '10',
    top: '8',
  }
  const clamped = async (s: SkinSheet, setup = 0) =>
    s.run('plan.workholding.set', {
      planId: s.planId,
      setupId: s.plan(s.planId).setups[setup]!.id,
      items: [clamp],
    })

  it('is named once, not for the roughing pass too', async () => {
    const s = await skinSheet()
    await pocket(s, box([30, 60], 60, 60, 4), 3)
    const six = await endMill(s, 6)
    await s.planIt()
    await s.run('plan.operation.update', {
      planId: s.planId,
      planOperationId: s.plan(s.planId).setups[0]!.operations[0]!.id,
      passes: [{ type: 'rough', tool: six }],
    })
    await clamped(s)
    const { before, after, exported } = await told(s)
    for (const found of [before, after, exported.filter((w) => /unmachined$/.test(w.code))]) {
      expect(found).toHaveLength(1)
      expect(found[0]!.message).not.toContain('roughing')
    }
    expect(uncutSummary(s.plan(s.planId), exported)?.count).toBe(1)
  })

  it('is not named when another setup cuts it, and is when the clamp stays there', async () => {
    const s = await skinSheet()
    const shape = box([30, 60], 60, 60, 4)
    await pocket(s, shape, 3)
    await pocket(s, shape, 3)
    await s.planIt()
    const [setup] = s.plan(s.planId).setups
    await s.run('plan.setup.split', {
      planId: s.planId,
      setupId: setup!.id,
      planOperationIds: [setup!.operations[1]!.id],
    })
    await clamped(s)
    const held = () => s.findings('plan.workholding.unmachined')
    expect(held()).toEqual([])
    await clamped(s, 1)
    expect(held()).toHaveLength(2)
  })
})
