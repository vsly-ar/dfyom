/**
 * The designed floors of the check of standing material (hardening DF1115) as plain data, and the
 * `FloorTarget` the check reads made of them: `setupFloors` (standing-material.ts) derives the data
 * from the plan, the check may run on a worker (docs/architecture/workers.md#the-checks-of-new-toolpaths-ke5).
 * Pure, headless.
 */
import type { FaceRect } from '../geometry/open-sides'
import type { Vec2 } from '../toolpath/model'
import type { MarginSide } from '../toolpath/slope-finish'
import type { FloorTarget } from '../toolpath/standing-material'
import { STOCK_CELL } from '../toolpath/stock-heights'
import { fromWcs, type SetupWcs } from '../toolpath/wcs'
import { pointDistance, type Footprint } from './workholding/obstacles'

/** A `FloorTarget` whose `blocked`, `within` and `centre` are still data. */
export interface FloorData extends Omit<FloorTarget, 'blocked' | 'within' | 'centre'> {
  readonly wcs: SetupWcs
  /** The stock's face (face frame). */
  readonly face: Omit<FaceRect, 'at'> & { readonly at: Vec2 }
  /** A tile's range along a WCS axis, and where the tool's centre goes in it (`clipRange`). */
  readonly range?: {
    readonly axis: 0 | 1
    readonly from: number
    readonly to: number
    readonly centre: readonly [number, number]
  }
  /** What a pass margin leaves out: past these lines (face frame). */
  readonly margins: readonly { readonly side: MarginSide; readonly at: number }[]
  /** The workholding's footprints (setup frame) and what is kept around them. */
  readonly keepOut?: { readonly footprints: readonly Footprint[]; readonly margin: number }
}

/** The floor `d` describes. */
export function floorTargetOf(d: FloorData): FloorTarget {
  const { wcs, face, range, margins, keepOut, ...floor } = d
  const zero = wcs.zero ?? [0, 0]
  const [u0, v0] = face.at
  const half = STOCK_CELL / 2 - 1e-6
  const within = (x: number, y: number): boolean => {
    if (range !== undefined) {
      const along = range.axis === 0 ? x : y
      if (along < range.from || along > range.to) return false
    }
    const [u, v] = fromWcs([x, y], wcs)
    // no cell past the stock's edge: nothing stands there, and the floor's plane runs on
    if (u < u0 + half || u > u0 + face.length - half) return false
    if (v < v0 + half || v > v0 + face.width - half) return false
    return !margins.some(({ side, at }) => {
      switch (side) {
        case 'uMin':
          return u < at
        case 'uMax':
          return u > at
        case 'vMin':
          return v < at
        case 'vMax':
          return v > at
      }
    })
  }
  return {
    ...floor,
    ...(range === undefined
      ? {}
      : {
          centre: (x: number, y: number) => {
            const along = range.axis === 0 ? x : y
            return along >= range.centre[0] && along <= range.centre[1]
          },
        }),
    ...(keepOut === undefined
      ? {}
      : {
          // footprints are in the setup frame, the field in the WCS
          blocked: (x: number, y: number, grow: number) =>
            keepOut.footprints.some(
              (f) => pointDistance(f, [x + zero[0], y + zero[1]]) < keepOut.margin + grow,
            ),
        }),
    within,
  }
}
