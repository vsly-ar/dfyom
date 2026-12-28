// Hardening DF198 SP4: under the Position table, once X/Y zero is set for a plan setup, where the
// stock sits on the machine ("Stock corner at X … Y … from the travel's left/front ends"), the
// setup's planned placement, and "Save as the setup's placement" (one `plan.setup.update
// { placement }`) while the plan is editable (draft, settled design; SQ5) and the setup is no tile
// copy. A placed axis off by more than 0.5 mm turns the lines into an info notice; the pre-flight
// still decides what may run. DF228 RL4: label rows and chips, the sentences behind (i)
// (docs/modes/run-layout.md#42-run-inventory). DF198 BH5: a drift names the bed bolts it brings
// closer to the cut (docs/modes/bed-hole-pattern.md#4-bolts-on-the-holes-as-obstacles).
// Hardening DF620/DF621: after X/Y zero moved the placement (useStockFollowsZero), the chip
// "Placement moved" (DF638; its sentence behind (i)) with Undo, and once the stock sits where planned the
// setup's reach and travel findings by title (`plan.machine`: outsideReach, zeroOutsideReach,
// travel, workArea), so a cut past the travel shows here before Start.
// Doc: docs/modes/stock-placement.md#ui-sketch, #the-stock-follows-the-zero-df620
import { useId, useState } from 'react'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { runMessages, runTip } from '../../messages/run'
import { useCall } from '../../shell/hooks'
import { useShell } from '../../shell/ShellContext'
import { Button, ErrorMessage, Icon, Info, LabelInfo, StatusChip, Tooltip } from '../../ui'
import { formatLength } from './machine-state'
import { PlanChecksList, setupFindings, usePlanFindings } from './PlanChecks'
import { useRun, useRunStore } from './run-store'
import { regenerateToolpaths, undoStockMove } from './useStockFollowsZero'
import { useStockCorner, type RunStockCorner } from './useStockCorner'
import styles from './Run.module.css'

const m = runMessages.stockCorner

/** Within this (mm) the stored placement counts as the measured corner: nothing to save. */
const SAME_MM = 0.0005

/** DF621: the `plan.machine` rules about where the cut, the zero and the stock lie on the travel. */
const REACH_RULES: ReadonlySet<string> = new Set([
  'outsideReach',
  'zeroOutsideReach',
  'travel',
  'workArea',
])

/** DF621: the setup's reach and travel findings (errors first), as Start run? lists them. */
export function reachFindings(
  all: readonly PlanWarning[],
  plan: RunStockCorner['plan'],
  setupId: string,
): PlanWarning[] {
  return setupFindings(all, plan, setupId).filter(
    (w) => w.code === 'plan.machine' && REACH_RULES.has(w.rule),
  )
}

export function StockCornerLine({ units }: { units: UnitSystem }): React.JSX.Element | null {
  const sc = useStockCorner()
  const call = useCall()
  const { bridge } = useShell()
  const store = useRunStore()
  const stockMoved = useRun((s) => s.stockMoved)
  const all = usePlanFindings(sc?.plan.id, sc !== undefined)
  if (sc === undefined) return null
  const moved =
    stockMoved !== undefined &&
    stockMoved.planId === sc.plan.id &&
    stockMoved.setupId === sc.setup.id
      ? stockMoved
      : undefined
  return (
    <StockCornerView
      value={sc}
      units={units}
      reach={all === undefined ? [] : reachFindings(all, sc.plan, sc.setup.id)}
      {...(moved === undefined
        ? {}
        : {
            moved: moved.axes,
            onUndoMove: async () => void (await undoStockMove(bridge, store, moved)),
          })}
      onSave={async () => {
        const r = await call('plan.setup.update', {
          planId: sc.plan.id,
          setupId: sc.setup.id,
          placement: { x: `${sc.corner.x} mm`, y: `${sc.corner.y} mm` },
        })
        return r.ok ? undefined : r.error
      }}
    />
  )
}

/**
 * Hardening DF639 (UX audit 2026-12-12 M2): Start run?'s "Placement" row (a `dt`/`dd` pair of its
 * facts) while the setup's placement and the zero disagree: the drift chips and "Use the current
 * zero" (the stock line's Save, then the toolpaths again so the plan checks read it); nothing
 * while they agree, before X/Y zero, or when the plan is not editable (the stock line says so).
 */
export function PreflightPlacementRow({ units }: { units: UnitSystem }): React.JSX.Element | null {
  const sc = useStockCorner()
  const call = useCall()
  const { bridge } = useShell()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<AppErrorData | undefined>(undefined)
  if (sc === undefined || sc.drift.length + sc.jumps.length === 0) return null
  const unit = runMessages.dro.units[units]
  const L = (mm: number) => formatLength(mm, units)
  const use = async () => {
    setBusy(true)
    const r = await call('plan.setup.update', {
      planId: sc.plan.id,
      setupId: sc.setup.id,
      placement: { x: `${sc.corner.x} mm`, y: `${sc.corner.y} mm` },
    })
    setFailed(r.ok ? undefined : r.error)
    if (r.ok) await regenerateToolpaths(bridge, sc.plan.id)
    setBusy(false)
  }
  return (
    <>
      <dt>{m.preflightRow}</dt>
      <dd className={styles['preflightPlacement']} data-preflight-placement="">
        {/* DF1630: far from where the stock was last known, though the placement followed */}
        {sc.jumps.map((d) => (
          <StatusChip key={`jump-${d.axis}`} tone="warning">
            {m.jumpShort(d.axis, L(Math.abs(d.by)), unit)}
          </StatusChip>
        ))}
        {sc.drift.map((d) => (
          <DriftChip key={d.axis} drift={d} units={units} />
        ))}
        <Info label={runMessages.about(m.preflightRow)} align="start">
          {runTip('stockCorner', sc.drift.length === 0 ? m.info.jump : m.info.preflight)}
        </Info>
      </dd>
      {sc.editable && sc.drift.length > 0 ? (
        <dd className={styles['preflightPlacementAction']} data-preflight-placement-action="">
          <Tooltip content={m.useZero} line={m.useZeroLine} side="top">
            <Button
              size="sm"
              icon={<Icon name="work-zero" />}
              disabled={busy}
              onClick={() => void use()}
            >
              {m.useZero}
            </Button>
          </Tooltip>
          {failed === undefined ? null : <ErrorMessage error={failed} />}
        </dd>
      ) : null}
    </>
  )
}

/** An axis off the planned placement; no warning where only a zero had moved it (DF1630). */
function DriftChip({
  drift: d,
  units,
}: {
  drift: RunStockCorner['drift'][number]
  units: UnitSystem
}): React.JSX.Element {
  return d.asBefore === true ? (
    <StatusChip tone="neutral">{m.asBefore(d.axis)}</StatusChip>
  ) : (
    <StatusChip tone="warning">
      {m.driftShort(d.axis, formatLength(Math.abs(d.by), units), runMessages.dro.units[units])}
    </StatusChip>
  )
}

/** The lines and the save button for a measured corner (props only). */
export function StockCornerView({
  value,
  units,
  onSave,
  moved,
  onUndoMove,
  reach = [],
}: {
  value: RunStockCorner
  units: UnitSystem
  /** Stores the corner as the setup's placement; resolves the error when refused. */
  onSave: () => Promise<AppErrorData | undefined>
  /** DF620: the axes whose zero just moved the placement (the chip with Undo). */
  moved?: readonly ('x' | 'y')[]
  onUndoMove?: () => Promise<void>
  /** DF621: the setup's reach and travel findings; listed while the stock sits where planned. */
  reach?: readonly PlanWarning[]
}): React.JSX.Element {
  const sc = value
  const [failed, setFailed] = useState<AppErrorData | undefined>(undefined)
  const saveWhy = useId()
  const { corner, setup, drift } = sc
  const unit = runMessages.dro.units[units]
  const L = (mm: number) => formatLength(mm, units)
  const p = setup.placement
  const same =
    p?.x !== undefined &&
    p.y !== undefined &&
    Math.abs(p.x - corner.x) < SAME_MM &&
    Math.abs(p.y - corner.y) < SAME_MM
  // DF228 RL4: label rows with the explanation behind the (i), a drift as a warning chip with its
  // sentence behind its (i) (docs/modes/run-layout.md#42-run-inventory)
  const lines = (
    <>
      <p className={styles['labelInfo']} data-stock-corner-at="">
        <span>{m.at(L(corner.x), L(corner.y), unit)}</span>
        <Info label={runMessages.about(m.group)} align="start" testId="stock-corner-info">
          {runTip('stockCorner', m.info.at)}
        </Info>
      </p>
      <p className={styles['labelInfo']} data-stock-corner-planned="">
        {m.planned(
          p?.x === undefined ? undefined : L(p.x),
          p?.y === undefined ? undefined : L(p.y),
          unit,
        )}
      </p>
    </>
  )
  const save = async () => setFailed(await onSave())
  return (
    <section className={styles['stockCorner']} aria-label={m.group} data-stock-corner="">
      {lines}
      {drift.length === 0 ? null : (
        <div role="status" className={styles['stockDrift']}>
          {drift.map((d) => {
            const hint = m.driftHint(
              d.axis,
              d.by > 0,
              L(Math.abs(d.by)),
              unit,
              setup.tile !== undefined,
            )
            // BH5: the bed bolts it brings closer to the cut, named
            const text =
              d.bolts.length === 0
                ? hint
                : `${hint} ${m.driftBoltsHint(d.bolts, L(Math.abs(d.by)), unit)}`
            return (
              <p key={d.axis} className={styles['labelInfo']} data-stock-corner-drift={d.axis}>
                <DriftChip drift={d} units={units} />
                {d.bolts.length === 0 ? null : (
                  <span data-stock-corner-bolts="">{m.driftBoltsShort(d.bolts)}</span>
                )}
                <span className={styles['srOnly']}>{text}</span>
                <Info
                  label={runMessages.about(m.driftShort(d.axis, L(Math.abs(d.by)), unit))}
                  align="start"
                >
                  {runTip('stockCorner', text)}
                </Info>
              </p>
            )
          })}
        </div>
      )}
      {moved === undefined ? null : (
        <p className={styles['labelInfo']} data-stock-moved={moved.join('')}>
          <StatusChip tone="neutral">{m.movedShort}</StatusChip>
          <Info label={runMessages.about(m.movedShort)} align="start">
            {runTip('stockCorner', m.info.moved(moved.map((a) => a.toUpperCase()).join('/')))}
          </Info>
          {onUndoMove === undefined ? null : (
            <Tooltip content={m.undoMove} line={m.undoMoveLine} side="top">
              <Button
                size="sm"
                variant="ghost"
                icon={<Icon name="undo" />}
                onClick={() => void onUndoMove()}
              >
                {m.undoMove}
              </Button>
            </Tooltip>
          )}
        </p>
      )}
      {/* DF621: what the plan's checks say about the stock where it sits now */}
      {drift.length === 0 && setup.placement !== undefined && reach.length > 0 ? (
        <div data-stock-reach-checks="">
          <PlanChecksList plan={sc.plan} findings={reach} units={units} />
        </div>
      ) : null}
      {same ? (
        <p className={styles['labelInfo']}>{m.saved}</p>
      ) : sc.editable ? (
        <div className={styles['buttons']}>
          <Tooltip content={m.save} line={runMessages.controlTips.savePlacement} side="top">
            <Button size="sm" aria-describedby={saveWhy} onClick={() => void save()}>
              {m.save}
            </Button>
          </Tooltip>
          <span id={saveWhy} hidden>
            {m.saveHint}
          </span>
        </div>
      ) : (
        <LabelInfo
          label={runMessages.about(sc.copy ? m.tileCopyShort : m.notEditableShort)}
          info={runTip('stockCorner', sc.copy ? m.info.tileCopy : m.info.notEditable)}
        >
          {sc.copy ? m.tileCopyShort : m.notEditableShort}
        </LabelInfo>
      )}
      {failed === undefined ? null : <ErrorMessage error={failed} />}
    </section>
  )
}
