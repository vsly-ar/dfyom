// DF630 (D-df630): a 2D-library trap while a loop chamfer's solid is built never changes it. The
// loft is checked against the port's offset (`sameAsPort`); a trap there used to read as "the
// offset fails: sweep the chords", a different solid. Two traps in a row at any library call:
// an error with rule `trap`; one: the identical solid. Doc:
// docs/architecture/shapes.md#traps-of-the-library
import { beforeAll, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { loopChamferSolids, type ChamferSolidsContext } from './chamfer-solids'
import { loadManifold } from './manifold'
import type { LoopChamferGeometry } from './model'
import { numberRegion } from './2d/place'
import { trappingRegion2d } from './2d/testing/trapping'
import { isRegion2dTrap } from './2d/traps'
import type { SolidKernel } from './solid-port'
import { regionPocket, roundedRectLoop } from './testing/shape-regions'

const t = trappingRegion2d()
let kernel: SolidKernel
let ctx: ChamferSolidsContext

beforeAll(async () => {
  kernel = expectOk(await loadManifold())
  ctx = { triangulate: (r) => kernel.withSolids((s) => s.triangulate(r)), region2d: t.port }
})

function chamfer(pieces: number): LoopChamferGeometry {
  const region = numberRegion({
    pieces: Array.from({ length: pieces }, (_, k) => ({
      outer: roundedRectLoop(10 + k * 40, 15, 30, 40, 3),
      holes: [],
    })),
  })
  const edge = regionPocket('pocket1', region, 5)
  if (edge.kind !== 'pocket') throw new Error('test: a pocket edge')
  return {
    kind: 'chamfer',
    id: 'chamfer1',
    onZ: edge.onZ,
    edgeOf: edge.id,
    edge: { shape: edge.shape, side: 'inside', depth: edge.depth },
    width: 1,
    angle: 90,
  }
}

function withTraps(op: LoopChamferGeometry, at: number, count: number) {
  t.reset()
  t.trapIf((c) => c >= at && c < at + count)
  const out = loopChamferSolids(op, ctx)
  t.reset()
  return out
}

describe('DF630: 2D-library traps in a loop chamfer solid', () => {
  for (const pieces of [1, 2])
    it(`${pieces} piece(s): one trap the identical solid, two an error with rule trap`, () => {
      const op = chamfer(pieces)
      t.reset()
      const want = expectOk(loopChamferSolids(op, ctx))
      const calls = t.calls()
      expect(calls).toBeGreaterThan(0)
      for (let at = 0; at < calls; at++) {
        expect(expectOk(withTraps(op, at, 1)), `trap at ${at}`).toEqual(want)
        const err = expectErrCode(withTraps(op, at, 2), 'geometry.evaluation')
        expect(isRegion2dTrap(err), `traps at ${at}: ${err.message}`).toBe(true)
      }
    })
})
