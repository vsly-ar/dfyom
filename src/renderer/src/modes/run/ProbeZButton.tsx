// "Probe Z" with its confirmation: the Z touch plate (M4), offered in the navigator's work zero
// section, the tool-change dialog and the setup-change prompt. Hidden without a plate thickness.
// DF143: enabled once the probe check passed; hardening DF244: no longer (the touch below is the
// check), and no probe input beside it on the Probing tab. DF168: every
// Probe Z asks first, also for an advanced user, and its Probe button waits for a touch of the
// plate to the bit since the dialog opened (touching, then open), the input live in the dialog.
// DF204: `inline` (the tool-change dialog and the setup-change prompt): no "Probe Z?" on top of the
// dialog; the same touch and plate text sit inside it, and Probe Z itself waits for the touch.
// Hardening DF172: with an offset 3D probe on the Z carriage (machine `probe.carriage3d`) the touch
// group also asks "3D probe retracted or removed" and Probe waits for that tick too (the 3D probe
// shares the input and may hang below the bit), docs/modes/run-tool-setter-outline.md#safety.
// Doc: docs/modes/run-machine.md#probing-and-re-zero-m4, docs/conventions/ui.md#run-mode-safety-ui,
// docs/modes/run-probing.md#a-touch-before-each-probe-z-df168, #probing-tab-without-the-probe-input-df244
import { useEffect, useId, useRef, useState } from 'react'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import type { RunStatus } from '../../../../core/run/service'
import { lengthSource } from '../../messages/dfm'
import { overTop, runMessages, runTips } from '../../messages/run'
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Icon,
  Info,
  InfoSlot,
  StatusChip,
  Tooltip,
  useInfoSlotHost,
} from '../../ui'
import { useLibraryItems } from '../plan/usePlan'
import {
  activeJob,
  formatLength,
  isConnected,
  isCriticalAlarm,
  surfaceName,
  topPlace,
} from './machine-state'
import { plateThickness } from './plan-info'
import { NO_PLAN, useRun, useRunStore } from './run-store'
import { useRetractAsk, useVirtualTouch } from './ProbeInput'
import { probeTouching } from './probe-check'
import { probeViews, RUN_INFO } from './runInfoViews'
import styles from './Run.module.css'
import { useHotkey, type HotkeyMarks } from '../../shell/app-hotkeys'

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
  inline = false,
  touch,
  askOver,
}: {
  /**
   * DF172 TS2: the touch group is shown by the dialog above (shared with the tool setter's
   * buttons): this inline Probe Z reads it and shows only its plate line.
   */
  touch?: ProbeTouch
  /**
   * DF204: inside a run dialog: the touch and the plate text inline, no confirmation on top;
   * Probe Z enables after a touch since the dialog opened (or since the last probe).
   */
  inline?: boolean
  doc: ProjectDoc | undefined
  /** Plate thickness (mm); undefined: no plate set, nothing shows. */
  thickness: number | undefined
  /** Why probing is not possible now (the work-zero gate), or null. */
  gate: string | null
  /** id of the reason text shown elsewhere, for `aria-describedby`. */
  reasonId: string
  units: UnitSystem
  busy?: boolean
  /** `overSurface`: asked and answered, for the tool is not known to be over it (DF1692). */
  onProbe: (thickness: number, overSurface?: true) => void
  /** The line naming the plate under the button. */
  hint?: boolean
  /** DF69: the surface the plate goes on (a tool run's Z reference); absent = the stock. */
  surface?: string
  /** DF1692: no run says where the tool stands: ask whether it is over this. */
  askOver?: string
}): React.JSX.Element | null {
  const [open, setOpen] = useAsking()
  const retractAsk = useRetractAsk(doc)
  const slot = useInfoSlotHost()
  // DF677: Alt+P opens the confirmation; DF1518: `probeStart` probes (inline, and in the
  // confirmation), shell/app-hotkeys.ts
  const hotkey = useHotkey('probeZ')
  const startKey = useHotkey('probeStart')
  const asked = useAsk(units)
  const over = asked ?? (askOver === undefined ? undefined : jogOver(askOver))
  if (thickness === undefined) return null
  if (inline)
    return (
      <InlineProbeZ
        thickness={thickness}
        units={units}
        surface={surface}
        gate={gate}
        reasonId={reasonId}
        busy={busy}
        onProbe={onProbe}
        retractAsk={retractAsk}
        hotkey={startKey}
        over={over}
        {...(touch === undefined ? {} : { shared: touch })}
      />
    )
  const plate = `${formatLength(thickness, units)} ${runMessages.dro.units[units]}`
  // DF244: the machine gates only; "Probe Z?" waits for the touch (DF168)
  const disabled = gate !== null || busy
  const why = gate !== null ? reasonId : undefined
  return (
    <>
      <div className={styles['buttons']}>
        <Tooltip content={m.button} shortcut={hotkey.shortcut}>
          <Button
            size="lg"
            icon={<Icon name="probe" />}
            disabled={disabled}
            {...(why === undefined ? {} : { 'aria-describedby': why })}
            {...hotkey.attrs}
            onClick={() => setOpen(true)}
          >
            {m.button}
          </Button>
        </Tooltip>
      </div>
      {hint ? (
        <>
          <p className={styles['labelInfo']}>
            <span>{m.plate(plate)}</span>
            {/* DF228 RL5: an active (i): the plate and Z0, the probe cycle (inline, under it) */}
            <InfoSlot value={slot.el}>
              <Info
                label={runMessages.aboutButton.probeZ}
                align="start"
                testId="probe-z-info"
                active={probeViews(thickness, units)}
                infoId={RUN_INFO.probeZ}
              >
                {runTips.probing}
              </Info>
            </InfoSlot>
          </p>
          {slot.slot}
        </>
      ) : null}
      {open ? (
        <ProbeZConfirm
          plate={plate}
          surface={surface}
          retractAsk={retractAsk}
          hotkey={startKey}
          over={over}
          blocked={disabled}
          onClose={() => setOpen(false)}
          onProbe={() => (over === undefined ? onProbe(thickness) : onProbe(thickness, true))}
        />
      ) : null}
    </>
  )
}

/** DF1692: what Probe Z asks before it goes down. */
interface Ask {
  readonly title: string
  readonly text: string
}
const jogOver = (surface: string): Ask => ({
  title: m.away.title,
  text: m.away.description(surface),
})

/**
 * DF1692: at a tool change whose tool is not known to be over the surface to touch off on, or whose
 * piece may have other cuts there; undefined: nothing to ask.
 */
function useAsk(units: UnitSystem): Ask | undefined {
  const tc = useRun((s) =>
    s.status.job?.phase === 'toolChange' ? s.status.job.toolChange : undefined,
  )
  if (tc?.away !== true && tc?.unsure !== true) return undefined
  const surface =
    tc.surface === undefined
      ? overTop(tc.place === undefined ? undefined : topPlace(tc.place, 'mm'))
      : surfaceName(tc.surface)
  if (tc.away === true) return jogOver(surface)
  const depth = tc.level === undefined ? undefined : lengthSource(-tc.level, units)
  return { title: m.away.thereTitle(surface), text: m.away.thereDescription(depth) }
}

/**
 * DF1692: the wait a question of Probe Z belongs to; undefined: disconnected or in an alarm. A move
 * (the jog down to the plate that makes the touch), a hold or an open door doesn't end it.
 */
function askedIn(s: RunStatus): string | undefined {
  if (!isConnected(s) || isCriticalAlarm(s) || s.state.startsWith('Alarm')) return undefined
  const job = activeJob(s)
  if (job === undefined) return 'no run'
  return [job.jobId, job.phase, job.line, job.toolChange?.n ?? ''].join(' ')
}

/**
 * DF1692: whether Probe Z asks. Once the wait it was opened in is over (`askedIn`), it closes for
 * good and `onDrop` runs.
 */
function useAsking(onDrop?: () => void): [boolean, (open: boolean) => void] {
  const wait = useRun((s) => askedIn(s.status))
  const [openIn, setOpenIn] = useState<string>()
  const [drops, setDrops] = useState(0)
  const asks = openIn !== undefined && openIn === wait
  if (openIn !== undefined && !asks) {
    setOpenIn(undefined)
    setDrops(drops + 1)
  }
  const drop = useRef(onDrop)
  useEffect(() => {
    drop.current = onDrop
  })
  useEffect(() => {
    if (drops > 0) drop.current?.()
  }, [drops])
  return [asks, (open) => setOpenIn(open ? wait : undefined)]
}

/** The touch since the dialog opened: none, touching, then open (Probe enabled). */
export type Fresh = 'none' | 'touching' | 'seen'

/**
 * Hardening DF172: "3D probe retracted or removed", asked with an offset 3D probe on the Z
 * carriage; ticked once per dialog opening (a probe does not untick it).
 */
export interface RetractConfirm {
  readonly checked: boolean
  readonly set: (checked: boolean) => void
}

/** DF168 inline: the touch since mount or the last probe, and whether it allows a probe now. */
export interface ProbeTouch {
  /** The id of the touch group's line (`FreshTouch` `id`): what a disabled Probe Z waits for. */
  readonly lineId: string
  readonly fresh: Fresh
  readonly touching: boolean
  /**
   * A touch since mount or the last probe, the input open again and, when asked (`retract`),
   * the 3D probe confirmed retracted.
   */
  readonly ready: boolean
  readonly reset: () => void
  /** Hardening DF172: the retract confirmation, when the machine has a 3D probe on the carriage. */
  readonly retract?: RetractConfirm | undefined
}

/** Hardening DF172: the retract tick's state when `ask`, else undefined. */
export function useRetractConfirm(ask: boolean): RetractConfirm | undefined {
  const [checked, set] = useState(false)
  return ask ? { checked, set } : undefined
}

/** Whether the retract confirmation (if asked) allows a probe. */
export const retractOk = (r: RetractConfirm | undefined): boolean => r === undefined || r.checked

/**
 * DF168 / DF204 inline: the touch since mount, reset when a probe job (Probe Z, the tool setter)
 * ends, so the next probe waits for a new touch (the probe touches the plate itself). Hardening
 * DF172: `retractAsk` (the machine's 3D probe on the carriage) adds the retract confirmation.
 */
export function useProbeTouch(retractAsk = false): ProbeTouch {
  const { fresh, touching, reset } = useFreshTouch()
  const retract = useRetractConfirm(retractAsk)
  const lineId = useId()
  const probing = useRun((s) => s.probeJobId !== undefined)
  const was = useRef(probing)
  useEffect(() => {
    if (was.current && !probing) reset()
    was.current = probing
  })
  return {
    lineId,
    fresh,
    touching,
    ready: fresh === 'seen' && !touching && retractOk(retract),
    reset,
    retract,
  }
}

/**
 * DF168: "Probe Z?" with the probe input live; Probe stays disabled until the input read touching,
 * then open, since this dialog opened (mounted per opening, so each Probe Z starts at none).
 */
function ProbeZConfirm({
  plate,
  surface,
  retractAsk,
  hotkey,
  over,
  blocked,
  onClose,
  onProbe,
}: {
  /** DF1692: the surface the tool is not known to be over. */
  over: Ask | undefined
  /** Not now: the machine moves, or a probe runs. */
  blocked: boolean
  /** DF1518: the key that probes. */
  hotkey: HotkeyMarks
  plate: string
  surface: string | undefined
  retractAsk: boolean
  onClose: () => void
  onProbe: () => void
}): React.JSX.Element {
  const { fresh, touching } = useFreshTouch()
  const retract = useRetractConfirm(retractAsk)
  const lineId = useId()
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={over === undefined ? m.confirmTitle : over.title}
      description={`${over === undefined ? '' : `${over.text} `}${m.confirmDescription(plate, surface)}`}
      confirmLabel={m.confirm}
      confirmDisabled={blocked || fresh !== 'seen' || touching || !retractOk(retract)}
      confirmDescribedBy={lineId}
      // DF1692: a key opens the question, it does not answer it
      {...(over === undefined ? { confirmHotkey: hotkey } : {})}
      onConfirm={onProbe}
      extra={<FreshTouch id={lineId} fresh={fresh} touching={touching} retract={retract} />}
    />
  )
}

/**
 * DF168: the touch since mount (or since `reset`): none, touching, then open; every status push
 * counts (a short touch shows in one report).
 */
function useFreshTouch(): { fresh: Fresh; touching: boolean; reset: () => void } {
  const status = useRun((s) => s.status)
  const touching = probeTouching(status)
  const [fresh, setFresh] = useState<Fresh>(touching ? 'touching' : 'none')
  const store = useRunStore()
  useEffect(
    () =>
      store.subscribe((st) => {
        const t = probeTouching(st.status)
        setFresh((f) => (t ? (f === 'none' ? 'touching' : f) : f === 'touching' ? 'seen' : f))
      }),
    [store],
  )
  const reset = () => setFresh(probeTouching(store.getState().status) ? 'touching' : 'none')
  return { fresh, touching, reset }
}

/** The "Probe touch" group: the live input, the touch line, "Touch probe" on the virtual machine. */
export function FreshTouch({
  fresh,
  touching,
  id,
  plate,
  retract,
}: {
  fresh: Fresh
  touching: boolean
  id?: string
  /** DF204 inline: the plate text the confirmation said. */
  plate?: string
  /** Hardening DF172: the 3D probe retract confirmation, when asked. */
  retract?: RetractConfirm | undefined
}): React.JSX.Element {
  const status = useRun((s) => s.status)
  const touch = useVirtualTouch()
  const virtual = status.connection.state === 'open' && status.connection.target === 'virtual'
  const ok = fresh === 'seen' && !touching
  const line =
    fresh === 'seen'
      ? touching
        ? m.check.waits
        : retractOk(retract)
          ? m.fresh.ok
          : m.retract.needed
      : touching
        ? m.fresh.release
        : m.fresh.prompt
  return (
    <div
      className={styles['notice']}
      data-tone={ok && retractOk(retract) ? undefined : 'warning'}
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
        <p id={id} className={styles['why']} role="status">
          {line}
        </p>
        {plate === undefined ? null : <p className={styles['hint']}>{plate}</p>}
        {retract === undefined ? null : (
          <Checkbox
            label={m.retract.label}
            checked={retract.checked}
            onCheckedChange={(c) => retract.set(c === true)}
          />
        )}
        {virtual ? (
          <div className={styles['buttons']}>
            <Tooltip content={m.check.touch} line={runMessages.controlTips.touchProbe}>
              <Button size="sm" onClick={touch}>
                {m.check.touch}
              </Button>
            </Tooltip>
          </div>
        ) : null}
      </div>
    </div>
  )
}

/**
 * DF204: Probe Z inside a run dialog: the touch group inline and the button, which waits for a
 * touch since the dialog opened (or since the last probe) and the input open again; no
 * confirmation on top of the dialog.
 */
function InlineProbeZ({
  thickness,
  units,
  surface,
  gate,
  reasonId,
  busy,
  onProbe,
  retractAsk,
  shared,
  hotkey,
  over,
}: {
  /** DF1692: asked before it goes down. */
  over: Ask | undefined
  /** DF1518: the key that probes. */
  hotkey: HotkeyMarks
  thickness: number
  units: UnitSystem
  surface: string | undefined
  gate: string | null
  reasonId: string
  busy: boolean
  /** `overSurface`: asked and answered, for the tool is not known to be over it (DF1692). */
  onProbe: (thickness: number, overSurface?: true) => void
  /** Hardening DF172: the machine has a 3D probe on the carriage (its own touch group asks). */
  retractAsk: boolean
  /** DF172 TS2: the touch group shown above (shared); absent: its own. */
  shared?: ProbeTouch
}): React.JSX.Element {
  const own = useProbeTouch(retractAsk)
  const touch = shared ?? own
  const probing = useRun((s) => s.probeJobId !== undefined)
  const plate = `${formatLength(thickness, units)} ${runMessages.dro.units[units]}`
  // DF244: the touch since the dialog opened is the probe check (no session check besides)
  const ready = touch.ready
  // (the touch seen was for the wait it asked in)
  const [asking, setAsking] = useAsking(touch.reset)
  const probe = (overSurface?: true) => {
    touch.reset()
    if (overSurface === undefined) onProbe(thickness)
    else onProbe(thickness, overSurface)
  }
  const disabled = gate !== null || !ready || busy || probing
  const why = gate !== null ? reasonId : !ready ? touch.lineId : undefined
  return (
    <>
      {shared === undefined ? (
        <FreshTouch
          fresh={touch.fresh}
          touching={touch.touching}
          id={touch.lineId}
          plate={m.confirmDescription(plate, surface)}
          retract={touch.retract}
        />
      ) : (
        <p className={styles['hint']}>{m.confirmDescription(plate, surface)}</p>
      )}
      <div className={styles['buttons']}>
        <Tooltip content={m.button} shortcut={hotkey.shortcut}>
          <Button
            size="lg"
            icon={<Icon name="probe" />}
            disabled={disabled}
            {...(why === undefined ? {} : { 'aria-describedby': why })}
            {...hotkey.attrs}
            onClick={() => (over === undefined ? probe() : setAsking(true))}
          >
            {m.button}
          </Button>
        </Tooltip>
      </div>
      {asking && over !== undefined ? (
        <ConfirmDialog
          open
          onOpenChange={setAsking}
          title={over.title}
          description={over.text}
          confirmLabel={m.away.confirm}
          confirmDisabled={disabled}
          onConfirm={() => probe(true)}
        />
      ) : null}
    </>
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
