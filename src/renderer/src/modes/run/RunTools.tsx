// Hardening DF972: the inspector's "Tools" group: the tools of the chosen plan's setup in the order
// its program first uses them (`setupTools`: the program's numbers and stickouts), each with its
// number, name, diameter and the stickout to set; during a run of the setup the tool in the spindle
// is marked. Read-only, closed until the user opens it.
// Doc: docs/modes/run-layout.md#tools-of-the-setup-df972
import { useMemo } from 'react'
import type { LoadedPlan } from '../../../../core/plan/plan'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import { setupTools, type SetupTool } from '../../../../core/plan/program-tools'
import type { UnitSystem } from '../../../../core/project/document'
import type { RunStatus } from '../../../../core/run/service'
import { spindleToolKey } from '../../../../core/run/spindle-tool'
import { runMessages, runTip, runTips } from '../../messages/run'
import { stickoutMessages, stickoutValue } from '../../messages/stickout'
import { useRegion2d } from '../../shell/ShellContext'
import { InspectorGroup, LabelInfo, StatusChip, TruncatedText } from '../../ui'
import { activeJob } from './machine-state'
import styles from './Run.module.css'

const m = runMessages.toolList

/**
 * The listed tool a run of this setup has in the spindle: the one main recorded when it was
 * confirmed (DF712), so none while a tool change waits.
 */
function toolInSpindle(
  plan: LoadedPlan,
  setup: SetupDTO,
  tools: readonly SetupTool[],
  status: RunStatus,
): SetupTool | undefined {
  const run = activeJob(status)?.plan
  const key = status.toolInSpindle?.tool?.key
  if (key === undefined || run?.planId !== plan.dto.id || run.setupId !== setup.id) return undefined
  return tools.find((t) => {
    const copy = plan.dto.snapshots.find((s) => s.id === t.toolId)
    return (
      copy !== undefined && t.stickout !== undefined && spindleToolKey(copy, [t.stickout]) === key
    )
  })
}

export function RunTools({
  plan,
  setup,
  status,
  units,
}: {
  plan: LoadedPlan
  setup: SetupDTO
  status: RunStatus
  units: UnitSystem
}): React.JSX.Element | null {
  const port = useRegion2d()
  const tools = useMemo(() => setupTools(plan, setup, port), [plan, setup, port])
  // a setup without a program (all of it already cut): nothing to set up
  if (tools !== 'leg' && tools.length === 0) return null
  const current = tools === 'leg' ? undefined : toolInSpindle(plan, setup, tools, status)
  return (
    <InspectorGroup
      title={m.title}
      collapsible
      rememberKey="run.toolList"
      summary={tools === 'leg' ? runMessages.preflight.legZero : String(tools.length)}
      info={runTips.toolList}
      infoLabel={runMessages.about(m.title)}
      data-run-tools=""
    >
      {tools === 'leg' ? (
        <LabelInfo
          label={runMessages.about(runMessages.preflight.legZero)}
          info={runTip('laser', runMessages.preflight.legZeroHint)}
        >
          {runMessages.preflight.legZero}
        </LabelInfo>
      ) : (
        <ol className={styles['toolList']} aria-label={m.title}>
          {tools.map((t) => (
            <li
              key={t.toolId}
              className={styles['toolListRow']}
              aria-current={t === current ? 'true' : undefined}
            >
              <span className={styles['toolListNumber']}>
                {runMessages.operations.toolShort(t.n)}
              </span>
              <span className={styles['toolListName']}>
                <TruncatedText>{t.tool.name}</TruncatedText>
              </span>
              {t === current ? <StatusChip tone="info">{m.inSpindle}</StatusChip> : null}
              <span className={styles['toolListFacts']}>
                {m.diameter(t.tool.diameter.canonical, units)}
                {t.stickout === undefined
                  ? null
                  : stickoutMessages.after(stickoutValue(t.stickout, units), t.exact)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </InspectorGroup>
  )
}
