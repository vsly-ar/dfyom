// DF560 (UX audit 3 M7): the plan scene's pose: none for an unrotated top setup, the setup's frame
// at its default zero for a bottom, side, turned or tilted one, and its chip.
import { Matrix4, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import type { UserPlaneDTO } from '../../../../core/design/part.dto'
import { qty } from '../../../../core/library/library.fixture'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { poseMatrix, poseUp } from '../../viewport/pose'
import { setupPose } from './plan-scene-pose'

const STOCK = { length: 100, width: 60, thickness: 20 }
const PLANE: UserPlaneDTO = {
  id: 'plane1',
  name: 'Plane 1',
  face: '-y',
  hinge: 'vMax',
  angle: qty('angle', '20°'),
}
const top = { id: 's1', direction: '+z' } as unknown as SetupDTO
const bottom = { id: 's2', direction: '-z' } as unknown as SetupDTO
const turned = { id: 's3', direction: '+z', rotation: 90 } as unknown as SetupDTO
const front = { id: 's4', direction: '-y' } as unknown as SetupDTO
const tilted = { id: 's5', direction: '+z', plane: 'plane1' } as unknown as SetupDTO
const plan = {
  design: { part: { operations: [], planes: [PLANE] } },
  setups: [top, bottom, turned, front, tilted],
} as unknown as PlanDTO

/** The stock's corners (part frame: the top at z 0) drawn through the pose. */
const posedCorners = (setup: SetupDTO) => {
  const m = new Matrix4().fromArray(poseMatrix(setupPose(plan, setup, STOCK)!.pose))
  return [0, STOCK.length].flatMap((x) =>
    [0, STOCK.width].flatMap((y) =>
      [0, -STOCK.thickness].map((z) => new Vector3(x, y, z).applyMatrix4(m)),
    ),
  )
}

describe('setupPose (DF560)', () => {
  it('none for an unrotated top setup or without a stock', () => {
    expect(setupPose(plan, top, STOCK)).toBeUndefined()
    expect(setupPose(plan, bottom, undefined)).toBeUndefined()
  })

  it('a bottom setup is drawn bottom up: the part −z points up, the bottom face is the highest', () => {
    const p = setupPose(plan, bottom, STOCK)!
    expect(poseUp(p.pose)).toBe('-z')
    expect(p.label).toBe('Setup 2 · Bottom up')
    const m = new Matrix4().fromArray(poseMatrix(p.pose))
    const up = new Vector3(0, 0, -1).transformDirection(m)
    expect(up.z).toBeCloseTo(1, 9)
    // the bottom face (z −20) above the top face (z 0); the stock still 20 high
    const z = (v: Vector3) => v.z
    const bottomFace = new Vector3(50, 30, -20).applyMatrix4(m)
    const topFace = new Vector3(50, 30, 0).applyMatrix4(m)
    expect(bottomFace.z - topFace.z).toBeCloseTo(20, 9)
    const zs = posedCorners(bottom).map(z)
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(20, 9)
    // a rigid turn, not a mirror
    expect(m.determinant()).toBeCloseTo(1, 9)
  })

  it('the pose does not move with the work zero', () => {
    const moved = { ...bottom, zero: { x: qty('length', '40'), y: qty('length', '25') } }
    expect(setupPose(plan, moved as unknown as SetupDTO, STOCK)!.pose).toEqual(
      setupPose(plan, bottom, STOCK)!.pose,
    )
  })

  it('a quarter-turned top setup, a side and a tilted one are posed with their chip', () => {
    const t = setupPose(plan, turned, STOCK)!
    expect(poseUp(t.pose)).toBe('+z')
    expect(t.label).toBe('Setup 3 · Top up · 90°')
    // turned: the stock's 100 mm length now runs along Y
    const xs = posedCorners(turned).map((v) => v.x)
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(60, 9)
    const f = setupPose(plan, front, STOCK)!
    expect(poseUp(f.pose)).toBe('-y')
    expect(f.label).toBe('Setup 4 · Front up')
    const zs = posedCorners(front).map((v) => v.z)
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(60, 9)
    const p = setupPose(plan, tilted, STOCK)!
    expect(poseUp(p.pose)).toBe('tilted')
    expect(p.label).toBe('Setup 5 · Front · 20°')
    for (const s of [turned, front, tilted])
      expect(
        new Matrix4().fromArray(poseMatrix(setupPose(plan, s, STOCK)!.pose)).determinant(),
      ).toBeCloseTo(1, 9)
  })
})
