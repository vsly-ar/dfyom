// "Probe Z" with its confirmation: the Z touch plate (M4), offered in the navigator's work zero
// section, the tool-change dialog and the setup-change prompt. Hidden without a plate thickness.
// DF143: enabled once the probe check passed (the live probe input beside it). DF168: every
// Probe Z asks first, also for an advanced user, and its Probe button waits for a touch of the
// plate to the bit since the dialog opened (touching, then open), the input live in the dialog.
// Doc: docs/modes/run-machine.md#probing-and-re-zero-m4, docs/conventions/ui.md#run-mode-safety-ui,
// docs/modes/run-probing.md#probe-check-df143, #a-touch-before-each-probe-z-df168
import { useEffect, useId, useState } from 'react'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import { runMessages } from '../../messages/run'
import { Button, ConfirmDialog, Icon, StatusChip } from '../../ui'
import { useLibraryItems } from '../plan/usePlan'
import { formatLength } from './machine-state'
import { plateThickness } from './plan-info'
import { NO_PLAN, useRun, useRunStore } from './run-store'
import { ProbeInput, useProbeCheck, useVirtualTouch } from './ProbeInput'
import { probeTouching } from './probe-check'
import styles from './Run.module.css'

const m = runMessages.probe

export function ProbeZButton({
  doc,
  thickness,
  gate,
  reasonId,
  units,
  busy = false,
  onProbe,
  hint = true,
  surface,
  input,
}: {
  doc: ProjectDoc | undefined
  /**
   * DF143: the live probe input under the button (default); a string: it shows elsewhere, this
   * is its prompt's id (for `aria-describedby` while the probe check waits).
   */
  input?: string
  /** Plate thickness (mm); undefined: no plate set, nothing shows. */
  thickness: number | undefined
  /** Why probing is not possible now (the work-zero gate), or null. */
  gate: string | null
  /** id of the reason text shown elsewhere, for `aria-describedby`. */
  reasonId: string
  units: UnitSystem
  busy?: boolean
  onProbe: (thickness: number) => void
  /** The line naming the plate under the button. */
  hint?: boolean
  /** DF69: the surface the plate goes on (a tool run's Z reference); absent = the stock. */
  surface?: string
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const checked = useProbeCheck(doc)
  const inputId = useId()
  if (thickness === undefined) return null
  const plate = `${formatLength(thickness, units)} ${runMessages.dro.units[units]}`
  const disabled = gate !== null || !checked || busy
  const why = gate !== null ? reasonId : !checked ? (input ?? inputId) : undefined
  return (
    <>
      <div className={styles['buttons']}>
        <Button
          size="lg"
          icon={<Icon name="probe" />}
          disabled={disabled}
          {...(why === undefined ? {} : { 'aria-describedby': why })}
          onClick={() => setOpen(true)}
        >
          {m.button}
        </Button>
      </div>
      {hint ? <p className={styles['hint']}>{m.hint(plate)}</p> : null}
      {input === undefined ? <ProbeInput doc={doc} id={inputId} /> : null}
      {open ? (
        <ProbeZConfirm
          plate={plate}
          surface={surface}
          onClose={() => setOpen(false)}
          onProbe={() => onProbe(thickness)}
        />
      ) : null}
    </>
  )
}

/** The touch since the dialog opened: none, touching, then open (Probe enabled). */
type Fresh = 'none' | 'touching' | 'seen'

/**
 * DF168: "Probe Z?" with the probe input live; Probe stays disabled until the input read touching,
 * then open, since this dialog opened (mounted per opening, so each Probe Z starts at none).
 */
function ProbeZConfirm({
  plate,
  surface,
  onClose,
  onProbe,
}: {
  plate: string
  surface: string | undefined
  onClose: () => void
  onProbe: () => void
}): React.JSX.Element {
  const status = useRun((s) => s.status)
  const touching = probeTouching(status)
  const [fresh, setFresh] = useState<Fresh>(touching ? 'touching' : 'none')
  // every status push (a short touch shows in one report): touching, then open
  const store = useRunStore()
  useEffect(
    () =>
      store.subscribe((st) => {
        const t = probeTouching(st.status)
        setFresh((f) => (t ? (f === 'none' ? 'touching' : f) : f === 'touching' ? 'seen' : f))
      }),
    [store],
  )
  const touch = useVirtualTouch()
  const virtual = status.connection.state === 'open' && status.connection.target === 'virtual'
  const line =
    fresh === 'seen'
      ? touching
        ? m.check.waits
        : m.fresh.ok
      : touching
        ? m.fresh.release
        : m.fresh.prompt
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={m.confirmTitle}
      description={m.confirmDescription(plate, surface)}
      confirmLabel={m.confirm}
      confirmDisabled={fresh !== 'seen' || touching}
      onConfirm={onProbe}
      extra={
        <div
          className={styles['notice']}
          data-tone={fresh === 'seen' ? undefined : 'warning'}
          role="group"
          aria-label={m.fresh.region}
        >
          <Icon name="probe" />
          <div>
            <p className={styles['probeInputRow']}>
              <span>{m.check.label}</span>
              <StatusChip tone={touching ? 'success' : 'neutral'}>
                {touching ? m.check.touching : m.check.open}
              </StatusChip>
            </p>
            <p className={styles['why']} role="status">
              {line}
            </p>
            {virtual ? (
              <div className={styles['buttons']}>
                <Button size="sm" title={m.check.touchHint} onClick={touch}>
                  {m.check.touch}
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      }
    />
  )
}

/** The plate thickness (mm) for the chosen plan or manual machine, if one is set. */
export function usePlateThickness(doc: ProjectDoc | undefined): number | undefined {
  const planId = useRun((s) => s.planId)
  const machineId = useRun((s) => s.machineId)
  const machines = useLibraryItems('machine')
  if (planId === undefined || planId === NO_PLAN)
    return plateThickness(undefined, machines, machineId)
  const plan = doc?.plans[planId]
  return plan === undefined ? undefined : plateThickness(plan, machines, machineId)
}
