/**
 * Laser witness marks (DF234 LZ4): marks of a setup the machine's laser head draws after its last
 * cut. They have no tool, so they are no machining operation: `LoadedPlan.operations` leaves them
 * out (as it does tile copies) and everything that cuts, measures or holds never sees them. This
 * module resolves them: power and speed (the pass's, else its laser preset's), the moves in the
 * setup's WCS with the laser's offset and focus taken out, and the checks that refuse a mark whose
 * place, focus height or way is not known. Nothing is guessed: a value never measured is an error.
 * Derived, never stored. Pure, headless.
 * Doc: docs/modes/alignment.md#laser-witness-marks
 */
import { AppError } from '../../shared/errors/app-error'
import { Err, None, Ok, Some, type Option, type Result } from '../../shared/result'
import type { Region2dPort } from '../geometry/2d/port'
import { portMemo } from '../geometry/2d/traps'
import type { Vec2, Vec3 } from '../geometry/model'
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
  clearedAt,
  isLaserMark,
  isLineMark,
  markDiameter,
  markEnds,
  partGeometry,
  setupXY,
  stockSizeOf,
} from './aids'
import { setupZero } from './alignment'
import type { PlanWarning } from './checks'
import { cutTest } from './cut'
import { orderedPasses } from './passes/persisted'
import { toolpathReachFindings } from './placement'
import type { LoadedPlan } from './plan'
import type { PassDTO, PlanDTO, PlanOperationDTO, SetupDTO } from './plan.dto'
import { setupPosedSize } from './posed-size'
import { setupDirection } from './setups'
import type { Footprint } from './workholding/obstacles'
import { setupWorkholding } from './workholding/setup'
import { zHeadroomFindings } from './z-headroom'

/** The pass that draws a laser mark. */
export const LASER_PASS = 'laserMark'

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

/** The plan without its laser marks (the same object when it has none): what is milled. */
export function millingPlan(plan: LoadedPlan): LoadedPlan {
  const known = milling.get(plan)
  if (known !== undefined) return known
  const strip = (s: SetupDTO): SetupDTO =>
    s.operations.some(isLaserMark)
      ? {
          ...s,
          operations: s.operations.filter((o) => !isLaserMark(o)),
          passes: s.passes.filter((p) => p.type !== LASER_PASS),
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

/** The setup's laser marks, in the order they are drawn. */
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
  readonly strokes: readonly (readonly [Vec2, Vec2])[]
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
  readonly strokes: readonly (readonly [Vec2, Vec2])[]
  readonly surfaceZ: number
  readonly findings: readonly PlanWarning[]
}

type Finding = Omit<PlanWarning, 'planOperationId'>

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
  const aid = aidOf(op)
  if (aid?.kind !== 'witnessMark') return { mark: None, strokes: [], surfaceZ: 0, findings }
  const { name } = aid
  for (const f of aidPlacementFindings(plan, setup, op, port)) found(f)
  const strokes = laserStrokes(aid, setupXY(setup, stockSizeOf(plan)))
  const surface = surfaceAt(plan, setup, strokes, port)
  if (surface.high - surface.low > 0.05)
    found({
      code: 'plan.laser',
      severity: 'warning',
      field: 'aid',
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
  if (strokes.length === 0) {
    refuse('offStock', `${name} is beside the stock`, 'aid')
    return done(None)
  }
  const pass = setup.passes.find(
    (p) => p.type === LASER_PASS && p.targets.some((t) => t.op === op.id),
  )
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
      `${machine.name} has no laser head: add one to the machine (Library › Machines › Laser), or cut ${name} with a V-bit`,
      'machine',
      { machine: machine.name },
    )
    return done(None)
  }
  const laser = machine.laser.unwrap()
  if (setup.tile !== undefined || op.tileOf !== undefined)
    refuse('tiled', `${name}: the laser does not mark a tiled setup yet; use a V-bit`, 'aid')
  if (setup.plane !== undefined)
    refuse('tilted', `${name}: the laser does not mark a tilted setup yet; use a V-bit`, 'aid')
  const missing = [
    ...(laser.offset.isNone() ? ['offset'] : []),
    ...(laser.focusBelowNose.isNone() ? ['focusBelowNose'] : []),
  ]
  if (missing.length > 0)
    refuse(
      'unmeasured',
      `the ${missing.map((f) => (f === 'offset' ? 'offset' : 'focus height')).join(' and the ')} of ${laser.name} ${missing.length > 1 ? 'were' : 'was'} never measured: the mark would land in the wrong place or out of focus; measure and enter ${missing.length > 1 ? 'them' : 'it'} in the machine`,
      'machine',
      { missing: missing.join(',') },
    )
  const params = resolveParams(laser, pass, name)
  if (params.isErr())
    for (const e of params.unwrapErr()) refuse(e.rule, e.message, e.field, e.params)
  const carried = carriedTool(plan, setup)
  if (carried === undefined)
    refuse(
      'noZero',
      `${name}: ${setup.name} cuts nothing before its laser marks, so no tool has taken Z0: the focus height is unknown`,
      'setup',
    )
  else if (carried.stickout === undefined)
    refuse(
      'stickoutUnknown',
      `${name}: the focus height counts from the tip of ${carried.name}, and its stickout is not set: measure it and enter it`,
      'stickout',
      { tool: carried.name, operationId: carried.planOperationId },
    )
  if (
    findings.some((f) => f.severity === 'error') ||
    params.isErr() ||
    carried?.stickout === undefined
  )
    return done(None)
  const run = params.unwrap()
  const nose = laser.focusBelowNose.unwrap().canonical
  const off: Vec2 = [laser.offset.unwrap().x.canonical, laser.offset.unwrap().y.canonical]
  const lower = (run.passes - 1) * run.zStep
  const toolOut = aid.toolOut === true
  for (const f of wayFindings(plan, setup, {
    name,
    laser,
    strokes,
    off,
    surface: surface.high,
    noseZ: surface.high + nose - lower,
    nozzleZ: laser.focusDistance.map((d) => surface.high + d.canonical - lower),
    tool: carried,
    stickout: carried.stickout,
    toolOut,
    port,
  }))
    found(f)
  if (findings.some((f) => f.severity === 'error')) return done(None)
  const focusZ = r4(surface.high + nose - carried.stickout)
  // the nozzle clears what the tool's tip clears: how far it is below the tip (its height over the
  // focus, or the focus itself while that is not entered)
  const below = nose - carried.stickout - laser.focusDistance.mapOr(0, (q) => q.canonical)
  const { clearance } = setupWorkholding(setup, plan)
  const travelZ = r4(Math.max(clearance, clearance + below, focusZ))
  const zero = setupZero(plan, setup, port)
  const toolpath = markToolpath(op.id, machine, carried, run, {
    focusZ,
    travelZ,
    strokes: strokes.map(
      (s) =>
        s.map((p): Vec2 => [r4(p[0] - zero[0] - off[0]), r4(p[1] - zero[1] - off[1])]) as [
          Vec2,
          Vec2,
        ],
    ),
  })
  // its reach on the machine, as the milled toolpaths' (the spindle axis moves by the offset)
  const flat = toolpath.passes.flatMap((p) =>
    p.moves.flatMap((m) => (m.kind === 'drill' ? [] : [m.to])),
  )
  const bound = (f: (...v: number[]) => number) => [0, 1].map((k) => f(...flat.map((p) => p[k]!)))
  findings.push(
    ...toolpathReachFindings(machine, setup, zero, [
      {
        planOperationId: op.id,
        label: name,
        lo: bound(Math.min),
        hi: bound(Math.max),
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
          zMin: Math.min(...flat.map((p) => p[2])),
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
      surfaceZ: surface.high,
      focusZ,
      travelZ,
      toolpath,
    }),
  )
}

const r2 = (v: number) => Math.round(v * 100) / 100
const r4 = (v: number) => Math.round(v * 1e4) / 1e4 || 0

/** What a laser mark burns (setup frame), for the views: the strokes of its check and toolpath. */
export const laserStrokes = (
  aid: Parameters<typeof markEnds>[0],
  size: readonly [number, number],
): readonly (readonly [Vec2, Vec2])[] => onStock(markStrokes(aid), size)

/** A spot is a cross of its size, a line one stroke (setup frame). */
function markStrokes(aid: Parameters<typeof markEnds>[0]): readonly (readonly [Vec2, Vec2])[] {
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
function onStock(
  strokes: readonly (readonly [Vec2, Vec2])[],
  size: readonly [number, number],
): readonly (readonly [Vec2, Vec2])[] {
  return strokes.flatMap(([a, b]) => {
    let [t0, t1] = [0, 1]
    for (const k of [0, 1] as const) {
      const d = b[k] - a[k]
      if (d === 0) {
        if (a[k] < 0 || a[k] > size[k]) return []
        continue
      }
      const [u, v] = [-a[k] / d, (size[k] - a[k]) / d]
      t0 = Math.max(t0, Math.min(u, v))
      t1 = Math.min(t1, Math.max(u, v))
    }
    const at = (t: number): Vec2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    return t1 - t0 > 1e-6 ? [[t0 === 0 ? a : at(t0), t1 === 1 ? b : at(t1)] as const] : []
  })
}

/** Points along the strokes, 0.5 mm apart or closer. */
function samples(strokes: readonly (readonly [Vec2, Vec2])[]): Vec2[] {
  return strokes.flatMap(([a, b]) => {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5))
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
  strokes: readonly (readonly [Vec2, Vec2])[],
  port: Region2dPort | undefined,
): { high: number; low: number } {
  const depths = cutDepths(plan, setup, port)
  const at = samples(strokes).map(
    (p) => -(depths.find((d) => clearedAt(plan, setup, p, 0, d, port)) ?? 0) || 0,
  )
  return at.length === 0 ? { high: 0, low: 0 } : { high: Math.max(...at), low: Math.min(...at) }
}

/** The depths the setup's facings and pockets go to from its up face, deepest first. */
function cutDepths(plan: LoadedPlan, setup: SetupDTO, port: Region2dPort | undefined): number[] {
  const dir = setupDirection(setup)
  const depths = (partGeometry(plan, port)?.operations ?? []).flatMap((g) =>
    (g.direction ?? '+z') !== dir
      ? []
      : g.kind === 'facing'
        ? [g.depth]
        : g.kind === 'pocket' && g.roughing !== true
          ? [g.depth - g.onZ]
          : [],
  )
  return [...new Set(depths.filter((d) => d > 1e-9))].sort((a, b) => b - a)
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
function carriedTool(plan: LoadedPlan, setup: SetupDTO): CarriedTool | undefined {
  const isCut = cutTest(plan.dto.design.part)
  const byId = new Map(setup.operations.map((o) => [o.id, o]))
  for (const p of orderedPasses(setup).toReversed()) {
    if (p.type === LASER_PASS || !p.enabled) continue
    const op = byId.get(p.targets.at(-1)?.op ?? '')
    if (op === undefined || isCut(op)) continue
    const snapshotId = p.tool ?? op.tool
    const tool = snapshotId === undefined ? undefined : plan.tools.get(snapshotId)
    // an operation without a tool is an error of its own (`noTool`)
    if (snapshotId === undefined || tool === undefined) return undefined
    return {
      planOperationId: op.id,
      snapshotId,
      name: tool.name,
      radius: toolRadius(tool),
      stickout: knownStickout(op, tool),
    }
  }
  return undefined
}

const toolRadius = (tool: Tool): number =>
  Math.max(
    tool.diameter.canonical,
    tool.shankDiameter.mapOr(0, (q) => q.canonical),
  ) / 2

/** The stickout the plan or the library tool states; never the flute length as a guess. */
function knownStickout(op: PlanOperationDTO, tool: Tool): number | undefined {
  const set = op.stickout === undefined ? undefined : Quantity.fromDTO(op.stickout)
  if (set?.isOk() === true) return set.unwrap().canonical
  return tool.stickout.mapOr<number | undefined>(undefined, (q) => q.canonical)
}

export interface Way {
  readonly name: string
  readonly laser: Laser
  readonly strokes: readonly (readonly [Vec2, Vec2])[]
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
  const at = samples(w.strokes)
  const spindle = at.map((p): Vec2 => [p[0] - w.off[0], p[1] - w.off[1]])
  const tipZ = w.noseZ - w.stickout
  const [L, W] = setupXY(setup, stockSizeOf(plan))
  const thickness = setupWorkholding(setup, plan).stock.thickness
  const faced = wholeFacing(plan, setup, w.port)
  const overStock = (ps: readonly Vec2[], r: number) =>
    ps.some((p) => p[0] > -r && p[0] < L + r && p[1] > -r && p[1] < W + r)
  /** The highest surface of the stock, or the base beside it, under a body. */
  const under = (ps: readonly Vec2[], r: number) =>
    overStock(ps, r + margin) ? -faced : -thickness
  const base = { code: 'plan.laser', severity: 'error', field: 'aid' } as const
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
        b.ps.some((p) => near(p, prism.footprint, b.r + margin)),
    )
    if (hit === undefined) continue
    const item = names.get(prism.itemId) ?? 'the workholding'
    out.push({
      ...base,
      rule: 'clampInTheWay',
      message: `${w.name}: ${hit.what} at Z ${r2(hit.z)} mm would come within ${margin} mm of ${item} (top at Z ${r2(prism.zMax)} mm): move the mark or the item`,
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
  if (w.nozzleZ.isNone() && holding.prisms.length > 0)
    out.push({
      ...base,
      severity: 'warning',
      field: 'machine',
      rule: 'nozzleUnchecked',
      message: `the distance from the nozzle of ${w.laser.name} to its focus is not entered: the laser module is not checked against the workholding`,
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

/**
 * The moves of one mark: over it at the travel height, down to the focus, each stroke as a feed
 * and the way between strokes as a rapid (dark), every pass `zStep` lower, and up again. A Z move
 * is always a rapid: a feed along Z would burn at a standstill.
 */
function markToolpath(
  planOperationId: string,
  machine: Machine,
  tool: CarriedTool,
  run: LaserParams,
  at: {
    readonly focusZ: number
    readonly travelZ: number
    readonly strokes: readonly (readonly [Vec2, Vec2])[]
  },
): Toolpath {
  const xyz = (p: Vec2, z: number): Vec3 => [p[0], p[1], z]
  const passes: Pass[] = []
  let last: Vec2 = at.strokes[0]![0]
  for (let k = 0; k < run.passes; k++) {
    const z = r4(at.focusZ - k * run.zStep)
    const moves: Move[] = []
    at.strokes.forEach((s, i) => {
      // every second pass runs back: the way to the next stroke stays short
      const [from, to] = k % 2 === 0 ? s : [s[1], s[0]]
      if (k === 0 && i === 0)
        moves.push({ kind: 'rapid', to: xyz(from, at.travelZ), role: 'traverse' })
      else if (from[0] !== last[0] || from[1] !== last[1])
        moves.push({
          kind: 'rapid',
          to: xyz(from, i === 0 ? r4(z + run.zStep) : z),
          role: 'traverse',
        })
      if (i === 0 && (k === 0 || run.zStep > 0))
        moves.push({ kind: 'rapid', to: xyz(from, z), role: 'approach' })
      moves.push({ kind: 'line', to: xyz(to, z), feed: run.speed, role: 'cut' })
      last = to
    })
    if (k === run.passes - 1)
      moves.push({ kind: 'rapid', to: xyz(last, at.travelZ), role: 'retract' })
    passes.push({ kind: 'finish', passId: LASER_PASS, moves })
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
