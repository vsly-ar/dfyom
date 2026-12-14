/**
 * The air pass: a program raised above the stock, spindle off (docs/modes/run-air-pass.md#program).
 * Pure: `exportProgram` applies it after the surface map and before the post. The original program
 * keeps every other check; only what depends on the height is checked on the lifted one.
 */
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import type { Vec3 } from '../toolpath/model'
import { drillBlocks, type Block, type MachiningProgram } from './program'

const MM_PER_INCH = 25.4
const EPS = 1e-6

/** How far above the stock top the deepest point runs by default (mm): 2 mm, 0.08″. */
export function airPassGap(units: 'mm' | 'in'): number {
  return units === 'in' ? 0.08 * MM_PER_INCH : 2
}

/** How far under the machine top the lifted program stays (mm). */
export const AIR_PASS_TOP_MARGIN = 1

/**
 * How deep a confirmed low lift may take the tool into the stock (mm): enough to touch an uneven
 * surface; the spindle is off, so a deeper plunge breaks the tool.
 */
export const AIR_PASS_MAX_TOUCH = 1

/** What the caller asks for (`ExportInput.airPass`). */
export interface AirPassOptions {
  /** Every Z is raised by this (mm); absent = the default lift. */
  readonly lift?: number
  /** The lift may be below the default (the user confirmed it). */
  readonly lowLift?: boolean
  /** The highest machine Z the lifted moves may reach (mm); absent = no limit known. */
  readonly ceiling?: number
}

/** What the transform needs besides the program. */
export interface AirPassFrame {
  /** The stock's highest point in the setup frame (mm). */
  readonly stockTop: number
  /** Machine Z of the live work zero (mm); without it nothing is limited. */
  readonly workZeroZ?: number | undefined
  /** The stickout of an export operation's tool (mm), when known. */
  readonly stickout: (op: number) => number | undefined
  /** Whether a tool change waits for the operator (`toolChangePauses`). */
  readonly pauses: (b: Extract<Block, { kind: 'toolChange' }>, first: boolean) => boolean
}

export interface AirPassSummary {
  /** The lift applied (mm). */
  readonly lift: number
  /** The lift that puts the deepest point the default gap above the stock top (mm). */
  readonly defaultLift: number
  /** The lowest point over the stock top (mm; < 0: into the stock). */
  readonly gap: number
  /** Below the default lift: a start needs the user's confirmation (`lowLift`). */
  readonly low: boolean
  /** Retracts and links lowered to the Z top. */
  readonly lowered: number
}

/** The highest Z of the stretch after each tool change, above that tool's zero (mm), in order. */
export type AirPassTops = readonly { readonly block: number; readonly top: number }[]

export interface AirPassProgram {
  readonly program: MachiningProgram
  readonly summary: AirPassSummary
  readonly tops: AirPassTops
}

const where = 'airPass'

const refuse = (rule: string, message: string, params: Record<string, number>) =>
  fail('run.airPass', message, {
    where,
    data: params,
    issues: [{ path: ['airPass', 'lift'], rule, message, params }],
  })

/** The lift of an air pass: the one asked for, else the default; refused when it plunges. */
export function chooseLift(
  /** The program's deepest point and the stock's highest one (mm). */
  deepest: number,
  stockTop: number,
  units: 'mm' | 'in',
  opts: AirPassOptions,
): AppResult<Omit<AirPassSummary, 'lowered'>> {
  // rounded up to what the post writes, so the streamed gap is never smaller than the default
  const step = liftStep(units)
  const defaultLift = Math.max(
    0,
    Math.ceil((stockTop - deepest + airPassGap(units)) / step - EPS) * step,
  )
  const lift = opts.lift ?? defaultLift
  if (!Number.isFinite(lift) || lift < 0)
    return refuse('airPassLift', 'the lift must be 0 or more', { lift })
  const gap = deepest + lift - stockTop
  if (gap < -AIR_PASS_MAX_TOUCH - EPS)
    return refuse(
      'airPassTooLow',
      `This lift takes the tool ${mm(-gap)} mm into the stock with the spindle off: raise it to at least ${mm(up(lift - gap - AIR_PASS_MAX_TOUCH))} mm.`,
      { lift, gap, least: lift - gap - AIR_PASS_MAX_TOUCH },
    )
  const low = lift < defaultLift - step
  if (low && opts.lowLift !== true)
    return refuse(
      'airPassLow',
      `This lift is lower than the ${mm(defaultLift)} mm that keep the tool clear of the stock: confirm it.`,
      { lift, gap, defaultLift },
    )
  return Ok({ lift, defaultLift, gap, low })
}

/** Refuses a lift whose stock top does not fit under `top` (setup frame, mm). */
export function liftFits(
  lift: number,
  top: number,
  deepest: number,
  stockTop: number,
): AppResult<void> {
  const room = top - stockTop
  if (lift <= room + EPS) return Ok(undefined)
  const fits = down(room)
  const least = Math.max(0, stockTop - deepest - AIR_PASS_MAX_TOUCH)
  return refuse(
    'airPassNoRoom',
    fits >= least
      ? `A lift of ${mm(lift)} mm does not fit under the Z top: ${mm(fits)} mm is the largest that fits here.`
      : `There is not enough Z travel above the stock for an air pass of this program: it needs ${mm(up(lift - room))} mm more.`,
    // `fits` only when that lift may be used
    { lift, missing: lift - room, ...(fits >= least ? { fits } : {}) },
  )
}

/** What the post writes: 0.001 mm or 0.0001″ (mm). */
export const liftStep = (units: 'mm' | 'in'): number => (units === 'in' ? MM_PER_INCH / 1e4 : 1e-3)

const isMotion = (b: Block): b is Extract<Block, { to: Vec3 }> =>
  b.kind === 'rapid' || b.kind === 'feed' || b.kind === 'arc'

/**
 * `program` with every Z raised: `z' = max(z, min(z + lift, top))`, so no point is ever lower than
 * the original's; what is at or below the stock top always gets the whole lift. No spindle blocks.
 * `G53` positions (`toolChangeAt`) are machine coordinates and stay. The block indices change.
 */
export function liftProgram(
  program: MachiningProgram,
  opts: AirPassOptions,
  frame: AirPassFrame,
): AppResult<AirPassProgram> {
  const { units } = program
  // a drill cycle's own rapids and feeds are lifted one by one; its pass tag stays on them
  const blocks = program.blocks.flatMap((b): Block[] =>
    b.kind === 'spindle'
      ? []
      : b.kind === 'drill'
        ? drillBlocks(b, units).map((m) => (b.pass === undefined ? m : { ...m, pass: b.pass }))
        : [b],
  )
  let deepest = Infinity
  for (const b of blocks) if (isMotion(b)) deepest = Math.min(deepest, b.to[2])
  if (!Number.isFinite(deepest)) deepest = frame.stockTop

  const chosen = chooseLift(deepest, frame.stockTop, units, opts)
  if (chosen.isErr()) return Err(chosen.unwrapErr())
  const { lift, defaultLift, gap, low: isLow } = chosen.unwrap()

  // the top of each tool's stretch in the setup frame: a later tool is zeroed again, its zero is
  // estimated from the stickouts (a longer tool leaves less room) and the depth of its Z0 surface
  const tops = toolTops(blocks, opts.ceiling, program.toolChangeAt?.z, frame)
  const fits = liftFits(lift, Math.min(...tops.map((t) => t.motion)), deepest, frame.stockTop)
  if (fits.isErr()) return Err(fits.unwrapErr())

  let lowered = 0
  let atTop = false
  let run = 0
  const raise = (z: number, top: number): number => {
    const to = Math.max(z, Math.min(z + lift, top))
    const under = to < z + lift - EPS
    if (under && !atTop) lowered++
    atTop = under
    return to
  }
  const clearance = Math.min(...tops.map((t) => t.clearance))
  const clearanceZ = Math.max(program.clearanceZ, Math.min(program.clearanceZ + lift, clearance))
  // above its zero: the post writes Z from the run's reference level
  const stretches: { block: number; top: number; level: number }[] = []
  const out = blocks.map((b, k): Block => {
    if (b.kind === 'toolChange') {
      run++
      atTop = false
      const level = b.zRef?.level ?? 0
      stretches.push({ block: k, top: clearanceZ - level, level })
      return b
    }
    if (!isMotion(b)) return b
    const z = raise(b.to[2], tops[run]?.motion ?? Infinity)
    const s = stretches.at(-1)
    if (s !== undefined) s.top = Math.max(s.top, z - s.level)
    return { ...b, to: [b.to[0], b.to[1], z] }
  })
  return Ok({
    program: { ...program, clearanceZ, blocks: out, airPass: { lift } },
    summary: { lift, defaultLift, gap, low: isLow, lowered },
    tops: stretches.map(({ block, top }) => ({ block, top })),
  })
}

/** The limits (setup frame, mm) before the first tool change block and after each one. */
function toolTops(
  blocks: readonly Block[],
  ceiling: number | undefined,
  toolChangeZ: number | undefined,
  frame: AirPassFrame,
): { motion: number; clearance: number }[] {
  const zero = frame.workZeroZ
  if (ceiling === undefined || zero === undefined)
    return [{ motion: Infinity, clearance: Infinity }]
  const motion = ceiling - zero
  const out = [{ motion, clearance: motion }]
  let first: number | undefined
  let seen = false
  for (const b of blocks) {
    if (b.kind !== 'toolChange') continue
    const own = b.op === undefined ? undefined : frame.stickout(b.op)
    if (!seen) first = own
    const waits = frame.pauses(b, !seen)
    seen = true
    const longer = own === undefined || first === undefined ? 0 : Math.max(0, own - first)
    const top = motion - longer - (waits ? Math.max(0, -(b.zRef?.level ?? 0)) : 0)
    // a tool change must move up (`toolChangeLow`): the clearance stays under its height too
    const change = toolChangeZ === undefined ? Infinity : toolChangeZ - zero - longer
    out.push({ motion: top, clearance: Math.min(top, change) })
  }
  return out
}

const up = (v: number): number => Math.ceil(v * 100 - EPS) / 100
const down = (v: number): number => Math.floor(v * 100 + EPS) / 100
const mm = (v: number): string => String(Math.round(v * 100) / 100)
