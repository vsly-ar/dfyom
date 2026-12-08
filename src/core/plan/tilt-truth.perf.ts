/**
 * Stock model SM-10h's cost (docs/architecture/stock-model.md#sm-10h-implemented): a tilted
 * setup's truth after the earlier setups (`tiltTruth`'s work: the earlier programs swept at
 * `tiltTruthCell`, the `upper` height field read in the tilted frame) on the enclosure, its top
 * and bottom programs before a setup on the top tilted 15°, against the Z family's sweep of the
 * same programs at the truth's display cell (0.25 mm: SM-6's unit). It runs once per tilted
 * setup's input identity (cached) on Plan's thread, beside the material check's own field.
 * Outside `npm run check` (timings are flaky in CI): `npm run perf`.
 */
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { faceSetupFrame } from '../stock/query'
import { turnFrame } from '../stock/frames'
import { simulateStock } from '../stock/simulate-stock'
import type { SimulateInput } from '../toolpath/simulate'
import {
  ENCLOSURE_BOTTOM_NC,
  ENCLOSURE_STOCK,
  ENCLOSURE_TOP_NC,
  parseGcode,
  readGcode,
} from '../toolpath/testing/gcode'
import { tiltTruthCell } from './tilt-truth'

/** The lowest of three medians of `n` runs each, after a warm-up (as tri-dexel.perf.ts). */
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

describe('a tilted setup’s truth (SM-10h cost)', () => {
  it('sweeps the earlier programs and reads the tilted field within the Z family’s sweep', () => {
    const S = ENCLOSURE_STOCK
    const face = faceSetupFrame('+z', S)
    const frame = turnFrame(face, face.u, (-15 * Math.PI) / 180, face.origin)
    const earlier: SimulateInput['setups'] = [
      { direction: '+z', rotation: 0, toolpaths: parseGcode(readGcode(ENCLOSURE_TOP_NC)) },
      { direction: '-z', rotation: 0, toolpaths: parseGcode(readGcode(ENCLOSURE_BOTTOM_NC)) },
    ]
    const cell = tiltTruthCell(S)
    const truth = () => {
      const m = expectOk(simulateStock({ stock: S, cell, setups: earlier })).model
      return m.heightField(frame, { mode: 'upper' })!
    }
    const ms = median(3, truth)
    const z = median(3, () => expectOk(simulateStock({ stock: S, cell: 0.25, setups: earlier })))
    const field = truth()
    console.log(
      `SM-10h tilted truth, enclosure top + bottom at ${cell} mm, field ${field.nu} × ` +
        `${field.nv} in the top tilted 15°: ${ms.toFixed(0)} ms (the Z family at 0.25 mm: ` +
        `${z.toFixed(0)} ms)`,
    )
    expect(ms).toBeLessThan(z)
  })
})
