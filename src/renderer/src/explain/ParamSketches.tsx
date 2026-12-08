// v0.7 PW16 (the learning layer): the `sketch` views of a pass's fields in the Plan dock, each from
// the field's current value and the pass's real tool through the core functions that make the
// toolpath (docs/conventions/info-tips.md#view-kinds, "real data only"):
// - Stepover: a section across four neighbouring cuts of the tool's real profile (`toolProfile`),
//   their overlap and the scallop left between them (`toolScallop`);
// - Ramp angle: a ramp descending one stepdown, its run (`rampRun`);
// - Helix angle: the entry helix seen from the side, its drop per turn and turns to one stepdown
//   (`helixTurnDrop`, `helixTurns`);
// - Peck depth, decrement, minimum peck: the hole's section with each peck (`peckDepths`);
// - Leads, lead radius: the finishing pass along a wall from the top with its leads (`leadOptions`).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw16
import type { UnitSystem } from '../../../core/project/document'
import { toolScallop } from '../../../core/toolpath/decorative'
import { helixTurnDrop, helixTurns, rampRun } from '../../../core/toolpath/entry-geometry'
import { leadOptions } from '../../../core/toolpath/leads'
import type { ToolpathTool } from '../../../core/toolpath/model'
import { peckDepths } from '../../../core/toolpath/stats'
import { toolProfile } from '../../../core/toolpath/tool-profile'
import { explainMessages } from '../messages/explain'
import { Diagram, DimArrow, DimChain, Label, usePx } from '../ui/explain'
import { len, lenUnit } from './format'
import styles from './views.module.css'

const m = explainMessages.param

// ── stepover and scallop ───────────────────────────────────────────────────────────────────

export interface ScallopInput {
  readonly tool: ToolpathTool
  /** The tool's name ("Ball 6"), for the text alternative. */
  readonly toolName: string
  /** The stepover (mm). */
  readonly stepover: number
}

/** Cuts drawn side by side. */
const CUTS = 4

/** The cut surface's height above the floor at `x` (mm) for cuts at 0, s, 2s, …; null: uncut. */
export function cutSurface(tool: ToolpathTool, s: number, x: number): number | null {
  const p = toolProfile(tool)
  let best: number | null = null
  for (let k = 0; k < CUTS; k++) {
    const rho = Math.abs(x - k * s)
    if (rho > p.radius) continue
    const z = p.surface(rho)
    if (best === null || z < best) best = z
  }
  return best
}

export function ScallopSketch({
  input,
  units,
}: {
  input: ScallopInput
  units: UnitSystem
}): React.JSX.Element {
  const { tool } = input
  const D = tool.diameter
  const R = D / 2
  const s = Math.min(Math.max(input.stepover, D * 0.02), D)
  const h = toolScallop(tool, s)
  const unit = lenUnit(units)
  // the material shown above the floor: enough for the tool's corner and the labels
  const H = Math.max(0.45 * R, 3 * h)
  const left = -R - 0.15 * D
  const right = (CUTS - 1) * s + R + 0.15 * D
  const label = m.scallopAlt({
    tool: input.toolName,
    d: len(D, units),
    s: len(s, units),
    share: Math.round((100 * s) / D),
    h: h > 1e-4 ? len(h, units) : undefined,
    overlap: len(Math.max(0, D - s), units),
    unit,
  })
  return (
    <Diagram
      box={{
        x: left - 0.1 * D,
        y: -H - 0.55 * D,
        width: right - left + 0.2 * D,
        height: H + 0.85 * D,
      }}
      label={label}
      maxHeight={170}
    >
      <ScallopBody tool={tool} s={s} h={h} H={H} left={left} right={right} units={units} />
    </Diagram>
  )
}

function ScallopBody({
  tool,
  s,
  h,
  H,
  left,
  right,
  units,
}: {
  tool: ToolpathTool
  s: number
  h: number
  H: number
  left: number
  right: number
  units: UnitSystem
}): React.JSX.Element {
  const px = usePx()
  const p = toolProfile(tool)
  const R = p.radius
  // y down: the floor (the tool's tip) at 0, the material's top at −H
  const steps = 240
  const pts: string[] = []
  for (let i = 0; i <= steps; i++) {
    const x = left + ((right - left) * i) / steps
    const z = cutSurface(tool, s, x)
    pts.push(`${x} ${-Math.min(H, z ?? H)}`)
  }
  const material = `M${left} ${-H}L${pts.join('L')}L${right} ${-H}Z`
  // the second cut's tool: its profile and its sides up past the material
  const c = s
  const prof: string[] = []
  for (let i = 0; i <= 60; i++) {
    const rho = -R + (2 * R * i) / 60
    prof.push(`${c + rho} ${-p.surface(Math.abs(rho))}`)
  }
  const top = -H - 0.35 * 2 * R
  const toolPath = `M${c - R} ${top}L${prof.join('L')}L${c + R} ${top}`
  const scallop = h > 1e-4
  // the cusp between the first two cuts, at s/2
  const cusp = s / 2
  return (
    <g strokeWidth={px}>
      <path className={styles['stock']} d={material} />
      <Label at={[right, -H - 8 * px]} anchor="end" tone="muted">
        {m.material}
      </Label>
      <path className={styles['bit']} d={toolPath} />
      {Array.from({ length: CUTS }, (_, k) =>
        k === 1 ? null : (
          <path
            key={k}
            className={styles['travel']}
            d={`M${k * s} ${-H - 4 * px}V${4 * px}`}
            strokeDasharray={`${2 * px} ${2 * px}`}
          />
        ),
      )}
      <path
        className={styles['travel']}
        d={`M${s} ${top}V${4 * px}`}
        strokeDasharray={`${2 * px} ${2 * px}`}
      />
      <DimArrow from={[0, top + 6 * px]} to={[s, top + 6 * px]} label={m.s(len(s, units))} />
      {scallop ? (
        <DimArrow
          from={[cusp + 0.18 * R, 0]}
          to={[cusp + 0.18 * R, -h]}
          label={m.h(len(h, units))}
          offset={0}
        />
      ) : (
        <DimArrow
          from={[s - R, 12 * px]}
          to={[R, 12 * px]}
          label={m.overlap(len(Math.max(0, 2 * R - s), units))}
          tone="muted"
        />
      )}
    </g>
  )
}

// ── ramp ───────────────────────────────────────────────────────────────────────────────────

export function RampSketch({
  angle,
  drop,
  units,
}: {
  /** The ramp angle (degrees). */
  angle: number
  /** One stepdown (mm). */
  drop: number
  units: UnitSystem
}): React.JSX.Element {
  const run = rampRun(drop, angle)
  const shown = Number.isFinite(run) ? run : drop * 50
  const unit = lenUnit(units)
  const w = shown * 1.35
  const hgt = Math.max(drop * 2.6, w * 0.22)
  return (
    <Diagram
      box={{ x: -0.12 * w, y: -0.45 * hgt, width: w * 1.2, height: hgt }}
      label={m.rampAlt({ angle, drop: len(drop, units), run: len(shown, units), unit })}
      maxHeight={150}
    >
      <RampBody angle={angle} drop={drop} run={shown} w={w} units={units} />
    </Diagram>
  )
}

function RampBody({
  angle,
  drop,
  run,
  w,
  units,
}: {
  angle: number
  drop: number
  run: number
  w: number
  units: UnitSystem
}): React.JSX.Element {
  const px = usePx()
  // y down: Z0 at 0, the level one stepdown below at `drop`
  const end = w
  const r = Math.min(0.35 * run, 40 * px)
  const a = (angle * Math.PI) / 180
  return (
    <g strokeWidth={px}>
      <path
        className={styles['stock']}
        d={`M${-0.08 * w} 0H${end}V${drop + 0.6 * drop + 10 * px}H${-0.08 * w}Z`}
      />
      <path className={styles['engaged']} d={`M0 0L${run} ${drop}H${end}`} strokeWidth={2 * px} />
      <path
        className={styles['angle']}
        d={`M${run - r} ${drop}A${r} ${r} 0 0 1 ${run - r * Math.cos(a)} ${drop - r * Math.sin(a)}`}
      />
      <Label at={[run - r - 4 * px, drop - 7 * px]} anchor="end" tone="highlight" halo>
        {m.angle(angle)}
      </Label>
      <Label at={[-0.08 * w, -8 * px]} anchor="start" tone="muted">
        {m.stockTop}
      </Label>
      <DimArrow from={[0, -10 * px]} to={[run, -10 * px]} label={m.run(len(run, units))} />
      <DimArrow
        from={[end - 6 * px, 0]}
        to={[end - 6 * px, drop]}
        label={m.drop(len(drop, units))}
        tone="muted"
      />
    </g>
  )
}

// ── helix ──────────────────────────────────────────────────────────────────────────────────

export function HelixSketch({
  diameter,
  toolDiameter,
  angle,
  drop,
  units,
}: {
  /** The helix's diameter (the tool centre's circle, mm). */
  diameter: number
  toolDiameter: number
  /** The helix angle (degrees). */
  angle: number
  /** One stepdown (mm). */
  drop: number
  units: UnitSystem
}): React.JSX.Element {
  const r = Math.max(diameter / 2, 1e-3)
  const per = helixTurnDrop(r, angle)
  const turns = helixTurns(drop, r, Math.tan((angle * Math.PI) / 180))
  const unit = lenUnit(units)
  // at most four turns drawn; deeper helices draw their first four
  const drawn = Math.min(turns, 4)
  const depth = Math.min(drop, drawn * per)
  const R = toolDiameter / 2
  const w = 2 * r + 2 * R
  const hgt = Math.max(depth, 0.35 * w)
  return (
    <Diagram
      box={{ x: -w / 2 - 0.55 * w, y: -0.3 * w, width: w * 2.1, height: hgt + 0.55 * w }}
      label={m.helixAlt({
        angle,
        d: len(2 * r, units),
        perTurn: len(per, units),
        turns,
        drop: len(drop, units),
        unit,
      })}
      maxHeight={170}
    >
      <HelixBody r={r} R={R} per={per} depth={depth} w={w} turns={turns} units={units} />
    </Diagram>
  )
}

function HelixBody({
  r,
  R,
  per,
  depth,
  w,
  turns,
  units,
}: {
  r: number
  R: number
  per: number
  depth: number
  w: number
  turns: number
  units: UnitSystem
}): React.JSX.Element {
  const px = usePx()
  // the tool centre's path seen from the front: x = r sin θ, y (down) = θ/2π · per; the front
  // half of each turn solid, the back half dashed
  const steps = Math.max(24, Math.ceil((depth / Math.max(per, 1e-6)) * 48))
  const front: string[] = []
  const back: string[] = []
  for (let i = 0; i < steps; i++) {
    const t0 = (i / steps) * (depth / Math.max(per, 1e-6)) * 2 * Math.PI
    const t1 = ((i + 1) / steps) * (depth / Math.max(per, 1e-6)) * 2 * Math.PI
    const seg = `M${r * Math.sin(t0)} ${(t0 / (2 * Math.PI)) * per}L${r * Math.sin(t1)} ${(t1 / (2 * Math.PI)) * per}`
    ;(Math.cos((t0 + t1) / 2) >= 0 ? front : back).push(seg)
  }
  const bottom = depth
  return (
    <g strokeWidth={px}>
      <path
        className={styles['stock']}
        d={`M${-w / 2 - 0.45 * w} 0H${-r - R}V${bottom + 0.2 * w}H${r + R}V0H${w / 2 + 0.45 * w}V${bottom + 0.25 * w}H${-w / 2 - 0.45 * w}Z`}
      />
      <path
        className={styles['travel']}
        d={back.join('')}
        strokeDasharray={`${2 * px} ${2 * px}`}
      />
      <path className={styles['engaged']} d={front.join('')} strokeWidth={2 * px} />
      <rect
        className={styles['bit']}
        x={r * Math.sin(((bottom / Math.max(per, 1e-6)) * 2 * Math.PI) % (2 * Math.PI)) - R}
        y={bottom - 0.6 * w}
        width={2 * R}
        height={0.6 * w}
        opacity={0.6}
      />
      <DimArrow from={[-r, -8 * px]} to={[r, -8 * px]} label={m.d(len(2 * r, units))} />
      {per < depth + 1e-9 ? (
        <DimArrow
          from={[r + R + 0.25 * w, 0]}
          to={[r + R + 0.25 * w, per]}
          label={m.perTurn(len(per, units))}
        />
      ) : null}
      <Label at={[-r - R - 0.1 * w, bottom]} anchor="end" tone="muted" halo>
        {m.turns(turns)}
      </Label>
    </g>
  )
}

// ── peck schedule ──────────────────────────────────────────────────────────────────────────

export interface PeckInput {
  /** The hole's top and bottom Z (mm; the stock top is 0). */
  readonly top: number
  readonly bottom: number
  readonly peck: number
  readonly decrement?: number | undefined
  readonly minPeck?: number | undefined
  readonly toolDiameter: number
}

export function PeckSketch({
  input,
  units,
}: {
  input: PeckInput
  units: UnitSystem
}): React.JSX.Element {
  const depths = peckDepths(input.top, input.bottom, input.peck, input.decrement, input.minPeck)
  const steps = depths.map((d, i) => (i === 0 ? input.top : depths[i - 1]!) - d)
  const unit = lenUnit(units)
  const total = input.top - input.bottom
  const D = input.toolDiameter
  const w = Math.max(D * 4, total * 0.9)
  return (
    <Diagram
      box={{ x: -w / 2, y: -0.12 * total - 4, width: w * 1.25, height: total * 1.3 + 8 }}
      label={m.pecksAlt({
        pecks: steps.map((s) => len(s, units)),
        depth: len(total, units),
        unit,
      })}
      maxHeight={190}
    >
      <PeckBody
        top={-input.top}
        stops={depths.map((d) => -d)}
        D={D}
        w={w}
        steps={steps}
        units={units}
      />
    </Diagram>
  )
}

function PeckBody({
  top,
  stops,
  D,
  w,
  steps,
  units,
}: {
  top: number
  stops: readonly number[]
  D: number
  w: number
  steps: readonly number[]
  units: UnitSystem
}): React.JSX.Element {
  const px = usePx()
  const bottom = stops[stops.length - 1] ?? top
  const R = D / 2
  return (
    <g strokeWidth={px}>
      <path
        className={styles['stock']}
        d={`M${-w / 2} ${top}H${-R}V${bottom}H${R}V${top}H${w / 2}V${bottom + 0.15 * (bottom - top) + 2}H${-w / 2}Z`}
      />
      {stops.map((y, i) => (
        <path
          key={i}
          className={styles['engaged']}
          d={`M${-R} ${y}H${R}`}
          strokeWidth={(i === stops.length - 1 ? 2 : 1.5) * px}
        />
      ))}
      <DimChain
        at={R + 0.12 * w}
        stops={[top, ...stops]}
        spans={steps.map((s) => ({ label: len(s, units) }))}
        side="right"
      />
      <Label at={[-w / 2, top - 6 * px]} anchor="start" tone="muted">
        {m.stockTop}
      </Label>
    </g>
  )
}

// ── leads ──────────────────────────────────────────────────────────────────────────────────

export interface LeadInput {
  readonly lead: 'arc' | 'line' | 'none'
  /** The lead radius (mm); absent: the tool radius (the generators' default). */
  readonly leadRadius?: number | undefined
  /** The finishing allowance (mm): a straight lead's length. */
  readonly allowance: number
  readonly toolDiameter: number
}

export function LeadSketch({
  input,
  units,
}: {
  input: LeadInput
  units: UnitSystem
}): React.JSX.Element {
  const R = input.toolDiameter / 2
  const opts = leadOptions(
    input.lead === 'arc'
      ? input.leadRadius === undefined
        ? {}
        : { leadRadius: input.leadRadius }
      : { lead: input.lead },
    R,
    Math.max(input.allowance, 0.25 * R),
  )
  const unit = lenUnit(units)
  const size = opts.radius > 0 ? opts.radius : opts.straight
  const reach = Math.max(size, R)
  const w = 8 * R + 2 * reach
  return (
    <Diagram
      box={{ x: -w / 2, y: -1.2 * R, width: w, height: 3.4 * R + reach }}
      label={m.leadsAlt({
        kind: input.lead,
        r: len(size, units),
        d: len(input.toolDiameter, units),
        unit,
      })}
      maxHeight={150}
    >
      <LeadBody R={R} arc={opts.radius} straight={opts.straight} w={w} units={units} />
    </Diagram>
  )
}

function LeadBody({
  R,
  arc,
  straight,
  w,
  units,
}: {
  R: number
  arc: number
  straight: number
  w: number
  units: UnitSystem
}): React.JSX.Element {
  const px = usePx()
  // y down: the wall at 0, material above (negative y); the tool centre's pass at y = R, from
  // left to right, starting and ending at x = ∓a
  const a = 1.6 * R
  const y = R
  const path =
    arc > 0
      ? `M${-a - arc} ${y + arc}A${arc} ${arc} 0 0 0 ${-a} ${y}H${a}A${arc} ${arc} 0 0 0 ${a + arc} ${y + arc}`
      : straight > 0
        ? `M${-a} ${y + straight}V${y}H${a}V${y + straight}`
        : `M${-a} ${y}H${a}`
  return (
    <g strokeWidth={px}>
      <rect className={styles['stock']} x={-w / 2} y={-1.1 * R} width={w} height={1.1 * R} />
      <Label at={[w / 2 - 4 * px, -0.55 * R]} anchor="end" tone="muted">
        {m.wall}
      </Label>
      <path className={styles['engaged']} d={path} strokeWidth={2 * px} />
      <circle className={styles['bit']} cx={-a} cy={y} r={R} opacity={0.7} />
      {arc > 0 ? (
        <>
          <Label at={[-a - arc - 4 * px, y + arc]} anchor="end" tone="muted" halo>
            {m.leadIn}
          </Label>
          <Label at={[a + arc + 4 * px, y + arc]} anchor="start" tone="muted" halo>
            {m.leadOut}
          </Label>
          <DimArrow from={[a, y + arc]} to={[a + arc, y + arc]} label={m.r(len(arc, units))} />
        </>
      ) : straight > 0 ? (
        <>
          <Label at={[-a - 4 * px, y + straight]} anchor="end" tone="muted" halo>
            {m.leadIn}
          </Label>
          <DimArrow
            from={[a + 6 * px, y]}
            to={[a + 6 * px, y + straight]}
            label={len(straight, units)}
          />
        </>
      ) : (
        <Label at={[0, y + R + 8 * px]} tone="muted">
          {m.noLeads}
        </Label>
      )}
    </g>
  )
}
