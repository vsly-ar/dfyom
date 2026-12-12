// The Design navigator's multi-selection (hardening DF135): the current selection of top-level
// rows, its bulk actions – Make Clones… of the rows as one group source (Clones v2, DF40), Mark N as already cut / not cut, Disable / Enable N (each one
// `design.part.update` with the new list), Remove N items (one compound gesture, later rows
// first; a refusal cancels it, nothing is removed; a refused mark or switch is said too) – for the row menu and the inspector, which
// shows "N items selected", the names and the same actions as buttons. Each action is one undo
// step. Doc: docs/conventions/ui.md#multi-select-in-the-design-navigator-df135
import { useId, useState } from 'react'
import { isDisabled } from '../../../../core/design/disabled'
import { surfaceOfReference } from '../../../../core/design/surfaces'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { ERROR_CODES } from '../../../../shared/errors/codes'
import { chamferMessages } from '../../messages/chamfer'
import { designMessages } from '../../messages/design'
import { designTip } from '../../messages/design-help'
import { useCancelGesture } from '../../shell/hooks'
import { useUi } from '../../shell/ShellContext'
import type { DesignMulti } from '../../state/ui-store'
import {
  Button,
  Icon,
  Info,
  LabelInfo,
  newGestureId,
  PanelHeader,
  StatusChip,
  type MenuEntry,
  type MenuItem,
  type MenuSub,
} from '../../ui'
import styles from './Design.module.css'
import { DRAFT_STARTS, draftState, ROW_ICON, type DraftStart } from './clones-view'
import { useLeaveClonesDraft } from './ClonesInspector'
import { clonesGroupSource, featureRemoveBlocked, operationUnits } from './feature-view'
import { listRefusal } from './list-refusal'
import { disabledOf, itemName, surfaceLabel, type DesignPart } from './model'
import { bulkPlan, inOrder } from './multi-select'
import { useCommand } from './useDesign'

const m = designMessages
const t = m.navigator.multi

/** The top-level row ids of the part, in design order (what can be selected together). */
export function topLevelIds(part: Pick<DesignPart, 'dto'>): string[] {
  return operationUnits(part as DesignPart).map((u) => u.id)
}

/**
 * The window's multi-selection on this part: two or more of its top-level rows (ids that left the
 * part dropped), or null.
 */
export function useDesignMulti(part: DesignPart | undefined): DesignMulti | null {
  const multi = useUi((s) => s.designMulti)
  if (multi === null || part === undefined) return null
  const ids = inOrder(topLevelIds(part), multi.ids)
  if (ids.length < 2) return null
  return ids.length === multi.ids.length ? multi : { ids, anchor: multi.anchor }
}

/** Why a bulk removal was refused, naming the item outside the selection that needs it. */
export function removeRefusal(part: Pick<DesignPart, 'dto'>, error: AppErrorData): string {
  const issue = error.issues?.[0]
  const user = String(issue?.params?.['operationId'] ?? '')
  const reference = String(issue?.params?.['reference'] ?? '')
  if (error.code === 'design.referenced' && user.length > 0 && reference.length > 0) {
    const edge = part.dto.operations.some((o) => o.id === reference)
    const used = edge
      ? itemName(part.dto, reference)
      : surfaceLabel(part.dto, surfaceOfReference(reference))
    return t.refused(t.usedBy(itemName(part.dto, user), used))
  }
  return t.refused(ERROR_CODES[error.code]?.userMessage ?? error.message)
}

/**
 * The bulk actions on `ids` (top-level rows in design order), as menu entries: the marks, the
 * switches, a separator and Remove. `onRefused` gets a refused removal's, mark's or switch's reason.
 */
export function useBulkActions(
  part: DesignPart,
  ids: readonly string[],
  onRefused: (why: string) => void,
): BulkActions {
  const call = useCommand()
  const cancelGesture = useCancelGesture()
  const select = useUi((s) => s.select)
  const setRemovedToast = useUi((s) => s.setRemovedToast)
  const setClonesDraft = useUi((s) => s.setClonesDraft)
  const setClonesRow = useUi((s) => s.setClonesRow)
  const leaveDraft = useLeaveClonesDraft()
  const partId = part.dto.id
  const plan = bulkPlan(ids, part.dto.alreadyCut ?? [], part.dto.disabled ?? [], disabledOf(part))
  // one design.part.update with the new list; a refusal is said, never dropped (DF236 follow-up)
  const update = (key: 'alreadyCut' | 'disabled', list: readonly string[]) =>
    void call('design.part.update', { partId, [key]: list }).then((r) => {
      if (!r.ok) onRefused(listRefusal(part.dto, r.error, key))
    })

  const remove = async () => {
    const gesture = newGestureId()
    const isFeature = featureIds(part)
    let done = 0
    // EBQ4: edge break targets that went with the removed rows, said in the toast (EB2)
    const dropped: { featureId: string; message: string }[] = []
    for (const id of plan.removeOrder) {
      const r = isFeature.has(id)
        ? await call('design.feature.remove', { partId, featureId: id }, { gesture })
        : await call('design.operation.remove', { partId, operationId: id }, { gesture })
      if (!r.ok) {
        // nothing removed: the steps so far are one entry, reverted and discarded
        if (done > 0) await cancelGesture(gesture)
        onRefused(removeRefusal(part, r.error))
        return false
      }
      done += 1
      dropped.push(...((r.value as { dropped?: typeof dropped } | undefined)?.dropped ?? []))
    }
    select('design', null)
    setRemovedToast(
      chamferMessages.edgeBreak.removedWithDropped(
        t.removed(ids.length),
        dropped.filter((d) => !ids.includes(d.featureId)).map((d) => d.message),
      ),
    )
    return true
  }

  const items: MenuItem[] = []
  // Clones v2 (DF40): Make Clones… of the selection as one group source, the draft in the
  // inspector (nothing written until "Make clones"); offered while every row can be a source.
  // The inspector's button opens it without rows (DF240 CU3); QoL Q4: the row menu's Make
  // Clones ▸ starts it with the chosen rows, as a single row's menu does
  const off = disabledOf(part)
  const clones = ids.some((id) => isDisabled(off, id)) ? undefined : clonesGroupSource(part, ids)
  const openDraft = (start?: DraftStart) => {
    if (clones?.ok !== true) return
    leaveDraft()
    setClonesDraft(draftState(part, clones, ids[0]!, start, ids))
    setClonesRow(start === undefined ? null : { owner: 'draft', row: 0 })
  }
  let clonesSub: MenuSub | undefined
  if (clones?.ok === true) {
    items.push({
      label: m.features.makeClones,
      icon: <Icon name="clones" />,
      onSelect: () => openDraft(),
    })
    clonesSub = {
      label: m.features.makeClonesSub,
      icon: <Icon name="clones" />,
      sub: DRAFT_STARTS.map((start) => ({
        label: m.features.clonesStart[start],
        icon: <Icon name={ROW_ICON[start === 'corners' ? 'mirror' : start]} />,
        onSelect: () => openDraft(start),
      })),
    }
  }
  if (plan.markCut !== undefined) {
    const { list, count } = plan.markCut
    items.push({
      label: t.markCut(count),
      icon: <Icon name="success" />,
      onSelect: () => update('alreadyCut', list),
    })
  }
  if (plan.unmarkCut !== undefined) {
    const { list, count } = plan.unmarkCut
    items.push({
      label: t.unmarkCut(count),
      icon: <Icon name="undo" />,
      onSelect: () => update('alreadyCut', list),
    })
  }
  if (plan.disable !== undefined) {
    const { list, count } = plan.disable
    items.push({
      label: t.disable(count),
      icon: <Icon name="eye-off" />,
      onSelect: () => update('disabled', list),
    })
  }
  if (plan.enable !== undefined) {
    const { list, count } = plan.enable
    items.push({
      label: t.enable(count),
      icon: <Icon name="eye" />,
      onSelect: () => update('disabled', list),
    })
  }
  const isFeature = featureIds(part)
  const blocked = ids
    .map((id) => (isFeature.has(id) ? featureRemoveBlocked(part, id) : undefined))
    .find((x) => x !== undefined)
  const removeItem: MenuItem = {
    label: t.remove(ids.length),
    icon: <Icon name="delete" />,
    danger: true,
    disabledReason: blocked,
    onSelect: () => void remove(),
  }
  return {
    entries: [
      ...(clonesSub === undefined ? items : [clonesSub, ...items.slice(1)]),
      'separator',
      removeItem,
    ],
    items: [...items, removeItem],
    remove: async () => (blocked === undefined ? remove() : false),
  }
}

export interface BulkActions {
  /** The row menu's entries. */
  readonly entries: MenuEntry[]
  /** The same actions without the separator (the inspector's buttons). */
  readonly items: MenuItem[]
  /**
   * Remove N items (Delete on a selected row); nothing while a feature among them is blocked.
   * True once they are removed.
   */
  remove(): Promise<boolean>
}

const featureIds = (part: DesignPart): Set<string> =>
  new Set((part.dto.features ?? []).map((f) => f.id))

/**
 * The inspector of a multi-selection: "N items selected", the names in design order (with their
 * Cut / Off markers as words) and the bulk actions as buttons.
 */
export function MultiInspector({
  part,
  multi,
}: {
  part: DesignPart
  multi: DesignMulti
}): React.JSX.Element {
  const [refusal, setRefusal] = useState<string | undefined>(undefined)
  const { items } = useBulkActions(part, multi.ids, setRefusal)
  const off = disabledOf(part)
  const cut = new Set(part.dto.alreadyCut ?? [])
  const reasonBase = useId()
  return (
    <div className={styles['inspector']}>
      <PanelHeader title={t.selected(multi.ids.length)} />
      <div className={styles['fields']}>
        <ul className={styles['multiNames']} aria-label={t.names}>
          {multi.ids.map((id) => (
            <li key={id}>
              <span className={styles['opName']}>{itemName(part.dto, id)}</span>
              {cut.has(id) ? <span className={styles['multiTag']}>{m.navigator.cut}</span> : null}
              {off.roots.has(id) || off.dependants.has(id) ? (
                <span className={styles['multiTag']}>{m.navigator.off}</span>
              ) : null}
            </li>
          ))}
        </ul>
        <div className={styles['addRow']}>
          {items.map((e) => (
            <Button
              key={e.label}
              size="sm"
              variant={e.danger === true ? 'danger' : 'default'}
              icon={e.icon}
              disabled={e.disabledReason !== undefined}
              {...(e.disabledReason !== undefined
                ? { 'aria-describedby': `${reasonBase}-${e.label}` }
                : {})}
              onClick={() => {
                setRefusal(undefined)
                e.onSelect()
              }}
            >
              {e.label}
            </Button>
          ))}
        </div>
        {/* RL10: a blocked action's reason is a chip, its sentence the (i) and the button's
            description; a refusal answers an action and keeps its sentence, like the navigator's */}
        {items.map((e) =>
          e.disabledReason !== undefined ? (
            <p key={e.label} className={styles['reasonLine']}>
              <StatusChip tone="warning">{t.inUse}</StatusChip>
              <Info label={t.aboutBlocked(e.label)} id={`${reasonBase}-${e.label}`} align="start">
                {designTip('multiSelect', e.disabledReason)}
              </Info>
            </p>
          ) : null,
        )}
        {refusal !== undefined ? (
          <p className={styles['note']} role="alert">
            {refusal}
          </p>
        ) : null}
        <LabelInfo
          className={styles['muted']}
          label={t.aboutKeys}
          info={designTip('multiSelect', t.hint)}
        >
          {t.keys}
        </LabelInfo>
      </div>
    </div>
  )
}
