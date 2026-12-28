// DF1604: the turn of the stock between two setups as small pictures, one for each step: the stock
// as it lies before the step, the edge or side that moves marked, and an arrow the way it goes.
// Seen as the setup picture shows the stock (from the front right, above). Pure SVG.
// Doc: docs/modes/alignment.md#how-to-turn-the-stock-df1604
import type { SetupTurn, SetupTurnStep } from '../../../../core/plan/setup-header'
import { setupTurnMessages as m } from '../../messages/setup-turn'
import styles from './TurnPicture.module.css'

type P3 = readonly [number, number, number]

const W = 132
const H = 88
const PAD = 8

/** Isometric view from front-right-top (machine +X, −Y, +Z): SVG x right, y down. */
export const iso = ([x, y, z]: P3): [number, number] => [
  (x + y) / Math.SQRT2,
  (x - y - 2 * z) / Math.sqrt(6),
]

const STEPS = 24

/** The arrow's way over the stock (machine mm; Z 0 on the stock's top), from its start on. */
export function turnPath([X, Y, Z]: P3, t: SetupTurn): P3[] {
  const along = (from: number, to: number, at: (a: number) => P3): P3[] =>
    Array.from({ length: STEPS + 1 }, (_, i) => at(from + ((to - from) * i) / STEPS))
  if (t.up === undefined) {
    // about the spindle axis, flat on the top, counter-clockwise from the front
    const r = Math.max(X, Y) * 0.3
    const deg = t.turn === 270 ? -90 : (t.turn ?? 0)
    return along(-Math.PI / 2, -Math.PI / 2 + (deg * Math.PI) / 180, (a) => [
      X / 2 + r * Math.cos(a),
      Y / 2 + r * Math.sin(a),
      0,
    ])
  }
  const sideways = t.over === 'left' || t.over === 'right'
  const D = sideways ? X : Y
  const back = t.over === 'back' || t.over === 'right'
  const put = (d: number, z: number): P3 => {
    const c = back ? d : D - d
    return sideways ? [c, Y / 2, z] : [X / 2, c, z]
  }
  const high = Math.max(X, Y, Z) * 0.3
  return t.up === 'bottom'
    ? along(0, Math.PI, (a) => put(D / 2 - (D / 2) * Math.cos(a), high * Math.sin(a)))
    : along(0, Math.PI / 2, (a) =>
        put(D / 2 - (D / 2 + high / 2) * Math.cos(a), -Z / 2 + (Z / 2 + high) * Math.sin(a)),
      )
}

/** The top's edge the turn lifts and carries over (it lies opposite the way it goes). */
function liftedEdge([X, Y]: P3, t: SetupTurn): [P3, P3] | undefined {
  switch (t.over) {
    case 'back':
      return [
        [0, 0, 0],
        [X, 0, 0],
      ]
    case 'front':
      return [
        [0, Y, 0],
        [X, Y, 0],
      ]
    case 'right':
      return [
        [0, 0, 0],
        [0, Y, 0],
      ]
    case 'left':
      return [
        [X, 0, 0],
        [X, Y, 0],
      ]
    default:
      return undefined
  }
}

function StepPicture({ step }: { step: SetupTurnStep }): React.JSX.Element {
  const { size, turn } = step
  const [X, Y, Z] = size
  const path = turnPath(size, turn)
  const all = [
    ...path,
    ...([0, X] as const).flatMap((x) =>
      ([0, Y] as const).flatMap((y) => [[x, y, 0] as P3, [x, y, -Z] as P3]),
    ),
  ].map(iso)
  const xs = all.map((p) => p[0])
  const ys = all.map((p) => p[1])
  const [minX, maxX, minY, maxY] = [
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...ys),
    Math.max(...ys),
  ]
  // room below for "front"
  const k = Math.min((W - 2 * PAD) / (maxX - minX || 1), (H - 2 * PAD) / (maxY - minY || 1))
  const at = (p: P3): [number, number] => {
    const [x, y] = iso(p)
    return [
      (x - minX) * k + (W - (maxX - minX) * k) / 2,
      (y - minY) * k + (H - (maxY - minY) * k) / 2,
    ]
  }
  const pts = (ps: readonly P3[]) =>
    ps
      .map((p) =>
        at(p)
          .map((v) => v.toFixed(1))
          .join(','),
      )
      .join(' ')
  const line = path.map(at)
  const tip = line.at(-1)!
  const before = line.at(-4)!
  const a = Math.atan2(tip[1] - before[1], tip[0] - before[0])
  const wing = (d: number) =>
    `${(tip[0] - 8 * Math.cos(a + d)).toFixed(1)},${(tip[1] - 8 * Math.sin(a + d)).toFixed(1)}`
  const edge = liftedEdge(size, turn)
  const label = at([X / 2, 0, -Z])
  return (
    <svg className={styles['step']} viewBox={`0 0 ${W} ${H + 8}`} aria-hidden="true">
      <polygon
        className={styles['side']}
        points={pts([
          [0, 0, 0],
          [X, 0, 0],
          [X, 0, -Z],
          [0, 0, -Z],
        ])}
      />
      <polygon
        className={styles['side']}
        points={pts([
          [X, 0, 0],
          [X, Y, 0],
          [X, Y, -Z],
          [X, 0, -Z],
        ])}
      />
      <polygon
        className={styles['top']}
        points={pts([
          [0, 0, 0],
          [X, 0, 0],
          [X, Y, 0],
          [0, Y, 0],
        ])}
      />
      {edge === undefined ? null : <polyline className={styles['edge']} points={pts(edge)} />}
      <polyline
        className={styles['way']}
        points={line.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ')}
      />
      <polygon
        className={styles['head']}
        points={`${tip[0].toFixed(1)},${tip[1].toFixed(1)} ${wing(0.45)} ${wing(-0.45)}`}
      />
      <text className={styles['front']} x={label[0] - 6} y={label[1] + 11} textAnchor="end">
        {m.front}
      </text>
    </svg>
  )
}

/** The steps of a turn in a row; nothing when the stock stays as it lies. */
export function TurnPicture({
  steps,
  turn,
}: {
  steps: readonly SetupTurnStep[]
  turn: SetupTurn
}): React.JSX.Element | null {
  if (steps.length === 0) return null
  return (
    <span className={styles['steps']} role="img" aria-label={m.picture(m.words(turn))}>
      {steps.map((s, i) => (
        <StepPicture key={i} step={s} />
      ))}
    </span>
  )
}
