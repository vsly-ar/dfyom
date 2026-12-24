// The Simulation panel (SV3, proposal § The panel, SVQ4 (a)): a quiet card floating over the
// canvas's left edge while the Simulation view shows, collapsible to a narrow strip (remembered
// for the window, `plan.sim.panel`), above the playback bar. Its groups, each with its (i):
// - **Tool:** Now – the playhead unit's tool (type glyph, name, "Ø 6 mm · Flat end mill", its
//   stickout in the plan "Stickout 27 mm" ("· exact" for a laser's focus), and its holder or the
//   **No holder** tag, SVQ3); Next – the tool after the next change and the time to it, a click
//   seeks to the change.
// - **Pass:** Now – the unit cutting ("Pocket 1 · Walls") and its time span; Next – the next unit
//   and the time to it; a click on either seeks to its start.
// Now/Next change only at a unit boundary (primitive selectors); the times alone follow the
// playhead (`Countdown`). Labels only; sentences under (i).
// Doc: docs/plans/proposal-plan-simulation.md#the-panel
import { useId, type ReactNode } from 'react'
import type { PlanDTO } from '../../../../../../core/plan/plan.dto'
import type { ProjectDoc } from '../../../../../../core/project/document'
import { TOOL_TYPE_ICON } from '../../../../library/toolTypeIcon'
import { lengthSource } from '../../../../messages/dfm'
import { libraryMessages } from '../../../../messages/library'
import { planTip } from '../../../../messages/plan-help'
import { planSimMessages } from '../../../../messages/plan-sim'
import { stickoutMessages, stickoutValue } from '../../../../messages/stickout'
import {
  Icon,
  IconButton,
  InspectorGroup,
  Info,
  SegmentedControl,
  StatusChip,
  Switch,
  Tooltip,
  type IconName,
  useInspectorMemory,
  useRememberedTab,
} from '../../../../ui'
import { useRegion2d } from '../../../../shell/ShellContext'
import { bareLaser, unitTool } from '../../plan-scene-sim-tool'
import { planSimStore, usePlanSim } from './plan-sim-store'
import { nextChange, nextPass, nowUnit, passOf, unitName } from './sim-panel-model'
import { SIM_SHOW, useSimShow, type SimShow } from './sim-show'
import styles from './SimulationPanel.module.css'

const m = planSimMessages
const p = planSimMessages.panel

/** The panel's open state for the window (app settings `inspectorTabs`). */
export const SIM_PANEL_KEY = 'plan.sim.panel'

/** Pause and go to `t`. */
function seek(t: number): void {
  const s = planSimStore().getState()
  s.pause()
  s.seek(t)
}

/** "in 1:42": the time from the playhead to `to`, the only text that follows each frame. */
function Countdown({ to }: { to: number }): React.JSX.Element {
  const time = usePlanSim((s) => Math.max(0, Math.round(to - s.time)))
  return <span className={styles['time']}>{p.in(m.clock(time))}</span>
}

function Row({
  label,
  children,
  testId,
}: {
  label: string
  children: ReactNode
  testId: string
}): React.JSX.Element {
  return (
    <div className={styles['row']} data-testid={testId}>
      <span className={styles['rowLabel']}>{label}</span>
      <div className={styles['rowBody']}>{children}</div>
    </div>
  )
}

/** A row's body that seeks: the whole line is the button, its tooltip says where to. */
function SeekButton({
  tip,
  onClick,
  children,
  testId,
}: {
  tip: string
  onClick: () => void
  children: ReactNode
  testId: string
}): React.JSX.Element {
  return (
    <Tooltip content={tip} side="right">
      <button type="button" className={styles['seek']} onClick={onClick} data-testid={testId}>
        {children}
      </button>
    </Tooltip>
  )
}

export function SimulationPanel({
  doc,
  plan,
  children,
}: {
  doc: ProjectDoc
  plan: PlanDTO
  /** SV4, SV5: the Show and Stock groups. */
  children?: ReactNode
}): React.JSX.Element {
  const memory = useInspectorMemory()
  const port = useRegion2d()
  const collapsed = useRememberedTab(SIM_PANEL_KEY) === 'closed'
  const store = planSimStore()
  const ready = usePlanSim((s) => s.status === 'ready')
  // (a new job comes with a new key: read it again)
  usePlanSim((s) => s.key)
  const job = ready ? store.job() : undefined
  const units = job?.units ?? []
  const now = usePlanSim((s) => (ready ? nowUnit(store.job()?.units ?? [], s.time) : undefined))
  const pass = passOf(units, now)
  const next = nextPass(units, pass)
  const change = usePlanSim((s) => nextChange(s.toolChanges, s.time))
  const nowU = now === undefined ? undefined : units[now]
  const nextU = next === undefined ? undefined : units[next.from]
  const id = useId()
  const toolNow = unitTool(doc, plan, nowU, port)
  const laserNow = bareLaser(doc, plan, nowU)
  const toolNext =
    change === undefined
      ? undefined
      : unitTool(
          doc,
          plan,
          {
            planOperationId: units[change.unit]?.planOperationId ?? '',
            toolId: change.toolId,
          },
          port,
        )
  const len = (mm: number) => lengthSource(mm, doc.unitSystem)
  const holder = toolNow?.holder

  if (collapsed)
    return (
      <div
        className={styles['strip']}
        role="region"
        aria-label={p.label}
        data-testid="plan-sim-panel"
        data-collapsed=""
      >
        <IconButton
          label={p.expand}
          icon={<Icon name="panel-left" />}
          onClick={() => memory.setTab(SIM_PANEL_KEY, 'open')}
          tooltipSide="right"
        />
      </div>
    )
  return (
    <div
      className={styles['panel']}
      role="region"
      aria-label={p.label}
      data-testid="plan-sim-panel"
    >
      <div className={styles['head']}>
        <IconButton
          label={p.collapse}
          icon={<Icon name="panel-left" />}
          onClick={() => memory.setTab(SIM_PANEL_KEY, 'closed')}
          tooltipSide="right"
        />
      </div>
      <div className={styles['groups']}>
        <InspectorGroup title={p.tool} info={p.tips.tool} infoId={`${id}-tool`}>
          <Row label={p.now} testId="plan-sim-tool-now">
            {toolNow === undefined ? (
              laserNow === undefined ? (
                <span className={styles['muted']}>{p.none}</span>
              ) : (
                <span className={styles['name']}>
                  <Icon name="pass-laserLine" />
                  <span>{laserNow}</span>
                </span>
              )
            ) : (
              <div key={nowU?.toolId} className={styles['fade']}>
                <span className={styles['name']}>
                  <Icon name={TOOL_TYPE_ICON[toolNow.tool.type]} />
                  <span>{toolNow.tool.name}</span>
                </span>
                <span className={styles['meta']}>
                  {p.toolMeta(
                    len(toolNow.tool.diameter.canonical),
                    libraryMessages.tool.types[toolNow.tool.type],
                  )}
                </span>
                <span className={styles['meta']} data-testid="plan-sim-stickout">
                  {stickoutMessages.text(
                    stickoutValue(toolNow.stickout, doc.unitSystem),
                    toolNow.exact,
                  )}
                </span>
                {holder === undefined ? (
                  <span data-testid="plan-sim-no-holder">
                    <StatusChip tone="neutral">{p.noHolder}</StatusChip>
                  </span>
                ) : (
                  <span className={styles['meta']}>
                    {holder.name ?? p.nut(len(holder.nutDiameter))}
                  </span>
                )}
              </div>
            )}
          </Row>
          <Row label={p.next} testId="plan-sim-tool-next">
            {change === undefined || toolNext === undefined ? (
              <span className={styles['muted']}>{p.none}</span>
            ) : (
              <SeekButton
                tip={p.seekChange}
                onClick={() => seek(change.at)}
                testId="plan-sim-seek-tool"
              >
                <span className={styles['name']}>
                  <Icon name={TOOL_TYPE_ICON[toolNext.tool.type]} />
                  <span>{toolNext.tool.name}</span>
                </span>
                <Countdown to={change.at} />
              </SeekButton>
            )}
          </Row>
        </InspectorGroup>
        <InspectorGroup title={p.pass} info={p.tips.pass} infoId={`${id}-pass`}>
          <Row label={p.now} testId="plan-sim-pass-now">
            {nowU === undefined ? (
              <span className={styles['muted']}>{p.none}</span>
            ) : (
              <SeekButton
                tip={p.seekPass}
                onClick={() => seek(nowU.start)}
                testId="plan-sim-seek-now"
              >
                <span key={now} className={`${styles['name']} ${styles['fade']}`}>
                  {unitName(plan, nowU)}
                </span>
                <span className={styles['time']}>
                  {p.span(m.clock(nowU.start), m.clock(nowU.end))}
                </span>
              </SeekButton>
            )}
          </Row>
          <Row label={p.next} testId="plan-sim-pass-next">
            {nextU === undefined ? (
              <span className={styles['muted']}>{p.none}</span>
            ) : (
              <SeekButton
                tip={p.seekPass}
                onClick={() => seek(nextU.start)}
                testId="plan-sim-seek-next"
              >
                <span key={next?.from} className={`${styles['name']} ${styles['fade']}`}>
                  {unitName(plan, nextU)}
                </span>
                <Countdown to={nextU.start} />
              </SeekButton>
            )}
          </Row>
        </InspectorGroup>
        {/* U9: Stock before the long Show list, so its start choice stays in a 900 px window */}
        <StockGroup />
        <ShowGroup />
        {children}
      </div>
    </div>
  )
}

const SHOW_ICON: Readonly<Record<SimShow, IconName>> = {
  tool: 'flat-end-mill',
  holder: 'spindle-off',
  projection: 'kind-circle',
  ahead: 'toolpath',
  behind: 'history',
  rapids: 'jog',
  others: 'layer-joint',
  stock: 'stock',
  part: 'part-new',
  workholding: 'vise',
}

/** SV4: the Show group's switches, remembered for the window (sim-show.ts). */
function ShowGroup(): React.JSX.Element {
  const p = planSimMessages.panel
  const [show, setShow] = useSimShow()
  const id = useId()
  return (
    <InspectorGroup title={p.show} info={p.tips.show} infoId={`${id}-show`}>
      <ul className={styles['switches']} data-testid="plan-sim-show">
        {SIM_SHOW.map((k) => (
          <li key={k} className={styles['switch']}>
            <Icon name={SHOW_ICON[k]} />
            <Switch
              label={p.switches[k]}
              checked={show.has(k)}
              onCheckedChange={(on) => setShow(k, on)}
              data-testid={`plan-sim-show-${k}`}
            />
          </li>
        ))}
      </ul>
    </InspectorGroup>
  )
}

/** SV5: the Stock group's start, remembered for the window (`'raw'`; else cut so far). */
export const SIM_STOCK_KEY = 'plan.sim.stock'
export type SimStockStart = 'cut' | 'raw'

/** The window's stock start (the Stock group's; the workbench lays the job by it). */
export function useSimStockStart(): SimStockStart {
  return useRememberedTab(SIM_STOCK_KEY) === 'raw' ? 'raw' : 'cut'
}

/**
 * SV5: the Stock group: Cut so far · Raw, and the stock's chips (moved from the bar): Laying
 * stock while it lays, Side setups when an earlier side setup is only partly in it.
 */
function StockGroup(): React.JSX.Element {
  const m = planSimMessages
  const p = m.panel
  const memory = useInspectorMemory()
  const start = useSimStockStart()
  const laying = usePlanSim((s) => s.status === 'laying')
  const sides = usePlanSim((s) => s.status === 'ready' && s.sides)
  const id = useId()
  return (
    <InspectorGroup title={p.stock} info={p.tips.stock} infoId={`${id}-stock`}>
      <div className={styles['stock']}>
        <SegmentedControl<SimStockStart>
          label={p.stockStart}
          size="sm"
          options={[
            { value: 'cut', label: p.stockModes.cut },
            { value: 'raw', label: p.stockModes.raw },
          ]}
          value={start}
          onValueChange={(v) => memory.setTab(SIM_STOCK_KEY, v)}
        />
        {laying ? (
          <span className={styles['chip']} data-testid="plan-sim-laying">
            <StatusChip tone="busy">{m.laying}</StatusChip>
            <Info label={m.laying} align="end">
              {planTip('simulation', start === 'raw' ? m.layingRawHint : m.layingHint)}
            </Info>
          </span>
        ) : null}
        {sides ? (
          <span className={styles['chip']} data-testid="plan-sim-sides">
            <StatusChip tone="neutral">{m.sides}</StatusChip>
            <Info label={m.sides} align="end">
              {planTip('simulationLimits', m.sidesHint)}
            </Info>
          </span>
        ) : null}
      </div>
    </InspectorGroup>
  )
}
