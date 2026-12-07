/**
 * Stock model SM-5 budgets (docs/architecture/proposal-stock-model.md#budgets,
 * docs/architecture/stock-model.md#budgets-measured): the Z-dexel kernel's sweep of the enclosure
 * programs at 0.25 mm against today's Z cut map (`simulateHeightmap`, ≤ 3×), its memory for a
 * 300 × 200 × 50 stock at 0.25 mm with both sides cut and a carved ray family (≤ 64 MB per model),
 * the chained snapshot keys' cost, and a resumed edit against a full sweep. Outside
 * `npm run check` (timings are flaky in CI): `npm run perf`.
 */
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { simulateHeightmap, type SimulateInput } from '../toolpath/simulate'
import {
  ENCLOSURE_BOTTOM_NC,
  ENCLOSURE_STOCK,
  ENCLOSURE_TOP_NC,
  parseGcode,
  readGcode,
} from '../toolpath/testing/gcode'
import { SnapshotCache, simulateStock } from './simulate-stock'
import { ZDexel } from './z-dexel'

const MB = 1024 * 1024

/** The lowest of three medians of `n` runs each, after a warm-up (as clones.perf.ts). */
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

/** The enclosure's top and bottom programs: the top from above, the bottom from below. */
function enclosure(cell = 0.25): SimulateInput {
  const top = parseGcode(readGcode(ENCLOSURE_TOP_NC))
  const bottom = parseGcode(readGcode(ENCLOSURE_BOTTOM_NC))
  return {
    stock: ENCLOSURE_STOCK,
    cell,
    setups: [
      { direction: '+z', rotation: 0, toolpaths: top },
      { direction: '-z', rotation: 0, toolpaths: bottom },
    ],
  }
}

describe('the Z-dexel kernel (SM-5 budgets)', () => {
  it('sweeps the enclosure at 0.25 mm within 3× the cut map', () => {
    const input = enclosure()
    const moves = input.setups
      .flatMap((s) => s.toolpaths)
      .reduce((n, t) => n + t.toolpath.passes.reduce((m, p) => m + p.moves.length, 0), 0)
    const old = median(3, () => expectOk(simulateHeightmap(input)))
    const kernel = median(3, () => expectOk(simulateStock(input)))
    const sim = expectOk(simulateStock(input))
    console.log(
      `SM-5 sweep, enclosure top + bottom at 0.25 mm (${moves} moves, ` +
        `${sim.model.z.nu}×${sim.model.z.nv} rays): cut maps ${old.toFixed(0)} ms, ` +
        `kernel ${kernel.toFixed(0)} ms (${(kernel / old).toFixed(2)}×), ` +
        `model ${(sim.model.bytes / MB).toFixed(1)} MB`,
    )
    expect(kernel).toBeLessThan(3 * old)
  })

  it('keeps a 300 × 200 × 50 stock at 0.25 mm within 64 MB, a carved ray family included', () => {
    const stock = { length: 300, width: 200, thickness: 50 }
    const m = new ZDexel(stock, 0.25)
    m.use('+z')
    m.use('-z')
    const raw = m.bytes
    // SM-6's worst case on the Z family: every ray carved twice in the middle (three intervals)
    const t = performance.now()
    for (let j = 0; j < m.nv; j++)
      for (let i = 0; i < m.nu; i++) {
        m.carve(i, j, 10, 15)
        m.carve(i, j, 30, 35)
      }
    const carveMs = performance.now() - t
    const snap = m.snapshot()
    console.log(
      `SM-5 memory, 300 × 200 × 50 at 0.25 mm (${m.nu * m.nv} rays): both surfaces ` +
        `${(raw / MB).toFixed(1)} MB, every ray in three intervals ${(m.bytes / MB).toFixed(1)} MB ` +
        `(snapshot ${(snap.bytes / MB).toFixed(1)} MB), carved in ${carveMs.toFixed(0)} ms`,
    )
    expect(m.bytes).toBeLessThanOrEqual(64 * MB)
    expect(snap.bytes).toBeLessThanOrEqual(64 * MB)
  })

  it('a resumed edit sweeps only from the edited operation', () => {
    const input = enclosure()
    const cache = new SnapshotCache()
    expectOk(simulateStock(input, { cache }))
    // the bottom program's last toolpath shortened by one move: the top's boundaries reused
    const bottom = input.setups[1]!.toolpaths
    const last = bottom.at(-1)!
    const moves = last.toolpath.passes.flatMap((p) => p.moves)
    const edited: SimulateInput = {
      ...input,
      setups: [
        input.setups[0]!,
        {
          ...input.setups[1]!,
          toolpaths: [
            ...bottom.slice(0, -1),
            {
              ...last,
              toolpath: {
                ...last.toolpath,
                passes: [{ kind: 'rough', moves: moves.slice(0, -1) }],
              },
            },
          ],
        },
      ],
    }
    const full = median(3, () => expectOk(simulateStock(edited)))
    // one timing: a second run would find the edit's own boundary cached
    const t = performance.now()
    const r = expectOk(simulateStock(edited, { cache }))
    const resumed = performance.now() - t
    console.log(
      `SM-5 resume: full sweep ${full.toFixed(0)} ms, edit of the last toolpath ` +
        `${resumed.toFixed(0)} ms (resumed after ${r.resumed} of ${r.keys.length - 1} toolpaths), ` +
        `cache ${(cache.bytes / MB).toFixed(1)} MB in ${cache.size} snapshots`,
    )
    expect(r.resumed).toBe(r.keys.length - 2)
    expect(resumed).toBeLessThan(full)
  })
})
