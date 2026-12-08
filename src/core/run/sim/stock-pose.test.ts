// The stock's pose as a lay and a fixture turn (stock model SM-10d,
// docs/architecture/stock-model.md#sm-10d-implemented): the column map's lay as a `StockPose`, a
// tilted pose factored so its lay is flat and the exact pose is the setup's WCS, a wrong angle
// turning the stock about the hinge edge, the posed box, a tool in the posed run's findings.
import { describe, expect, it } from 'vitest'
import { planeFrame, planeHinge } from '../../geometry/plane'
import { shiftTurn } from '../../stock/frames'
import { expectOk } from '../../../shared/testing/result'
import { endMill } from '../../toolpath/testing/fixtures'
import { toolProfile } from '../../toolpath/tool-profile'
import type { Vec3 } from '../../toolpath/model'
import type { MotionSegment } from '../grbl/emulator/motion-tap'
import { PosedStockRun } from './posed-run'
import { StockSimulation } from './stock-simulation'
import {
  machineFrame,
  posedBox,
  poseFromStock,
  poseToStock,
  tiltedPose,
  turnPoint,
  type StockPose,
} from './stock-pose'

const STOCK = { length: 100, width: 60, thickness: 30 }
const near = (a: Vec3, b: Vec3) =>
  expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])).toBeLessThan(1e-9)

/** The 15° plane over the front edge of the top face: its WCS frame in the stock frame. */
function bevel(angle = 15) {
  const plane = { id: 'plane1', face: '+z' as const, hinge: 'vMin' as const, angle }
  const f = planeFrame(plane, STOCK)
  const h = planeHinge(plane, STOCK)
  const T = STOCK.thickness
  return {
    wcs: { origin: [f.origin[0], f.origin[1], f.origin[2] + T] as Vec3, u: f.u, v: f.v, n: f.n },
    // SM-10r: the tilt as a rigid turn of the base face (stock frame)
    hinge: shiftTurn(h, [0, 0, T]),
  }
}

describe('stock pose (SM-10d)', () => {
  it("the column map's lay is a pose without a fixture turn: the same points", () => {
    const sim = new StockSimulation({
      stock: { length: 100, width: 60, thickness: 12 },
      direction: '-z',
      rotation: 90,
      corner: [-250, -200, -30],
      cell: 0.5,
      tools: [],
    })
    const pose = sim.stockPose()
    expect(pose.fixture).toBeUndefined()
    for (const p of [
      [-250, -200, -30],
      [-210, -170, -35],
    ] as Vec3[])
      near(poseToStock(pose, p), sim.toStock(p))
  })

  it('a turn and its inverse', () => {
    const t = { axis: [1, 0, 0] as Vec3, pivot: [0, 5, 2] as Vec3, angle: 0.3 }
    const p: Vec3 = [3, -4, 7]
    near(turnPoint(t, turnPoint(t, p), -1), p)
    // a point on the axis stays
    near(turnPoint(t, [9, 5, 2]), [9, 5, 2])
  })

  it('a tilted pose: the exact one is the WCS at the work zero, its lay flat, the hinge kept by a wrong angle', () => {
    const { wcs, hinge } = bevel()
    const zero: Vec3 = [-300, -200, -50]
    const pose = tiltedPose(wcs, zero, hinge, [0, 0, 1])
    // the work zero is the WCS origin; a point (x, y, z) of the WCS is at zero + (x, y, z)
    near(poseToStock(pose, zero), wcs.origin)
    const w: Vec3 = [12, 7, -3]
    const s: Vec3 = [
      wcs.origin[0] + w[0] * wcs.u[0] + w[1] * wcs.v[0] + w[2] * wcs.n[0],
      wcs.origin[1] + w[0] * wcs.u[1] + w[1] * wcs.v[1] + w[2] * wcs.n[1],
      wcs.origin[2] + w[0] * wcs.u[2] + w[1] * wcs.v[2] + w[2] * wcs.n[2],
    ]
    near(poseFromStock(pose, s), [zero[0] + 12, zero[1] + 7, zero[2] - 3])
    // the lay alone has the top face up: the stock's +z is the machine's +Z
    expect(pose.lay.n[2]).toBeCloseTo(1, 12)
    expect(Math.abs(pose.fixture!.angle)).toBeCloseTo((15 * Math.PI) / 180, 12)
    // the sweep frame from the work zero is the WCS itself
    const f = machineFrame(pose, zero)
    near(f.origin, wcs.origin)
    near(f.n, wcs.n)

    // the plane level: the top face rises from the hinge to the back edge, W·sin 15° above Z0
    const back: Vec3 = [50, STOCK.width, STOCK.thickness]
    const sin = (deg: number) => Math.sin((deg * Math.PI) / 180)
    expect(poseFromStock(pose, back)[2] - zero[2]).toBeCloseTo(STOCK.width * sin(15), 9)
    // 2° steeper: the hinge edge stays where it lies, the back edge rises further
    const wrong = tiltedPose(wcs, zero, hinge, [0, 0, 1], (2 * Math.PI) / 180)
    near(poseFromStock(wrong, hinge.pivot), poseFromStock(pose, hinge.pivot))
    expect(poseFromStock(wrong, back)[2] - zero[2]).toBeCloseTo(STOCK.width * sin(17), 9)
    // the posed box: its highest point the back edge's top, its lowest the back edge's bottom
    const b = posedBox(pose, STOCK)
    expect(b.max[2] - zero[2]).toBeCloseTo(STOCK.width * sin(15), 9)
    expect(b.max[2] - b.min[2]).toBeCloseTo(
      STOCK.width * sin(15) + STOCK.thickness * Math.cos((15 * Math.PI) / 180),
      9,
    )
  })

  it('the posed run: a rapid into the tilted stock is a finding, a feed none, the face probes as it lies', () => {
    const { wcs, hinge } = bevel()
    const zero: Vec3 = [-300, -200, -50]
    const pose: StockPose = tiltedPose(wcs, zero, hinge, [0, 0, 1])
    const run = expectOk(
      PosedStockRun.create({
        stock: STOCK,
        cell: 0.5,
        pose,
        ref: zero,
        tools: [{ n: 1, tool: endMill(6) }],
        spindle: 1,
      }),
    )
    const seg = (from: Vec3, to: Vec3, rapid: boolean): MotionSegment => ({
      from: [zero[0] + from[0], zero[1] + from[1], zero[2] + from[2]],
      to: [zero[0] + to[0], zero[1] + to[1], zero[2] + to[2]],
      t0: 0,
      t1: 1,
      kind: rapid ? 'rapid' : 'feed',
      rapid,
      spindleOn: true,
      spindleRpm: 18000,
      tool: 1,
      tipOffset: [0, 0, 0],
      partial: false,
    })
    // the top face over the plane at (u, v): v·tan 15° above Z0 (the stock rises to the back)
    const tan = Math.tan((15 * Math.PI) / 180)
    // a feed 1 mm over the plane faces what stands above it: a cut, no finding
    run.segment(seg([10, 10, 1], [40, 10, 1], false))
    expect(run.findings).toEqual([])
    // a rapid 2 mm below the plane near the hinge: into the material
    run.segment(seg([50, 4, 5], [50, 4, -2], true))
    expect(run.findings).toMatchObject([{ kind: 'rapidInMaterial', motion: 'rapid', tool: 1 }])
    // 2 mm and the face above the plane under the tool's edge, (4 + 3)·tan 15°, within a cell
    expect(Math.abs(run.findings[0]!.depth - (2 + 7 * tan))).toBeLessThan(0.5)
    // the tool rests on the top face; 1 mm above it touches nothing
    const face = 30 * tan
    expect(run.touches(profileOf(), [zero[0] + 70, zero[1] + 30, zero[2] + face])).toBe(true)
    expect(
      run.touches(profileOf(), [zero[0] + 70, zero[1] + 30, zero[2] + face + 3 * tan + 1]),
    ).toBe(false)
    // in the hole the rapid left: down to its bottom
    expect(run.touches(profileOf(), [zero[0] + 50, zero[1] + 4, zero[2] - 1.5])).toBe(false)
  })
})

const profileOf = () => toolProfile(endMill(6))
