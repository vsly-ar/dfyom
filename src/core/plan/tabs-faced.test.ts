// @module-tag heavy
// DF971: tabs over a bottom another setup cuts up, before or after them
// (docs/modes/plan-v0.2.md#material-removed-by-earlier-setups). Both setups' exported programs are
// swept (`cut`); what stays at the tabs is what holds the part.
import { describe, expect, it } from 'vitest'
import { cut, rect, SHEET, skinSheet, type Sheet, type SkinSheet } from './skin.fixture'

const T = SHEET.thickness
const TAB = 1.2
const tabs = { count: '4', width: '8 mm', thickness: '1.2 mm' }

interface Options {
  frame?: boolean
  /** Depth of a facing of the bottom (mm). */
  face?: number
  /** Depth of a bottom pocket over the part and 3 mm of its slot at both ends (mm). */
  pocket?: number
  topFirst?: boolean
  extra?: object
}

async function sheet(o: Options): Promise<SkinSheet & { clearId: string | undefined }> {
  const s = await skinSheet()
  const partId = s.partId
  if (o.frame === true)
    await s.run('design.part.update', {
      partId,
      frame: { size: ['80 mm', '60 mm'], at: ['60 mm', '30 mm'] },
    })
  const on = 'stock.bottom'
  let clear: unknown
  if (o.face !== undefined)
    clear = await s.run('design.facing.add', { partId, on, depth: `${o.face} mm` })
  if (o.pocket !== undefined)
    clear = await s.run('design.pocket.add', {
      partId,
      on,
      shape: { ...rect([100, 60], 86, 30), cornerRadius: '4 mm' },
      depth: `${o.pocket} mm`,
    })
  const at = o.frame === true ? ([40, 30] as const) : ([100, 60] as const)
  await s.outline(at, 80, 60, { skin: null, tabs, ...o.extra })
  await s.planIt()
  if (o.topFirst === true)
    await s.run('plan.setup.move', { planId: s.planId, setupId: setup(s, 'Top').id, toIndex: 0 })
  return Object.assign(s, { clearId: (clear as { operationId: string } | undefined)?.operationId })
}

const setup = (s: SkinSheet, name: string) => s.plan(s.planId).setups.find((x) => x.name === name)!

/** The columns of the tabs (the top neither raw nor cut to full depth): least and most material,
 * in the slot and against the part's own bottom beside it. */
function tabOf(c: Sheet) {
  const all: number[] = []
  let count = 0
  for (let x = 55.25; x < 145; x += 0.5)
    for (let y = 25.25; y < 95; y += 0.5) {
      if (x > 60 && x < 140 && y > 30 && y < 90) continue
      const z = c.top(x, y)
      if (z > -1e-6 || z <= -T) continue
      count++
      const [px, py] = [Math.min(139.25, Math.max(60.75, x)), Math.min(89.25, Math.max(30.75, y))]
      all.push(Math.min(z - c.bottom(x, y), z - c.bottom(px, py)))
    }
  expect(count).toBeGreaterThan(300)
  return { least: +Math.min(...all).toFixed(6), most: +Math.max(...all).toFixed(6) }
}

const gone = (s: SkinSheet) => s.findings('plan.tabsGone')
const places: [string, Options, (depth: number) => Options][] = [
  ['the whole bottom', {}, (face) => ({ face })],
  ['inside the part frame', { frame: true }, (face) => ({ face })],
]

describe('tabs as thick as set at the end (DF971)', () => {
  it.each(places)('faced before, %s', async (_, o, clear) => {
    const s = await sheet({ ...o, ...clear(0.5) })
    expect(setup(s, 'Top')).toBe(s.plan(s.planId).setups[1])
    // in the frame it was 0.7: the worker dropped the lift
    expect(tabOf(await cut(s))).toEqual({ least: TAB, most: TAB })
    expect(gone(s)).toEqual([])
  })

  it.each(places)('faced after, %s: thicker in between', async (_, o, clear) => {
    const s = await sheet({ ...o, ...clear(0.5), topFirst: true })
    expect(tabOf(await cut(s, false, 'Top'))).toEqual({ least: TAB + 0.5, most: TAB + 0.5 })
    const c = await cut(s)
    expect(tabOf(c)).toEqual({ least: TAB, most: TAB })
    expect(c.pieces).toBe(1)
    expect(gone(s)).toEqual([])
  })

  it('nothing cut from the other side: as before', async () => {
    const c = await cut(await sheet({}))
    expect(tabOf(c)).toEqual({ least: TAB, most: TAB })
  })

  it('a general outline (the region generator), faced after', async () => {
    const shape = { ...rect([100, 60], 80, 60), cornerRadius: '0 mm', rotation: '0' }
    const s = await skinSheet()
    const partId = s.partId
    await s.run('design.facing.add', { partId, on: 'stock.bottom', depth: '0.5 mm' })
    await s.run('design.shape.add', { partId, items: [{ ...shape, center: ['0', '0'] }] })
    await s.run('design.profile.add', {
      partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['100 mm', '60 mm'] },
      slotWidth: '6 mm',
      tabs,
    })
    await s.planIt()
    await s.run('plan.setup.move', { planId: s.planId, setupId: setup(s, 'Top').id, toIndex: 0 })
    expect(tabOf(await cut(s))).toEqual({ least: TAB, most: TAB })
  })
})

describe('no room for the tabs', () => {
  const depth = (left: number) => +(T - left).toFixed(3)

  it.each([
    ['before, inside the part frame', { frame: true }],
    ['after, inside the part frame', { frame: true, topFirst: true }],
    ['after, the whole bottom', { topFirst: true }],
  ])('%s: said up to the tabs’ thickness, kept from just above it', async (_, o) => {
    for (const left of [1, 1.195, 1.2]) {
      const s = await sheet({ ...o, face: depth(left) })
      expect(gone(s)).toMatchObject([
        { severity: 'warning', params: { holds: 0, tabs: 4, count: 4, thickness: TAB } },
      ])
      expect(gone(s)[0]!.params?.['left']).toBeCloseTo(left, 9)
    }
    for (const left of [1.205, 1.21, 1.215]) {
      const s = await sheet({ ...o, face: depth(left) })
      expect(gone(s)).toEqual([])
      expect(tabOf(await cut(s)).least).toBeCloseTo(TAB, 6)
    }
  })

  it('the swept tabs are off where it is said', async () => {
    const c = await cut(await sheet({ topFirst: true, face: depth(1.2) }))
    expect(tabOf(c).least).toBeLessThan(0)
    expect(c.pieces).toBeGreaterThan(1)
  })

  it('before, the whole bottom: the slot’s bottom is as high, so no tab is cut off', async () => {
    const s = await sheet({ face: depth(1.2) })
    expect(gone(s)).toEqual([])
    expect((await cut(s)).pieces).toBe(1)
  })

  it('only the tabs a pocket reaches count', async () => {
    const s = await sheet({ pocket: 5 })
    expect(gone(s)).toMatchObject([{ params: { holds: 0, tabs: 2, count: 4 } }])
  })

  it('thick tabs a little too high end thinner, not off', async () => {
    const s = await sheet({
      frame: true,
      face: 0.5,
      extra: { tabs: { ...tabs, thickness: '5.8 mm' } },
    })
    expect(gone(s)[0]!.params?.['holds']).toBeCloseTo(5.3, 9)
    expect(gone(s)[0]!.message).toContain('hold with 5.3 mm')
  })

  it('held on tape where they go: nothing to say', async () => {
    const s = await sheet({ face: 5, topFirst: true })
    expect(gone(s)).toHaveLength(1)
    const set = async (name: string) =>
      s.run('plan.workholding.set', {
        planId: s.planId,
        setupId: setup(s, name).id,
        items: [{ kind: 'surface', type: 'tape' }],
      })
    // the tape of the other setup is off by then
    await set('Top')
    expect(gone(s)).toHaveLength(1)
    await set('Bottom')
    expect(gone(s)).toEqual([])
  })
})

describe('cuts from the tabs’ own side (DF1640)', () => {
  const at = [60, 60] as const
  /** A cut across the outline's left edge, where a tab stands (positions from the corner). */
  async function crossed(command: string, args: object) {
    const s = await skinSheet()
    const partId = s.partId
    const made = (await s.run(command, { partId, ...args })) as { operationId: string }
    await s.outline([100, 60], 80, 60, { skin: null, tabs })
    await s.planIt()
    return { s, id: made.operationId }
  }
  const pocket = (y: number, depth: string) => ({
    shape: { ...rect([at[0], y], 20, 16), cornerRadius: '4 mm' },
    depth,
  })

  it('a pocket, a hole and an opening through a tab are said, a shallow or a clear one not', async () => {
    // where the tabs stand
    const plain = await cut(await sheet({}))
    const tabY = Array.from({ length: 60 }, (_, i) => 31 + i).filter((y) => {
      const z = plain.top(57, y)
      return z > -T + 1e-6 && z < -1e-6
    })
    expect(tabY.length).toBeGreaterThan(3)
    const y = tabY[Math.floor(tabY.length / 2)]!
    const far = y > 60 ? y - 22 : y + 22
    const deep = await crossed('design.pocket.add', pocket(y, '5.5 mm'))
    expect(gone(deep.s)).toMatchObject([
      { severity: 'warning', params: { tabs: 1, count: 4, by: deep.id } },
    ])
    expect(gone(deep.s)[0]!.params?.['holds']).toBeCloseTo(0.5, 6)
    const hole = await crossed('design.drilling.add', {
      center: ['57 mm', `${y} mm`],
      diameter: '8 mm',
      bottom: 'through',
    })
    expect(gone(hole.s)).toMatchObject([{ params: { holds: 0, tabs: 1, by: hole.id } }])
    expect(gone((await crossed('design.pocket.add', pocket(y, '4 mm'))).s)).toEqual([])
    expect(gone((await crossed('design.pocket.add', pocket(far, '5.5 mm'))).s)).toEqual([])
  })
})

describe('what the bottom’s cut is in the plan', () => {
  const skin = { skin: { thickness: '0.3 mm' }, tabs: undefined }
  const least = async (s: SkinSheet) => {
    const c = await cut(s, false, 'Top')
    return +(c.top(57, 60) - c.bottom(57, 60)).toFixed(6)
  }

  it('disabled: no extra height, tabs and skin', async () => {
    for (const [extra, want] of [
      [{}, TAB],
      [skin, 0.3],
    ] as const) {
      const s = await skinSheet()
      const partId = s.partId
      await s.run('design.facing.add', { partId, on: 'stock.bottom', depth: '0.5 mm' })
      await s.outline([100, 60], 80, 60, { skin: null, tabs, ...extra })
      await s.run('design.part.update', { partId, disabled: ['facing1'] })
      await s.planIt()
      expect(s.plan(s.planId).setups.map((x) => x.name)).toEqual(['Top'])
      const c = await cut(s)
      if (want === TAB) expect(tabOf(c)).toEqual({ least: TAB, most: TAB })
      else expect(await least(s)).toBeCloseTo(want, 6)
    }
  })

  it('already cut, though its setup stands after: gone before the tabs and the skin', async () => {
    for (const extra of [{}, skin]) {
      const s = await sheet({ face: 0.5, topFirst: true, extra })
      // a skin its pass cuts does not count a later setup still to come
      if (extra === skin) expect(await least(s)).toBeCloseTo(0.3, 6)
      await s.run('design.part.update', { partId: s.partId, alreadyCut: [s.clearId!] })
      await s.run('project.apply', {})
      expect(s.plan(s.planId).setups.map((x) => x.name)).toEqual(['Top', 'Bottom'])
      // 0.5 of it is cut already (the served toolpath is a new one, not the one above)
      const top = setup(s, 'Top')
      const c = await cut(s, false, 'Top')
      expect(top.operations.length).toBeGreaterThan(0)
      if (extra === skin) expect(c.top(57, 60) - c.bottom(57, 60)).toBeCloseTo(0.8, 6)
      else expect(tabOf(c)).toEqual({ least: TAB + 0.5, most: TAB + 0.5 })
    }
  })
})
