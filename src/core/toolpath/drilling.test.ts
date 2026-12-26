import { describe, expect, it } from 'vitest'
import { generateDrilling, HELIX_PLUNGE_FRACTION, tipLength } from './drilling'
import type { DrillingOperation, DrillMove, Toolpath } from './model'
import { chamferMill, drill, drillingInput, endMill } from './testing/fixtures'
import { Heightmap, steps } from './testing/oracles'
import { expectToolpathGolden } from './testing/golden'
import { violations } from './testing/rules'
import { arcSweep } from './stats'
import { Ok } from '../../shared/result'

const stock = { length: 30, width: 30, thickness: 20 }
const hole = (bottom: DrillingOperation['bottom'], diameter = 6): DrillingOperation => ({
  kind: 'drilling',
  id: 'drill1',
  onZ: -0.5,
  center: [15, 15],
  diameter,
  bottom,
})
const drillMove = (tp: ReturnType<typeof generateDrilling>) =>
  tp
    .unwrap()
    .passes.flatMap((p) => p.moves)
    .find((m): m is DrillMove => m.kind === 'drill')!

describe('generateDrilling', () => {
  it('golden: through hole, simple cycle', async () => {
    const tp = generateDrilling(
      drillingInput(stock, hole({ kind: 'through' }), drill(6), {
        cycle: 'simple',
        breakthrough: 0.5,
      }),
    ).unwrap()
    await expectToolpathGolden(tp, '__golden__/drilling-through.txt')
  })

  it('golden (PW6): through hole, peck cycle with a decreasing schedule', async () => {
    const tp = generateDrilling(
      drillingInput(stock, hole({ kind: 'through' }), drill(6), {
        cycle: 'peck',
        peckDepth: 6,
        peckDecrement: 1.5,
        minPeck: 2,
        breakthrough: 0.5,
      }),
    ).unwrap()
    await expectToolpathGolden(tp, '__golden__/drilling-peck-decrement.txt')
    expect(drillMove(Ok(tp) as never)).toMatchObject({ peck: 6, decrement: 1.5, minPeck: 2 })
  })

  it('golden: flat-bottom hole by helical boring', async () => {
    const tp = generateDrilling(
      drillingInput(stock, hole({ kind: 'flat', depth: 4 }, 10), endMill(6), {
        cycle: 'helix',
        helixPitch: 1.5,
        rampAngle: 3,
        breakthrough: 0.5,
        direction: 'climb',
      }),
    ).unwrap()
    await expectToolpathGolden(tp, '__golden__/drilling-helix.txt')
  })

  it('puts the drill tip at depth + tip length (+ breakthrough for through holes)', () => {
    const tip = tipLength(6, 118)
    expect(tip).toBeCloseTo(3 / Math.tan((59 * Math.PI) / 180), 12)
    const point = drillMove(
      generateDrilling(
        drillingInput(stock, hole({ kind: 'drillPoint', depth: 12, pointAngle: 118 }), drill(6), {
          cycle: 'peck',
          peckDepth: 6,
          breakthrough: 0.5,
        }),
      ),
    )
    expect(point).toMatchObject({
      at: [15, 15],
      top: -0.5,
      cycle: 'peck',
      peck: 6,
      retract: 1.5,
      feed: 150,
    })
    expect(point.bottom).toBeCloseTo(-12.5 - tip, 12)
    const through = drillMove(
      generateDrilling(
        drillingInput(stock, hole({ kind: 'through' }), drill(6), {
          cycle: 'chipBreak',
          peckDepth: 3,
          chipBreakBack: 0.5,
          breakthrough: 0.5,
        }),
      ),
    )
    expect(through).toMatchObject({ cycle: 'chipBreak', peck: 3, back: 0.5 })
    expect(through.bottom).toBeCloseTo(-20.5 - tip, 12)
  })

  describe('a spot with a V-bit (DF1294)', () => {
    const vBit = (tipDiameter = 0.2, angle = 90) => chamferMill(6, angle, tipDiameter)
    const SIMPLE = { cycle: 'simple', breakthrough: 0.5 } as const
    const spot = (
      diameter: number,
      tool = vBit(),
      strategy: Parameters<typeof drillingInput>[3] = SIMPLE,
    ) =>
      generateDrilling(
        drillingInput(
          stock,
          hole({ kind: 'drillPoint', depth: 0, pointAngle: 90 }, diameter),
          tool,
          strategy,
        ),
      )

    it('plunges once, to where the cone is as wide as the spot at the surface', () => {
      const m = drillMove(spot(2.2))
      expect(m).toMatchObject({ at: [15, 15], top: -0.5, cycle: 'simple', feed: 150 })
      // (2.2 − 0.2) / 2 / tan 45°, no breakthrough
      expect(m.bottom).toBeCloseTo(-1.5, 12)
      expect(drillMove(spot(6)).bottom).toBeCloseTo(-3.4, 12)
    })

    it('refuses what the cone cannot cut', () => {
      expect(spot(6.5).isErr()).toBe(true)
      expect(spot(1, vBit(1)).isErr()).toBe(true)
      expect(spot(2, vBit(0, 60)).isErr()).toBe(true)
      expect(spot(2, vBit(), { cycle: 'peck', peckDepth: 1, breakthrough: 0.5 }).isErr()).toBe(true)
      // a drill has no depth to go to, a V-bit no through hole
      expect(spot(6, drill(6)).isErr()).toBe(true)
      expect(
        generateDrilling(drillingInput(stock, hole({ kind: 'through' }), vBit(), SIMPLE)).isErr(),
      ).toBe(true)
    })
  })

  /** Full turns of a descending helix. */
  const descending = (tp: Toolpath) =>
    steps(tp).flatMap(({ from, move }) =>
      move.kind === 'arc' && move.to[2] < from[2] ? [{ from, move }] : [],
    )
  const helixTurns = (tp: Toolpath) =>
    Math.round(
      descending(tp).reduce((a, s) => a + Math.abs(arcSweep(s.from, s.move)), 0) / (2 * Math.PI),
    )

  /** Helical boring of a flat hole of `diameter`, 7 deep, from Z −0.5: all properties. */
  function checkHelix(diameter: number, toolDiameter: number, helixPitch: number, rampAngle = 3) {
    const op = hole({ kind: 'flat', depth: 7 }, diameter)
    const tool = endMill(toolDiameter)
    const input = drillingInput(stock, op, tool, {
      cycle: 'helix',
      helixPitch,
      rampAngle,
      breakthrough: 0.5,
      direction: 'conventional',
    })
    const tp = generateDrilling(input).unwrap()
    const rho = (diameter - toolDiameter) / 2
    // DF159: below R/4 the helix is held by the plunge rate only, not the ramp angle
    const plunging = rho < (HELIX_PLUNGE_FRACTION * toolDiameter) / 2
    expect(
      violations(tp, {
        feedRate: 600,
        plungeRate: 150,
        rampAngle: plunging ? 89.9 : rampAngle,
        verticalAtMostPlunge: true,
        retractZ: 1.5,
        clearanceZ: 10,
        targetZ: -7.5,
        contains: (p) =>
          p[2] > -0.5 + 1e-9 ||
          (p[2] >= -7.5 - 1e-9 && Math.hypot(p[0] - 15, p[1] - 15) <= rho + 1e-9),
      }),
    ).toEqual([])
    // no turn descends more than the helix pitch
    let angle = 0
    let top: number | undefined
    for (const s of steps(tp)) {
      if (s.move.kind === 'arc' && s.move.to[2] < s.from[2]) {
        top ??= s.from[2]
        angle += Math.abs(arcSweep(s.from, s.move))
        if (angle >= 2 * Math.PI - 1e-9) {
          expect(top! - s.move.to[2]).toBeLessThanOrEqual(helixPitch + 1e-9)
          angle = 0
          top = s.move.to[2]
        }
      }
    }
    const map = new Heightmap(30, 30, 0.2)
    map.sweep(tool, tp)
    const wrong: string[] = []
    for (let i = 0; i < map.nx; i++)
      for (let j = 0; j < map.ny; j++) {
        const [x, y] = map.center(i, j)
        const r = Math.hypot(x - 15, y - 15)
        const h = map.z[j * map.nx + i]!
        if (r < diameter / 2 - 0.1 && Math.abs(h + 7.5) > 1e-9) wrong.push(`left at ${x},${y}`)
        if (r > diameter / 2 + 1e-9 && h !== 0) wrong.push(`outside at ${x},${y}`)
      }
    expect(wrong.slice(0, 3)).toEqual([])
    return tp
  }

  it('helical boring: pitch, ramp angle, plunge rate, the wall and a flat floor', () => {
    expect(steps(checkHelix(10, 6, 2)).every((s) => s.move.kind !== 'arc' || s.move.cw)).toBe(true)
    // a steep pitch on a small circle is capped by the ramp angle
    checkHelix(10, 6, 2, 10)
  })

  /** How deep each uninterrupted descent of the rough pass goes into uncut material (mm). */
  const bites = (tp: Toolpath): number[] => {
    const out: number[] = []
    let floor = -0.5
    let low = floor
    const at = steps(tp).flatMap(({ from, move }) => [from[2], move.to[2]])
    for (const z of [...at, 10]) {
      low = Math.min(low, z)
      if (z > -0.5 + 1e-9 && low < floor) {
        out.push(floor - low)
        floor = low
      }
    }
    return out
  }

  it('a hole a little larger than the tool: a helix capped by the ramp angle', () => {
    // ρ = 1 ≥ R/4: 2π · tan 3° ≈ 0.33 mm per turn
    const capped = checkHelix(8, 6, 1.5)
    expect(helixTurns(capped)).toBe(Math.ceil(7 / (2 * Math.PI * Math.tan((3 * Math.PI) / 180))))
    expect(capped.passes.flatMap((p) => p.moves).some((m) => m.kind === 'drill')).toBe(false)
  })

  // TP1 (docs/modes/plan-v0.1.md#a-bore-barely-wider-than-its-tool-tp1)
  it.each([6.005, 6.02, 6.1, 6.4, 7.4])(
    'a Ø%s hole with a Ø6 end mill: pecks at the centre, out of the hole between, then its wall',
    (diameter) => {
      const tp = checkHelix(diameter, 6, 1.5)
      const drill = drillMove(Ok(tp) as never)
      expect(drill).toMatchObject({ at: [15, 15], cycle: 'peck', peck: 1.5, feed: 150 })
      const deep = bites(tp)
      expect(Math.max(...deep)).toBeLessThanOrEqual(1.5 + 1e-9)
      expect(deep.reduce((a, d) => a + d, 0)).toBeCloseTo(7, 9)
      // the hole comes out at its size, not the tool's; under the fit tolerance they are the same
      const reach = Math.max(
        ...steps(tp).map(({ move }) =>
          move.kind === 'arc' ? Math.hypot(move.to[0] - 15, move.to[1] - 15) : 0,
        ),
      )
      expect(2 * reach + 6).toBeCloseTo(diameter === 6.005 ? 6 : diameter, 9)
      // the lap goes down in turns of the pitch too, never faster than the plunge rate
      if (reach > 0) expect(helixTurns(tp)).toBe(5)
    },
  )

  it('golden: peck and chip-break cycles', async () => {
    for (const strategy of [
      { cycle: 'peck', peckDepth: 4, breakthrough: 0.5 },
      { cycle: 'chipBreak', peckDepth: 4, chipBreakBack: 0.5, breakthrough: 0.5 },
    ] as const) {
      const tp = generateDrilling(
        drillingInput(
          stock,
          hole({ kind: 'drillPoint', depth: 10, pointAngle: 118 }),
          drill(6),
          strategy,
        ),
      ).unwrap()
      expect(
        violations(tp, {
          feedRate: 600,
          plungeRate: 150,
          retractZ: 1.5,
          clearanceZ: 10,
          targetZ: -10.5 - tipLength(6, 118),
          contains: () => true,
        }),
      ).toEqual([])
      await expectToolpathGolden(tp, `__golden__/drilling-${strategy.cycle}.txt`)
    }
  })

  it('rejects a drill whose point angle differs from the hole bottom by more than 0.5°', () => {
    const op = hole({ kind: 'drillPoint', depth: 10, pointAngle: 118 })
    const simple = { cycle: 'simple', breakthrough: 0.5 } as const
    const r = generateDrilling(drillingInput(stock, op, drill(6, 135), simple))
    expect(r.unwrapErr().code).toBe('plan.check')
    expect(r.unwrapErr().issues[0]!.rule).toBe('pointAngle')
    expect(generateDrilling(drillingInput(stock, op, drill(6, 118.4), simple)).isOk()).toBe(true)
  })

  it('rejects mismatched tools and bottoms', () => {
    const code = (r: ReturnType<typeof generateDrilling>) => r.unwrapErr().issues[0]!.rule
    const simple = { cycle: 'simple', breakthrough: 0.5 } as const
    expect(
      code(generateDrilling(drillingInput(stock, hole({ kind: 'through' }), drill(5), simple))),
    ).toBe('drillSize')
    expect(
      code(
        generateDrilling(drillingInput(stock, hole({ kind: 'flat', depth: 3 }), drill(6), simple)),
      ),
    ).toBe('flatNeedsEndMill')
    expect(
      code(generateDrilling(drillingInput(stock, hole({ kind: 'through' }), endMill(6), simple))),
    ).toBe('cycleNeedsDrill')
    const helix = {
      cycle: 'helix',
      helixPitch: 1,
      rampAngle: 3,
      breakthrough: 0.5,
      direction: 'climb',
    } as const
    expect(
      code(generateDrilling(drillingInput(stock, hole({ kind: 'through' }), endMill(2), helix))),
    ).toBe('boringToolSize')
    expect(
      code(generateDrilling(drillingInput(stock, hole({ kind: 'through' }), drill(6), helix))),
    ).toBe('helixNeedsEndMill')
  })

  // FR2 (docs/modes/fits.md#bores-fr2): a helical bore's lap
  describe('the lap of a bore with a walls pass', () => {
    const lapped = (
      diameter: number,
      tool: number,
      allowance: number,
      stepdown: number,
      bottom: DrillingOperation['bottom'] = { kind: 'flat', depth: 7 },
    ) => {
      const input = drillingInput(stock, hole(bottom, diameter), endMill(tool), {
        cycle: 'helix',
        helixPitch: 1.5,
        rampAngle: 3,
        breakthrough: 0.5,
        direction: 'climb',
        finish: { allowance, stepdown },
      })
      return generateDrilling({ ...input, cutting: { ...input.cutting, finishFeedRate: 400 } })
    }
    const fed = (tp: Toolpath, kind: 'rough' | 'finish') =>
      steps({ ...tp, passes: tp.passes.filter((p) => p.kind === kind) }).filter(
        (s) => s.move.kind !== 'rapid',
      )
    const r = (p: readonly number[]) => Math.hypot(p[0]! - 15, p[1]! - 15)

    it('roughs to the allowance, laps the wall from the top to the floor, cuts nothing beyond', () => {
      const tp = lapped(10, 6, 0.2, 2).unwrap()
      expect(tp.passes.map((p) => p.kind)).toEqual(['rough', 'finish'])
      // the roughing helix leaves 0.2 on the wall
      expect(Math.max(...fed(tp, 'rough').map((s) => r(s.move.to)))).toBeCloseTo(1.8, 9)
      // every lap point away from the centre is at the wall: Ø 10 ± 0.001 at every depth
      const lap = fed(tp, 'finish').filter((s) => r(s.move.to) > 1e-6)
      for (const s of lap) expect(Math.abs(2 * r(s.move.to) + 6 - 10)).toBeLessThanOrEqual(0.001)
      const zs = lap.map((s) => s.move.to[2]!)
      expect(Math.min(...zs)).toBeCloseTo(-7.5, 9)
      // from the material top (Z −0.5)
      expect(
        Math.max(...lap.filter((s) => s.move.kind === 'arc').map((s) => s.from[2])),
      ).toBeCloseTo(-0.5, 9)
      // turns of at most the finishing stepdown
      let angle = 0
      let top = -0.5
      for (const s of fed(tp, 'finish')) {
        if (s.move.kind !== 'arc' || !(s.move.to[2] < s.from[2])) continue
        angle += Math.abs(arcSweep(s.from, s.move))
        if (angle >= 2 * Math.PI - 1e-9) {
          expect(top - s.move.to[2]).toBeLessThanOrEqual(2 + 1e-9)
          angle = 0
          top = s.move.to[2]
        }
      }
      // within the hole, descents no faster than the plunge rate and no steeper than the helix's
      // 3° ramp angle, the lap's too
      expect(
        violations(tp, {
          feedRate: 600,
          plungeRate: 150,
          rampAngle: 3,
          verticalAtMostPlunge: true,
          retractZ: 1.5,
          clearanceZ: 10,
          targetZ: -7.5,
          contains: (p) => p[2] > -0.5 + 1e-9 || (p[2] >= -7.5 - 1e-9 && r(p) <= 2 + 1e-9),
        }),
      ).toEqual([])
      // the lap's flat circle at the finishing feed's inside-arc feed (F13): 400 · 4/10
      const flat = fed(tp, 'finish').filter(
        (s) => s.move.kind === 'arc' && s.move.to[2] === s.from[2],
      )
      expect(flat.length).toBeGreaterThan(0)
      for (const s of flat) expect((s.move as { feed: number }).feed).toBeCloseTo(160, 9)
      // the bore: floor flat at −7.5 inside Ø 10, nothing outside
      const map = new Heightmap(30, 30, 0.2)
      map.sweep(endMill(6), tp)
      const wrong: string[] = []
      for (let i = 0; i < map.nx; i++)
        for (let j = 0; j < map.ny; j++) {
          const [x, y] = map.center(i, j)
          const h = map.z[j * map.nx + i]!
          const d = Math.hypot(x - 15, y - 15)
          if (d < 5 - 0.1 && Math.abs(h + 7.5) > 1e-9) wrong.push(`left at ${x},${y}`)
          if (d > 5 + 1e-9 && h !== 0) wrong.push(`outside at ${x},${y}`)
        }
      expect(wrong.slice(0, 3)).toEqual([])
    })

    /** The steepest lap turn at the wall (degrees): its descent over its arc length. */
    const lapAngle = (tp: Toolpath) =>
      Math.max(
        ...fed(tp, 'finish').flatMap(({ from, move }) => {
          if (move.kind !== 'arc' || !(move.to[2] < from[2])) return []
          const along = Math.abs(arcSweep(from, move)) * r(from)
          return [(Math.atan((from[2] - move.to[2]) / along) * 180) / Math.PI]
        }),
      )

    it('laps no steeper than the helix angle: a 20 mm through bore and a small Ø 4 bore', () => {
      // a stepdown of the whole depth would be ~39° on the through bore; the 3° helix angle caps it
      const through = lapped(10, 6, 0.2, 20, { kind: 'through' }).unwrap()
      expect(lapAngle(through)).toBeLessThanOrEqual(3 + 1e-9)
      expect(lapAngle(through)).toBeGreaterThan(2.5)
      const small = lapped(4, 3, 0.1, 7).unwrap()
      expect(lapAngle(small)).toBeLessThanOrEqual(3 + 1e-9)
      // the wall still at Ø 4 at every lap point
      for (const s of fed(small, 'finish').filter((x) => r(x.move.to) > 1e-6))
        expect(Math.abs(2 * r(s.move.to) + 3 - 4)).toBeLessThanOrEqual(0.001)
    })

    it('a tool too big for the allowance plunges at the centre and the lap takes the rest', () => {
      // Ø 6.2 with Ø 6: 0.1 of room for a 0.2 allowance
      const tp = lapped(6.2, 6, 0.2, 2).unwrap()
      // DF159: a wall radius of 0.1 < R/4 laps in turns of the stepdown, not of 2π·0.1·tan 3°
      // (7 mm in 4 turns, not 213), each held by the plunge rate
      const turns = fed(tp, 'finish').reduce(
        (a, { from, move }) =>
          move.kind === 'arc' && move.to[2] < from[2] - 1e-9
            ? a + Math.abs(arcSweep(from, move)) / (2 * Math.PI)
            : a,
        0,
      )
      expect(Math.round(turns)).toBe(4)
      expect(
        violations(tp, {
          feedRate: 600,
          plungeRate: 150,
          rampAngle: 89.9,
          verticalAtMostPlunge: true,
          retractZ: 1.5,
          clearanceZ: 10,
          targetZ: -7.5,
          contains: (p) => p[2] > -0.5 + 1e-9 || (p[2] >= -7.5 - 1e-9 && r(p) <= 0.1 + 1e-9),
        }),
      ).toEqual([])
      expect(Math.max(...fed(tp, 'rough').map((s) => r(s.move.to)))).toBeCloseTo(0, 9)
      for (const s of fed(tp, 'finish').filter((x) => r(x.move.to) > 1e-6))
        expect(r(s.move.to)).toBeCloseTo(0.1, 9)
    })

    it('TP1: a pecked bore leaves the lap its allowance and no more', () => {
      // Ø 7.2 with Ø 6: ρ 0.6, less 0.2 is 0.4 < R/4: pecked, opened to 0.4, then lapped
      const tp = lapped(7.2, 6, 0.2, 7).unwrap()
      expect(tp.passes.map((p) => p.kind)).toEqual(['rough', 'finish'])
      expect(drillMove(Ok(tp) as never)).toMatchObject({ cycle: 'peck', peck: 1.5 })
      expect(Math.max(...fed(tp, 'rough').map((s) => r(s.move.to)))).toBeCloseTo(0.4, 9)
      expect(Math.max(...fed(tp, 'finish').map((s) => r(s.move.to)))).toBeCloseTo(0.6, 9)
    })

    it('without an allowance left to cut there is no lap', () => {
      const tp = lapped(10, 6, 0, 2).unwrap()
      expect(tp.passes.map((p) => p.kind)).toEqual(['rough'])
    })

    it('refuses a lap stepdown of 0', () => {
      expect(lapped(10, 6, 0.2, 0).isErr()).toBe(true)
    })
  })
})
