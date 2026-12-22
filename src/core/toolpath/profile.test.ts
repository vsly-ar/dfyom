import { describe, expect, it } from 'vitest'
import { contourFrame, contourParam, offsetContour, perimeter } from '../geometry/contour'
import type { AnalyticContour as Contour, Vec2 } from '../geometry/model'
import { slotCoversOpening } from '../geometry/operations'
import { analyticTabCentres } from '../geometry/tab-hold'
import type { ProfileOperation, ToolpathTool } from './model'
import { generateProfile } from './profile'
import { endMill, profileInput } from './testing/fixtures'
import { Heightmap, insideDistance, samples, steps } from './testing/oracles'
import { expectToolpathGolden } from './testing/golden'
import { cuttingLevels, feedDepths, stepsWithin, violations } from './testing/rules'

const stock = { length: 60, width: 40, thickness: 6 }
const rect = (length: number, width: number, cornerRadius: number): Contour => ({
  kind: 'rectangle',
  length,
  width,
  cornerRadius,
})
const profile = (
  contour: Contour,
  side: 'outside' | 'inside',
  slotWidth: number,
  tabs = { count: 4, width: 4, thickness: 2 },
): ProfileOperation => ({
  kind: 'profile',
  id: 'profile1',
  shape: { center: [30, 20], contour },
  side,
  slotWidth,
  tabs,
})

function random(seed: number): () => number {
  let s = seed
  return () => {
    s = (s * 1103515245 + 12345) % 2 ** 31
    return s / 2 ** 31
  }
}

/**
 * Independent tab oracle: is `q` in the slot within a tab's stretch of the shape? The centres are
 * the count rule's, with tabs over free sides of `stock` moved (`analyticTabCentres`, tested in
 * geometry/tab-hold.test.ts). Taken once per operation: the probe sweep in `checkProfile` asks it
 * millions of times (docs/conventions/testing.md#load-stable-tests).
 */
interface TabOracle {
  readonly centres: readonly number[]
  readonly inTab: (q: Vec2) => boolean
  /** False only if no point within `r` of `q` is in a tab (a cheap box test first). */
  readonly near: (q: Vec2, r: number) => boolean
}
const tabCache = new WeakMap<ProfileOperation, TabOracle>()
function tabOracle(op: ProfileOperation): TabOracle {
  let t = tabCache.get(op)
  if (t === undefined) tabCache.set(op, (t = makeTabOracle(op)))
  return t
}
function inTab(op: ProfileOperation, q: Vec2): boolean {
  return tabOracle(op).inTab(q)
}
function makeTabOracle(op: ProfileOperation): TabOracle {
  if (op.tabs.count === 0 || slotCoversOpening(op))
    return { centres: [], inTab: () => false, near: () => false }
  const { contour } = op.shape
  const c = op.shape.center
  const P = perimeter(contour)
  const { width } = op.tabs
  const centres = analyticTabCentres(op, stock, op.tabs.count).centres
  const inTab = (q: Vec2): boolean => {
    const d = insideDistance(contour, c, q)
    const inSlot =
      op.side === 'outside' ? d <= 0 && d >= -op.slotWidth : d >= 0 && d <= op.slotWidth
    if (!inSlot) return false
    const s = contourParam(contour, [q[0] - c[0], q[1] - c[1]])
    for (const center of centres) {
      const off = ((((s - center) % P) + P * 1.5) % P) - P / 2
      if (Math.abs(off) <= width / 2) return true
    }
    return false
  }
  // A point of a tab lies within slotWidth of its stretch (its nearest contour point), and every
  // stretch point within h/2 of a sample h apart: boxes of the samples grown by slotWidth + h.
  const h = 0.1
  const boxes = centres.map((center) => {
    const box = [Infinity, Infinity, -Infinity, -Infinity]
    for (let s = center - width / 2; ; s = Math.min(s + h, center + width / 2)) {
      const [x, y] = contourFrame(contour, s).unwrap().point
      box[0] = Math.min(box[0]!, x + c[0])
      box[1] = Math.min(box[1]!, y + c[1])
      box[2] = Math.max(box[2]!, x + c[0])
      box[3] = Math.max(box[3]!, y + c[1])
      if (s >= center + width / 2) break
    }
    return box.map((v, i) => v + (i < 2 ? -1 : 1) * (op.slotWidth + h))
  })
  const near = (q: Vec2, r: number): boolean =>
    boxes.some(
      ([x0, y0, x1, y1]) =>
        q[0] >= x0! - r && q[0] <= x1! + r && q[1] >= y0! - r && q[1] <= y1! + r,
    )
  return { centres, inTab, near }
}

function checkProfile(op: ProfileOperation, tool: ToolpathTool, over = {}) {
  const input = profileInput(stock, op, tool, over)
  const tp = generateProfile(input).unwrap()
  const R = tool.diameter / 2
  const c = op.shape.center
  const T = stock.thickness
  const bottom = -T - input.strategy.breakthrough
  const covers = slotCoversOpening(op)
  const inset = offsetContour(op.shape.contour, op.slotWidth).into()
  const contains = (p: readonly number[]) => {
    if (p[2]! > 1e-9) return true
    if (p[2]! < bottom - 1e-9) return false
    const xy: Vec2 = [p[0]!, p[1]!]
    const d = insideDistance(op.shape.contour, c, xy)
    if (op.side === 'outside') return d <= -R + 1e-9 && d >= -(op.slotWidth - R) - 1e-9
    if (d < R - 1e-9) return false
    return covers || inset === undefined || -insideDistance(inset, c, xy) >= R - 1e-9
  }
  expect(
    violations(tp, {
      feedRate: input.cutting.feedRate,
      plungeRate: input.cutting.plungeRate,
      rampAngle: input.strategy.rampAngle,
      retractZ: 2,
      clearanceZ: 10,
      targetZ: bottom,
      contains,
    }),
  ).toEqual([])
  // DF1213: the last levels are cut after the walls, which stop on a floor
  const rough = [...cuttingLevels(tp, 'rough'), ...cuttingLevels(tp, 'through')].sort(
    (a, b) => b - a,
  )
  if (cuttingLevels(tp, 'through').length > 0)
    expect(cuttingLevels(tp, 'finish').at(-1)!).toBeGreaterThan(-T + 0.2)
  expect(rough.at(-1)).toBeCloseTo(bottom, 12)
  expect(stepsWithin(rough, 0, input.cutting.stepdown)).toBe(true)

  // tabs: no cut below the tab top touches a tab (probes up to the tool radius − 1 µm)
  const tabTop = -T + op.tabs.thickness
  const probes: Vec2[] = [[0, 0]]
  for (const r of [0.5, 1])
    for (let k = 0; k < 32; k++) {
      const a = (k * Math.PI) / 16
      probes.push([(R - 0.001) * r * Math.cos(a), (R - 0.001) * r * Math.sin(a)])
    }
  const tabs = tabOracle(op)
  const bad: string[] = []
  for (const s of steps(tp)) {
    if (s.move.kind === 'rapid') continue
    if (Math.min(s.from[2], s.move.to[2]) >= tabTop - 1e-6) continue
    for (const p of samples(s, 0.25))
      if (
        p[2] < tabTop - 1e-6 &&
        tabs.near([p[0], p[1]], R) &&
        probes.some(([x, y]) => tabs.inTab([p[0] + x, p[1] + y]))
      )
        bad.push(`cuts a tab at ${p.map((n) => n.toFixed(3))}`)
  }
  expect(bad.slice(0, 3)).toEqual([])
  return { input, tp }
}

describe('generateProfile', () => {
  it('golden: outside rectangle, ramp entry, two tabs, finishing', async () => {
    const op = profile(rect(20, 10, 2), 'outside', 4, { count: 2, width: 3, thickness: 1.5 })
    const input = profileInput(
      { length: 40, width: 30, thickness: 3 },
      { ...op, shape: { ...op.shape, center: [20, 15] } },
      endMill(3),
      {
        cutting: {
          spindleSpeed: 18000,
          feedRate: 1200,
          plungeRate: 300,
          stepdown: 1.5,
          stepover: 1.2,
        },
      },
    )
    await expectToolpathGolden(
      generateProfile(input).unwrap(),
      '__golden__/profile-outside-tabs.txt',
    )
  })

  it('golden (PW6): outside rectangle, finishing with a spring pass', async () => {
    const op = profile(rect(20, 10, 2), 'outside', 4)
    const base = profileInput(
      { length: 40, width: 30, thickness: 3 },
      { ...op, shape: { ...op.shape, center: [20, 15] } },
      endMill(3),
    )
    const input = { ...base, strategy: { ...base.strategy, springPass: true as const } }
    const tp = generateProfile(input).unwrap()
    await expectToolpathGolden(tp, '__golden__/profile-outside-spring.txt')
    const plain = generateProfile(base).unwrap()
    const finish = (t: typeof tp) =>
      t.passes.filter((p) => p.kind === 'finish').flatMap((p) => p.moves)
    expect(finish(tp).length).toBeGreaterThan(finish(plain).length)
  })

  it('golden: inside circle, plunge entry, no tabs', async () => {
    const op = profile({ kind: 'circle', radius: 8 }, 'inside', 3, {
      count: 0,
      width: 4,
      thickness: 2,
    })
    const input = profileInput({ length: 40, width: 30, thickness: 3 }, op, endMill(3), {
      strategy: {
        entry: 'plunge',
        rampAngle: 3,
        breakthrough: 0.5,
        finishAllowance: 0,
        direction: 'climb',
      },
      cutting: {
        spindleSpeed: 18000,
        feedRate: 1200,
        plungeRate: 300,
        stepdown: 1.5,
        stepover: 1.2,
      },
    })
    await expectToolpathGolden(
      generateProfile(input).unwrap(),
      '__golden__/profile-inside-circle.txt',
    )
  })

  // profiles checked on a heightmap and by the tab probe sweep: ~0.6 s alone, several times that
  // under a loaded parallel `npm test` (docs/conventions/testing.md#commands)
  it('cuts outside and inside slots with tabs left at their height', { tags: ['heavy'] }, () => {
    checkProfile(profile(rect(30, 20, 3), 'outside', 6), endMill(6))
    checkProfile(profile(rect(30, 20, 3), 'outside', 10), endMill(4))
    // 4 mm from the stock front: the front tab moves off the free side (TB1), the cut lifts there
    const nearFront = profile(rect(30, 20, 3), 'outside', 6)
    const moved = { ...nearFront, shape: { ...nearFront.shape, center: [30, 14] as Vec2 } }
    expect(tabOracle(moved).centres[0]).not.toBeCloseTo(12, 3)
    checkProfile(moved, endMill(6))
    checkProfile(profile(rect(30, 24, 4), 'inside', 6), endMill(6))
    checkProfile(profile(rect(30, 24, 1), 'inside', 7), endMill(4)) // corners smaller than the slot
    checkProfile(
      profile({ kind: 'circle', radius: 12 }, 'inside', 5, { count: 3, width: 5, thickness: 1 }),
      endMill(3),
    )
    checkProfile(profile({ kind: 'circle', radius: 6 }, 'inside', 6), endMill(4)) // slot covers the opening
    // tabs on corners
    checkProfile(
      profile(rect(30, 20, 5), 'outside', 6, { count: 5, width: 6, thickness: 2 }),
      endMill(6),
    )
  })

  // DF1213: with a walls pass (a slot wider than the tool) the last level leaves the same
  it.each([6, 7])(
    'material by sampling, slot %d: through, tabs at their top, the part untouched',
    (sw) => {
      const op = profile(rect(36, 20, 4), 'outside', sw, { count: 4, width: 5, thickness: 2 })
      const tool = endMill(6)
      const { tp } = checkProfile(op, tool)
      const map = new Heightmap(stock.length, stock.width, 0.25)
      map.sweep(tool, tp)
      const problems: string[] = []
      let tabCells = 0
      for (let i = 0; i < map.nx; i++)
        for (let j = 0; j < map.ny; j++) {
          const p = map.center(i, j)
          const h = Math.max(map.z[j * map.nx + i]!, -6)
          const d = insideDistance(op.shape.contour, op.shape.center, p)
          const tab = inTab(op, p)
          if (d > 0.02 || d < -sw - 0.02) {
            if (h !== 0) problems.push(`touched at ${p}: ${h}`)
          } else if (tab) {
            tabCells++
            if (h < -4 - 1e-6) problems.push(`tab cut at ${p}: ${h}`)
            if (d < -0.3 && d > -sw + 0.3 && h > -4 + 1e-6)
              problems.push(`tab top not at its height at ${p}: ${h}`)
          } else if (d < -0.02 && d > -sw + 0.02) {
            // the slot is cut through, except where the tool lifts within its radius of a tab
            const nearTab = [0, 1, 2, 3, 4, 5, 6, 7].some((k) => {
              const a = (k * Math.PI) / 4
              return inTab(op, [p[0] + 3.05 * Math.cos(a), p[1] + 3.05 * Math.sin(a)])
            })
            if (!nearTab && h > -6 + 1e-6) problems.push(`slot left at ${p}: ${h}`)
          }
        }
      expect(problems.slice(0, 5)).toEqual([])
      expect(tabCells).toBeGreaterThan(100)
    },
  )

  // 40 profiles through the same checks: ~1.2 s alone (4 s before the tab oracle's box test),
  // several times that under a loaded parallel `npm test` (docs/conventions/testing.md#commands)
  it('40 seeded random profiles keep every property', { tags: ['heavy'] }, () => {
    const rnd = random(11)
    let checked = 0
    for (let n = 0; n < 40; n++) {
      const D = [2, 3, 4, 6][Math.floor(rnd() * 4)]!
      const side = rnd() < 0.5 ? 'outside' : 'inside'
      const sw = D + (rnd() < 0.5 ? 0 : rnd() * 2 * D)
      const size = side === 'inside' ? 2 * sw + 4 + rnd() * 20 : 4 + rnd() * 25
      const contour: Contour =
        rnd() < 0.3
          ? { kind: 'circle', radius: size / 2 }
          : rect(
              size + rnd() * 10,
              size,
              Math.min(size / 2, (side === 'inside' ? D / 2 : 0) + rnd() * 5),
            )
      const tabs = {
        count: Math.floor(rnd() * 6),
        width: 1 + rnd() * 6,
        thickness: 0.5 + rnd() * 4,
      }
      const op = profile(contour, side, sw, tabs)
      if (tabs.count * tabs.width >= perimeter(contour)) continue
      checked++
      const base = profileInput(stock, op, endMill(D))
      checkProfile(op, endMill(D), {
        strategy: {
          ...base.strategy,
          entry: n % 2 === 0 ? 'ramp' : 'plunge',
          rampAngle: 1 + rnd() * 20,
          finishAllowance: rnd() < 0.5 ? 0 : 0.3,
          direction: rnd() < 0.5 ? 'climb' : 'conventional',
        },
        cutting: { ...base.cutting, stepover: (0.3 + rnd() * 0.7) * D, stepdown: 0.5 + rnd() * 3 },
      })
    }
    expect(checked).toBeGreaterThan(30)
  })

  it('climb runs clockwise outside and counter-clockwise inside', () => {
    const turn = (side: 'outside' | 'inside', direction: 'climb' | 'conventional') => {
      const op = profile({ kind: 'circle', radius: 10 }, side, 4, {
        count: 0,
        width: 1,
        thickness: 1,
      })
      const base = profileInput(stock, op, endMill(4))
      const tp = generateProfile({ ...base, strategy: { ...base.strategy, direction } }).unwrap()
      const arc = steps(tp).find((s) => s.move.kind === 'arc')!.move
      return arc.kind === 'arc' && arc.cw ? 'cw' : 'ccw'
    }
    expect(turn('outside', 'climb')).toBe('cw')
    expect(turn('inside', 'climb')).toBe('ccw')
    expect(turn('outside', 'conventional')).toBe('ccw')
  })

  it('golden: outside rectangle, 4 tabs, two slot passes', async () => {
    const op = profile(rect(30, 20, 3), 'outside', 8, { count: 4, width: 4, thickness: 1.5 })
    const input = profileInput({ length: 60, width: 40, thickness: 3 }, op, endMill(6), {
      cutting: { spindleSpeed: 18000, feedRate: 1200, plungeRate: 300, stepdown: 1.5, stepover: 2 },
    })
    await expectToolpathGolden(
      generateProfile(input).unwrap(),
      '__golden__/profile-outside-4-tabs.txt',
    )
  })

  // docs/modes/plan-v0.1.md#finishing-defaults-hardening-df75-df76 and
  // docs/architecture/feeds-speeds.md#finishing-pass-feed-hardening-df74
  it('finishes in levels of finishStepdown at the finishing feed (DF74, DF76)', () => {
    const op = profile(rect(30, 20, 3), 'outside', 8, { count: 0, width: 4, thickness: 1.5 })
    const base = profileInput(stock, op, endMill(6))
    const finishOf = (over: object) => {
      const tp = generateProfile({ ...base, ...over }).unwrap()
      const finish = tp.passes.filter((p) => p.kind === 'finish').flatMap((p) => p.moves)
      // the lead arcs (r = R) feed at half the feed (DF220 A3, concave-arcs.test.ts)
      const cuts = finish.flatMap((m) =>
        (m.kind === 'line' || m.kind === 'arc') &&
        m.feed !== base.cutting.plungeRate &&
        m.role !== 'leadIn' &&
        m.role !== 'leadOut'
          ? [m]
          : [],
      )
      return {
        levels: [...new Set(cuts.map((m) => Math.round(m.to[2] * 1e6) / 1e6))],
        feeds: [...new Set(cuts.map((m) => m.feed))],
      }
    }
    // absent: one level down to the floor of the cut through (0.508 mm, DF1213), at the feed rate
    expect(finishOf({})).toEqual({ levels: [-5.492], feeds: [base.cutting.feedRate] })
    // 2.5 mm: three equal levels of 5.492 / 3, at the finishing feed
    const levels = finishOf({
      strategy: { ...base.strategy, finishStepdown: 2.5 },
      cutting: { ...base.cutting, finishFeedRate: 2345 },
    })
    expect(levels.feeds).toEqual([2345])
    expect(levels.levels.map((z) => Math.round(z * 1000) / 1000)).toEqual([-1.831, -3.661, -5.492])
    // the roughing passes keep the feed rate
    const tp = generateProfile({
      ...base,
      cutting: { ...base.cutting, finishFeedRate: 2345 },
    }).unwrap()
    for (const p of tp.passes.filter((x) => x.kind === 'rough'))
      for (const m of p.moves) if (m.kind !== 'rapid') expect(m.feed).not.toBe(2345)
  })

  /** Radii (from the shape center) of the arcs at the last level, in cutting order. */
  const lastLevelRadii = (op: ProfileOperation, tool: ToolpathTool) => {
    const tp = generateProfile(profileInput(stock, op, tool)).unwrap()
    const rough = tp.passes.filter((p) => p.kind === 'rough' || p.kind === 'through').at(-1)!
    const radii: number[] = []
    for (const m of rough.moves)
      if (m.kind === 'arc' && m.to[2] === -6.5) {
        const r = Math.hypot(m.to[0] - 30, m.to[1] - 20)
        if (radii.length === 0 || Math.abs(radii.at(-1)! - r) > 1e-6) radii.push(r)
      }
    return radii
  }

  it('an inside slot that covers the opening is cleared from the center outwards', () => {
    const op = profile({ kind: 'circle', radius: 10 }, 'inside', 10, {
      count: 0,
      width: 1,
      thickness: 1,
    })
    const radii = lastLevelRadii(op, endMill(6))
    expect(radii.length).toBeGreaterThan(2)
    for (let i = 1; i < radii.length; i++) expect(radii[i]!).toBeGreaterThan(radii[i - 1]!)
    checkProfile(op, endMill(6))
  })

  it('the last level frees the part with its first pass, the slug with its last but one (DF1213)', () => {
    const outside = lastLevelRadii(
      profile({ kind: 'circle', radius: 8 }, 'outside', 10),
      endMill(4),
    )
    expect(outside.length).toBeGreaterThan(1)
    expect(outside[0]).toBeCloseTo(10, 6)
    for (let i = 1; i < outside.length; i++) expect(outside[i]!).toBeGreaterThan(outside[i - 1]!)
    const inside = lastLevelRadii(profile({ kind: 'circle', radius: 15 }, 'inside', 10), endMill(4))
    expect(inside.length).toBeGreaterThan(1)
    expect(inside.at(-1)).toBeCloseTo(13, 6)
    for (let i = 1; i < inside.length; i++) expect(inside[i]!).toBeGreaterThan(inside[i - 1]!)
  })

  it('a level that ends in a sharp corner links to the next ring without cutting the part (DF706)', () => {
    // the ramp's length decides where a lap ends: the sweep puts it all along the corner arcs. With
    // two rings the second one is the part side, so a chord across the corner would cut the part.
    const op = profile(
      { kind: 'rectangle', length: 40, width: 24, cornerRadius: 0 },
      'outside',
      8.5,
      {
        count: 0,
        width: 1,
        thickness: 1,
      },
    )
    const tool = endMill(6)
    const base = profileInput(stock, op, tool)
    let corners = 0
    for (let k = 0; k < 60; k++) {
      const rampAngle = 2 + k * 0.05
      const tp = generateProfile({
        ...base,
        cutting: { ...base.cutting, stepdown: 2 },
        strategy: { ...base.strategy, entry: 'ramp', rampAngle, finishAllowance: 0.2 },
      }).unwrap()
      let least = Infinity
      for (const s of steps({ ...tp, passes: tp.passes.filter((p) => p.kind === 'rough') })) {
        if (s.move.kind === 'rapid' || s.move.to[2] > -1e-9) continue
        for (const p of samples(s, 0.05))
          least = Math.min(least, -insideDistance(op.shape.contour, op.shape.center, [p[0], p[1]]))
        const [x, y] = s.from
        if (s.move.role === 'link' && Math.abs(x - 30) > 20 && Math.abs(y - 20) > 12) corners++
      }
      // the tool's radius and the finishing allowance
      expect(least, `ramp angle ${rampAngle}`).toBeGreaterThan(3.2 - 1e-3)
    }
    expect(corners).toBeGreaterThan(5)
  })

  it('a hole the size of the tool is plunged level by level to full depth', () => {
    for (const [radius, finishAllowance] of [
      [3, 0.2],
      [3, 0],
      [2.995, 0],
    ] as const)
      for (const entry of ['ramp', 'plunge'] as const) {
        const op = profile({ kind: 'circle', radius }, 'inside', 6, {
          count: 0,
          width: 1,
          thickness: 1,
        })
        const base = profileInput(stock, op, endMill(6))
        const tp = generateProfile({
          ...base,
          strategy: { ...base.strategy, entry, finishAllowance },
        }).unwrap()
        expect(
          violations(tp, {
            feedRate: 1200,
            plungeRate: 300,
            retractZ: 2,
            clearanceZ: 10,
            targetZ: -6.5,
            contains: (p) =>
              p[2] > 1e-9 || (p[2] >= -6.5 - 1e-9 && Math.hypot(p[0] - 30, p[1] - 20) <= 1e-9),
          }),
        ).toEqual([])
        expect(stepsWithin(feedDepths(tp), 0, base.cutting.stepdown)).toBe(true)
      }
  })

  it('rejects a tool wider than the slot', () => {
    const r = generateProfile(
      profileInput(stock, profile(rect(20, 10, 2), 'outside', 4), endMill(6)),
    )
    expect(r.unwrapErr().code).toBe('plan.check')
  })
})
