// Time and length by move class (hardening DF225 U2): cutting, entry and non-cutting, each with
// its estimated time and path length, as the setup inspector's Overview ("Time", a grid) and each
// tool run of "Tool changes" (one wrapping line) show them. Pure: the totals come from
// `runClassStats` (core), one source with `plan_get`.
// Doc: docs/modes/plan-v0.1.md#time-and-length-by-class, docs/conventions/ui.md#design-and-plan-controls-v02
import type { ClassStats, MoveRoleClass } from '../../../../core/toolpath/model'
import type { UnitSystem } from '../../../../core/project/document'
import { formatDuration, formatPathLength, planMessages } from '../../messages/plan'
import { Tooltip } from '../../ui'
import styles from './ClassBreakdown.module.css'

const m = planMessages.moveClasses
const CLASSES: readonly MoveRoleClass[] = ['cutting', 'entry', 'nonCutting']

export function ClassBreakdown({
  classes,
  units,
  layout,
}: {
  classes: ClassStats
  units: UnitSystem
  /** `grid`: one row per class with aligned columns; `inline`: one wrapping line. */
  layout: 'grid' | 'inline'
}): React.JSX.Element {
  return (
    <dl className={styles[layout]}>
      {CLASSES.map((k) => (
        <Tooltip key={k} content={m.hint[k]}>
          <div className={styles['item']}>
            <dt>{m.name[k]}</dt>
            <dd>
              <span>{formatDuration(classes[k].seconds)}</span>
              <span className={styles['length']}>{formatPathLength(classes[k].length, units)}</span>
            </dd>
          </div>
        </Tooltip>
      ))}
    </dl>
  )
}
