// The Plan simulation's playback bar (v0.7 PW10, proposal § Simulation in Plan): at the canvas's
// foot while the Simulation view shows. Play/pause, the time scrubber (ticks where the scope's
// passes start, SV2 taller marks where the tool changes; arrow keys step it, PageDown/PageUp jump
// to the next/previous mark), the time, the speed, the scope (Operation · Pass · Setup) and the
// (i); a state chip with its own (i) while the stock is laid, a toolpath is missing, the setup is
// a side one or the toolpaths are outdated; SM-10f: "Tilted" while a tilted setup plays on the
// stock model. Labels only; sentences under (i).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw10,
// docs/plans/proposal-plan-simulation.md#scope-and-tool-change-marks
import { planSimMessages as m } from '../../../../messages/plan-sim'
import { planTip } from '../../../../messages/plan-help'
import {
  Icon,
  IconButton,
  Info,
  SegmentedControl,
  Select,
  Slider,
  StatusChip,
  type StatusTone,
} from '../../../../ui'
import {
  planSimStore,
  SIM_SPEEDS,
  usePlanSim,
  type PlanSimStatus,
  type SimSpeed,
} from './plan-sim-store'
import styles from './SimulationBar.module.css'

export type SimScopeKind = 'operation' | 'pass' | 'setup'

/** A state's chip: label, tone, (i). */
function chipOf(
  status: PlanSimStatus,
): { label: string; tone: StatusTone; hint?: string } | undefined {
  switch (status) {
    case 'laying':
      return { label: m.laying, tone: 'busy', hint: m.layingHint }
    case 'waiting':
      return { label: m.waiting, tone: 'warning', hint: m.waitingHint }
    case 'side':
      return { label: m.side, tone: 'neutral', hint: m.sideHint }
    case 'empty':
      return { label: m.empty, tone: 'neutral', hint: m.emptyHint }
    case 'error':
      return { label: m.error, tone: 'danger' }
    default:
      return undefined
  }
}

export function SimulationBar({
  scope,
  onScope,
  passDisabled,
  toolLabel,
  insetRight = 0,
}: {
  scope: SimScopeKind
  onScope: (scope: SimScopeKind) => void
  /** No pass to scope (the operation has none). */
  passDisabled: boolean
  /** SV2: a tool change mark's tooltip ("T2 · Flat 6"). */
  toolLabel: (toolId: string, toolNumber: number) => string
  insetRight?: number
}): React.JSX.Element {
  const store = planSimStore()
  const status = usePlanSim((s) => s.status)
  const error = usePlanSim((s) => s.error)
  const duration = usePlanSim((s) => s.duration)
  const time = usePlanSim((s) => s.time)
  const playing = usePlanSim((s) => s.playing)
  const speed = usePlanSim((s) => s.speed)
  const marks = usePlanSim((s) => s.marks)
  const toolChanges = usePlanSim((s) => s.toolChanges)
  const outdated = usePlanSim((s) => s.outdated)
  const sides = usePlanSim((s) => s.sides)
  const tilted = usePlanSim((s) => s.tilted)
  const ready = status === 'ready'
  const chip = chipOf(status)
  const step = duration > 0 ? Math.max(duration / 1000, 0.01) : 1
  const clock = m.clock(time)
  const total = m.clock(duration)
  return (
    <div
      className={styles['bar']}
      style={{ right: `calc(${insetRight}px + var(--space-3))` }}
      role="group"
      aria-label={m.bar}
      data-testid="plan-sim-bar"
      data-status={status}
    >
      <IconButton
        size="md"
        label={playing ? m.pause : m.play}
        icon={<Icon name={playing ? 'pause' : 'play'} />}
        disabled={!ready || duration <= 0}
        onClick={() => (playing ? store.getState().pause() : store.getState().play())}
        data-testid="plan-sim-play"
      />
      {/* SV2: PageDown/PageUp jump to the next/previous mark (not the slider's ten steps) */}
      <span
        className={styles['scrub']}
        onKeyDownCapture={(e) => {
          if (e.key !== 'PageDown' && e.key !== 'PageUp') return
          if (e.ctrlKey || e.metaKey || e.altKey || !ready) return
          e.preventDefault()
          e.stopPropagation()
          store.getState().jump(e.key === 'PageDown' ? 1 : -1)
        }}
      >
        <Slider
          label={m.time}
          min={0}
          max={Math.max(duration, step)}
          step={step}
          value={Math.min(time, Math.max(duration, step))}
          marks={marks}
          majorMarks={toolChanges.map((c) => ({
            value: c.at,
            label: toolLabel(c.toolId, c.toolNumber),
          }))}
          disabled={!ready}
          valueText={(v) => m.timeText(m.clock(v), total)}
          onValueChange={(v) => {
            store.getState().pause()
            store.getState().seek(v)
          }}
        />
      </span>
      <span className={styles['time']} data-testid="plan-sim-time">
        <span>{clock}</span>
        <span className={styles['total']}>{` / ${total}`}</span>
      </span>
      <Select<string>
        aria-label={m.speed}
        className={styles['speed']}
        options={SIM_SPEEDS.map((s) => ({ value: String(s), label: m.speedOf(s) }))}
        value={String(speed)}
        onValueChange={(v) => store.getState().setSpeed(Number(v) as SimSpeed)}
      />
      <span className={styles['divider']} aria-hidden />
      <SegmentedControl<SimScopeKind>
        label={m.scope}
        size="sm"
        options={[
          { value: 'operation', label: m.scopes.operation },
          { value: 'pass', label: m.scopes.pass, disabled: passDisabled },
          { value: 'setup', label: m.scopes.setup },
        ]}
        value={scope}
        onValueChange={onScope}
      />
      {chip !== undefined ? (
        <span className={styles['state']} data-testid="plan-sim-state">
          <StatusChip tone={chip.tone}>{chip.label}</StatusChip>
          {chip.hint !== undefined || error !== undefined ? (
            <Info label={chip.label} align="end">
              {planTip('simulation', chip.hint ?? error ?? '')}
            </Info>
          ) : null}
        </span>
      ) : null}
      {ready && outdated ? (
        <span className={styles['state']} data-testid="plan-sim-outdated">
          <StatusChip tone="warning">{m.outdated}</StatusChip>
          <Info label={m.outdated} align="end">
            {planTip('simulation', m.outdatedHint)}
          </Info>
        </span>
      ) : null}
      {ready && tilted ? (
        <span className={styles['state']} data-testid="plan-sim-tilted">
          <StatusChip tone="neutral">{m.tilted}</StatusChip>
          <Info label={m.tilted} align="end">
            {planTip('tilted', m.tiltedHint)}
          </Info>
        </span>
      ) : null}
      {ready && sides ? (
        <span className={styles['state']}>
          <StatusChip tone="neutral">{m.sides}</StatusChip>
          <Info label={m.sides} align="end">
            {planTip('simulationLimits', m.sidesHint)}
          </Info>
        </span>
      ) : null}
      <Info label={m.infoLabel} align="end" testId="plan-sim-info">
        {m.info}
      </Info>
    </div>
  )
}
