// `tiltedTargets` (stock model SM-10c, DF406–DF408): each operation's floor in the plane frame
// (w = 0 on the plane) stays at its designed depth below the plane whatever the request's Z0
// (`lift`, the highest start): on an unfaced plane the stock rises above it, after a whole-plane
// facing deeper than a floor the start is held just above that floor (hardening DF426). The
// material oracle of the same cases: plan/tilted-features.test.ts (DF426).
// Doc: docs/architecture/stock-model.md#features-on-a-plane-df405df408
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { OperationGeometry } from '../geometry/model'
import { planeFrame, stockWOver, tiltGeometry, type PlaneGeometry } from '../geometry/plane'
import { tiltedTargets } from './tilt'

const STOCK = { length: 100, width: 60, thickness: 30 }
const PLANE: PlaneGeometry = { id: 'plane1', face: '+z', hinge: 'vMin', angle: 15 }
const TILT = tiltGeometry(PLANE, STOCK)
const plane = { id: PLANE.id, frame: planeFrame(PLANE, STOCK) }

const drill: OperationGeometry = {
  kind: 'drilling',
  id: 'hole1_drill',
  plane,
  onZ: 0,
  center: [30, 40],
  diameter: 6,
  bottom: { kind: 'flat', depth: 5 },
}
const groove: OperationGeometry = {
  kind: 'profile',
  id: 'profile1',
  plane,
  shape: { center: [70, 40], contour: { kind: 'circle', radius: 8 } },
  side: 'inside',
  slotWidth: 6,
  depth: 2,
  tabs: { count: 0, width: 0, thickness: 0 },
}
const countersink: OperationGeometry = {
  kind: 'chamfer',
  id: 'hole2_countersink',
  plane,
  onZ: -2,
  center: [45, 45],
  edgeOf: 'hole2_drill',
  edgeDiameter: 4.5,
  diameter: 9.36,
  angle: 90,
}
const pocket: OperationGeometry = {
  kind: 'pocket',
  id: 'pocket1',
  plane,
  onZ: 0,
  shape: { center: [50, 20], contour: { kind: 'circle', radius: 6 } },
  depth: 6,
  floorRadius: 0,
}

describe('tiltedTargets: floors below the plane (DF426)', () => {
  it('on an unfaced plane (lift > 0): a blind hole, a blind groove and a countersink keep their depths', () => {
    for (const ops of [[drill], [groove], [countersink], [drill, groove, countersink]]) {
      const r = expectOk(tiltedTargets(ops, TILT, STOCK, undefined))
      // the stock above the plane over these regions: Z0 well above the plane
      expect(r.lift).toBeGreaterThan(10)
      for (const op of r.ops) {
        // plane-frame w of a request depth d below Z0: lift − d
        if (op.kind === 'drilling' && op.bottom.kind !== 'through')
          expect(r.lift + op.onZ - op.bottom.depth, op.id).toBeCloseTo(-5, 9)
        else if (op.kind === 'profile') expect(r.lift - op.depth!, op.id).toBeCloseTo(-2, 9)
        else if (op.kind === 'chamfer') expect(r.lift + op.onZ, op.id).toBeCloseTo(-2, 9)
        else expect.fail(`unexpected ${op.kind}`)
      }
    }
    // a lone drill starts at the stock top over its disc
    const lone = expectOk(tiltedTargets([drill], TILT, STOCK, undefined))
    const top = stockWOver(
      TILT.frame,
      STOCK,
      [27 - TILT.shift[0], 37 - TILT.shift[1]],
      [33 - TILT.shift[0], 43 - TILT.shift[1]],
    )!.top
    expect(lone.lift).toBeCloseTo(top, 9)
  })

  it('a facing deeper than a floor: the start held just above the floor, never a negative depth', () => {
    for (const ops of [[pocket], [drill], [groove], [pocket, drill, groove]]) {
      const r = expectOk(tiltedTargets(ops, TILT, STOCK, 10))
      for (const op of r.ops) {
        if (op.kind === 'pocket') {
          expect(op.depth, op.id).toBeGreaterThan(0)
          expect(r.lift + op.onZ - op.depth, op.id).toBeCloseTo(-6, 9)
        } else if (op.kind === 'drilling' && op.bottom.kind !== 'through') {
          expect(op.bottom.depth, op.id).toBeGreaterThan(0)
          expect(r.lift + op.onZ - op.bottom.depth, op.id).toBeCloseTo(-5, 9)
        } else if (op.kind === 'profile') {
          expect(op.depth!, op.id).toBeGreaterThan(0)
          expect(r.lift - op.depth!, op.id).toBeCloseTo(-2, 9)
        } else expect.fail(`unexpected ${op.kind}`)
      }
    }
  })
})
