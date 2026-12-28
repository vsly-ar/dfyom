// Design navigator (task 3.6; laid out by D45, DF15): a one-line read-out of the part (selects it)
// and its stock (opens the Stock dialog) first, then the "Operations" header and the operation list
// in design order – Add (what needs no target, DF16: Facing, Pocket, Profile, Drilling, Bolt hole,
// each with a one-line tooltip, DF17/DF18; Chamfer and Make Clones… are in the row menu), select
// (the viewport and inspector follow), move by drag and Alt+↑/↓, remove with an undo toast
// instead of a confirmation; tools re-chosen because of the library get a toast too (X2 F6). Rows carry warning badges and the error marker of a failed
// evaluation; an "Imports" group lists the linked files (IM5, ImportsGroup). Without a part an empty state opens the Stock dialog. Stock setup, shapes and
// reference models are in the part-setup dialogs (PartSetupDialogs.tsx, D45). The part menu after the
// name switches, adds and removes parts (split parts S0); it and the part row's context menu
// also hold Clear cut marks (DF135 Q199: a new blank, docs/modes/cut-state.md#a-new-blank-q199).
// Doc: docs/conventions/ui.md#design-sidebar-and-setup-dialogs-v04-d45, #panels-and-inspectors,
// #confirmations, #undo-and-redo, #part-menu-split-parts-s0; docs/modes/design.md#ordering-and-composition
import { useEffect, useRef, useState } from 'react'
import { planPartIds } from '../../../../core/plan/plan-parts'
import { designMessages } from '../../messages/design'
import { importMessages } from '../../messages/import'
import { shortcutLabel } from '../../shell/shortcuts'
import { undoEdit } from '../../shell/hooks'
import { usePending, useShell, useUi } from '../../shell/ShellContext'
import { ROW_ID_ATTR, useAddFocus } from './focus-new-item'
import {
  Button,
  ConfirmDialog,
  ContextMenu,
  EmptyState,
  Icon,
  StatusChip,
  IconButton,
  isContextMenuKey,
  LabelInfo,
  Menu,
  openContextMenu,
  PanelHeader,
  Toast,
  ToastRegion,
  Tooltip,
  type MenuEntry,
} from '../../ui'
import { infoMessages } from '../../messages/info'
import { designTip } from '../../messages/design-help'
import { TooltipSlot } from '../../ui/Tooltip/TooltipSlot'
import styles from './Design.module.css'
import { failingOperation, type DesignPart } from './model'
import { useAddOperation } from './useAddOperation'
import { duplicateTarget, rowName, useDuplicate } from './useDuplicate'
import { ADD_KEY_SHORTCUTS } from '../../shell/shortcuts'
import { useRequestedMenu } from '../../shell/useRequestedMenu'
import {
  addItemDescription,
  addItemLabel,
  addItemsFor,
  partRefusal,
  planeRefusal,
  runAddItem,
} from './add-items'
import { PlanesGroup } from './PlanesGroup'
import { VariablesGroup } from './VariablesGroup'
import { OperationList } from './OperationList'
import { ImportsGroup } from './ImportsGroup'
import { operationUnits } from './feature-view'
import { stockReadout } from './PartSetupDialogs'
import { partMenuGroups, piecesOf } from './split-view'
import { useSplitEntry } from './SplitSection'
import { useCommand, useDesignEvaluation, useDesignSelection, useDesignWarnings } from './useDesign'

export { operationIcon } from './OperationList'

const m = designMessages
const f = m.features
export function DesignNavigator({ part }: { part: DesignPart | undefined }): React.JSX.Element {
  if (part === undefined) return <NoPart />
  return <PartNavigator part={part} />
}

/** Without a part: the way to the Stock dialog (it opened by itself for a new project). */
function NoPart(): React.JSX.Element {
  const open = useUi((st) => st.setDesignDialog)
  const requestImport = useUi((st) => st.requestImport)
  return (
    <>
      <PanelHeader title={m.navigator.operations} />
      <div className={styles['emptyOps']}>
        <EmptyState
          icon={<Icon name="stock" />}
          title={m.setup.emptyTitle}
          description={m.setup.noPart}
          headingLevel={3}
          action={{
            label: m.setup.setUpStock,
            icon: <Icon name="stock" />,
            onClick: () => open('stock'),
          }}
          other={{
            label: importMessages.importShort,
            icon: <Icon name="import" />,
            onClick: () => requestImport({}),
          }}
        />
      </div>
    </>
  )
}

/**
 * Tools re-chosen because of the library (X2 F6, design-v0.2.md § Library changes and opening):
 * after such an Apply (any source) the undo toast names the operation, or counts them (the reason
 * is the tool field's (i), DF228 RL10). An Apply from before this navigator mounted is not announced again.
 */
function useRechosenToast(part: DesignPart, show: (message: string) => void): void {
  const { rechosen } = usePending()
  const shown = useRef(rechosen)
  useEffect(() => {
    if (rechosen === null || rechosen === shown.current) return
    shown.current = rechosen
    const [first] = rechosen.changes
    const op =
      rechosen.changes.length === 1 && first !== undefined && first.partId === part.dto.id
        ? part.dto.operations.find((o) => o.id === first.operationId)
        : undefined
    show(designMessages.tool.rechosen(op?.name, rechosen.changes.length))
  }, [rechosen, part, show])
}

/** DF1578: an Apply dropped settings a plan had on removed operations; Plan lists them. */
function useDroppedToast(show: (message: string, opts: { edit: true }) => void): void {
  const { dropped } = usePending()
  const shown = useRef(dropped.seq)
  useEffect(() => {
    if (dropped.seq === shown.current) return
    shown.current = dropped.seq
    if (dropped.seq === 0) return
    const [first] = dropped.last
    // its Undo goes through the Apply to the removal
    show(designMessages.tool.dropped(first?.operation ?? undefined, dropped.last.length), {
      edit: true,
    })
  }, [dropped, show])
}

/**
 * Clear cut marks (DF135 Q199, cut-state.md#a-new-blank-q199): one `design.part.update
 * { alreadyCut: [] }` (one undo step) with the undo toast; disabled with the reason while the part
 * has no marks.
 */
function useClearCutEntry(part: DesignPart): MenuEntry {
  const call = useCommand()
  const setRemovedToast = useUi((st) => st.setRemovedToast)
  const n = part.dto.alreadyCut?.length ?? 0
  return {
    label: m.parts.clearCut,
    description: m.parts.clearCutDescription,
    icon: <Icon name="undo" />,
    disabledReason: n === 0 ? m.parts.noCut : undefined,
    onSelect: () =>
      void call('design.part.update', { partId: part.dto.id, alreadyCut: [] }).then((r) => {
        if (r.ok) setRemovedToast(m.parts.cutCleared(n))
      }),
  }
}

/**
 * The part menu (split parts S0, ui.md § Part menu): the project's parts in document order, the
 * shown one checked (window state, ui-store `designPart`); New part… (the Stock dialog for
 * another part) and Remove <part> (`design.part.remove`: an undo toast, or a confirmation when
 * the part's plans go too; refused with the reason while one is in use). Pieces of a split (4a)
 * list indented under their source. PF5: the parts of a shared stock list under it ("On <stock>"),
 * and New part on this stock… puts a part on the shown part's stock.
 */
function PartMenu({ part }: { part: DesignPart }): React.JSX.Element {
  const call = useCommand()
  const setPart = useUi((st) => st.setDesignPart)
  const openDialog = useUi((st) => st.setDesignDialog)
  const setRemovedToast = useUi((st) => st.setRemovedToast)
  const [confirm, setConfirm] = useState(false)
  const pm = m.parts
  const parts = Object.values(part.doc.parts)
  // a source's plans and its pieces' go with it (split parts 4a)
  const gone = new Set([part.dto.id, ...piecesOf(part.doc, part.dto.id).map((p) => p.id)])
  const plans = Object.values(part.doc.plans).filter((p) =>
    planPartIds(p).some((id) => gone.has(id)),
  )
  const piece = part.dto.derivedFrom !== undefined
  const inUse = plans.find((p) => p.status === 'inUse')
  const splitEntry = useSplitEntry(part)
  const clearCut = useClearCutEntry(part)
  const remove = async () => {
    const r = await call('design.part.remove', {
      partId: part.dto.id,
      ...(plans.length > 0 ? { confirm: true } : {}),
    })
    if (!r.ok) return
    setPart(null)
    setRemovedToast(m.navigator.removed(part.dto.name))
  }
  const split = piece || part.dto.split !== undefined
  // the group labels are unique (Menu keys its groups by label): a second stock of the same name
  // is numbered
  const seen = new Map<string, number>()
  const label = (stock: string | undefined) => {
    const base = stock === undefined ? pm.group : pm.sharedGroup(stock)
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    return n === 1 ? base : `${base} (${n})`
  }
  const items: MenuEntry[] = [
    // pieces of a split indented under their source (split parts 4a); PF5: one group per stock
    ...partMenuGroups(part.doc).map((g): MenuEntry => ({
      group: label(g.stock),
      items: g.parts.map(({ part: p, inset }) => ({
        id: p.id,
        label: p.name,
        inset,
        checked: p.id === part.dto.id,
        onSelect: () => setPart(p.id),
      })),
    })),
    'separator',
    { label: pm.newPart, icon: <Icon name="add" />, onSelect: () => openDialog('newPart') },
    {
      label: pm.newOnStock,
      icon: <Icon name="stock" />,
      disabledReason: split ? pm.splitStock : undefined,
      onSelect: () => openDialog('newPartOnStock'),
    },
    // Split part… / Edit the split (split parts 4a polish; also the part row's context menu)
    splitEntry,
    clearCut,
    {
      label: pm.remove(part.dto.name),
      icon: <Icon name="delete" />,
      danger: true,
      disabledReason: piece
        ? m.split.readOnly(part.doc.parts[part.dto.derivedFrom!.partId]?.name ?? '')
        : inUse === undefined
          ? undefined
          : pm.inUse(inUse.name),
      onSelect: () => (plans.length > 0 ? setConfirm(true) : void remove()),
    },
  ]
  return (
    <>
      <Menu label={pm.menu} items={items}>
        <IconButton
          label={parts.length > 1 ? `${pm.menu} (${pm.count(parts.length)})` : pm.menu}
          icon={<Icon name="chevron-down" />}
          className={styles['partMenu']}
        />
      </Menu>
      <ConfirmDialog
        // DF674: it loses work: Cancel is focused first, no key confirms
        enterKey={false}
        open={confirm}
        onOpenChange={setConfirm}
        title={pm.confirmTitle(part.dto.name)}
        description={pm.confirmDescription(plans.length)}
        confirmLabel={pm.confirmAction}
        cancelLabel={m.setup.cancel}
        destructive
        onConfirm={() => void remove()}
      />
    </>
  )
}

function PartNavigator({ part }: { part: DesignPart }): React.JSX.Element {
  const { bridge, ui } = useShell()
  const [selected, select] = useDesignSelection()
  const { warnings } = useDesignWarnings(part)
  const evaluation = useDesignEvaluation(part)
  // the undo toast lives in the ui store: the inspector's segment table removes rows too
  const removed = useUi((st) => st.removedToast)
  const removedEdit = useUi((st) => st.removedToastEdit)
  const refusal = useUi((st) => st.removedToastRefusal)
  const setRemovedToast = useUi((st) => st.setRemovedToast)
  useRechosenToast(part, setRemovedToast)
  useDroppedToast(setRemovedToast)
  const ops = part.dto.operations
  const ids = ops.map((o) => o.id)
  const failedAt =
    evaluation?.status === 'failed' && evaluation.error !== undefined
      ? failingOperation(evaluation.error, ids)
      : undefined

  // Add puts operations on the selected face, if any (DF22; useAddOperation; DF4 facing depth
  // inside); the items come from add-items.ts, as the empty list's and the face's buttons (DF98)
  const adder = useAddOperation(part)
  // QoL DF368: Edit › Add… (Cmd/Ctrl+Shift+A) opens this menu; Edit › Duplicate (Cmd/Ctrl+D)
  // copies the selection (DF365); only while Design is the shown mode
  const [addOpen, setAddOpen] = useRequestedMenu('add', 'design')
  const duplicate = useDuplicate(part)
  const request = useUi((st) => st.actionRequest)
  const handled = useRef(request?.seq ?? 0)
  useEffect(() => {
    if (request === null || request.seq === handled.current) return
    handled.current = request.seq
    if (request.mode !== 'design' || request.action !== 'duplicate') return
    // a row the core does not copy (a facing, a pattern) is sent too: its refusal says why
    const target =
      duplicateTarget(part, selected) ??
      (rowName(part, selected) === undefined ? undefined : selected)
    if (target !== undefined && target !== null) void duplicate(target)
  }, [request, part, selected, duplicate])
  // DF594 (UX audit 3 L13): the new item's first inspector field takes the focus, not the trigger
  const {
    trigger: addTrigger,
    run: addAndFocus,
    onCloseAutoFocus: addMenuClosed,
  } = useAddFocus(
    (id: Parameters<typeof runAddItem>[1]) => runAddItem(adder, id),
    () => ui.getState().selection.design,
  )
  const addItems: MenuEntry[] = (['operations', 'features', 'planes'] as const).map((group) => ({
    group: f.groups[group],
    // named by the kind alone (DF17), described in a tooltip (DF18); SM-10e: with a plane
    // selected, what a plane does not take is disabled with the reason
    items: addItemsFor('menu')
      .filter((i) => i.group === group)
      .map((i) => ({
        label: addItemLabel(i.id, 'menu'),
        description: addItemDescription(i.id),
        icon: <Icon name={i.icon} />,
        // DF234 LZ7: laser work says so
        ...(i.laser === true
          ? { badge: <StatusChip tone="laser">{m.inspector.mark.laser}</StatusChip> }
          : {}),
        disabledReason: planeRefusal(i.id, adder.face) ?? partRefusal(i.id, part),
        onSelect: () => void addAndFocus(i.id, true),
      })),
  }))

  const readout = stockReadout(part)
  // a split piece (4a): read-only, named by its source
  const piece =
    part.dto.derivedFrom === undefined
      ? undefined
      : (part.doc.parts[part.dto.derivedFrom.partId]?.name ?? '')
  // the list's rows: plain operations and features (a hole's or a Clones' operations nest)
  const rows = operationUnits(part).length
  const openDialog = useUi((st) => st.setDesignDialog)
  const requestImport = useUi((st) => st.requestImport)
  const splitEntry = useSplitEntry(part)
  const clearCut = useClearCutEntry(part)

  return (
    <div className={styles['navigator']}>
      {/* the part row heads the sidebar, above Operations: it is not an operation (DF15) */}
      <section className={styles['partLine']} aria-label={m.inspector.part}>
        {/* right-click / Shift+F10: Split part… or Edit the split (split parts 4a polish), Clear
            cut marks (DF135 Q199) */}
        <ContextMenu label={m.parts.rowMenu(part.dto.name)} items={[splitEntry, clearCut]}>
          <TooltipSlot tip={part.dto.name} line={m.navigator.controlTips.partRow}>
            <button
              type="button"
              className={styles['partName']}
              aria-pressed={selected === null}
              aria-keyshortcuts="Shift+F10"
              onClick={() => {
                select(null)
                ui.getState().setDesignSide(null) // DF1200: the part as it is, top up
              }}
              onKeyDown={(e) => {
                // DF658 (QoL 2026-12-12 Q5): F6 lands here; ↓ (or Home) goes into the operations
                if (e.key === 'ArrowDown') {
                  const first = e.currentTarget
                    .closest('nav, [role="navigation"]')
                    ?.querySelector<HTMLElement>(`[${ROW_ID_ATTR}]`)
                  if (first == null) return
                  e.preventDefault()
                  return first.focus()
                }
                if (!isContextMenuKey(e)) return
                e.preventDefault()
                openContextMenu(e.currentTarget)
              }}
            >
              {part.dto.name}
            </button>
          </TooltipSlot>
        </ContextMenu>
        <PartMenu part={part} />
        {readout !== undefined ? (
          <TooltipSlot tip={readout} line={m.navigator.controlTips.stockReadout}>
            <button
              type="button"
              className={styles['stockReadout']}
              aria-haspopup="dialog"
              onClick={() => openDialog('stock')}
            >
              {readout}
            </button>
          </TooltipSlot>
        ) : null}
      </section>
      <PanelHeader
        title={m.navigator.operations}
        meta={
          ops.length > 0 ? (
            <Tooltip content={m.navigator.countTip(rows, ops.length)}>
              <span>{rows}</span>
            </Tooltip>
          ) : undefined
        }
        actions={
          piece === undefined ? (
            <Menu
              label={m.addMenu}
              items={addItems}
              open={addOpen}
              onOpenChange={setAddOpen}
              onCloseAutoFocus={addMenuClosed}
            >
              <IconButton
                ref={addTrigger}
                label={m.addMenu}
                icon={<Icon name="add" />}
                aria-keyshortcuts={ADD_KEY_SHORTCUTS}
              />
            </Menu>
          ) : undefined
        }
      />
      {piece !== undefined ? (
        <LabelInfo
          className={styles['note']}
          label={infoMessages.about(m.split.readOnlyShort)}
          info={designTip('split', m.split.readOnly(piece))}
        >
          {m.split.readOnlyShort}
        </LabelInfo>
      ) : null}
      {ops.length === 0 ? (
        <div className={styles['emptyOps']}>
          <EmptyState
            icon={<Icon name="facing" />}
            title={m.navigator.empty.title}
            description={m.navigator.empty.description}
            headingLevel={3}
          />
          <div className={styles['addRow']}>
            {addItemsFor('empty').map((i) => (
              <Button
                key={i.id}
                size="sm"
                icon={<Icon name={i.icon} />}
                onClick={() => void addAndFocus(i.id)}
              >
                {addItemLabel(i.id, 'empty')}
              </Button>
            ))}
            {/* v0.6 IM9: the way in for drawings and models, named where a new part starts */}
            <Button size="sm" icon={<Icon name="import" />} onClick={() => requestImport({})}>
              {importMessages.importButton}
            </Button>
          </div>
          <LabelInfo
            className={styles['note']}
            label={importMessages.hintAbout}
            info={designTip('import', importMessages.hint(shortcutLabel('I')))}
          >
            {importMessages.hintShort(shortcutLabel('I'))}
          </LabelInfo>
        </div>
      ) : (
        <OperationList
          part={part}
          warnings={warnings}
          failedAt={failedAt}
          selected={selected}
          select={select}
          onRemoved={setRemovedToast}
        />
      )}
      <PlanesGroup part={part} />
      {/* FR7: the project's variables, whichever part is shown */}
      <VariablesGroup doc={part.doc} table={part.variables} />
      {piece === undefined ? <ImportsGroup part={part} /> : null}
      <ToastRegion>
        {removed !== null ? (
          <Toast
            key={removed}
            open
            onOpenChange={(o) => {
              if (!o) setRemovedToast(null)
            }}
            message={removed}
            {...(refusal
              ? {}
              : {
                  action: {
                    label: m.navigator.undo,
                    altText: m.navigator.undoAlt,
                    onClick: () => {
                      void (removedEdit ? undoEdit(bridge) : bridge.call('history.undo', {}))
                      setRemovedToast(null)
                    },
                  },
                })}
          />
        ) : null}
      </ToastRegion>
    </div>
  )
}
