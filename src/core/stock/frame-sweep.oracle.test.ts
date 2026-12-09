// @module-tag heavy
// Stock model SM-10a (docs/architecture/stock-model.md#the-stock-truth-in-any-frame-sm-10a): the
// tri-dexel swept from tilted setup frames (a stock face turned about one of its edges, as an
// angle plate, sine vise or wedge holds it) against the independent Manifold oracle: removed
// volume per family, points classified as material or air (away from the exact surface), floors
// of the frame exact along the rays, and the reads in the tilted frame (`heightField`,
// `materialAlong` along any direction).
import Module, { type ManifoldToplevel } from 'manifold-3d/manifold.js'
import { beforeAll, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import type { Direction } from '../geometry/face'
import { nodeManifoldSource } from '../geometry/testing/node-wasm'
import type { Move, ToolpathTool, Vec3 } from '../toolpath/model'
import { bullNose, endMill } from '../toolpath/testing/fixtures'
import { toolProfile } from '../toolpath/tool-profile'
import { CROSS_AXES } from './cross-sweep'
import { dexelMesh } from './dexel-mesh'
import { meshVolume } from './mesh'
import { FrameGrid, type FrameTarget, type FrameWalk } from './frame-sweep'
import { fromFrame, toFrame, turnFrame } from './frames'
import { faceSetupFrame, type RayAxis, type SetupFrame } from './query'
import { lcg, oracleFill, oracleSolid, type OracleOp } from './testing/manifold-oracle'
import { TriDexel, type TriDexelSnapshot } from './tri-dexel'

let wasm: ManifoldToplevel

beforeAll(async () => {
  const factory = Module as unknown as (o: object) => Promise<ManifoldToplevel>
  wasm = await factory({ wasmBinary: nodeManifoldSource().wasmBinary })
  wasm.setup()
})

const STOCK = { length: 40, width: 30, thickness: 16 }
const CELL = 0.25
const ball = (d: number): ToolpathTool => ({ ...bullNose(d, d / 2), type: 'ballEndMill' })
const rapid = (to: Vec3): Move => ({ kind: 'rapid', to, role: 'traverse' })
const line = (to: Vec3): Move => ({ kind: 'line', to, feed: 1000, role: 'cut' })
const arc = (to: Vec3, center: [number, number], cw = false): Move => ({
  kind: 'arc',
  to,
  center,
  cw,
  feed: 1000,
  role: 'cut',
})

type Hinge = 'uMin' | 'uMax' | 'vMin' | 'vMax'

/** The face's extent along its u and v (the face frame's stock rectangle). */
function faceSize(d: Direction): [number, number] {
  const { length: L, width: W, thickness: T } = STOCK
  if (d === '+z' || d === '-z') return [L, W]
  if (d === '+x' || d === '-x') return [W, T]
  return [L, T]
}

/**
 * A stock face turned about one of its edges by `deg`, the face beyond the edge into the stock
 * (SM-10's user plane; `planeFrame` comes with SM-10b): the test's own rule from the design.
 */
function tilted(d: Direction, hinge: Hinge, deg: number): SetupFrame {
  const f = faceSetupFrame(d, STOCK)
  const [U, V] = faceSize(d)
  const a = (deg * Math.PI) / 180
  const along = hinge[0] === 'u' ? f.v : f.u
  const at = hinge.endsWith('Max') ? (hinge[0] === 'u' ? U : V) : 0
  const pivot = fromFrame(f, hinge[0] === 'u' ? [at, 0, 0] : [0, at, 0])
  // about u: −a takes +v into the stock (vMin); about v: +a takes +u into it (uMin)
  const sign = (hinge[0] === 'v' ? -1 : 1) * (hinge.endsWith('Max') ? -1 : 1)
  return turnFrame(f, along, sign * a, pivot)
}

interface Op {
  readonly frame: SetupFrame
  readonly tool: ToolpathTool
  readonly moves: Move[]
}

/** A zigzag of level passes over the tool centre's rectangle, at each depth (frame coordinates). */
function zigzag(u0: number, u1: number, v0: number, v1: number, step: number, ws: number[]) {
  const moves: Move[] = [rapid([u0, v0, 3])]
  for (const w of ws) {
    moves.push(line([u0, v0, w]))
    let fwd = true
    for (let v = v0; v <= v1 + 1e-9; v += step) {
      moves.push(line([fwd ? u0 : u1, v, w]), line([fwd ? u1 : u0, v, w]))
      fwd = !fwd
    }
    moves.push(line([u0, v0, w]))
  }
  return moves
}

const FIXTURES: readonly { readonly name: string; readonly ops: readonly Op[] }[] = [
  {
    name: 'a pocket on the top tilted 20° about its front edge (flat end, two levels)',
    ops: [
      {
        frame: tilted('+z', 'vMin', 20),
        tool: endMill(6),
        moves: zigzag(10, 30, 8, 20, 4, [-1.5, -3]),
      },
    ],
  },
  {
    name: 'the right face tilted 30° about its top edge: a bull nose loop of arcs and a ramp',
    ops: [
      {
        frame: tilted('+x', 'vMax', 30),
        tool: bullNose(6, 1),
        moves: [
          rapid([10, 8, 3]),
          line([10, 8, -2]),
          arc([20, 8, -2], [15, 8]),
          arc([10, 8, -2], [15, 8]),
          line([20, 6, -3.5]),
        ],
      },
    ],
  },
  {
    name: 'a top pocket, then a ball end on the top tilted 35° about its right edge',
    ops: [
      {
        frame: faceSetupFrame('+z', STOCK),
        tool: endMill(8),
        moves: [rapid([8, 8, 2]), line([8, 8, -3]), line([18, 8, -3]), line([18, 20, -3])],
      },
      {
        frame: tilted('+z', 'uMax', 35),
        tool: ball(6),
        moves: [
          rapid([6, 10, 2]),
          line([6, 10, -2]),
          arc([14, 10, -2], [10, 10]),
          line([14, 20, -2.5]),
          line([6, 20, -2.5]),
        ],
      },
    ],
  },
]

/** The truth of the ops: every family, each op swept from its frame. */
function truthOf(ops: readonly Op[]): TriDexel {
  const m = new TriDexel(STOCK, CELL, { families: 'xyz' })
  for (const o of ops) expectOk(m.sweep(o.frame, toolProfile(o.tool), undefined, o.moves))
  return m
}

/**
 * The truth of the ops with the tilted ones carried by a frame grid walking `walk`, each op's moves
 * in `chunks` transfers (a later one walks over the earlier cuts): the model's snapshot.
 */
function walkedTruth(ops: readonly Op[], walk: FrameWalk, chunks: number): TriDexelSnapshot {
  const m = new TriDexel(STOCK, CELL, { families: 'xyz' })
  const z = m.z
  const targets: FrameTarget[] = [
    {
      axis: 'z',
      nu: z.nu,
      nv: z.nv,
      size: STOCK.thickness,
      removeAt: (k, lo, hi) => z.removeAt(k, lo, hi),
    },
    m.x!,
    m.y!,
  ]
  for (const o of ops) {
    const profile = toolProfile(o.tool)
    if (m.directionOf(o.frame) !== undefined) {
      expectOk(m.sweep(o.frame, profile, undefined, o.moves))
      continue
    }
    const g = new FrameGrid(o.frame, STOCK, CELL, { walk })
    const size = Math.ceil(o.moves.length / chunks)
    let at: Vec3 | undefined
    for (let k = 0; k < o.moves.length; k += size) {
      at = g.cut(profile, at, o.moves.slice(k, k + size))
      g.flush(targets)
    }
  }
  return m.snapshot()
}

/**
 * The oracle with 8° arc chords (within 0.025 mm of the fixtures' 10 mm arcs, far inside the
 * classification band and the volume bounds): Manifold's union of tilted hulls is slow.
 */
const oracle = (ops: readonly Op[]) => oracleSolid(wasm, STOCK, ops as readonly OracleOp[], 8)

/** The family's verdict at a point: material if its ray through the point's cell holds it. */
function materialAt(m: TriDexel, axis: RayAxis, p: Vec3): boolean {
  const a = ['x', 'y', 'z'].indexOf(axis)
  const [pa, qa] = CROSS_AXES[axis]
  const ivs = m.intervals(axis, Math.floor(p[pa]! / CELL), Math.floor(p[qa]! / CELL))
  return ivs.some(([lo, hi]) => p[a]! >= lo && p[a]! <= hi)
}

/**
 * The decisive band: a point whose cube of this side (one and a half cells each way) is wholly
 * material or air is classified (passes at one cell each way too).
 */
const BAND = 3 * CELL

describe('the tri-dexel swept from tilted setup frames (SM-10a) against the Manifold oracle', () => {
  for (const fx of FIXTURES)
    it(
      fx.name,
      () => {
        const model = truthOf(fx.ops)
        const { solid, removed, lo, hi } = oracle(fx.ops)
        const box = STOCK.length * STOCK.width * STOCK.thickness
        const families = {
          z: box - model.z.volume(),
          x: box - model.x!.volume(),
          y: box - model.y!.volume(),
        }
        for (const [axis, v] of Object.entries(families))
          expect(
            Math.abs(v - removed) / removed,
            `${axis} removed ${v} vs ${removed}`,
          ).toBeLessThan(0.03)
        expect(Math.abs(box - model.volume() - removed) / removed).toBeLessThan(0.02)
        // SM-10f: the drawn surface removes what the solid does (within 0.2 % measured)
        const drawn = box - meshVolume(dexelMesh(model))
        expect(Math.abs(drawn - removed) / removed, `drawn ${drawn} vs ${removed}`).toBeLessThan(
          0.01,
        )
        // points near the cut and anywhere: every family agrees with the oracle away from its surface
        const next = lcg(fx.name.length * 104729)
        let decided = 0
        let air = 0
        for (let n = 0; n < 360; n++) {
          const near = n % 4 !== 0
          const p: Vec3 = near
            ? ([0, 1, 2].map((a) => lo[a]! - 1 + next() * (hi[a]! - lo[a]! + 2)) as unknown as Vec3)
            : [next() * STOCK.length, next() * STOCK.width, next() * STOCK.thickness]
          if (p.some((x, a) => x < 0 || x > [STOCK.length, STOCK.width, STOCK.thickness][a]!))
            continue
          const fill = oracleFill(wasm, solid, p, BAND)
          if (fill > 1e-3 && fill < 1 - 1e-3) continue
          decided++
          const inside = fill >= 1 - 1e-3
          if (!inside) air++
          for (const axis of ['x', 'y', 'z'] as const)
            expect(materialAt(model, axis, p), `${axis} at ${p.join(', ')} (fill ${fill})`).toBe(
              inside,
            )
        }
        expect(decided).toBeGreaterThan(150)
        expect(air).toBeGreaterThan(10)
        solid.delete()
      },
      120_000,
    )

  it('keeps a floor of the frame exact along the Z rays (flat end, level passes)', () => {
    const fx = FIXTURES[0]!
    const frame = fx.ops[0]!.frame
    const model = truthOf(fx.ops)
    let checked = 0
    for (let u = 12; u <= 28; u += 2)
      for (let v = 10; v <= 18; v += 2) {
        const p = fromFrame(frame, [u, v, -3])
        const i = Math.floor(p[0] / CELL)
        const j = Math.floor(p[1] / CELL)
        const x = (i + 0.5) * CELL
        const y = (j + 0.5) * CELL
        const { origin: o, n } = frame
        // the floor plane w = −3 on the ray's centre line
        const z = o[2] + (-3 - (x - o[0]) * n[0] - (y - o[1]) * n[1]) / n[2]
        const ivs = model.intervals('z', i, j)
        expect(Math.abs(ivs.at(-1)![1] - z), `ray (${i}, ${j})`).toBeLessThan(1e-4)
        checked++
      }
    expect(checked).toBe(45)
  })

  it('reads the height field in the tilted frame: the floor, the uncut top, upper over sample', () => {
    const fx = FIXTURES[0]!
    const frame = fx.ops[0]!.frame
    const model = truthOf(fx.ops)
    const s = model.heightField(frame, { mode: 'sample' })!
    const up = model.heightField(frame, { mode: 'upper' })!
    expect(s.raw).toBe(false)
    const at = (u: number, v: number) => {
      const i = Math.floor((u - s.origin[0]) / s.cell)
      const j = Math.floor((v - s.origin[1]) / s.cell)
      return j * s.nu + i
    }
    // the pocket's floor
    for (let u = 12; u <= 28; u += 4)
      for (let v = 10; v <= 18; v += 4) expect(Math.abs(s.h[at(u, v)]! + 3)).toBeLessThan(0.1)
    // the uncut top beyond the pocket: the stock top plane seen from the frame
    for (const [u, v] of [
      [5, 26],
      [36, 26],
      [36, 2],
    ] as const) {
      const k = at(u, v)
      const cu = s.origin[0] + ((k % s.nu) + 0.5) * s.cell
      const cv = s.origin[1] + (Math.floor(k / s.nu) + 0.5) * s.cell
      // the top plane z = T: w where the line along n through (cu, cv) meets it
      const p0 = fromFrame(frame, [cu, cv, 0])
      const w = (STOCK.thickness - p0[2]) / frame.n[2]
      expect(Math.abs(s.h[k]! - w), `(${u}, ${v})`).toBeLessThan(0.1)
    }
    for (let k = 0; k < s.h.length; k++) expect(up.h[k]!).toBeGreaterThanOrEqual(s.h[k]!)
  })

  it('reads material along any direction as the oracle classifies it', () => {
    const fx = FIXTURES[2]!
    const model = truthOf(fx.ops)
    const { solid } = oracle(fx.ops)
    const lines: [Vec3, Vec3][] = [
      [
        [2, 3, 15],
        [0.6, 0.6, -0.529],
      ],
      [
        [36, 14, 15.5],
        [-0.8, 0.1, -0.59],
      ],
    ]
    let decided = 0
    for (const [o, d] of lines) {
      const len = Math.hypot(...d)
      const unit: Vec3 = [d[0] / len, d[1] / len, d[2] / len]
      const ivs = model.materialAlong(o, d)!
      expect(ivs.length).toBeGreaterThan(0)
      for (let t = 0; t < 40; t += 0.5) {
        const p: Vec3 = [o[0] + t * unit[0], o[1] + t * unit[1], o[2] + t * unit[2]]
        if (p.some((x, a) => x < 0 || x > [STOCK.length, STOCK.width, STOCK.thickness][a]!))
          continue
        const fill = oracleFill(wasm, solid, p, BAND)
        if (fill > 1e-3 && fill < 1 - 1e-3) continue
        decided++
        const inside = ivs.some(([a, b]) => t >= a && t <= b)
        expect(inside, `t ${t} at ${p.join(', ')}`).toBe(fill >= 1 - 1e-3)
      }
    }
    expect(decided).toBeGreaterThan(40)
    solid.delete()
  })

  it('cuts a frame that is an axis frame but no face frame as the face frame does', () => {
    // the top turned a quarter about its normal: u = +y, v = −x (origin at the stock's (L, 0, T))
    const face = faceSetupFrame('+z', STOCK)
    const turned: SetupFrame = {
      origin: [STOCK.length, 0, STOCK.thickness],
      u: [0, 1, 0],
      v: [-1, 0, 0],
      n: [0, 0, 1],
    }
    const moves = zigzag(8, 20, 6, 26, 4, [-2])
    const inFace = moves.map((m): Move => {
      if (m.kind !== 'line' && m.kind !== 'rapid') return m
      const p = fromFrame(turned, m.to)
      const q = toFrame(face, p)
      return { ...m, to: q }
    })
    const a = new TriDexel(STOCK, CELL, { families: 'xyz' })
    const b = new TriDexel(STOCK, CELL, { families: 'xyz' })
    const profile = toolProfile(endMill(6))
    expectOk(a.sweep(turned, profile, undefined, moves))
    expectOk(b.sweep(face, profile, undefined, inFace))
    const box = STOCK.length * STOCK.width * STOCK.thickness
    const ra = box - a.volume()
    const rb = box - b.volume()
    expect(Math.abs(ra - rb) / rb).toBeLessThan(0.01)
    // the floor exact on the Z rays in the middle
    for (let i = 60; i < 100; i += 7)
      for (let j = 40; j < 80; j += 7)
        expect(a.intervals('z', i, j).at(-1)![1]).toBeCloseTo(STOCK.thickness - 2, 4)
  })

  it('refuses a frame that is not rigid', () => {
    const m = new TriDexel(STOCK, CELL, { families: 'xyz' })
    const bad: SetupFrame = { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0.1, 1] }
    const e = expectErrCode(
      m.sweep(bad, toolProfile(endMill(6)), undefined, [line([1, 1, -1])]),
      'input.malformed',
    )
    expect(JSON.stringify(e.toJSON())).toContain('frameNotRigid')
    expect(m.heightField(bad, { mode: 'sample' })).toBeUndefined()
  })

  it('carves the Z family alone when the model holds only it', () => {
    const fx = FIXTURES[0]!
    const z = new TriDexel(STOCK, CELL)
    const all = truthOf(fx.ops)
    for (const o of fx.ops) expectOk(z.sweep(o.frame, toolProfile(o.tool), undefined, o.moves))
    expect(z.z.volume()).toBe(all.z.volume())
  })

  it('carves byte-identical truth walking runs, strips or blocks (the reference)', () => {
    // a sculpted floor too: a ball end's scallops leave lines of many heights (the strips walk them)
    const sculpted: Op = {
      frame: tilted('+y', 'uMin', 25),
      tool: ball(4),
      moves: [...zigzag(8, 30, 4, 12, 1.5, [-1.2]), line([30, 4, -2.5]), line([8, 12, -0.8])],
    }
    for (const ops of [...FIXTURES.map((f) => f.ops), [sculpted]]) {
      const blocks = walkedTruth(ops, 'blocks', 2)
      expect(walkedTruth(ops, 'strips', 2)).toEqual(blocks)
      expect(walkedTruth(ops, 'auto', 2)).toEqual(blocks)
      // the model's own sweep walks as `auto`
      expect(truthOf(ops).snapshot()).toEqual(walkedTruth(ops, 'blocks', 1))
    }
  })

  it('carves the same truth swept move by move, deferred, as at once', () => {
    const fx = FIXTURES[1]!
    const all = truthOf(fx.ops)
    const m = new TriDexel(STOCK, CELL, { families: 'xyz' })
    for (const o of fx.ops) {
      const profile = toolProfile(o.tool)
      let at: Vec3 | undefined
      for (const mv of o.moves)
        at = expectOk(m.sweepFrame(o.frame, profile, at, [mv], { defer: true }))
    }
    // the reads flush: a snapshot sees every deferred cut
    expect(m.snapshot()).toEqual(all.snapshot())
    m.restore(all.snapshot())
    expect(m.volume()).toBe(all.volume())
  })
})
