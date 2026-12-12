// The design navigator's row menu (dogfood DF16): the actions on a row's item – Chamfer on a
// drilling, circle pocket or inside circle profile (its edge), Make Clones… on anything that can be
// a Clones source, Disable / Enable and Remove on top-level rows. On a pattern's pocket Chamfer
// turns the pattern's chamfer on (patterns P3). A row that is off (DF106) offers nothing that
// builds on it: no Chamfer, no Make Clones…. Mark as already cut / not cut on top-level rows
// (DF135, docs/modes/cut-state.md#marking); a refused mark or switch is said under the list (DF236
// follow-up). The same entries open by right-click, Shift+F10 / the
// Menu key and the row's actions (…) button; only applicable items are listed.
// Doc: docs/conventions/ui.md#feature-rows-and-add (Row menu), #clones,
// docs/modes/design.md#disabling-operations-and-features-df106
import { useCallback } from 'react'
import { isDisabled } from '../../../../core/design/disabled'
import { designMessages } from '../../messages/design'
import { useUi } from '../../shell/ShellContext'
import { Icon, newGestureId, type MenuEntry, type MenuItem } from '../../ui'
import { isChamferEdge, isWallEdge } from './chamfer-view'
import { clonesTakingIn, draftSource, draftSourceOptions, firstRowGap } from './clones-view'
import { useLeaveClonesDraft } from './ClonesInspector'
import { clonesSource } from './feature-view'
import { listRefusal } from './list-refusal'
import { disabledOf, type DesignPart } from './model'
import { useCommand } from './useDesign'
import { duplicateTarget, useDuplicate } from './useDuplicate'
import { shortcutLabel } from '../../shell/shortcuts'

const m = designMessages
const f = m.features

export interface RowRemove {
  readonly name: string
  onRemove(): void
  /** Why remove is refused (the item stays, `aria-disabled` with the reason). */
  readonly blocked?: string | undefined
}

/** The row menu's entries of row `id` (an operation or feature id); `remove` on top-level rows. */
export type RowActions = (id: string, remove?: RowRemove) => MenuEntry[]

/**
 * `onRefused` gets a refused mark's or switch's line (DF236 follow-up: never dropped; the navigator
 * shows it under the list, as a refused move).
 */
export function useRowActions(part: DesignPart, onRefused?: (why: string) => void): RowActions {
  const call = useCommand()
  const select = useUi((s) => s.select)
  const setClonesDraft = useUi((s) => s.setClonesDraft)
  const setClonesRow = useUi((s) => s.setClonesRow)
  const leaveDraft = useLeaveClonesDraft()
  const duplicate = useDuplicate(part, onRefused)
  const partId = part.dto.id

  // Chamfer: `design.chamfer.add` with the core defaults (width 0.5 mm / 1/64″, 90°) on this edge,
  // then its inspector. DF603: on the edge of a Clones' source the chamfer joins that source in
  // the same compound gesture (one undo step, U4), so every clone has it
  const chamfer = useCallback(
    async (edgeOf: string) => {
      // DF147 SL4: a through Line's chamfer keeps the left side until the user picks
      const line = part.dto.operations.find((o) => o.id === edgeOf)
      const gesture = { gesture: newGestureId() }
      const r = await call(
        'design.chamfer.add',
        {
          partId,
          edgeOf,
          ...(line !== undefined && isWallEdge(line) ? { edgeSide: 'left' } : {}),
        },
        gesture,
      )
      if (!r.ok) return
      const id = (r.value as { operationId: string }).operationId
      const clones = clonesTakingIn(part, edgeOf, id)
      if (clones !== undefined)
        await call(
          'design.clones.update',
          { partId, featureId: clones.featureId, source: clones.source },
          gesture,
        )
      select('design', id)
    },
    [call, part, partId, select],
  )

  // patterns P3: on a pattern's pocket, Chamfer turns the pattern's own chamfer on (the owned
  // chamfer round every cell), then selects the pattern
  const patternChamfer = useCallback(
    async (featureId: string, on: boolean) => {
      const r = on
        ? { ok: true }
        : await call('design.pattern.update', { partId, featureId, chamfer: {} })
      if (r.ok) select('design', featureId)
    },
    [call, partId, select],
  )

  // DF106: one design.part.update with the new list (one undo step); DF135: the already-cut list,
  // the same way (cut-state.md#marking). A refusal is said, never dropped (DF236 follow-up)
  const setList = useCallback(
    (key: 'disabled' | 'alreadyCut', list: readonly string[]) =>
      void call('design.part.update', { partId, [key]: list }).then((r) => {
        if (!r.ok) onRefused?.(listRefusal(part.dto, r.error, key))
      }),
    [call, onRefused, part.dto, partId],
  )
  const setDisabled = useCallback((list: readonly string[]) => setList('disabled', list), [setList])
  const setCut = useCallback((list: readonly string[]) => setList('alreadyCut', list), [setList])

  return (id, remove) => {
    const items: MenuItem[] = []
    const off = disabledOf(part)
    const toggle =
      remove === undefined
        ? []
        : disableItems(part.dto.disabled ?? [], id, off.roots.has(id), setDisabled)
    if (isDisabled(off, id)) {
      if (remove === undefined) return []
      return [...toggle, 'separator', removeItem(remove)]
    }
    const cut = remove === undefined ? [] : [cutItem(part.dto.alreadyCut ?? [], id, setCut)]
    const op = part.dto.operations.find((o) => o.id === id)
    const pattern =
      op?.featureRole === 'pocket'
        ? part.dto.features?.find((x) => x.id === op.featureId && x.kind === 'pattern')
        : undefined
    if (op !== undefined && pattern !== undefined)
      items.push({
        label: f.chamfer,
        icon: <Icon name="chamfer" />,
        onSelect: () => void patternChamfer(pattern.id, pattern['chamfer'] !== undefined),
      })
    else if (op !== undefined && isChamferEdge(op))
      items.push({
        label: f.chamfer,
        icon: <Icon name="chamfer" />,
        onSelect: () => void chamfer(op.id),
      })
    // QoL DF365: an independent copy beside it, selected (Cmd/Ctrl+D on the selection too)
    const copyOf = duplicateTarget(part, id)
    if (copyOf !== undefined)
      items.push({
        label: f.duplicateRow,
        icon: <Icon name="copy" />,
        shortcut: shortcutLabel('D'),
        onSelect: () => void duplicate(copyOf),
      })
    // Make Clones… opens the draft in the inspector for this row (ui.md § Clones): no rows at
    // first, nothing written until "Make clones" or leaving it (DF240 CU3); a first row puts one
    // clone beside the source, a tool diameter apart. An open draft is left (made) first.
    const choice = clonesSource(part, id)
    if (choice.ok)
      items.push({
        label: f.makeClones,
        icon: <Icon name="clones" />,
        onSelect: () => {
          leaveDraft()
          const options = draftSourceOptions(part, choice)
          const feature = 'featureId' in choice.source
          const gap = firstRowGap(part, draftSource(options, new Set(), feature))
          select('design', id)
          setClonesDraft({
            partId,
            openedFor: id,
            options,
            feature,
            unchecked: new Set(),
            rows: [],
            preview: null,
            firstStep: choice.width + gap,
          })
          setClonesRow(null)
        },
      })
    if (remove === undefined) return items
    return [...items, ...cut, ...toggle, 'separator', removeItem(remove)]
  }
}

/** Mark as already cut / Mark as not cut of a top-level row (DF135, cut-state.md#marking). */
function cutItem(
  list: readonly string[],
  id: string,
  set: (list: readonly string[]) => void,
): MenuItem {
  return list.includes(id)
    ? {
        label: m.navigator.unmarkCut,
        icon: <Icon name="undo" />,
        onSelect: () => set(list.filter((x) => x !== id)),
      }
    : {
        label: m.navigator.markCut,
        icon: <Icon name="success" />,
        onSelect: () => set([...list, id]),
      }
}

function removeItem(remove: RowRemove): MenuItem {
  return {
    label: m.navigator.removeItem,
    icon: <Icon name="delete" />,
    danger: true,
    onSelect: remove.onRemove,
    disabledReason: remove.blocked,
  }
}

/**
 * Disable, or Enable on a row switched off itself (DF106). A row off only as a dependant may be
 * switched off itself too (it then stays off when what it builds on is enabled).
 */
function disableItems(
  list: readonly string[],
  id: string,
  root: boolean,
  set: (list: readonly string[]) => void,
): MenuItem[] {
  if (root)
    return [
      {
        label: m.navigator.enableItem,
        icon: <Icon name="eye" />,
        onSelect: () => set(list.filter((x) => x !== id)),
      },
    ]
  return [
    {
      label: m.navigator.disableItem,
      icon: <Icon name="eye-off" />,
      onSelect: () => set([...list, id]),
    },
  ]
}
