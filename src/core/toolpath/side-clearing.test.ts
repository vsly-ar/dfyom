/**
 * SE-c: what the side passes cannot cut whole is cut by the rings as before, whole
 * (docs/plans/proposal-side-entry.md#se-c-implementation-notes).
 */
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { Region } from '../geometry/2d/model'
import { rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { Toolpath } from './model'
import { generateRegionPocket, type RegionPocketInput, type SideClearing } from './region-pocket'
import { afterSide, generateSideClearing } from './side-clearing'
import { clampInput } from './testing/clamp-slope'

const port = nodeRegion2d()
const R = clampInput.tool.diameter / 2
const Z = -1.8

const join = (...rs: Region[]): Region =>
  rs.reduce((a, b) => expectOk(port.union(a, b)), { pieces: [] })
const box = (x: number, y: number, w: number, h: number): Region => ({
  pieces: [{ outer: rect(x, y, w, h), holes: [] }],
})

function run(region: Region, side: Partial<SideClearing> = {}) {
  const { planOperationId, tool, heights, stock, cutting, maxFeedRate, planner } = clampInput
  const input: RegionPocketInput = {
    planOperationId,
    tool,
    heights,
    stock,
    cutting,
    ...(maxFeedRate === undefined ? {} : { maxFeedRate }),
    ...(planner === undefined ? {} : { planner }),
    operation: { region, onZ: 0, depth: -Z, roughing: true },
    strategy: {
      entry: 'helix',
      helixDiameter: 5,
      rampAngle: 3,
      finishAllowance: 0.2,
      finishStepdown: 1.8,
      direction: 'climb',
      cornerRadius: 0,
      clearing: 'adaptive',
    },
  }
  const made = expectOk(
    generateSideClearing(
      { ...input, operation: { ...input.operation, side: { region, ...side } } },
      { region, ...side },
      port,
    ),
  )
  const parts = made.toolpaths
  const rings = expectOk(generateRegionPocket(input, port))
  // the walls pass that follows both; after the side passes only where they leave material
  const { roughing: _, ...whole } = input.operation
  const { clearing: _c, ...offset } = input.strategy
  const wallsInput: RegionPocketInput = {
    ...input,
    operation: { ...whole, restAfter: { cleared: region, floorDepth: -Z } },
    strategy: offset,
  }
  const walls = expectOk(generateRegionPocket(wallsInput, port))
  const after = expectOk(
    afterSide(
      { ...wallsInput, operation: { ...wallsInput.operation, afterSide: true } },
      made.keep,
      port,
    ),
  )
  const trimmed = expectOk(generateRegionPocket(after, port))
  return { parts, rings, walls, trimmed, keep: made.keep }
}

/** Length of a toolpath's cutting moves (mm). */
const cutLength = (tp: Toolpath): number => {
  let at: readonly number[] | undefined
  let sum = 0
  for (const m of tp.passes.flatMap((p) => p.moves)) {
    if (m.kind === 'drill') continue
    if (at !== undefined && m.role === 'cut') sum += Math.hypot(m.to[0] - at[0]!, m.to[1] - at[1]!)
    at = m.to
  }
  return sum
}

const CELL = 0.2
/** The cells of `floorCut`: x −20 to 120, y 0 (the stock's edge) to 40 mm. */
const GRID = { x: -20, nx: 700, ny: 200 }

/** The toolpaths' level cuts as cells (0.2 mm) at the floor. */
function floorCut(tps: readonly Toolpath[]): Uint8Array {
  const out = new Uint8Array(GRID.nx * GRID.ny)
  const c = CELL
  const i0 = GRID.x / c
  for (const tp of tps) {
    let at: readonly number[] | undefined
    for (const m of tp.passes.flatMap((p) => p.moves)) {
      if (m.kind === 'drill') continue
      if (at !== undefined && m.kind !== 'rapid' && at[2]! <= Z + 1e-6 && m.to[2] <= Z + 1e-6) {
        const [a, b] = [at, m.to]
        const arc = m.kind === 'arc' ? m : undefined
        const r = arc === undefined ? 0 : Math.hypot(a[0]! - arc.center[0], a[1]! - arc.center[1])
        const a0 = arc === undefined ? 0 : Math.atan2(a[1]! - arc.center[1], a[0]! - arc.center[0])
        let turn = 0
        if (arc !== undefined) {
          turn = Math.atan2(b[1] - arc.center[1], b[0] - arc.center[0]) - a0
          if (arc.cw && turn > 1e-9) turn -= 2 * Math.PI
          if (!arc.cw && turn < -1e-9) turn += 2 * Math.PI
        }
        const n = Math.max(
          1,
          Math.ceil(
            (arc === undefined ? Math.hypot(b[0] - a[0]!, b[1] - a[1]!) : Math.abs(turn) * r) / 0.1,
          ),
        )
        for (let k = 0; k <= n; k++) {
          const t = k / n
          const x =
            arc === undefined
              ? a[0]! + (b[0] - a[0]!) * t
              : arc.center[0] + r * Math.cos(a0 + turn * t)
          const y =
            arc === undefined
              ? a[1]! + (b[1] - a[1]!) * t
              : arc.center[1] + r * Math.sin(a0 + turn * t)
          if (x - R < GRID.x || x + R > GRID.x + GRID.nx * c || y + R > GRID.ny * c)
            throw new Error(`a cut outside the grid: ${x}, ${y}`)
          for (let j = Math.max(0, Math.floor((y - R) / c)); j <= (y + R) / c; j++) {
            const room = R * R - ((j + 0.5) * c - y) ** 2
            for (let i = Math.floor((x - R) / c); i <= (x + R) / c; i++)
              if (((i + 0.5) * c - x) ** 2 <= room) out[j * GRID.nx + i - i0] = 1
          }
        }
      }
      at = m.to
    }
  }
  return out
}

/** The area (mm²) that `old` cuts and `now` does not. */
const missing = (now: Uint8Array, old: Uint8Array) =>
  old.reduce((n, cut, k) => n + (cut === 1 && now[k] === 0 ? 1 : 0), 0) * CELL * CELL

const ramped = (tps: readonly Toolpath[]) =>
  tps
    .flatMap((t) => t.passes)
    .filter((p) => p.moves.some((m) => m.kind !== 'drill' && m.role === 'ramp'))

describe('generateSideClearing (SE-c)', () => {
  it('a strip open along the edge: side passes alone, no ramp', () => {
    const { parts } = run(box(20, -3.4, 60, 10.4))
    expect(parts).toHaveLength(1)
    expect(ramped(parts)).toEqual([])
  })

  it('the walls ring after them cuts the walls, not the open side the passes cut', () => {
    // closed at both ends and along the back: the ring's back and ends, not its 53 mm in front
    const { parts, rings, walls, trimmed, keep } = run(box(20, -3.4, 60, 10.4))
    expect(keep).toBeDefined()
    expect(cutLength(walls)).toBeGreaterThan(110)
    expect(cutLength(trimmed)).toBeLessThan(0.65 * cutLength(walls))
    expect(cutLength(trimmed)).toBeGreaterThan(53)
    expect(missing(floorCut([...parts, trimmed]), floorCut([rings, walls]))).toBe(0)
  })

  it('a mouth the tool would slot: the rings cut the piece whole, from above', () => {
    // 8.5 wide at the edge: room for the tool and its allowances (no neck), yet a slot; a strip behind
    const r = join(box(40, -3.4, 8.5, 13.4), box(25, 6, 40, 9))
    const { parts, rings } = run(r)
    expect(missing(floorCut(parts), floorCut([rings]))).toBe(0)
    expect(ramped(parts).length).toBeGreaterThan(0)
  })

  it('a neck the tool fits only without the allowances: not left to the walls pass', () => {
    // a strip along the edge, an arm 6.3 wide off it: wider than the tool, narrower than it with
    // the walls' allowance on both sides
    const r = join(box(20, -3.4, 60, 10.4), box(45, 6, 6.3, 12))
    const { parts, rings } = run(r)
    expect(missing(floorCut(parts), floorCut([rings]))).toBe(0)
  })

  it('a wide piece stays adaptive; the narrow one beside it is cut from the side', () => {
    // the wide one at the stock's corner: side passes could cut it too
    const r = join(box(-3.4, -3.4, 22, 20), box(60, -3.4, 40, 9.4))
    const { parts, rings, walls, trimmed, keep } = run(r)
    expect(parts).toHaveLength(2)
    // the rings cut a piece: anything may stand anywhere, the walls ring is whole
    expect(keep).toBeUndefined()
    expect(trimmed).toEqual(walls)
    // the side passes first, then the wide piece from above
    expect(ramped(parts.slice(0, 1))).toEqual([])
    expect(ramped(parts.slice(1)).length).toBeGreaterThan(0)
    // the closed corners are the walls pass's
    expect(missing(floorCut([...parts, walls]), floorCut([rings, walls]))).toBe(0)
  }, 60_000)

  it('without a walls pass after it, corners rounder than the rings leave them are the rings’', () => {
    const r = box(20, -3.4, 60, 10.4)
    const { parts, rings } = run(r, { last: true })
    expect(missing(floorCut(parts), floorCut([rings]))).toBe(0)
    expect(ramped(parts).length).toBeGreaterThan(0)
  })
})
