// Run mode navigator (ui.md#app-shell: "Run: connection, homing, jog, probing"): first the
// Operations section (hardening DF228 RL3, docs/modes/run-layout.md#1-operations-at-the-top-of-the-navigator):
// the plan to run and, when it has several, the setup (one program per setup, task E2, in the
// section's (i)), then the run's operations (`RunOperations`, the current-operation card and the
// list, DF226; before a run the plan's); then the virtual machine connection and its time scale, homing and unlock (unconfirmed
// since DF173 G9; "Reset and unlock" while a limit alarm waits for its reset, G2; the real-machine
// Home confirmation can be skipped per machine, DF88) and the jog pad (the per-axis zero buttons
// are in the inspector's Position table since DF88). DF215's tool tabs (Probing, Calibration,
// Spindle, Quick cuts) and SM4's Simulation tab moved to the dock under the 3D view in DF228 RL2
// (`RunDock`, docs/modes/run-layout.md#implementation-rl2). Disabled controls say why: once, in
// the reason chip above the homing and jog sections (one reason usually disables them all), each
// control described by its sentence.
// Without a plan ("No plan (manual control)") it connects with a library machine (DF31). Without a
// project (DF80) only the machine select shows: manual control. The
// DF1674 RS3: Tools with the current tool, then the overrides, come after the passes; Overrides,
// Homing and Jog fold (`useFold`); the alarm, door and lost-connection panels are above the
// scroller (docs/modes/run-layout.md#left-and-right-df1674). The
// notice keeps a reserved height and a refused action shows at the end of the panel, so messages
// never move the controls (DF34). Doc: docs/conventions/ui.md#run-mode-safety-ui,
// docs/modes/run.md#machine-frame-and-manual-control-hardening-df31df35, #run-mode-presentation-df46,
// docs/modes/run-v0.1.md#commands-and-queries; serial port and real-machine confirmations:
// docs/modes/run-machine.md#ports-and-the-port-picker, docs/modes/run.md#3-confirmations-before-motion;
// continuous jog and the alarm panel: docs/modes/run-machine.md#machine-readiness-m3; DF227 SM1:
// Simulate beside Connect, Restart and Stop simulation, a plan change restarting the simulation
// (docs/modes/run-simulation.md#implementation-sm1)
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type Ref,
} from 'react'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import type { TimeScale } from '../../../../core/run/clock'
import { runMessages, runTip, runTips } from '../../messages/run'
import type { TipContent } from '../../ui/info/help-tip'
import { useSettings } from '../../shell/ShellContext'
import {
  Icon,
  IconButton,
  Button,
  Checkbox,
  ConfirmDialog,
  ErrorMessage,
  Info,
  InspectorGroup,
  LabelInfo,
  Menu,
  Tooltip,
  Select,
  StatusChip,
  revealInInspector,
} from '../../ui'
import { AlarmPanel, DoorPanel, LostConnectionWarning, ReconnectStatus } from './AlarmPanel'
import { WorkOffsetNotice } from './WorkOffsetNotice'
import { JogPad, useJogControls, useMachineJog } from './JogPad'
import { useHotkey, useHotkeyMarks } from '../../shell/app-hotkeys'
import { shortcutLabel } from '../../shell/shortcuts'
import { planLabel } from '../plan/model'
import { useLibraryItems } from '../plan/usePlan'
import {
  planOnBar,
  actionText,
  actionTitle,
  activeJob,
  canResetUnlock,
  formatLength,
  goToGate,
  goToOpenGate,
  homeBlockedBySwitch,
  connectionChip,
  isConnected,
  isCriticalAlarm,
  isResetAlarm,
  needsHoming,
  runGates,
  unhomedGoTo,
  type GoToOptions,
} from './machine-state'
import { jogPinned, useGoToOptions } from './useJogHotkeys'
import { useRunPlan } from './run-plan'
import { firstRunSetup, runnablePlans } from './plan-info'
import { NO_PLAN, useRun, useRunStore, useRunUnits, type Axis } from './run-store'
import { LaserConnectionNotices } from './LaserHead'
import { LimitsNotice } from './LimitsNotice'
import { SerialPicker, SettingsWarning } from './SerialPicker'
import { ConnectionLibraryDiffers } from './ConnectionLibraryDiffers'
import { RunOperations } from './RunOperations'
import { RunOverrides } from './RunOverrides'
import { RunReset } from './RunReset'
import { SetupTools } from './RunTools'
import { alertKey, noticeKey, useAlertRoom } from './alert-room'
import { useFold, useRunPanels, useRunView } from './run-view'
import { NewMachineDialog } from '../../library/NewMachineDialog'
import { ReasonChip, useReasons } from './ReasonChip'
import { isSimulating } from './Simulation'
import { RUN_INFO, useHomingViews, useWorkZeroViews } from './runInfoViews'
import { useSettledStatus, type SettledStatus } from './settled-status'
import styles from './Run.module.css'

const m = runMessages.navigator

const TIME_SCALES: readonly TimeScale[] = [1, 10, 100, 'max']
const scaleValue = (s: TimeScale) => String(s)
const parseScale = (v: string): TimeScale => (v === 'max' ? 'max' : Number(v))

/**
 * A navigator section. DF228 RL4: every Run section header has one anatomy (docs/modes/run-layout.md#2-homing-in-two-rows):
 * the title, then at its end the section's plain (i) (a Tab stop, its text also the section's
 * description). The sections that fold are `InspectorGroup`s (DF1674).
 */
function Section({
  title,
  info,
  children,
  ...rest
}: {
  title: string
  /** DF228 RL3/RL4: the section's explanation behind its plain (i); DF229 HL4: a help tip. */
  info?: TipContent
  children: React.ReactNode
} & { readonly [data: `data-${string}`]: string | undefined }): React.JSX.Element {
  const id = useId()
  const infoId = useId()
  const heading = (
    <h3 id={id} className={styles['sectionTitle']}>
      {title}
    </h3>
  )
  return (
    <section
      {...rest}
      className={styles['section']}
      aria-labelledby={id}
      aria-describedby={info === undefined ? undefined : infoId}
    >
      <div className={styles['sectionHead']}>
        {heading}
        {info === undefined ? null : (
          <span className={styles['sectionEnd']}>
            <Info id={infoId} label={runMessages.about(title)} align="end" testId="section-info">
              {info}
            </Info>
          </span>
        )}
      </div>
      {children}
    </section>
  )
}

/**
 * DF128 GT2 (Q157): the jog section's menu, "Go to…" (`G`) for keyboard users; disabled with the
 * DRO buttons' gate. The dialog opens once the menu has closed (instead of the menu focusing its
 * button, which would take the focus back from the dialog's field); focus returns to the menu
 * button when the dialog closes.
 */
function JogMenu({
  gate,
  onGoTo,
  guard,
}: {
  gate: string | null
  onGoTo: (opener: HTMLElement | null) => void
  /** DF133 RW3 (Q186): the "Workholding guard" switch, while the setup has items to guard. */
  guard?: { readonly on: boolean; toggle(): void }
}) {
  const g = runMessages.goTo
  const trigger = useRef<HTMLButtonElement>(null)
  const chosen = useRef(false)
  return (
    <Menu
      label={g.menu}
      align="end"
      onCloseAutoFocus={(e) => {
        if (!chosen.current) return
        chosen.current = false
        e.preventDefault()
        onGoTo(trigger.current)
      }}
      items={[
        {
          label: g.open,
          shortcut: shortcutLabel('G'),
          description: g.openHint,
          disabledReason: gate ?? undefined,
          onSelect: () => {
            chosen.current = true
          },
        },
        ...(guard === undefined
          ? []
          : [
              'separator' as const,
              {
                label: runMessages.guard.switchLabel,
                description: runMessages.guard.switchHint,
                checked: guard.on,
                onSelect: guard.toggle,
              },
            ]),
      ]}
    >
      <IconButton
        ref={trigger}
        label={g.menu}
        icon={<Icon name="more" />}
        className={styles['sectionMenu']}
      />
    </Menu>
  )
}

/**
 * DF262: the caret half of the Home split button: a `Button` look with its own tooltip that takes
 * the menu trigger's props (a `Menu` child must accept them, as `IconButton` does).
 */
function HomeAxesCaret({
  label,
  ...rest
}: { label: string } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> & {
    ref?: Ref<HTMLButtonElement>
  }) {
  return (
    <Tooltip content={label} side="top">
      <Button
        {...rest}
        aria-label={label}
        className={styles['splitCaret']}
        icon={<Icon name="chevron-down" />}
      />
    </Tooltip>
  )
}

/**
 * DF262: Home's caret and its menu, Home X, Y, Z (DF173 G6) with Home's gate. The chosen axis is
 * homed once the menu has closed: a confirmation opened then keeps its focus (`onHome` true), as
 * the jog menu's Go to (DF128 GT2).
 */
function HomeAxesMenu({
  disabled,
  describedBy,
  onHome,
}: {
  disabled: boolean
  describedBy: string | undefined
  /** Homes the axis now, or opens its confirmation (true). */
  onHome: (axis: 'X' | 'Y' | 'Z') => boolean
}) {
  const chosen = useRef<'X' | 'Y' | 'Z' | undefined>(undefined)
  // the axes' items spelled out: a ref written in a helper reads as a ref used in render
  const shared = { icon: <Icon name="home" />, disabled }
  return (
    <Menu
      label={m.homeAxes}
      onCloseAutoFocus={(e) => {
        const axis = chosen.current
        if (axis === undefined) return
        chosen.current = undefined
        if (onHome(axis)) e.preventDefault()
      }}
      items={[
        {
          ...shared,
          label: m.homeAxis('X'),
          description: runMessages.controlTips.homeAxis('X'),
          onSelect: () => {
            chosen.current = 'X'
          },
        },
        {
          ...shared,
          label: m.homeAxis('Y'),
          description: runMessages.controlTips.homeAxis('Y'),
          onSelect: () => {
            chosen.current = 'Y'
          },
        },
        {
          ...shared,
          label: m.homeAxis('Z'),
          description: runMessages.controlTips.homeAxis('Z'),
          onSelect: () => {
            chosen.current = 'Z'
          },
        },
      ]}
    >
      <HomeAxesCaret
        label={m.homeAxes}
        disabled={disabled}
        {...(describedBy === undefined ? {} : { 'aria-describedby': describedBy })}
      />
    </Menu>
  )
}

function Why({ id, reason }: { id: string; reason: string | null }) {
  return reason === null ? null : (
    <p id={id} className={styles['why']}>
      {reason}
    </p>
  )
}

/** `doc` undefined: no project (DF80), manual control with a library machine only. */
/**
 * DF895: the pinned Jog section's height as the panel's bottom scroll padding, so a control
 * scrolled into view (focus, a find, a test's click) stops above the section instead of under it.
 * U9: none while it is not pinned (`data-pinned`: `jogPinned`).
 */
function usePinnedJog(): (panel: HTMLDivElement | null) => void {
  const cleanup = useRef<(() => void) | undefined>(undefined)
  return useCallback((panel: HTMLDivElement | null) => {
    cleanup.current?.()
    cleanup.current = undefined
    const jog = panel?.querySelector<HTMLElement>(':scope > [data-run-jog]')
    if (!panel || !jog || typeof ResizeObserver === 'undefined') return
    const set = () => {
      panel.style.scrollPaddingBottom = jog.hasAttribute('data-pinned')
        ? `${jog.offsetHeight}px`
        : ''
    }
    const ro = new ResizeObserver(set)
    ro.observe(jog)
    const pinned = new MutationObserver(set)
    pinned.observe(jog, { attributes: true, attributeFilter: ['data-pinned'] })
    set()
    cleanup.current = () => {
      ro.disconnect()
      pinned.disconnect()
    }
  }, [])
}

/** Homing has unfolded and the alerts' room has followed by then. */
const HOMING_SETTLES_MS = [300, 1000]

export function RunNavigator({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element {
  const pinJog = usePinnedJog()
  const store = useRunStore()
  const status = useSettledStatus()
  // alpha UXR6: the alarm badge leads here: the section in view, its button with the focus
  const homingFocus = useRun((s) => s.homingFocus)
  const panelRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!homingFocus) return
    const section = panelRef.current?.querySelector('[data-run-homing]')
    const show = () => {
      revealInInspector(section)
      section?.scrollIntoView?.({ block: 'nearest' })
      section?.querySelector<HTMLElement>('[data-run-target] button:enabled')?.focus()
    }
    // folded by the user: unfolding renders, which an effect may not
    if (section?.querySelector('[hidden] [data-run-target]') == null) show()
    else queueMicrotask(show)
    store.getState().showHoming(false)
  }, [homingFocus, store])
  // DF1674 RS4: by the live state, not the layout's: a gate
  const view = useRunView()
  const setupFixed = activeJob(status) !== undefined || view === 'homing' || view === 'probing'
  const planId = useRun((s) => s.planId)
  const setupId = useRun((s) => s.setupId)
  const timeScale = useRun((s) => s.timeScale)
  const jog = useJogControls(doc)
  const guardSetup = useRun((s) => s.guardSetup)
  const guardOff = useRun((s) => s.guardOff)
  const machineKey = useMachineJog(doc).key
  const skipHome = useSettings((s) => s.settings.skipHomeConfirm)
  // DF677: its key presses Home (shell/app-hotkeys.ts)
  const homeKey = useHotkey('home')
  // DF143: an advanced user homes, unlocks and starts the spindle without confirmations
  const advanced = useSettings((s) => s.settings.advancedUser)
  const goToOptions = useGoToOptions()
  const backOffMm = useSettings((s) => s.settings.limitBackOff)
  const updateSettings = useSettings((s) => s.update)
  const pending = useRun((s) => s.pending)
  const actionError = useRun((s) => s.actionError)
  const [homeOpen, setHomeOpen] = useState(false)
  /** DF173 G6: the axis the open Home confirmation is for (undefined: all, `$H`). */
  const [homeAxis, setHomeAxis] = useState<'X' | 'Y' | 'Z' | undefined>(undefined)
  /** Homes now, or opens the confirmation (true) on a real machine not yet homed. */
  const askHome = (axis?: 'X' | 'Y' | 'Z'): boolean => {
    const ask =
      !advanced &&
      serial &&
      !status.homed &&
      (machineKey === undefined || !skipHome.includes(machineKey))
    if (!ask) {
      void a.home(axis === undefined ? {} : { axis })
      return false
    }
    setHomeAxis(axis)
    setDontAsk(false)
    setHomeOpen(true)
    return true
  }
  const [dontAsk, setDontAsk] = useState(false)
  /** DF227 SM1: a plan chosen while simulating, waiting for "Restart the simulation with …?". */
  const [simPlan, setSimPlan] = useState<string | undefined>(undefined)
  const connectTo = useRun((s) => s.connectTo)
  const ports = useRun((s) => s.ports)
  const portPath = useRun((s) => s.portPath)
  const portNote = useRun((s) => s.portNote)
  const lastPort = useRun((s) => s.rememberedPort?.path)
  const baud = useRun((s) => s.baud)
  const settingsCheck = useRun((s) => s.settingsCheck)
  const whyBase = useId()
  const noMachinesId = useId()
  const a = store.getState()

  const machineId = useRun((s) => s.machineId)
  const plans = doc === undefined ? [] : runnablePlans(doc)
  // the chosen plan (or manual control), else the first runnable one, else manual control (DF31)
  const chosen =
    planId === NO_PLAN || plans.some((p) => p.id === planId) ? planId : (plans[0]?.id ?? NO_PLAN)
  const manual = chosen === NO_PLAN
  // without a project (DF80) the window's plan choice is left unset, not "manual control", so a
  // project opened later starts at its first runnable plan as usual
  const stored = doc === undefined && planId !== NO_PLAN ? undefined : chosen
  useEffect(() => {
    if (stored !== planId) store.getState().setPlan(stored)
  }, [stored, planId, store])
  const machines = useLibraryItems('machine')
  const machineChosen =
    machines?.some((x) => x.id === machineId) === true ? machineId : machines?.[0]?.id
  useEffect(() => {
    if (manual && machineChosen !== machineId) store.getState().setMachine(machineChosen)
  }, [manual, machineChosen, machineId, store])
  const chosenPlan = useRunPlan(chosen === undefined || manual ? undefined : doc?.plans[chosen])
  // Hardening DF611: the plan's machine copy changed (Plan's "library changed" update, a draft
  // plan following the library on Apply): the open connection's settings check again, so the
  // warning follows without reconnecting (docs/modes/run-machine.md#settings-check)
  const machineCopy = chosenPlan?.snapshots.find((x) => x.id === chosenPlan.machine)?.values
  const machineCopyKey = machineCopy === undefined ? undefined : JSON.stringify(machineCopy)
  useEffect(() => {
    if (machineCopyKey !== undefined) store.getState().recheckSettings()
  }, [machineCopyKey, store])
  const setups = chosenPlan?.setups ?? []
  // DF137: by default the first setup with a program (not cut in full)
  const setupChosen = setups.some((x) => x.id === setupId)
    ? setupId
    : chosenPlan === undefined
      ? undefined
      : firstRunSetup(chosenPlan)?.id

  // DF363: the library machine of the connection (the chosen one, or the one the plan's machine copy
  // came from): its last serial port and baud are preselected when present
  const portMachine = manual
    ? machineChosen
    : chosenPlan?.snapshots.find((x) => x.id === chosenPlan.machine)?.libraryItemId
  useEffect(() => {
    void store.getState().followPortMachine(portMachine)
  }, [portMachine, store])

  const connected = isConnected(status)
  const chip = connectionChip(status)
  const [connectionOpen, setConnectionOpen] = useState<boolean | undefined>(undefined)
  if (!connected && connectionOpen !== undefined) setConnectionOpen(undefined)
  // DF227 SM1: simulation mode is the virtual machine (docs/modes/run-simulation.md#ui-sketch)
  const simulating = connected && isSimulating(status)
  const livePanels = useRunPanels()
  // an alert moves nothing under the pointer (alert-room.ts)
  const { layout, scroller, roomRef, alertsRef, onAlertClick } = useAlertRoom(
    alertKey(status),
    noticeKey(status),
    {
      panels: livePanels,
      homingNext: connected && (!status.homed || status.alarm !== undefined),
      homingInView: connected && !status.homed && status.alarm === undefined,
      // DF1674 RS1: connected to a machine the section folds to its row (a simulation's holds its
      // time scale and Restart: open, but not in a run, where the list needs the height); the
      // user's own choice lasts until the connection changes
      connectionShown:
        !connected ||
        (connectionOpen ?? (simulating && (livePanels.simulation || needsHoming(status)))),
      jogPinned: jogPinned(status),
      overrides: connected,
    },
  )
  const { panels, homingNext, homingInView, connectionShown } = layout
  // alpha UXR7: homing is the next step once connected (or after a lost position): in view, and
  // back where it was after it. Not in an alarm: its panel and Reset are above the scroller, and the
  // list of passes stays in view (DF1674)
  /** Where the sidebar goes back to when the pointer leaves it. */
  const scrolledFrom = useRef<number | undefined>(undefined)
  useEffect(() => {
    const panel = panelRef.current
    if (!homingInView || panel === null) return
    const from = scrolledFrom.current ?? panel.scrollTop
    scrolledFrom.current = undefined
    // the user's own scrolling, not the browser's when the sections change their height
    let own = false
    const moved = (e: Event) => {
      if (e.type !== 'pointerdown' || e.target === panel) own = true
    }
    const kinds = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const
    kinds.forEach((k) => panel.addEventListener(k, moved, { passive: true }))
    const show = () => {
      if (!own) panel.querySelector('[data-run-homing]')?.scrollIntoView?.({ block: 'nearest' })
    }
    show()
    // and once it is open, and the list and an alert have their height
    const timers = HOMING_SETTLES_MS.map((ms) => setTimeout(show, ms))
    return () => {
      timers.forEach(clearTimeout)
      kinds.forEach((k) => panel.removeEventListener(k, moved))
      if (own) return
      const back = () => {
        scrolledFrom.current = undefined
        panel.scrollTop = from
      }
      // not under the pointer that pressed Home
      if (!panel.matches(':hover')) return back()
      scrolledFrom.current = from
      const stay = () => (scrolledFrom.current = undefined)
      panel.addEventListener('wheel', stay, { once: true, passive: true })
      panel.addEventListener(
        'pointerleave',
        () => {
          panel.removeEventListener('wheel', stay)
          if (scrolledFrom.current !== undefined) back()
        },
        { once: true },
      )
    }
  }, [homingInView])
  // DF1674: a run shows the passes from the top, wherever the sidebar was left (at the jog pad)
  const running = !panels.zeroing
  useEffect(() => {
    const panel = panelRef.current
    if (running && panel !== null && !panel.matches(':hover')) panel.scrollTop = 0
  }, [running])
  // the serial port is the default choice (DF101): list the ports once, as choosing it does
  const closed = status.connection.state === 'closed'
  useEffect(() => {
    if (closed && connectTo === 'serial' && ports === undefined) void store.getState().scanPorts()
  }, [closed, connectTo, ports, store])
  const gates = runGates(status, {
    planChosen: chosen !== undefined && !manual,
    roundBar: !manual && planOnBar(doc, chosen),
  })
  const liveScale = connected ? status.connection.timeScale : timeScale
  // the open connection's target decides, else the choice
  const serial = connected ? status.connection.target === 'serial' : connectTo === 'serial'
  const units = useRunUnits(doc)
  // DF228 RL5: the Homing section's active (i): the homing cycle and the corner in the 3D view
  const homingViews = useHomingViews(doc)
  // DF1674 RS4: folded, opened and locked by the run's state; else as the user left each section.
  // Not homed, Homing is open (the next step)
  const homingFold = useFold(
    'run.homing',
    homingNext && panels.homing === 'own' ? 'open' : panels.homing,
    true,
  )
  const jogFold = useFold('run.jog', panels.jog, true)
  const overridesFold = useFold('run.overrides', panels.overrides, false)
  const busy = (name: string) => pending.includes(name)
  const s = m.sim
  const canOpen =
    (manual ? machineChosen !== undefined : chosen !== undefined) &&
    status.connection.state === 'closed' &&
    !busy('run.connection.open')
  // the one primary of the section: Simulate when no serial port was found (SMQ1), else Connect
  const simulatePrimary = connectTo === 'serial' && ports !== undefined && ports.length === 0
  const planName = (id: string): string => {
    if (id === NO_PLAN) return m.noPlan
    const p = doc?.plans[id]
    return p === undefined || doc === undefined ? id : planLabel(doc, p)
  }
  // one line per distinct reason (home, jog, work zero, disconnect), in that order
  const { reasons, reasonId } = useReasons([
    gates.home,
    gates.jog,
    gates.workZero,
    connected ? gates.disconnect : null,
  ])
  const next = manual ? m.info.readyNoPlan : m.info.ready
  const refused = actionError === undefined ? undefined : actionText(actionError, units)
  const refusedTitle = actionError === undefined ? undefined : actionTitle(actionError)
  /** DF173 G6: connected to a controller built with `H` ($HX, $HY, $HZ). */
  const singleAxis = connected && status.singleAxisHoming === true
  const ids = {
    connection: `${whyBase}-connection`,
    connectionInfo: `${whyBase}-connection-info`,
    home: reasonId(gates.home),
    jog: reasonId(gates.jog),
    zero: reasonId(gates.workZero),
    connect: reasonId(gates.disconnect),
    simulate: `${whyBase}-simulate`,
    connectHint: `${whyBase}-connect-hint`,
    simulateLost: `${whyBase}-simulate-lost`,
    homeAnyway: `${whyBase}-home-anyway`,
  }

  return (
    <>
      <div
        className={styles['connectionBar']}
        data-run-connection-bar=""
        data-folded={connectionShown ? undefined : ''}
      >
        <h3 id={ids.connection} className={styles['sectionTitle']}>
          {connected ? (
            <button
              type="button"
              className={styles['foldToggle']}
              aria-expanded={connectionShown}
              onClick={() => setConnectionOpen(!connectionShown)}
            >
              <Icon name="chevron-down" size="sm" />
              {m.connection}
            </button>
          ) : (
            m.connection
          )}
        </h3>
        {chip === undefined ? null : (
          <StatusChip tone={chip.tone} className={styles['connectionChip']}>
            {chip.label}
          </StatusChip>
        )}
        {connectionShown ? (
          <Info
            id={ids.connectionInfo}
            label={runMessages.about(m.connection)}
            align="end"
            testId="section-info"
          >
            {simulating ? runTips.simulating : serial ? runTips.connectSerial : runTips.connectSim}
          </Info>
        ) : null}
        <RunReset />
      </div>
      {/* DF1674 RS3: what must be seen at once is above the scroller, by the live status: no fold,
          no scroll position and no layout state hides it. Over the content while the pointer is
          there, so nothing moves under it (alert-room.ts) */}
      <div className={styles['alertRoom']} ref={roomRef}>
        <div
          className={styles['alerts']}
          data-run-alerts=""
          ref={alertsRef}
          onClickCapture={onAlertClick}
        >
          {/* DF173 G2: "Unlock and back off" for every user (DF143 offered it to advanced users);
          DF344: not GRBL's start-up lock, which the badge and the Homing section say already */}
          {needsHoming(status) ? null : (
            <AlarmPanel
              status={status}
              backOff={{
                distance: backOffMm,
                units,
                busy: busy('run.machine.backOff'),
                onBackOff: () => void a.backOff(backOffMm),
              }}
            />
          )}
          <DoorPanel status={status} />
          <LostConnectionWarning status={status} />
          <ReconnectStatus status={status} onStop={() => void a.reconnect('cancel')} />
          {/* DF1680: a safety notice: also with Connection folded and in a run */}
          <LimitsNotice />
        </div>
      </div>
      <div
        className={styles['panel']}
        data-run-panel=""
        {...scroller}
        ref={(el) => {
          panelRef.current = el
          pinJog(el)
        }}
      >
        {/* DF228 RL4: the connection's explanation is the section's (i); Connect and Simulate keep
          theirs as descriptions (safety: the machine moves only from here; nothing is sent) */}
        <section
          className={styles['section']}
          aria-labelledby={ids.connection}
          aria-describedby={ids.connectionInfo}
          hidden={!connectionShown}
          data-run-connection=""
        >
          {connected ? null : (
            <SerialPicker
              connectTo={connectTo}
              ports={ports}
              portPath={portPath}
              portNote={portNote}
              lastPort={lastPort}
              baud={baud}
              scanning={busy('run.ports.scan')}
              disabled={status.connection.state !== 'closed'}
              onConnectTo={a.setConnectTo}
              onPort={a.setPort}
              onBaud={a.setBaud}
              onScan={() => void a.scanPorts()}
            />
          )}
          {simulating ? (
            <p className={styles['simState']}>
              <Icon name="simulate" />
              <span>{s.state}</span>
            </p>
          ) : null}
          {serial ? null : (
            <div className={styles['row']}>
              <span className={styles['rowLabel']} aria-hidden="true">
                {m.timeScale}
              </span>
              <Select
                aria-label={m.timeScale}
                options={TIME_SCALES.map((s) => ({
                  value: scaleValue(s),
                  label: runMessages.timeScale(s),
                }))}
                value={scaleValue(liveScale)}
                onValueChange={(v) => a.setTimeScale(parseScale(v))}
              />
            </div>
          )}
          {simulating ? (
            // DF227 SM1: "Simulation" and its time scale above, then Restart and Stop simulation
            <>
              {/* DF383: 44 px hit areas (Run.module.css [data-run-target]) */}
              <div className={styles['buttons']} data-run-target="">
                <Tooltip content={s.restart} line={runMessages.controlTips.restartSim} side="top">
                  <Button
                    icon={<Icon name="refresh" />}
                    disabled={
                      gates.disconnect !== null ||
                      busy('run.connection.close') ||
                      busy('run.connection.open')
                    }
                    {...(gates.disconnect === null ? {} : { 'aria-describedby': ids.connect })}
                    onClick={() => void a.restartSimulation()}
                  >
                    {s.restart}
                  </Button>
                </Tooltip>
                <Button
                  icon={<Icon name="disconnect" />}
                  disabled={gates.disconnect !== null || busy('run.connection.close')}
                  {...(gates.disconnect === null ? {} : { 'aria-describedby': ids.connect })}
                  onClick={() => void a.disconnect()}
                >
                  {s.stop}
                </Button>
              </div>
              {/* DF129, Q173: practise a lost connection on the simulated machine, mid-run; DF228
                RL4: its practise text behind the (i) beside it */}
              {/* RL4: always in a simulation (disabled outside a run, saying so), so the
                navigator keeps its height when a run starts and ends */}
              {
                <div className={styles['buttons']} data-keep-info="" data-run-target="">
                  <Button
                    disabled={status.job === undefined}
                    aria-describedby={status.job === undefined ? ids.simulateLost : undefined}
                    onClick={() => void a.reconnect('simulate')}
                  >
                    {m.reconnect.simulate}
                  </Button>
                  <span id={ids.simulateLost} hidden>
                    {m.reconnect.simulateIdleHint}
                  </span>
                  <Info
                    label={runMessages.aboutButton.simulateLost}
                    align="start"
                    testId="simulate-lost-info"
                  >
                    {runTip('simPractice', m.reconnect.simulateHint)}
                  </Info>
                </div>
              }
            </>
          ) : connected ? (
            <>
              <Button
                size="lg"
                icon={<Icon name="disconnect" />}
                disabled={gates.disconnect !== null || busy('run.connection.close')}
                {...(gates.disconnect === null ? {} : { 'aria-describedby': ids.connect })}
                onClick={() => void a.disconnect()}
              >
                {m.disconnect}
              </Button>
              {/* DF227 SM1: one connection per app instance; a simulation never follows a real one.
                DF228 RL4: why in its description, no visible line */}
              <Button icon={<Icon name="simulate" />} disabled aria-describedby={ids.simulate}>
                {s.simulate}
              </Button>
              <span id={ids.simulate} hidden>
                {s.realOpenHint}
              </span>
            </>
          ) : (
            <>
              <div className={styles['buttons']}>
                <Button
                  size="lg"
                  {...(simulatePrimary ? {} : { variant: 'primary' as const })}
                  className={styles['wrapButton']}
                  icon={<Icon name="connect" />}
                  disabled={!canOpen || (serial && portPath === undefined)}
                  aria-describedby={ids.connectHint}
                  onClick={() => void a.connect()}
                >
                  {m.connect}
                </Button>
                {/* DF227 SM1 (SMQ1): one click to a simulation, without a port, a cable or a controller */}
                <Button
                  size="lg"
                  {...(simulatePrimary ? { variant: 'primary' as const } : {})}
                  className={styles['wrapButton']}
                  icon={<Icon name="simulate" />}
                  disabled={!canOpen}
                  aria-describedby={ids.simulate}
                  onClick={() => void a.simulate()}
                >
                  {s.simulate}
                </Button>
              </div>
              <span id={ids.connectHint} hidden>
                {serial ? m.connectHintSerial : manual ? m.connectHintNoPlan : m.connectHint}
              </span>
              <span id={ids.simulate} hidden>
                {s.hint}
              </span>
            </>
          )}
        </section>

        {/* DF1674 RS1: what is wrong with the connection never folds away */}
        {connected && serial && settingsCheck !== undefined ? (
          <SettingsWarning check={settingsCheck} machineId={manual ? machineId : undefined} />
        ) : null}
        {/* DF264: the library machine differs from the controller: offer to update it */}
        {connected && serial ? <ConnectionLibraryDiffers doc={doc} /> : null}
        <LaserConnectionNotices />

        {doc === undefined ? (
          // no project (DF80): nothing to run, only the machine to control
          <Section
            title={m.machine}
            info={
              machines !== undefined && machines.length === 0
                ? runTip('machine', m.info.noMachines)
                : runTips.machine
            }
          >
            <Select
              aria-label={m.machine}
              placeholder={m.machinePlaceholder}
              disabled={connected}
              options={(machines ?? []).map((x) => ({ value: x.id, label: x.name }))}
              {...(machineChosen === undefined ? {} : { value: machineChosen })}
              onValueChange={(v) => a.setMachine(v)}
            />
            {machines !== undefined && machines.length === 0 ? (
              <p className={styles['labelInfo']}>{m.noMachinesShort}</p>
            ) : null}
            {/* DF293: never a dead end: a machine is added here, as in Plan */}
            <RunNewMachine units={units} disabled={connected} />
          </Section>
        ) : (
          // DF228 RL3: the first section is the plan's operations, with the plan and setup selects
          // (docs/modes/run-layout.md#1-operations-at-the-top-of-the-navigator)
          // PW7: a plan's rows are its setup's passes; manual control (a gCode file) has operations
          <Section
            title={chosenPlan === undefined ? m.operations : m.passes}
            info={runTips.operations}
            data-run-operations=""
          >
            <div className={styles['row']}>
              <span className={styles['rowLabel']} aria-hidden="true">
                {m.plan}
              </span>
              <Select
                aria-label={m.plan}
                placeholder={m.planPlaceholder}
                // DF178: on a real connection another plan may be chosen (its copy is checked against
                // the controller); DF227 SM1: while simulating it restarts the simulation with the
                // plan's copy (after a confirmation); never during a run
                disabled={connected && activeJob(status) !== undefined}
                options={[
                  { value: NO_PLAN, label: m.noPlan },
                  ...plans.map((p) => ({
                    value: p.id,
                    label: doc === undefined ? p.name : planLabel(doc, p),
                  })),
                ]}
                {...(chosen === undefined ? {} : { value: chosen })}
                onValueChange={(v) => {
                  if (simulating && v !== chosen) setSimPlan(v)
                  else a.setPlan(v)
                }}
              />
            </div>
            <ConfirmDialog
              open={simPlan !== undefined}
              onOpenChange={(o) => {
                if (!o) setSimPlan(undefined)
              }}
              title={s.planTitle(simPlan === undefined ? '' : planName(simPlan))}
              description={s.planDescription}
              confirmLabel={s.planConfirm}
              destructive={false}
              onConfirm={() => {
                if (simPlan === undefined) return
                a.setPlan(simPlan)
                void a.restartSimulation()
              }}
            />
            {setups.length > 1 ? (
              <div className={styles['row']}>
                <span className={styles['rowLabel']} aria-hidden="true">
                  {m.setup}
                </span>
                <Select
                  aria-label={m.setup}
                  disabled={connected && setupFixed}
                  options={setups.map((x, i) => ({ value: x.id, label: `${i + 1}. ${x.name}` }))}
                  {...(setupChosen === undefined ? {} : { value: setupChosen })}
                  onValueChange={(v) => a.setSetup(v)}
                />
              </div>
            ) : null}
            {manual ? (
              <div className={styles['row']}>
                <span className={styles['rowLabel']} aria-hidden="true">
                  {m.machine}
                </span>
                <Select
                  aria-label={m.machine}
                  placeholder={m.machinePlaceholder}
                  disabled={connected}
                  options={(machines ?? []).map((x) => ({ value: x.id, label: x.name }))}
                  {...(machineChosen === undefined ? {} : { value: machineChosen })}
                  onValueChange={(v) => a.setMachine(v)}
                />
              </div>
            ) : null}
            {manual && machines !== undefined && machines.length === 0 ? (
              // DF228 RL3: a label, the sentence behind its (i)
              <LabelInfo
                id={noMachinesId}
                label={runMessages.about(m.noMachinesShort)}
                testId="no-machines-info"
                className={styles['labelInfo']}
                info={runTip('machine', m.info.noMachines)}
              >
                {m.noMachinesShort}
              </LabelInfo>
            ) : null}
            {manual ? <RunNewMachine units={units} disabled={connected} /> : null}
            {/* DF226 RO2–RO5, DF228 RL3: the card and the list (before a run: the plan's) */}
            <RunOperations
              doc={doc}
              planId={manual ? undefined : chosen}
              setupId={setupChosen}
              part="list"
            />
          </Section>
        )}

        <SetupTools units={units} current={panels.zeroing} />

        {layout.overrides ? <RunOverrides doc={doc} fold={overridesFold} /> : null}

        <ReasonChip reasons={reasons} next={next} />

        {/* DF228 RL4: compact homing (docs/modes/run-layout.md#2-homing-in-two-rows): the homed state
          as the header's chip, one row of 28 px buttons, every explanation behind the (i) */}
        <InspectorGroup
          title={m.homing}
          collapsible
          {...homingFold}
          meta={
            connected ? (
              <StatusChip
                tone={status.homed && status.positionUnverified !== true ? 'success' : 'warning'}
              >
                {!status.homed
                  ? m.notHomed
                  : status.positionUnverified === true
                    ? m.unverified
                    : m.homed}
              </StatusChip>
            ) : undefined
          }
          info={
            connected && status.positionUnverified === true
              ? runTip('unverified', m.info.unverified)
              : connected && status.singleAxisHoming === true
                ? { ...runTips.homing, why: m.info.homingAxes }
                : runTips.homing
          }
          infoLabel={runMessages.about(m.homing)}
          views={homingViews}
          viewsId={RUN_INFO.homing}
          data-run-homing=""
        >
          <div className={styles['buttons']} data-keep-info="" data-run-target="">
            {/* DF262: on an `H` build Home is a split button; its caret's menu homes one axis
              (DF173 G6: $HX, $HY, $HZ), with Home's gate and confirmation */}
            <span className={styles['split']}>
              <Tooltip content={m.home} shortcut={homeKey.shortcut} side="top">
                <Button
                  // the next step while GRBL's start-up lock holds (DF46): one primary in the panel
                  // DF134: also after a reset from a hard or soft limit (Home recommended over Unlock)
                  {...(needsHoming(status) || isResetAlarm(status)
                    ? { variant: 'primary' as const }
                    : {})}
                  icon={<Icon name="home" />}
                  disabled={gates.home !== null || busy('run.machine.home')}
                  {...(gates.home === null ? {} : { 'aria-describedby': ids.home })}
                  {...homeKey.attrs}
                  // a real machine not yet homed moves to its corner: confirmed once (run.md § Safety 3)
                  // DF88: unless "Don't ask again" was checked for this library machine
                  onClick={() => void askHome()}
                >
                  {m.home}
                </Button>
              </Tooltip>
              {singleAxis ? (
                <HomeAxesMenu
                  disabled={gates.home !== null || busy('run.machine.home')}
                  describedBy={gates.home === null ? undefined : ids.home}
                  onHome={askHome}
                />
              ) : null}
            </span>
            {/* DF173 G4: an advanced user may home from a pressed switch whose end is not known */}
            {advanced &&
            homeBlockedBySwitch(status) &&
            runGates({ ...status, pins: '' }, { planChosen: false }).home === null ? (
              <>
                <Tooltip
                  content={m.homeAnyway}
                  line={runMessages.controlTips.homeAnyway}
                  side="top"
                >
                  <Button
                    variant="ghost"
                    disabled={busy('run.machine.home')}
                    aria-describedby={ids.homeAnyway}
                    onClick={() => void a.home({ force: true })}
                  >
                    {m.homeAnyway}
                  </Button>
                </Tooltip>
                <span id={ids.homeAnyway} hidden>
                  {m.homeAnywayHint}
                </span>
              </>
            ) : null}
            {/* DF173 G2/G9: a critical limit alarm's reset and `$X` in one click; Unlock unconfirmed */}
            {isCriticalAlarm(status) ? (
              <Tooltip
                content={m.resetUnlock}
                line={runMessages.controlTips.resetUnlock}
                side="top"
              >
                <Button
                  disabled={!canResetUnlock(status) || busy('run.machine.resetUnlock')}
                  onClick={() => void a.resetUnlock()}
                >
                  {m.resetUnlock}
                </Button>
              </Tooltip>
            ) : (
              <Button
                disabled={gates.unlock !== null || !status.state.startsWith('Alarm')}
                onClick={() => void a.unlock()}
              >
                {m.unlock}
              </Button>
            )}
            {/* DF167: the way back to the stored work zero; always in the row, so it never moves
              what lies below (DF34) */}
            <GoToWorkZero
              status={status}
              units={units}
              options={goToOptions}
              onGoTo={() => a.openGoTo({ frame: 'work', axis: 'x', zero: 'xy' })}
            />
          </div>
          {/* DF173 G6: the axes homed one at a time so far ($HX, $HY, $HZ) */}
          {singleAxis && status.homedAxes !== undefined ? (
            <p className={styles['hint']}>{m.homedAxes(status.homedAxes)}</p>
          ) : null}
          {/* DF167: the controller's stored work zero before homing, as a label row */}
          {connected && !status.homed ? <StoredWorkZero status={status} units={units} /> : null}
          <ConfirmDialog
            open={homeOpen}
            onOpenChange={setHomeOpen}
            title={
              homeAxis === undefined
                ? runMessages.homeConfirm.title
                : runMessages.homeConfirm.axisTitle(homeAxis)
            }
            description={
              homeAxis === undefined
                ? runMessages.homeConfirm.description
                : runMessages.homeConfirm.axisDescription(homeAxis)
            }
            {...(machineKey === undefined
              ? {}
              : {
                  extra: (
                    <Checkbox
                      label={runMessages.homeConfirm.dontAsk}
                      checked={dontAsk}
                      onCheckedChange={(c) => setDontAsk(c === true)}
                    />
                  ),
                })}
            confirmLabel={runMessages.homeConfirm.confirm}
            onConfirm={() => {
              if (dontAsk && machineKey !== undefined && !skipHome.includes(machineKey))
                updateSettings({ skipHomeConfirm: [...skipHome, machineKey] })
              void a.home(homeAxis === undefined ? {} : { axis: homeAxis })
            }}
          />
        </InspectorGroup>

        {/* DF895: pinned to the panel's bottom edge while the sections above scroll (Run.module.css
          [data-run-jog]), so the pad shows whole in a short window; only while it can jog (U9,
          alpha UXR7): disabled, it covered Connect, and Home right after connecting */}
        <InspectorGroup
          title={m.jog}
          collapsible
          {...jogFold}
          info={runTips.jog}
          infoLabel={runMessages.about(m.jog)}
          data-run-jog=""
          data-pinned={jogFold.open && layout.jogPinned ? '' : undefined}
          actions={
            <JogMenu
              gate={goToOpenGate(status, goToOptions)}
              onGoTo={(opener) => a.openGoTo({ frame: 'work', axis: 'x', opener })}
              {...(guardSetup === undefined
                ? {}
                : { guard: { on: !guardOff, toggle: () => a.setGuardOff(!guardOff) } })}
            />
          }
        >
          <JogPad
            controls={jog}
            disabledReason={gates.jog}
            reasonId={ids.jog}
            reasonShown={false}
            hintShown={false}
          />
        </InspectorGroup>

        {/* at the end: a refusal never moves the controls (DF34) */}
        <WorkOffsetNotice
          status={status}
          units={units}
          busy={busy('run.workOffset.clear')}
          onClear={() => void a.clearWorkOffset()}
        />
        {actionError ? (
          <ErrorMessage
            error={actionError}
            className={styles['banner']}
            title={refusedTitle}
            message={refused}
          />
        ) : null}
      </div>
    </>
  )
}

/**
 * Hardening DF167: the work zero GRBL keeps in its EEPROM (G54, read on connect; DFYOM never writes
 * it on connect or homing), before homing. DF228 RL4: a label row "Stored zero X … Y … Z …" with
 * the chip "After homing", and once unlocked the warning chip "Lost on homing" (a work zero set now
 * does not survive homing), each sentence behind its (i).
 * Doc: docs/modes/run.md#work-zero-across-sessions-df167, docs/modes/run-layout.md#42-run-inventory
 */
function StoredWorkZero({
  status,
  units,
}: {
  status: SettledStatus
  units: UnitSystem
}): React.JSX.Element | null {
  const set = status.workZero.some((v) => v !== 0)
  const unit = runMessages.dro.units[units]
  const [x, y, z] = status.workZero.map((v) => formatLength(v, units))
  const unlocked = !status.state.startsWith('Alarm')
  if (!set && !unlocked) return null
  return (
    <div className={styles['storedZero']}>
      {set ? (
        <p className={styles['labelInfo']} data-stored-work-zero="">
          <span>{m.storedZero}</span>
          <span className={styles['mono']}>{m.storedZeroValue(x!, y!, z!, unit)}</span>
          <StatusChip>{m.afterHoming}</StatusChip>
          <Info label={runMessages.about(m.storedZero)} align="start" testId="stored-zero-info">
            {runTip('storedZero', m.info.storedZero(x!, y!, z!, unit))}
          </Info>
        </p>
      ) : null}
      {unlocked ? (
        <p className={styles['labelInfo']} data-tone="warning" data-unhomed-zero="">
          <StatusChip tone="warning">{m.lostOnHoming}</StatusChip>
          <Info label={runMessages.about(m.lostOnHoming)} align="start" testId="unhomed-zero-info">
            {runTip('storedZero', m.info.unhomedZero)}
          </Info>
        </p>
      ) : null}
    </div>
  )
}

/**
 * DF167: "Go to work zero" (X Y through the Go to dialog, the safe height first). DF228 RL4: in
 * the homing row at the default size, always shown; its hint is the tooltip, and why it cannot go
 * is its description (the reason chip says the short word), no reserved line under it.
 */
export function GoToWorkZero({
  status,
  units,
  options,
  onGoTo,
}: {
  status: SettledStatus
  units: UnitSystem
  /** DF173 G3/DF177: Go to before homing. */
  options: GoToOptions
  onGoTo: () => void
}): React.JSX.Element {
  const whyId = useId()
  const set = status.workZero.some((v) => v !== 0)
  const unit = runMessages.dro.units[units]
  const [x, y] = status.workZero.map((v) => formatLength(v, units))
  const gate = !isConnected(status)
    ? runMessages.why.notConnected
    : !set
      ? runMessages.goTo.noZero
      : !status.homed && !unhomedGoTo(status, options)
        ? runMessages.goTo.unknown
        : goToGate(status, options)
  const hint =
    set && !status.homed && status.workZeroSet !== true
      ? runMessages.goTo.unhomedStored
      : set
        ? m.goToWorkZeroHint(x!, y!, unit)
        : m.goToWorkZeroHintBare
  const line =
    set && !status.homed && status.workZeroSet !== true
      ? runMessages.controlTips.goToWorkZeroUnhomed
      : set
        ? runMessages.controlTips.goToWorkZero(x!, y!, unit)
        : runMessages.controlTips.goToWorkZeroBare
  const zeroViews = useWorkZeroViews(gate === null)
  // DF677: its key presses it (shell/app-hotkeys.ts)
  const hotkey = useHotkey('goToZero')
  return (
    <>
      {/* RL4: icon only, so Home, Unlock, it and its (i) fit one row of the navigator (the row
          never wraps, DF385); the name is the tooltip's first line */}
      <Tooltip content={m.goToWorkZero} line={line} side="top" shortcut={hotkey.shortcut}>
        <Button
          icon={<Icon name="work-zero" />}
          className={styles['iconOnly']}
          aria-label={m.goToWorkZero}
          disabled={gate !== null}
          aria-describedby={whyId}
          data-go-zero=""
          {...hotkey.attrs}
          onClick={onGoTo}
        />
      </Tooltip>
      <span id={whyId} hidden data-go-zero-why="">
        {gate ?? hint}
      </span>
      {/* DF228 RL5: an active (i) that shows the move's path in the 3D view, while it can go */}
      {zeroViews.length === 0 ? null : (
        <Info
          label={m.goToWorkZeroInfo}
          align="start"
          testId="go-zero-info"
          active={zeroViews}
          infoId={RUN_INFO.workZero}
        >
          {runTip('goToWorkZero', hint)}
        </Info>
      )}
    </>
  )
}

const ZERO_KEY = { x: 'zeroX', y: 'zeroY', z: 'zeroZ' } as const

export function WorkZeroButtons({
  gate,
  reasonId,
  onZero,
  only,
  reasonShown = true,
}: {
  gate: string | null
  /** id of the reason text, for `aria-describedby`. */
  reasonId: string
  /** false: the reason is shown elsewhere (the navigator's notice) under `reasonId`. */
  reasonShown?: boolean
  onZero: (axes: readonly Axis[]) => void
  only?: Axis
}): React.JSX.Element {
  const disabled = gate !== null
  const describe = disabled ? { 'aria-describedby': reasonId } : {}
  // DF1518: the axis' set zero key presses these in their dialog
  const marks = useHotkeyMarks()
  const axes: readonly Axis[] = only === undefined ? ['x', 'y', 'z'] : [only]
  return (
    <>
      <div className={styles['buttons']}>
        {axes.map((axis) => (
          <Tooltip
            key={axis}
            content={runMessages.dro.setZero(axis.toUpperCase())}
            shortcut={marks(ZERO_KEY[axis]).shortcut}
          >
            <Button
              className={styles['setZero']}
              size="lg"
              disabled={disabled}
              {...describe}
              {...marks(ZERO_KEY[axis]).attrs}
              onClick={() => onZero([axis])}
            >
              {only === undefined ? m.zeroAxis(axis.toUpperCase()) : runMessages.toolChange.setZ}
            </Button>
          </Tooltip>
        ))}
      </div>
      {reasonShown ? <Why id={reasonId} reason={gate} /> : null}
    </>
  )
}

/**
 * Hardening DF293: "New machine…" under the machine select (no project, or manual control): the
 * quick machine dialog Plan's start card has; the new machine becomes the chosen one.
 */
function RunNewMachine({
  units,
  disabled,
}: {
  units: UnitSystem
  disabled: boolean
}): React.JSX.Element {
  const store = useRunStore()
  return (
    <div className={styles['buttons']} data-run-new-machine="">
      <NewMachineDialog
        units={units}
        disabled={disabled}
        onAdded={(id) => {
          store.getState().setMachine(id)
          return Promise.resolve(undefined)
        }}
      />
    </div>
  )
}
