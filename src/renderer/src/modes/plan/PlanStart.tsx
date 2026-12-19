// Plan mode without a plan (DF29): "Plan the part" as a card over the 3D view, the part visible
// around it, with "Create plan" in its footer. Since DF45 the body has a Machine field: a select
// preselected with the last machine used (the `lastMachine` setting) or the only one, and "New
// machine…", which chooses the machine it adds. Without a chosen machine (an empty library, or
// several and none remembered) "Create plan" is disabled with the reason (`plan.create` itself
// takes `machineLibraryItemId` and stays optional for agents). A non-modal dialog: the view around
// it still orbits, the toolbar and panels stay usable, and nothing closes it but a plan. The
// navigator says where to look. DF657 (QoL 2026-12-12 Q2): shown while focus is on nothing (Cmd 2)
// or on the mode switcher, the card takes it: Create plan, or without a machine its first control;
// Escape in the card gives it back to the mode switcher. PF6: a part on a shared stock has a Cut
// field (all parts on this stock, or only this part). Doc: docs/conventions/ui.md#plan-start-df29
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { ProjectDoc } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { NewMachineDialog } from '../../library/NewMachineDialog'
import { planMessages } from '../../messages/plan'
import { planTip } from '../../messages/plan-help'
import { useShell, useSettings, useUi } from '../../shell/ShellContext'
import { useDesignPartOf } from '../design/useDesign'
import { Button, ErrorMessage, Field, FieldIcon, Icon, Info, LabelInfo, Select } from '../../ui'
import { usePlanCommand } from './plan-store'
import styles from './Plan.module.css'
import { useChosenPlan, useLibraryItems, type LibraryEntry } from './usePlan'

const m = planMessages.empty

/** The mode switcher (ui/ModeSwitcher): focus there or nowhere is free to take. */
const MODE_SWITCHER = '[role="radiogroup"][aria-label="Mode"]'
/** Frames the start focus waits for the mode left behind to let the focus go. */
const START_FOCUS_FRAMES = 30
const CONTROLS =
  'button:not([disabled]):not([data-info-trigger]), [role="combobox"]:not([aria-disabled="true"])'

/**
 * DF657: the card's first focus once its machines are known: Create plan when enabled, else its
 * first control (the machine select, New machine…). Only from nothing or the mode switcher (waiting
 * a few frames for the mode left behind to drop it), so a control keeps the focus put there.
 */
function useStartFocus(
  card: React.RefObject<HTMLDivElement | null>,
  create: React.RefObject<HTMLButtonElement | null>,
  ready: boolean,
): void {
  const done = useRef(false)
  useEffect(() => {
    if (!ready || done.current) return
    done.current = true
    // the mode left behind may hold the focus a few frames more (its exit motion)
    const tryFocus = (left: number) => {
      if (card.current?.isConnected !== true) return
      const active = document.activeElement
      const free =
        active === null || active === document.body || active.closest(MODE_SWITCHER) !== null
      if (!free) {
        if (left > 0) requestAnimationFrame(() => tryFocus(left - 1))
        return
      }
      const button = create.current
      const target =
        button !== null && !button.disabled
          ? button
          : card.current.querySelector<HTMLElement>(`[data-start-controls] :is(${CONTROLS})`)
      target?.focus()
    }
    tryFocus(START_FOCUS_FRAMES)
  }, [ready, card, create])
}

/** Escape in the card: back to the mode switcher's shown mode (nothing to cancel, DF657). */
function backToModeSwitcher(e: KeyboardEvent<HTMLDivElement>): void {
  // a key from a layer portalled out of the card (an open select's list) is that layer's; a
  // tooltip closed by the same Escape does not keep it
  if (e.key !== 'Escape' || !(e.target instanceof Node) || !e.currentTarget.contains(e.target))
    return
  const mode = document.querySelector<HTMLElement>(`${MODE_SWITCHER} [aria-checked="true"]`)
  if (mode === null) return
  e.preventDefault()
  mode.focus()
}

/** The card while plan mode shows a part without any plan; nothing otherwise. */
export function PlanStartOverlay({
  doc,
  insetRight = 0,
}: {
  doc: ProjectDoc
  /** Px covered by the narrow window's inspector overlay: the card centres in the rest. */
  insetRight?: number
}): React.JSX.Element | null {
  const [plan] = useChosenPlan(doc)
  // the part Design shows (split parts S0); the card's Part field switches it, so the view follows
  const part = useDesignPartOf(doc)
  if (plan !== undefined || part === undefined) return null
  return <PlanStartCard doc={doc} partId={part.dto.id} insetRight={insetRight} />
}

/** The preselected machine: the last one used while it is in the library, else the only one. */
export function preselectedMachine(
  machines: readonly LibraryEntry[],
  lastMachine: string | null,
): string | undefined {
  if (lastMachine !== null && machines.some((i) => i.id === lastMachine)) return lastMachine
  return machines.length === 1 ? machines[0]?.id : undefined
}

function PlanStartCard({
  doc,
  partId,
  insetRight,
}: {
  doc: ProjectDoc
  partId: string
  insetRight: number
}): React.JSX.Element {
  const [, choose] = useChosenPlan(doc)
  const call = usePlanCommand()
  const { settings } = useShell()
  const lastMachine = useSettings((s) => s.settings.lastMachine)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const [machinesAdded, setMachinesAdded] = useState(0)
  const machines = useLibraryItems('machine', machinesAdded)
  /** The user's choice in this card; until one, the preselection. */
  const [picked, setPicked] = useState<string | undefined>(undefined)
  const setPart = useUi((s) => s.setDesignPart)
  const parts = Object.values(doc.parts)
  const titleId = useId()
  const descriptionId = useId()
  const whyId = useId()
  const cardRef = useRef<HTMLDivElement>(null)
  const createRef = useRef<HTMLButtonElement>(null)

  const available = machines ?? []
  const machineId =
    picked !== undefined && available.some((i) => i.id === picked)
      ? picked
      : preselectedMachine(available, lastMachine)
  const empty = machines?.length === 0
  const why =
    machines === undefined || machineId !== undefined
      ? undefined
      : empty
        ? planMessages.machine.empty
        : planMessages.machine.choose

  useStartFocus(cardRef, createRef, machines !== undefined)

  // PF6: a part on a shared stock is planned with every part on it, or alone
  const record = doc.parts[partId]
  const shared =
    record?.workpiece === undefined
      ? []
      : parts.filter((p) => p.workpiece === record.workpiece && p.id !== partId)
  const [alone, setAlone] = useState(false)
  const create = async () => {
    if (machineId === undefined) return
    const r = await call('plan.create', {
      partId,
      machineLibraryItemId: machineId,
      ...(shared.length > 0 && alone ? { parts: [partId] } : {}),
    })
    setError(r.ok ? undefined : r.error)
    if (!r.ok) return
    settings.getState().update({ lastMachine: machineId })
    choose((r.value as { planId: string }).planId)
  }

  const newMachine = (
    <NewMachineDialog
      units={doc.unitSystem}
      onAdded={async (id) => {
        setPicked(id)
        setMachinesAdded((n) => n + 1)
        return undefined
      }}
    />
  )

  return (
    <div
      className={styles['startLayer']}
      style={insetRight > 0 ? { right: insetRight } : undefined}
    >
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className={styles['startCard']}
        onKeyDown={backToModeSwitcher}
      >
        <div className={styles['startBody']} data-start-controls="">
          <span className={styles['startIcon']} aria-hidden="true">
            <Icon name="toolpath" />
          </span>
          {/* DF308: the sentence behind the title's (i); still the card's description */}
          <div className={styles['startHead']}>
            <h2 id={titleId} className={styles['startTitle']}>
              {m.title}
            </h2>
            <Info label={m.info} id={descriptionId} align="start" side="bottom">
              {planTip('plan', m.description)}
            </Info>
          </div>
          {parts.length > 1 ? (
            <div className={styles['startMachine']}>
              <Field label={m.part} kind="toggle" className={styles['startField']}>
                <Select
                  options={parts.map((p) => ({ value: p.id, label: p.name }))}
                  value={partId}
                  onValueChange={setPart}
                />
              </Field>
            </div>
          ) : null}
          {shared.length > 0 && record !== undefined ? (
            <div className={styles['startMachine']}>
              <Field label={m.cut} kind="toggle" className={styles['startField']}>
                <Select
                  options={[
                    { value: 'all', label: m.together },
                    { value: 'alone', label: m.alone(record.name) },
                  ]}
                  value={alone ? 'alone' : 'all'}
                  onValueChange={(v) => setAlone(v === 'alone')}
                />
              </Field>
            </div>
          ) : null}
          {machines === undefined ? null : empty ? (
            <div className={styles['startMachine']}>
              {/* DF585 (UX audit 3 L17): a label on screen, the sentence behind its (i), as the
                  navigator's Machine section (RL10); still Create plan's description */}
              <LabelInfo
                id={whyId}
                className={styles['why']}
                label={planMessages.about(planMessages.machine.title)}
                info={planTip('machine', planMessages.machine.empty)}
              >
                {planMessages.machine.none}
              </LabelInfo>
              {newMachine}
            </div>
          ) : (
            <div className={styles['startMachine']}>
              <Field
                label={planMessages.machine.label}
                kind="toggle"
                illustration={<FieldIcon name="machine" />}
                className={styles['startField']}
              >
                <Select
                  placeholder={planMessages.machine.placeholder}
                  options={available.map((i) => ({ value: i.id, label: i.name }))}
                  {...(machineId === undefined ? {} : { value: machineId })}
                  onValueChange={setPicked}
                />
              </Field>
              {why !== undefined ? (
                <p id={whyId} className={styles['why']}>
                  {why}
                </p>
              ) : null}
              {newMachine}
            </div>
          )}
          {error ? <ErrorMessage error={error} sentence="visible" /> : null}
        </div>
        <div className={styles['startFooter']}>
          <Button
            ref={createRef}
            variant="primary"
            icon={<Icon name="add" />}
            disabled={machineId === undefined}
            {...(why === undefined ? {} : { 'aria-describedby': whyId })}
            onClick={() => void create()}
          >
            {m.action}
          </Button>
        </div>
      </div>
    </div>
  )
}
