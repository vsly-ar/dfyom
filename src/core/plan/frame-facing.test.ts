// @module-tag heavy
// DF998: a facing over the whole part frame and the tabs or skin of the other face
// (docs/plans/proposal-stock-and-part.md#a-facing-and-the-hold-of-the-other-face-df998): how far it
// cuts past each side, read off the program, and what both setups leave, off their height fields.
import { describe, expect, it } from 'vitest'
import { frameMap } from '../geometry/through-depth'
import { cut, motions, SHEET, skinSheet, type Sheet, type SkinSheet } from './skin.fixture'

const TABS = { skin: null, tabs: { count: '4', width: '6 mm', thickness: '1.2 mm' } }
const SKIN = { skin: { thickness: '0.3 mm', pass: false } }

interface Case {
  hold?: object
  /** The frame's low corner; the part is 80 × 60 on the 200 × 120 sheet. */
  at?: [number, number]
  overshoot?: string
  topFirst?: boolean
  depth?: string
  /** A facing of this region (from the frame's corner) instead of the whole face. */
  region?: object
}

async function sheet(c: Case): Promise<SkinSheet> {
  const s = await skinSheet()
  const partId = s.partId
  const [x, y] = c.at ?? [60, 30]
  await s.run('design.part.update', {
    partId,
    frame: { size: ['80 mm', '60 mm'], at: [`${x} mm`, `${y} mm`] },
  })
  await s.run('design.facing.add', {
    partId,
    on: 'stock.bottom',
    depth: c.depth ?? '0.5 mm',
    ...(c.region === undefined ? {} : { region: { shape: c.region } }),
  })
  await s.outline([40, 30], 80, 60, c.hold ?? TABS)
  await s.planIt()
  const setups = s.plan(s.planId).setups
  if (c.topFirst === true)
    await s.run('plan.setup.move', {
      planId: s.planId,
      setupId: setups.find((v) => v.name === 'Top')!.id,
      toIndex: 0,
    })
  if (c.overshoot !== undefined) {
    const op = setups.find((v) => v.name === 'Bottom')!.operations[0]!
    await s.run('plan.operation.update', {
      planId: s.planId,
      planOperationId: op.id,
      passes: [{ type: 'clear', params: { overshoot: c.overshoot } }],
    })
  }
  return s
}

const toBottom = frameMap('+z', '-z', SHEET)
const closed = (s: SkinSheet) => s.findings('plan.facingClosed')

/** How far the facing cuts past the part's left, right, front and back (mm, on the stock). */
async function past(s: SkinSheet, [x0, y0]: [number, number] = [60, 30]): Promise<number[]> {
  const c = await cut(s, false, 'Bottom')
  const [x, y]: [number[], number[]] = [[], []]
  for (let u = 0.25; u < SHEET.length; u += 0.5)
    for (let v = 0.25; v < SHEET.width; v += 0.5)
      if (c.bottom(u, v) > -SHEET.thickness + 0.1) {
        x.push(u)
        y.push(v)
      }
  const span = (a: number[]) =>
    a.reduce(([l, h], q) => [Math.min(l!, q), Math.max(h!, q)], [1e9, -1e9])
  const [l, r] = span(x)
  const [f, b] = span(y)
  return [x0 - l! + 0.25, r! + 0.25 - x0 - 80, y0 - f! + 0.25, b! + 0.25 - y0 - 60]
}

/** The facing's cuts, in sheet coordinates, and its tool's radius. */
async function facingCuts(s: SkinSheet) {
  const setup = s.plan(s.planId).setups.find((x) => x.name === 'Bottom')!
  const { lines } = await s.program({ setupId: setup.id })
  const m = lines.map((l) => /^\(DFYOM TOOL CHANGE 1: .*?, ([\d.]+) mm /.exec(l)).find((x) => x)!
  return {
    radius: Number(m[1]) / 2,
    at: motions(lines)
      .filter((x) => !x.rapid)
      .flatMap((x) => x.points)
      .filter((p) => p[2] < -1e-6)
      .map((p) => toBottom.at([p[0], p[1]])),
  }
}

/** What the slot leaves against the bottom under it: the tabs' or the skin's least thickness. */
function hold(c: Sheet, [x0, y0]: [number, number] = [60, 30]): number {
  const left: number[] = []
  for (let x = x0 - 4.75; x < x0 + 85; x += 0.5)
    for (let y = y0 - 4.75; y < y0 + 65; y += 0.5) {
      if (x > x0 && x < x0 + 80 && y > y0 && y < y0 + 60) continue
      if (c.top(x, y) < -1 && c.left(x, y) > 0.01) left.push(c.left(x, y))
    }
  expect(left.length).toBeGreaterThan(100)
  return Math.min(...left)
}

const faced = (c: Sheet, depth = 0.5, [x0, y0]: [number, number] = [60, 30]) =>
  [x0 + 0.25, x0 + 79.75].flatMap((x) =>
    [y0 + 0.25, y0 + 59.75].map((y) => Math.abs(c.bottom(x, y) + SHEET.thickness - depth) < 1e-6),
  )

describe('a whole facing past the part frame (DF998)', () => {
  it.each([
    ['tabs', TABS, 1.2],
    ['a skin', SKIN, 0.3],
  ])('over %s cut later from the other face: past all four sides', async (_, h, thickness) => {
    for (const overshoot of [1, 5, 15]) {
      const s = await sheet({ hold: h, overshoot: `${overshoot} mm` })
      const { radius } = await facingCuts(s)
      for (const p of await past(s)) {
        expect(p).toBeGreaterThanOrEqual(overshoot - 0.5)
        expect(p).toBeLessThanOrEqual(overshoot + radius + 0.5)
      }
      const c = await cut(s)
      expect(faced(c)).toEqual([true, true, true, true])
      // both setups cut: the hold as thick as set, the part still held
      expect(hold(c)).toBeGreaterThanOrEqual(thickness - 1e-6)
      expect(c.pieces).toBe(1)
      expect(closed(s)).toEqual([])
    }
  })

  it.each([
    ['tabs', TABS],
    ['a skin', SKIN],
  ])('%s cut before it: closed, and said', async (_, h) => {
    const s = await sheet({ hold: h, overshoot: '15 mm', topFirst: true })
    expect(Math.max(...(await past(s)))).toBeLessThanOrEqual(0.01)
    const profile = s.d.doc.parts[s.partId]!.operations.find((o) => o.kind === 'profile')!.id
    expect(closed(s)).toMatchObject([
      { severity: 'info', rule: 'order', params: { profile, overshoot: 15 } },
    ])
    expect((await cut(s)).pieces).toBe(1)
  })

  it('a profile that is already cut went before it: closed, and said', async () => {
    const s = await sheet({})
    const profile = s.d.doc.parts[s.partId]!.operations.find((o) => o.kind === 'profile')!.id
    const before = await facingCuts(s)
    expect(closed(s)).toEqual([])
    await s.run('design.part.update', {
      partId: s.partId,
      alreadyCut: [profile],
      cutByRun: s.planId,
    })
    await s.run('project.apply', {})
    expect(closed(s)).toMatchObject([{ rule: 'order', params: { profile } }])
    // the toolpath made before does not serve it
    expect((await facingCuts(s)).at).not.toEqual(before.at)
  })

  it('a facing that leaves no more than the tabs: closed, and said', async () => {
    const s = await sheet({ depth: '4.9 mm' })
    expect(Math.max(...(await past(s)))).toBeLessThanOrEqual(0.01)
    expect(closed(s)).toMatchObject([{ rule: 'depth' }])
  })

  it('a region at one frame side: closed over the tabs of the other face, and said', async () => {
    const shape = { kind: 'rectangle', center: ['20 mm', '30 mm'], length: '40 mm', width: '30 mm' }
    const s = await sheet({ region: { ...shape, cornerRadius: '0 mm' } })
    expect((await past(s)).every((p) => p <= 0.01)).toBe(true)
    expect(closed(s)).toMatchObject([{ rule: 'region' }])
    // one that keeps off the frame's sides runs past none
    const inner = { ...shape, center: ['40 mm', '30 mm'], cornerRadius: '0 mm' }
    expect(closed(await sheet({ region: inner }))).toEqual([])
  })

  it('no tabs or skin at all: open, nothing said', async () => {
    const s = await sheet({
      hold: { skin: null, tabs: { count: '0', width: '6 mm', thickness: '1 mm' } },
      overshoot: '5 mm',
    })
    for (const p of await past(s)) expect(p).toBeGreaterThanOrEqual(4.5)
    expect(closed(s)).toEqual([])
  })

  it('closed near the stock edge: no overshoot runs rows off the stock on one side', async () => {
    const at: [number, number] = [1, 1]
    for (const overshoot of [0, 5, 15, 40]) {
      const s = await sheet({ at, overshoot: `${overshoot} mm`, topFirst: true })
      const { at: points, radius } = await facingCuts(s)
      for (const [x, y] of points) {
        expect(x - radius).toBeGreaterThanOrEqual(1 - 1e-3)
        expect(y - radius).toBeGreaterThanOrEqual(1 - 1e-3)
        expect(x + radius).toBeLessThanOrEqual(81 + 1e-3)
        expect(y + radius).toBeLessThanOrEqual(61 + 1e-3)
      }
    }
  })

  it('open near the stock edge: past all four sides', async () => {
    const s = await sheet({ at: [1, 1], overshoot: '15 mm' })
    const { at: points, radius } = await facingCuts(s)
    const x = points.map((p) => p[0])
    const y = points.map((p) => p[1])
    expect(Math.min(...x) - radius).toBeLessThanOrEqual(1 - 15 + 0.01)
    expect(Math.max(...x) + radius).toBeGreaterThanOrEqual(81 + 15 - 0.01)
    expect(Math.min(...y) - radius).toBeLessThanOrEqual(1 - 15 + 0.01)
    expect(Math.max(...y) + radius).toBeGreaterThanOrEqual(61 + 15 - 0.01)
    expect(faced(await cut(s), 0.5, [1, 1])).toEqual([true, true, true, true])
  })
})
