// The laser's calibration tests (DF234 LZ5): what the readings say and in which sign, the loop
// closed with a planned mark, the programs as the machine would burn them, and every refusal.
// Spec: docs/modes/run-laser-calibration.md
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { laserFromDTO } from '../library/laser'
import type { LaserDTO } from '../library/laser.dto'
import { len, machineValues, num } from '../library/library.fixture'
import { Machine } from '../library/machine'
import type { MachineValuesDTO } from '../library/machine.dto'
import { laserHead, laserPlan } from '../plan/laser-marks.fixture'
import { laserMarks } from '../plan/laser-marks'
import { setupZero } from '../plan/alignment'
import { loadPlan } from '../plan/plan'
import { beamOf, playLaser } from '../post/laser-check.fixture'
import type { Vec3 } from '../toolpath/model'
import { laserStretches } from './laser-stretch'
import {
  focusHeight,
  laserOffset,
  laserTestProgram,
  LaserTestSpecSchema,
  steps,
  type LaserTestContext,
  type LaserTestInput,
} from './laser-tests'

const laser = (over: Partial<LaserDTO> = {}) => {
  const { offset, focusBelowNose, ...rest } = laserHead()
  return expectOk(
    laserFromDTO({
      ...rest,
      offset,
      focusBelowNose,
      focusDistance: len('25'),
      ...over,
    } as LaserDTO),
  )
}
const ctx = (over: Partial<LaserTestContext> = {}): LaserTestContext => ({
  generator: 'DFYOM test',
  laser: laser(),
  spindleControl: 'gcode',
  tip: [100, 50, 2],
  topZ: 60,
  maxFeed: 5000,
  acceleration: 500,
  ...over,
})
const build = (input: LaserTestInput, over: Partial<LaserTestContext> = {}) =>
  laserTestProgram(LaserTestSpecSchema.parse(input), ctx(over))
const focus = { test: 'focus', stickout: 30, power: 0.6, speed: 300 } as const
const grid = {
  test: 'grid',
  stickout: 30,
  power: { from: 0.2, to: 1, steps: 3 },
  speed: { from: 500, to: 1500, steps: 2 },
  interval: 0.5,
} as const
const rules = (r: ReturnType<typeof build>) => r.unwrapErr().issues.map((i) => i.rule)

describe('the readings', () => {
  // the beam is 45 mm left of the spindle and 2 mm behind it: to bring it onto the mark the tip
  // stood on, the machine goes 45 mm right and 2 mm forward
  it('the offset is the beam axis minus the spindle axis', () => {
    expect(expectOk(laserOffset([-200, -100, -40], [-155, -102, -20]))).toEqual({ x: -45, y: 2 })
  })

  it('refuses a machine that did not move, and one far off', () => {
    const rule = (a: Vec3, b: Vec3) => laserOffset(a, b).unwrapErr().issues[0]?.rule
    expect(rule([0, 0, 0], [0, 0, 20])).toBe('offsetRange')
    expect(rule([0, 0, 0], [3, 3, 0])).toBe('offsetRange')
    expect(rule([0, 0, 0], [301, 0, 0])).toBe('offsetRange')
    expect(rule([0, 0, 0], [Number.NaN, 0, 0])).toBe('offsetRange')
  })

  // the nose stood 30 mm over the surface with the tip on it; 15 mm higher the beam is sharp
  it('the focus height counts from the nose, down', () => {
    expect(expectOk(focusHeight(-60, -45, 30))).toBe(45)
    expect(expectOk(focusHeight(-60, -100, 30))).toBe(-10)
    expect(focusHeight(-60, -45, 0).unwrapErr().issues[0]?.rule).toBe('stickout')
    expect(focusHeight(-60, -45, Number.NaN).unwrapErr().issues[0]?.rule).toBe('stickout')
    expect(focusHeight(-400, 0, 30).unwrapErr().issues[0]?.rule).toBe('focusRange')
  })

  // The true head of this machine: unknown to the app until it is measured.
  it('closes the loop: a mark planned with what was measured lands on the tool’s mark, in focus', async () => {
    const truth = { x: 38.4, y: -7.25, focus: 41.3 }
    const stickout = 26
    const tip: Vec3 = [-300, -200, -70]
    // beam on the mark: spindle + truth = mark; in focus: nose = surface + truth.focus
    const surface = tip[2]
    const beam: Vec3 = [tip[0] - truth.x, tip[1] - truth.y, surface + truth.focus - stickout]
    const offset = expectOk(laserOffset(tip, beam))
    const below = expectOk(focusHeight(tip[2], beam[2], stickout))
    const p = await laserPlan({
      stickout: '20',
      laser: {
        offset: { x: len(String(offset.x)), y: len(String(offset.y)) },
        focusBelowNose: len(String(below)),
      },
    })
    const plan = expectOk(loadPlan(p.s.d.doc, p.planId, 'test'))
    const mark = laserMarks(plan).get(p.marks[0]!)!.mark.unwrap()
    const first = mark.toolpath.passes[0]!.moves.find((m) => m.kind === 'line')!
    const zero = setupZero(
      plan,
      plan.setups.find((x) => x.id === p.setupId)!,
    )
    // where the beam really is at the end of the first stroke, with the true head
    expect([first.to[0] + truth.x, first.to[1] + truth.y].map((v) => Number(v.toFixed(3)))).toEqual(
      mark.strokes[0]![1].map((v, i) => Number((v - zero[i]!).toFixed(3))),
    )
    // Z0 is the tip on the surface: the nose is 20 over it, the true focus below the nose on it
    expect(first.to[2] + 20 - truth.focus).toBeCloseTo(mark.surfaceZ)
  })
})

describe('Offset', () => {
  it('raises to the top and changes heads; nothing burns by itself', async () => {
    const p = expectOk(build({ test: 'offset' }))
    expect(beamOf(p.lines)).toEqual({ strokes: [], violations: [] })
    await expect(`${p.lines.join('\n')}\n`).toMatchFileSnapshot('__golden__/laser/offset.nc')
  })

  it('works for a laser that was never measured; the others do not', () => {
    const { offset: _o, focusBelowNose: _f, ...rest } = laserHead()
    const never = { laser: expectOk(laserFromDTO(rest)) }
    expect(build({ test: 'offset' }, never).isOk()).toBe(true)
    expect(rules(build(focus, never))).toEqual(['unmeasured'])
    expect(rules(build(grid, never))).toEqual(['unmeasured'])
  })
})

describe('the session of the Laser tab (DF1230)', () => {
  it('changes to the laser and ends: no move, no beam, no way back of its own', async () => {
    const { offset: _o, focusBelowNose: _f, ...rest } = laserHead()
    const p = expectOk(build({ test: 'fire' }, { laser: expectOk(laserFromDTO(rest)) }))
    expect(beamOf(p.lines)).toEqual({ strokes: [], violations: [] })
    expect(p.lines.filter((l) => /[XYZ]-?\d/.test(l) && !l.startsWith('('))).toEqual([])
    expect(p.reach).toBeUndefined()
    await expect(`${p.lines.join('\n')}\n`).toMatchFileSnapshot('__golden__/laser/fire.nc')
    // the sender stops at the marker for a stretch without marks
    expect(expectOk(laserStretches(p.lines))).toMatchObject([{ n: 1, from: 6, metric: true }])
  })
})

describe('Focus', () => {
  it('nine lines around the stored focus, the lowest in front; each says its focus height', async () => {
    const p = expectOk(build(focus))
    const { strokes, violations } = beamOf(p.lines)
    expect(violations).toEqual([])
    expect(strokes).toHaveLength(9)
    // the beam: the spindle plus the offset (-45, 2); the tip's place is (100, 50)
    expect([strokes[0]!.from[0] - 45, strokes[0]!.from[1] + 2]).toEqual([100, 50])
    expect(strokes.map((s) => s.to[0] - s.from[0])).toEqual([20, 10, 10, 10, 15, 10, 10, 10, 10])
    // surface 2 + focus 45 − stickout 30 = 17 in the middle
    expect(strokes.map((s) => s.to[2])).toEqual([15, 15.5, 16, 16.5, 17, 17.5, 18, 18.5, 19])
    expect(p.focusLines!.map((l) => l.focusBelowNose)).toEqual(strokes.map((s) => s.to[2] - 2 + 30))
    await expect(`${p.lines.join('\n')}\n`).toMatchFileSnapshot('__golden__/laser/focus.nc')
  })
})

describe('Grid', () => {
  it('burns the counts first, then the cells, the weakest first, each with its own power', async () => {
    const p = expectOk(build(grid))
    const { strokes, violations } = beamOf(p.lines)
    expect(violations).toEqual([])
    const ticks = strokes.slice(0, 1 + 2 + 3 + 1 + 2)
    expect(ticks.every((s) => s.s === 1000 && s.feed === 500)).toBe(true)
    const cells = strokes.slice(ticks.length)
    expect(cells).toHaveLength(6 * 11)
    const order = cells.filter((_, i) => i % 11 === 0).map((s) => s.s / s.feed)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    // the picture of the dialog is the program: the cell of each power and speed is where it says
    for (const c of p.cells!) {
      const mine = cells.filter((s) => s.s === c.power * 1000 && s.feed === c.speed)
      expect(mine).toHaveLength(11)
      const us = mine.flatMap((s) => [s.from[0], s.to[0]]).map((v) => v - 45 - 100)
      const vs = mine.map((s) => s.from[1] + 2 - 50)
      expect(Math.min(...us)).toBeCloseTo(3 + c.column * 7)
      expect(Math.max(...us)).toBeCloseTo(8 + c.column * 7)
      expect(Math.min(...vs)).toBeCloseTo(3 + c.row * 7)
      expect(Math.max(...vs)).toBeCloseTo(8 + c.row * 7)
    }
    expect(p.reach!.area).toEqual({ x: [100, 122], y: [50, 65] })
    await expect(`${p.lines.join('\n')}\n`).toMatchFileSnapshot('__golden__/laser/grid.nc')
  })

  it('on the machine the beam is on only in the cells’ feed moves', async () => {
    const machine = expectOk(
      Machine.fromDTO({ ...machineValues(), laser: laserHead() } as unknown as MachineValuesDTO),
    )
    const p = expectOk(build({ ...grid, interval: 1 }, { tip: [-100, -50, -60], topZ: -2 }))
    const tap = await playLaser(p.lines, machine)
    const lit = tap.filter((s) => (s.laser?.peak ?? 0) > 0)
    expect(lit.length).toBeGreaterThan(0)
    expect(lit.every((s) => s.kind === 'feed' && s.from[2] === s.to[2])).toBe(true)
    const length = lit.reduce((n, s) => n + Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1]), 0)
    expect(length).toBeCloseTo(9 * 2 + 6 * 6 * 5, 1)
  })

  it('names the speed a short cell reaches', () => {
    const p = expectOk(build({ ...grid, speed: { from: 600, to: 5000, steps: 2 } }))
    expect(p.cells!.map((c) => c.reached)).toEqual([
      undefined,
      undefined,
      undefined,
      3000,
      3000,
      3000,
    ])
  })

  it('refuses what the laser or the machine cannot do', () => {
    expect(rules(build({ ...grid, speed: { from: 500, to: 5001, steps: 2 } }))).toEqual([
      'laserSpeed',
    ])
    const floor = { control: { maxS: num('1000'), minS: num('300') } }
    expect(rules(build(grid, { laser: laser(floor) }))).toEqual(['laserRange'])
    expect(rules(build({ ...grid, power: { from: 0.9, to: 0.2, steps: 2 } }))).toEqual(['order'])
    expect(rules(build({ ...grid, interval: 0.01, passes: 20 }))).toEqual(['tooManyLines'])
    expect(rules(build({ ...grid, speed: { from: 1, to: 2, steps: 2 } }))).toEqual(['tooLong'])
    expect(
      LaserTestSpecSchema.safeParse({ ...grid, power: { from: 0.5, to: 1.1, steps: 2 } }).success,
    ).toBe(false)
  })

  it('refuses a tool that would reach the surface, until it is taken out', () => {
    expect(rules(build({ ...grid, stickout: 44 }))).toEqual(['toolInTheWay'])
    const out = expectOk(build({ ...grid, stickout: 44, toolOut: true }))
    expect(out.lines.findIndex((l) => l.startsWith('M0 ;Take the tool out'))).toBeLessThan(
      out.lines.findIndex((l) => l.startsWith('(DFYOM HEAD CHANGE 1')),
    )
    expect(rules(build({ ...focus, stickout: 42 }))).toEqual(['toolInTheWay'])
    expect(rules(build(grid, { laser: laser({ focusDistance: len('1') }) }))).toEqual([
      'headInTheWay',
    ])
    expect(rules(build(grid, { topZ: 18 }))).toEqual(['noHeadroom'])
  })
})

it('steps include both ends', () => {
  expect(steps({ from: 0.2, to: 1, steps: 5 }).map((v) => Number(v.toFixed(3)))).toEqual([
    0.2, 0.4, 0.6, 0.8, 1,
  ])
  expect(steps({ from: 300, to: 900, steps: 1 })).toEqual([300])
})
