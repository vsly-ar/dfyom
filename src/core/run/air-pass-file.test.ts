// The lifted file (docs/modes/run-air-pass.md#files-ap2): no move under the stock top plus the gap,
// the same path in X and Y, the spindle and coolant off, and everything that cannot be shown to
// stay up refused with its line. The result is read by a reader of its own, not the app's parser.
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { fileStockTop, liftFile, type AirPassFileOptions } from './air-pass-file'
import { prepareGcodeFile } from './gcode-file'

type V3 = [number, number, number]

/** Machine coordinates: the work zero at (−200, −150, −50), the tool 30 mm over it. */
const ZERO: V3 = [-200, -150, -50]
const AT = { workZero: ZERO, mpos: [-200, -150, -20] as V3 }

const prepare = (lines: readonly string[]) => {
  const file = prepareGcodeFile(`${lines.join('\n')}\n`)
  expect(file.refusals).toEqual([])
  return file
}
const lift = (lines: readonly string[], opts: AirPassFileOptions = {}, at = AT) =>
  liftFile(prepare(lines), { ceiling: -1, ...opts }, at)

/** Every point of the moves (machine mm) and the M words, read word by word. */
function read(lines: readonly string[], mpos: V3 = AT.mpos) {
  let pos = [...mpos] as V3
  let scale = 1
  let absolute = true
  const points: V3[] = [pos]
  const words: string[] = []
  for (const raw of lines) {
    const text = raw.replace(/\([^)]*\)/g, '').replace(/;.*$/, '')
    const found = [...text.matchAll(/([A-Z])\s*(-?\d*\.?\d+)/g)].map(
      (m) => [m[1]!, Number(m[2])] as const,
    )
    for (const [k, v] of found) {
      if (k === 'M') words.push(`M${v}`)
      if (k !== 'G') continue
      if (v === 20) scale = 25.4
      if (v === 21) scale = 1
      if (v === 90) absolute = true
      if (v === 91) absolute = false
    }
    const machine = found.some(([k, v]) => k === 'G' && v === 53)
    const to = pos.map((p, a) => {
      const w = found.find(([k]) => k === 'XYZ'[a])
      if (w === undefined) return p
      const v = w[1] * scale
      return machine ? v : absolute ? v + ZERO[a]! : p + v
    }) as V3
    if (to.some((v, a) => v !== pos[a])) points.push(to)
    pos = to
  }
  return { points, words }
}
const workZ = (p: V3) => p[2] - ZERO[2]

const HEAD = ['G90 G94', 'G17', 'G21']
const CUT = [
  ...HEAD,
  '(Pocket)',
  'M3 S18000',
  'M8',
  'G0 X10 Y10',
  'G0 Z15',
  'G0 Z5',
  'G1 Z-4 F150',
  'G1 X40 F900',
  'G2 X50 Y20 I0 J10 Z-6',
  'G91',
  'G1 Z-2',
  'G1 X5',
  'G0 Z10',
  'G90',
  'G0 Z15',
  'M9',
  'M5',
  'M30',
]

describe('liftFile', () => {
  it('raises every absolute Z, keeps relative ones, line for line; spindle and coolant off', () => {
    const r = expectOk(lift(CUT))
    // deepest −8: 10 mm puts it 2 mm over the stock
    expect(r.summary).toEqual({ lift: 10, defaultLift: 10, gap: 2, low: false, lowered: 0 })
    expect(r.lines).toEqual([
      'M5 M9 G90 G94',
      'G17',
      'G21',
      '(Pocket)',
      'M5 S18000',
      'M9',
      'G0 X10 Y10',
      'G0 Z25.000',
      'G0 Z15.000',
      'G1 Z6.000 F150',
      'G1 X40 F900',
      'G2 X50 Y20 I0 J10 Z4.000',
      'G91',
      'G1 Z-2',
      'G1 X5',
      'G0 Z10',
      'G90',
      'G0 Z25.000',
      'M9',
      'M5',
      'M30',
    ])
    expect(r.lifted).toEqual([8, 9, 10, 12, 18])
    const { points, words } = read(r.lines)
    expect(Math.min(...points.map(workZ))).toBeCloseTo(2, 6)
    expect(words.filter((w) => ['M3', 'M4', 'M7', 'M8'].includes(w))).toEqual([])
  })

  it('inches: the Z words in inches, the gap 0.08″', () => {
    const r = expectOk(lift(['G90', 'G20', 'G0 Z0.5', 'G1 X1 Z-0.1251 F10', 'G0 Z0.5']))
    expect(r.summary.gap).toBeCloseTo(0.08 * 25.4, 2)
    const { points } = read(r.lines)
    expect(Math.min(...points.map(workZ))).toBeGreaterThanOrEqual(0.08 * 25.4 - 1e-6)
    expect(r.lines[3]).toMatch(/^G1 X1 Z0\.08\d\d F10$/)
  })

  it('a typed stock top counts; a lower lift needs the confirmation, a plunge is refused', () => {
    const f = [...HEAD, 'G0 Z5', 'G1 Z-3 F100']
    expect(expectOk(lift(f, { stockTop: 4 })).summary.lift).toBe(9)
    const rule = (o: AirPassFileOptions) => expectErrCode(lift(f, o), 'run.airPass').issues[0]?.rule
    expect(rule({ lift: 3 })).toBe('airPassLow')
    expect(rule({ lift: 1.5, lowLift: true })).toBe('airPassTooLow')
    expect(rule({ lift: 60 })).toBe('airPassNoRoom')
    expect(expectOk(lift(f, { lift: 3, lowLift: true })).summary).toMatchObject({
      gap: 0,
      low: true,
    })
  })

  it('retracts are lowered to the Z top and never below their own height', () => {
    // 49 mm up to the ceiling
    const r = expectOk(lift([...HEAD, 'G0 Z45', 'G0 X5', 'G0 Z5', 'G1 Z-10 F100', 'G0 Z45']))
    expect(r.summary).toMatchObject({ lift: 12, lowered: 2 })
    const { points } = read(r.lines)
    expect(Math.max(...points.map(workZ))).toBe(49)
  })

  it.each([
    [
      'a relative plunge from a machine height',
      ['G53 G0 Z-5', 'G91', 'G1 Z-60 F100'],
      'airPassRelative',
      6,
    ],
    ['a relative Z before any height is set', ['G91', 'G1 Z-25 F100'], 'airPassRelative', 5],
    [
      'a relative plunge from a retract lowered to the Z top',
      ['G0 Z45', 'G91', 'G1 Z-50 F100', 'G90', 'G1 Z-10'],
      'airPassRelative',
      6,
    ],
    [
      'a machine move under the lifted program',
      ['G0 Z5', 'G1 Z-3 F100', 'G53 G0 Z-52'],
      'airPassBelow',
      6,
    ],
  ])('refuses %s', (_name, lines, rule, line) => {
    const e = expectErrCode(lift([...HEAD, ...lines]), 'run.airPass')
    expect(e.issues[0]).toMatchObject({ rule, params: { line } })
  })

  it('refuses moves before the units, and across before the tool is up', () => {
    const units = expectErrCode(lift(['G90', 'G0 Z5', 'G21', 'G1 Z-1 F100']), 'run.airPass')
    expect(units.issues[0]).toMatchObject({ rule: 'airPassUnits', params: { line: 2 } })
    const f = [...HEAD, 'G0 X10', 'G0 Z5', 'G1 Z-1 F100']
    const low = { workZero: ZERO, mpos: [-200, -150, -50] as V3 }
    const e = expectErrCode(lift(f, {}, low), 'run.airPass')
    expect(e.issues[0]).toMatchObject({ rule: 'airPassStart', params: { line: 4, z: 0, least: 2 } })
    expectOk(lift(f))
    // straight up first is fine from anywhere
    expectOk(lift([...HEAD, 'G0 Z5', 'G0 X10', 'G1 Z-1 F100'], {}, low))
  })

  it('tool changes: lines kept, off again after each, what Continue must check', () => {
    const r = expectOk(
      lift([
        ...HEAD,
        'T1 M6',
        'M3 S1000',
        'G0 Z5',
        'G1 Z-3 F100',
        'G53 G0 Z-2',
        'T2 M6',
        'M3 S1000',
        'G0 X5 Y5',
        'G0 Z20',
        'G1 Z-1',
        'G53 G0 Z-2',
        'G0 X0',
      ]),
    )
    const marker = r.lines.indexOf('(DFYOM TOOL CHANGE 2: Tool 2)')
    expect(r.lines.slice(marker, marker + 3)).toEqual([
      '(DFYOM TOOL CHANGE 2: Tool 2)',
      'M0',
      'M5 M9 S1000',
    ])
    expect(r.waits).toEqual([
      { line: 4, top: 10, machineLow: { z: -2, above: 2 } },
      { line: marker + 1, top: 25, start: 2, machineLow: { z: -2, above: 2 } },
    ])
    // the new tool's height is not known: no relative Z until one is given
    const rel = lift([...HEAD, 'G0 Z5', 'G1 Z-3 F100', 'T2 M6', 'G91', 'G1 Z-3'])
    expect(expectErrCode(rel, 'run.airPass').issues[0]?.rule).toBe('airPassRelative')
  })

  it('a tool-change marker that does not wait is no tool change: the tool is where it was', () => {
    // DFYOM's own export with its first tool loaded has the marker, not the M0
    const marker = '(DFYOM TOOL CHANGE 1: Flat 6)'
    const low = { workZero: ZERO, mpos: [-200, -150, -50] as V3 }
    const f = [...HEAD, marker, 'M3 S1000', 'G0 X10', 'G0 Z5', 'G1 Z-3 F100']
    expect(expectErrCode(lift(f, {}, low), 'run.airPass').issues[0]).toMatchObject({
      rule: 'airPassStart',
      params: { line: 6 },
    })
    expect(expectOk(lift(f)).waits).toEqual([])
    expect(expectOk(lift([...HEAD, marker, 'M0', 'G0 Z5', 'G1 Z-3 F100'])).waits).toHaveLength(1)
  })

  // docs/modes/run-air-pass.md#zeros-on-other-surfaces-df1557
  describe('tools zeroed on surfaces below the stock top (DF1557)', () => {
    /** A tool change as DFYOM exports it, zeroed `below` the stock top (mm). */
    const change = (n: number, below: number) => [
      ...(below === 0
        ? []
        : [`(Z0 for tool ${n}: Floor, ${below.toFixed(2)} below the stock top)`]),
      `(DFYOM TOOL CHANGE ${n}: Flat ${n})`,
      'M0 ;Install',
    ]
    const cuts = (z: number) => ['M3 S1000', 'G0 Z8', 'G0 X5 Y5', `G1 Z${z} F100`, 'G1 X9', 'G0 Z8']
    /** The lowest point of each tool above the stock top, each touched off on its own surface. */
    const heights = (lines: readonly string[], below: readonly number[]) => {
      const at = lines.flatMap((l, i) => (/^\(DFYOM TOOL/.test(l) ? [i] : []))
      return below.map((s, k) => {
        const zs = lines
          .slice(at[k], at[k + 1])
          .flatMap((l) =>
            /^G[01].* Z|^G[01] Z/.test(l) ? [Number(/Z(-?[\d.]+)/.exec(l)![1])] : [],
          )
        return Math.min(...zs) - s
      })
    }
    const file = (first: readonly string[], ...more: (readonly string[])[]) => [
      ...HEAD,
      ...first,
      ...more.flat(),
    ]

    it('every tool stays the gap over the stock top, whatever surface it is zeroed on', () => {
      const loaded = ['(DFYOM TOOL CHANGE 1: Flat 1)']
      const f = file(
        [...loaded, ...cuts(-3)],
        [...change(2, 3), ...cuts(-3)],
        [...change(3, 0), ...cuts(-3)],
      )
      const r = expectOk(lift(f))
      // tool 2 reaches 6 mm below the stock top
      expect(r.summary.lift).toBeCloseTo(8, 6)
      expect(heights(r.lines, [0, 3, 0])).toEqual([5, 2, 5])
      // the stock 1.5 mm higher than the zero says
      expect(heights(expectOk(lift(f, { stockTop: 1.5 })).lines, [0, 3, 0])).toEqual([
        6.5, 3.5, 6.5,
      ])
    })

    it('a move across and a G53 height at Continue are held against the tool’s own zero', () => {
      const f = file(
        [...change(1, 3), ...cuts(-3)],
        [...change(2, 2), 'G0 X5', 'G0 Z5', 'G53 G0 Z-2'],
      )
      const r = expectOk(lift(f))
      expect(r.waits[1]).toMatchObject({ start: 4, machineLow: { z: -2, above: 4 } })
      // a fixed machine height below the stock top of the tool in the spindle is refused as before
      expect(expectErrCode(lift([...HEAD, 'G53 G0 Z-49.5']), 'run.airPass').issues[0]?.rule).toBe(
        'airPassBelow',
      )
    })

    it('random levels and depths: never lower than the gap over the stock top', () => {
      let seed = 1557
      const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n
      for (let k = 0; k < 300; k++) {
        const below = [0, next(80) / 10, next(80) / 10, next(80) / 10]
        const f = file(
          ['(DFYOM TOOL CHANGE 1: Flat 1)', ...cuts(-next(100) / 10)],
          ...below.slice(1).map((s, i) => [...change(i + 2, s), ...cuts(-next(100) / 10)]),
        )
        const r = lift(f)
        if (r.isErr()) continue
        for (const h of heights(r.unwrap().lines, below))
          expect(h, f.join(' | ')).toBeGreaterThanOrEqual(2 - 1e-6)
      }
    })
  })

  it('any file: refused, or never lower than the gap, the same X and Y, nothing switched on', () => {
    // mulberry32: the same 4000 programs every time
    let seed = 712
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const num = (min: number, max: number) => Math.round((min + random() * (max - min)) * 10) / 10
    const pick = (...of: string[]) => of[Math.floor(random() * of.length)]!
    const line = () => {
      const k = random()
      if (k < 0.35) return `${pick('G0', 'G1')} X${num(0, 60)} Z${num(-12, 12)}`
      if (k < 0.5) return `G1 Z${num(-12, 48)}`
      if (k < 0.7) return `G1 Y${num(-20, 20)}`
      if (k < 0.82) return pick('G90', 'G91', 'G20', 'G21', 'G90', 'G21')
      if (k < 0.88) return `G53 G0 Z${num(-50, -1)}`
      return pick('M3 S9000', 'M4', 'M5', 'M7', 'M8', 'M9', 'M0', 'G4 P1')
    }
    const xy = (ls: readonly string[]) =>
      read(ls)
        .points.map((p) => `${p[0].toFixed(6)} ${p[1].toFixed(6)}`)
        .filter((p, i, all) => p !== all[i - 1])
    const rules = new Set<string | undefined>()
    let ran = 0
    for (let k = 0; k < 4000; k++) {
      const body = Array.from({ length: 1 + Math.floor(random() * 14) }, line)
      const lines = ['G90', 'G21', 'F500', ...body]
      const stockTop = num(0, 8)
      const mpos: V3 = [-200, -150, num(-50, -2)]
      const r = lift(lines, { stockTop }, { workZero: ZERO, mpos })
      if (r.isErr()) {
        rules.add(r.unwrapErr().issues[0]?.rule)
        continue
      }
      ran++
      const v = r.unwrap()
      const air = read(v.lines, mpos)
      const why = lines.join(' | ')
      // the start is where the machine stands; every point after it is the program's
      const lowest = Math.min(Infinity, ...air.points.slice(1).map(workZ))
      expect(lowest, why).toBeGreaterThanOrEqual(stockTop + 2 - 1e-6)
      expect(air.words.filter((w) => ['M3', 'M4', 'M7', 'M8'].includes(w))).toEqual([])
      expect(xy(v.lines), why).toEqual(xy(lines))
    }
    expect(ran).toBeGreaterThan(400)
    expect(rules).toEqual(
      new Set(['airPassRelative', 'airPassBelow', 'airPassStart', 'airPassNoRoom']),
    )
  })
})

describe('fileStockTop (DF1557)', () => {
  const tilt = '(Tilt: Bevel, 15 deg about the front edge of the top face)'
  const left = "(Z0 on the plane: 8.947 mm below the stock's highest point)"
  const hinge = '(Z0 on the plane: at the height of the hinge edge)'
  const marker = '(DFYOM TOOL CHANGE 1: Flat 6)'
  it.each([
    ['no tilted setup', [], 0],
    ['the whole height', [tilt, left], 8.947],
    [
      'the raw height, not the one left',
      [tilt, left, '(Raw stock: 13.917 mm above the plane)'],
      13.917,
    ],
    ['only the hinge edge named', [tilt, hinge, '(Raw stock: 0.5 in above the plane)'], 12.7],
    ['nothing said', [tilt, hinge], undefined],
    [
      'said after the header',
      [tilt, hinge, marker, '(Raw stock: 9 mm above the plane)'],
      undefined,
    ],
  ] as const)('%s', (_, header, top) => {
    expect(fileStockTop([...header, marker, 'G0 Z10'])).toBe(top)
  })
})
