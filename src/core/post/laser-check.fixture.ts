// Test-only: reads a program as a laser sees it, from its text alone (no code of the post or of
// the virtual machine). Not app code. Doc: docs/architecture/grbl.md#laser-marks
import { expect } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { Machine } from '../library/machine'
import { GrblEmulator } from '../run/grbl/emulator/emulator'
import type { MotionSegment } from '../run/grbl/emulator/motion-tap'
import { machineSettings } from '../run/grbl/emulator/settings'
import { connected, drive, HOUR, until } from '../run/grbl/sender.fixture'
import type { Vec3 } from '../toolpath/model'

/** One feed move with the beam on, in mm of the program's coordinates (the spindle's axis). */
export interface Stroke {
  readonly from: Vec3
  readonly to: Vec3
  readonly s: number
  /** mm/min. */
  readonly feed: number
}

const round = (v: number) => Math.round(v * 1e4) / 1e4

/**
 * The beam's strokes of a program, and everything in it that a class 4 laser must never do:
 * power in a rapid, in a Z move or at a standstill, constant power (`M3`), the spindle's `S` in
 * the laser head, power left on over a head change, a `$` line.
 */
export function beamOf(
  lines: readonly string[],
  opts: {
    /** Largest dark run of a fill before and after a line (mm); absent: no dark feed at all. */
    readonly overscan?: number
    /** A laser file of its own (LZ6): the laser is the head from its first line. */
    readonly laserFile?: boolean
  } = {},
): { strokes: Stroke[]; violations: string[] } {
  const strokes: Stroke[] = []
  const violations: string[] = []
  let laser = opts.laserFile === true
  let unit = 1
  let motion = 0
  let s = 0
  let feed = 0
  let mode = 5
  let at: [number, number, number] = [NaN, NaN, NaN]
  lines.forEach((raw, i) => {
    const bad = (what: string) => violations.push(`${i + 1} ${what}: ${raw}`)
    if (raw.startsWith('$')) bad('setting in a file')
    const head = /^\(DFYOM HEAD CHANGE \d+: (laser|spindle)/.exec(raw)
    if (head !== null) {
      if (mode !== 5) bad('output on at a head change')
      laser = head[1] === 'laser'
      // whatever the machine's position is after the change, the program must say it again
      at = [NaN, NaN, NaN]
      s = NaN
      feed = NaN
    }
    const words = [...raw.replace(/\([^)]*\)/g, '').matchAll(/([A-Z])(-?[\d.]+)/g)].map(
      (m) => [m[1]!, Number(m[2])] as const,
    )
    const to: [number, number, number] = [...at]
    let axes = false
    const machineFrame = words.some(([l, v]) => l === 'G' && v === 53)
    for (const [l, v] of words) {
      if (l === 'G' && v === 20) unit = 25.4
      if (l === 'G' && v === 21) unit = 1
      if (l === 'G' && v <= 3) motion = v
      if (l === 'S') s = v
      if (l === 'F') feed = v * unit
      if (l === 'M' && v >= 3 && v <= 5) mode = v
      const axis = 'XYZ'.indexOf(l)
      if (axis >= 0 && !words.some(([a, b]) => a === 'G' && b === 4)) {
        axes = true
        to[axis] = machineFrame ? NaN : round(v * unit)
      }
    }
    if (!laser) {
      if (mode === 4) bad('M4 with the spindle')
      at = to
      return
    }
    if (mode === 3) bad('constant power')
    const on = mode !== 5 && s !== 0
    const pause = words.some(([l, v]) => l === 'M' && (v === 0 || v === 1))
    const dwell = words.some(([l, v]) => l === 'G' && v === 4)
    if (on && (pause || dwell)) bad('power at a standstill')
    if (on && !axes) bad('power without a move')
    if (on && axes) {
      if (motion === 0) bad('power in a rapid')
      else if (Number.isNaN(s) || Number.isNaN(feed)) bad('no power or feed since the head change')
      else if (to[2] !== at[2]) bad('power in a Z move')
      else if (to[0] === at[0] && to[1] === at[1]) bad('power without a distance')
      else if (motion !== 1) bad('an arc')
      else strokes.push({ from: at, to, s, feed })
    }
    if (motion !== 0 && axes && !on) {
      const mm = Math.hypot(to[0] - at[0], to[1] - at[1])
      if (opts.overscan === undefined || to[2] !== at[2] || mm > opts.overscan + 2e-3)
        bad('a dark feed move')
    }
    at = to
  })
  if (mode !== 5) violations.push('the program ends with the output on')
  return { strokes, violations }
}

/**
 * Streams a program with head changes through the virtual machine of `machine`, doing at each
 * marker what the head switch does ($32), and returns the executed motion of every segment.
 */
export async function playLaser(
  lines: readonly string[],
  machine: Machine,
): Promise<MotionSegment[]> {
  const segments: MotionSegment[] = []
  const emu = expectOk(
    GrblEmulator.create({
      settings: machineSettings(machine),
      homing: false,
      motionTap: (x) => segments.push(x),
    }),
  )
  const r = await connected(emu)
  let finished = false
  const run = r.sender.run({ lines, sections: [] }).then((x) => {
    finished = true
    return x
  })
  const waits = new Set(['toolChange', 'programPause', 'headChange'])
  let laser = false
  while (!finished) {
    expect(await until(r.clock, () => finished || waits.has(r.sender.phase ?? ''), 24 * HOUR)).toBe(
      true,
    )
    if (finished) break
    if (r.sender.phase === 'headChange') {
      laser = !laser
      expectOk(await drive(r.clock, r.sender.command(`$32=${laser ? 1 : 0}`)))
      await drive(r.clock, r.sender.freshStatus())
    }
    expectOk(r.sender.continueProgram())
  }
  expectOk(await drive(r.clock, run))
  expect(r.io.received.filter((l) => l.startsWith('error') || l.startsWith('ALARM'))).toEqual([])
  expect(laser).toBe(false)
  return segments
}
