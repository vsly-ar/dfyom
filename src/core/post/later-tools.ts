/**
 * The Z travel of every tool of a program, before the run (hardening DF1587). A later tool is
 * touched off after its change, so its machine Z is an estimate: on the same stock its Z zero lies
 * higher or lower than the first tool's by the difference of the plan's stickouts. So a miss is a
 * warning; the zero itself is checked at the change (DF1216, `program-travel.ts`).
 * Doc: docs/architecture/grbl.md#every-tools-z-travel-df1587
 */
import type { PlanWarning } from '../plan/checks'

/** What one tool run (from a tool change to the next) reaches along Z. */
export interface ToolReach {
  /** Export operation the run starts with. */
  readonly op: number
  readonly planOperationId?: string
  /** Tool number in the program. */
  readonly n: number
  readonly name: string
  readonly stickout?: number
  /** Its Z zero is the first tool's: the virtual machine knows no tool lengths. */
  readonly sameZero?: true
  /** The program waits at its tool change, so Z is zeroed again there. */
  readonly waits: boolean
  /** The lowest and highest Z above the setup's Z0 (mm). */
  readonly min: number
  readonly max: number
}

const EPS = 1e-6
const mm = (v: number): string => String(Math.round(v * 100) / 100)

/** How much higher than the first tool's a tool's Z zero lies on the same surface (mm). */
function higher(t: ToolReach, first: ToolReach): number | undefined {
  if (t === first || t.sameZero === true) return 0
  return t.stickout === undefined || first.stickout === undefined
    ? undefined
    : t.stickout - first.stickout
}

/**
 * The machine positions of the first tool's Z zero at which every tool stays inside `range`;
 * `from > to`: there is none. A tool whose stickout is not known is left out.
 */
export function zeroWindow(
  tools: readonly ToolReach[],
  range: readonly [number, number],
): { readonly from: number; readonly to: number } {
  let from = -Infinity
  let to = Infinity
  const first = tools[0]
  if (first !== undefined)
    for (const t of tools) {
      const up = higher(t, first)
      if (up === undefined) continue
      from = Math.max(from, range[0] - t.min - up)
      to = Math.min(to, range[1] - t.max - up)
    }
  return { from, to }
}

/**
 * `plan.machine` warnings, rule `laterToolTravel`: with `zeroZ` (the first tool's live Z zero,
 * machine mm) one per later tool that would leave `range`; without it one when no Z zero of the
 * first tool suits them all. A tool longer than the range alone is the `travel` error's.
 */
export function laterToolFindings(
  tools: readonly ToolReach[],
  range: readonly [number, number],
  zeroZ: number | undefined,
): PlanWarning[] {
  const first = tools[0]
  const room = range[1] - range[0]
  if (first === undefined || tools.some((t) => t.max - t.min > room + EPS)) return []
  const finding = (
    t: ToolReach,
    message: string,
    params: Readonly<Record<string, number | string>>,
  ): PlanWarning => ({
    code: 'plan.machine',
    severity: 'warning',
    ...(t.planOperationId === undefined ? {} : { planOperationId: t.planOperationId }),
    field: 'machine',
    rule: 'laterToolTravel',
    message,
    params: {
      axis: 'z',
      tool: t.name,
      toolNumber: t.n,
      ...(t.sameZero === true
        ? {}
        : { stickout: t.stickout!, firstTool: first.name, firstStickout: first.stickout! }),
      ...params,
    },
  })
  if (zeroZ === undefined || first.waits) {
    const { from, to } = zeroWindow(tools, range)
    if (from <= to + EPS) return []
    // the tool that needs the stock highest: the one that sticks out too little for its depth
    const short = tools
      .filter((t) => higher(t, first) !== undefined)
      .reduce((a, b) => (b.min + higher(b, first)! < a.min + higher(a, first)! - EPS ? b : a))
    const by = from - to
    return [
      finding(
        short,
        `No height of the stock suits every tool: with the plan's stickouts, ${short.name} (${mm(short.stickout!)} mm) reaches its lowest cut only where a longer tool is past the top of the Z travel; ${up(by)} mm are missing. Let ${short.name} stick out further, or the longer tool less.`,
        { end: 'both', by },
      ),
    ]
  }
  const worst = new Map<string, { t: ToolReach; low: boolean; by: number }>()
  for (const t of tools.slice(1)) {
    const lift = higher(t, first)
    if (lift === undefined) continue
    const under = range[0] - (zeroZ + lift + t.min)
    const over = zeroZ + lift + t.max - range[1]
    const by = Math.max(under, over)
    const key = `${t.name}\u0000${t.stickout}`
    if (by > EPS && by > (worst.get(key)?.by ?? 0)) worst.set(key, { t, low: under >= over, by })
  }
  return [...worst.values()].map(({ t, low, by }) =>
    finding(
      t,
      t.sameZero === true
        ? `Tool ${t.n}, ${t.name}: on the virtual machine, where every tool is as long as the first, it runs ${up(by)} mm past the ${low ? 'bottom' : 'top'} of the Z travel. Set the Z zero ${low ? 'higher' : 'lower'}.`
        : `Tool ${t.n}, ${t.name}: touched off on this stock with the plan's stickout (${mm(t.stickout!)} mm, the first tool's is ${mm(first.stickout!)} mm), it runs ${up(by)} mm past the ${low ? 'bottom' : 'top'} of the Z travel. ` +
            (low
              ? 'Let it stick out further, or put a thicker board under the stock.'
              : 'Let it stick out less, or lower the clearance height.'),
      { end: low ? 'low' : 'high', by, zMin: t.min, zMax: t.max },
    ),
  )
}

/**
 * The same for a run that starts at a line of export operation `op` with that operation's tool in
 * the spindle (`waits`: the run stops for it first, so its Z zero is not known yet).
 */
export function laterToolsFrom(
  tools: readonly ToolReach[],
  op: number,
  waits: boolean,
  range: readonly [number, number],
  zeroZ: number,
): PlanWarning[] {
  const at = Math.max(
    0,
    tools.findLastIndex((t) => t.op <= op),
  )
  const rest = tools.slice(at).map((t, k) => (k === 0 ? { ...t, waits } : t))
  return laterToolFindings(rest, range, zeroZ)
}

/** Rounded up: what is asked for is enough. */
const up = (v: number): string => String(Math.ceil(v * 100 - 1e-4) / 100)
