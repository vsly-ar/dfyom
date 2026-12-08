// Stock model SM-10r (docs/architecture/stock-model.md#sm-10r-implemented): one resolved frame
// per setup. The snapshot keys hash the frame's twelve numbers (two rigid frames, two keys, even
// a plane frame coinciding with an axis face's), and a frame turned about X by 90° (a rotary
// index) carves what the ±y face's setup carves.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { faceFrame, localStock } from '../geometry/face'
import { tiltGeometry } from '../geometry/plane'
import { truthDifference } from '../run/sim/truth-compare'
import type { Move, Toolpath, Vec3 } from '../toolpath/model'
import { resolveSetupFrame } from '../toolpath/setup-frame'
import { simulateTilt, type SetupTilt, type SimulateInput } from '../toolpath/simulate'
import { NO_CLASS_STATS } from '../toolpath/stats'
import { endMill } from '../toolpath/testing/fixtures'
import { setupFrame } from '../toolpath/wcs'
import { sameFrame } from './query'
import { turnFrameBy, type RigidTurn } from './frames'
import { simulateStock } from './simulate-stock'

const STOCK = { length: 40, width: 30, thickness: 10 }

const tp = (moves: Move[]): Toolpath => ({
  planOperationId: 'a',
  tool: 't',
  spindleSpeed: 0,
  passes: [{ kind: 'rough', moves }],
  stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
})
const rapid = (to: Vec3): Move => ({ kind: 'rapid', to, role: 'traverse' })
const line = (to: Vec3): Move => ({ kind: 'line', to, feed: 1000, role: 'cut' })
/** A slot along X at `y`, `depth` below Z0. */
const slot = (y: number, depth: number) => ({
  tool: endMill(4),
  toolpath: tp([rapid([4, y, 2]), line([4, y, -depth]), line([36, y, -depth])]),
})

const run = (setup: SimulateInput['setups'][number]) =>
  expectOk(simulateStock({ stock: STOCK, cell: 0.5, setups: [setup] }, { families: 'xyz' }))

const plane = (angle: number) =>
  simulateTilt(tiltGeometry({ id: 'p', face: '+z', hinge: 'vMin', angle }, STOCK))

describe('one resolved setup frame (SM-10r)', () => {
  it('an axis setup resolves to the WCS setupFrame places, in the stock frame', () => {
    for (const [direction, rotation, zero] of [
      ['+z', 0, undefined],
      ['-z', 90, [3, 4]],
      ['+x', 270, [-2, 1]],
    ] as const) {
      const r = resolveSetupFrame({ direction, rotation, zero }, STOCK)
      const f = setupFrame(direction, rotation, STOCK, zero)
      expect(r.part).toEqual(f)
      expect(r.wcs.origin[2]).toBe(f.origin[2] + STOCK.thickness)
      expect(r.tilted).toBe(false)
    }
  })

  it('a work zero in three coordinates: Z moves the WCS origin along n, Z0 on the face the default', () => {
    const flat = resolveSetupFrame({ direction: '+z', rotation: 0, zero: [5, 6] }, STOCK)
    const low = resolveSetupFrame({ direction: '+z', rotation: 0, zero: [5, 6, -2] }, STOCK)
    expect(flat.zero).toEqual([5, 6, 0])
    expect(flat.turn?.zero).toEqual([5, 6])
    expect(low.wcs.origin).toEqual([5, 6, STOCK.thickness - 2])
    expect(low.turn?.zero).toEqual([5, 6, -2])
  })

  it('two rigid frames, two keys: the same plane at two angles; a plane frame on an axis face', () => {
    const a = run({ direction: '+z', rotation: 0, tilt: plane(15), toolpaths: [slot(10, 2)] })
    const b = run({ direction: '+z', rotation: 0, tilt: plane(20), toolpaths: [slot(10, 2)] })
    expect(a.keys[0]).toBe(b.keys[0])
    expect(a.keys[1]).not.toBe(b.keys[1])

    // a "plane" whose frame is the top face's, number for number: the same frame, another sweep
    const top: SetupTilt = { frame: faceFrame('+z', STOCK), size: [STOCK.length, STOCK.width] }
    const face = run({ direction: '+z', rotation: 0, toolpaths: [slot(10, 2)] })
    const walk = run({ direction: '+z', rotation: 0, tilt: top, toolpaths: [slot(10, 2)] })
    expect(
      sameFrame(
        resolveSetupFrame({ direction: '+z', rotation: 0 }, STOCK).wcs,
        resolveSetupFrame({ direction: '+z', rotation: 0, tilt: top }, STOCK).wcs,
      ),
    ).toBe(true)
    expect(face.keys[1]).not.toBe(walk.keys[1])
    // …and both carve the same slot within a cell
    expect(truthDifference(face.model, walk.model).equal).toBe(true)
  })

  it("a frame turned about X by 90° (a rotary index) is the −y face's frame and carves its cut", () => {
    // the top face's frame turned +90° about X through (0, T/2, −T/2) (part frame)
    const T = STOCK.thickness
    const turn: RigidTurn = { axis: [1, 0, 0], angle: Math.PI / 2, pivot: [0, T / 2, -T / 2] }
    const turned = turnFrameBy(faceFrame('+z', STOCK), turn)
    const front = faceFrame('-y', STOCK)
    for (const k of ['origin', 'u', 'v', 'n'] as const)
      for (let i = 0; i < 3; i++) expect(turned[k][i]!).toBeCloseTo(front[k][i]!, 12)
    const size = localStock('-y', STOCK)
    const index: SetupTilt = { frame: turned, size: [size.length, size.width], turn }
    const r = resolveSetupFrame({ direction: '+z', rotation: 0, tilt: index }, STOCK)
    expect(r.tiltTurn?.pivot).toEqual([0, T / 2, T / 2])

    const axis = run({ direction: '-y', rotation: 0, toolpaths: [slot(5, 3)] })
    const rotary = run({ direction: '+z', rotation: 0, tilt: index, toolpaths: [slot(5, 3)] })
    expect(axis.keys[1]).not.toBe(rotary.keys[1])
    const d = truthDifference(axis.model, rotary.model)
    expect(d.equal, `max ${d.max} mm over ${d.rays} rays`).toBe(true)
    const removed = STOCK.length * STOCK.width * STOCK.thickness - axis.model.volume()
    expect(removed).toBeGreaterThan(0)
    expect(Math.abs(rotary.model.volume() - axis.model.volume()) / removed).toBeLessThan(0.03)
  })
})
