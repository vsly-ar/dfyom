// Hardening DF972 (DF1674 RS3: in the navigator): the "Tools" group: the tools of the chosen plan's setup in the order
// its program first uses them (`setupTools`: the program's numbers and stickouts), each with its
// number, name, diameter and the stickout to set; during a run of the setup the tool in the spindle
// is marked, and the tool of the pass under the pointer or chosen in the list is highlighted.
// Read-only, closed until the user opens it. Under it the current tool (DF216).
// Doc: docs/modes/run-layout.md#tools-of-the-setup-df972, #left-and-right-df1674
import { useMemo } from 'react'
import type { LoadedPlan } from '../../../../core/plan/plan'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import { setupTools, type SetupTool } from '../../../../core/plan/program-tools'
import type { UnitSystem } from '../../../../core/project/document'
import { spindleToolKey } from '../../../../core/run/spindle-tool'
import { runMessages, runTip, runTips } from '../../messages/run'
import { stickoutMessages, stickoutValue } from '../../messages/stickout'
import { useRegion2d } from '../../shell/ShellContext'
import { InspectorGroup, LabelInfo, StatusChip, TruncatedText } from '../../ui'
import { activeJob, isConnected } from './machine-state'
import { setupChangeTools } from './plan-info'
import { useRun } from './run-store'
import { useSettledStatus, type SettledStatus } from './settled-status'
import { withToolName } from './ToolName'
import { useRunWorkholding } from './useRunWorkholding'
import { ZConfirm } from './ZConfirm'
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
  status: SettledStatus,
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
  status: SettledStatus
  units: UnitSystem
}): React.JSX.Element | null {
  const port = useRegion2d()
  const passHover = useRun((s) => s.passTool.hover)
  const passChosen = useRun((s) => s.passTool.chosen)
  const tools = useMemo(() => setupTools(plan, setup, port), [plan, setup, port])
  // a setup without a program (all of it already cut): nothing to set up
  if (tools !== 'leg' && tools.length === 0) return null
  const passTool = passHover ?? passChosen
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
              data-of-pass={t.n === passTool ? '' : undefined}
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

/**
 * DF1674 RS3: the navigator's Tools and, under it, the current tool. A program file has no plan:
 * no tools.
 */
export function SetupTools({
  units,
  current = true,
}: {
  units: UnitSystem
  /** The current tool and Confirm Z0; not while cutting: the pass's card names the tool. */
  current?: boolean
}): React.JSX.Element | null {
  const status = useSettledStatus()
  const workholding = useRunWorkholding()
  const setupChange = useRun((s) => s.setupChange)
  const toolOut = useRun((s) => s.toolOut)
  if (workholding === undefined) return null
  const { plan, setup, tool } = workholding
  const p = runMessages.progress
  // DF1607: while the setup change waits, what is in the spindle, not what goes in next
  const changing =
    setupChange === setup.id
      ? setupChangeTools(plan.dto, setup.id, status.toolInSpindle)
      : undefined
  const laser = status.laser?.name ?? ''
  // DF216: the tool in the spindle (the guard's, Q189), its name in bold; DF785: the laser while
  // the tool is out for it
  const line =
    !current || tool === undefined || !isConnected(status) ? undefined : toolOut ? (
      withToolName(p.currentLaser(runMessages.operations.laser(laser)), laser)
    ) : changing?.change === true ? (
      changing.inSpindle === undefined ? undefined : (
        withToolName(p.currentLaser(changing.inSpindle.name), changing.inSpindle.name)
      )
    ) : (
      <>
        {withToolName(p.currentTool(tool.tool.name, tool.n), tool.tool.name)}
        {tool.stickout > 0
          ? stickoutMessages.after(stickoutValue(tool.stickout, units), tool.exact)
          : null}
      </>
    )
  return (
    <>
      <RunTools plan={plan} setup={setup} status={status} units={units} />
      {line === undefined ? null : (
        <p className={styles['currentTool']} data-current-tool="">
          {line}
        </p>
      )}
      {line === undefined || tool === undefined || toolOut || setupChange !== undefined ? null : (
        <ZConfirm plan={plan} setup={setup} tool={tool} />
      )}
    </>
  )
}
