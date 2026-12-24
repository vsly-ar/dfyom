// The finish pattern of a facing, as small pictures drawn by the pattern's own generator
// (`coverSets`), the name under each. Doc: docs/modes/covering-finish.md#in-plan
import type { CoverPattern } from '../../../../../core/plan/passes/cover'
import { CROSS_ANGLE } from '../../../../../core/plan/passes/cover'
import { coverSets } from '../../../../../core/toolpath/cover'
import { facingRegion } from '../../../../../core/toolpath/keep-out'
import { planMessages } from '../../../messages/plan'
import { Field, LabelInfo, SegmentedControl, type FieldMessage } from '../../../ui'
import styles from './Workbench.module.css'

const w = planMessages.workbench

/** `lines`: the facing's rows, zigzag or one way. */
export type FinishChoice = 'lines' | CoverPattern

/** The pictured face and the stepover on it (mm = px). */
const FACE = { length: 44, width: 28, stepover: 4.5 } as const
/** Each choice's sets of rows (degrees). */
const SETS: Readonly<Record<FinishChoice, readonly number[]>> = {
  lines: [0],
  crosshatch: [CROSS_ANGLE, CROSS_ANGLE + 90],
}
const CHOICES = Object.keys(SETS) as FinishChoice[]

/** The picture's paths: one per set, its strokes joined as the tool links them. */
export function patternPaths(choice: FinishChoice): string[] {
  const { length, width, stepover } = FACE
  return coverSets(
    { pattern: 'crosshatch', area: facingRegion(length, width, 0), angles: SETS[choice] },
    stepover,
  ).map(
    (strokes) =>
      `M${strokes
        .flat()
        .map(([x, y]) => `${+x.toFixed(2)} ${+(width - y).toFixed(2)}`)
        .join('L')}`,
  )
}

const PICTURES = Object.fromEntries(CHOICES.map((c) => [c, patternPaths(c)])) as Record<
  FinishChoice,
  string[]
>

export function FinishPattern({
  value,
  readOnly,
  messages,
  onChoose,
}: {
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
          options={CHOICES.map((c) => ({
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
