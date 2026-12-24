// DF988: a metal face that stays is finished one way in rows 40 % of the tool apart
// (docs/modes/plan-v0.1.md#a-face-that-stays-df988), read off the program; what an existing plan
// does is left alone and said. DF1002: only the floor level is One way, by the floor pass's own
// pattern (#the-floor-levels-own-pattern-df1002).
import { describe, expect, it } from 'vitest'
import { libraryInput } from '../library/library.fixture'
import { motions, skinSheet, type SkinSheet } from './skin.fixture'
import type { PassDTO } from './plan.dto'
import { flat6 } from './plan.fixture'

const WOOD = { material: { name: 'Beech', class: 'hardwood' } }

async function faced(
  o: { depth?: string; stock?: object; more?: (s: SkinSheet) => Promise<unknown> } = {},
): Promise<SkinSheet> {
  const s = await skinSheet(o.stock === undefined ? {} : { stock: o.stock })
  await s.run('design.facing.add', { partId: s.partId, depth: o.depth ?? '0.4 mm' })
  await o.more?.(s)
  await s.planIt()
  return s
}

const ops = (s: SkinSheet) => s.plan(s.planId).setups.flatMap((v) => v.operations)
const passesOf = (s: SkinSheet, k = 0): PassDTO[] =>
  s
    .plan(s.planId)
    .setups.flatMap((v) => v.passes)
    .filter((p) => p.targets.some((t) => t.op === ops(s)[k]!.id))
/** Each pass: its type, its pattern (the floor pass's own, DF1002) and its stepover entered. */
const brief = (s: SkinSheet, k = 0) =>
  passesOf(s, k).map((p) => [
    p.type,
    p.type === 'floor' ? p.params.floorPattern : p.params.pattern,
    (p.feeds?.overrides?.stepover as { source: string } | undefined)?.source,
  ])
const edit = (s: SkinSheet, passes: object[], more: object = {}) =>
  s.run('plan.operation.update', {
    planId: s.planId,
    planOperationId: ops(s)[0]!.id,
    passes,
    ...more,
  })
const FINISHED = [
  ['clear', undefined, undefined],
  ['floor', 'oneWay', '2.4 mm'],
]
/** The facing as plans made before DF988 have it. */
const asBefore = (s: SkinSheet) =>
  edit(s, [
    { type: 'clear', params: { pattern: null } },
    { type: 'floor', remove: true },
  ])
const finding = (s: SkinSheet) => s.findings('plan.facingFinish')

/** The rows cut at depth `z`: each one's y and direction along x. */
async function rows(s: SkinSheet, z: number) {
  const { lines } = await s.program()
  return motions(lines)
    .filter((m) => !m.rapid)
    .flatMap((m) => {
      const [a, b] = [m.points[0]!, m.points.at(-1)!]
      const level = Math.abs(a[2] - z) < 1e-6 && Math.abs(b[2] - z) < 1e-6
      return level && Math.abs(b[0] - a[0]) > 100 ? [{ y: a[1], dir: Math.sign(b[0] - a[0]) }] : []
    })
}

describe('a new metal facing whose face stays (DF988)', () => {
  it('is finished one way, its last level 40 % of the tool apart', async () => {
    const s = await faced()
    expect(brief(s)).toEqual(FINISHED)
    const last = await rows(s, -0.4)
    expect(new Set(last.map((r) => r.dir)).size).toBe(1)
    const steps = last.slice(1).map((r, i) => Math.abs(r.y - last[i]!.y))
    expect(Math.max(...steps)).toBeLessThanOrEqual(2.4 + 1e-6)
    expect(Math.max(...steps)).toBeGreaterThan(2)
    // the level above keeps the facing's own stepover (the tool preset's 3 mm) and, DF1002, its
    // pattern: both ways
    const above = await rows(s, -0.2)
    expect(Math.abs(above[1]!.y - above[0]!.y)).toBeGreaterThan(2.9)
    expect(new Set(above.map((r) => r.dir)).size).toBe(2)
    expect(finding(s)).toEqual([])
  })

  it('also when the floor pass takes the whole depth', async () => {
    for (const depth of ['0.15 mm', '0.2 mm']) {
      const s = await faced({ depth })
      const z = -Number.parseFloat(depth)
      const last = await rows(s, z)
      const steps = last.slice(1).map((r, i) => Math.abs(r.y - last[i]!.y))
      expect(Math.max(...steps), depth).toBeLessThanOrEqual(2.4 + 1e-6)
      expect(new Set(last.map((r) => r.dir)).size, depth).toBe(1)
    }
  })

  it('not in wood', async () => {
    const s = await faced({ stock: WOOD })
    expect(brief(s)).toEqual([['clear', undefined, undefined]])
    expect(finding(s)).toEqual([])
  })

  it('not a face that a deeper facing cuts again', async () => {
    const again = await faced({
      more: (s) =>
        s.run('design.facing.add', {
          partId: s.partId,
          depth: '0.7 mm',
        }),
    })
    expect(brief(again, 1)).toEqual(FINISHED)
    expect(brief(again, 0).map((p) => p[0])).toEqual(['clear'])
    expect(finding(again)).toEqual([])
  })

  it('keeps a tool preset that steps less, and the inch units of the plan', async () => {
    const fine = await skinSheet()
    const item = fine.query('library.tool.get', { id: fine.tools.flat6 }) as {
      revision: number
      values: { presets: object[] }
    }
    const v = libraryInput(flat6()) as { presets: object[] }
    await fine.run('library.tool.update', {
      id: fine.tools.flat6,
      revision: item.revision,
      values: { ...v, presets: v.presets.map((p) => ({ ...p, stepover: '1.5 mm' })) },
    })
    await fine.run('design.facing.add', { partId: fine.partId, depth: '0.4 mm' })
    await fine.planIt()
    expect(brief(fine)).toEqual([FINISHED[0], ['floor', 'oneWay', undefined]])
    const inch = await skinSheet({ units: 'inch' })
    await inch.run('design.facing.add', { partId: inch.partId, depth: '0.4 mm' })
    await inch.planIt()
    expect(brief(inch)[1]![2]).toBe('0.094"')
  })

  it('follows a new tool until the stepover is entered', async () => {
    const s = await faced()
    const toolSnapshot = (d: string) =>
      s
        .plan(s.planId)
        .snapshots.find((x) => x.kind === 'tool' && (x.values as { name: string }).name === d)
    expect(toolSnapshot('Flat 6')).toBeDefined()
    await s.run('plan.tool.assign', {
      planId: s.planId,
      planOperationId: ops(s)[0]!.id,
      toolLibraryItemId: s.tools.flat4,
    })
    expect(brief(s)[1]).toEqual(['floor', 'oneWay', '1.6 mm'])
    await edit(s, [{ type: 'floor', feeds: { overrides: { stepover: '1.2 mm' } } }])
    await s.run('plan.tool.assign', {
      planId: s.planId,
      planOperationId: ops(s)[0]!.id,
      toolLibraryItemId: s.tools.flat6,
    })
    expect(brief(s)[1]).toEqual(['floor', 'oneWay', '1.2 mm'])
  })

  it('DF1002: a floor pattern the user sets is cut, and the clearing’s own is kept', async () => {
    const s = await faced()
    await edit(s, [{ type: 'floor', params: { floorPattern: 'zigzag' } }])
    expect(new Set((await rows(s, -0.4)).map((r) => r.dir)).size).toBe(2)
    expect(finding(s)).toEqual([])
    await edit(s, [
      { type: 'clear', params: { pattern: 'oneWay' } },
      { type: 'floor', params: { floorPattern: null } },
    ])
    // without its own, the floor level follows the clearing (DF988's plans)
    for (const z of [-0.2, -0.4])
      expect(new Set((await rows(s, z)).map((r) => r.dir)).size, `${z}`).toBe(1)
  })
})

describe('a plan made before DF988', () => {
  it('cuts what it did, through a rebuild, and says so', async () => {
    const s = await faced()
    await asBefore(s)
    const was = (await s.program()).lines
    expect(new Set((await rows(s, -0.4)).map((r) => r.dir)).size).toBe(2)
    const w = finding(s)
    expect(w).toMatchObject([
      {
        severity: 'info',
        rule: 'bothWays',
        planOperationId: ops(s)[0]!.id,
        field: 'strategy.pattern',
        params: { finish: 2.4 },
      },
    ])
    // another facing joins the plan: the first keeps its passes
    await s.run('design.facing.add', {
      partId: s.partId,
      on: 'stock.bottom',
      depth: '0.3 mm',
    })
    await s.run('project.apply', {})
    const top = s.plan(s.planId).setups.find((v) => v.name === 'Top')!
    expect((await s.program({ setupId: top.id })).lines.filter((l) => /^[XYZG]/.test(l))).toEqual(
      was.filter((l) => /^[XYZG]/.test(l)),
    )
  })

  it('its finding goes with the fix, or with a pattern the user chose', async () => {
    const s = await faced()
    await asBefore(s)
    // the fix (DF1002): a floor pass One way
    await edit(s, [
      {
        type: 'floor',
        enabled: true,
        params: { floorPattern: 'oneWay' },
        feeds: { overrides: { stepover: '2.4 mm' } },
      },
    ])
    expect(brief(s)).toEqual(FINISHED)
    expect(finding(s)).toEqual([])
    await asBefore(s)
    // DF988's own: the clearing One way
    await edit(s, [
      { type: 'clear', params: { pattern: 'oneWay' } },
      { type: 'floor', feeds: { overrides: { stepover: '2.4 mm' } } },
    ])
    expect(brief(s)).toEqual([
      ['clear', 'oneWay', undefined],
      ['floor', undefined, '2.4 mm'],
    ])
    expect(finding(s)).toEqual([])
    await asBefore(s)
    await edit(s, [{ type: 'clear', params: { pattern: 'zigzag' } }])
    expect(finding(s)).toEqual([])
  })

  it('a decorative pass finishes the face itself', async () => {
    const s = await faced()
    await asBefore(s)
    await edit(s, [{ type: 'raster' }])
    expect(finding(s)).toEqual([])
  })
})
