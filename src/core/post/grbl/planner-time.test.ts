/**
 * Planner-time harness (hardening DF220, proposal-arcs.md slice A0): the replayed estimate matches
 * the export's `estimatedSeconds`, the virtual machine never beats it, and the committed goldens'
 * planner times are a file snapshot, the baseline later slices (A1 rounded rings) are judged by.
 * Doc: docs/research/2026-12-04-planner-time-baseline.md
 */
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { exportProgram } from '../export'
import { OPTS, testMachine, testPartExport } from '../post.fixture'
import { flatTime, plannerTime } from './planner-time.fixture'

// core stays environment-neutral (no node: imports, eslint): the built-in fs as gcode-file.test.ts
const fs = (
  globalThis as unknown as {
    process: {
      getBuiltinModule(id: 'node:fs'): {
        readFileSync(p: URL, e: 'utf8'): string
        readdirSync(p: URL): string[]
      }
    }
  }
).process.getBuiltinModule('node:fs')

/** Every committed gCode golden, by folder relative to this file. */
const GOLDEN_DIRS = [
  '../../plan/__golden__/',
  '../../../main/cli/__golden__/',
  './__golden__/',
  '../__golden__/',
  '../../run/__golden__/',
  '../../toolpath/__golden__/',
]

const goldens = GOLDEN_DIRS.flatMap((dir) => {
  const url = new URL(dir, import.meta.url)
  return fs
    .readdirSync(url)
    .filter((f) => f.endsWith('.nc'))
    .sort()
    .map((f) => ({ name: f.replace(/\.nc$/, ''), url: new URL(f, url) }))
})

const linesOf = (url: URL) =>
  fs
    .readFileSync(url, 'utf8')
    .split('\n')
    .filter((l) => l !== '')

describe('planner-time harness', () => {
  // the post fixture's machine: 5000/5000/1000 mm/min, 400/400/200 mm/s², $11 0.01, $12 0.002
  const machine = testMachine()

  it("replays the export's estimate and the virtual machine takes longer", async () => {
    const e = expectOk(exportProgram(testPartExport(machine), OPTS))
    const t = await plannerTime(e.lines, machine)
    // within 0.1 %: the replay chords the arcs
    expect(Math.abs(t.seconds / e.stats.estimatedSeconds - 1)).toBeLessThan(0.001)
    expect(t.dwellSeconds).toBeCloseTo(e.stats.dwellSeconds, 6)
    expect(t.skippedSeconds).toBeGreaterThan(0)
    expect(t.plannerSeconds).toBeGreaterThan(t.seconds + t.skippedSeconds)
  })

  it('counts XY corners between feed blocks, not inside arcs or across rapids and plunges', () => {
    const program = [
      'G21 G90',
      'G0 X0 Y0 Z1',
      'G1 Z-1 F100', // plunge: no XY direction
      'X10', // after the plunge: not a corner
      'Y10', // 90°: a corner
      'X20 Y20', // 45°: a corner
      'X30 Y21', // ≈ 39°: a corner
      'X40 Y22', // ≈ 0.3°: not a corner
      'G2 X50 Y22 I5 J0', // half circle, tangent enters at ≈ 84° turn: a corner; chords inside: none
      'G0 Z1',
      'X0 Y0',
      'G1 Z-1',
      'X10', // after a rapid and a plunge: not a corner
    ]
    expect(flatTime(program, machine).xyCorners).toBe(4)
  })

  it('records the baseline of the committed goldens', async () => {
    const rows: string[] = []
    for (const g of goldens) {
      const t = await plannerTime(linesOf(g.url), machine)
      const flat = t.seconds + t.skippedSeconds
      // acceleration only adds time
      expect(t.plannerSeconds).toBeGreaterThanOrEqual(flat - 1e-6)
      const pct = (v: number) => (flat === 0 ? '-' : `${(v * 100).toFixed(1)}`).padStart(7)
      rows.push(
        [
          g.name.padEnd(45),
          t.seconds.toFixed(1).padStart(9),
          t.skippedSeconds.toFixed(1).padStart(7),
          t.plannerSeconds.toFixed(1).padStart(9),
          pct(t.plannerSeconds / t.seconds - 1),
          pct(t.plannerSeconds / flat - 1),
          String(t.xyCorners).padStart(7),
        ].join(' '),
      )
    }
    // estimate: the export's estimatedSeconds; skipped: rapids it cannot time; gap %: planner vs
    // estimate (F14's figure); accel %: planner vs estimate + skipped (the same motion)
    const head = [
      'golden'.padEnd(45),
      'estimate s',
      'skipped',
      'planner s',
      'gap %',
      'accel %',
      'corners',
    ].join(' ')
    await expect([head, ...rows].join('\n') + '\n').toMatchFileSnapshot(
      '__golden__/planner-time-baseline.txt',
    )
  }, 600_000)
})
