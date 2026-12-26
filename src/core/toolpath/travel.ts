/**
 * The travel pass (hardening DF225 T2): TV-1's enforcer. It walks every move of a setup's program
 * in machining order over the in-process stock (the material check's field, updated move by move)
 * and raises every run of rapids that breaks TV-1 to up–across–down at the lowest level that
 * passes, at most the clearance height; a run it cannot fix (its descent ends in material, or the
 * level would pass the clearance height) and a fed non-cutting move that breaks TV-1 are blocked
 * (the export stops with the move). It only raises; the check (`materialCheck`) verifies the
 * result with the same TV-1 definition (`travelBreak`). A descent that is too low only over an uneven
 * raw top (DF1331), or whose end meets stock at the tool's edge that the field does not show
 * (DF1418), stops above it and feeds the rest. Pure, headless, float64.
 * Doc: docs/modes/safe-links.md#travel-pass-df225-t2
 */
import type { RawOff } from '../library/stock'
import {
  APPROACH_MARGIN,
  entryBreak,
  TRAVEL_MARGIN,
  travelBreak,
  travelProbe,
  travelTop,
  startOf,
  wayBreak,
  type CameFrom,
  type EntryHeights,
  type TravelProbe,
} from './material-check'
import { rimDepth, type StockHistory } from './rim-check'
import type { Stepped } from '../workers/steps'
import type { LineMove, Move, MoveRole, RapidMove, Toolpath, ToolpathTool, Vec3 } from './model'
import { MOVES_PER_STEP, type StockHeights } from './stock-heights'
import { rapidPathSeconds, type PlannerSettings } from './motion-time'
import { maxOf } from '../../shared/long-arrays'

const EPS = 1e-9

/** An earlier setup's toolpath of the same face, in this setup's WCS: it seeds the field. */
export interface TravelSeed {
  readonly tool: ToolpathTool
  readonly toolpath: Toolpath
}

/** One toolpath of the setup in machining order, as the travel pass walks it. */
export interface TravelOperation {
  readonly tool: ToolpathTool
  readonly toolpath: Toolpath
  /**
   * Not walked: lowers the field only (already cut, before a section resume, or a recut unit
   * whose as-cut start the field does not hold).
   */
  readonly skip?: boolean
  /** DF1389: a skipped one the program runs all the same: the next operation starts where it ends. */
  readonly runs?: true
}

/**
 * A raised run as an edit of its operation's toolpath as the pass got it (the linked one): the
 * `count` moves from `start` (an index into its moves, the passes flattened) become `moves`, in
 * the pass of the first one; a fed one only to end a descent over an uneven raw top (DF1331) or
 * into stock at the tool's edge (DF1418). `raisedToolpaths` applies it: the pass's own output and the scenes'
 * (DF225, docs/modes/safe-links.md#travel-pass-df225-t2), one function.
 */
export interface TravelEdit {
  readonly start: number
  readonly count: number
  readonly moves: readonly (RapidMove | LineMove)[]
}

/** A run of rapids the pass raised: from where it started to where it ended. */
export interface RaisedTravel {
  /** Index into the operations. */
  readonly index: number
  readonly from: Vec3
  readonly to: Vec3
  /** The level it crosses at now (mm). */
  readonly level: number
  /** Travel time it adds (s; rapids as `rapidSeconds`, 0 untimed). */
  readonly seconds: number
  /** Travel length it adds (mm; DF225 U2, the non-cutting length). */
  readonly length: number
  /** The run's moves replaced by the raised ones. */
  readonly edit: TravelEdit
}

/** A move that breaks TV-1 and that raising cannot fix (a bug, or a generator to fix). */
export interface TravelBlocked {
  readonly index: number
  readonly role: MoveRole
  readonly rapid: boolean
  readonly from: Vec3
  readonly to: Vec3
  /** The material's top under it (mm). */
  readonly material: number
  /** The lowest safe Z for the move's lowest point (material + margin, mm). */
  readonly needed: number
  /** DF1331: only because the raw top may stand this much higher. */
  readonly raw?: RawOff
}

export interface TravelOptions extends EntryHeights {
  /** Levels are rounded up to this (mm; the links' level step). */
  readonly step: number
  /** The machine's max rate per axis (mm/min), for the added time; absent = not timed. */
  readonly rates?: Vec3
  /** The machine's planner settings (DF220 A7): the added time with acceleration. */
  readonly planner?: PlannerSettings
  /**
   * DF1418: the moves that made the field, to raise rapids into stock at the tool's edge too; the
   * pass adds the program's. Absent: not known, only the field is read.
   */
  readonly history?: StockHistory
}

export interface TravelPass {
  /** The toolpaths with their raised runs (the same objects where nothing changed). */
  readonly toolpaths: readonly Toolpath[]
  readonly raised: readonly RaisedTravel[]
  /** At most one per operation: its first. */
  readonly blocked: readonly TravelBlocked[]
}

/** Length of a polyline (mm). */
export function polylineLength(points: readonly Vec3[]): number {
  let l = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!
    const b = points[i]!
    l += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  }
  return l
}

/**
 * Rapid time of a polyline from rest to rest (as the export stats): GRBL's planner model with
 * `planner` (DF220 A7), else the axes' max rates without acceleration; 0 without rates.
 */
export function rapidSeconds(
  points: readonly Vec3[],
  rates: Vec3 | undefined,
  planner?: PlannerSettings,
): number {
  return rapidPathSeconds(points, rates, planner)
}

/** The lowest feed of a toolpath (mm/min): what goes straight down where metal may stand. */
function lowestFeed(tp: Toolpath): number | undefined {
  const feeds = tp.passes.flatMap((p) =>
    p.moves.flatMap((m) => (m.kind === 'rapid' || m.kind === 'dwell' ? [] : m.feed)),
  )
  return feeds.length === 0 ? undefined : -maxOf(feeds.map((f) => -f))
}

/**
 * DF1331: where a rapid descent to `end` stops over an uneven raw top, `APPROACH_MARGIN` above its
 * highest; the rest is fed. Undefined when `end` is high enough, or too low over the nominal top
 * (no unevenness: the descent is wrong).
 */
function rawLanding(
  f: StockHeights,
  probe: TravelProbe,
  end: Vec3,
  step: number,
): number | undefined {
  const b = entryBreak(f, probe, { kind: 'rapid', to: end, role: 'approach' })
  return b?.raw === undefined ? undefined : roundUp(b.material + APPROACH_MARGIN, step)
}

/** DF1418: how deep a rapid's edge goes into stock (mm), as the check at the tool's edge asks it. */
type EdgeIn = (from: Vec3 | undefined, to: Vec3) => number

/**
 * Where a rapid descent to `end` stops to feed the rest: over an uneven raw top (`rawLanding`), or
 * `APPROACH_MARGIN` over stock at the tool's edge. Undefined when it may go on to its end, and where
 * the field itself stands in its way (the descent is wrong).
 */
function landing(
  f: StockHeights,
  probe: TravelProbe,
  end: Vec3,
  step: number,
  edgeIn: EdgeIn,
): number | undefined {
  const raw = f.raw === undefined ? undefined : rawLanding(f, probe, end, step)
  const deep = edgeIn(undefined, end)
  if (deep === 0) return raw
  const b = entryBreak(f, probe, { kind: 'rapid', to: end, role: 'approach' })
  if (b !== undefined && b.raw === undefined) return undefined
  return Math.max(raw ?? -Infinity, roundUp(end[2] + deep + APPROACH_MARGIN, step))
}

const roundUp = (z: number, step: number): number => Math.ceil(z / step - 1e-6) * step

const sameXY = (a: Vec3, b: Vec3) => Math.abs(a[0] - b[0]) < EPS && Math.abs(a[1] - b[1]) < EPS

/**
 * The travel pass over `f` (the stock as the setup starts: earlier setups of its face cut, see
 * `materialField`/`cutField`), cutting it as the program goes: a skipped operation lowers it, the
 * others are walked move by move, each from where the program's one before ended (`startOf`, as the
 * check). In pieces (`Stepped`), as `planningLinks` runs it.
 */
export function* raiseTravel(
  f: StockHeights,
  ops: readonly TravelOperation[],
  o: TravelOptions,
): Stepped<TravelPass> {
  const raised: RaisedTravel[] = []
  const blocked: TravelBlocked[] = []
  let came: CameFrom | undefined
  for (const [index, op] of ops.entries()) {
    if (op.skip === true)
      o.history?.cuts.add(
        op.tool,
        undefined,
        op.toolpath.passes.flatMap((p) => p.moves),
      )
    const end =
      op.skip === true
        ? yield* f.cutting(
            op.tool,
            undefined,
            op.toolpath.passes.flatMap((p) => p.moves),
            -Infinity,
          )
        : yield* raiseOperation(f, op, index, o, startOf(came, op.tool), raised, blocked)
    if (end !== undefined && (op.skip !== true || op.runs === true))
      came = { at: end, tool: op.tool.id }
  }
  return {
    toolpaths: raisedToolpaths(
      ops.map((op) => op.toolpath),
      raised,
    ),
    raised,
    blocked,
  }
}

/**
 * The toolpaths with the raised runs applied (`raised[].index` into them; the toolpaths as the
 * pass got them: the generated ones with the lowered links, `linkedToolpaths`): the travel pass's
 * output, and what the plan and run scenes draw. The same objects where nothing was raised.
 */
export function raisedToolpaths(
  toolpaths: readonly Toolpath[],
  raised: readonly { readonly index: number; readonly edit: TravelEdit }[],
): Toolpath[] {
  return toolpaths.map((tp, i) =>
    raisedToolpath(
      tp,
      raised.filter((r) => r.index === i).map((r) => r.edit),
    ),
  )
}

/** `edits` (in order, not overlapping) applied to one toolpath. */
function raisedToolpath(tp: Toolpath, edits: readonly TravelEdit[]): Toolpath {
  if (edits.length === 0) return tp
  let j = 0
  let e = 0
  const passes = tp.passes.map((p) => {
    const moves: Move[] = []
    for (const m of p.moves) {
      const edit = edits[e]
      if (edit !== undefined && j >= edit.start) {
        if (j === edit.start) moves.push(...edit.moves)
        if (j >= edit.start + edit.count - 1) e++
      } else moves.push(m)
      j++
    }
    return { ...p, moves }
  })
  return { ...tp, passes }
}

function* raiseOperation(
  f: StockHeights,
  op: TravelOperation,
  index: number,
  o: TravelOptions,
  /** Where its first move starts; undefined: only that it is at the clearance height. */
  came: Vec3 | undefined,
  raised: RaisedTravel[],
  blocked: TravelBlocked[],
): Stepped<Vec3 | undefined> {
  const probe = travelProbe(op.tool)
  const { history } = o
  const feed = f.raw === undefined && history === undefined ? undefined : lowestFeed(op.toolpath)
  const edgeIn: EdgeIn = (from, to) =>
    history === undefined ? 0 : rimDepth(f, history, op.tool, from, to)
  let stopped = false
  let at: Vec3 | undefined
  // the rapids since the last fed move, with each one's index among the operation's moves
  let run: { move: RapidMove; at: number }[] = []
  const block = (b: TravelBlocked) => {
    if (stopped) return
    stopped = true
    blocked.push(b)
  }
  const flush = () => {
    if (run.length === 0) return
    let k = 0
    // the operation's first rapid stays as it is, but its end keeps the approach margin (DF252: a
    // recut's rapid down into what its claim says is air) and its way there TV-1 (DF1389): else it
    // goes by the clearance height, the one that is over the clamps too
    if (at === undefined) {
      const entry = run[0]!.move
      const b = entryBreak(f, probe, entry)
      const land = feed === undefined ? undefined : landing(f, probe, entry.to, o.step, edgeIn)
      const lands = land !== undefined && feed !== undefined && land <= o.clearance + EPS
      const over: Vec3 = [entry.to[0], entry.to[1], lands ? land : entry.to[2]]
      const inWay =
        (b === undefined || lands) &&
        (wayBreak(f, probe, came, entry, o) !== undefined ||
          (came !== undefined && edgeIn(came, over) > 0))
      if (inWay && Math.min(entry.to[2], came?.[2] ?? Infinity) < o.clearance - EPS)
        raised.push(byClearance(index, run[0]!.at, came, entry, lands ? land : undefined, feed, o))
      else if (lands) {
        raised.push({
          index,
          from: over,
          to: entry.to,
          level: land,
          seconds:
            ((land - entry.to[2]) / feed) * 60 - rapidSeconds([over, entry.to], o.rates, o.planner),
          length: 0,
          edit: {
            start: run[0]!.at,
            count: 1,
            moves: [
              { ...entry, to: over },
              { kind: 'line', to: entry.to, feed, role: 'approach' },
            ],
          },
        })
      } else if (b !== undefined)
        block({
          index,
          role: entry.role,
          rapid: true,
          from: entry.to,
          to: entry.to,
          material: b.material,
          needed: b.material + (b.at[2] - b.limit),
          ...(b.raw === undefined ? {} : { raw: b.raw }),
        })
      at = entry.to
      k = 1
    }
    const legs = run.slice(k)
    run = []
    if (legs.length === 0) return
    const start: Vec3 = at
    let p = start
    let first: TravelBlocked | undefined
    let atEdge = false
    for (const { move } of legs) {
      const b = travelBreak(f, probe, p, move)
      if (b !== undefined && first === undefined)
        first = {
          index,
          role: move.role,
          rapid: true,
          from: p,
          to: move.to,
          material: b.material,
          needed: b.material + (b.at[2] - b.limit),
          ...(b.raw === undefined ? {} : { raw: b.raw }),
        }
      atEdge ||= edgeIn(p, move.to) > 0
      p = move.to
    }
    at = p
    if (first === undefined && !atEdge) return
    const moves = legs.map((l) => l.move)
    const up = raiseRun(f, probe, start, moves, o, feed, edgeIn)
    if (up === undefined) {
      // one that is only at the tool's edge is the check's to judge: it knows an earlier run's cuts
      if (first !== undefined) block(first)
      return
    }
    const ends = (ms: readonly (RapidMove | LineMove)[]) => [start, ...ms.map((m) => m.to)]
    const rapids = up.moves.filter((m) => m.kind === 'rapid')
    const last = up.moves.at(-1)!
    // DF1331: the end of a descent over an uneven raw top
    const fed =
      last.kind === 'line' ? (((rapids.at(-1)?.to ?? start)[2] - last.to[2]) / last.feed) * 60 : 0
    raised.push({
      index,
      from: start,
      to: p,
      level: up.level,
      seconds:
        fed +
        rapidSeconds(ends(rapids), o.rates, o.planner) -
        rapidSeconds(ends(moves), o.rates, o.planner),
      length: polylineLength(ends(up.moves)) - polylineLength(ends(moves)),
      edit: { start: legs[0]!.at, count: legs.length, moves: up.moves },
    })
  }
  let j = 0
  for (const pass of op.toolpath.passes)
    for (const m of pass.moves) {
      const i = j++
      if (i % MOVES_PER_STEP === 0) yield
      if (m.kind === 'rapid') {
        run.push({ move: m, at: i })
        continue
      }
      flush()
      // DF1389: a first move that is fed cuts from where the tool is
      if (i === 0) at = came
      // a fed non-cutting move is not raised (it is fed for a reason): one that breaks TV-1
      // stops the export
      if (m.kind !== 'drill') {
        const b = at === undefined ? wayBreak(f, probe, at, m, o) : travelBreak(f, probe, at, m)
        if (b !== undefined)
          block({
            index,
            role: m.role,
            rapid: false,
            from: at ?? m.to,
            to: m.to,
            material: b.material,
            needed: b.material + (b.at[2] - b.limit),
            ...(b.raw === undefined ? {} : { raw: b.raw }),
          })
      }
      history?.cuts.add(op.tool, at, [m])
      at = f.cut(op.tool, at, [m], -Infinity) ?? at
    }
  flush()
  return at
}

/**
 * DF1389: an operation's first rapid `entry` by the clearance height instead of straight from
 * `came`: up there, across, down to its end, or to `land` over an uneven raw top and fed from there.
 */
function byClearance(
  index: number,
  start: number,
  came: Vec3 | undefined,
  entry: RapidMove,
  land: number | undefined,
  feed: number | undefined,
  o: TravelOptions,
): RaisedTravel {
  const { to } = entry
  const over: Vec3 = [to[0], to[1], o.clearance]
  const down: Vec3 = land === undefined ? to : [to[0], to[1], land]
  const fed = land !== undefined && feed !== undefined
  const moves: (RapidMove | LineMove)[] = [
    ...(came !== undefined && came[2] < o.clearance - EPS
      ? [{ kind: 'rapid', to: [came[0], came[1], o.clearance], role: 'retract' } as const]
      : []),
    { kind: 'rapid', to: over, role: 'traverse' },
    ...(down[2] < o.clearance - EPS
      ? [{ kind: 'rapid', to: down, role: 'approach' } as const]
      : []),
    ...(fed ? [{ kind: 'line', to, feed, role: 'approach' } as const] : []),
  ]
  const before = came === undefined ? [] : [came]
  const path = [...before, ...moves.filter((m) => m.kind === 'rapid').map((m) => m.to)]
  const old = came === undefined ? [over, to] : [came, to]
  return {
    index,
    from: came ?? over,
    to,
    level: o.clearance,
    seconds:
      (fed ? ((land - to[2]) / feed) * 60 : 0) +
      rapidSeconds(path, o.rates, o.planner) -
      rapidSeconds(old, o.rates, o.planner),
    length:
      polylineLength(came === undefined ? [over, to] : [came, ...moves.map((m) => m.to)]) -
      polylineLength(old),
    edit: { start, count: 1, moves },
  }
}

/**
 * A run of rapids from `start` raised: straight up at its start to the level, across through its
 * XY corners at the level (the path it took, so it stays over ground the operation already
 * crosses), straight down to its end. The level is the lowest at which the across keeps TV-1's
 * margin, at least the run's highest point (it only raises), rounded up to the level step.
 * Undefined when that is above the clearance height or a move of it still breaks TV-1 (the
 * descent ends in material). Over an uneven raw top, or stock at the tool's edge, the descent stops
 * above it and goes on at `feed` (`landing`); nor does the across meet stock at the edge.
 */
function raiseRun(
  f: StockHeights,
  probe: TravelProbe,
  start: Vec3,
  moves: readonly RapidMove[],
  o: TravelOptions,
  feed: number | undefined,
  edgeIn: EdgeIn,
): { moves: (RapidMove | LineMove)[]; level: number } | undefined {
  const end = moves.at(-1)!.to
  const corners: Vec3[] = [start]
  for (const m of moves) if (!sameXY(corners.at(-1)!, m.to)) corners.push(m.to)
  let top = -Infinity
  for (let i = 1; i < corners.length; i++)
    top = Math.max(top, travelTop(f, probe, corners[i - 1]!, corners[i]!))
  const highest = maxOf(
    moves.map((m) => m.to[2]),
    start[2],
  )
  const need = top === -Infinity ? -Infinity : roundUp(top + TRAVEL_MARGIN, o.step)
  const land = feed === undefined ? undefined : landing(f, probe, end, o.step, edgeIn)
  let level = Math.max(highest, need, land ?? -Infinity)
  const over = (c: Vec3): Vec3 => [c[0], c[1], level]
  for (let i = 1; i < corners.length && level <= o.clearance + EPS;) {
    const deep = edgeIn(over(corners[i - 1]!), over(corners[i]!))
    if (deep === 0) i++
    // nothing the corners before it crossed stands higher over a higher way
    else level = roundUp(level + deep + TRAVEL_MARGIN, o.step)
  }
  if (level > o.clearance + EPS) return undefined
  const out: (RapidMove | LineMove)[] = []
  if (level > start[2] + EPS)
    out.push({ kind: 'rapid', to: [start[0], start[1], level], role: 'retract' })
  for (const c of corners.slice(1))
    out.push({ kind: 'rapid', to: [c[0], c[1], level], role: 'traverse' })
  const down = land ?? end[2]
  if (level > down + EPS)
    out.push({
      kind: 'rapid',
      to: land === undefined ? end : [end[0], end[1], land],
      role: 'approach',
    })
  if (land !== undefined && feed !== undefined)
    out.push({ kind: 'line', to: end, feed, role: 'approach' })
  let at = start
  for (const m of out) {
    if (travelBreak(f, probe, at, m) !== undefined) return undefined
    if (m.kind === 'rapid' && edgeIn(at, m.to) > 0) return undefined
    at = m.to
  }
  return { moves: out, level }
}
