/**
 * Where the operator touches off Z at a tool change onto the setup's up face (hardening DF978):
 * the spot on uncut stock and the faced surface that is not the one to use. Run gets it beside the
 * program; the exported pause names the same surface (DF996, `pause`). Doc: docs/modes/z-reference.md#the-place-on-the-stock-top-df978
 *
 * Pure and headless; mm.
 */
import { regionArea } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { STOCK_FACE } from '../geometry/face'
import { spotFits, standing } from '../geometry/flat-patch'
import type { Vec2 } from '../geometry/model'
import type { RawOff } from '../library/stock'
import type { ProgramZRef } from '../post/program'
import { setupZero } from './alignment'
import { cutTest } from './cut'
import type { LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import { sectionOperations } from './passes/sections'
import { spotHit, spotHolding } from './workholding/spot-clearance'
import {
  flatEnd,
  freeSpot,
  setupFaces,
  setupZReferences,
  surfaceSpot,
  toolClearance,
  unevenFace,
  type SetupFaces,
} from './z-reference'

/** Where Z0 is taken on the setup's up face ("the stock top"). */
export interface TouchOffPlace {
  /** The spot (WCS, mm); absent: the plan knows none that is surely uncut. */
  readonly at?: readonly [number, number]
  /** The spot lies on stock nothing has cut, with room for the tool. */
  readonly uncut?: true
  /** The faced surface beside it and how much lower it is (mm): Z0 there cuts that much too deep. */
  readonly faced?: { readonly label: string; readonly lower?: number }
  /** DF1132: an uneven stock's raw top: how much it may be off (mm). */
  readonly raw?: RawOff
  /** DF1592: the workholding covers every place a spot could be (then there is no `at`). */
  readonly blocked?: true
}

/** The place at a tool run's start, and `again` where a start inside the run needs another. */
export interface RunPlace extends TouchOffPlace {
  readonly again?: TouchOffPlace
}

/** `touchOffPlaces`: by step of the setup's machining order. */
export interface TouchOffPlaces {
  readonly run: (start: number, end: number, exported?: Vec2) => RunPlace | undefined
  readonly pause: (start: number, at: Vec2 | undefined) => ProgramZRef['stockTop']
}

/** Levels closer than this are one (mm). */
const SAME_LEVEL = 1e-3

/**
 * The places of `setup`'s tool runs, by the steps of its machining order (`machiningSections`):
 * `start` and `end` the run's first and last step, `exported` the spot the program moves to. The
 * spot is the program's own while it is uncut (`z-reference.ts` picks one the run leaves uncut
 * where there is any), `again` one the run itself leaves uncut, for a start inside it. Undefined for a tilted setup (its Z0 is on the plane, not on the
 * stock) and without geometry.
 *
 * `pause` (DF996): what the exported pause before step `start` says of its own spot `at`, as the
 * stock is then; undefined while no faced surface lies beside it.
 */
export function touchOffPlaces(
  plan: LoadedPlan,
  setup: SetupDTO,
  port?: Region2dPort,
): TouchOffPlaces | undefined {
  if (port === undefined || setup.plane !== undefined) return undefined
  const faces = setupFaces(plan, setup.id, port)
  if (faces === undefined) return undefined
  const raw = unevenFace(plan, setup)
  const isCut = cutTest(plan.dto.design.part)
  // marked already cut: off the stock whatever its place in the order
  const lastCut = faces.operations.findLastIndex((o) => isCut(o))
  const topAt = (k: number) => faces.surfaces[k]?.find((s) => s.id === STOCK_FACE[faces.direction])
  const toolOf = (start: number) => {
    const id = faces.operations[start]?.tool
    return id === undefined ? undefined : plan.tools.get(id)
  }
  const radiusOf = (start: number) => (toolOf(start)?.diameter.canonical ?? 0) / 2
  const uncut = (k: number, at: Vec2, toolRadius: number) => {
    const patch = topAt(k)?.patch
    return patch !== undefined && spotFits(port, patch, toolClearance(toolRadius), at, faces.frame)
  }
  const holdingAt = (start: number) =>
    spotHolding(
      plan,
      setup,
      setupZero(plan, setup, port) ?? [0, 0],
      faces.operations[start]?.tool,
      port,
    )
  const pause: TouchOffPlaces['pause'] = (start, at) => {
    if (faces.operations[start] === undefined) return undefined
    const now = Math.max(start, lastCut + 1)
    const faced = facedAt(faces, now)
    if (faced === undefined) return undefined
    return {
      ...(at !== undefined && uncut(now, at, radiusOf(start)) ? { uncut: true as const } : {}),
      faced: faced.label,
      ...(faced.lower === undefined ? {} : { lower: faced.lower }),
    }
  }
  const run: TouchOffPlaces['run'] = (start, end, exported) => {
    if (faces.operations[start] === undefined) return undefined
    const toolRadius = radiusOf(start)
    const uncutAt = (k: number, at: Vec2) => uncut(k, at, toolRadius)
    const place = (
      at: Vec2 | undefined,
      on: number,
      k: number,
      blocked: boolean,
    ): TouchOffPlace => {
      const faced = facedAt(faces, k)
      return {
        ...(at === undefined ? {} : { at: [at[0], at[1]] as const }),
        ...(at !== undefined && uncutAt(on, at) ? { uncut: true as const } : {}),
        ...(faced === undefined ? {} : { faced }),
        ...(raw === undefined ? {} : { raw }),
        ...(blocked ? { blocked: true as const } : {}),
      }
    }
    const after = Math.max(end, lastCut) + 1
    const left = topAt(after)
    const before = topAt(start)
    const untouched =
      left !== undefined &&
      before !== undefined &&
      Math.abs(regionArea(before.patch) - regionArea(left.patch)) < 1e-6
    const holding = holdingAt(start)
    // DF1592: neither a clamp nor a screw in the way
    const covered = (at: Vec2) => holding !== undefined && spotHit(holding, at, 0) !== undefined
    const room = { ...faces, toolRadius, flatEnd: flatEnd(toolOf(start)) }
    const lasting =
      exported !== undefined && !covered(exported) && (untouched || uncutAt(after, exported))
        ? exported
        : left === undefined
          ? undefined
          : freeSpot(port, left, room, holding)?.spot.at
    const now = Math.max(start, lastCut + 1)
    // a spot is left, but for the workholding
    const held =
      holding !== undefined &&
      lasting === undefined &&
      left !== undefined &&
      surfaceSpot(port, left, room) !== undefined
    // DF1607: the program's own spot while it is uncut, so the window and the file name one place
    // (one the run cuts, chosen by hand or with none better left, is there until it starts)
    const own =
      exported !== undefined && !covered(exported) && uncutAt(now, exported) ? exported : undefined
    const first = own ?? lasting
    const noPlace =
      first === undefined &&
      (held || (holding !== undefined && (exported === undefined || covered(exported))))
    const fresh = place(first, own === undefined ? after : now, now, noPlace)
    const again = place(lasting, after, after, held)
    return JSON.stringify(fresh) === JSON.stringify(again) ? fresh : { ...fresh, again }
  }
  return { run, pause }
}

/** The latest facing of the face before step `k` with some of its floor left. */
function facedAt(faces: SetupFaces, k: number): TouchOffPlace['faced'] {
  for (const f of (faces.facings[k] ?? []).toReversed()) {
    const floor = faces.surfaces[k]?.find(
      (s) => s.id === f.surface && standing(s).pieces.length > 0,
    )
    if (floor === undefined) {
      if (f.flat) continue
      return { label: f.label }
    }
    if (floor.level > -SAME_LEVEL) continue
    return { label: f.label, lower: -floor.level }
  }
  return undefined
}

/**
 * The places of `setup`'s tool runs on the stock top as the plan stands, by the run's first
 * operation (hardening DF978): what Run shows before there is a program. The first run of an
 * operation that starts several counts.
 */
export function setupTouchOffs(
  plan: LoadedPlan,
  setup: SetupDTO,
  port?: Region2dPort,
): ReadonlyMap<string, TouchOffPlace> {
  const out = new Map<string, TouchOffPlace>()
  const places = touchOffPlaces(plan, setup, port)
  if (places === undefined) return out
  const isCut = cutTest(plan.dto.design.part)
  const refs = setupZReferences(plan, setup.id, port)
  const steps = sectionOperations(setup)
  for (let i = 0; i < steps.length;) {
    const op = steps[i]!
    if (isCut(op)) {
      i++
      continue
    }
    let end = i
    for (let k = i + 1; k < steps.length; k++) {
      if (isCut(steps[k]!)) continue
      if (steps[k]!.tool !== op.tool) break
      end = k
    }
    const z = refs.get(op.id)?.zRef
    const place =
      z?.top === true && !out.has(op.id)
        ? places.run(i, end, z.blocked === true ? undefined : z.at)
        : undefined
    if (place !== undefined) out.set(op.id, placeNow(place))
    i = end + 1
  }
  return out
}

/** The place at the run's start, without the one for a start inside it. */
export function placeNow(place: RunPlace): TouchOffPlace {
  return {
    ...(place.at === undefined ? {} : { at: place.at }),
    ...(place.uncut === undefined ? {} : { uncut: place.uncut }),
    ...(place.faced === undefined ? {} : { faced: place.faced }),
    ...(place.raw === undefined ? {} : { raw: place.raw }),
    ...(place.blocked === undefined ? {} : { blocked: place.blocked }),
  }
}

/** The place for a start inside the run (a resume, a start at a line). */
export function placeAgain(place: RunPlace): TouchOffPlace {
  return place.again ?? placeNow(place)
}
