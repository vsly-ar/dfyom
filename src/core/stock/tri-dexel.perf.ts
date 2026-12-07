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
import type { SimulateInput } from '../toolpath/simulate'
import {
  ENCLOSURE_BOTTOM_NC,
  ENCLOSURE_STOCK,
  ENCLOSURE_TOP_NC,
  parseGcode,
  readGcode,
} from '../toolpath/testing/gcode'
import { simulateStock } from './simulate-stock'
import { TriDexel } from './tri-dexel'

const MB = 1024 * 1024
/** The measured cost's ceiling (× the Z family; measured 4.1× and 4.8×): 3× is open (the header). */
const CEILING = 8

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
    expect(m.bytes).toBeLessThanOrEqual(160 * MB)
  })
})
