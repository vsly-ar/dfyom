/**
 * DXF import timings (docs/modes/import.md#performance-budgets), outside `npm run check` because
 * timings are flaky in CI. Run: `npm run perf`. Drawings are generated in memory.
 */
import { expect, it } from 'vitest'
import { importDxf } from './import'
import { facetedCircle, polylineE, roundedRect, writeDxf, type RawEntity } from './testing/write'

function median(n: number, fn: () => void): number {
  fn()
  const times: number[] = []
  for (let i = 0; i < n; i++) {
    const t = performance.now()
    fn()
    times.push(performance.now() - t)
  }
  times.sort((a, b) => a - b)
  return times[Math.floor(n / 2)]!
}

it('the example size: ≈ 2 500 polyline segments on 8 layers, fitted, in ≤ 150 ms', () => {
  const entities: RawEntity[] = []
  for (let k = 0; k < 8; k++) {
    const layer = `CAPA_${k}_PROF_${k + 2}_00`
    // a 310 × 219 outline with R80 corners faceted at 70 chords each, and a faceted Ø20 hole
    entities.push(polylineE(layer, roundedRect([0, k * 300], 310 - k, 219 - k, 80, 70), true))
    entities.push(polylineE(layer, facetedCircle([0, k * 300], 10, 30), true))
  }
  const text = writeDxf({ version: 'R12', layers: [], entities })
  let segments = 0
  const ms = median(5, () => {
    const r = importDxf(text).unwrap()
    segments = r.report.dxf.polylines.segmentsIn
    expect(r.report.maxDeviation).toBeLessThanOrEqual(0.01)
  })
  expect(segments).toBeGreaterThan(2400)
  expect(ms).toBeLessThan(150)
})
