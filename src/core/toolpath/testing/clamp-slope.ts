/**
 * The 40_clamp's sloped pocket as plain numbers (proposal-side-entry SE-b): a 70 mm long 45° floor
 * in 6063, closed at both ends and at its top, open at the front stock edge; the face frame of its
 * Bottom setup, after the facing (top at Z −0.4). Tool, feeds and levels are the user's plan's on
 * 2026-12-20. A copy of the geometry: no user file is read.
 */
import { arc, line, type Region } from '../../geometry/2d/model'
import type { SideLevel, SidePassInput } from '../side-passes'

/** The stock's top after the facing. */
export const CLAMP_TOP = -0.4
/** The rest surface: the slope plus what its finish is left, z over y (45°). */
export const clampRest = (y: number): number => y - 7.677
const ENDS = [3.5, 73.5] as const
/** The closed corners' radius, and the y its arcs start at. */
const CORNER = 3.5
const ARC_FROM = 4.06

/** What a level may clear: the pocket in front of the slope's step at `z`. */
function region(z: number): Region {
  const y = z + 7.677
  const [a, b] = ENDS
  const front = -10
  if (y <= ARC_FROM)
    return {
      pieces: [
        {
          outer: {
            elements: [
              line([a, front], [b, front]),
              line([b, front], [b, y]),
              line([b, y], [a, y]),
              line([a, y], [a, front]),
            ],
          },
          holes: [],
        },
      ],
    }
  const dx = CORNER - Math.sqrt(CORNER ** 2 - (y - ARC_FROM) ** 2)
  return {
    pieces: [
      {
        outer: {
          elements: [
            line([a, front], [b, front]),
            line([b, front], [b, ARC_FROM]),
            arc([b, ARC_FROM], [b - dx, y], [b - CORNER, ARC_FROM], true),
            line([b - dx, y], [a + dx, y]),
            arc([a + dx, y], [a, ARC_FROM], [a + CORNER, ARC_FROM], true),
            line([a, ARC_FROM], [a, front]),
          ],
        },
        holes: [],
      },
    ],
  }
}

export const clampLevels: readonly SideLevel[] = [-2.1, -3.8, -5.5, -7.2].map((z, i, all) => ({
  z,
  top: i === 0 ? CLAMP_TOP : all[i - 1]!,
  region: region(z),
}))

export const clampInput: SidePassInput = {
  planOperationId: 'slope',
  tool: {
    id: 'em622',
    type: 'flatEndMill',
    diameter: 6.22,
    cornerRadius: 0,
    fluteLength: 20,
  },
  heights: { clearanceHeight: 10, retractHeight: 2 },
  stock: { length: 125, width: 40.11, thickness: 10.1 },
  maxFeedRate: [3000, 3000, 1000],
  planner: { acceleration: [150, 150, 100], junctionDeviation: 0.01, arcTolerance: 0.002 },
  cutting: {
    spindleSpeed: 15598,
    feedRate: 761.4,
    plungeRate: 108.95,
    stepdown: 1.8987,
    stepover: 0.5598,
    adaptive: {
      slotFeedRate: 435.8,
      slotPlungeRate: 108.95,
      slotStepdown: 0.29856,
      slotStepover: 2.2392,
      maxFeed: 3000,
    },
  },
  operation: { levels: clampLevels },
  strategy: { allowance: 0.2, direction: 'climb' },
}
