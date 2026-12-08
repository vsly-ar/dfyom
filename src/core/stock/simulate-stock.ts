/**
 * The truth swept from a plan's toolpaths (stock model SM-5, SM-6): the setups' toolpaths in
 * machining order (each in its face frame, from its WCS: the offline cut maps' numbers on ±z), a
 * snapshot at every operation boundary under a chained content key, then C4's as-cut stamps.
 * A plan with a side setup (±x, ±y) is swept into the tri-dexel (`TriDexel`, all three ray
 * families); one without is the Z family alone (SM-5's kernel and numbers). With a snapshot cache
 * a run resumes from the latest boundary it holds: an edit of the last operation re-sweeps only
 * that one.
 * Doc: docs/architecture/stock-model.md#snapshots-and-their-keys, #the-tri-dexel-sm-6
 *
 * Pure, headless.
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import { noSteps, type Steps } from '../workers/steps'
import type { Move, Vec3 } from '../toolpath/model'
import {
  SIMULATE_CELL,
  SIMULATE_CELL_MIN,
  SIMULATE_CELLS_MAX,
  toFace,
  type SimulateInput,
} from '../toolpath/simulate'
import { toolProfile, type ToolProfile } from '../toolpath/tool-profile'
import { frameWcs, fromWcs, setupWcs, wcsPlacement } from '../toolpath/wcs'
import type { SetupTilt, SimulateSetup } from '../toolpath/simulate'
import { baseKey, chainKey, toolpathContent, type ContentHash } from './keys'
import type { Direction } from '../geometry/face'
import { faceSetupFrame, type SetupFrame, type SnapshotKey, type StockBox } from './query'
import { TriDexel, type Families, type TriDexelSnapshot } from './tri-dexel'
import type { ZStamp } from './z-dexel'

/** Feed moves between two progress steps (as `simulateHeightmap`: one step well under 50 ms). */
const MOVES_PER_STEP = 2000

/** Default budget of a snapshot cache (bytes): the compute worker's stock model share. */
export const SNAPSHOT_CACHE_BYTES = 64 * 1024 * 1024

/**
 * Snapshots by key, the least recently used out first once their bytes pass the budget. In
 * memory only (never persisted). Equal keys hold equal material.
 */
export class SnapshotCache {
  private readonly map = new Map<SnapshotKey, TriDexelSnapshot>()
  private held = 0

  constructor(readonly budget = SNAPSHOT_CACHE_BYTES) {}

  get(key: SnapshotKey): TriDexelSnapshot | undefined {
    const s = this.map.get(key)
    if (s !== undefined) {
      this.map.delete(key)
      this.map.set(key, s)
    }
    return s
  }

  put(s: TriDexelSnapshot): void {
    if (s.key === undefined || s.bytes > this.budget) return
    const old = this.map.get(s.key)
    if (old !== undefined) {
      this.held -= old.bytes
      this.map.delete(s.key)
    }
    this.map.set(s.key, s)
    this.held += s.bytes
    while (this.held > this.budget) {
      const [k, v] = this.map.entries().next().value!
      this.map.delete(k)
      this.held -= v.bytes
    }
  }

  /** Bytes held. */
  get bytes(): number {
    return this.held
  }

  get size(): number {
    return this.map.size
  }

  clear(): void {
    this.map.clear()
    this.held = 0
  }
}

export interface StockSimulation {
  /** The truth after every toolpath and the stamps; its `key` the last of `keys`. */
  readonly model: TriDexel
  /**
   * The chained keys: [0] the uncut stock, then one per toolpath (or setup without one) in
   * machining order, then (with stamps) one after the stamps.
   */
  readonly keys: readonly SnapshotKey[]
  /** Steps of the chain taken from the cache instead of swept. */
  readonly resumed: number
  /** Some setup is a side setup (±x, ±y): the model holds all three families (SM-6). */
  readonly sides: boolean
}

export interface SimulateStockOptions {
  readonly stamps?: readonly ZStamp[]
  readonly cache?: SnapshotCache
  readonly steps?: Steps
  /**
   * The ray families (default `auto`: all three when a setup is a side setup, else Z alone, so a
   * top-and-bottom plan keeps SM-5's cost and numbers).
   */
  readonly families?: Families | 'auto'
}

/** One toolpath to sweep in its setup's face frame, or a setup that only lays its face. */
interface Unit {
  readonly side: Direction
  /** SM-10c: a tilted setup's WCS in the stock frame (its moves swept there as they are). */
  readonly frame?: SetupFrame
  readonly label: string
  /** `simulateHeightmap`'s owner: 1-based over every setup's toolpaths in input order. */
  readonly owner: number
  readonly moves: () => readonly (readonly Move[])[]
  readonly profile: ToolProfile | undefined
}

/**
 * The plan's toolpaths swept into the truth at `input.cell` (face frames), snapshot keys chained
 * per toolpath; `opts.stamps` lowered in last. One step per toolpath and per `MOVES_PER_STEP`
 * moves, as `simulateHeightmap`.
 */
export function simulateStock(
  input: SimulateInput,
  opts: SimulateStockOptions = {},
): AppResult<StockSimulation> {
  const steps = opts.steps ?? noSteps
  const cell = input.cell ?? SIMULATE_CELL
  if (!(cell >= SIMULATE_CELL_MIN))
    return fail('input.malformed', `cell ${cell} mm is below ${SIMULATE_CELL_MIN} mm`, {
      where: 'simulateStock',
      issues: [{ path: ['cell'], rule: 'tooSmall', message: `at least ${SIMULATE_CELL_MIN} mm` }],
    })
  const stock = input.stock
  // SM-10c: a tilted setup is swept into every family, as a side setup
  const sides = input.setups.some(
    (s) => s.tilt !== undefined || (s.direction !== '+z' && s.direction !== '-z'),
  )
  const want = opts.families ?? 'auto'
  const families: Families = want === 'auto' ? (sides ? 'xyz' : 'z') : want
  const model = new TriDexel(stock, cell, { families })
  const rays = model.z.nu * model.z.nv
  if (rays > SIMULATE_CELLS_MAX)
    return fail('input.malformed', `the stock model would have ${rays} rays`, {
      where: 'simulateStock',
      issues: [
        {
          path: ['cell'],
          rule: 'tooLarge',
          message: `more than ${SIMULATE_CELLS_MAX} rays at ${cell} mm`,
          params: { limit: SIMULATE_CELLS_MAX, actual: rays },
        },
      ],
    })
  // the chain: the uncut stock, then per toolpath (a setup that cuts nothing still lays its map)
  const keys: SnapshotKey[] = [baseKey(stock, cell, families === 'z' ? 'face' : 'face+xyz')]
  const units: Unit[] = []
  let done = 0
  for (const s of input.setups) {
    const side = s.direction
    const tilted = s.tilt === undefined ? undefined : tiltedFrame(s.tilt, s, stock)
    if (families === 'z' && (tilted !== undefined || (side !== '+z' && side !== '-z'))) {
      done += s.toolpaths.length
      continue
    }
    const wcs = tilted === undefined ? setupWcs(side, s.rotation, stock, s.zero) : undefined
    // the setup's frame enters every key after it (a re-zeroed setup moves its cut); a tilted
    // setup's by its twelve numbers (SM-10c)
    const frame = (h: ContentHash) => {
      const out = h
        .string(side)
        .number(s.rotation)
        .number(s.zero?.[0] ?? 0)
        .number(s.zero?.[1] ?? 0)
      if (tilted === undefined) return out
      out.string('tilt')
      for (const v of [tilted.origin, tilted.u, tilted.v, tilted.n])
        out.number(v[0]).number(v[1]).number(v[2])
      return out
    }
    const at = tilted === undefined ? {} : { frame: tilted }
    if (s.toolpaths.length === 0) {
      keys.push(chainKey(keys.at(-1)!, (h) => frame(h.string('setup'))))
      units.push({ side, ...at, label: '', owner: 0, moves: () => [], profile: undefined })
      continue
    }
    for (const { tool, toolpath } of s.toolpaths) {
      keys.push(chainKey(keys.at(-1)!, (h) => toolpathContent(frame(h), tool, toolpath)))
      units.push({
        side,
        ...at,
        label: `Simulating ${tilted === undefined ? side : 'tilted'}: ${toolpath.planOperationId}`,
        owner: Math.min(done + 1, 0xffff),
        moves: () =>
          toolpath.passes.map((p) =>
            wcs === undefined ? p.moves : toFace(p.moves, (q) => fromWcs(q, wcs)),
          ),
        profile: toolProfile(tool),
      })
      done++
    }
  }
  const stamps = opts.stamps ?? []
  const stampKey =
    stamps.length === 0
      ? undefined
      : chainKey(keys.at(-1)!, (h) => h.string('asCut').string(JSON.stringify(stamps)))
  const allKeys = stampKey === undefined ? keys : [...keys, stampKey]
  // resume from the latest boundary the cache holds
  let from = 0
  const cache = opts.cache
  if (cache !== undefined) {
    const last = stampKey === undefined ? undefined : cache.get(stampKey)
    if (last !== undefined) {
      model.restore(last)
      return Ok({ model, keys: allKeys, resumed: units.length + 1, sides })
    }
    for (let k = units.length; k > 0; k--) {
      const s = cache.get(keys[k]!)
      if (s !== undefined) {
        model.restore(s)
        from = k
        break
      }
    }
  }
  model.key = keys[from]!
  const total = units.length
  for (let u = from; u < total; u++) {
    const unit = units[u]!
    const tilted = unit.frame
    if (tilted === undefined) model.use(unit.side)
    if (unit.profile !== undefined) {
      const frame = tilted ?? faceSetupFrame(unit.side, stock)
      if (tilted === undefined) model.grid(unit.side)!.owner = unit.owner
      const step = steps.step({ done: u, total, label: unit.label })
      if (step.isErr()) return step
      let at: Vec3 | undefined
      let count = 0
      for (const moves of unit.moves())
        for (let k = 0; k < moves.length; k += MOVES_PER_STEP) {
          if (count > 0) {
            const more = steps.step({ done: u, total, label: unit.label })
            if (more.isErr()) return more
          }
          const chunk = moves.slice(k, k + MOVES_PER_STEP)
          // SM-10a's deferred transfer: a tilted toolpath is walked into the families once
          const swept =
            tilted === undefined
              ? model.sweep(frame, unit.profile, at, chunk)
              : model.sweepFrame(frame, unit.profile, at, chunk, { defer: true })
          if (swept.isErr()) return swept
          at = swept.unwrap()
          count += MOVES_PER_STEP
        }
    }
    model.key = keys[u + 1]!
    cache?.put(model.snapshot())
  }
  // a tilted sweep deferred into the families (readers of `z`, `x`, `y` read them directly)
  model.flush()
  if (stampKey !== undefined) {
    for (const st of stamps) {
      model.use(st.direction)
      model.stamp(st)
    }
    model.key = stampKey
    cache?.put(model.snapshot())
  }
  return Ok({ model, keys: allKeys, resumed: from, sides })
}

/**
 * SM-10c: a tilted setup's WCS in the stock frame: its frame (part frame) turned and zeroed as
 * the setup's (`frameWcs`, `wcsPlacement`), lifted by the thickness (the stock frame's bottom).
 */
export function tiltedFrame(
  tilt: SetupTilt,
  s: Pick<SimulateSetup, 'rotation' | 'zero'>,
  stock: StockBox,
): SetupFrame {
  const f = wcsPlacement(tilt.frame, frameWcs(tilt.size, s.rotation, s.zero))
  return {
    origin: [f.origin[0], f.origin[1], f.origin[2] + stock.thickness],
    u: f.u,
    v: f.v,
    n: f.n,
  }
}
