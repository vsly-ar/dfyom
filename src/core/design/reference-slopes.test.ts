// Slopes of a reference model read as sloped pockets (DIR8): the model's face is found with its
// plane, region and depth, and what the suggestions make is the model again. Each case designs a
// part, writes it as an STL, recognises that and sends the rows to an empty part.
// Doc: docs/modes/import.md#slopes
// @module-tag heavy
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import {
  compare,
  compareSetup,
  importAt,
  partStl,
  SOURCES,
  type CompareSetup,
} from './reference-compare.testing'
import type { Recognition, RecognisedOperation } from './reference-operations'
import { recreateOperations } from './reference-suggest'
import { binaryStl, gridLines, heightFieldSoup } from './stl.testing'

type Run = (command: string, args: object) => Promise<unknown>
const rect = (u: number, v: number, l: number, w: number) => ({
  kind: 'rectangle',
  center: [String(u), String(v)],
  length: String(l),
  width: String(w),
})

let models = 0
/** The STL placed on an empty part, recognised, recreated and compared with the model. */
async function again(
  bytes: Uint8Array,
  min: readonly number[],
  o: { stock?: object; before?: (s: CompareSetup) => Promise<unknown> } = {},
) {
  const path = `/m/slope${++models}.stl`
  SOURCES[path] = bytes
  const s = await compareSetup(o.stock)
  await o.before?.(s)
  const referenceId = await importAt(s, path, min)
  const find = async () =>
    expectOk(
      await s.d.queryAsync(
        'design.reference.find',
        { partId: s.partId, referenceId, kind: 'operations' },
        { kind: 'ui', id: 'w' },
      ),
    ).value as Recognition
  const found = await find()
  const rows = found.operations
  const stats = async () => {
    expectOk(
      await recreateOperations(rows, new Set(rows.keys()), s.partId, (command, args) =>
        s.d.dispatch(command, args, { kind: 'ui', id: 'w' }).then((r) => r.map((x) => x.value)),
      ),
    )
    // DF1612: a second look finds every one of them on the part
    expect((await find()).operations.map((x) => x.existing?.status)).toEqual(rows.map(() => 'same'))
    return (await compare(s, { threshold: 0.03 })).stats
  }
  return { s, found, slopes: rows.filter((x) => x.role === 'slope'), stats }
}
/** A part designed by `design`, as a model. */
async function model(design: (run: Run, partId: string) => Promise<unknown>, stock?: object) {
  const s = await compareSetup(stock)
  await design((c, a) => s.run(c, { partId: s.partId, ...a }), s.partId)
  const { bytes, min } = await partStl(s)
  return again(bytes, min)
}
const slope = async (run: Run, plane: object, pocket: object) => {
  const { planeId } = (await run('design.plane.set', plane)) as { planeId: string }
  return run('design.pocket.add', { slope: planeId, ...pocket })
}
type Again = Awaited<ReturnType<typeof again>>
/** Everything is explained, nothing cuts into the model, and it comes out the same. */
async function same(m: Again, volume = 1) {
  expect(m.found.findings).toEqual([])
  expect(m.found.coverage.unaccountedVolume).toBe(0)
  expect(m.found.operations.filter((x) => x.overcut !== undefined)).toEqual([])
  const r = await m.stats()
  expect(r.maxExtra).toBeLessThanOrEqual(0.03)
  expect(r.maxMissing).toBeLessThanOrEqual(0.03)
  expect(r.extraVolume).toBeLessThan(volume)
  expect(r.missingVolume).toBeLessThan(volume)
}

describe('a sloped pocket comes back as a sloped pocket', () => {
  it.each([
    ['uMin', 15, 2],
    ['uMax', 7.5, 3],
    ['vMin', 25, 1],
    ['vMax', 1, 5],
    ['uMin', 0.7, 2],
  ])('hinge %s, %d°, %d mm deep', async (hinge, angle, depth) => {
    const m = await model((run) =>
      slope(
        run,
        { hinge, angle: `${angle}°` },
        { depth: String(depth), shape: rect(50, 30, 40, 30) },
      ),
    )
    expect(m.slopes).toHaveLength(1)
    expect(m.slopes[0]).toMatchObject({
      face: 'stock.top',
      depth,
      suggest: { plane: { face: '+z', hinge, angle: `${angle}°` } },
    })
    await same(m)
  })

  it('nearly upright: 78° in a short pocket', async () => {
    const m = await model((run) =>
      slope(run, { angle: '78°' }, { depth: '1', shape: rect(50, 30, 3, 30) }),
    )
    expect(m.slopes[0]!.suggest.plane!.angle).toBe('78°')
    await same(m)
  })

  it('from the bottom', async () => {
    const m = await model((run) =>
      slope(
        run,
        { face: '-z', hinge: 'vMin', angle: '12°' },
        { on: 'stock.bottom', depth: '2', shape: rect(50, 30, 40, 30) },
      ),
    )
    expect(m.slopes[0]).toMatchObject({ face: 'stock.bottom', depth: 2 })
    await same(m)
  })

  it('open at the side, running out at the bottom of the block', async () => {
    const m = await model((run) =>
      slope(run, { angle: '20°' }, { depth: '0', shape: rect(80, 30, 60, 80) }),
    )
    expect(m.slopes[0]!.depth).toBe(0)
    await same(m)
  })

  it('cut by a pocket and by a through hole', async () => {
    const m = await model(async (run) => {
      await slope(run, { angle: '10°' }, { depth: '1', shape: rect(50, 30, 60, 40) })
      await run('design.pocket.add', { depth: '14', shape: rect(45, 25, 16, 12) })
      await run('design.hole.add', { center: ['70', '40'], diameter: '6' })
    })
    expect(m.slopes).toHaveLength(1)
    await same(m, 3)
  })

  it('with a blind hole, and a slope on the floor of a pocket', async () => {
    const m = await model(async (run) => {
      await slope(run, { angle: '8°', hinge: 'uMin' }, { depth: '1', shape: rect(27, 30, 40, 44) })
      await run('design.hole.add', {
        center: ['30', '40'],
        diameter: '5',
        bottom: 'flat',
        depth: '12',
      })
      await run('design.pocket.add', { depth: '4', shape: rect(75, 30, 36, 40) })
      await slope(run, { angle: '15°', hinge: 'vMin' }, { depth: '6', shape: rect(75, 30, 20, 20) })
    })
    expect(m.slopes).toHaveLength(2)
    await same(m, 3)
  })

  it('two slopes of one plane share its record', async () => {
    const m = await model(async (run) => {
      const { planeId } = (await run('design.plane.set', { angle: '10°' })) as { planeId: string }
      for (const v of [15, 45])
        await run('design.pocket.add', { slope: planeId, depth: '2', shape: rect(50, v, 60, 16) })
    })
    expect(m.slopes).toHaveLength(2)
    await same(m)
    expect(m.s.d.doc.parts[m.s.partId]!.planes).toHaveLength(1)
  })
})

/** A block under a height field as a model. */
const field = (
  xs: readonly number[],
  ys: readonly number[],
  z: (x: number, y: number) => number,
  o: Parameters<typeof again>[2] = {},
) => again(binaryStl(heightFieldSoup(xs, ys, z)), [0, 0, -20], o)

describe('a model with slopes that no pocket made', () => {
  it('a wedge over a level step, on a stock that is thicker (faced first)', async () => {
    const m = await field([0, 20, 70, 100], [0, 60], (x) =>
      x <= 20 ? 18 : 18 - Math.min(50, x - 20) / 5,
    )
    expect(m.found.operations.map((x) => x.role)).toEqual(['facing', 'outline', 'step', 'slope'])
    await same(m)
  })
  it('a roof: two slopes from one ridge', async () => {
    const m = await field([0, 50, 100], [0, 60], (x) => 20 - Math.abs(x - 50) / 4)
    expect(m.slopes.map((x) => x.suggest.plane!.hinge).sort()).toEqual(['uMax', 'uMin'])
    await same(m)
  })
  it('an island on a ramp stays, and the ramp round it is one slope', async () => {
    const up = 0.001
    const m = await field(
      [0, 30, 30 + up, 50 - up, 50, 100],
      [0, 20, 20 + up, 40 - up, 40, 60],
      (x, y) => (x > 30 && x < 50 && y > 20 && y < 40 ? 20 : 20 - x / 10),
    )
    expect(m.slopes).toHaveLength(1)
    await same(m)
  })
  it.each(['+z', '-z'])('a part smaller than its stock, read from %s', async (face) => {
    // the part's frame is 60 × 40 at (10, 5) of the stock; the model stands where the part does
    const z = (x: number, y: number) => 20 - (x < 20 ? 0 : (x - 20) / 8) - 0 * y
    const soup = heightFieldSoup([0, 20, 60], [0, 40], z)
    const down = soup.map((v, i) => (i % 3 === 0 ? v : i % 3 === 1 ? 40 - v : 20 - v))
    const m = await again(binaryStl(face === '+z' ? soup : down), [10, 5, -20], {
      before: (s) =>
        s.run('design.part.update', {
          partId: s.partId,
          frame: { size: ['60', '40'], at: ['10', '5'] },
        }),
    })
    expect(m.slopes[0]!.suggest.plane).toMatchObject({ face, angle: '7.13°' })
    await same(m)
  })
  it('a plane the part has already is used', async () => {
    const m = await field([0, 100], [0, 60], (x) => 20 - x / 10, {
      before: (s) =>
        s.run('design.plane.set', { partId: s.partId, hinge: 'uMin', angle: `${m0}°` }),
    })
    expect(m.slopes[0]!.suggest.plane).toBeUndefined()
    expect(m.slopes[0]!.suggest.args['slope']).toBe('plane1')
    await same(m)
  })
  const m0 = 5.7106

  it('an edge chamfer all round stays one row, and a drafted wall a finding', async () => {
    // a block of 100 × 60 × 20, its top edge broken 2 × 45°
    const ring = (d: number, z: number) => [
      [d, d, z],
      [100 - d, d, z],
      [100 - d, 60 - d, z],
      [d, 60 - d, z],
    ]
    const rings = [ring(0, 0), ring(0, 18), ring(2, 20)]
    const quad = ([a, b, c, d]: number[][]) => [a, b, c, a, c, d].flat() as number[]
    const soup = [
      ...quad([...rings[0]!].reverse()),
      ...quad(rings[2]!),
      ...[0, 1].flatMap((r) =>
        [0, 1, 2, 3].flatMap((k) => {
          const n = (k + 1) % 4
          return quad([rings[r]![k]!, rings[r]![n]!, rings[r + 1]![n]!, rings[r + 1]![k]!])
        }),
      ),
    ]
    const m = await again(binaryStl(soup), [0, 0, -20])
    expect(m.found.operations.map((x) => x.role)).toEqual(['outline', 'edge'])
    await same(m)
    const drafted = await field([0, 98, 100], [0, 60], (x) => (x > 98 ? 0.1 : 20))
    expect(drafted.slopes).toEqual([])
    expect(drafted.found.findings.map((x) => x.kind)).toContain('nonVerticalWall')
  })
  it('a round is no slope, and neither is a face askew to the edges', async () => {
    const crown = await field(gridLines(0, 100, 40), [0, 60], (x) => 20 - (x - 50) ** 2 / 250)
    expect(crown.slopes).toEqual([])
    expect(crown.found.findings.length).toBeGreaterThan(0)
    const askew = await field([0, 100], [0, 60], (x, y) => 20 - x / 20 - y / 20)
    expect(askew.slopes).toEqual([])
    expect(askew.found.findings.length).toBeGreaterThan(0)
  })
})

describe('design.reference.face: the sloped pocket of a picked face (UXD-03)', () => {
  /** The first triangle whose middle is at (x, y) within its reach and that `is` accepts. */
  const at = (soup: readonly number[], is: (c: number[], normalZ: number) => boolean): number => {
    for (let t = 0; t < soup.length / 9; t++) {
      const v = [0, 1, 2].map((i) => soup.slice(t * 9 + i * 3, t * 9 + i * 3 + 3))
      const c = [0, 1, 2].map((k) => (v[0]![k]! + v[1]![k]! + v[2]![k]!) / 3)
      const [a, b] = [1, 2].map((i) => [0, 1].map((k) => v[i]![k]! - v[0]![k]!))
      if (is(c, a![0]! * b![1]! - a![1]! * b![0]!)) return t
    }
    throw new Error('no such triangle')
  }
  const pick = async (s: CompareSetup, triangle: number, face?: string) =>
    expectOk(
      await s.d.queryAsync(
        'design.reference.face',
        { partId: s.partId, triangle, ...(face === undefined ? {} : { face }) },
        { kind: 'ui', id: 'w' },
      ),
    ).value as {
      face: string
      tilt: number
      refusal?: string
      angle?: number
      operation?: RecognisedOperation
    }
  const add = async (s: CompareSetup, row: RecognisedOperation) =>
    expectOk(
      await recreateOperations([row], new Set([0]), s.partId, (command, args) =>
        s.d.dispatch(command, args, { kind: 'ui', id: 'w' }).then((r) => r.map((x) => x.value)),
      ),
    )
  /** 100 × 60 × 20: a step down 3 mm at x 20, then a slope of 10° to x 80, a wall up again. */
  const ramp = Math.tan((10 * Math.PI) / 180)
  const xs = [0, 20, 20.001, 80, 80.001, 100]
  const soup = heightFieldSoup(xs, [0, 60], (x) =>
    x < 20.0005 || x > 80.0005 ? 20 : 17 - (x - 20) * ramp,
  )

  it('gives the plane, the shape and the depth; added, the part is the model', async () => {
    const m = await again(binaryStl(soup), [0, 0, -20])
    const on = at(soup, (c, n) => c[0]! > 30 && c[0]! < 70 && c[2]! > 5 && n > 0)
    const found = await pick(m.s, on)
    expect(found).toMatchObject({ face: 'stock.top', angle: 10 })
    expect(found.refusal).toBeUndefined()
    expect(found.operation!.suggest).toMatchObject({
      args: { on: 'stock.top', slope: '$plane' },
      plane: { face: '+z', hinge: 'uMin', angle: '10°' },
    })
    await add(m.s, found.operation!)
    const { stats } = await compare(m.s, { threshold: 0.03 })
    expect(stats.maxExtra).toBeLessThanOrEqual(0.03)
    expect(stats.maxMissing).toBeLessThanOrEqual(0.03)
    // the plane it made serves the same face again
    const again2 = await pick(m.s, on)
    expect(again2.operation!.suggest.plane).toBeUndefined()
    expect(again2.operation!.suggest.args['slope']).not.toBe('$plane')
    // read from the bottom, it is still cut from the top it faces
    expect((await pick(m.s, on, 'stock.bottom')).face).toBe('stock.top')
  })

  it('says why a face is no slope', async () => {
    const m = await again(binaryStl(soup), [0, 0, -20])
    const why = async (t: number) => {
      const r = await pick(m.s, t)
      expect(r.operation).toBeUndefined()
      return r.refusal
    }
    expect(await why(at(soup, (c, n) => c[0]! < 20 && c[2]! > 19 && n > 0))).toBe('level')
    expect(await why(at(soup, (c, n) => c[2]! < 1 && n < 0))).toBe('level')
    expect(await why(at(soup, (c) => c[0]! < 0.001))).toBe('upright')
    const r = await m.s.d.queryAsync(
      'design.reference.face',
      { partId: m.s.partId, triangle: 1e6 },
      { kind: 'ui', id: 'w' },
    )
    expect(r.isErr()).toBe(true)
  })

  it('a facet of a curved surface is refused', async () => {
    const round = heightFieldSoup(
      gridLines(0, 100, 40),
      [0, 60],
      (x) => 20 - 10 * Math.sin((Math.PI * x) / 100),
    )
    const m = await again(binaryStl(round), [0, 0, -20])
    const r = await pick(
      m.s,
      at(round, (c, n) => c[0]! > 20 && c[0]! < 30 && c[2]! > 5 && n > 0),
    )
    expect(r.refusal).toBe('curved')
  })
})
