// @module-tag heavy
// DF964: an onion skin after an earlier setup cut the bottom up (docs/modes/onion-skin.md#geometry).
// Both setups' programs are swept, each through a field of its own face, and what stays between the
// two is the skin really left: at the slot, and against the part's own bottom beside it.
import { describe, expect, it } from 'vitest'
import { partGeometryInput } from '../design/load'
import { parameterChecks } from '../geometry/dfm'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { frameMap } from '../geometry/through-depth'
import { planOperationInputs } from './inputs'
import { addRoughPass } from './plan.fixture'
import {
  Field,
  motions,
  rect,
  SHEET,
  skinPauseLine,
  skinSheet,
  type SkinSheet,
} from './skin.fixture'

const T = SHEET.thickness
const SKIN = 0.3
const toBottom = frameMap('+z', '-z', SHEET)

const radiusAt = (lines: readonly string[], line: number): number => {
  for (let i = line; i >= 0; i--) {
    const m = /^\(DFYOM TOOL CHANGE \d+: .*?, ([\d.]+) mm /.exec(lines[i]!)
    if (m !== null) return Number(m[1]) / 2
  }
  throw new Error('no tool')
}

/** Material between the two faces at (x, y) (mm, ≤ 0: cut through), and the bottom's height. */
interface Sheet {
  left(x: number, y: number): number
  bottom(x: number, y: number): number
  top(x: number, y: number): number
  /** Pieces the stock is in. */
  pieces: number
}

/** Both programs cut: the top one up to its skin pass, or all of it (`whole`); `only`: one of them. */
async function cut(s: SkinSheet, whole = false, only?: 'Top' | 'Bottom'): Promise<Sheet> {
  const face = { Top: new Field(), Bottom: new Field() }
  for (const x of s.plan(s.planId).setups) {
    const e = await s.program({ setupId: x.id })
    const pause = skinPauseLine(e.lines)
    const until = x.name === 'Top' && !whole && pause > 0 ? pause : Infinity
    if (only !== undefined && x.name !== only) continue
    for (const m of motions(e.lines))
      if (m.line < until) face[x.name as 'Top' | 'Bottom'].cut(m, radiusAt(e.lines, m.line))
  }
  const top = (x: number, y: number) => face.Top.at(x, y)
  const bottom = (x: number, y: number) => {
    const [u, v] = toBottom.at([x, y])
    return -T - face.Bottom.at(u, v)
  }
  const left = (x: number, y: number) => top(x, y) - bottom(x, y)
  const both = new Field()
  for (let j = 0; j < both.ny; j++)
    for (let i = 0; i < both.nx; i++)
      if (left((i + 0.5) * both.cell, (j + 0.5) * both.cell) <= 1e-6) both.z[j * both.nx + i] = -T
  return { left, bottom, top, pieces: both.pieces().sizes.filter((n) => n > 20).length }
}

/** The part 80 × 60 at (100, 60), its slot 6 wide: the least and most skin, and that at its wall. */
function skinOf(c: Sheet) {
  const slot: number[] = []
  const wall: number[] = []
  for (let x = 55.25; x < 145; x += 0.5)
    for (let y = 25.25; y < 95; y += 0.5) {
      if (x > 60 && x < 140 && y > 30 && y < 90) continue
      if (c.top(x, y) > -1) continue // the slot's round corners
      slot.push(c.left(x, y))
      const at = [Math.min(139.25, Math.max(60.75, x)), Math.min(89.25, Math.max(30.75, y))]
      wall.push(c.top(x, y) - c.bottom(at[0]!, at[1]!))
    }
  expect(slot.length).toBeGreaterThan(3000)
  return {
    least: Math.min(...slot, ...wall),
    most: Math.max(...slot, ...wall),
    wall: [Math.min(...wall), Math.max(...wall)],
  }
}

interface Options {
  frame?: boolean
  face?: string
  /** A bottom pocket `length` × 30 in the middle of the part. */
  pocket?: { length: number; depth: string }
  extra?: object
}

/** The sheet with its bottom cut, then the skinned outline from the top. */
async function sheet(o: Options): Promise<SkinSheet> {
  const s = await skinSheet()
  const partId = s.partId
  if (o.frame === true)
    await s.run('design.part.update', {
      partId,
      frame: { size: ['80 mm', '60 mm'], at: ['60 mm', '30 mm'] },
    })
  if (o.face !== undefined)
    await s.run('design.facing.add', { partId, on: 'stock.bottom', depth: o.face })
  if (o.pocket !== undefined)
    await s.run('design.pocket.add', {
      partId,
      on: 'stock.bottom',
      shape: { ...rect([100, 60], o.pocket.length, 30), cornerRadius: '4 mm' },
      depth: o.pocket.depth,
    })
  // in a framed part, positions count from its frame
  await s.outline(o.frame === true ? [40, 30] : [100, 60], 80, 60, o.extra)
  await s.planIt()
  return s
}

const region2d = nodeRegion2d()
const inputsOf = (s: SkinSheet) =>
  expectOk(planOperationInputs(s.d.doc, s.planId, undefined, region2d))

describe('the skin left after an earlier setup (DF964)', () => {
  it('a facing inside the part frame: as thick as set at the part, nowhere thinner', async () => {
    const s = await sheet({ frame: true, face: '0.5 mm' })
    expect(s.plan(s.planId).setups.map((x) => x.name)).toEqual(['Bottom', 'Top'])
    const c = await cut(s)
    // it was −0.2: cut through, the part loose before the pause
    const k = skinOf(c)
    expect(k.least).toBeCloseTo(SKIN, 6)
    expect(k.wall[0]).toBeCloseTo(SKIN, 6)
    expect(k.wall[1]).toBeCloseTo(SKIN, 6)
    // the waste still on the raw bottom keeps what the facing did not take
    expect(k.most).toBeCloseTo(SKIN + 0.5, 6)
    expect(c.pieces).toBe(1)
    // the skin pass frees the part
    expect((await cut(s, true)).pieces).toBe(2)
  })

  it('the whole bottom faced: the through depth has it, no lift on top', async () => {
    const s = await sheet({ face: '0.5 mm' })
    const k = skinOf(await cut(s))
    expect([k.least, k.most].map((v) => +v.toFixed(6))).toEqual([SKIN, SKIN])
    expect(inputsOf(s).every((i) => i.tabLifts === undefined)).toBe(true)
  })

  it('no earlier setup: as before', async () => {
    const s = await sheet({})
    const k = skinOf(await cut(s))
    expect([k.least, k.most].map((v) => +v.toFixed(6))).toEqual([SKIN, SKIN])
    expect(inputsOf(s).every((i) => i.tabLifts === undefined)).toBe(true)
  })

  it.each([
    ['up to the outline', 80],
    ['into part of the slot', 86],
  ])('a bottom pocket %s: never thinner, thicker elsewhere', async (_, length) => {
    const s = await sheet({ pocket: { length, depth: '0.5 mm' } })
    const k = skinOf(await cut(s))
    expect(k.least).toBeCloseTo(SKIN, 6)
    expect(k.most).toBeCloseTo(SKIN + 0.5, 6)
  })

  it('a deep one: the skin pass takes the thick skin in levels of its stepdown', async () => {
    const s = await sheet({ pocket: { length: 80, depth: '3 mm' } })
    expect(skinOf(await cut(s)).least).toBeCloseTo(SKIN, 6)
    const top = s.plan(s.planId).setups.find((x) => x.name === 'Top')!
    const e = await s.program({ setupId: top.id })
    const z = (after: boolean) =>
      motions(e.lines)
        .filter((m) => !m.rapid && m.line > skinPauseLine(e.lines) === after)
        .filter((m) => Math.abs(m.points[0]![2] - m.points.at(-1)![2]) < 1e-9)
        .map((m) => m.points[0]![2])
    expect(Math.min(...z(false))).toBeCloseTo(-2.7, 6)
    const down = [...new Set(z(true).map((v) => +v.toFixed(4)))]
      .filter((v) => v < -2.7)
      .sort((a, b) => b - a)
      .map((v, i, all) => (all[i - 1] ?? -2.7) - v)
    expect(down.length).toBeGreaterThan(1)
    const stepdown = inputsOf(s).find((i) => i.planOperationId.endsWith('_skin'))!.feeds.fields
      .stepdown
    expect(Math.max(...down)).toBeLessThanOrEqual(stepdown.unwrap().value + 1e-3)
    expect((await cut(s, true)).pieces).toBe(2)
  })

  it('freed by hand (no skin pass): the same skin', async () => {
    const extra = { skin: { thickness: '0.3 mm', pass: false } }
    const k = skinOf(await cut(await sheet({ frame: true, face: '0.5 mm', extra })))
    expect(k.least).toBeCloseTo(SKIN, 6)
    expect(k.wall[1]).toBeCloseTo(SKIN, 6)
  })

  it('the plan’s setup order counts: the top first leaves the skin on the raw bottom', async () => {
    const s = await sheet({ frame: true, face: '0.5 mm' })
    const top = s.plan(s.planId).setups.find((x) => x.name === 'Top')!.id
    await s.run('plan.setup.move', { planId: s.planId, setupId: top, toIndex: 0 })
    const e = await s.program({ setupId: top })
    const before = motions(e.lines).filter((m) => m.line < skinPauseLine(e.lines))
    expect(Math.min(...before.flatMap((m) => m.points.map((p) => p[2])))).toBeCloseTo(-T + SKIN, 6)
  })

  it('a skin cut from the bottom, the top machined first against the default order', async () => {
    const s = await skinSheet()
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.top', depth: '0.5 mm' })
    await s.outline([100, 60], 80, 60, { on: 'stock.bottom' })
    await s.planIt()
    const find = (name: string) => s.plan(s.planId).setups.find((x) => x.name === name)!.id
    await s.run('plan.setup.move', { planId: s.planId, setupId: find('Top'), toIndex: 0 })
    const e = await s.program({ setupId: find('Bottom') })
    const before = motions(e.lines).filter((m) => m.line < skinPauseLine(e.lines))
    // the top face is at 5.5 mm from here: it was cut to 5.7, through the part
    const low = Math.min(...before.flatMap((m) => m.points.map((p) => p[2])))
    expect(low).toBeCloseTo(-(T - 0.5 - SKIN), 6)
  })

  it('a roughing pass stops above the lifted skin', async () => {
    const s = await sheet({ frame: true, face: '0.5 mm' })
    const top = s.plan(s.planId).setups.find((x) => x.name === 'Top')!
    const op = top.operations[0]!
    const owner = op.designOperationIds[0]!
    await addRoughPass(s, s.planId, [op.id])
    const rough = inputsOf(s).find((i) => i.operations[0]?.id === `${owner}_roughing`)!
    expect(rough.roughingFloor).toBeCloseTo(0.5 + SKIN, 9)
    expect(skinOf(await cut(s)).least).toBeCloseTo(SKIN, 6)
  })

  it('beside a tabbed opening: each holds with its own thickness', async () => {
    const s = await skinSheet()
    const partId = s.partId
    await s.run('design.pocket.add', {
      partId,
      on: 'stock.bottom',
      shape: { ...rect([100, 60], 80, 60), cornerRadius: '4 mm' },
      depth: '0.5 mm',
    })
    await s.outline([100, 60], 30, 20, {
      side: 'inside',
      skin: null,
      tabs: { count: '2', width: '6 mm', thickness: '1.2 mm' },
    })
    await s.outline([100, 60], 80, 60)
    await s.planIt()
    const c = await cut(s)
    expect(skinOf(c).least).toBeCloseTo(SKIN, 6)
    const tab: number[] = []
    for (let x = 85.25; x < 115; x += 0.5)
      for (let y = 50.25; y < 70; y += 0.5)
        if (c.left(x, y) > 0 && c.top(x, y) < -1) tab.push(c.left(x, y))
    expect(Math.min(...tab)).toBeCloseTo(1.2, 6)
  })
})

/** The top machined first, against the default order. */
async function topFirst(o: Options): Promise<SkinSheet> {
  const s = await sheet(o)
  const top = s.plan(s.planId).setups.find((x) => x.name === 'Top')!.id
  await s.run('plan.setup.move', { planId: s.planId, setupId: top, toIndex: 0 })
  return s
}
const byHand = { skin: { thickness: '0.3 mm', pass: false } }

describe('a later setup cuts the bottom', () => {
  it.each([
    ['the whole bottom', {}],
    ['the bottom inside the part frame', { frame: true }],
  ])('a skin that stays: thicker in between, as set after facing %s', async (_, o) => {
    const s = await topFirst({ ...o, face: '0.5 mm', extra: byHand })
    const between = skinOf(await cut(s, false, 'Top'))
    expect([between.least, between.most].map((v) => +v.toFixed(6))).toEqual([0.8, 0.8])
    const end = skinOf(await cut(s))
    expect(end.least).toBeCloseTo(SKIN, 6)
    expect(end.wall[1]).toBeCloseTo(SKIN, 6)
    expect((await cut(s)).pieces).toBe(1)
  })

  it('with a skin pass: as set until it, then free before the facing, which the plan says', async () => {
    const s = await topFirst({ face: '0.5 mm' })
    const between = skinOf(await cut(s, false, 'Top'))
    expect([between.least, between.most].map((v) => +v.toFixed(6))).toEqual([SKIN, SKIN])
    expect((await cut(s, true, 'Top')).pieces).toBe(2)
    expect(s.findings('plan.cutoutBeforeSetup')).toHaveLength(1)
  })

  it('with its skin pass switched off the skin stays too', async () => {
    const s = await topFirst({ face: '0.5 mm' })
    const top = s.plan(s.planId).setups.find((x) => x.name === 'Top')!
    const pass = top.passes.find((p) => p.type === 'skin')!
    await s.run('plan.operation.update', {
      planId: s.planId,
      planOperationId: top.operations[0]!.id,
      passes: [{ id: pass.id, enabled: false }],
    })
    expect(skinOf(await cut(s, false, 'Top')).least).toBeCloseTo(0.8, 6)
    expect(skinOf(await cut(s)).least).toBeCloseTo(SKIN, 6)
  })
})

describe('no room for the skin', () => {
  const places: [string, Options, (d: string) => Options][] = [
    ['a facing in the part frame', { frame: true }, (d) => ({ face: d })],
    ['a facing of the whole bottom', {}, (d) => ({ face: d })],
    ['a pocket up to the outline', {}, (d) => ({ pocket: { length: 80, depth: d } })],
    ['a pocket into the slot', {}, (d) => ({ pocket: { length: 86, depth: d } })],
  ]
  const at = (left: number) => `${+(T - left).toFixed(3)} mm`
  const gone = (s: SkinSheet) => s.findings('plan.skinGone')
  const thick = (s: SkinSheet) =>
    parameterChecks(expectOk(partGeometryInput(s.d.doc, s.partId, region2d)), {
      tools: [],
      unitSystem: 'metric',
      region2d,
    }).filter((w) => w.code === 'dfm.skinThick')

  it.each(places)('%s: said from the skin’s thickness down, not above it', async (_, o, clear) => {
    for (const left of [0.2, 0.295, 0.3]) {
      const s = await sheet({ ...o, ...clear(at(left)) })
      expect(gone(s)).toMatchObject([{ severity: 'warning', params: { thickness: SKIN } }])
      expect(gone(s)[0]!.params?.['left']).toBeCloseTo(left, 9)
      expect(thick(s)).toHaveLength(1)
    }
    // either side of thickness + MIN_THROUGH
    for (const left of [0.305, 0.309, 0.311, 0.315]) {
      const s = await sheet({ ...o, ...clear(at(left)) })
      expect([...gone(s), ...thick(s)]).toEqual([])
    }
  })

  it.each(places.filter(([name]) => name.includes('pocket') || name.includes('frame')))(
    '%s: the program keeps the skin as soon as nothing is said',
    async (_, o, clear) => {
      const s = await sheet({ ...o, ...clear(at(0.305)) })
      const c = await cut(s)
      // a cut this shallow (0.005) is under `skinOf`'s: read at the part's wall
      expect(c.top(57, 60) - c.bottom(60.75, 60)).toBeCloseTo(SKIN, 6)
    },
  )

  it('a pocket through the stock: said too', async () => {
    const s = await sheet({ pocket: { length: 86, depth: '5.995 mm' } })
    expect(gone(s)).toMatchObject([{ params: { left: 0 } }])
  })
})
