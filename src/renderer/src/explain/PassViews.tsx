// v0.7 PW16 (the learning layer): the views behind a pass's (i) in the Plan dock, from the pass's
// own generated toolpath (the mode passes its moves in; docs/conventions/info-tips.md#view-kinds):
// - `anim` Pass motion: the plan view of the pass's moves, the tool travelling along them in
//   machining order, its trail drawn by kind (cut, entry, link; rapids quick and dashed); a shared
//   pass draws its other targets' cuts faint, one pass serving several outlines;
// - `sketch` Pass levels: the section of the levels the pass cuts at, the stock top, each step
//   dimensioned (`DimChain`), the tool's real profile (`toolProfile`) at the lowest level.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw16
import type { UnitSystem } from '../../../core/project/document'
import type { ToolpathTool } from '../../../core/toolpath/model'
import { toolProfile } from '../../../core/toolpath/tool-profile'
import { explainMessages } from '../messages/explain'
import { Anim, Diagram, DimChain, Label, usePx } from '../ui/explain'
import { len, lenUnit } from './format'
import styles from './views.module.css'
import { maxOf, minOf } from '../../../shared/long-arrays'

const m = explainMessages.pass

type Pt = readonly [number, number]

/** A run of moves of one kind, in machining order (plan view, mm). */
export interface PassPath {
  readonly kind: 'cut' | 'entry' | 'link' | 'rapid'
  readonly points: readonly Pt[]
}

export interface PassMotionInput {
  /** The shown pass's moves in machining order. */
  readonly paths: readonly PassPath[]
  /** A shared pass's other targets: their cutting runs, drawn faint. */
  readonly others: readonly (readonly Pt[])[]
  readonly toolDiameter: number
  /** Operations the pass serves (1: its own only). */
  readonly targets: number
  /** Cutting levels (for the text alternative). */
  readonly levels: number
}

/** Rapids count this much less than their length in the animation's clock (they are quick). */
const RAPID_WEIGHT = 0.15
/** At most this many points are animated (the rest are skipped evenly). */
const MAX_POINTS = 4000

/** The paths' points with each one's clock time (0–1) along them; rapids weigh less. */
export function motionClock(paths: readonly PassPath[]): {
  points: { at: Pt; t: number; path: number }[]
  length: number
} {
  const all: { at: Pt; w: number; path: number }[] = []
  paths.forEach((p, i) => {
    p.points.forEach((q, k) => {
      const prev = k > 0 ? p.points[k - 1]! : all.length > 0 ? all[all.length - 1]!.at : q
      const d = Math.hypot(q[0] - prev[0], q[1] - prev[1])
      all.push({ at: q, w: p.kind === 'rapid' ? d * RAPID_WEIGHT : d, path: i })
    })
  })
  const total = all.reduce((a, p) => a + p.w, 0)
  let run = 0
  const points = all.map((p) => {
    run += p.w
    return { at: p.at, t: total > 0 ? run / total : 1, path: p.path }
  })
  const length = paths
    .filter((p) => p.kind === 'cut')
    .reduce((a, p) => {
      let l = 0
      for (let k = 1; k < p.points.length; k++)
        l += Math.hypot(
          p.points[k]![0] - p.points[k - 1]![0],
          p.points[k]![1] - p.points[k - 1]![1],
        )
      return a + l
    }, 0)
  return { points, length }
}

/** Where the tool is at `t` (0–1) along the clock. */
export function motionAt(points: readonly { at: Pt; t: number }[], t: number): Pt | undefined {
  if (points.length === 0) return undefined
  let lo = 0
  let hi = points.length - 1
  if (t <= points[0]!.t) return points[0]!.at
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (points[mid]!.t < t) lo = mid
    else hi = mid
  }
  const a = points[lo]!
  const b = points[hi]!
  const k = b.t > a.t ? (t - a.t) / (b.t - a.t) : 1
  return [a.at[0] + (b.at[0] - a.at[0]) * k, a.at[1] + (b.at[1] - a.at[1]) * k]
}

/** Evenly thinned paths, at most `MAX_POINTS` points in all (ends kept). */
function thin(paths: readonly PassPath[]): PassPath[] {
  const n = paths.reduce((a, p) => a + p.points.length, 0)
  if (n <= MAX_POINTS) return [...paths]
  const every = Math.ceil(n / MAX_POINTS)
  return paths.map((p) => ({
    kind: p.kind,
    points: p.points.filter((_, i) => i % every === 0 || i === p.points.length - 1),
  }))
}

export function PassMotionAnim({
  input,
  units,
}: {
  input: PassMotionInput
  units: UnitSystem
}): React.JSX.Element {
  const paths = thin(input.paths)
  const clock = motionClock(paths)
  const xs: number[] = []
  const ys: number[] = []
  for (const p of [...paths.flatMap((p) => p.points), ...input.others.flat()]) {
    xs.push(p[0])
    ys.push(p[1])
  }
  const R = input.toolDiameter / 2
  const minX = (xs.length > 0 ? minOf(xs) : 0) - R
  const maxX = (xs.length > 0 ? maxOf(xs) : 1) + R
  const minY = (ys.length > 0 ? minOf(ys) : 0) - R
  const maxY = (ys.length > 0 ? maxOf(ys) : 1) + R
  const pad = 0.06 * Math.max(maxX - minX, maxY - minY)
  const label = m.motionAlt({
    levels: input.levels,
    length: len(clock.length, units),
    unit: lenUnit(units),
    targets: input.targets,
  })
  // y down: the plan's Y flipped
  const box = {
    x: minX - pad,
    y: -maxY - pad,
    width: maxX - minX + 2 * pad,
    height: maxY - minY + 2 * pad,
  }
  return (
    <Anim label={label} seconds={6} still={1}>
      {(t) => (
        <Diagram box={box} label={label} maxHeight={200}>
          <MotionFrame paths={paths} others={input.others} clock={clock} R={R} t={t} />
        </Diagram>
      )}
    </Anim>
  )
}

const svgPath = (pts: readonly Pt[]): string =>
  pts.length === 0 ? '' : `M${pts.map((p) => `${p[0]} ${-p[1]}`).join('L')}`

function MotionFrame({
  paths,
  others,
  clock,
  R,
  t,
}: {
  paths: readonly PassPath[]
  others: readonly (readonly Pt[])[]
  clock: ReturnType<typeof motionClock>
  R: number
  t: number
}): React.JSX.Element {
  const px = usePx()
  const at = motionAt(clock.points, t)
  // the trail: every point reached so far, by path
  const reached = new Map<number, Pt[]>()
  let prevPath = -1
  for (const p of clock.points) {
    if (p.t > t) break
    const list = reached.get(p.path) ?? []
    // a path continues from the last point of the one before it
    if (list.length === 0 && prevPath >= 0) {
      const before = reached.get(prevPath)
      if (before !== undefined && before.length > 0) list.push(before[before.length - 1]!)
    }
    list.push(p.at)
    reached.set(p.path, list)
    prevPath = p.path
  }
  if (at !== undefined && prevPath >= 0) reached.get(prevPath)?.push(at)
  return (
    <g strokeWidth={px} fill="none">
      {others.map((o, i) => (
        <path key={i} className={styles['faint']} d={svgPath(o)} />
      ))}
      {paths.map((p, i) => (
        <path
          key={i}
          className={styles['faint']}
          d={svgPath(p.points)}
          strokeDasharray={p.kind === 'rapid' ? `${3 * px} ${3 * px}` : undefined}
        />
      ))}
      {[...reached.entries()].map(([i, pts]) => {
        const kind = paths[i]?.kind ?? 'cut'
        return (
          <path
            key={i}
            className={styles[`run-${kind}`]}
            d={svgPath(pts)}
            strokeWidth={(kind === 'cut' ? 1.5 : 1.25) * px}
            strokeDasharray={kind === 'rapid' ? `${3 * px} ${3 * px}` : undefined}
          />
        )
      })}
      {at === undefined ? null : (
        <circle
          className={styles['bit']}
          cx={at[0]}
          cy={-at[1]}
          r={Math.max(R, 2 * px)}
          data-testid="pass-motion-tool"
        />
      )}
    </g>
  )
}

// ── levels ─────────────────────────────────────────────────────────────────────────────────

export interface PassLevelsInput {
  /** The Z of each level the pass cuts at (mm, ≤ 0 below the stock top), highest first. */
  readonly levels: readonly number[]
  /** The pass's width in the section (mm, its X extent). */
  readonly width: number
  readonly tool: ToolpathTool
}

/** Level steps dimensioned one by one up to this many levels; more: the depth only. */
const CHAIN_MAX = 8

export function PassLevelsSketch({
  input,
  units,
}: {
  input: PassLevelsInput
  units: UnitSystem
}): React.JSX.Element {
  const levels = input.levels.length > 0 ? input.levels : [0]
  const depth = Math.max(1e-3, -Math.min(...levels))
  const D = input.tool.diameter
  const width = Math.min(Math.max(input.width, 2 * D), 4 * depth + 2 * D)
  const unit = lenUnit(units)
  const steps = levels.map((z, i) => (i === 0 ? -z : (levels[i - 1] ?? 0) - z))
  const label = m.levelsAlt({
    levels: levels.length,
    steps: steps.map((s) => len(s, units)),
    depth: len(depth, units),
    d: len(D, units),
    unit,
  })
  const pad = 0.6 * D + 0.25 * depth
  return (
    <Diagram
      box={{
        x: -pad,
        y: -pad - 0.6 * D,
        width: width + 2 * pad + 0.9 * D,
        height: depth + 2 * pad + 0.6 * D,
      }}
      label={label}
      maxHeight={190}
    >
      <LevelsBody
        levels={levels}
        depth={depth}
        width={width}
        pad={pad}
        tool={input.tool}
        steps={steps}
        units={units}
      />
    </Diagram>
  )
}

function LevelsBody({
  levels,
  depth,
  width,
  pad,
  tool,
  steps,
  units,
}: {
  levels: readonly number[]
  depth: number
  width: number
  pad: number
  tool: ToolpathTool
  steps: readonly number[]
  units: UnitSystem
}): React.JSX.Element {
  const px = usePx()
  const p = toolProfile(tool)
  const R = p.radius
  // y down: Z0 at 0; the cut from x = 0 to `width`, the material around it
  const stock = `M${-pad} 0H0V${depth}H${width}V0H${width + pad}V${depth + pad * 0.8}H${-pad}Z`
  const prof: string[] = []
  for (let i = 0; i <= 40; i++) {
    const rho = -R + (2 * R * i) / 40
    prof.push(`${R + rho} ${depth - p.surface(Math.abs(rho))}`)
  }
  const top = -0.55 * tool.diameter
  return (
    <g strokeWidth={px}>
      <path className={styles['stock']} d={stock} />
      {levels.map((z, i) => (
        <path
          key={i}
          className={i === levels.length - 1 ? styles['engaged'] : styles['travel']}
          d={`M0 ${-z}H${width}`}
          strokeDasharray={i === levels.length - 1 ? undefined : `${3 * px} ${2 * px}`}
          strokeWidth={(i === levels.length - 1 ? 2 : 1) * px}
        />
      ))}
      <path
        className={styles['bit']}
        d={`M0 ${top}L${prof.join('L')}L${2 * R} ${top}`}
        opacity={0.7}
      />
      <Label at={[-pad + 2 * px, -6 * px]} anchor="start" tone="muted">
        {explainMessages.param.stockTop}
      </Label>
      {levels.length <= CHAIN_MAX ? (
        <DimChain
          at={width + 0.35 * tool.diameter}
          stops={[0, ...levels.map((z) => -z)]}
          spans={steps.map((s) => ({ label: len(s, units) }))}
          side="right"
        />
      ) : (
        <DimChain
          at={width + 0.35 * tool.diameter}
          stops={[0, depth]}
          spans={[{ label: m.levelsShort(levels.length, len(depth, units)) }]}
          side="right"
        />
      )}
    </g>
  )
}
