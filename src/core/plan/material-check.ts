/**
 * The material check of one setup (hardening DF224, by move role since DF225 T1): its program's
 * moves over the in-process stock, which starts from the earlier setups of the same face (tiles
 * of the same group included: what tile 1 cut is not material for tile 2), each put back from its
 * WCS into this setup's. The earlier setups of the opposite face (an axis setup's flip) leave air
 * below its columns (`FieldBelow`): a column cut down to it holds no material, as a top pocket
 * that meets the bottom one (the generator's DF61 band plans the same). Setups of the side faces
 * do not lower it. The export runs it (`checkingSetupMaterial`, errors
 * `plan.travel.collision` and `plan.check`, warning `plan.travel.engagement`); Plan shows the same
 * result as setup findings once every toolpath it needs is current (`currentSetupMaterial`,
 * `materialFindings`). Doc: docs/modes/safe-links.md#material-check-df224
 */
import { ctx, Ok, type AppResult } from '../../shared/result'
import type { Services } from '../commands/context'
import { recutUnits } from '../design/already-cut'
import { unitOfOperation } from '../design/disabled'
import { localStock, oppositeDirection } from '../geometry/face'
import { chainBounds, type Region } from '../geometry/2d/model'
import { regionContains } from '../geometry/2d/measure'
import type { Region2dPort } from '../geometry/2d/port'
import { keepUnlessTrapped } from '../geometry/2d/traps'
import { frameMap, REWORK_MARGIN } from '../geometry/through-depth'
import type { RawOff } from '../library/stock'
import type { ProjectDoc } from '../project/document'
import { ensureToolpath, planUpstream } from '../toolpath/generate'
import { toolpathTool } from '../toolpath/inputs'
import {
  ENGAGEMENT_VOLUME,
  type FieldBelow,
  type FieldClaim,
  materialCheck,
  TRAVEL_MARGIN,
  type MaterialCheck,
  type MaterialEngagement,
  type MaterialHit,
} from '../toolpath/material-check'
import type { Move, Toolpath, Vec2 } from '../toolpath/model'
import type { ToolpathCache } from '../toolpath/cache'
import type { SetupLinks } from '../toolpath/links'
import type { TravelSeed } from '../toolpath/travel'
import { STOCK_CELL } from '../toolpath/stock-heights'
import { fromWcs, toWcs, zeroZ, type SetupWcs } from '../toolpath/wcs'
import { resolveSetupFrame } from '../toolpath/setup-frame'
import { simulateTilt } from '../toolpath/simulate'
import { tiltGround, type TiltTruth } from '../toolpath/tilt'
import { finish, type Stepped } from '../workers/steps'
import { tiltTruth } from './tilt-truth'
import { milledOperations, stockSizeOf } from './aids'
import { asCutStamps, type AsCutClaim } from './in-process-stock'
import { STEPS_MESSAGE, stepsParams, type ChamferSteps } from './chamfer-steps'
import type { PlanWarning } from './checks'
import { planOperationInputs, setupTilt, type PlanOperationInput } from './inputs'
import { keptAnswers } from './kept-by-content'
import { laterEdges } from './later-edges'
import {
  checkingSetup,
  fieldOf,
  operationsOf,
  type MaterialOperationData,
  type MaterialRequest,
} from './material-run'
import type { LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import { recutBevel } from './recut-bevel'
import { grooveBefore, recutGroove } from './recut-groove'
import { slopeMarginFix, type SlopeMarginFix } from './slope-margin-fix'
import { setupDirection } from './setups'
import { setupFloors, standingFinding } from './standing-material'
import { unevenFace } from './z-reference'
import { SHANK_WIDER } from './workholding/envelope'

type Frame = PlanOperationInput['setup']

/** DF1331: how much higher the raw face of setup `id` may stand; undefined on a flat stock. */
function rawOf(plan: LoadedPlan, id: string): RawOff | undefined {
  const setup = plan.setups.find((s) => s.id === id)
  return setup === undefined ? undefined : unevenFace(plan, setup)
}

/** A setup's face, and its tilt. */
type Place = { readonly direction: Frame['direction']; readonly tilt?: Frame['tilt'] | undefined }

/** An earlier setup's toolpath, in its own WCS. */
export interface Before {
  readonly input: PlanOperationInput
  readonly toolpath: Toolpath
}

/**
 * The setup's approach (SM-10c): its user plane, else its face. Setups of one approach share a
 * stock frame (up to their WCS), so one's cut carries into another's field.
 */
const approachOf = (s: Place): string => s.tilt?.plane.id ?? s.direction

/** An earlier setup of the opposite face of an axis setup (its flip): it cut up from below. */
const opposes = (first: Place, earlier: Place): boolean =>
  first.tilt === undefined &&
  earlier.tilt === undefined &&
  earlier.direction === oppositeDirection(first.direction)

/**
 * An earlier setup's operation the setup `first` reads: one of its approach or the opposite face
 * (the air it left below), or (SM-10h) any when `first` is tilted (the truth after every earlier
 * setup is its field's top).
 */
export const readsEarlier = (first: Place, earlier: Place): boolean =>
  first.tilt !== undefined || approachOf(earlier) === approachOf(first) || opposes(first, earlier)

/**
 * The earlier setups the holder check reads (`holderStockCheck`): of `first`'s approach, or every
 * one for a tilted setup (SM-10h), not the opposite face's (its grid is the face's own).
 */
export const holderBefore = (
  first: Frame | undefined,
  before: readonly Before[] | undefined,
): readonly Before[] =>
  first === undefined ? [] : (before ?? []).filter((b) => !opposes(first, b.input.setup))

/**
 * SM-10h: the truth after the earlier setups (`before`, every approach) in a tilted setup's frame;
 * undefined for an axis setup or without earlier setups.
 */
function truthOf(plan: LoadedPlan, first: Frame, before: readonly Before[]): TiltTruth | undefined {
  return first.tilt === undefined ? undefined : tiltTruth(first, stockSizeOf(plan), before)
}

/** The setup's WCS turn, from its resolved frame (SM-10r). */
function wcsOf(plan: LoadedPlan, s: Frame): SetupWcs {
  const t = s.tilt
  const frame = resolveSetupFrame(
    {
      direction: s.direction,
      rotation: s.rotation,
      zero: s.zero,
      ...(t === undefined ? {} : { tilt: simulateTilt(t) }),
    },
    stockSizeOf(plan),
  )
  return frame.turn ?? { rotation: 0, size: [0, 0] }
}

/** A toolpath from one setup's WCS into another's of the same face. */
function reframe(tp: Toolpath, from: SetupWcs, to: SetupWcs): Toolpath {
  const p = (q: Vec2): Vec2 => toWcs(fromWcs(q, from), to)
  const move = (m: Move): Move => {
    switch (m.kind) {
      case 'drill':
        return { ...m, at: p(m.at) }
      case 'arc': {
        const [x, y] = p([m.to[0], m.to[1]])
        // a mirror never happens between setups of one face: turns keep the arc's sense
        return { ...m, to: [x, y, m.to[2]], center: p(m.center) }
      }
      default: {
        const [x, y] = p([m.to[0], m.to[1]])
        return { ...m, to: [x, y, m.to[2]] }
      }
    }
  }
  return { ...tp, passes: tp.passes.map((x) => ({ ...x, moves: x.moves.map(move) })) }
}

const EMPTY: MaterialCheck = { hits: [], engagements: [], standing: [] }

/**
 * The earlier setups of the face opposite `first`'s (an axis setup), as its field's air from below
 * (`FieldBelow`): their X, Y mirrored into its WCS, their Z in their own face frame; undefined
 * without any.
 */
function belowOf(
  plan: LoadedPlan,
  first: Frame,
  before: readonly Before[],
): FieldBelow | undefined {
  const opposite = before.filter((b) => opposes(first, b.input.setup))
  if (opposite.length === 0) return undefined
  const size = stockSizeOf(plan)
  const here = wcsOf(plan, first)
  const mirror = frameMap(oppositeDirection(first.direction), first.direction, size)
  return {
    thickness: localStock(first.direction, size).thickness,
    cuts: opposite.map((b) => ({
      tool: toolpathTool(b.input.tool, b.input.toolSnapshotId),
      toolpath: flipped(b.toolpath, wcsOf(plan, b.input.setup), here, mirror),
    })),
  }
}

/**
 * A toolpath of the opposite face's setup (WCS `from`) with X, Y in this setup's WCS (`to`, over
 * the face map `mirror`) and Z in its own face frame (its work zero's Z added back).
 */
function flipped(
  tp: Toolpath,
  from: SetupWcs,
  to: SetupWcs,
  mirror: ReturnType<typeof frameMap>,
): Toolpath {
  const p = (q: Vec2): Vec2 => toWcs(mirror.at(fromWcs(q, from)), to)
  const z0 = zeroZ(from.zero)
  const move = (m: Move): Move => {
    switch (m.kind) {
      case 'drill':
        return {
          ...m,
          at: p(m.at),
          top: m.top + z0,
          bottom: m.bottom + z0,
          retract: m.retract + z0,
        }
      case 'arc': {
        const [x, y] = p([m.to[0], m.to[1]])
        // the faces are mirrors: the arc's sense turns
        const cw = mirror.keepsSense ? m.cw : !m.cw
        return { ...m, to: [x, y, m.to[2] + z0], center: p(m.center), cw }
      }
      default: {
        const [x, y] = p([m.to[0], m.to[1]])
        return { ...m, to: [x, y, m.to[2] + z0] }
      }
    }
  }
  return { ...tp, passes: tp.passes.map((x) => ({ ...x, moves: x.moves.map(move) })) }
}

/** The earlier setups' toolpaths of `first`'s face, put into its WCS. */
function earlierOf(plan: LoadedPlan, first: Frame, before: readonly Before[]): TravelSeed[] {
  const here = wcsOf(plan, first)
  return before
    .filter((b) => approachOf(b.input.setup) === approachOf(first))
    .map((b) => ({
      tool: toolpathTool(b.input.tool, b.input.toolSnapshotId),
      toolpath: reframe(b.toolpath, wcsOf(plan, b.input.setup), here),
    }))
}

/**
 * Per input: an operation of a recut unit (DF135 C4) whose as-cut start the field does not hold.
 * With the claims (DF252) only a chamfer or Line cut for the difference, checked over its old cut
 * (`recutBevel`, DF1314; `recutGroove`, DF1315); one cut in full again counts on nothing and is like
 * a new one. Without them (no 2D port) every recut unit's operation (before DF252 always).
 */
function recutOps(
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  claims: SetupClaims | undefined,
  port: Region2dPort | undefined,
): boolean[] {
  const part = plan.dto.design.part
  const recut = recutUnits(part)
  const own = (input: PlanOperationInput) =>
    input.operations.some((o) => recut.has(unitOfOperation(part, o.id)))
  return all.map((input) => {
    if (recut.size === 0 || !own(input)) return false
    if (claims === undefined || port === undefined) return true
    if (input.kind === 'line') return grooveBefore(plan, input, port) !== undefined
    return input.kind === 'chamfer' && input.materials !== undefined
  })
}

// ── As-cut claims (DF252) ─────────────────────────────────────────────────────────────────

/** The plan's as-cut stamps, their identity and the claims made of them per setup frame. */
interface PlanStamps {
  readonly stamps: AsCutClaim[]
  readonly key: string
  readonly claims: Map<string, SetupClaims>
}

/** By the design copy (its object), then the stock and the plan's operations. */
const stampCache = new WeakMap<object, Map<string, PlanStamps>>()

function planStamps(plan: LoadedPlan, port: Region2dPort): PlanStamps {
  const part = plan.dto.design.part
  const id = JSON.stringify([
    plan.stock.length.canonical,
    plan.stock.width.canonical,
    plan.stock.thickness.canonical,
    plan.setups.map((s) => s.operations.map((o) => o.designOperationIds)),
  ])
  let byPlan = stampCache.get(part)
  if (byPlan === undefined) stampCache.set(part, (byPlan = new Map()))
  const hit = byPlan.get(id)
  if (hit !== undefined) return hit
  const into = byPlan
  // DF631: never stamps made through a 2D-library trap
  return keepUnlessTrapped(
    port,
    (): PlanStamps => {
      const stamps = asCutStamps(plan, port, true)
      return { stamps, key: stamps.length === 0 ? '' : JSON.stringify(stamps), claims: new Map() }
    },
    (got) => into.set(id, got),
  )
}

/** A setup's as-cut claims and their identity (the links' and the finding's cache keys). */
export interface SetupClaims {
  readonly claims: readonly FieldClaim[]
  readonly key: string
}

/**
 * The as-cut claims of the plan's recut units on a setup's face (DF252, `asCutStamps`: the
 * regions the removal model counts as cleared, each to its floor), as cells of the field's grid
 * in the setup's WCS: a cell only when it lies wholly inside the region (its centre in the region
 * eroded by half a cell's diagonal), down to the floor + `REWORK_MARGIN` (`claimField`).
 * Undefined without the 2D port (the claims are unknown).
 */
export function setupClaims(
  plan: LoadedPlan,
  frame: Frame,
  port: Region2dPort | undefined,
): SetupClaims | undefined {
  if (port === undefined) return undefined
  const cached = planStamps(plan, port)
  const at = JSON.stringify([approachOf(frame), frame.rotation, frame.zero ?? null])
  const hit = cached.claims.get(at)
  if (hit !== undefined) return hit
  return keepUnlessTrapped(
    port,
    () => frameClaims(plan, frame, port, cached),
    (made) => cached.claims.set(at, made),
  )
}

function frameClaims(
  plan: LoadedPlan,
  frame: Frame,
  port: Region2dPort,
  { stamps, key }: PlanStamps,
): SetupClaims {
  // a tilted setup has no as-cut claims (the stamps are of the axis faces)
  const own =
    frame.tilt === undefined ? stamps.filter((st) => st.direction === frame.direction) : []
  if (own.length === 0) return { claims: [], key: '' }
  const wcs = wcsOf(plan, frame)
  const face = localStock(frame.direction, stockSizeOf(plan))
  const c = STOCK_CELL
  const h = (c * Math.SQRT2) / 2
  const claims: FieldClaim[] = []
  for (const st of own) {
    let inside: (p: Vec2) => boolean
    let lo: Vec2 = [0, 0]
    let hi: Vec2 = [face.length, face.width]
    if (st.region === 'face') {
      inside = (p) => p[0] >= h && p[1] >= h && p[0] <= face.length - h && p[1] <= face.width - h
    } else {
      const eroded = port.offset(st.region, h)
      if (eroded.isErr()) continue
      const r: Region = eroded.unwrap()
      const b = regionBounds(r)
      if (b === undefined) continue
      ;[lo, hi] = b
      inside = (p) => regionContains(r, p)
    }
    const corners = [lo, [hi[0], lo[1]] as Vec2, hi, [lo[0], hi[1]] as Vec2].map((p) =>
      toWcs(p, wcs),
    )
    const i0 = Math.floor(Math.min(...corners.map((p) => p[0])) / c)
    const i1 = Math.floor(Math.max(...corners.map((p) => p[0])) / c)
    const j0 = Math.floor(Math.min(...corners.map((p) => p[1])) / c)
    const j1 = Math.floor(Math.max(...corners.map((p) => p[1])) / c)
    const cells: number[] = []
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++)
        if (inside(fromWcs([(i + 0.5) * c, (j + 0.5) * c], wcs))) cells.push(i, j)
    if (cells.length === 0) continue
    claims.push({
      on: st.on,
      floor: Math.max(-face.thickness, st.floor),
      margin: REWORK_MARGIN,
      cells: Int32Array.from(cells),
    })
  }
  return { claims, key: claims.length === 0 ? '' : `${frame.direction}|${key}` }
}

/** The box of a region's outer loops (face frame); undefined when empty. */
function regionBounds(r: Region): [Vec2, Vec2] | undefined {
  const lo: [number, number] = [Infinity, Infinity]
  const hi: [number, number] = [-Infinity, -Infinity]
  for (const p of r.pieces) {
    const b = chainBounds(p.outer.elements)
    if (b === undefined) continue
    lo[0] = Math.min(lo[0], b.min[0])
    lo[1] = Math.min(lo[1], b.min[1])
    hi[0] = Math.max(hi[0], b.max[0])
    hi[1] = Math.max(hi[1], b.max[1])
  }
  return lo[0] <= hi[0] && lo[1] <= hi[1] ? [lo, hi] : undefined
}

/**
 * What the travel pass of a setup needs beyond its own toolpaths (DF225 T2, `planLinks`): the
 * earlier setups of its face as the field's seed, the recut units' as-cut claims (DF252), and the
 * operations it leaves as generated.
 */
export interface SetupTravel {
  /** The earlier setups' toolpaths of the face, in this setup's WCS. */
  readonly seed: readonly TravelSeed[]
  /** The opposite face's earlier setups: the air they left below (`belowOf`), as the check. */
  readonly below?: FieldBelow
  /**
   * The input hashes of the seed's and `below`'s (the links cache key) and their toolpath objects
   * (as the cache hands them out).
   */
  readonly key: readonly string[]
  readonly sources: readonly Toolpath[]
  /**
   * The as-cut claims of the face (DF252, `setupClaims`): the field holds them, so the recut
   * operations are walked (but `unchecked` ones); absent without the 2D port.
   */
  readonly claims?: SetupClaims
  /**
   * Per input of the setup: a recut unit's operation, not walked: a chamfer or Line cut for the
   * difference, or any without the claims (no 2D port).
   */
  readonly unchecked: readonly boolean[]
  /**
   * SM-10h: a tilted setup's truth after every earlier setup (the field's top under the stock
   * box); absent for an axis setup or without earlier setups.
   */
  readonly truth?: TiltTruth
  /** DF1418: the stock is known from moves (`edgesKnown`): rapids are raised at the tool's edge too. */
  readonly rims?: true
}

function setupTravel(
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  before: readonly Before[] | undefined,
  port: Region2dPort | undefined,
): SetupTravel {
  const first = all[0]
  const same =
    first === undefined || before === undefined
      ? []
      : before.filter((b) => approachOf(b.input.setup) === approachOf(first.setup))
  const opposite =
    first === undefined || before === undefined
      ? []
      : before.filter((b) => opposes(first.setup, b.input.setup))
  const below = first === undefined ? undefined : belowOf(plan, first.setup, opposite)
  const claims = first === undefined ? undefined : setupClaims(plan, first.setup, port)
  const truth =
    first === undefined || before === undefined ? undefined : truthOf(plan, first.setup, before)
  const read = [...same, ...opposite]
  return {
    seed: first === undefined ? [] : earlierOf(plan, first.setup, same),
    ...(below === undefined ? {} : { below }),
    key: read.map((b) => b.input.inputHash),
    sources: read.map((b) => b.toolpath),
    ...(claims === undefined ? {} : { claims }),
    unchecked: recutOps(plan, all, claims, port),
    ...(first !== undefined && edgesKnown(plan, all, claims, port) ? { rims: true as const } : {}),
    ...(truth === undefined ? {} : { truth }),
  }
}

/**
 * The check over a setup's program. `all`: the setup's inputs in order; `paths` their final
 * toolpaths (links included) or undefined where not in the program (cut, before a resume, empty
 * in a tile): those only lower the field; `before`: the earlier setups' toolpaths in order.
 */
const checkSetup = (...args: Parameters<typeof checkingPlanSetup>): AppResult<MaterialCheck> =>
  finish(checkingPlanSetup(...args))

function* checkingPlanSetup(
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  paths: readonly (Toolpath | undefined)[],
  generated: readonly Toolpath[],
  before: readonly Before[],
  claims: SetupClaims | undefined,
  port: Region2dPort | undefined,
  measure = false,
): Stepped<AppResult<MaterialCheck>> {
  const first = all[0]
  if (first === undefined) return Ok(EMPTY)
  const checked = yield* checkingSetup(
    materialRequest(plan, all, paths, generated, before, claims, port, measure),
  )
  return checked.mapErr(ctx('checkSetup', { setupId: first.setup.id }))
}

/**
 * What the check over a setup's program reads, as plain data (`checkSetup`'s arguments; `all` is
 * not empty): its stock, the earlier setups' cuts, the claims, and its operations with their
 * designed floors. `travel`: the setup's travel inputs over the same `before`, when they are made
 * already (they hold the same toolpaths in this setup's WCS).
 */
export function materialRequest(
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  paths: readonly (Toolpath | undefined)[],
  generated: readonly Toolpath[],
  before: readonly Before[],
  claims: SetupClaims | undefined,
  port: Region2dPort | undefined,
  measure = false,
  travel?: Pick<SetupTravel, 'seed' | 'below'>,
): MaterialRequest {
  const first = all[0]!
  const earlier = travel?.seed ?? earlierOf(plan, first.setup, before)
  // DF252: a recut unit starts from its as-cut state, which the field holds as the claims (a
  // wrong claim then shows as material under its rapids); without the claims (no 2D port) it only
  // lowers the field; DF1314, DF1315: a chamfer or Line cut for the difference starts from its old
  // bevel or groove
  const recut = recutOps(plan, all, claims, port)
  const wcs = wcsOf(plan, first.setup)
  const olds = new Map(
    claims === undefined || port === undefined
      ? []
      : all.flatMap((input, i) => {
          const old =
            recut[i] === true
              ? (recutBevel(plan, input, wcs) ?? recutGroove(plan, input, wcs, port))
              : undefined
          return old === undefined ? [] : [[i, old] as const]
        }),
  )
  // DF1337: DF691's comparisons judge depth themselves
  const uncut = measure ? undefined : laterEdges(plan, all, wcs)
  // DF1115: the designed floors, with the program itself only (not DF691's comparisons)
  const floors = measure
    ? undefined
    : setupFloors(all, paths, generated, wcs, plan.dto.design.part, port)
  const ops = all.map((input, i): MaterialOperationData => {
    const path = paths[i]
    const old = olds.get(i)
    return {
      tool: toolpathTool(input.tool, input.toolSnapshotId),
      ...shankRadius(input.tool),
      toolpath: path ?? generated[i]!,
      ...(path === undefined
        ? { skip: true }
        : recut[i] === true && old === undefined
          ? { skip: true, runs: true as const }
          : {}),
      ...(old === undefined || old === 'unknown' ? {} : { before: old.sure }),
      ...(measure ? { measure: true } : {}),
      ...(!measure && input.kind === 'line' ? { meets: true as const } : {}),
      ...(uncut?.has(i) === true ? { uncut: uncut.get(i) } : {}),
      ...floors?.get(i),
    }
  })
  // SM-10c: a tilted setup's field covers its footprint, its top the tilted stock box; SM-10h: no
  // higher than the truth after every earlier setup
  const tilt = first.setup.tilt
  const face = tilt?.stock ?? localStock(first.setup.direction, stockSizeOf(plan))
  const zero = first.setup.zero ?? [0, 0]
  const below = travel === undefined ? belowOf(plan, first.setup, before) : travel.below
  const raw = rawOf(plan, first.setup.id)
  return {
    stock: first.setup.rotation % 180 !== 0 ? [face.width, face.length] : [face.length, face.width],
    origin: [-zero[0], -zero[1]],
    radius: Math.max(
      ...ops.map((o) => o.tool.diameter / 2),
      ...earlier.map((b) => b.tool.diameter / 2),
    ),
    entry: { clearance: first.setup.clearanceHeight, margin: first.setup.retractHeight },
    ...(tilt === undefined
      ? {}
      : {
          ground: tiltGround(
            tilt,
            first.setup.rotation,
            first.setup.zero,
            truthOf(plan, first.setup, before),
          ),
        }),
    ...(below === undefined ? {} : { below }),
    ...(raw === undefined ? {} : { raw }),
    earlier,
    // what the claims stand on: the setup's already-cut operations (and each other)
    ...(claims === undefined
      ? {}
      : {
          claims: {
            claims: claims.claims,
            support: all.flatMap((input, i) =>
              input.cut === true ? [{ tool: ops[i]!.tool, toolpath: generated[i]! }] : [],
            ),
          },
        }),
    ops,
    olds,
    ...(measure || !edgesKnown(plan, all, claims, port) || [...olds.values()].includes('unknown')
      ? {}
      : { rims: true }),
  }
}

const END_MILLS: ReadonlySet<string> = new Set(['flatEndMill', 'bullNoseEndMill', 'ballEndMill'])

/**
 * DF1436: the radius of an end mill's shank, for the check at its edge; an unknown shank is as wide
 * as the cutter. A wider one is the holder check's (`stockEnvelope`).
 */
function shankRadius(tool: PlanOperationInput['tool']): { shank?: number } {
  const D = tool.diameter.canonical
  const shank = tool.shankDiameter.mapOr(D, (s) => s.canonical)
  if (!END_MILLS.has(tool.type) || shank > D + SHANK_WIDER) return {}
  return { shank: Math.min(shank, D) / 2 }
}

/**
 * DF1388: whether moves tell a setup's stock, so that the tool's edge can be asked: not a tilted
 * stock's top, nor what other faces' setups took or a cut of an earlier run that is nowhere marked.
 */
function edgesKnown(
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  claims: SetupClaims | undefined,
  port: Region2dPort | undefined,
): boolean {
  const { setup } = all[0]!
  return (
    setup.tilt === undefined &&
    !cutsUnread(plan, setup) &&
    ((claims !== undefined && port !== undefined) ||
      !recutOps(plan, all, claims, port).includes(true))
  )
}

/**
 * The earlier setups' toolpaths of `all`'s face and the opposite one (every earlier setup for a
 * tilted setup, SM-10h: its truth), generated where stale, for the export's travel pass, check
 * and holder check (`holderBefore`); `missing`: the operations that cannot be generated (their cut
 * is unknown, DF1317).
 */
export async function earlierSetups(
  doc: ProjectDoc,
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  services: Pick<Services, 'workers'> & { readonly toolpaths: ToolpathCache },
  signal: AbortSignal,
  region2d?: Region2dPort,
): Promise<{ readonly before: readonly Before[]; readonly missing: readonly string[] }> {
  const first = all[0]
  const missing: string[] = []
  if (first === undefined) return { before: [], missing }
  const index = plan.setups.findIndex((s) => s.id === first.setup.id)
  const before: Before[] = []
  const upstream = planUpstream(doc, plan.dto.id, region2d)
  for (const s of plan.setups.slice(0, Math.max(0, index))) {
    const place = { direction: setupDirection(s), tilt: setupTilt(s, plan) }
    if (!readsEarlier(first.setup, place)) continue
    const inputsOf = (ids: string[]) => planOperationInputs(doc, plan.dto.id, ids, region2d)
    const ids = s.operations.map((o) => o.id)
    // one that fails fails the setup's list: each alone then
    const inputs = inputsOf(ids).unwrapOrElse(() =>
      ids.flatMap((id) =>
        inputsOf([id]).unwrapOrElse(() => {
          missing.push(id)
          return []
        }),
      ),
    )
    for (const input of inputs) {
      const tp = await ensureToolpath(
        services.toolpaths,
        services.workers,
        input,
        { signal, progress: () => undefined },
        region2d,
        upstream,
      )
      if (tp.isErr()) missing.push(input.planOperationId)
      else before.push({ input, toolpath: tp.unwrap().toolpath })
    }
  }
  return { before, missing }
}

/**
 * The export's travel inputs of a setup (`SetupTravel`) from `earlierSetups`: without them (one
 * cannot be generated) the field starts at the stock top, which only raises more.
 */
export function exportTravel(
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  before: readonly Before[] | undefined,
  port?: Region2dPort,
): SetupTravel {
  return setupTravel(plan, all, before, port)
}

/**
 * The export's check of a setup's program (see `checkSetup`), in pieces (`Stepped`), over `earlierSetups`. `before` absent
 * (DF691's comparisons, when one cannot be generated): nothing is compared.
 */
export function* checkingSetupMaterial(
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  paths: readonly (Toolpath | undefined)[],
  generated: readonly Toolpath[],
  before: readonly Before[] | undefined,
  port?: Region2dPort,
  /** DF691: with each operation's deepest cut (`MaterialCheck.deepest`). */
  measure = false,
): Stepped<AppResult<MaterialCheck>> {
  if (all.length === 0 || before === undefined) return Ok(EMPTY)
  const claims = setupClaims(plan, all[0]!.setup, port)
  return yield* checkingPlanSetup(plan, all, paths, generated, before, claims, port, measure)
}

// ── Plan findings ─────────────────────────────────────────────────────────────────────────

const CACHE_SIZE = 16
const cache = new Map<string, { paths: readonly Toolpath[]; check: AppResult<MaterialCheck> }>()

/**
 * The earlier setups' toolpaths of `setup`'s face and the opposite one from the toolpath cache;
 * undefined until every one is current.
 */
function currentBefore(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
): Before[] | undefined {
  const index = plan.setups.findIndex((s) => s.id === setup.id)
  const own = inputs.find((i) => i.setup.id === setup.id)?.setup
  const earlierIds = new Set(plan.setups.slice(0, Math.max(0, index)).map((s) => s.id))
  const before: Before[] = []
  for (const input of inputs) {
    if (!earlierIds.has(input.setup.id) || own === undefined || !readsEarlier(own, input.setup))
      continue
    const tp = toolpaths.get(input.inputHash)
    if (tp === undefined) return undefined
    before.push({ input, toolpath: tp })
  }
  return before
}

/**
 * Plan's travel inputs of a setup (`SetupTravel`, for `currentSetupLinks`): the earlier setups of
 * its face from the toolpath cache once every one is current, else none (the field starts at the
 * stock top, which only raises more; the material finding waits for them anyway).
 */
export function currentSetupTravel(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
  port?: Region2dPort,
): SetupTravel {
  const own = inputs.filter((i) => i.setup.id === setup.id)
  return setupTravel(plan, own, currentBefore(plan, inputs, toolpaths, setup) ?? [], port)
}

/**
 * The check of a setup for Plan's findings, from the toolpath cache and the setup's current
 * links (`currentSetupLinks`; undefined with full retraction); undefined until every toolpath of
 * the setup and of the earlier setups of its face is current. Cached by the toolpath objects (the
 * toolpath and links caches hand out one object per hash), like the links.
 */
export function currentSetupMaterial(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
  links: SetupLinks | undefined,
  port?: Region2dPort,
): AppResult<MaterialCheck> | undefined {
  const c = currentSetup(plan, inputs, toolpaths, setup, links, port)
  if (c === undefined) return undefined
  const kept = keptMaterial(c)
  if (kept !== undefined) return kept
  const check = checkSetup(plan, c.own, c.paths, c.generated, c.before, c.claims, port)
  keepMaterial(c, check)
  return check
}

/** The kept result of exactly `c` (its key and its toolpath objects), if there is one. */
export function keptMaterial(
  c: Pick<CurrentSetup, 'key' | 'objects'>,
): AppResult<MaterialCheck> | undefined {
  const hit = keptAnswers.on ? cache.get(c.key) : undefined
  if (hit === undefined || !hit.paths.every((t, i) => t === c.objects[i])) return undefined
  cache.delete(c.key)
  cache.set(c.key, hit)
  return hit.check
}

/** Keeps `check` for exactly `c`. */
export function keepMaterial(
  c: Pick<CurrentSetup, 'key' | 'objects'>,
  check: AppResult<MaterialCheck>,
): void {
  if (!keptAnswers.on) return
  cache.delete(c.key)
  cache.set(c.key, { paths: c.objects, check })
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
}

/** A setup's check inputs from the toolpath cache (`currentSetupMaterial`); undefined until current. */
export interface CurrentSetup {
  readonly own: readonly PlanOperationInput[]
  readonly generated: readonly Toolpath[]
  readonly paths: readonly (Toolpath | undefined)[]
  readonly before: readonly Before[]
  readonly claims: SetupClaims | undefined
  /** Their identity, and the objects a cached result was made of. */
  readonly key: string
  readonly objects: readonly Toolpath[]
}

export function currentSetup(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
  links: SetupLinks | undefined,
  port: Region2dPort | undefined,
): CurrentSetup | undefined {
  const own = inputs.filter((i) => i.setup.id === setup.id)
  if (own.length === 0 || own.length !== milledOperations(setup).length) return undefined
  const generated: Toolpath[] = []
  for (const i of own) {
    const tp = toolpaths.get(i.inputHash)
    if (tp === undefined) return undefined
    generated.push(tp)
  }
  const before = currentBefore(plan, inputs, toolpaths, setup)
  if (before === undefined) return undefined
  // as the export: cut operations and those empty in a tile are not in the program
  const paths = own.map((input, i) =>
    input.cut === true || (input.tileClip !== undefined && generated[i]!.passes.length === 0)
      ? undefined
      : (links?.toolpaths[i] ?? generated[i]!),
  )
  const objects = objectsOf(generated, paths, before)
  const claims = setupClaims(plan, own[0]!.setup, port)
  const key = JSON.stringify([
    setup.id,
    own.map((i) => (i.cut === true ? `${i.inputHash}:cut` : i.inputHash)),
    before.map((b) => b.input.inputHash),
    claims === undefined ? null : claims.key,
    // in no input hash: a tool's shank (DF1436), the stock's flatness (DF1331)
    own.map((i) => shankRadius(i.tool).shank ?? null),
    unevenFace(plan, setup) ?? null,
    // what a chamfer or Line cut for the difference is judged by: its run mark (DF1314, DF1315)
    own.some((i) => i.material !== undefined || i.materials !== undefined)
      ? (plan.dto.design.part.alreadyCutMarks ?? null)
      : null,
    // DF1337: what a later setup cuts, by its names
    [...laterEdges(plan, own, wcsOf(plan, own[0]!.setup))].map(([i, e]) => [
      i,
      e.planned,
      [...new Set(e.places.map((p) => p.later))],
    ]),
  ])
  return { own, generated, paths, before, claims, key, objects }
}

/** `c` with the program's toolpaths of `links`, as `currentSetup` gives it once they are kept. */
export function linkedSetup(c: CurrentSetup, links: SetupLinks): CurrentSetup {
  const paths = c.paths.map((p, i) => (p === undefined ? undefined : (links.toolpaths[i] ?? p)))
  return { ...c, paths, objects: objectsOf(c.generated, paths, c.before) }
}

const objectsOf = (
  generated: readonly Toolpath[],
  paths: readonly (Toolpath | undefined)[],
  before: readonly Before[],
): Toolpath[] => [...paths.map((p, i) => p ?? generated[i]!), ...before.map((b) => b.toolpath)]

const fixCache = new Map<
  string,
  { paths: readonly Toolpath[]; fixes: ReadonlyMap<number, SlopeMarginFix> }
>()

/**
 * DF891 PM2: the **Add margin** fixes of a setup's `cutIntoMaterial` hits on slope finishes
 * (`slopeMarginFix`, by the hit's operation index): each over the field as the program leaves it
 * just before that pass, the pass alone re-checked. Cached as the check is; empty until current
 * or without the 2D port.
 * Doc: docs/modes/sloped-floor.md#add-margin-df891
 */
export function currentSlopeMarginFixes(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
  links: SetupLinks | undefined,
  check: MaterialCheck,
  port?: Region2dPort,
): ReadonlyMap<number, SlopeMarginFix> {
  const none = new Map<number, SlopeMarginFix>()
  if (port === undefined) return none
  // DF1436: the pass alone over the field does not show whether a margin clears the shank
  const hits = check.hits.filter(
    (h) => h.kind === 'cut' && h.flutes === undefined && isSlopeFinish(inputs, setup, h.index),
  )
  if (hits.length === 0) return none
  const c = currentSetup(plan, inputs, toolpaths, setup, links, port)
  if (c === undefined) return none
  const key = JSON.stringify([c.key, hits.map((h) => h.index)])
  const hit = keptAnswers.on ? fixCache.get(key) : undefined
  if (hit !== undefined && hit.paths.every((t, i) => t === c.objects[i])) return hit.fixes
  const fixes = new Map<number, SlopeMarginFix>()
  for (const h of hits) {
    const request = materialRequest(plan, c.own, c.paths, c.generated, c.before, c.claims, port)
    const field = finish(fieldOf(request))
    const ops = operationsOf({ ...request, ops: request.ops.map(withoutFloors) })
    // the program up to the pass cuts the field as the check does
    if (materialCheck(field, ops.slice(0, h.index)).isErr()) continue
    const fix = slopeMarginFix(c.own[h.index]!, ops[h.index]!.tool, field, port)
    if (fix !== undefined) fixes.set(h.index, fix)
  }
  if (!keptAnswers.on) return fixes
  fixCache.delete(key)
  fixCache.set(key, { paths: c.objects, fixes })
  if (fixCache.size > CACHE_SIZE) fixCache.delete(fixCache.keys().next().value!)
  return fixes
}

/** What an operation leaves standing is not asked here. */
const withoutFloors = ({ floors: _, ...o }: MaterialOperationData): MaterialOperationData => o

const isSlopeFinish = (
  inputs: readonly PlanOperationInput[],
  setup: SetupDTO,
  index: number,
): boolean => inputs.filter((i) => i.setup.id === setup.id)[index]?.decor?.type === 'slope'

const mm = (v: number) => Math.round(v * 10) / 10
const round = (v: number) => Math.round(v * 1000) / 1000
const where = (at: readonly number[]) => `X ${round(at[0]!)} Y ${round(at[1]!)} Z ${round(at[2]!)}`

/** A setup's heights a travel hit is read against (mm). */
export type TravelHeights = Pick<
  PlanOperationInput['setup'],
  'id' | 'retractHeight' | 'clearanceHeight'
>

/**
 * DF1406: the margin a travel hit broke when the setup's retract height is what broke it: the tool
 * stops over the material, as far as the retract height says, and that is less than travel keeps.
 * Undefined when a higher retract height would not help.
 * Doc: docs/modes/safe-links.md#a-retract-height-under-the-margin-df1406
 */
export function retractLow(h: MaterialHit, heights?: TravelHeights): number | undefined {
  if (heights === undefined || h.kind !== 'travel' || h.raw !== undefined || h.beside === true)
    return undefined
  if (h.rim !== undefined) return undefined
  const z = h.at[2]
  const margin = z - h.limit
  const { retractHeight } = heights
  return retractHeight < margin - 1e-6 && z - h.material >= retractHeight - 1e-6
    ? margin
    : undefined
}

/**
 * A hit's message without the operation's name: "a rapid at X 244.4 Y 145 Z −12 passes material
 * up to Z 0; …" (travel) or "the tool cuts at … under material up to Z 0, above its cutting
 * height: …" (cutting). `steps`: a chamfer beside a slope left in steps (DF1169).
 */
export function materialMessage(h: MaterialHit, steps = false, heights?: TravelHeights): string {
  if (h.deep !== undefined)
    return `the tool cuts ${mm(h.deep.depth)} mm deep at ${where(h.at)}, planned for ${mm(h.deep.planned)} mm: ${h.later} is cut later and its material still stands over this edge. Cut ${h.later} first`
  if (h.kind === 'cut' && h.later !== undefined && !steps)
    return `the tool cuts at ${where(h.at)} under material up to Z ${round(h.material)}, above its cutting height: ${h.later} is cut later and lowers this edge. Cut ${h.later} first`
  if (h.flutes !== undefined)
    return `the shank above the ${mm(h.flutes)} mm flutes meets stock up to Z ${round(h.material)} at ${where(h.at)}: use a tool with longer flutes, or cut that stock first`
  if (h.kind === 'cut')
    return `the tool cuts at ${where(h.at)} under material up to Z ${round(h.material)}, above its cutting height: ${steps ? STEPS_MESSAGE : 'material still stands there: another tile or a later operation cuts it, or it stays beside this edge (the wall of a pocket next to it)'}`
  if (h.rim !== undefined) return rimMessage(h, h.rim)
  const move = h.rapid ? 'a rapid' : `a fed ${h.role}`
  if (h.raw !== undefined) {
    const stands = `the raw top may stand ${h.raw.over === true ? 'more than ' : ''}${h.raw.off} mm higher than where Z0 is set`
    return h.beside === true
      ? `${move} goes down at ${where(h.at)} closer than ${TRAVEL_MARGIN} mm to the side of the stock, and ${stands}: raise the retract height`
      : `${move} at ${where(h.at)} may come closer than ${TRAVEL_MARGIN} mm to the uneven raw top: ${stands}. Raise the retract and clearance heights, or face the top first`
  }
  if (h.beside === true)
    return `${move} goes down at ${where(h.at)} closer than ${TRAVEL_MARGIN} mm to the side of the stock, which stands up to Z ${round(h.material)}: a stock a little oversize or askew is hit; regenerate`
  const needed = retractLow(h, heights)
  if (needed !== undefined)
    return `${move} at ${where(h.at)} ends ${round(h.at[2] - h.material)} mm above the material, less than the ${round(needed)} mm it must keep: the retract height of the setup is ${round(heights!.retractHeight)} mm. Set it to at least ${round(needed)} mm`
  return `${move} at ${where(h.at)} passes material up to Z ${round(h.material)}; travel stays ${TRAVEL_MARGIN} mm above the material: regenerate, or check the setups before it`
}

/**
 * DF1314: a hit on a chamfer or Line cut again that may be none: the mark of its run does not say for
 * certain what still stands there. A warning in Plan and in the export, which goes on.
 */
export function unsureFinding(
  setupId: string,
  planOperationId: string,
  h: MaterialHit,
): PlanWarning {
  const what =
    h.deep !== undefined
      ? `the tool may cut ${mm(h.deep.depth)} mm deep at ${where(h.at)}, planned for ${mm(h.deep.planned)} mm, before ${h.later}`
      : h.kind === 'cut'
        ? `the tool may cut at ${where(h.at)} under material up to Z ${round(h.material)}, above its cutting height`
        : `${h.rapid ? 'a rapid' : `a fed ${h.role}`} at ${where(h.at)} may pass closer than ${TRAVEL_MARGIN} mm to material up to Z ${round(h.material)}`
  return {
    code: 'plan.check',
    severity: 'warning',
    message: `${what}: what the last run left there is not known for certain. Look at the part before this cut, or mark it as not cut to have it cut in full`,
    planOperationId,
    rule: 'recutUnsure',
    params: { setupId, ...materialParams(h) },
  }
}

/** DF1388: a rapid whose edge goes into stock the field cannot show, and nothing raised it. */
function rimMessage(h: MaterialHit, { depth, moves }: NonNullable<MaterialHit['rim']>): string {
  const more = moves > 1 ? ` (and ${moves - 1} more rapid${moves === 2 ? '' : 's'})` : ''
  return `a rapid at ${where(h.at)} runs the edge of the tool ${round(depth)} mm deep into stock that is still there${more}: regenerate, or cut that stock first`
}

/** Why rapids at the tool's edge were not all checked (DF1388), for the export's result. */
export type RimGap = 'tilted' | 'otherFace' | 'earlierUnknown' | 'recut'

/** Whether an earlier setup cuts the stock from a face whose cuts the field does not hold. */
function cutsUnread(plan: LoadedPlan, own: PlanOperationInput['setup']): boolean {
  const index = plan.setups.findIndex((s) => s.id === own.id)
  return plan.setups
    .slice(0, Math.max(0, index))
    .some(
      (s) =>
        s.operations.length > 0 &&
        !readsEarlier(own, { direction: setupDirection(s), tilt: setupTilt(s, plan) }),
    )
}

/** The gap of a setup's check; `missing`: an earlier operation cannot be generated. */
export function rimGap(
  plan: LoadedPlan,
  own: readonly PlanOperationInput[],
  check: MaterialCheck,
  missing: boolean,
): RimGap | undefined {
  if (own[0] === undefined) return undefined
  if (own[0].setup.tilt !== undefined) return 'tilted'
  if (cutsUnread(plan, own[0].setup)) return 'otherFace'
  if (missing) return 'earlierUnknown'
  return check.rims === undefined || check.rims.unknown.length > 0 ? 'recut' : undefined
}

/** An engagement's message: "a fed link at X … Y … Z … cuts 3.2 mm³ outside the operation; …". */
export function engagementMessage(e: MaterialEngagement): string {
  const more = e.moves > 1 ? ` (and ${e.moves - 1} more move${e.moves === 2 ? '' : 's'})` : ''
  return `a fed ${e.role} ending at ${where(e.at)} cuts ${round(e.volume)} mm³ of material outside the operation${more}: an unplanned cut, check the order of the operations or regenerate`
}

/** The rule a hit breaks, the same in Plan's findings and the export's issues. */
export function materialRule(h: MaterialHit, heights?: TravelHeights): string {
  if (retractLow(h, heights) !== undefined) return 'retractLow'
  if (h.raw !== undefined) return 'travelOverRawTop'
  if (h.beside === true) return 'travelBesideStock'
  if (h.rim !== undefined) return 'rapidIntoRim'
  if (h.deep !== undefined) return 'cutTooDeep'
  return h.kind === 'travel' ? 'travelIntoMaterial' : 'cutIntoMaterial'
}

/** The params of a hit (WCS, mm). */
export function materialParams(
  h: MaterialHit,
  heights?: TravelHeights,
): Record<string, number | string> {
  const needed = retractLow(h, heights)
  return {
    x: round(h.at[0]),
    y: round(h.at[1]),
    z: round(h.at[2]),
    material: round(h.material),
    role: h.role,
    ...(h.raw === undefined
      ? {}
      : { flatness: h.raw.off, ...(h.raw.over === true ? { over: 1 } : {}) }),
    ...(needed === undefined
      ? {}
      : {
          retractHeight: round(heights!.retractHeight),
          clearanceHeight: round(heights!.clearanceHeight),
          needed: round(needed),
        }),
    ...(h.rim === undefined ? {} : { depth: round(h.rim.depth), moves: h.rim.moves }),
    ...(h.flutes === undefined ? {} : { fluteLength: round(h.flutes) }),
    ...(h.later === undefined ? {} : { later: h.later }),
    ...(h.deep === undefined ? {} : { depth: mm(h.deep.depth), planned: mm(h.deep.planned) }),
  }
}

/** The plan finding of an engagement (TV-2) and the export's warning. */
export function engagementFinding(
  setupId: string,
  planOperationId: string,
  e: MaterialEngagement,
): PlanWarning {
  return {
    code: 'plan.travel.engagement',
    severity: 'warning',
    message: engagementMessage(e),
    planOperationId,
    rule: 'engagement',
    params: {
      setupId,
      role: e.role,
      x: round(e.at[0]),
      y: round(e.at[1]),
      z: round(e.at[2]),
      volume: round(e.volume),
      limit: ENGAGEMENT_VOLUME,
      moves: e.moves,
    },
  }
}

/**
 * Plan's setup findings of the check: error `plan.travel` per TV-1 hit, error `plan.check` (rule
 * `cutIntoMaterial`) per cutting-height hit, warning `plan.travel.engagement` per TV-2 hit; the
 * export refuses the first two. DF1115: `standingFinding` per floor left standing; the export
 * refuses its errors. DF1314: `unsureFinding` per hit that may be none. A check that could not run (DF251: an operation's moves span more
 * than it holds) is one error `plan.check` with its rule (`regionTooLarge`) on that operation.
 */
export function materialFindings(
  setupId: string,
  own: readonly PlanOperationInput[],
  result: AppResult<MaterialCheck>,
  /** DF891 PM2: Add margin of a slope finish's cutting hit, by operation index. */
  fixes?: ReadonlyMap<number, SlopeMarginFix>,
  setupName?: string,
  /** DF1169: the slope left in steps beside a chamfer, by operation index. */
  steps?: (index: number) => ChamferSteps | undefined,
): PlanWarning[] {
  const id = (index: number) => own[index]!.planOperationId
  if (result.isErr()) {
    const e = result.unwrapErr()
    const issue = e.issues[0]
    const index = issue?.path[0]
    return [
      {
        code: 'plan.check',
        severity: 'error',
        message: e.message,
        ...(typeof index === 'number' && own[index] !== undefined
          ? { planOperationId: id(index) }
          : {}),
        rule: issue?.rule ?? 'materialCheck',
        params: { setupId },
      },
    ]
  }
  const check = result.unwrap()
  return [
    ...check.hits.map((h): PlanWarning => {
      if (h.unsure === true) return unsureFinding(setupId, id(h.index), h)
      const beside = h.kind === 'cut' ? steps?.(h.index) : undefined
      const heights = own[h.index]!.setup
      return {
        code: h.kind === 'travel' ? 'plan.travel' : 'plan.check',
        severity: 'error',
        message: materialMessage(h, beside !== undefined, heights),
        planOperationId: id(h.index),
        ...(retractLow(h, heights) === undefined ? {} : { field: 'setup.retractHeight' }),
        rule: materialRule(h, heights),
        params: {
          setupId,
          ...materialParams(h, heights),
          ...fixParams(h, fixes),
          ...(beside === undefined ? {} : stepsParams(beside)),
        },
      }
    }),
    ...check.standing.map((s) => standingFinding(setupId, own[s.index]!, s, setupName)),
    ...check.engagements.map((e) => engagementFinding(setupId, id(e.index), e)),
    ...airFindings(setupId, own, check.air ?? []),
  ]
}

/**
 * SL12: warning `cutsAir`: a Line that meets no material, as one on the stock top over a slope cut
 * before it. One cut in sections only when none of them meets any.
 */
function airFindings(
  setupId: string,
  own: readonly PlanOperationInput[],
  air: readonly number[],
): PlanWarning[] {
  return [...new Set(air.map((i) => own[i]!.planOperationId))]
    .filter((id) => own.every((x, i) => x.planOperationId !== id || air.includes(i)))
    .map((planOperationId) => ({
      code: 'plan.check',
      severity: 'warning',
      message:
        'cuts only air: an earlier operation takes the material it would cut; cut it before that one, or put it on what that one leaves',
      planOperationId,
      rule: 'cutsAir',
      params: { setupId },
    }))
}

/** DF891 PM2: a cutting hit's Add margin as finding params: `fixMargin` (mm), `fixSides`. */
function fixParams(
  h: MaterialHit,
  fixes: ReadonlyMap<number, SlopeMarginFix> | undefined,
): Record<string, number | string> {
  const fix = h.kind === 'cut' ? fixes?.get(h.index) : undefined
  return fix === undefined ? {} : { fixMargin: fix.margin, fixSides: fix.sides.join(',') }
}
