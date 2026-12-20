/**
 * The laser's lane of a plan: witness marks (DF234 LZ4) and laser passes (LZ6, `laserLine` and
 * `laserFill`) the machine's laser head draws after a setup's last cut. They have no tool, so they are no machining operation: `LoadedPlan.operations` leaves them
 * out (as it does tile copies) and everything that cuts, measures or holds never sees them. This
 * module resolves them: power and speed (the pass's, else its laser preset's), the moves in the
 * setup's WCS with the laser's offset and focus taken out, and the checks that refuse a mark whose
 * place, focus height or way is not known. Nothing is guessed: a value never measured is an error.
 * Derived, never stored. Pure, headless.
 * Doc: docs/modes/alignment.md#laser-witness-marks, docs/modes/laser-passes.md
 */
import { AppError } from '../../shared/errors/app-error'
import { Err, None, Ok, Some, type Option, type Result } from '../../shared/result'
import type { Region2dPort } from '../geometry/2d/port'
import { portMemo } from '../geometry/2d/traps'
import type { Segment } from '../geometry/hatch'
import type { Vec2, Vec3 } from '../geometry/model'
import { pocketRegion, shapeOutline } from '../geometry/outline'
import { flattenLoop } from '../geometry/prism'
import { regionLoops } from '../geometry/2d/model'
import type { Laser, LaserPreset } from '../library/laser'
import type { Machine } from '../library/machine'
import type { Tool } from '../library/tool'
import { Quantity } from '../quantity/quantity'
import type { Move, Pass, Toolpath } from '../toolpath/model'
import { machinePlanner } from '../toolpath/motion-time'
import { toolpathStats } from '../toolpath/stats'
import {
  aidOf,
  aidPlacementFindings,
  faceToSetup,
  isLaserMark,
  isLineMark,
  markDiameter,
  markEnds,
  partGeometry,
  setupXY,
  stockSizeOf,
} from './aids'
import { setupZero } from './alignment'
import type { AidDTO } from './alignment.dto'
import type { PlanWarning } from './checks'
import { cutTest } from './cut'
import {
  clipSegment,
  fillParams,
  laserDrawing,
  strokesOf,
  type FillParams,
  type LaserDrawing,
  type LaserPath,
} from './laser-work'
import { isLaserType } from './passes/model'
import { orderedPasses } from './passes/persisted'
import { toolpathReachFindings } from './placement'
import type { LoadedPlan } from './plan'
import type { LaserWork, PassDTO, PlanDTO, PlanOperationDTO, SetupDTO } from './plan.dto'
import { setupPosedSize } from './posed-size'
import { setupDirection } from './setups'
import type { Footprint } from './workholding/obstacles'
import { setupWorkholding } from './workholding/setup'
import { stickoutIssue } from './set-stickout'
import { toolStickout } from './stickout'
import { zHeadroomFindings } from './z-headroom'

/**
 * Distances of the way checks (mm). The library has no size of a laser module, so the module and
 * the spindle body are assumed: docs/modes/alignment.md#the-way-checks.
 */
export const LASER_CLEARANCE = {
  /** Kept above the stock and the workholding, and around the bodies below. */
  margin: 2,
  /** The spindle body at the nose: up to Ø 60. */
  noseRadius: 30,
  /** The laser module at its nozzle: up to 40 mm square. */
  moduleRadius: 20,
} as const

/** The plan without the laser's operations (the same object when it has none): what is milled. */
export function millingPlan(plan: LoadedPlan): LoadedPlan {
  const known = milling.get(plan)
  if (known !== undefined) return known
  const strip = (s: SetupDTO): SetupDTO =>
    s.operations.some(isLaserMark)
      ? {
          ...s,
          operations: s.operations.filter((o) => !isLaserMark(o)),
          passes: s.passes.filter((p) => !isLaserType(p.type)),
        }
      : s
  const setups = plan.setups.map(strip)
  const out = setups.every((s, i) => s === plan.setups[i])
    ? plan
    : { ...plan, dto: { ...plan.dto, setups } as PlanDTO, setups, withMarks: plan.setups }
  milling.set(plan, out)
  return out
}
const milling = new WeakMap<LoadedPlan, LoadedPlan>()

/** The setup's operations of the laser, in the order they are drawn. */
export const laserMarksOf = (setup: Pick<SetupDTO, 'operations'>): PlanOperationDTO[] =>
  setup.operations.filter(isLaserMark)

/** The laser of the plan's machine copy. */
export const planLaser = (plan: Pick<LoadedPlan, 'machine'>): Option<Laser> =>
  plan.machine.andThen((m) => m.laser)

/** What a mark runs with: the pass's own values, else its preset's. */
export interface LaserParams {
  /** Share of full power, 0 < p ≤ 1. */
  readonly power: number
  /** `S` of the program: the power on the laser's `minS..maxS`. */
  readonly s: number
  /** mm/min */
  readonly speed: number
  readonly passes: number
  /** mm lower after each pass. */
  readonly zStep: number
  readonly preset: string | undefined
  readonly air: 'M7' | 'M8' | undefined
}

/** The tool in the spindle while the laser marks: Z0 was taken with its tip. */
export interface CarriedTool {
  readonly planOperationId: string
  readonly snapshotId: string
  readonly name: string
  /** mm, the widest part of the tool itself */
  readonly radius: number
  /** mm below the nose; undefined: neither the plan nor the tool says. */
  readonly stickout: number | undefined
  /**
   * DF831: the setup mills nothing. `tool`: this tool is put in only to take Z0, its stickout's
   * field is the setup's `zeroStickout`; `leg`: the laser's leg takes Z0, no tool is in the spindle
   * and `stickout` is the focus below the nose (the "tip" is the focus).
   */
  readonly zeroing?: 'tool' | 'leg'
}

/** DF831: what takes Z0 in a setup that mills nothing, and whether the plan names a tool. */
export interface ZeroTool {
  readonly tool: CarriedTool
  /** The setup's `zeroTool` says it; false: the default, the laser's leg. */
  readonly set: boolean
}

/** A laser mark that can run. */
export interface LaserMark {
  readonly planOperationId: string
  readonly passId: string
  readonly name: string
  readonly laser: Laser
  readonly params: LaserParams
  readonly tool: CarriedTool
  /** The program stops before the head change for the tool to be taken out. */
  readonly toolOut: boolean
  /** The strokes on the surface, setup frame (mm): where the beam marks. */
  readonly strokes: readonly Segment[]
  /** What a laser pass draws; undefined for a witness mark. */
  readonly work?: LaserWork
  /** A laser fill's lines. */
  readonly fill?: FillParams
  /** The marked surface above the stock's up face (mm, 0 or less). */
  readonly surfaceZ: number
  /** Z of the program at the focus, first pass; it counts from the carried tool's tip. */
  readonly focusZ: number
  /** Z of the rapids between marks: tip and nozzle at the clearance height or above, never under the focus. */
  readonly travelZ: number
  /** The program's moves: the setup's WCS, the spindle axis and the carried tool's tip. */
  readonly toolpath: Toolpath
}

export interface LaserMarkResult {
  /** `None` with an error finding. */
  readonly mark: Option<LaserMark>
  /** The strokes on the surface (drawn with or without a runnable mark). */
  readonly strokes: readonly Segment[]
  readonly surfaceZ: number
  readonly findings: readonly PlanWarning[]
}

type Finding = Omit<PlanWarning, 'planOperationId'>

/** The least way (mm) from the focus up to the travel height: how far **Focus here** may raise it. */
const FOCUS_RAISE_MM = 2

const memo = portMemo<LoadedPlan, Map<string, LaserMarkResult>>()

/** Every laser mark of the plan by its plan operation (memoised per immutable plan). */
export function laserMarks(
  plan: LoadedPlan,
  port?: Region2dPort,
): ReadonlyMap<string, LaserMarkResult> {
  return memo(plan, port, () => {
    const out = new Map<string, LaserMarkResult>()
    for (const setup of plan.setups)
      for (const op of laserMarksOf(setup)) out.set(op.id, laserMark(plan, setup, op, port))
    return out
  })
}

/** The findings of the plan's laser marks (code `plan.laser`). */
export const laserFindings = (plan: LoadedPlan, port?: Region2dPort): PlanWarning[] =>
  [...laserMarks(plan, port).values()].flatMap((m) => m.findings)

/** The failure of a mark that cannot run: its error findings, first one first. */
export function laserError(m: LaserMarkResult, where = 'plan.laser'): AppError {
  const errors = m.findings.filter((f) => f.severity === 'error')
  return new AppError('plan.check', errors[0]?.message ?? 'the laser mark cannot run', {
    where,
    issues: errors.map((f) => ({
      path: [f.planOperationId ?? '', ...(f.field === undefined ? [] : [f.field])],
      rule: f.rule,
      message: f.message,
      params: f.params,
    })),
  })
}

function laserMark(
  plan: LoadedPlan,
  setup: SetupDTO,
  op: PlanOperationDTO,
  port: Region2dPort | undefined,
): LaserMarkResult {
  const findings: PlanWarning[] = []
  const found = (f: Finding) => findings.push({ ...f, planOperationId: op.id })
  const refuse = (
    rule: string,
    message: string,
    field: string,
    params: Readonly<Record<string, number | string>> = {},
  ) =>
    found({
      code: 'plan.laser',
      severity: 'error',
      field,
      rule,
      message,
      params: { setupId: setup.id, ...params },
    })
  const pass = setup.passes.find(
    (p) => isLaserType(p.type) && p.targets.some((t) => t.op === (op.tileOf ?? op.id)),
  )
  const aid = aidOf(op)
  const work = op.laser
  if (work === undefined && aid?.kind !== 'witnessMark')
    return { mark: None, strokes: [], surfaceZ: 0, findings }
  // a field of its own pass for a laser pass, the aid for a mark
  const field = work === undefined ? 'aid' : 'passes'
  const name =
    work === undefined
      ? aid!.name
      : `${work.label} · ${work.type === 'laserLine' ? 'laser line' : 'laser fill'}`
  let drawing: LaserDrawing
  let fill: FillParams | undefined
  if (work === undefined) {
    const mark = aid as Extract<AidDTO, { kind: 'witnessMark' }>
    for (const f of aidPlacementFindings(plan, setup, op, port)) found(f)
    const marked = laserStrokes(mark, setupXY(setup, stockSizeOf(plan)))
    drawing = {
      paths: marked.map((points) => ({ points, closed: false, lead: 0 })),
      probe: marked,
      step: 0.5,
      ...(marked.length > 0
        ? {}
        : { refusal: { rule: 'offStock', field, message: `${name} is beside the stock` } }),
    }
  } else {
    const head = plan.machine.andThen((m) => m.laser).mapOr<Laser | undefined>(undefined, (l) => l)
    const preset = head?.presets.find((p) => p.name === pass?.params.laserPreset)
    const values = fillParams(pass ?? { params: {} }, preset, head)
    const spot = head?.spotSize.mapOr(0, (q) => q.canonical) ?? 0
    drawing = laserDrawing(plan, setup, work, name, values, spot, port)
    if (work.type === 'laserFill') fill = values
  }
  const strokes = drawing.paths.flatMap(strokesOf)
  // a fill's lines end on the edge of its area: the surface is the area's, not the one beside it
  const inside = fill === undefined ? drawing.probe : ledOut(drawing.probe, -EDGE)
  const surface = surfaceAt(plan, setup, inside, drawing.step, port)
  if (surface.high - surface.low > 0.05)
    found({
      code: 'plan.laser',
      severity: 'warning',
      field,
      rule: 'uneven',
      message: `${name} crosses a step of ${r2(surface.high - surface.low)} mm: the laser is in focus on the upper surface only`,
      params: { setupId: setup.id, step: r2(surface.high - surface.low) },
    })
  const done = (mark: Option<LaserMark>): LaserMarkResult => ({
    mark,
    strokes,
    surfaceZ: surface.high,
    findings,
  })
  if (work?.refused !== undefined) {
    const [message, at] = REFUSED[work.refused]
    refuse(work.refused, `${name}: ${message}`, at)
    return done(None)
  }
  const noHead = plan.machine.andThen((m) => m.laser).isNone()
  // without a laser its spot and presets are not known either: say the cause, not what follows
  if (drawing.refusal !== undefined && !(noHead && drawing.refusal.rule === 'noInterval')) {
    const { rule, message, field: at, params } = drawing.refusal
    refuse(rule, message, at, params)
    return done(None)
  }
  if (pass === undefined || !pass.enabled) {
    refuse('untargeted', 'no pass draws this mark', 'passes')
    return done(None)
  }
  if (plan.machine.isNone()) {
    refuse('noHead', `${name} needs a machine with a laser head`, 'machine')
    return done(None)
  }
  const machine = plan.machine.unwrap()
  if (machine.laser.isNone()) {
    refuse(
      'noHead',
      `${machine.name} has no laser head: add one to the machine (Library › Machines › Laser), or ${work === undefined ? `cut ${name} with a V-bit` : `remove ${name}`}`,
      'machine',
      { machine: machine.name },
    )
    return done(None)
  }
  const laser = machine.laser.unwrap()
  const other = work === undefined ? '; use a V-bit' : ''
  if (setup.tile !== undefined || op.tileOf !== undefined)
    refuse('tiled', `${name}: the laser does not mark a tiled setup yet${other}`, field)
  if (setup.plane !== undefined)
    refuse('tilted', `${name}: the laser does not mark a tilted setup yet${other}`, field)
  const missing = [
    ...(laser.offset.isNone() ? ['offset'] : []),
    ...(laser.focusBelowNose.isNone() ? ['focusBelowNose'] : []),
  ]
  if (missing.length > 0)
    refuse(
      'unmeasured',
      `the ${missing.map((f) => (f === 'offset' ? 'offset' : 'focus height')).join(' and the ')} of ${laser.name} ${missing.length > 1 ? 'were' : 'was'} never measured: ${work === undefined ? 'the mark' : 'it'} would land in the wrong place or out of focus; measure and enter ${missing.length > 1 ? 'them' : 'it'} in the machine`,
      'machine',
      { missing: missing.join(',') },
    )
  const params = resolveParams(laser, pass, name)
  if (params.isErr())
    for (const e of params.unwrapErr()) refuse(e.rule, e.message, e.field, e.params)
  // DF831: a setup that mills nothing counts from its zeroing tool instead
  const nothing = millsNothing(setup)
  const carried =
    carriedTool(plan, setup, port) ?? (nothing ? zeroToolOf(plan, setup, port)?.tool : undefined)
  if (carried === undefined)
    refuse(
      'noZero',
      nothing
        ? `${name}: ${setup.name} mills nothing and nothing takes Z0`
        : `${name}: ${setup.name} cuts nothing before the laser, so no tool has taken Z0: the focus height is unknown`,
      'setup',
    )
  // DF945: a milled tool's is checked with its operation
  const zeroing = carried?.zeroing === 'tool' ? setup.zeroTool : undefined
  if (zeroing?.stickout !== undefined && carried?.stickout !== undefined) {
    const issue = stickoutIssue(carried.stickout, plan.tools.get(zeroing.tool), plan.machine, [
      'zeroStickout',
    ])
    if (issue !== undefined)
      refuse(
        issue.rule,
        `${name}: the stickout set for ${carried.name}, ${r2(carried.stickout)} mm, can't be used: ${issue.message}`,
        'setup',
        { stickout: carried.stickout },
      )
  }
  if (
    findings.some((f) => f.severity === 'error') ||
    params.isErr() ||
    // the leg's focus was never measured (`unmeasured` above)
    carried?.stickout === undefined
  )
    return done(None)
  const run = params.unwrap()
  const nose = laser.focusBelowNose.unwrap().canonical
  const off: Vec2 = [laser.offset.unwrap().x.canonical, laser.offset.unwrap().y.canonical]
  const lower = (run.passes - 1) * run.zStep
  // DF831: with the leg no tool is in the spindle, and none is to be taken out
  const leg = carried.zeroing === 'leg'
  const toolOut =
    !leg &&
    (work === undefined
      ? aid?.kind === 'witnessMark' && aid.toolOut === true
      : pass.params.toolOut === 'on')
  for (const f of wayFindings(plan, setup, {
    name,
    laser,
    strokes: ledOut(drawing.probe, fill?.overscan ?? 0),
    step: drawing.step,
    field,
    off,
    surface: surface.high,
    noseZ: surface.high + nose - lower,
    nozzleZ: laser.focusDistance.map((d) => surface.high + d.canonical - lower),
    tool: carried,
    stickout: carried.stickout,
    toolOut: toolOut || leg,
    port,
  }))
    found(f)
  if (findings.some((f) => f.severity === 'error')) return done(None)
  const focusZ = r4(surface.high + nose - carried.stickout)
  // the nozzle clears what the tool's tip clears: how far it is below the tip (its height over the
  // focus, or the focus itself while that is not entered); always above the focus, or Run could
  // not tell the two apart and its focus steps would be off (laser-stretch.ts)
  const below = nose - carried.stickout - laser.focusDistance.mapOr(0, (q) => q.canonical)
  const { clearance } = setupWorkholding(setup, plan)
  const travelZ = r4(Math.max(clearance, clearance + below, focusZ + FOCUS_RAISE_MM))
  const zero = setupZero(plan, setup, port)
  const toWcs = (p: Vec2): Vec2 => [r4(p[0] - zero[0] - off[0]), r4(p[1] - zero[1] - off[1])]
  const toolpath = laserToolpath(op.id, pass.type, machine, carried, run, {
    focusZ,
    travelZ,
    // a mark's strokes keep their order in every pass, other work runs back along itself
    order: work === undefined ? 'kept' : 'back',
    paths: drawing.paths.map((p) => {
      const points = p.points.map(toWcs)
      if (p.lead === 0) return { points, closed: p.closed }
      const [a, b] = ledOut([[p.points[0]!, p.points.at(-1)!]], p.lead)[0]!
      return { points, closed: p.closed, from: toWcs(a), to: toWcs(b) }
    }),
  })
  // its reach on the machine, as the milled toolpaths' (the spindle axis moves by the offset),
  // the dark runs beside the lines included
  const lo: [number, number, number] = [Infinity, Infinity, Infinity]
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (const p of toolpath.passes)
    for (const m of p.moves) {
      if (m.kind === 'drill') continue
      for (const k of [0, 1, 2] as const) {
        lo[k] = Math.min(lo[k], m.to[k])
        hi[k] = Math.max(hi[k], m.to[k])
      }
    }
  findings.push(
    ...toolpathReachFindings(machine, setup, zero, [
      {
        planOperationId: op.id,
        label: name,
        lo: lo.slice(0, 2),
        hi: hi.slice(0, 2),
      },
    ]),
    ...zHeadroomFindings(machine, {
      setupId: setup.id,
      clearance: travelZ,
      stockThickness: setupPosedSize(plan, setup).z[1],
      tools: [
        {
          planOperationId: op.id,
          toolName: `${laser.name} over ${carried.name}`,
          stickout: carried.stickout,
          zMin: lo[2],
          laser: true,
        },
      ],
    }),
  )
  if (findings.some((f) => f.severity === 'error')) return done(None)
  return done(
    Some({
      planOperationId: op.id,
      passId: pass.id,
      name,
      laser,
      params: run,
      tool: carried,
      toolOut,
      strokes,
      ...(work === undefined ? {} : { work }),
      ...(fill === undefined ? {} : { fill }),
      surfaceZ: surface.high,
      focusZ,
      travelZ,
      toolpath,
    }),
  )
}

/** Why a laser pass can't be drawn whatever the laser is (passes/laser.ts), and its field. */
const REFUSED: Readonly<Record<NonNullable<LaserWork['refused']>, readonly [string, string]>> = {
  cutToo: [
    'it is milled too, which takes the drawn line away: switch one of the passes off',
    'passes',
  ],
  throughFill: [
    'the pocket goes through, so there is no floor to draw on: switch its cut off',
    'passes',
  ],
  keepsCut: [
    'other operations start from its cut, so the laser cannot take its place: cut it, or change them in the design',
    'passes',
  ],
}

/** mm: how far inside a fill's area its surface is read; under half its shortest line. */
const EDGE = 0.004

/** The lines longer by `d` at both ends: the dark run of the overscan (shorter by a negative one). */
const ledOut = (lines: readonly Segment[], d: number): readonly Segment[] =>
  d === 0
    ? lines
    : lines.map(([a, b]) => {
        const l = Math.hypot(b[0] - a[0], b[1] - a[1])
        const u: Vec2 = [((b[0] - a[0]) / l) * d, ((b[1] - a[1]) / l) * d]
        return [
          [a[0] - u[0], a[1] - u[1]],
          [b[0] + u[0], b[1] + u[1]],
        ]
      })

const r2 = (v: number) => Math.round(v * 100) / 100
const r4 = (v: number) => Math.round(v * 1e4) / 1e4 || 0

/** What a laser mark burns (setup frame), for the views: the strokes of its check and toolpath. */
export const laserStrokes = (
  aid: Parameters<typeof markEnds>[0],
  size: readonly [number, number],
): readonly Segment[] => onStock(markStrokes(aid), size)

/** A spot is a cross of its size, a line one stroke (setup frame). */
function markStrokes(aid: Parameters<typeof markEnds>[0]): readonly Segment[] {
  const [a, b] = markEnds(aid)
  if (isLineMark(aid)) return [[a, b]]
  const h = markDiameter(aid) / 2
  return [
    [
      [a[0] - h, a[1]],
      [a[0] + h, a[1]],
    ],
    [
      [a[0], a[1] - h],
      [a[0], a[1] + h],
    ],
  ]
}

/**
 * The parts of the strokes on the stock's up face: a line runs past the edge for a V-bit's notch,
 * the beam stops there and never reaches the base beside the stock.
 */
const onStock = (
  strokes: readonly Segment[],
  size: readonly [number, number],
): readonly Segment[] =>
  strokes.flatMap((x) => [clipSegment(x, size)].filter((c) => c !== undefined))

/** Points along the strokes, `step` apart or closer. */
function samples(strokes: readonly Segment[], step: number): Vec2[] {
  return strokes.flatMap(([a, b]) => {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step))
    return Array.from({ length: n + 1 }, (_, i): Vec2 => [
      a[0] + ((b[0] - a[0]) * i) / n,
      a[1] + ((b[1] - a[1]) * i) / n,
    ])
  })
}

/**
 * The surface under the strokes (mm above the stock's up face): what this setup's facings and
 * pockets left there.
 */
function surfaceAt(
  plan: LoadedPlan,
  setup: SetupDTO,
  strokes: readonly Segment[],
  step: number,
  port: Region2dPort | undefined,
): { high: number; low: number } {
  const at = samples(strokes, step)
  if (at.length === 0) return { high: 0, low: 0 }
  const areas = cutAreas(plan, setup, port)
  let high = -Infinity
  let low = Infinity
  for (const p of at) {
    const z = -(areas.find((a) => a.rings === undefined || within(p, a.rings))?.depth ?? 0) || 0
    high = Math.max(high, z)
    low = Math.min(low, z)
  }
  return { high, low }
}

/**
 * What the setup's facings and pockets take from its up face, deepest first: the area (setup
 * frame, holes as rings of their own; undefined: the whole face) and the depth.
 */
function cutAreas(
  plan: LoadedPlan,
  setup: SetupDTO,
  port: Region2dPort | undefined,
): { depth: number; rings: readonly (readonly Vec2[])[] | undefined }[] {
  const dir = setupDirection(setup)
  const place = faceToSetup(plan, setup, dir)!
  type Area = ReturnType<typeof cutAreas>[number]
  return (partGeometry(plan, port)?.operations ?? [])
    .flatMap((g): Area[] => {
      if ((g.direction ?? '+z') !== dir) return []
      if (g.kind === 'facing' && g.region === undefined)
        return [{ depth: g.depth, rings: undefined }]
      const pocket = g.kind === 'pocket' && g.roughing !== true ? pocketRegion(g) : undefined
      const o = g.kind === 'facing' ? shapeOutline(g.region!) : undefined
      const region = pocket?.region ?? (o?.kind === 'region' ? o.region : undefined)
      if (region === undefined) return []
      return [
        {
          depth: pocket === undefined ? (g as { depth: number }).depth : pocket.depth - pocket.onZ,
          rings: regionLoops(region).map((l) =>
            flattenLoop(l, 'grow').points.map((p) => place([p[0], p[1]])),
          ),
        },
      ]
    })
    .filter((a) => a.depth > 1e-9)
    .sort((a, b) => b.depth - a.depth)
}

/** Whether `p` is inside the rings (even-odd: not in a hole). */
function within(p: Vec2, rings: readonly (readonly Vec2[])[]): boolean {
  let inside = false
  for (const r of rings)
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [a, b] = [r[i]!, r[j]!]
      if (a[1] > p[1] !== b[1] > p[1])
        if (p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside
    }
  return inside
}

interface ParamsError {
  readonly rule: string
  readonly field: string
  readonly message: string
  readonly params?: Readonly<Record<string, number | string>>
}

/** The pass's values, else its preset's; DFYOM never makes up a power or a speed. */
function resolveParams(
  laser: Laser,
  pass: PassDTO,
  name: string,
): Result<LaserParams, readonly ParamsError[]> {
  const errors: ParamsError[] = []
  const own = pass.params
  let preset: LaserPreset | undefined
  if (own.laserPreset !== undefined) {
    preset = laser.presets.find((p) => p.name === own.laserPreset)
    if (preset === undefined)
      errors.push({
        rule: 'unknownPreset',
        field: 'strategy.laserPreset',
        message: `${laser.name} has no preset "${own.laserPreset}"`,
        params: { preset: own.laserPreset },
      })
  }
  const canonical = (dto: Parameters<typeof Quantity.fromDTO>[0] | undefined) =>
    dto === undefined ? undefined : Quantity.fromDTO(dto).mapOr(undefined, (q) => q.canonical)
  const power = own.power === undefined ? preset?.power.canonical : own.power / 100
  const speed = canonical(own.speed) ?? preset?.speed.canonical
  const lacks = [
    ...(power === undefined ? ['power'] : []),
    ...(speed === undefined ? ['speed'] : []),
  ]
  if (lacks.length > 0 && errors.length === 0)
    errors.push({
      rule: 'noParams',
      field: `strategy.${lacks[0]!}`,
      message: `${name}: enter its ${lacks.join(' and ')}, or choose a laser preset`,
      params: { missing: lacks.join(',') },
    })
  if (power === undefined || speed === undefined || errors.length > 0) return Err(errors)
  const maxS = laser.control.maxS.canonical
  const minS = laser.control.minS.canonical
  const s = Math.round(power * maxS)
  if (!(power > 0) || power > 1 || s > maxS || s < Math.max(minS, 1))
    return Err([
      {
        rule: 'laserRange',
        field: 'strategy.power',
        message: `${name}: ${r2(power * 100)} % is S${s}, outside the laser's S${minS} to S${maxS}`,
        params: { power: r2(power * 100), s, minS, maxS },
      },
    ])
  if (!(speed > 0))
    return Err([
      {
        rule: 'laserSpeed',
        field: 'strategy.speed',
        message: `${name}: the speed must be more than 0`,
      },
    ])
  const zStep =
    canonical(own.zStepPerPass) ?? preset?.zStepPerPass.mapOr<number>(0, (q) => q.canonical) ?? 0
  // the way checks stand at the last run, the lowest: a rising focus would pass them unseen
  if (!(zStep >= 0))
    return Err([
      {
        rule: 'laserStep',
        field: 'strategy.zStepPerPass',
        message: `${name}: the focus step must be 0 or more: every run lowers the focus`,
        params: { zStepPerPass: r2(zStep) },
      },
    ])
  return Ok({
    power,
    s,
    speed,
    passes: own.passes ?? preset?.passes ?? 1,
    zStep,
    preset: preset?.name,
    air: preset?.airAssist === true ? laser.airAssist.mapOr(undefined, (a) => a) : undefined,
  })
}

/** The tool of the setup's last milling pass: the laser's Z counts from its tip. */
function carriedTool(
  plan: LoadedPlan,
  setup: SetupDTO,
  port: Region2dPort | undefined,
): CarriedTool | undefined {
  return milledTool(plan, setup, orderedPasses(setup).toReversed(), port)
}

/** The tool of the first of `passes` that mills an operation not cut yet. */
function milledTool(
  plan: LoadedPlan,
  setup: SetupDTO,
  passes: readonly PassDTO[],
  port: Region2dPort | undefined,
): CarriedTool | undefined {
  const isCut = cutTest(plan.dto.design.part)
  const byId = new Map(setup.operations.map((o) => [o.id, o]))
  for (const p of passes) {
    if (isLaserType(p.type) || !p.enabled) continue
    const op = byId.get(p.targets.at(-1)?.op ?? '')
    if (op === undefined || isCut(op)) continue
    const snapshotId = p.tool ?? op.tool
    const tool = snapshotId === undefined ? undefined : plan.tools.get(snapshotId)
    // an operation without a tool is an error of its own (`noTool`)
    if (snapshotId === undefined || tool === undefined) return undefined
    return carriedOf(plan, op.id, snapshotId, tool, port)
  }
  return undefined
}

const carriedOf = (
  plan: LoadedPlan,
  planOperationId: string,
  snapshotId: string,
  tool: Tool,
  port: Region2dPort | undefined,
): CarriedTool => ({
  planOperationId,
  snapshotId,
  name: tool.name,
  radius: toolRadius(tool),
  // DF945: the plan's; a tool put in only to take Z0 cuts nothing: its min unless set
  stickout: toolStickout(plan, snapshotId, port).mapOr<number | undefined>(
    undefined,
    (s) => s.stickout,
  ),
})

/**
 * DF831: whether the setup cuts nothing: no enabled pass but the laser's (its drawn operations
 * only, or nothing at all). Its laser work counts from the zeroing tool (`zeroToolOf`).
 */
export const millsNothing = (setup: Pick<SetupDTO, 'passes'>): boolean =>
  !setup.passes.some((p) => p.enabled && !isLaserType(p.type))

/** DF831: the setup mills nothing and has laser work: its Z0 is its zeroing tool's. */
export const laserOnly = (setup: Pick<SetupDTO, 'passes'>): boolean =>
  millsNothing(setup) && setup.passes.some((p) => p.enabled && isLaserType(p.type))

/**
 * DF831: what takes Z0 in a setup that mills nothing (docs/modes/laser-passes.md#a-setup-that-mills-nothing-df831):
 * the setup's `zeroTool`, a tool put in only to zero Z; else the laser's leg (the user's decision,
 * 2026-12-14): flipped down onto the stock it holds the module at its focus height, Z is zeroed
 * there and the leg goes up. Taken as a tool whose tip is the focus (stickout = `focusBelowNose`),
 * so the heights count as from a milled Z0 and Z0 is the surface. Undefined: the plan has no laser.
 */
export function zeroToolOf(
  plan: LoadedPlan,
  setup: SetupDTO,
  port?: Region2dPort,
): ZeroTool | undefined {
  const own = setup.zeroTool
  const tool = own === undefined ? undefined : plan.tools.get(own.tool)
  if (own !== undefined && tool !== undefined)
    return {
      set: true,
      tool: {
        ...carriedOf(plan, '', own.tool, tool, port),
        zeroing: 'tool',
      },
    }
  return planLaser(plan)
    .map<ZeroTool | undefined>((laser) => ({
      set: false,
      tool: {
        planOperationId: '',
        snapshotId: '',
        name: laser.name,
        radius: 0,
        stickout: laser.focusBelowNose.mapOr<number | undefined>(undefined, (q) => q.canonical),
        zeroing: 'leg',
      },
    }))
    .unwrapOr(undefined)
}

/**
 * DF945: whether a laser's focus counts from the tip of tool copy `toolId` at this stickout (mm),
 * in any setup of the plan: a tool put in for one setup may stay in for the laser's, so wherever
 * it is installed its stickout is exact, not "about". Nothing measures it: a tool set longer or
 * shorter puts the laser out of focus by as much. Not the laser's leg, which is no tool.
 * Doc: docs/modes/plan-v0.1.md#stickout-in-the-plan-df945
 */
export function focusCountsFrom(
  plan: LoadedPlan,
  toolId: string,
  stickout: number,
  port?: Region2dPort,
): boolean {
  // the milling view's setups have no laser work to ask about
  return (plan.withMarks ?? plan.setups).some((setup) => {
    if (!setup.passes.some((p) => p.enabled && isLaserType(p.type))) return false
    const tool = millsNothing(setup)
      ? zeroToolOf(plan, setup, port)?.tool
      : carriedTool(plan, setup, port)
    return (
      tool !== undefined &&
      tool.zeroing !== 'leg' &&
      tool.snapshotId === toolId &&
      tool.stickout !== undefined &&
      Math.abs(tool.stickout - stickout) < 1e-6
    )
  })
}

const toolRadius = (tool: Tool): number =>
  Math.max(
    tool.diameter.canonical,
    tool.shankDiameter.mapOr(0, (q) => q.canonical),
  ) / 2

export interface Way {
  readonly name: string
  readonly laser: Laser
  readonly strokes: readonly Segment[]
  /** How far apart the strokes and their checked points may be (mm); default 0.5. */
  readonly step?: number
  /** The field of its findings; default a mark's aid. */
  readonly field?: string
  readonly off: Vec2
  readonly surface: number
  /** The nose and the nozzle at the lowest pass (mm above the stock's up face). */
  readonly noseZ: number
  readonly nozzleZ: Option<number>
  readonly tool: CarriedTool
  readonly stickout: number
  readonly toolOut: boolean
  readonly port: Region2dPort | undefined
}

/**
 * Whether the tool, the spindle nose and the laser module pass over the stock and the workholding
 * while the laser is at its focus height (docs/modes/alignment.md#the-way-checks).
 */
export function wayFindings(plan: LoadedPlan, setup: SetupDTO, w: Way): Finding[] {
  const out: Finding[] = []
  const { margin, noseRadius, moduleRadius } = LASER_CLEARANCE
  const step = w.step ?? 0.5
  const at = samples(w.strokes, step)
  // a coarser look keeps more distance
  const more = step - 0.5
  const spindle = at.map((p): Vec2 => [p[0] - w.off[0], p[1] - w.off[1]])
  const tipZ = w.noseZ - w.stickout
  const [L, W] = setupXY(setup, stockSizeOf(plan))
  const thickness = setupWorkholding(setup, plan).stock.thickness
  const faced = wholeFacing(plan, setup, w.port)
  const overStock = (ps: readonly Vec2[], r: number) =>
    ps.some((p) => p[0] > -r && p[0] < L + r && p[1] > -r && p[1] < W + r)
  /** The highest surface of the stock, or the base beside it, under a body. */
  const under = (ps: readonly Vec2[], r: number) =>
    overStock(ps, r + margin + more) ? -faced : -thickness
  const base = { code: 'plan.laser', severity: 'error', field: w.field ?? 'aid' } as const
  if (!w.toolOut) {
    const low = under(spindle, w.tool.radius)
    const longest = r2(Math.floor((w.noseZ - low - margin) * 10) / 10)
    if (tipZ < low + margin - 1e-9)
      out.push({
        ...base,
        rule: 'toolInTheWay',
        message:
          `${w.name}: ${w.tool.name} sticks out ${r2(w.stickout)} mm and would reach Z ${r2(tipZ)} mm beside the laser, less than ${margin} mm above the stock or its base (Z ${r2(low)} mm). ` +
          (longest > 0 ? `Use a stickout of ${longest} mm at most, or take` : 'Take') +
          ' the tool out before the laser marks (toolOut)',
        params: {
          setupId: setup.id,
          tool: w.tool.name,
          stickout: r2(w.stickout),
          tipZ: r2(tipZ),
          surfaceZ: r2(low),
          maxStickout: Math.max(0, longest),
        },
      })
  }
  const bodies = [
    ...(w.toolOut ? [] : [{ what: 'the tool', ps: spindle, r: w.tool.radius, z: tipZ }]),
    { what: 'the spindle nose', ps: spindle, r: noseRadius, z: w.noseZ },
    ...w.nozzleZ.mapOr<{ what: string; ps: Vec2[]; r: number; z: number }[]>([], (z) => [
      { what: 'the laser module', ps: at, r: moduleRadius, z },
    ]),
  ]
  for (const b of bodies) {
    if (b.what === 'the tool') continue
    const low = under(b.ps, b.r)
    if (b.z >= low + margin - 1e-9) continue
    out.push({
      ...base,
      rule: 'headInTheWay',
      message: `${w.name}: ${b.what} would be at Z ${r2(b.z)} mm, less than ${margin} mm above the stock or its base (Z ${r2(low)} mm): check the focus height of ${w.laser.name}`,
      params: { setupId: setup.id, body: b.what, z: r2(b.z), surfaceZ: r2(low) },
    })
  }
  const holding = setupWorkholding(setup, plan)
  const names = new Map(holding.items.map((i) => [i.id, i.name]))
  for (const prism of holding.prisms) {
    const hit = bodies.find(
      (b) =>
        prism.zMax + margin > b.z + 1e-9 &&
        b.ps.some((p) => near(p, prism.footprint, b.r + margin + more)),
    )
    if (hit === undefined) continue
    const item = names.get(prism.itemId) ?? 'the workholding'
    out.push({
      ...base,
      rule: 'clampInTheWay',
      message: `${w.name}: ${hit.what} at Z ${r2(hit.z)} mm would come within ${margin} mm of ${item} (top at Z ${r2(prism.zMax)} mm): move the ${w.field === undefined || w.field === 'aid' ? 'mark or the ' : ''}item`,
      params: {
        setupId: setup.id,
        itemId: prism.itemId,
        item,
        body: hit.what,
        z: r2(hit.z),
        top: r2(prism.zMax),
      },
    })
  }
  // (a surface below the stock's top: the module may reach into a pocket)
  const deep = w.surface < -faced - 0.05
  if (w.nozzleZ.isNone() && (holding.prisms.length > 0 || deep))
    out.push({
      ...base,
      severity: 'warning',
      field: 'machine',
      rule: 'nozzleUnchecked',
      message: `the distance from the nozzle of ${w.laser.name} to its focus is not entered: the laser module is not checked against ${deep ? 'the stock around it' : 'the workholding'}`,
      params: { setupId: setup.id },
    })
  return out
}

/** How deep a whole-face facing lowered the setup's up face (mm, 0 without one). */
const wholeFacing = (plan: LoadedPlan, setup: SetupDTO, port: Region2dPort | undefined): number =>
  Math.max(
    0,
    ...(partGeometry(plan, port)?.operations ?? []).flatMap((g) =>
      g.kind === 'facing' &&
      g.region === undefined &&
      (g.direction ?? '+z') === setupDirection(setup)
        ? [g.depth]
        : [],
    ),
  )

/** Whether `p` is inside the footprint or within `r` of it. */
function near(p: Vec2, f: Footprint, r: number): boolean {
  if (f.kind === 'circle') return Math.hypot(p[0] - f.center[0], p[1] - f.center[1]) < f.radius + r
  let inside = false
  let distance = Infinity
  f.points.forEach((a, i) => {
    const b = f.points[(i + 1) % f.points.length]!
    if (a[1] > p[1] !== b[1] > p[1])
      if (p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside
    const d: Vec2 = [b[0] - a[0], b[1] - a[1]]
    const l2 = d[0] * d[0] + d[1] * d[1]
    const t =
      l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2))
    distance = Math.min(distance, Math.hypot(p[0] - a[0] - t * d[0], p[1] - a[1] - t * d[1]))
  })
  return inside || distance < r
}

/** A run of the beam in the setup's WCS, the spindle axis; `from` and `to`: its dark ends. */
interface WcsPath extends Pick<LaserPath, 'points' | 'closed'> {
  readonly from?: Vec2
  readonly to?: Vec2
}

const backwards = (p: WcsPath): WcsPath => ({
  ...p,
  points: p.points.toReversed(),
  ...(p.from === undefined || p.to === undefined ? {} : { from: p.to, to: p.from }),
})

/**
 * The moves of one mark or laser pass: over it at the travel height, down to the focus, each run
 * of the beam as feeds and the way between runs as a rapid (dark), every pass `zStep` lower, and
 * up again. Feeds with the role `cut` burn; a fill's line has a dark feed (`leadIn`, `leadOut`:
 * S0) before and after it. A Z move is always a rapid: a feed along Z would burn at a standstill.
 */
function laserToolpath(
  planOperationId: string,
  passId: string,
  machine: Machine,
  tool: CarriedTool,
  run: LaserParams,
  at: {
    readonly focusZ: number
    readonly travelZ: number
    readonly order: 'kept' | 'back'
    readonly paths: readonly WcsPath[]
  },
): Toolpath {
  const xyz = (p: Vec2, z: number): Vec3 => [p[0], p[1], z]
  const passes: Pass[] = []
  // every second pass runs back: the way to the next run stays short
  const back =
    at.order === 'kept'
      ? at.paths.map(backwards)
      : at.paths.toReversed().map((p) => (p.closed ? p : backwards(p)))
  let last: Vec2 | undefined
  for (let k = 0; k < run.passes; k++) {
    const z = r4(at.focusZ - k * run.zStep)
    const moves: Move[] = []
    ;(k % 2 === 0 ? at.paths : back).forEach((p, i) => {
      const from = p.from ?? p.points[0]!
      if (last === undefined)
        moves.push({ kind: 'rapid', to: xyz(from, at.travelZ), role: 'traverse' })
      else if (from[0] !== last[0] || from[1] !== last[1])
        moves.push({
          kind: 'rapid',
          to: xyz(from, i === 0 ? r4(z + run.zStep) : z),
          role: 'traverse',
        })
      if (i === 0 && (k === 0 || run.zStep > 0))
        moves.push({ kind: 'rapid', to: xyz(from, z), role: 'approach' })
      last = from
      const feed = (to: Vec2, role: 'leadIn' | 'cut' | 'leadOut') => {
        if (last![0] === to[0] && last![1] === to[1]) return
        moves.push({ kind: 'line', to: xyz(to, z), feed: run.speed, role })
        last = to
      }
      if (p.from !== undefined) feed(p.points[0]!, 'leadIn')
      for (const q of p.points.slice(1)) feed(q, 'cut')
      if (p.to !== undefined) feed(p.to, 'leadOut')
    })
    if (k === run.passes - 1)
      moves.push({ kind: 'rapid', to: xyz(last!, at.travelZ), role: 'retract' })
    passes.push({ kind: 'finish', passId, moves })
  }
  const rates = [
    machine.maxFeedRate.x.canonical,
    machine.maxFeedRate.y.canonical,
    machine.maxFeedRate.z.canonical,
  ] as const
  return {
    planOperationId,
    tool: tool.snapshotId,
    spindleSpeed: 0,
    passes,
    stats: toolpathStats(passes, rates, machinePlanner(machine)),
  }
}
