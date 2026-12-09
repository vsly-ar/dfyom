/**
 * User planes in geometry (stock model SM-10b): the plane's frame, a bevel facing, a pocket and a
 * drilling on a 15° plane against their analytic volumes and surfaces, and seeded random parts
 * with planes and axis faces (one piece, no `airSurface` error, slivers ≤ ε_V).
 * Doc: docs/architecture/stock-model.md#the-user-plane-design
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { isRigid } from '../stock/frames'
import { parameterChecks } from './dfm'
import { evaluatePart, type PartEvaluation } from './evaluate'
import { DIRECTIONS, faceFrame, localStock, type Direction } from './face'
import { loadManifold } from './manifold'
import {
  applyPlacement,
  unapplyPlacement,
  type OperationGeometry,
  type PartGeometryInput,
  type Placement,
} from './model'
import {
  PLANE_HINGES,
  planeFrame,
  planeSection,
  sectionIn,
  stockBoxIn,
  type PlaneGeometry,
  type PlaneHinge,
} from './plane'
import type { SolidKernel } from './solid-port'
import { signedVolume } from './testing/mesh-oracles'

let kernel: SolidKernel

beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

const evaluate = (input: PartGeometryInput): PartEvaluation =>
  expectOk(kernel.withSolids((s) => evaluatePart(input, s)))

const STOCK = { length: 100, width: 60, thickness: 30 }
const DEG = Math.PI / 180

/** Plane-frame (u, v, w) of the centroids of every triangle labelled `id`. */
function centroidsIn(e: PartEvaluation, id: string, frame: Placement): [number, number, number][] {
  const s = e.surfaces.indexOf(id)
  const out: [number, number, number][] = []
  for (let t = 0; t < e.triangleSurface.length; t++) {
    if (e.triangleSurface[t] !== s) continue
    const c: [number, number, number] = [0, 0, 0]
    for (let k = 0; k < 3; k++) {
      const v = e.indices[3 * t + k]!
      for (let a = 0; a < 3; a++) c[a]! += e.positions[3 * v + a]! / 3
    }
    out.push(unapplyPlacement(frame, c) as [number, number, number])
  }
  return out
}

const on = (plane: PlaneGeometry, stock = STOCK) => ({
  direction: plane.face,
  plane: { id: plane.id, frame: planeFrame(plane, stock) },
})

describe('planeFrame', () => {
  it.each(DIRECTIONS.flatMap((d) => PLANE_HINGES.map((h) => [d, h] as const)))(
    '%s about %s: rigid, the hinge in the plane, the face beyond it into the stock',
    (face: Direction, hinge: PlaneHinge) => {
      const plane: PlaneGeometry = { id: 'plane1', face, hinge, angle: 20 }
      const f = planeFrame(plane, STOCK)
      const base = faceFrame(face, STOCK)
      expect(isRigid(f)).toBe(true)
      // n leaves the base normal by the angle
      const dot = f.n[0] * base.n[0] + f.n[1] * base.n[1] + f.n[2] * base.n[2]
      expect(dot).toBeCloseTo(Math.cos(20 * DEG), 12)
      const local = localStock(face, STOCK)
      const [hingeA, hingeB, beyond] =
        hinge === 'uMin'
          ? [
              [0, 0],
              [0, local.width],
              [local.length, local.width / 2],
            ]
          : hinge === 'uMax'
            ? [
                [local.length, 0],
                [local.length, local.width],
                [0, local.width / 2],
              ]
            : hinge === 'vMin'
              ? [
                  [0, 0],
                  [local.length, 0],
                  [local.length / 2, local.width],
                ]
              : [
                  [0, local.width],
                  [local.length, local.width],
                  [local.length / 2, 0],
                ]
      for (const p of [hingeA, hingeB]) {
        const w = unapplyPlacement(f, applyPlacement(base, [p[0]!, p[1]!, 0]))[2]
        expect(Math.abs(w)).toBeLessThan(1e-9)
      }
      // the base face's far edge lies above the plane (removed by a facing on it)
      expect(
        unapplyPlacement(f, applyPlacement(base, [beyond[0]!, beyond[1]!, 0]))[2],
      ).toBeGreaterThan(0)
      // the general section (from the frame alone) is the analytic one
      const section = planeSection(plane, STOCK)
      const general = sectionIn(f, STOCK)
      expect(general.lo[0]).toBeCloseTo(section.u[0], 9)
      expect(general.hi[0]).toBeCloseTo(section.u[1], 9)
      expect(general.lo[1]).toBeCloseTo(section.v[0], 9)
      expect(general.hi[1]).toBeCloseTo(section.v[1], 9)
      // positions keep their meaning along the hinge (u for a v hinge, v for a u hinge)
      const q = unapplyPlacement(f, applyPlacement(base, [hingeB[0]!, hingeB[1]!, 0]))
      expect(q[0]).toBeCloseTo(hingeB[0]!, 9)
      expect(q[1]).toBeCloseTo(hingeB[1]!, 9)
    },
  )

  it('sections the stock from the hinge to the far side or the bottom', () => {
    const steep: PlaneGeometry = { id: 'plane1', face: '+z', hinge: 'uMin', angle: 60 }
    // 100 · tan 60° > 30: the plane leaves through the bottom, 30 / sin 60° along it
    expect(planeSection(steep, STOCK).u[1]).toBeCloseTo(30 / Math.sin(60 * DEG), 9)
    const flat: PlaneGeometry = { ...steep, hinge: 'vMax', angle: 15 }
    const s = planeSection(flat, STOCK)
    expect(s.v[1]).toBe(60)
    expect(s.v[1] - s.v[0]).toBeCloseTo(60 / Math.cos(15 * DEG), 9)
  })
})

describe('evaluatePart on a 15° plane', () => {
  const plane: PlaneGeometry = { id: 'plane1', face: '+z', hinge: 'uMin', angle: 15 }
  const frame = planeFrame(plane, STOCK)
  const rise = STOCK.length * Math.tan(15 * DEG)
  const wedge = 0.5 * STOCK.length * rise * STOCK.width
  const facing: OperationGeometry = { kind: 'facing', id: 'facing1', ...on(plane), depth: 0 }

  it('faces a bevel from the hinge edge: the wedge above the plane, exactly', () => {
    const e = evaluate({ stock: STOCK, operations: [facing] })
    const box = STOCK.length * STOCK.width * STOCK.thickness
    expect(e.volume).toBeCloseTo(box - wedge, 3)
    expect(e.pieces).toBe(1)
    expect(e.surfaces).toContain('facing1.floor')
    expect(e.surfaces).not.toContain('stock.top')
    for (const c of centroidsIn(e, 'facing1.floor', frame)) expect(c[2]).toBeCloseTo(0, 4)
  })

  it('pockets and drills on the plane: analytic volumes, floors at their depth along −n', () => {
    const operations: OperationGeometry[] = [
      facing,
      {
        kind: 'pocket',
        id: 'pocket1',
        ...on(plane),
        onZ: 0,
        shape: {
          center: [40, 30],
          contour: { kind: 'rectangle', length: 30, width: 20, cornerRadius: 0 },
        },
        depth: 5,
        floorRadius: 0,
      },
      {
        kind: 'drilling',
        id: 'drill1',
        ...on(plane),
        onZ: -5,
        center: [40, 30],
        diameter: 6,
        bottom: { kind: 'flat', depth: 4 },
      },
    ]
    const e = evaluate({ stock: STOCK, operations })
    const box = STOCK.length * STOCK.width * STOCK.thickness
    // the drill's cylinder is inscribed (chords at 0.01 mm sagitta): its volume within 1 %
    const hole = Math.PI * 9 * 4
    const exact = box - wedge - 30 * 20 * 5 - hole
    expect(e.volume).toBeGreaterThanOrEqual(exact - 1e-3)
    expect(e.volume - exact).toBeLessThan(hole * 0.01)
    expect(e.pieces).toBe(1)
    for (const id of [
      'pocket1.floor',
      'pocket1.wall[0]',
      'pocket1.wall[3]',
      'drill1.wall',
      'drill1.bottom',
    ])
      expect(e.surfaces, id).toContain(id)
    for (const c of centroidsIn(e, 'pocket1.floor', frame)) expect(c[2]).toBeCloseTo(-5, 4)
    for (const c of centroidsIn(e, 'drill1.bottom', frame)) expect(c[2]).toBeCloseTo(-9, 4)
    // wall[0] is the wall at the lowest v: v = 30 − 10
    for (const c of centroidsIn(e, 'pocket1.wall[0]', frame)) expect(c[1]).toBeCloseTo(20, 4)
    expect(
      signedVolume({ positions: Float64Array.from(e.positions), triangles: e.indices }),
    ).toBeCloseTo(e.volume, 0)
    expect(kernel.liveObjects()).toBe(0)
  })

  it('a pocket on the unfaced plane removes the wedge above it too', () => {
    const pocket: OperationGeometry = {
      kind: 'pocket',
      id: 'pocket1',
      ...on(plane),
      onZ: 0,
      shape: {
        center: [50, 30],
        contour: { kind: 'rectangle', length: 20, width: 20, cornerRadius: 0 },
      },
      depth: 2,
      floorRadius: 0,
    }
    const e = evaluate({ stock: STOCK, operations: [pocket] })
    // the top face z = 0 is w = u·tan 15° in the plane frame (its highest w, 100·sin 15°, at the
    // far edge): the removal is the column over [40, 60] × [20, 40] from w = −2 up to it
    expect(stockBoxIn(frame, STOCK).hi[2]).toBeCloseTo(100 * Math.sin(15 * DEG), 9)
    const removed = 20 * ((Math.tan(15 * DEG) * (60 ** 2 - 40 ** 2)) / 2 + 2 * 20)
    expect(e.volume).toBeCloseTo(STOCK.length * STOCK.width * STOCK.thickness - removed, 3)
  })
})

describe('evaluatePart: seeded random parts with planes and axis faces', () => {
  /** mulberry32 */
  function rng(seed: number): () => number {
    let a = seed
    return () => {
      a = (a + 0x6d2b79f5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  it(
    'evaluates 20 random parts: one piece, no airSurface error, slivers ≤ ε_V',
    { tags: ['heavy'] },
    () => {
      const rand = rng(20261208)
      const between = (lo: number, hi: number) => lo + (hi - lo) * rand()
      const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!
      // a non-dyadic stock, so plane and face origins are not exact in float32
      const stock = { length: 83.3, width: 47.1, thickness: 22.7 }
      for (let i = 0; i < 20; i++) {
        const planes: PlaneGeometry[] = [1, 2].map((k) => ({
          id: `plane${k}`,
          face: pick(DIRECTIONS),
          hinge: pick(PLANE_HINGES),
          angle: between(5, 45),
        }))
        const operations: OperationGeometry[] = []
        for (let k = 0; k < 7; k++) {
          const plane = rand() < 0.5 ? pick(planes) : undefined
          const direction = plane?.face ?? pick(DIRECTIONS)
          const local = localStock(direction, stock)
          const section = plane === undefined ? undefined : planeSection(plane, stock)
          const [u0, u1] = section?.u ?? [0, local.length]
          const [v0, v1] = section?.v ?? [0, local.width]
          const center = [
            u0 + between(0.25, 0.75) * (u1 - u0),
            v0 + between(0.25, 0.75) * (v1 - v0),
          ] as const
          const room = Math.min(u1 - u0, v1 - v0) * 0.3
          const where = plane === undefined ? { direction } : on(plane, stock)
          // a facing on a plane now and then: the bevel the plane's operations stand on
          if (plane !== undefined && rand() < 0.2) {
            operations.push({ kind: 'facing', id: `facing${k}`, ...where, depth: between(0, 1) })
            continue
          }
          const depth = between(0.5, Math.min(local.thickness, stock.thickness) * 0.3)
          if (rand() < 0.5) {
            const length = between(2, room)
            const width = between(2, room)
            const cornerRadius = between(0, Math.min(length, width) / 2)
            operations.push({
              kind: 'pocket',
              id: `pocket${k}`,
              ...where,
              onZ: 0,
              shape: { center, contour: { kind: 'rectangle', length, width, cornerRadius } },
              depth,
              floorRadius: between(0, Math.min(depth, cornerRadius)),
            })
          } else
            operations.push({
              kind: 'drilling',
              id: `drill${k}`,
              ...where,
              onZ: 0,
              center,
              diameter: between(1, room),
              bottom: rand() < 0.3 ? { kind: 'through' } : { kind: 'flat', depth },
            })
        }
        const r = kernel.withSolids((s) => evaluatePart({ stock, operations }, s))
        const ctx = JSON.stringify({ i, planes, err: r.isErr() && r.unwrapErr().toJSON() })
        expect(r.isOk(), ctx).toBe(true)
        expect(r.unwrap().pieces, ctx).toBe(1)
      }
      expect(kernel.liveObjects()).toBe(0)
    },
  )
})

describe('DFM in the plane frame', () => {
  const plane: PlaneGeometry = { id: 'plane1', face: '+z', hinge: 'uMax', angle: 15 }
  const drill = (u: number): OperationGeometry => ({
    kind: 'drilling',
    id: 'drill1',
    ...on(plane),
    onZ: 0,
    center: [u, 30],
    diameter: 6,
    bottom: { kind: 'flat', depth: 5 },
  })
  const codes = (op: OperationGeometry) =>
    parameterChecks({ stock: STOCK, operations: [op] }, { tools: [], unitSystem: 'metric' }).map(
      (w) => w.code,
    )

  it('reads positions on the plane against its section of the stock', () => {
    // about the right edge, 15°: the section runs from 100 − 100 / cos 15° ≈ −3.5 to 100 along u
    expect(sectionIn(planeFrame(plane, STOCK), STOCK).lo[0]).toBeCloseTo(
      100 - 100 / Math.cos(15 * DEG),
      9,
    )
    expect(codes(drill(0))).not.toContain('dfm.holeOutsideStock')
    expect(codes(drill(-10))).toContain('dfm.holeOutsideStock')
    expect(codes(drill(99))).toContain('dfm.holeOutsideStock')
  })

  it('counts a plane as a setup of its own', () => {
    const { plane: _plane, ...rest } = drill(50) as Extract<OperationGeometry, { kind: 'drilling' }>
    const top: OperationGeometry = { ...rest, id: 'drill2', direction: '+z' }
    const w = parameterChecks(
      { stock: STOCK, operations: [top, drill(50)] },
      { tools: [], unitSystem: 'metric' },
    ).find((x) => x.code === 'dfm.setups')
    expect(w?.params['directions']).toEqual(['top', 'plane1'])
  })
})
