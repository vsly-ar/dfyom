/**
 * The simulated stock's sweep budget in the host (hardening DF227 SM3,
 * docs/modes/run-simulation.md#performance-budget): the black-box test's 26 185-line top program
 * (Ø6 flat, 250 × 200 × 40 mm stock) streamed through the GRBL emulator with the motion tap and
 * the column map at Balanced, against the emulator alone; and the share of one core the sweep
 * takes at 10× and 1× (machine time from the tap's clock). The arcs arrive as `$12` chords (111 k
 * segments for 26 k moves), each swept on its own, so the sweep costs ≈ 3× the offline cut map's.
 * Outside `npm run check` (timings are flaky under load). Run: `npm run perf`.
 */
import { expect, it } from 'vitest'
import { emulator, bytes, outLines } from '../grbl/emulator.fixture'
import type { MotionSegment } from '../grbl/emulator/motion-tap'
import {
  ENCLOSURE_STOCK,
  ENCLOSURE_TOP_NC,
  parseGcode,
  readGcode,
} from '../../toolpath/testing/gcode'
import { simulationCell } from './column-map'
import { StockSimulation } from './stock-simulation'

/** Streams `lines` into a fresh emulator (character counting on its RX buffer) to the end. */
function stream(lines: readonly string[], tap?: (s: MotionSegment) => void): void {
  // the enclosure program's rates (mm/min) and a router's acceleration
  const emu = emulator({
    settings: { 110: 5000, 111: 5000, 112: 1500, 120: 500, 121: 500, 122: 300 },
  })
  if (tap !== undefined) emu.setMotionTap(tap)
  for (const raw of lines) {
    const line = bytes(`${raw}\n`)
    while (emu.status().rxFree < line.length) {
      const e = emu.nextEventAt()
      if (e === undefined) break
      emu.advanceTo(e)
      outLines(emu)
    }
    emu.receive(line)
    outLines(emu)
  }
  for (let e = emu.nextEventAt(); e !== undefined; e = emu.nextEventAt()) emu.advanceTo(e)
}

it('sweeps the 26 185-line top program in the host under 2 % of a core at 1×', () => {
  const text = readGcode(ENCLOSURE_TOP_NC)
  const lines = text.split('\n')
  const tool = parseGcode(text)[0]!.tool
  const cell = simulationCell(ENCLOSURE_STOCK)
  const time = (fn: () => void) => {
    const t = performance.now()
    fn()
    return performance.now() - t
  }
  // warm-up, then alternate to spread the machine's load over both
  stream(lines)
  let alone = Infinity
  let withSim = Infinity
  let sweep = Infinity
  let machineMs = 0
  let sim: StockSimulation | undefined
  for (let i = 0; i < 3; i++) {
    alone = Math.min(
      alone,
      time(() => stream(lines)),
    )
    const s = new StockSimulation({
      stock: ENCLOSURE_STOCK,
      direction: '+z',
      rotation: 0,
      corner: [0, 0, 0],
      cell,
      tools: [{ n: 1, tool }],
      spindle: 1,
    })
    let ms = 0
    let last = 0
    withSim = Math.min(
      withSim,
      time(() =>
        stream(lines, (seg) => {
          const t = performance.now()
          s.segment(seg, [0, 0, 0])
          ms += performance.now() - t
          last = seg.t1
        }),
      ),
    )
    sweep = Math.min(sweep, ms)
    machineMs = last
    sim = s
  }
  const at10 = sweep / (machineMs / 10)
  const at1 = sweep / machineMs
  console.log(
    `stock simulation: emulator ${alone.toFixed(0)} ms, with the sweep ${withSim.toFixed(0)} ms ` +
      `(${(withSim / alone).toFixed(2)}×; sweep ${sweep.toFixed(0)} ms at ${cell} mm, ` +
      `${sim!.map.nu * sim!.map.nv} cells); machine time ${(machineMs / 1000).toFixed(0)} s: ` +
      `${(at10 * 100).toFixed(2)} % of a core at 10×, ${(at1 * 100).toFixed(3)} % at 1×; ` +
      `removed ${(sim!.map.removedVolume / 1000).toFixed(0)} cm³, findings ${sim!.summary().findings.length}`,
  )
  expect(sim!.map.removedVolume).toBeGreaterThan(0)
  // the targets, not the measurements, are the bounds (a loaded machine still passes)
  expect(at1).toBeLessThan(0.02)
})
