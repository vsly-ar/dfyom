// The finish pattern of a facing or a pocket's floor, as small pictures drawn by the pattern's own generator
// (`coverSets`), the name under each. Doc: docs/modes/covering-finish.md#in-plan
import type { Seg } from '../../../../../core/toolpath/path'
import { segPoint } from '../../../../../core/toolpath/path'
import { COVER_MORPH, CROSS_ANGLE } from '../../../../../core/plan/passes/cover'
import { coverSets, strokeStart } from '../../../../../core/toolpath/cover'
import { facingRegion } from '../../../../../core/toolpath/keep-out'
import type { FacingCover } from '../../../../../core/toolpath/model'
import { planMessages } from '../../../messages/plan'
import { Field, LabelInfo, SegmentedControl, type FieldMessage } from '../../../ui'
import styles from './Workbench.module.css'
import type { FinishChoice } from './workbench-model'

const w = planMessages.workbench

/** The pictured face and the stepover on it (mm = px). */
const FACE = { length: 44, width: 28, stepover: 4.5 } as const
const area = facingRegion(FACE.length, FACE.width, 0)
/** Each choice on it. */
const COVERS: Readonly<Record<Exclude<FinishChoice, 'offset'>, FacingCover>> = {
  lines: { pattern: 'crosshatch', area, angles: [0] },
  crosshatch: { pattern: 'crosshatch', area, angles: [CROSS_ANGLE, CROSS_ANGLE + 90] },
  rings: { pattern: 'rings', area, centre: [FACE.length / 2, FACE.width / 2] },
  outlineRings: { pattern: 'outlineRings', area, face: area, morph: COVER_MORPH },
}
const PATTERNS = ['crosshatch', 'rings', 'outlineRings'] as const
/** What each kind may choose, its own floor first. */
const CHOICES = {
  facing: ['lines', ...PATTERNS],
  pocket: ['offset', ...PATTERNS],
} as const satisfies Record<string, readonly FinishChoice[]>

const at = ([x, y]: readonly [number, number]) => `${+x.toFixed(2)} ${+(FACE.width - y).toFixed(2)}`

/** A piece as SVG, an arc in two halves (a whole circle has no other form). */
function drawn(s: Seg): string {
  if (s.kind === 'line') return `L${at(s.to)}`
  // the picture's y points down
  const turn = s.sweep > 0 ? 0 : 1
  return [0.5, 1]
    .map(
      (u) => `A${+s.radius.toFixed(2)} ${+s.radius.toFixed(2)} 0 0 ${turn} ${at(segPoint(s, u))}`,
    )
    .join('')
}

/** A pocket's floor without a pattern: rings a stepover apart, in from its wall. */
function offsetPaths(): string[] {
  const paths: string[] = []
  for (let d = 0; 2 * d < FACE.width; d += FACE.stepover) {
    const [x, y] = [FACE.length - d, FACE.width - d]
    paths.push(`M${at([d, d])}L${at([x, d])}L${at([x, y])}L${at([d, y])}Z`)
  }
  return paths
}

/** The picture's paths: one per set, its rows joined as the tool links them, rings on their own. */
export function patternPaths(choice: FinishChoice): string[] {
  if (choice === 'offset') return offsetPaths()
  const cover = COVERS[choice]
  const linked = cover.pattern === 'crosshatch'
  return coverSets(cover, FACE.stepover).map((strokes) =>
    strokes
      .map(
        (s, i) =>
          `${i > 0 && linked ? 'L' : 'M'}${at(strokeStart(s))}${s.segs.map(drawn).join('')}`,
      )
      .join(''),
  )
}

const PICTURES = Object.fromEntries(
  (['lines', 'offset', ...PATTERNS] as const).map((c) => [c, patternPaths(c)]),
) as Record<FinishChoice, string[]>

export function FinishPattern({
  kind,
  value,
  readOnly,
  messages,
  onChoose,
}: {
  kind: 'facing' | 'pocket'
  value: FinishChoice
  readOnly: boolean
  messages: FieldMessage[]
  onChoose: (choice: FinishChoice) => void
}): React.JSX.Element {
  return (
    <div className={styles['finishPattern']}>
      {/* the pictures need the whole width: their label stands above, with its (i) */}
      <LabelInfo label={planMessages.about(w.finishPattern)} info={w.tips.finishPattern}>
        {w.finishPattern}
      </LabelInfo>
      <Field
        label={w.finishPattern}
        kind="toggle"
        layout="full"
        readOnly={readOnly}
        info={w.tips.finishPattern}
        messages={messages}
      >
        <SegmentedControl<FinishChoice>
          wrap
          label={w.finishPattern}
          className={styles['finishPatterns']}
          options={CHOICES[kind].map((c) => ({
            value: c,
            label: w.finishPatterns[c],
            icon: (
              <svg viewBox={`-1 -1 ${FACE.length + 2} ${FACE.width + 2}`} data-pattern={c}>
                {PICTURES[c].map((d) => (
                  <path key={d} d={d} />
                ))}
              </svg>
            ),
          }))}
          value={value}
          disabled={readOnly}
          onValueChange={(c) => {
            if (c !== value) onChoose(c)
          }}
        />
      </Field>
    </div>
  )
}
