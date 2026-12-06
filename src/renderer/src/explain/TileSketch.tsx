// Hardening DF228 RL10 (Plan): the Tiling (i)'s `sketch`: the stock along the push axis and the
// tiles' windows over it, stacked one row per tile, from the same `tileLayout` the plan tiles
// with (window = travel − 2 × margin, step = window − overlap); the first overlap and push are
// dimensioned. A tiled setup draws its stored tiles; an untiled one the layout of the fields'
// values; a layout the core refuses draws the stock against one window. The amber tile is the
// shown one. Doc: docs/conventions/info-tips.md#adoption (Tiling), docs/modes/tiling.md#ui
import { tileLayout } from '../../../core/plan/tiling'
import type { UnitSystem } from '../../../core/project/document'
import { explainMessages } from '../messages/explain'
import { Diagram, DimArrow, Label, usePx } from '../ui/explain'
import { len, lenUnit } from './format'
import styles from './views.module.css'

const m = explainMessages.tiles

export interface TileSketchInput {
  /** The stock's length along the push axis (mm). */
  readonly length: number
  /** 'X' or 'Y'. */
  readonly axis: string
  /** A tiled setup's tiles (mm): window, step and count; else the layout from `travel`. */
  readonly tiles?: { readonly window: number; readonly step: number; readonly count: number }
  readonly travel?: number
  readonly overlap?: number
  readonly margin?: number
  /** The setup's tile (0-based), drawn amber. */
  readonly index?: number
}

/** The tiles drawn: stored ones, else the core's layout; one window when it is refused. */
export function sketchTiles(p: TileSketchInput): {
  readonly window: number
  readonly step: number
  readonly count: number
} {
  if (p.tiles !== undefined) return p.tiles
  const travel = p.travel ?? p.length
  const l = tileLayout(p.length, travel, p.overlap ?? 0, p.margin ?? 0)
  if (typeof l === 'object') return l
  const window = Math.max(1, travel - 2 * (p.margin ?? 0))
  return { window, step: window, count: 1 }
}

const ROW = 12
const GAP = 6

export function TileSketch({
  input,
  units,
}: {
  input: TileSketchInput
  units: UnitSystem
}): React.JSX.Element {
  const t = sketchTiles(input)
  const unit = lenUnit(units)
  const overlap = t.count > 1 ? t.window - t.step : 0
  const span = Math.max(input.length, (t.count - 1) * t.step + t.window)
  // y down: the stock on top, one row per tile under it
  const stockH = 14
  const height = stockH + GAP + t.count * (ROW + GAP) + (t.count > 1 ? 26 : 0)
  const label = m.alt({
    length: len(input.length, units),
    axis: input.axis,
    count: t.count,
    window: len(t.window, units),
    push: len(t.step, units),
    overlap: len(overlap, units),
    unit,
  })
  return (
    <Diagram
      box={{ x: -4, y: -14, width: span + 8, height: height + 14 }}
      label={label}
      maxHeight={180}
    >
      <Body
        length={input.length}
        axis={input.axis}
        tiles={t}
        stockH={stockH}
        index={input.index ?? 0}
        overlapText={overlap > 0 ? m.overlap(len(overlap, units), unit) : undefined}
        pushText={t.count > 1 ? m.push(len(t.step, units), unit) : undefined}
      />
    </Diagram>
  )
}

function Body({
  length,
  axis,
  tiles,
  stockH,
  index,
  overlapText,
  pushText,
}: {
  length: number
  axis: string
  tiles: { readonly window: number; readonly step: number; readonly count: number }
  stockH: number
  index: number
  overlapText: string | undefined
  pushText: string | undefined
}): React.JSX.Element {
  const px = usePx()
  const rowY = (k: number) => stockH + GAP + k * (ROW + GAP)
  const last = rowY(tiles.count - 1) + ROW
  return (
    <g strokeWidth={px}>
      <rect className={styles['stock']} x={0} y={0} width={length} height={stockH} />
      <Label at={[length / 2, -7]} tone="muted">
        {m.stock(axis)}
      </Label>
      {Array.from({ length: tiles.count }, (_, k) => (
        <g key={k}>
          <rect
            className={k === index ? styles['window'] : styles['travel']}
            x={k * tiles.step}
            y={rowY(k)}
            width={tiles.window}
            height={ROW}
          />
          <Label
            at={[k * tiles.step + tiles.window / 2, rowY(k) + ROW / 2]}
            tone={k === index ? 'highlight' : 'normal'}
          >
            {m.tile(k + 1)}
          </Label>
        </g>
      ))}
      {pushText === undefined ? null : (
        <DimArrow from={[0, last + 10]} to={[tiles.step, last + 10]} label={pushText} />
      )}
      {overlapText === undefined ? null : (
        <DimArrow
          from={[tiles.step, last + 22]}
          to={[tiles.window, last + 22]}
          label={overlapText}
        />
      )}
    </g>
  )
}
