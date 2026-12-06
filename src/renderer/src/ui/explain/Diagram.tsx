// Adopted from cnc-code `src/ui/explain/Diagram.tsx` (port: the geometry and label rules as-is;
// colours and type from tokens in explain.module.css; the width from the slot, `useWidth`, instead
// of a fixed 356 px). A drawing in an active (i)'s slot: `diagram` and `sketch` views draw in their
// own units (mm for the CNC ones) inside a `Diagram`, which fits them to the slot. React only.
// Doc: docs/conventions/info-tips.md#view-kinds
import { createContext, useContext, type ReactNode } from 'react'
import { useDrawingFit } from './fit'
import { spreadLabels } from './scale'
import { useWidth } from './useWidth'
import styles from './explain.module.css'

/** Tallest a drawing is drawn, px. */
const MAX_HEIGHT = 200

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/**
 * A drawing's colour role (explain.module.css): `normal` --text, `muted` --text-muted,
 * `highlight` the amber of the active (i) (--accent-icon lines, --text-accent text), `warn`
 * --warning, `danger` --danger, `accent` --info (cnc-code's blue accent; DFYOM keeps amber for
 * the highlight).
 */
export type Tone = 'normal' | 'muted' | 'highlight' | 'warn' | 'danger' | 'accent'

/** Drawing units per screen pixel, so lines and text keep their size at any scale. */
const PxContext = createContext(1)
export const usePx = (): number => useContext(PxContext)
/** The drawing's box, so a primitive can keep its labels inside it. */
const BoxContext = createContext<Box>({ x: 0, y: 0, width: 0, height: 0 })

/** `className` of a tone (for a caller's own shapes). */
export const toneClass = (tone: Tone): string => styles[tone] ?? ''

/**
 * An SVG of `box` (SVG coordinates: y down), scaled to fit the slot's width and at most
 * `maxHeight` px tall (and at most the `DrawingFit` height where its view is shown). `label` is its text alternative: say the numbers it draws.
 */
export function Diagram(props: {
  box: Box
  label: string
  maxHeight?: number
  children: ReactNode
}): React.JSX.Element {
  const { box } = props
  const [ref, width] = useWidth<HTMLDivElement>()
  // DF228 RL6: at most as tall as the panel leaves for it (a view in a short dock pane)
  const fit = useDrawingFit()
  const maxHeight = Math.min(props.maxHeight ?? MAX_HEIGHT, fit ?? Infinity)
  const s = Math.min(width / box.width, maxHeight / box.height)
  return (
    <div ref={ref} className={styles['fit']}>
      <svg
        className={styles['diagram']}
        role="img"
        aria-label={props.label}
        viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`}
        width={Math.round(box.width * s)}
        height={Math.round(box.height * s)}
      >
        <PxContext.Provider value={1 / s}>
          <BoxContext.Provider value={box}>{props.children}</BoxContext.Provider>
        </PxContext.Provider>
      </svg>
    </div>
  )
}

type Pt = readonly [number, number]

/** Arrowhead size, px: length along the line and half-width. */
const HEAD = 5
const WING = 2.5
/** Label height along a chain, px: the 11 px text and a little air. */
const LABEL_SIZE = 13

/** An arrowhead with its tip at `p`, its body towards (dx, dy). */
function headPath(p: Pt, dx: number, dy: number, px: number): string {
  const h = HEAD * px
  const w = WING * px
  return (
    `M${p[0]} ${p[1]}L${p[0] + dx * h - dy * w} ${p[1] + dy * h + dx * w}` +
    `L${p[0] + dx * h + dy * w} ${p[1] + dy * h - dx * w}Z`
  )
}

/**
 * The two heads of a dimension from `a` to `b` (unit direction u): inside pointing out, or,
 * on a span shorter than both heads, outside pointing in, with the line run out to them. Shared
 * with the Plan operation drawing (PW9, `px` 1: screen space).
 */
export function dimHeads(
  a: Pt,
  b: Pt,
  ux: number,
  uy: number,
  px: number,
): { heads: string; runOut: string } {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1])
  if (len >= 2 * HEAD * px + 2 * px) {
    return { heads: headPath(a, ux, uy, px) + headPath(b, -ux, -uy, px), runOut: '' }
  }
  const out = (HEAD + 4) * px
  return {
    heads: headPath(a, -ux, -uy, px) + headPath(b, ux, uy, px),
    runOut:
      `M${a[0]} ${a[1]}L${a[0] - ux * out} ${a[1] - uy * out}` +
      `M${b[0]} ${b[1]}L${b[0] + ux * out} ${b[1] + uy * out}`,
  }
}

/** How a label sits beside a line whose left normal is (nx, ny): anchored on that side. */
const sideAnchor = (nx: number): 'start' | 'middle' | 'end' =>
  nx > 0.5 ? 'start' : nx < -0.5 ? 'end' : 'middle'

const cls = (...names: (string | false | undefined)[]): string =>
  names
    .filter((n): n is string => typeof n === 'string' && n !== '')
    .map((n) => styles[n] ?? n)
    .join(' ')

/**
 * A dimension: a line with an arrowhead at each end from `from` to `to` (outside when the span
 * is too short for them), and `label` beside its middle, on the left of the direction of
 * travel, fully off the line. `offset` (px) moves it sideways off the measured edge, with
 * extension lines. Two or more dimensions on one line are a `DimChain`.
 */
export function DimArrow(props: {
  from: Pt
  to: Pt
  label?: string
  offset?: number
  tone?: Tone
}): React.JSX.Element | null {
  const px = usePx()
  const [x0, y0] = props.from
  const [x1, y1] = props.to
  const len = Math.hypot(x1 - x0, y1 - y0)
  if (len === 0) return null
  const ux = (x1 - x0) / len
  const uy = (y1 - y0) / len
  // Left of the direction of travel.
  const nx = uy
  const ny = -ux
  const off = (props.offset ?? 0) * px
  const a: Pt = [x0 + nx * off, y0 + ny * off]
  const b: Pt = [x1 + nx * off, y1 + ny * off]
  const { heads, runOut } = dimHeads(a, b, ux, uy, px)
  const tone = props.tone ?? 'highlight'
  const anchor = sideAnchor(nx)
  // Centred text needs half its height clear of the line; anchored text only a small gap.
  const gap = (anchor === 'middle' ? 7 : 4) * px
  return (
    <g className={cls('dim', tone)}>
      {off !== 0 && (
        <path
          className={cls('ext')}
          d={`M${x0} ${y0}L${a[0] + nx * 3 * px} ${a[1] + ny * 3 * px}M${x1} ${y1}L${b[0] + nx * 3 * px} ${b[1] + ny * 3 * px}`}
          strokeWidth={0.75 * px}
        />
      )}
      <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} strokeWidth={px} />
      {runOut && <path className={cls('ext')} d={runOut} strokeWidth={px} />}
      <path className={cls('head')} d={heads} />
      {props.label && (
        <Label
          at={[(a[0] + b[0]) / 2 + nx * gap, (a[1] + b[1]) / 2 + ny * gap]}
          anchor={anchor}
          tone={tone}
          halo
        >
          {props.label}
        </Label>
      )}
    </g>
  )
}

/**
 * A text in the drawing at `at`, a fixed 11 px whatever the drawing's scale. `halo` draws a
 * stroke in the view's background colour behind it, for text over material or lines.
 */
export function Label(props: {
  at: Pt
  anchor?: 'start' | 'middle' | 'end'
  tone?: Tone
  halo?: boolean
  children: ReactNode
}): React.JSX.Element {
  const px = usePx()
  return (
    <text
      className={cls('label', props.tone ?? 'normal', props.halo === true && 'halo')}
      x={props.at[0]}
      y={props.at[1]}
      fontSize={11 * px}
      strokeWidth={props.halo === true ? 3 * px : undefined}
      textAnchor={props.anchor ?? 'middle'}
      dominantBaseline="middle"
    >
      {props.children}
    </text>
  )
}

/**
 * Dimensions end to end down one vertical line (a stack of depths down a cross-section), in
 * SVG coordinates (y down). The labels are laid out together (`spreadLabels`): beside their
 * span's middle when there is room, moved along the line with a short leader when there
 * isn't, never closer than one label height and kept inside the drawing; a span too short for
 * its arrowheads draws them outside.
 */
export function DimChain(props: {
  /** Where the line runs, in drawing units: its x. */
  at: number
  /** The dimension ends down the line, in order (y increasing): one more than `spans`. */
  stops: readonly number[]
  spans: readonly { label: string; tone?: Tone }[]
  /** Which side the labels go. */
  side: 'left' | 'right'
}): React.JSX.Element {
  const px = usePx()
  const box = useContext(BoxContext)
  const { at, stops, spans } = props
  const dir = props.side === 'right' ? 1 : -1
  const mids = spans.map((_, i) => (stops[i]! + stops[i + 1]!) / 2)
  // Laid out in screen px, so the label size is the same at any scale.
  const half = LABEL_SIZE / 2
  const placed = spreadLabels(
    mids.map((m) => m / px),
    LABEL_SIZE,
    box.height > 0 ? [box.y / px + half, (box.y + box.height) / px - half] : undefined,
  ).map((y) => y * px)
  const tick = 3 * px
  return (
    <g>
      {spans.map((span, i) => {
        const y0 = stops[i]!
        const y1 = stops[i + 1]!
        if (!(y1 > y0)) return null
        const tone = span.tone ?? 'highlight'
        const { heads, runOut } = dimHeads([at, y0], [at, y1], 0, 1, px)
        const moved = Math.abs(placed[i]! - mids[i]!) > 2 * px
        const lx = at + dir * (moved ? 8 : 4) * px
        return (
          <g key={i} className={cls('dim', tone)}>
            <line x1={at} y1={y0} x2={at} y2={y1} strokeWidth={px} />
            <path
              className={cls('ext')}
              d={`M${at - tick} ${y0}L${at + tick} ${y0}M${at - tick} ${y1}L${at + tick} ${y1}`}
              strokeWidth={0.75 * px}
            />
            {runOut && <path className={cls('ext')} d={runOut} strokeWidth={px} />}
            <path className={cls('head')} d={heads} />
            {moved && (
              <path
                className={cls('ext')}
                d={`M${at + dir * 1.5 * px} ${mids[i]}L${lx - dir * 1.5 * px} ${placed[i]}`}
                strokeWidth={0.75 * px}
              />
            )}
            <Label at={[lx, placed[i]!]} anchor={dir > 0 ? 'start' : 'end'} tone={tone} halo>
              {span.label}
            </Label>
          </g>
        )
      })}
    </g>
  )
}
