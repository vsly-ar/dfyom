// Hardening DF217: the Position panel's quick slots under the DRO: a row of four work zero slots
// (the G54 offset) and a row of four position slots (the machine position), machine mm, saved per
// project in app settings `quickSlots` (`*` without a project). Left click: a filled position slot
// goes to its X and Y (DF242: Z not a target, as "→0" X/Y) through the Go to dialog
// (`GoToRequest.xy`: safe order, workholding guard, Stop); a
// filled work zero slot sets G54 to it after a confirmation (`restoreWorkZero`); an empty slot
// stores the current value. Right click (Shift+F10, the Menu key): Set, Clear. Storing and using
// need a homed machine (decided: nothing is stored unhomed). A slot that cannot do its click is
// `aria-disabled` (its menu still clears it) and says why. DF218: hovering or focusing a filled
// position slot previews its target in the 3D view (`hoverTarget`); `useZeroHover` does the same
// for the DRO's "→0".
// DF1676: the title row's switch shows the position slots in machine or work coordinates; what is
// stored and where a click goes stay the same, and a work zero slot is an offset in machine
// coordinates either way.
// Doc: docs/modes/run-goto.md#quick-slots-df217, #hover-preview-df218,
// #machine-or-work-coordinates-df1676
import { useCallback, useEffect, useId, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ProjectDoc } from '../../../../core/project/document'
import { runMessages } from '../../messages/run'
import { useReplica, useSettings } from '../../shell/ShellContext'
import {
  ConfirmDialog,
  ContextMenu,
  isContextMenuKey,
  openContextMenu,
  SegmentedControl,
  Tooltip,
} from '../../ui'
import { goToGate, isConnected, runGates } from './machine-state'
import { setupClearance } from './plan-info'
import {
  currentValue,
  fullCoords,
  inWork,
  quickSlotsKey,
  shortLabel,
  slotRow,
  storeGate,
  slotHoverTarget,
  withSlot,
  workFrameGate,
  workOffsetOf,
  zeroHoverTarget,
  type QuickSlot,
  type QuickSlotKind,
} from './quick-slots'
import { useRun, useRunStore, useRunUnits, workZStale, type Axis } from './run-store'
import { useGoToOptions } from './useJogHotkeys'
import { useSettledStatus } from './settled-status'
import styles from './Run.module.css'

const m = runMessages.quickSlots
const KINDS: readonly QuickSlotKind[] = ['zero', 'position']

/** The chosen plan setup's clearance (the safe height's), as the Go to dialog takes it. */
function clearanceOf(
  doc: ProjectDoc | undefined,
  s: { readonly planId?: string | undefined; readonly setupId?: string | undefined },
): number | undefined {
  const plan = s.planId === undefined ? undefined : doc?.plans[s.planId]
  return plan === undefined ? undefined : setupClearance(plan, s.setupId)
}

/** DF218: the DRO "→0" hover: its target (`goToZeroTarget`) to the run scene, or cleared. */
export function useZeroHover(doc: ProjectDoc | undefined): (axis: Axis | undefined) => void {
  const store = useRunStore()
  return useCallback(
    (axis) => {
      const s = store.getState()
      if (axis === undefined) return s.setHoverTarget(undefined)
      s.setHoverTarget(zeroHoverTarget(s.status, axis, clearanceOf(doc, s), workZStale(s)))
    },
    [store, doc],
  )
}

export function QuickSlots({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element {
  const store = useRunStore()
  const status = useSettledStatus()
  const units = useRunUnits(doc)
  const replica = useReplica()
  const key = quickSlotsKey(
    doc !== undefined && replica.status === 'open' ? replica.key : undefined,
  )
  const record = useSettings((s) => s.settings.quickSlots[key])
  const update = useSettings((s) => s.update)
  const goToOptions = useGoToOptions()
  const [confirm, setConfirm] = useState<{ n: number; at: QuickSlot['at'] } | undefined>()
  const titleId = useId()
  const whyIds = { store: useId(), zero: useId(), position: useId(), work: useId() }
  const unit = runMessages.dro.units[units]

  // the preview never outlives the panel
  useEffect(() => () => store.getState().setHoverTarget(undefined), [store])

  const storeWhy = storeGate(status)
  const why = {
    store: storeWhy,
    zero: storeWhy ?? runGates(status, { planChosen: false }).workZero,
    position: storeWhy ?? goToGate(status, goToOptions),
  }
  // DF1676: work coordinates while there are any; the choice stays for when they are back
  const workWhy = workFrameGate(status)
  const chosenFrame = useSettings((s) => s.settings.quickSlotFrame)
  const frame = workWhy === null ? chosenFrame : 'machine'
  const offset = useRun(useShallow((s) => workOffsetOf(s.status)))
  const previewable = isConnected(status) && status.homed

  const save = (kind: QuickSlotKind, index: number, slot: QuickSlot | null) =>
    update({ quickSlots: { [key]: withSlot(record, kind, index, slot) } })
  const storeNow = (kind: QuickSlotKind, index: number) => {
    if (storeGate(store.getState().status) !== null) return
    save(kind, index, {
      at: currentValue(store.getState().status, kind),
      date: new Date().toISOString(),
    })
  }

  const slotButton = (kind: QuickSlotKind, slot: QuickSlot | null, i: number) => {
    const n = i + 1
    const inFrame = kind === 'position' ? frame : 'machine'
    const at = slot === null ? null : inFrame === 'work' ? inWork(slot.at, offset) : slot.at
    const coords = at === null ? undefined : fullCoords(at, units)
    const reason = slot === null ? why.store : why[kind]
    const reasonId = slot === null ? whyIds.store : whyIds[kind]
    const previews = kind === 'position' && slot !== null && previewable
    // DF242: the point the Go reaches: the slot's X and Y at the Z the move ends at
    const hover = (on: boolean) => {
      if (!previews) return
      const s = store.getState()
      s.setHoverTarget(
        on ? slotHoverTarget(s.status, slot.at, clearanceOf(doc, s), workZStale(s)) : undefined,
      )
    }
    const items = [
      {
        label: m.set,
        description: m.setHint(kind),
        disabledReason: why.store ?? undefined,
        onSelect: () => storeNow(kind, i),
      },
      {
        label: m.clear,
        disabledReason: slot === null ? m.clearEmptyHint : undefined,
        onSelect: () => save(kind, i, null),
      },
    ]
    return (
      <li key={i}>
        <ContextMenu label={m.slotName(kind, n)} items={items}>
          <span className={styles['quickSlotWrap']}>
            <Tooltip
              content={m.slotName(kind, n)}
              line={
                reason ??
                (coords === undefined
                  ? runMessages.controlTips.slotEmpty(kind)
                  : runMessages.controlTips.slot(kind, coords, unit, inFrame))
              }
            >
              <button
                type="button"
                className={styles['quickSlot']}
                data-quick-slot={kind}
                data-empty={slot === null ? '' : undefined}
                aria-label={m.label(kind, n, coords, inFrame)}
                aria-disabled={reason === null ? undefined : true}
                {...(reason === null ? {} : { 'aria-describedby': reasonId })}
                aria-keyshortcuts="Shift+F10"
                onClick={(e) => {
                  if (reason !== null) return
                  hover(false)
                  if (slot === null) return storeNow(kind, i)
                  if (kind === 'zero') return setConfirm({ n, at: slot.at })
                  store.getState().openGoTo({
                    frame: 'work',
                    axis: 'x',
                    xy: [slot.at[0], slot.at[1]],
                    opener: e.currentTarget,
                  })
                }}
                onKeyDown={(e) => {
                  if (!isContextMenuKey(e)) return
                  e.preventDefault()
                  openContextMenu(e.currentTarget)
                }}
                onPointerEnter={() => hover(true)}
                onPointerLeave={() => hover(false)}
                onFocus={() => hover(true)}
                onBlur={() => hover(false)}
              >
                {/* the text ellipsizes in its own box, so the button can carry its 44 px hit area
                    (DF383) */}
                <span className={styles['quickSlotText']}>
                  {at === null ? m.empty : shortLabel(at, units)}
                </span>
              </button>
            </Tooltip>
          </span>
        </ContextMenu>
      </li>
    )
  }

  const g54 = status.workZero
  return (
    <div role="group" className={styles['quickSlots']} aria-labelledby={titleId}>
      <div className={styles['quickSlotsHead']}>
        <span id={titleId} className={styles['quickSlotsTitle']}>
          {m.title}
        </span>
        <SegmentedControl
          label={m.frame}
          size="sm"
          options={[
            { value: 'machine', label: m.frames.machine },
            {
              value: 'work',
              label: m.frames.work,
              disabled: workWhy !== null,
              ...(workWhy === null ? {} : { describedBy: whyIds.work }),
            },
          ]}
          value={frame}
          onValueChange={(v) => update({ quickSlotFrame: v })}
        />
        {workWhy === null ? null : (
          <span id={whyIds.work} className={styles['srOnly']}>
            {workWhy}
          </span>
        )}
      </div>
      {KINDS.map((kind) => (
        <div key={kind} className={styles['quickSlotRow']}>
          <span className={styles['quickSlotCaption']} aria-hidden="true">
            {m.rows[kind]}
          </span>
          <ul aria-label={m.rowNames[kind]}>
            {slotRow(record, kind).map((slot, i) => slotButton(kind, slot, i))}
          </ul>
        </div>
      ))}
      {(['store', 'zero', 'position'] as const).map((k) =>
        why[k] === null ? null : (
          <span key={k} id={whyIds[k]} className={styles['srOnly']}>
            {why[k]}
          </span>
        ),
      )}
      <ConfirmDialog
        open={confirm !== undefined}
        onOpenChange={(open) => {
          if (!open) setConfirm(undefined)
        }}
        destructive={false}
        title={confirm === undefined ? '' : m.confirmTitle(confirm.n)}
        description={
          confirm === undefined
            ? ''
            : m.confirmDescription(fullCoords(g54, units), fullCoords(confirm.at, units), unit)
        }
        confirmLabel={m.confirm}
        onConfirm={() => {
          if (confirm !== undefined) void store.getState().restoreWorkZero(confirm.at)
        }}
      />
    </div>
  )
}
