// @module-tag heavy
/**
 * Planner-time harness (hardening DF220, proposal-arcs.md slice A0): the replayed estimate matches
 * the export's `estimatedSeconds`, the virtual machine never beats it, and the committed goldens'
 * planner times are a file snapshot, the baseline later slices (A1 rounded rings) are judged by.
 * Doc: docs/research/2026-12-04-planner-time-baseline.md
 */
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { len, num } from '../../library/library.fixture'
import { ASSUMED_ACCELERATION } from '../../toolpath/motion-time'
import { tipAtHome } from '../../plan/z-headroom'
import { exportProgram } from '../export'
import { OPTS, testMachine, testPartExport } from '../post.fixture'
import { flatTime, plannerTime, type HarnessFrame } from './planner-time.fixture'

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

/**
 * The snapshot's frame (DF220 A7 follow-up): the tool tip 30 mm above Z0 with Z homed, a desktop
 * router's (the plate dogfood's profile gave 87 mm with a thin plate, the exit-criteria machines
 * 25–45 mm), so a `G53 G0 Z-1` lifts 20 mm from the 10 mm clearance as on a homed machine.
 */
const FRAME: HarnessFrame = { tipAtHome: 30 }

const linesOf = (url: URL) =>
  fs
    .readFileSync(url, 'utf8')
    .split('\n')
    .filter((l) => l !== '')

describe('planner-time harness', () => {
  // the post fixture's machine: 5000/5000/1000 mm/min, 400/400/200 mm/s², $11 0.01, $12 0.002
  const machine = testMachine()

  // M11 (UX audit 2026-12-10 3): a machine without acceleration (the New machine dialog's) is
  // estimated and simulated at ASSUMED_ACCELERATION. Before, the estimate ignored acceleration
  // while the virtual machine ran GRBL's 10 mm/s² default: 2 min 51 s planned, 5 min 38 s run.
  it('a machine without acceleration: the estimate and the virtual machine agree (M11)', async () => {
    const flat = testMachine({ acceleration: undefined })
    const e = expectOk(exportProgram(testPartExport(flat), OPTS))
    const t = await plannerTime(e.lines, flat)
    // the replay on the text within 0.1 %, the virtual machine 0–1 % over it (the G53 retracts)
    expect(Math.abs((t.modelSeconds ?? Number.NaN) / e.stats.estimatedSeconds - 1)).toBeLessThan(
      0.001,
    )
    expect(t.plannerSeconds / e.stats.estimatedSeconds - 1).toBeGreaterThan(0)
    expect(t.plannerSeconds / e.stats.estimatedSeconds - 1).toBeLessThan(0.01)
    // the same as a machine with ASSUMED_ACCELERATION entered
    const [ax, ay, az] = ASSUMED_ACCELERATION.map((a) => num(String(a)))
    const entered = testMachine({ acceleration: { x: ax!, y: ay!, z: az! } })
    expect(expectOk(exportProgram(testPartExport(entered), OPTS)).stats.estimatedSeconds).toBe(
      e.stats.estimatedSeconds,
    )
  })

  it("replays the export's planner-based estimate (DF220 A7), within 1 % of the virtual machine", async () => {
    const e = expectOk(exportProgram(testPartExport(machine), OPTS))
    const t = await plannerTime(e.lines, machine)
    const model = t.modelSeconds ?? Number.NaN
    // the replay on the text within 0.1 %; the virtual machine 0.6 % over it (716.1 → 720.8 s,
    // the G53 retracts), where the estimate without acceleration read 4.0 % under (693.3 s)
    expect(Math.abs(model / e.stats.estimatedSeconds - 1)).toBeLessThan(0.001)
    expect(t.plannerSeconds / e.stats.estimatedSeconds - 1).toBeGreaterThan(0)
    expect(t.plannerSeconds / e.stats.estimatedSeconds - 1).toBeLessThan(0.01)
  })

  it('times the G53 lifts from the Z headroom fields as the virtual machine runs them in that frame', async () => {
    const m = testMachine({ noseToTable: len('110'), spoilboardThickness: len('10') })
    const base = testPartExport(m)
    const input = {
      ...base,
      setup: { ...base.setup, stockThickness: 20 },
      operations: base.operations.map((o) => ({ ...o, stickout: 30 })),
    }
    const e = expectOk(exportProgram(input, OPTS))
    const without = expectOk(exportProgram(base, OPTS))
    // 110 − 10 − 20 − 30: the tip 50 mm above the stock top at the top of the Z travel
    const frame = { tipAtHome: tipAtHome(m, 20, 30)! }
    expect(frame.tipAtHome).toBe(50)
    const t = await plannerTime(e.lines, m, frame)
    // five lifts 40 mm up from the 10 mm clearance: 716.1 → 728.6 s
    expect(e.stats.estimatedSeconds).toBeGreaterThan(without.stats.estimatedSeconds + 1)
    expect(Math.abs((t.modelSeconds ?? Number.NaN) / e.stats.estimatedSeconds - 1)).toBeLessThan(
      0.001,
    )
    // the virtual machine, in that frame and with the operator zeroing at Z0: 729.0 s, 0.06 % over
    expect(Math.abs(t.plannerSeconds / e.stats.estimatedSeconds - 1)).toBeLessThan(0.003)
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
      const t = await plannerTime(linesOf(g.url), machine, FRAME)
      const flat = t.seconds + t.skippedSeconds
      // acceleration only adds time
      expect(t.plannerSeconds).toBeGreaterThanOrEqual(flat - 1e-6)
      // DF220 A7: the planner-based estimate (G53 lifts timed in FRAME) within −0.5…+6 %
      const model = t.modelSeconds ?? Number.NaN
      if (t.plannerSeconds > 0) {
        expect(t.plannerSeconds / model - 1, g.name).toBeGreaterThan(-0.005)
        expect(t.plannerSeconds / model - 1, g.name).toBeLessThan(0.06)
      }
      // no "-0.0": the sign of a rounded zero is the order of the sums (1e-14 s), not a time
      const percent = (v: number) => (v * 100).toFixed(1).replace(/^-0\.0$/, '0.0')
      const pct = (v: number) => (flat === 0 ? '-' : percent(v)).padStart(7)
      rows.push(
        [
          g.name.padEnd(45),
          t.seconds.toFixed(1).padStart(9),
          t.skippedSeconds.toFixed(1).padStart(7),
          t.plannerSeconds.toFixed(1).padStart(9),
          pct(t.plannerSeconds / t.seconds - 1),
          pct(t.plannerSeconds / flat - 1),
          String(t.xyCorners).padStart(7),
          model.toFixed(1).padStart(8),
          (t.plannerSeconds === 0 ? '-' : percent(t.plannerSeconds / model - 1)).padStart(8),
        ].join(' '),
      )
    }
    // flat: the estimate without acceleration (the export's before DF220 A7); skipped: rapids it
    // cannot time; gap %: planner vs flat (F14's figure); accel %: planner vs flat + skipped (the
    // same motion); A7: the planner-based estimate (the export's with acceleration) and planner vs it
    const head = [
      'golden'.padEnd(45),
      'flat s'.padStart(10),
      'skipped',
      'planner s',
      'gap %',
      'accel %',
      'corners',
      'A7 s'.padStart(8),
      'A7 gap %',
    ].join(' ')
    await expect([head, ...rows].join('\n') + '\n').toMatchFileSnapshot(
      '__golden__/planner-time-baseline.txt',
    )
  }, 600_000)
})
