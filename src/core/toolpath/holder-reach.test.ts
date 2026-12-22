// DF1163: in a trusted setup side passes keep the stated holder off the workholding, not the 50 mm
// of an unknown one, and by the collision check's own envelope: what they let through it passes.
// Spec: docs/plans/proposal-side-entry.md#the-stated-holder-df1163
import { describe, expect, it } from 'vitest'
import { None, Some } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import type { Loop, Region } from '../geometry/2d/model'
import { rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { PlanOperationInput } from '../plan/inputs'
import { checkWorkholding } from '../plan/workholding/check'
import { toolEnvelope } from '../plan/workholding/envelope'
import { withHolder } from './generate'
import { holderReach, type KeepOut } from './keep-out'
import { generateSidePasses, HOLDER_REACH, type SidePassInput } from './side-passes'
import { clampInput } from './testing/clamp-slope'

const port = nodeRegion2d()
const region = (outer: Loop): Region => ({ pieces: [{ outer, holes: [] }] })

const MARGIN = 1
const STICKOUT = 20
const SIZES = { nutDiameter: 19, nutLength: 17, bodyDiameter: 65 }
const tool = { ...clampInput.tool, diameter: 6.22 }
const holder = toolEnvelope(tool, STICKOUT, SIZES).map(({ radius, zFrom }) => ({ radius, zFrom }))

type Box = readonly [x: number, y: number, w: number, h: number]
const zoneOf = ([x, y, w, h]: Box, zMax: number) => ({
  itemId: 'clamp',
  zMax,
  footprint: {
    kind: 'polygon' as const,
    points: [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ] as [number, number][],
  },
})
const keepOutOf = (box: Box, zMax: number): KeepOut => ({
  zones: [zoneOf(box, zMax)],
  margin: MARGIN,
  holder,
})

describe('how far the holder reaches (DF1163)', () => {
  const reach = (zMax: number, deepest: number) =>
    holderReach(keepOutOf([0, 0, 10, 10], zMax), deepest)

  it('each part counts from its own height over the tip, with the margin over the item', () => {
    // the tip at -4: the nut from 16 on, the body from 33 on
    expect(reach(10, -4)).toBeCloseTo(3.11, 0)
    expect(reach(14.9, -4)).toBeLessThan(4)
    expect(reach(15.1, -4)).toBeCloseTo(9.5, 0)
    expect(reach(31.9, -4)).toBeLessThan(10)
    expect(reach(32.1, -4)).toBeGreaterThan(32.5)
    // deeper: the same item meets the body
    expect(reach(31.9, -5)).toBeGreaterThan(32.5)
  })

  it('no stated holder: 50 mm as before', () => {
    const { holder: _, ...unknown } = keepOutOf([0, 0, 10, 10], 5)
    expect(holderReach(unknown, -4)).toBe(HOLDER_REACH)
  })

  it('told of only in a trusted setup, as the check has it', () => {
    const q = (canonical: number) => ({ canonical })
    const machine = {
      holder: Some({
        nutDiameter: q(SIZES.nutDiameter),
        nutLength: q(SIZES.nutLength),
        bodyDiameter: q(SIZES.bodyDiameter),
        preset: None,
      }),
    }
    const { holder: _, ...keepOut } = keepOutOf([0, 0, 10, 10], 5)
    const input = {
      tool: { diameter: q(tool.diameter), shankDiameter: None, holder: None },
      machine: Some(machine),
      stickout: STICKOUT,
      keepOut,
    } as unknown as PlanOperationInput
    expect(withHolder(input, false)).toBe(input)
    expect(withHolder(input, true).keepOut).toEqual({ ...keepOut, holder })
    const none = { ...input, machine: None } as unknown as PlanOperationInput
    expect(withHolder(none, true)).toBe(none)
  })
})

describe('side passes beside a clamp, the holder stated (DF1163)', () => {
  /** Three steps of a slope open at both ends and to the stock's left; the export's own check. */
  const run = (box: Box, zMax: number, reach: number | undefined) => {
    const [x, y, w, h] = box
    const input: SidePassInput = {
      ...clampInput,
      tool,
      trustSetup: true,
      stock: { length: 160, width: 40, thickness: 10 },
      heights: { retractHeight: 1, clearanceHeight: 60 },
      cutting: { ...clampInput.cutting, stepdown: 1.5, stepover: 0.6 },
      operation: {
        levels: [0, 1, 2].map((i) => ({
          z: -1.4 * (i + 1),
          top: -1.4 * i,
          region: region(rect(-9, -9, 15 - 1.4 * i, 58)),
        })),
        blocked: region(rect(x - MARGIN, y - MARGIN, w + 2 * MARGIN, h + 2 * MARGIN)),
        ...(reach === undefined ? {} : { reach }),
      },
      strategy: { allowance: 0.2, direction: 'climb' },
    }
    const { toolpath } = expectOk(generateSidePasses(input, port))
    const { collisions } = checkWorkholding({
      operations: [
        {
          planOperationId: 'a',
          tool: { diameter: tool.diameter, stickout: STICKOUT, holder: SIZES },
          moves: toolpath.passes.flatMap((p) => p.moves),
        },
      ],
      prisms: [{ ...zoneOf(box, zMax), zMin: -10 }] as never,
      margin: MARGIN,
      clearanceZ: 60,
    })
    return { hits: collisions.map((c) => c.part), seconds: toolpath.stats.estimatedSeconds }
  }
  const own = (box: Box, zMax: number) => holderReach(keepOutOf(box, zMax), -4.2)

  it('a tall clamp: a reach without the body is refused by the export, the links keep it off', () => {
    const box: Box = [-46.25, -20, 10, 80]
    expect(run(box, 40, SIZES.nutDiameter / 2).hits).toEqual(['body'])
    const mine = run(box, 40, own(box, 40))
    const unknown = run(box, 40, undefined)
    expect(mine.hits).toEqual([])
    expect(unknown.hits).toEqual([])
    expect(mine.seconds).toBeLessThan(0.7 * unknown.seconds)
  }, 60_000)

  it('the way down beside the stock does not take the body over a clamp in front', () => {
    // the passes themselves clear it, 1 mm farther out the body does not
    const box: Box = [-20, -47, 60, 10]
    expect(run(box, 40, own(box, 40)).hits).toEqual([])
    expect(run(box, 40, undefined).hits).toEqual([])
  }, 60_000)

  it('a clamp the body stays over: only the nut counts, as if it were far away', () => {
    const near: Box = [-30, -20, 10, 80]
    const far: Box = [-200, -20, 10, 80]
    const r = run(near, 30, own(near, 30))
    expect(r.hits).toEqual([])
    expect(r.seconds).toBeCloseTo(run(far, 30, undefined).seconds, 6)
  }, 60_000)
})
