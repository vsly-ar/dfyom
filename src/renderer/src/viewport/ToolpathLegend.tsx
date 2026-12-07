// The toolpath legend (hardening DF225 U1, MQ9): the four role groups of the drawn toolpath as
// toggle buttons, each with its line sample (cut, entry, lead and link solid; non-cutting dashed);
// a pressed button's group is drawn, a released one hidden. Bottom left over the 3D view in Plan
// and Run, whenever toolpaths are drawn. The hover label names the move under the pointer.
// Props only. Doc: docs/conventions/ui.md#toolpath-roles-df225-u1,
// docs/plans/proposal-toolpath-ir.md#uses-of-roles
import { useId } from 'react'
import { viewportMessages } from '../messages/viewport'
import { Info, tipArticle, Tooltip } from '../ui'
import { ROLE_GROUPS, type RoleGroup } from './toolpath-lines'
import styles from './Viewport.module.css'

const m = viewportMessages.toolpath

export function ToolpathLegend({
  hidden,
  onToggle,
}: {
  hidden: ReadonlySet<RoleGroup>
  onToggle(group: RoleGroup): void
}): React.JSX.Element {
  const tipId = useId()
  return (
    <div
      role="group"
      aria-label={m.legend}
      aria-describedby={tipId}
      className={styles['toolpathLegend']}
      data-help-article={tipArticle(m.legendTip)}
    >
      {ROLE_GROUPS.map((g) => (
        <Tooltip key={g} content={m.group[g]} line={m.groupLine[g]} side="top" align="start">
          <button
            type="button"
            aria-pressed={!hidden.has(g)}
            data-group={g}
            className={styles['toolpathLegendItem']}
            onClick={() => onToggle(g)}
          >
            <svg className={styles['toolpathSwatch']} viewBox="0 0 20 4" aria-hidden="true">
              <line x1="0" y1="2" x2="20" y2="2" />
            </svg>
            {m.group[g]}
          </button>
        </Tooltip>
      ))}
      <Info id={tipId} label={m.legendAbout} side="top" align="start" testId="toolpath-legend-info">
        {m.legendTip}
      </Info>
    </div>
  )
}
