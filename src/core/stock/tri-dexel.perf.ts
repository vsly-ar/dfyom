/**
 * Stock model SM-6 budgets (docs/architecture/proposal-stock-model.md#accuracy-budgets-determinism,
 * docs/architecture/stock-model.md#budgets-measured): the tri-dexel's sweep of the enclosure
 * programs at 0.25 mm against the Z family alone (≤ 3×), from the top and bottom and from a side
 * face, and its memory for a 300 × 200 × 50 stock at 0.25 mm (both faces of every family cut,
 * every ray in three intervals). Outside `npm run check` (timings are flaky in CI): `npm run perf`.
 *
 * The proposal's 3× target is not met: SM-6b batched the cuts across the rays (15–24× → 4–5×);
 * the rest is the own face's cut and one pass over each move's cells
 * (docs/architecture/stock-model.md#budgets-measured). The tests guard the measured cost against
 * regressions (`CEILING`).
 */
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { Vec3 } from '../toolpath/model'
import type { SimulateInput } from '../toolpath/simulate'
import {
  ENCLOSURE_BOTTOM_NC,
  ENCLOSURE_STOCK,
  ENCLOSURE_TOP_NC,
  parseGcode,
  readGcode,
} from '../toolpath/testing/gcode'
import { toolProfile } from '../toolpath/tool-profile'
import { FrameGrid, type FrameSweepStats } from './frame-sweep'
import { turnFrame } from './frames'
import { faceSetupFrame } from './query'
import { simulateStock } from './simulate-stock'
import { TriDexel } from './tri-dexel'

const MB = 1024 * 1024
/** The measured cost's ceiling (× the Z family; measured 4.1× and 4.8×): 3× is open (the header). */
const CEILING = 8
/**
 * SM-10a: the tilted sweep resamples through a frame grid; the rays along a row or column walk its
 * runs (measured 2.4–2.9× on a loaded machine, 5.7–9× before the runs; 2.0–2.1× since the interval
 * pool reuses its slots, 2026-12-08).
 */
const TILTED_CEILING = 4

/** The models' fingerprints (`fingerprint`), taken before the pool reused its slots (2026-12-08). */
const TOP_BOTTOM = 'db4efb7ed76de41e'
const SIDE = '7ff90b48343f19b6'
const MEMORY = '4ce9192028628034'
const TILTED = '9aab1ee4364e76b2'

/** Whether two snapshots hold the same values, typed arrays compared byte for byte. */
function sameBytes(a: unknown, b: unknown): boolean {
  if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b)) {
    if (a.byteLength !== b.byteLength) return false
    const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
    const y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false
    return true
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null)
    return Object.is(a, b)
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  return ka.every((k) =>
    sameBytes((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  )
}

/**
 * A fingerprint of a snapshot's values (keys sorted, typed arrays byte for byte; FNV-1a in two
 * lanes): the interval pool's layout (slots reused, compacted) never changes the truth, so these
 * stay pinned until a change means to cut differently (then they are updated with it).
 */
function fingerprint(o: unknown): string {
  let a = 0x811c9dc5
  let b = 0x01000193
  const byte = (x: number) => {
    a = Math.imul(a ^ x, 0x01000193) >>> 0
    b = Math.imul(b ^ x, 0x0100019d) >>> 0
  }
  const text = (t: string) => {
    for (let i = 0; i < t.length; i++) byte(t.charCodeAt(i) & 0xff)
  }
  const walk = (v: unknown): void => {
    if (ArrayBuffer.isView(v)) {
      text(`T${v.byteLength}`)
      const x = new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
      for (let i = 0; i < x.length; i++) byte(x[i]!)
    } else if (typeof v !== 'object' || v === null) text(`V${String(v)}`)
    else
      for (const k of Object.keys(v).sort()) {
        text(`K${k}`)
        walk((v as Record<string, unknown>)[k])
      }
  }
  walk(o)
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')
}

/** The lowest of three medians of `n` runs each, after a warm-up (as z-dexel.perf.ts). */
function median(n: number, fn: () => unknown): number {
  fn()
  const rounds: number[] = []
  for (let k = 0; k < 3; k++) {
    const times: number[] = []
    for (let i = 0; i < n; i++) {
      const t = performance.now()
      fn()
      times.push(performance.now() - t)
    }
    times.sort((a, b) => a - b)
    rounds.push(times[Math.floor(n / 2)]!)
  }
  return Math.min(...rounds)
}

const top = () => parseGcode(readGcode(ENCLOSURE_TOP_NC))
const bottom = () => parseGcode(readGcode(ENCLOSURE_BOTTOM_NC))

describe('the tri-dexel (SM-6 budgets)', () => {
  it('sweeps the enclosure top + bottom into three families against the Z family', () => {
    const input: SimulateInput = {
      stock: ENCLOSURE_STOCK,
      cell: 0.25,
      setups: [
        { direction: '+z', rotation: 0, toolpaths: top() },
        { direction: '-z', rotation: 0, toolpaths: bottom() },
      ],
    }
    const z = median(3, () => expectOk(simulateStock(input, { families: 'z' })))
    const xyz = median(3, () => expectOk(simulateStock(input, { families: 'xyz' })))
    const sim = expectOk(simulateStock(input, { families: 'xyz' }))
    const zOnly = expectOk(simulateStock(input, { families: 'z' }))
    console.log(
      `SM-6 sweep, enclosure top + bottom at 0.25 mm: Z ${z.toFixed(0)} ms, ` +
        `tri-dexel ${xyz.toFixed(0)} ms (${(xyz / z).toFixed(2)}×); model ` +
        `${(zOnly.model.bytes / MB).toFixed(1)} MB → ${(sim.model.bytes / MB).toFixed(1)} MB`,
    )
    expect(fingerprint(sim.model.snapshot())).toBe(TOP_BOTTOM)
    expect(xyz).toBeLessThan(CEILING * z)
  })

  it('sweeps the enclosure top program from a side face against the Z family from the top', () => {
    // the +y face of a stock turned so that face is the enclosure's top (250 × 40 deep × 200)
    const S = ENCLOSURE_STOCK
    const side: SimulateInput = {
      stock: { length: S.length, width: S.thickness, thickness: S.width },
      cell: 0.25,
      setups: [{ direction: '+y', rotation: 0, toolpaths: top() }],
    }
    const above: SimulateInput = {
      stock: S,
      cell: 0.25,
      setups: [{ direction: '+z', rotation: 0, toolpaths: top() }],
    }
    const z = median(3, () => expectOk(simulateStock(above, { families: 'z' })))
    const xyz = median(3, () => expectOk(simulateStock(side)))
    const sim = expectOk(simulateStock(side))
    const ref = expectOk(simulateStock(above, { families: 'xyz' })).model
    console.log(
      `SM-6 side sweep, enclosure top program on the +y face at 0.25 mm: Z from the top ` +
        `${z.toFixed(0)} ms, tri-dexel from the side ${xyz.toFixed(0)} ms ` +
        `(${(xyz / z).toFixed(2)}×); volume ${sim.model.volume().toFixed(0)} vs ` +
        `${ref.volume().toFixed(0)} mm³ from the top`,
    )
    expect(fingerprint(sim.model.snapshot())).toBe(SIDE)
    expect(xyz).toBeLessThan(CEILING * z)
  })

  it('keeps a 300 × 200 × 50 stock at 0.25 mm within budget, every ray in three intervals', () => {
    const stock = { length: 300, width: 200, thickness: 50 }
    const m = new TriDexel(stock, 0.25, { families: 'xyz' })
    for (const d of ['+z', '-z', '+x', '-x', '+y', '-y'] as const) m.use(d)
    const raw = m.bytes
    const t = performance.now()
    for (const f of m.families) {
      const at = (x: number) => x * (f.axis === 'z' ? 50 : f.axis === 'x' ? 300 : 200)
      for (let j = 0; j < f.nv; j++)
        for (let i = 0; i < f.nu; i++) {
          const target = f.axis === 'z' ? m.z : f.axis === 'x' ? m.x! : m.y!
          target.remove(i, j, at(0.2), at(0.3))
          target.remove(i, j, at(0.6), at(0.7))
        }
    }
    const carveMs = performance.now() - t
    const snap = m.snapshot()
    const rays = m.families.reduce((n, f) => n + f.nu * f.nv, 0)
    console.log(
      `SM-6 memory, 300 × 200 × 50 at 0.25 mm (${rays} rays in three families): ` +
        `${(raw / MB).toFixed(1)} MB uncut, every ray in three intervals ` +
        `${(m.bytes / MB).toFixed(1)} MB (snapshot ${(snap.bytes / MB).toFixed(1)} MB), ` +
        `carved in ${carveMs.toFixed(0)} ms`,
    )
    expect(fingerprint(snap)).toBe(MEMORY)
    expect(m.bytes).toBeLessThanOrEqual(160 * MB)
  })

  it('sweeps the enclosure top program from the top tilted 15° (SM-10a) against the Z family', () => {
    // the top turned 15° about its front edge (a sine vise): the program's moves in that frame
    const S = ENCLOSURE_STOCK
    const face = faceSetupFrame('+z', S)
    const frame = turnFrame(face, face.u, (-15 * Math.PI) / 180, face.origin)
    const program = top()
    const above: SimulateInput = {
      stock: S,
      cell: 0.25,
      setups: [{ direction: '+z', rotation: 0, toolpaths: program }],
    }
    const STEP = 2000 // simulateStock's moves per sweep call
    const tilted = (stats?: FrameSweepStats) => {
      const m = new TriDexel(S, 0.25, { families: 'xyz' })
      for (const { tool, toolpath } of program) {
        const profile = toolProfile(tool)
        let at: Vec3 | undefined
        for (const pass of toolpath.passes)
          for (let k = 0; k < pass.moves.length; k += STEP)
            at = expectOk(
              m.sweepFrame(frame, profile, at, pass.moves.slice(k, k + STEP), { defer: true }),
            )
      }
      m.flush(stats)
      return m
    }
    const z = median(3, () => expectOk(simulateStock(above, { families: 'z' })))
    const tri = median(3, () => tilted())
    const stats: FrameSweepStats = { cells: 0, rays: 0, spans: 0 }
    const m = tilted(stats)
    // the runs and strips carve what the blocks' walk (SM-10a's first transfer) carved, byte for byte
    const ref = new TriDexel(S, 0.25, { families: 'xyz' })
    const grid = new FrameGrid(frame, S, 0.25, { walk: 'blocks' })
    for (const { tool, toolpath } of program) {
      const profile = toolProfile(tool)
      let at: Vec3 | undefined
      for (const pass of toolpath.passes)
        for (let k = 0; k < pass.moves.length; k += STEP)
          at = grid.cut(profile, at, pass.moves.slice(k, k + STEP))
    }
    grid.flush([
      {
        axis: 'z',
        nu: ref.z.nu,
        nv: ref.z.nv,
        size: S.thickness,
        removeAt: (k, lo, hi) => ref.z.removeAt(k, lo, hi),
      },
      ref.x!,
      ref.y!,
    ])
    expect(sameBytes(m.snapshot(), ref.snapshot())).toBe(true)
    const t = performance.now()
    const field = m.heightField(frame, { mode: 'sample' })!
    const fieldMs = performance.now() - t
    const moves = program.reduce((n, p) => n + p.toolpath.passes[0]!.moves.length, 0)
    console.log(
      `SM-10a tilted sweep, enclosure top program (${moves} moves) on the top tilted 15° at ` +
        `0.25 mm: Z from the top ${z.toFixed(0)} ms, tri-dexel tilted ${tri.toFixed(0)} ms ` +
        `(${(tri / z).toFixed(2)}×); ${stats.cells} frame cells, ${stats.rays} rays walked, ` +
        `${stats.spans} spans; height field in the frame (${field.nu} × ${field.nv}) ` +
        `${fieldMs.toFixed(0)} ms; model ${(m.bytes / MB).toFixed(1)} MB`,
    )
    expect(fingerprint(m.snapshot())).toBe(TILTED)
    expect(tri).toBeLessThan(TILTED_CEILING * z)
  })
})
