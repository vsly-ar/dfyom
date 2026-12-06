/**
 * Hardening DF93: the main-thread time of loading a large external gCode file, before and after
 * its preparation moved to the renderer's file worker (docs/modes/run.md#large-files-d10). Before:
 * the whole `analyseGcodeFile` ran on the window's main thread. After: the main thread only
 * copies the text to the worker and receives the analysis (a structured clone, the moves'
 * buffers transferred), measured here with `structuredClone` (copying the buffers too). Outside `npm run check` because
 * timings are flaky in CI. Run: `npm run perf`.
 */
import { expect, it } from 'vitest'
import { analyseGcodeFile } from './gcode-file-analysis'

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

/**
 * A Fusion-style file of `target` lines: tool changes with header tool lines, operation comments,
 * raster passes of feeds with an arc at each row's end, as the user's 148 615-line setup.
 */
function largeFile(target: number): string {
  const out = [
    '%',
    '(1001)',
    '(T1 D=6 flat end mill)',
    '(T2 D=3.175 flat end mill)',
    'G90 G94',
    'G17',
    'G21',
  ]
  let op = 0
  while (out.length < target) {
    op++
    out.push('', `(Pocket${op})`, `T${(op % 2) + 1} M6`, 'S18000 M3', 'G54', 'G0 X0 Y0', 'Z5')
    out.push('G1 Z-1 F300')
    for (let row = 0; row < 500 && out.length < target; row++) {
      const y = (row * 0.5).toFixed(3)
      const x = row % 2 === 0 ? '100.000' : '0.000'
      out.push(`G1 X${x} Y${y} F1200`, `G2 X${x} Y${(row * 0.5 + 0.5).toFixed(3)} I0 J0.25`)
    }
    out.push('G0 Z5')
  }
  out.push('M5', 'M30', '%')
  return out.join('\n')
}

it('loads a 148 k-line file with < 100 ms on the main thread (was the whole analysis)', () => {
  const text = largeFile(148_615)
  const analysis = analyseGcodeFile(text)
  expect(analysis.prepared.refusalCount).toBe(0)
  expect(analysis.operations.length).toBeGreaterThan(100)
  const before = median(3, () => analyseGcodeFile(text))
  const after = median(5, () => {
    structuredClone(text)
    // an upper bound: the worker transfers the moves' buffers instead of copying them
    structuredClone(analysis)
  })
  console.log(
    `DF93 148 615 lines: main thread before ${before.toFixed(0)} ms (analysis), after ${after.toFixed(0)} ms (copies to and from the worker)`,
  )
  expect(after).toBeLessThan(100)
  expect(after).toBeLessThan(before / 3)
})
