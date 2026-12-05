// Adopted from cnc-code `src/ui/explain/Chart.tsx` (port: the structure as-is; styles from tokens
// in explain.module.css; the width from the slot). A small chart for a `chart` view: an x axis with
// bands (a recommended range), markers (the current value, a limit), bars (one range per row),
// columns (a histogram) and lines (a curve, with a y axis). Inline SVG; the numbers come from the
// caller's core functions. React only. Doc: docs/conventions/info-tips.md#view-kinds
import type { Tone } from './Diagram'
import { fmtNum, linearScale, niceTicks } from './scale'
import { useWidth } from './useWidth'
import styles from './explain.module.css'

export interface ChartAxis {
  min: number
  max: number
  unit?: string
  /** Axis name, under the ticks ("Override"). */
  title?: string
}

export type ChartMark =
  /** A range on x; with `axis: 'y'` (and a y axis) a range of y across the plot. */
  | { kind: 'band'; from: number; to: number; label?: string; tone?: Tone; axis?: 'x' | 'y' }
  /** A value on the axis; drawn as "label value" ("Now 120"). */
  | { kind: 'marker'; at: number; label: string; tone?: Tone }
  | { kind: 'line'; points: readonly (readonly [number, number])[]; label: string; tone?: Tone }
  | { kind: 'bars'; bars: readonly { label: string; from: number; to: number; tone?: Tone }[] }
  /**
   * Columns standing on the x axis (a histogram), drawn behind the other marks: column i spans
   * from + i·step … from + (i+1)·step, `values` 0 … 1 of the plot's height.
   */
  | {
      kind: 'columns'
      from: number
      step: number
      values: readonly number[]
      label: string
      tone?: Tone
    }

const ROW = 16
const PAD = { top: 18, right: 12, bottom: 30 }

/** The marks as words, for the chart's text alternative. */
export function describeMarks(marks: readonly ChartMark[], unit = ''): string {
  const u = unit ? ` ${unit}` : ''
  return marks
    .map((m) => {
      switch (m.kind) {
        case 'band':
          return `${m.label ?? 'band'} ${fmtNum(m.from)}–${fmtNum(m.to)}${m.axis === 'y' ? '' : u}`
        case 'marker':
          return `${m.label}: ${fmtNum(m.at)}${u}`
        case 'line':
        case 'columns':
          return m.label
        case 'bars':
          return m.bars.map((b) => `${b.label} ${fmtNum(b.from)}–${fmtNum(b.to)}${u}`).join(', ')
      }
    })
    .join('; ')
}

const tone = (t: Tone | undefined, fallback: Tone): string => styles[t ?? fallback] ?? ''

export function Chart(props: {
  /** What the chart shows; with the marks in words, its text alternative. */
  label: string
  x: ChartAxis
  /** For `line` marks; without it the chart is a strip along x. */
  y?: ChartAxis
  marks: readonly ChartMark[]
}): React.JSX.Element {
  const { x: xa, y: ya, marks } = props
  const [ref, width] = useWidth<HTMLDivElement>()
  const rows = marks.reduce((n, m) => n + (m.kind === 'bars' ? m.bars.length : 0), 0)
  const left = ya ? 44 : 12
  const plotH = ya ? 120 : Math.max(26, rows * ROW + 8)
  const height = PAD.top + plotH + PAD.bottom
  const x = linearScale([xa.min, xa.max], [left, width - PAD.right])
  const y = ya ? linearScale([ya.min, ya.max], [PAD.top + plotH, PAD.top]) : null
  const top = PAD.top
  const bottom = PAD.top + plotH
  const clampX = (v: number) => Math.min(Math.max(v, xa.min), xa.max)
  const xTicks = niceTicks(xa.min, xa.max, 5)
  const yTicks = ya ? niceTicks(ya.min, ya.max, 4) : []
  let row = 0

  return (
    <div ref={ref} className={styles['fit']}>
      <svg
        className={styles['chart']}
        role="img"
        aria-label={`${props.label}. ${describeMarks(marks, xa.unit)}`}
        viewBox={`0 0 ${width} ${height}`}
        width={width}
        height={height}
      >
        <rect
          className={styles['plot']}
          x={left}
          y={top}
          width={width - PAD.right - left}
          height={plotH}
        />
        {marks.map((m, i) =>
          m.kind === 'columns' ? (
            <path
              key={i}
              className={`${styles['columns']} ${tone(m.tone, 'muted')}`}
              d={m.values
                .map((v, k) => {
                  const h = Math.min(1, Math.max(0, v)) * plotH
                  if (h <= 0) return ''
                  const x0 = x(clampX(m.from + k * m.step))
                  // At least 2 px wide, so a single busy value still shows.
                  const x1 = Math.max(x(clampX(m.from + (k + 1) * m.step)), x0 + 2)
                  return `M${x0} ${bottom}V${bottom - h}H${x1}V${bottom}Z`
                })
                .join('')}
            />
          ) : null,
        )}
        {y &&
          ya &&
          marks.map((m, i) =>
            m.kind === 'band' && m.axis === 'y' ? (
              <g key={i} className={`${styles['band']} ${tone(m.tone, 'accent')}`}>
                <rect
                  x={left}
                  y={y(Math.min(m.to, ya.max))}
                  width={width - PAD.right - left}
                  height={Math.max(1, y(Math.max(m.from, ya.min)) - y(Math.min(m.to, ya.max)))}
                />
                {m.label && (
                  <text
                    x={width - PAD.right - 4}
                    y={y(Math.min(m.to, ya.max)) + 11}
                    textAnchor="end"
                  >
                    {m.label}
                  </text>
                )}
              </g>
            ) : null,
          )}
        {marks.map((m, i) =>
          m.kind === 'band' && m.axis !== 'y' ? (
            <g key={i} className={`${styles['band']} ${tone(m.tone, 'accent')}`}>
              <rect
                x={x(clampX(m.from))}
                y={top}
                width={Math.max(1, x(clampX(m.to)) - x(clampX(m.from)))}
                height={plotH}
              />
              {m.label && (
                <text x={(x(clampX(m.from)) + x(clampX(m.to))) / 2} y={top - 5} textAnchor="middle">
                  {m.label}
                </text>
              )}
            </g>
          ) : null,
        )}
        {marks.map((m, i) =>
          m.kind === 'bars' ? (
            <g key={i} className={styles['bars']}>
              {m.bars.map((b) => {
                const at = top + 4 + row++ * ROW
                return (
                  <g key={b.label} className={tone(b.tone, 'muted')}>
                    <rect
                      x={x(clampX(b.from))}
                      y={at}
                      width={Math.max(2, x(clampX(b.to)) - x(clampX(b.from)))}
                      height={ROW - 5}
                      rx={2}
                    />
                    <text x={left + 3} y={at + ROW / 2 - 2} dominantBaseline="middle">
                      {b.label}
                    </text>
                  </g>
                )
              })}
            </g>
          ) : null,
        )}
        {y &&
          marks.map((m, i) =>
            m.kind === 'line' ? (
              <polyline
                key={i}
                className={`${styles['line']} ${tone(m.tone, 'accent')}`}
                points={m.points.map(([px, py]) => `${x(px)},${y(py)}`).join(' ')}
              />
            ) : null,
          )}
        {marks.map((m, i) => {
          if (m.kind !== 'marker') return null
          const at = x(clampX(m.at))
          const end = at > (left + width) / 2
          return (
            <g key={i} className={`${styles['marker']} ${tone(m.tone, 'highlight')}`}>
              <line x1={at} y1={top - 2} x2={at} y2={bottom} />
              <text x={end ? at - 4 : at + 4} y={top + 9} textAnchor={end ? 'end' : 'start'}>
                {m.label} {fmtNum(m.at)}
              </text>
            </g>
          )
        })}
        <g className={styles['axis']}>
          <line x1={left} y1={bottom} x2={width - PAD.right} y2={bottom} />
          {xTicks.map((t) => (
            <g key={t}>
              <line x1={x(t)} y1={bottom} x2={x(t)} y2={bottom + 3} />
              <text x={x(t)} y={bottom + 13} textAnchor="middle">
                {fmtNum(t)}
              </text>
            </g>
          ))}
          <text x={width - PAD.right} y={bottom + 26} textAnchor="end">
            {[xa.title, xa.unit].filter(Boolean).join(', ')}
          </text>
          {y &&
            yTicks.map((t) => (
              <g key={t}>
                <line x1={left - 3} y1={y(t)} x2={left} y2={y(t)} />
                <text x={left - 5} y={y(t)} textAnchor="end" dominantBaseline="middle">
                  {fmtNum(t)}
                </text>
              </g>
            ))}
          {ya && (
            <text x={4} y={top - 6}>
              {[ya.title, ya.unit].filter(Boolean).join(', ')}
            </text>
          )}
        </g>
      </svg>
    </div>
  )
}
