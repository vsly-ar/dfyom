// Setup panel (v0.2 task F6): the plan's setups in machining order, each row with its name, the
// direction (an icon of the stock with its up face shaded, plus the word), the WCS corner and the
// rotation; the plan operations nest under their setup (kind icon, name, tool, stale badge,
// toolpath state, error and warning counts). Setups move from their menu and with Alt+↑/↓
// (`plan.setup.move`) and merge from their menu with setups of the same direction
// (`plan.setup.merge`); plan operations move from their menu and with Alt+↑/↓ within their setup
// and across into a neighbouring setup of the same direction (`plan.operation.move`), and split
// off into a new setup or move to another setup of the same direction from their menu. Setups, and
// plan operations within their setup, also reorder by dragging their grip in the row's start gutter
// (hardening U3, `ui/Reorder`, as the design operation list); every move is announced. ↑/↓ move
// the focus over every row. Each row's actions are its context menu (DF67, as the design list's
// row menu: right-click, Shift+F10 / the Menu key), so rows have no action button and names,
// subtitles and status icons keep the row's width and never move; clicking an error or warning
// count selects the operation and focuses its inspector's Checks block. Selecting a setup opens
// it in the inspector; the selected setup (or the selected operation's) is the one previewed and
// exported.
// Doc: docs/conventions/ui.md#design-and-plan-controls-v02,
// docs/modes/plan-v0.2.md#merge-split-reorder, docs/conventions/ui.md#reordering-lists-d45
// DF893 PR4 (user TG #1055): the panel is the Operations tree: the plan's own row first (selected
// while nothing else is: a click on it, on the list's empty space or Esc shows the plan's
// settings), then the setups, each collapsible by its chevron (remembered per plan for this
// window) with its operations one indent step in on a guide line.
// Doc: docs/plans/proposal-plan-ui-revamp.md#navigator-pr4
import { machinedOperation } from '../../../../core/plan/passes/roughing'
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react'
import { DIRECTION_LABEL } from '../../../../core/geometry/face'
import { cutIds } from '../../../../core/plan/cut'
import { showItem, useShowInDesign, type Show } from '../design-plan-link'
import { markedPasses } from './cut-pass-menu'
import { edgeBreakGroup, groupInstances } from '../../../../core/plan/labels'
import type { PlanDTO, PlanOperationDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { formatHeight, planMessages } from '../../messages/plan'
import {
  ContextMenu,
  DragGrip,
  ErrorMessage,
  Icon,
  isContextMenuKey,
  isFocusVisible,
  openContextMenu,
  ReorderStatus,
  useChevronPress,
  useReorder,
  type MenuEntry,
  type IconName,
  type IconRotation,
  type Reorder,
  Tooltip,
  TruncatedText,
} from '../../ui'
import { useUi } from '../../shell/ShellContext'
import { partOperationIconProps } from '../design/operation-icon'
import { DirectionIcon } from './DirectionIcon'
import { angleText, hingeLabel, planeAngle } from '../design/plane-view'
import {
  allows,
  directionOfSetup,
  disableInPlanList,
  offItems,
  type OffItem,
  type RowStale,
  isError,
  isWarning,
  laserDrawn,
  operationStep,
  planLabel,
  planOperationName,
  planStockSize,
  roughingBefore,
  rowStale,
  sameDirectionSetups,
  setupZeroWords,
  type SetupAlignmentInfo,
  snapshotName,
  toolpathState,
} from './model'
import { findingCards } from './plan-warnings'
import { usePlanCommand, usePlanState, usePlanStore, type PlanData } from './plan-store'
import styles from './Plan.module.css'
import { findingsOf, useCurrentSetup, usePlanSelection } from './usePlan'

/** DF893 PR4: the setups shown collapsed, per plan, for this window (not saved). */
const collapsedSetups = new Map<string, ReadonlySet<string>>()

const m = planMessages

/**
 * A plan operation's row icon: its first design operation's, as the design navigator shows it
 * (DF44: a countersink or chamfer never reads as a facing, a counterbore never as a pocket), with
 * its turn (a bottom or side facing, DF99).
 */
export function planOperationIconProps(
  plan: PlanDTO,
  designOperationIds: readonly string[],
  aid?: { readonly kind: string } | undefined,
): { name: IconName; rotate: IconRotation } {
  // alignment aids (S13): a witness mark is a V-bit's, a registration hole a drill's
  if (aid !== undefined)
    return { name: aid.kind === 'witnessMark' ? 'chamfer-mill' : 'drill', rotate: 0 }
  const part = plan.design.part
  const op = part.operations.find((o) => o.id === designOperationIds[0])
  return op === undefined ? { name: 'facing', rotate: 0 } : partOperationIconProps(part, op)
}

/**
 * One line of a setup row: "Bottom · G54 back left · 0°" ("G54 X 40 mm Y 25 mm", "G54 on Hole 1"
 * when the zero moved, DF78); without the face when the name is the face.
 */
export function setupMeta(
  doc: ProjectDoc,
  plan: PlanDTO,
  setup: SetupDTO,
  info?: SetupAlignmentInfo,
): string {
  // SM-10e: a tilted setup reads its face, tilt and fixture ("Front · 15° · Top edge · Wedge", DF306)
  const plane =
    setup.plane === undefined
      ? undefined
      : plan.design.part.planes?.find((p) => p.id === setup.plane)
  if (plane !== undefined)
    return m.setup.tiltMeta(
      DIRECTION_LABEL[plane.face],
      angleText(planeAngle(plane)),
      hingeLabel(plane.face, plane.hinge),
      m.setup.fixtures[setup.fixture ?? 'wedge'],
    )
  const stock = planStockSize(doc, plan)
  return m.setup.rowMeta(
    DIRECTION_LABEL[directionOfSetup(setup)],
    stock === undefined
      ? undefined
      : m.setup.rowZero(
          setupZeroWords(setup, stock, info, (mm) => formatHeight(mm, doc.unitSystem)),
        ),
    setup.rotation ?? 0,
    setup.name,
  )
}

export function SetupList({
  doc,
  plan,
  data,
}: {
  doc: ProjectDoc
  plan: PlanDTO
  data: PlanData | undefined
}): React.JSX.Element {
  const command = usePlanCommand()
  /** Why the last move, split or merge was refused (`plan.order`, …). */
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const call = async (name: string, args: object) => {
    const r = await command(name, args)
    setError(r.ok ? undefined : r.error)
    return r
  }
  const [selected, select] = usePlanSelection()
  const rowSelection = useUi((s) => s.rowSelection)
  const current = useCurrentSetup(plan)
  const failures = usePlanState((s) => s.failures)
  const store = usePlanStore()
  // DF146: the instance row chosen last (highlighted in the viewport while its group is selected)
  const chosen = usePlanState((s) => s.instanceChosen)
  const rows = useRef(new Map<string, HTMLButtonElement>())
  const canMove = allows(plan, 'plan.operation.move')
  const inDesign = useShowInDesign(doc, plan)
  // DF135: operations already cut (marked in Design) are muted, with a check
  const cut = cutIds(plan)
  // DF1187: passes marked as cut in the plan: the row's Cut marker once all are, else their names
  const marked = markedPasses(plan)
  // rows with a menu are described by one hint (DF70, ui.md decision 27)
  const hintId = useId()
  const menuKeys = canMove
    ? { 'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown Shift+F10', 'aria-describedby': hintId }
    : { 'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown' }
  const several = plan.setups.length > 1
  // DF106: plan-only switches (draft and settled design); the design's own are read-only here
  const canDisable = canMove && allows(plan, 'plan.update')
  const off = offItems(doc, plan)
  /** One `plan.update { disabled }`, announced. */
  const setDisabled = async (disabled: readonly string[], said: string) => {
    const r = await call('plan.update', { planId: plan.id, disabled })
    if (r.ok) setAnnouncement(said)
  }
  /** DF146 G2: the group rows shown expanded (their instances), this window only. */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const chevron = useChevronPress()
  // the list left with a row hovered (another mode or plan): no pointer-leave comes
  useEffect(() => () => store.getState().hoverOperation(undefined), [store])
  const toggle = (id: string, open: boolean) => {
    // a closing group's rows leave without a pointer-leave or blur: its highlight goes with them
    if (!open) store.getState().hoverInstance(undefined)
    setExpanded((was) => {
      if (was.has(id) === open) return was
      const next = new Set(was)
      if (open) next.add(id)
      else next.delete(id)
      return next
    })
  }
  /** Every row in the order shown, for ↑/↓: an expanded group's instances after it. */
  const order = plan.setups.flatMap((s) => [
    s.id,
    ...s.operations.flatMap((o) => [
      o.id,
      ...(expanded.has(o.id) && o.designOperationIds.length > 1
        ? o.designOperationIds.map((d) => instanceKey(o.id, d))
        : []),
    ]),
  ])
  const focus = (id: string) => rows.current.get(id)?.focus()
  const [announcement, setAnnouncement] = useState('')
  // DF893 PR4: collapsed setups; the selected operation's setup always shows it
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => collapsedSetups.get(plan.id) ?? new Set(),
  )
  const [collapsedPlan, setCollapsedPlan] = useState(plan.id)
  if (collapsedPlan !== plan.id) {
    setCollapsedPlan(plan.id)
    setCollapsed(collapsedSetups.get(plan.id) ?? new Set())
  }
  const holdsSelection = (setup: SetupDTO) =>
    selected !== null && setup.operations.some((o) => o.id === selected)
  const isCollapsed = (setup: SetupDTO) => collapsed.has(setup.id) && !holdsSelection(setup)
  const collapse = (setup: SetupDTO, shut: boolean) => {
    const next = new Set(collapsed)
    if (shut) next.add(setup.id)
    else next.delete(setup.id)
    collapsedSetups.set(plan.id, next)
    setCollapsed(next)
  }

  /** Setup `from` to index `to` (a drop or Alt+↑/↓): one `plan.setup.move`; false: refused. */
  const setupTo = async (from: number, to: number) => {
    const setup = plan.setups[from]
    if (setup === undefined || to < 0 || to >= plan.setups.length || to === from) return false
    const r = await call('plan.setup.move', { planId: plan.id, setupId: setup.id, toIndex: to })
    if (!r.ok) return false
    setAnnouncement(m.reorder.moved(setup.name, to + 1, plan.setups.length))
    focus(setup.id)
    return true
  }
  const setupReorder = useReorder({
    count: plan.setups.length,
    order: plan.setups.map((s) => s.id).join(' '),
    onMove: setupTo,
  })
  const { attachList: attachSetups } = setupReorder
  const moveSetup = async (setup: SetupDTO, by: -1 | 1) => {
    const from = plan.setups.findIndex((s) => s.id === setup.id)
    const to = from + by
    if (to < 0 || to >= plan.setups.length) return
    setupReorder.glide(from, to)
    if (!(await setupTo(from, to))) setupReorder.shake(from)
  }
  /** Plan operation `id` to index `toIndex` of its setup or of `toSetupId`; false: refused. */
  const operationTo = async (id: string, step: { toIndex: number; toSetupId?: string }) => {
    const r = await call('plan.operation.move', { planId: plan.id, planOperationId: id, ...step })
    if (!r.ok) return false
    const name = planOperationName(plan, planOperationOf(plan, id) ?? { designOperationIds: [] })
    const target = plan.setups.find((s) =>
      step.toSetupId === undefined
        ? s.operations.some((o) => o.id === id)
        : s.id === step.toSetupId,
    )
    const of = (target?.operations.length ?? 0) + (step.toSetupId === undefined ? 0 : 1)
    setAnnouncement(m.reorder.moved(name, step.toIndex + 1, of))
    focus(id)
    return true
  }
  const moveOperation = async (id: string, by: -1 | 1) => {
    const step = operationStep(plan, id, by)
    if (step === undefined) return
    await operationTo(id, step)
  }
  const onKey = (
    e: KeyboardEvent,
    id: string,
    move: (by: -1 | 1) => void,
    side?: (right: boolean) => void,
  ) => {
    // Shift+F10 / the Menu key: the row's menu, at the row (as the design list, DF16)
    if (isContextMenuKey(e)) {
      const el = e.currentTarget.closest('[data-row-menu]')
      if (el === null) return
      e.preventDefault()
      return openContextMenu(el)
    }
    // DF146 G2: right / left open and close a group row (as the design list's feature rows)
    if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.altKey && side !== undefined) {
      e.preventDefault()
      return side(e.key === 'ArrowRight')
    }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    const by = e.key === 'ArrowUp' ? -1 : 1
    if (e.altKey) {
      if (canMove) move(by)
      return
    }
    const next = order[order.indexOf(id) + by]
    if (next !== undefined) focus(next)
  }
  const ref = (id: string) => (el: HTMLButtonElement | null) => {
    if (el) rows.current.set(id, el)
    else rows.current.delete(id)
  }

  return (
    <>
      {/* DF893 PR4: the plan's own row; selected while nothing else is (its settings show) */}
      <div
        className={`${styles['op']} ${styles['planRootRow']}`}
        data-selected={selected === null ? '' : undefined}
      >
        <button
          type="button"
          className={`${styles['opSelect']} ${styles['setupSelect']}`}
          aria-pressed={selected === null}
          onClick={() => select(null)}
        >
          <Icon name="plan" className={styles['dirIcon']} />
          <span className={styles['opText']}>
            <TruncatedText className={styles['setupName']}>{planLabel(doc, plan)}</TruncatedText>
            <span className={styles['opMeta']}>
              <TruncatedText className={styles['opTool']}>
                {m.setup.planMeta(
                  plan.setups.length,
                  plan.setups.reduce((n, s) => n + s.operations.length, 0),
                )}
              </TruncatedText>
            </span>
          </span>
        </button>
      </div>
      <ol
        ref={attachSetups}
        className={`${styles['setups']} ${canMove ? styles['gripped'] : ''} ${setupReorder.listClass}`}
        aria-label={m.setup.listLabel}
        {...setupReorder.listProps}
        // DF893 PR4: a click on the list's empty space selects nothing (the plan's settings)
        onClick={(e) => {
          if (e.target === e.currentTarget) select(null)
        }}
      >
        {plan.setups.map((setup, si) => {
          const name = setup.name
          const merges = sameDirectionSetups(plan, setup)
          const isCurrent = several && setup.id === current.id
          const shut = several && isCollapsed(setup)
          const opsId = `${hintId}-ops-${setup.id}`
          const meta = setupMeta(
            doc,
            plan,
            setup,
            data?.alignment.find((a) => a.setupId === setup.id),
          )
          return (
            <li
              key={setup.id}
              {...setupReorder.itemProps(si)}
              className={styles['setupItem']}
              data-tile={setup.tile === undefined ? undefined : ''}
              data-tilted={setup.plane === undefined ? undefined : ''}
            >
              <RowMenu
                enabled={canMove}
                label={m.setup.actions(name)}
                onClose={() => focus(setup.id)}
                items={[
                  ...(several
                    ? ([
                        {
                          label: m.setup.moveUpItem,
                          icon: <Icon name="arrow-up" />,
                          shortcut: 'Alt+↑',
                          disabled: si === 0,
                          onSelect: () => void moveSetup(setup, -1),
                        },
                        {
                          label: m.setup.moveDownItem,
                          icon: <Icon name="arrow-down" />,
                          shortcut: 'Alt+↓',
                          disabled: si === plan.setups.length - 1,
                          onSelect: () => void moveSetup(setup, 1),
                        },
                        'separator',
                      ] satisfies MenuEntry[])
                    : []),
                  ...(merges.length === 0
                    ? [{ label: m.setup.noMerge, disabled: true, onSelect: () => {} }]
                    : merges.map((other) => ({
                        label: m.setup.merge(other.name),
                        icon: <Icon name="merge" />,
                        onSelect: () =>
                          void call('plan.setup.merge', {
                            planId: plan.id,
                            setupIds: [setup.id, other.id],
                          }),
                      }))),
                ]}
              >
                <div
                  className={`${styles['op']} ${styles['setupRow']}`}
                  data-row-menu={canMove ? '' : undefined}
                  data-selected={selected === setup.id ? '' : undefined}
                  data-current={isCurrent ? '' : undefined}
                >
                  {canMove && several ? <RowGrip grip={setupReorder.gripProps(si)} /> : null}
                  <button
                    type="button"
                    ref={ref(setup.id)}
                    className={`${styles['opSelect']} ${styles['setupSelect']} ${styles['planRow']}`}
                    aria-pressed={selected === setup.id}
                    {...(several ? { 'aria-expanded': !shut, 'aria-controls': opsId } : {})}
                    {...menuKeys}
                    onPointerDown={(e) => chevron.down(e, setup.id)}
                    onClick={(e) => {
                      // DF999: a press begun on the chevron toggles, wherever it ends
                      if (several && chevron.fromChevron(e, setup.id)) collapse(setup, !shut)
                      else select(selected === setup.id ? null : setup.id)
                    }}
                    onKeyDown={(e) =>
                      onKey(
                        e,
                        setup.id,
                        (by) => void moveSetup(setup, by),
                        several ? (right) => collapse(setup, !right) : undefined,
                      )
                    }
                  >
                    {several ? (
                      <Tooltip content={shut ? m.setup.expand(name) : m.setup.collapse(name)}>
                        <span
                          className={styles['chevron']}
                          data-chevron=""
                          data-open={!shut || undefined}
                          // part of the row's toggle (pointer, the row's click); ← / → by key
                        >
                          <Icon name="chevron-down" />
                        </span>
                      </Tooltip>
                    ) : null}
                    <DirectionIcon
                      direction={directionOfSetup(setup)}
                      className={styles['dirIcon']}
                    />
                    <span className={styles['opText']}>
                      <TruncatedText className={styles['setupName']}>
                        {several ? `${si + 1}. ${name}` : name}
                      </TruncatedText>
                      <span className={styles['opMeta']}>
                        {setup.tile === undefined ? null : (
                          <span className={styles['tileChip']} data-tile-badge="">
                            {m.tiling.badge(setup.tile.index + 1, setup.tile.count)}
                          </span>
                        )}
                        <TruncatedText className={styles['opTool']}>
                          {shut ? `${meta} · ${m.setup.hidden(setup.operations.length)}` : meta}
                        </TruncatedText>
                      </span>
                    </span>
                    {isCurrent ? <span className={styles['srOnly']}>{m.setup.shown}</span> : null}
                  </button>
                </div>
              </RowMenu>
              <SetupOperations
                id={opsId}
                shut={shut}
                label={several ? m.operations.setupListLabel(name) : m.operations.listLabel}
                setup={setup}
                canMove={canMove}
                onMove={(id, to) => operationTo(id, { toIndex: to })}
              >
                {(op, reorder, i) => (
                  <OperationRow
                    key={op.id}
                    plan={plan}
                    setup={setup}
                    op={op}
                    units={doc.unitSystem}
                    data={data}
                    failure={failures[op.id]}
                    selected={selected === op.id}
                    canMove={canMove}
                    cut={cut.has(op.id)}
                    marked={marked.get(op.id)}
                    menuKeys={menuKeys}
                    reorder={reorder}
                    index={i}
                    rowRef={ref(op.id)}
                    open={expanded.has(op.id)}
                    onToggle={(open) => toggle(op.id, open)}
                    instanceRef={(d) => ref(instanceKey(op.id, d))}
                    chosenInstance={
                      selected === op.id && chosen?.planOperationId === op.id
                        ? chosen.designOperationId
                        : undefined
                    }
                    onInstanceSelect={(d) => {
                      store
                        .getState()
                        .chooseInstance({ planOperationId: op.id, designOperationId: d })
                      select(op.id)
                    }}
                    onHover={(on) => store.getState().hoverOperation(on ? op.id : undefined)}
                    onInstanceHover={(d) => store.getState().hoverInstance(d)}
                    onInstanceKeyDown={(e, d) =>
                      onKey(
                        e,
                        instanceKey(op.id, d),
                        () => {},
                        (right) => {
                          if (!right) focus(op.id)
                        },
                      )
                    }
                    onMenuClose={() => focus(op.id)}
                    onSelect={() => select(rowSelection('plan', op.id))}
                    onShowFindings={(e) => {
                      e.stopPropagation()
                      select(op.id)
                      store.getState().revealFindings(op.id)
                    }}
                    onKeyDown={(e) =>
                      onKey(
                        e,
                        op.id,
                        (by) => {
                          // a step within the setup glides; one into a neighbouring setup does not
                          const to = i + by
                          if (to >= 0 && to < setup.operations.length) reorder.glide(i, to)
                          void moveOperation(op.id, by)
                        },
                        op.designOperationIds.length > 1 && op.aid === undefined
                          ? (right) => {
                              // right on an open group steps into its first instance
                              if (right && expanded.has(op.id))
                                focus(instanceKey(op.id, op.designOperationIds[0]!))
                              else toggle(op.id, right)
                            }
                          : undefined,
                      )
                    }
                    onMove={(by) => void moveOperation(op.id, by)}
                    onSplit={() =>
                      void call('plan.setup.split', {
                        planId: plan.id,
                        setupId: setup.id,
                        planOperationIds: [op.id],
                      })
                    }
                    onDisable={(() => {
                      const list = canDisable ? disableInPlanList(plan, op) : undefined
                      return list === undefined
                        ? undefined
                        : () =>
                            void setDisabled(
                              list,
                              m.operations.disabledInPlan(planOperationName(plan, op)),
                            )
                    })()}
                    onShowInDesign={inDesign(
                      op,
                      chosen?.planOperationId === op.id ? chosen.designOperationId : undefined,
                    )}
                    onMoveTo={(target) =>
                      void call('plan.operation.move', {
                        planId: plan.id,
                        planOperationId: op.id,
                        toSetupId: target.id,
                        toIndex: target.operations.length,
                      })
                    }
                  />
                )}
              </SetupOperations>
            </li>
          )
        })}
      </ol>
      {off.length > 0 ? (
        <OffList
          items={off}
          canEnable={canDisable}
          menuKeys={menuKeys}
          onEnable={(item) =>
            void setDisabled(
              (plan.disabled ?? []).filter((id) => id !== item.id),
              m.operations.enabledInPlan(item.name),
            )
          }
        />
      ) : null}
      {canMove ? (
        <p id={hintId} className={styles['srOnly']}>
          {m.rowMenuHint}
        </p>
      ) : null}
      <ReorderStatus refusal={undefined} announcement={announcement} />
      {error ? <ErrorMessage error={error} title={m.inspector.commandFailed} /> : null}
    </>
  )
}

/** The row key of a group's instance (DF146 G2): its plan operation and design operation. */
const instanceKey = (planOperationId: string, designOperationId: string) =>
  `${planOperationId}/${designOperationId}`

/** The plan operation's DTO by id, in any setup. */
function planOperationOf(plan: PlanDTO, id: string): PlanOperationDTO | undefined {
  for (const s of plan.setups) for (const o of s.operations) if (o.id === id) return o
  return undefined
}

/**
 * A row's actions as its context menu (DF67, as the design list's DF16): right-click, or
 * Shift+F10 / the Menu key on the focused row; none in read-only plans. Focus returns to the row.
 */
function RowMenu({
  enabled,
  label,
  items,
  onClose,
  children,
}: {
  enabled: boolean
  label: string
  items: readonly MenuEntry[]
  onClose: () => void
  children: React.JSX.Element
}): React.JSX.Element {
  if (!enabled) return children
  return (
    <ContextMenu
      label={label}
      items={items}
      onCloseAutoFocus={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      {children}
    </ContextMenu>
  )
}

/** The grip in a row's start gutter (as the design operation list, DF24). */
function RowGrip({ grip }: { grip: { onPointerDown(e: PointerEvent): void } }): React.JSX.Element {
  return <DragGrip title={m.reorder.grip} className={styles['rowGrip']} {...grip} />
}

/** A setup's plan operations: their own reorderable list (a drag stays within the setup). */
function SetupOperations({
  id,
  shut,
  label,
  setup,
  canMove,
  onMove,
  children,
}: {
  id: string
  /** DF893 PR4: collapsed: slides shut, inert and hidden. */
  shut: boolean
  label: string
  setup: SetupDTO
  canMove: boolean
  onMove(id: string, to: number): Promise<boolean>
  children: (op: PlanOperationDTO, reorder: Reorder, index: number) => React.JSX.Element
}): React.JSX.Element {
  const reorder = useReorder({
    count: setup.operations.length,
    order: setup.operations.map((o) => o.id).join(' '),
    onMove: (from, to) => {
      const op = setup.operations[from]
      return op === undefined || to === from ? false : onMove(op.id, to)
    },
  })
  const { attachList } = reorder
  return (
    <div
      className={styles['setupOpsWrap']}
      data-open={!shut || undefined}
      inert={shut}
      aria-hidden={shut || undefined}
    >
      <ol
        id={id}
        ref={attachList}
        className={`${styles['ops']} ${styles['setupOps']} ${canMove ? styles['gripped'] : ''} ${reorder.listClass}`}
        aria-label={label}
        {...reorder.listProps}
      >
        {setup.operations.map((op, i) => children(op, reorder, i))}
      </ol>
    </div>
  )
}

function OperationRow({
  plan,
  setup,
  op,
  units,
  data,
  failure,
  selected,
  canMove,
  cut,
  marked,
  menuKeys,
  reorder,
  index,
  rowRef,
  open,
  onToggle,
  instanceRef,
  chosenInstance,
  onInstanceSelect,
  onHover,
  onInstanceHover,
  onInstanceKeyDown,
  onSelect,
  onMenuClose,
  onShowFindings,
  onKeyDown,
  onMove,
  onSplit,
  onMoveTo,
  onShowInDesign,
  onDisable,
}: {
  plan: PlanDTO
  setup: SetupDTO
  op: PlanOperationDTO
  units: UnitSystem
  data: PlanData | undefined
  failure: AppErrorData | undefined
  selected: boolean
  canMove: boolean
  /** Already cut (DF135): muted with a check, out of the program, keeps its place. */
  cut: boolean
  /** DF1187: its passes marked as cut in the plan: all of them, or their names. */
  marked: 'all' | readonly string[] | undefined
  /** The row button's keys and the row menu hint (DF70). */
  menuKeys: { 'aria-keyshortcuts': string; 'aria-describedby'?: string }
  /** The setup's operation list reorder (its grip and row props). */
  reorder: Reorder
  index: number
  rowRef: (el: HTMLButtonElement | null) => void
  /** DF146 G2: a group row shows its instances. */
  open: boolean
  onToggle: (open: boolean) => void
  instanceRef: (designOperationId: string) => (el: HTMLButtonElement | null) => void
  /** DF146: the instance chosen last while this group is selected (its design operation). */
  chosenInstance?: string | undefined
  /** An instance row was chosen: its group is selected (never toggled off), the instance shown. */
  onInstanceSelect: (designOperationId: string) => void
  /** DF1124: the row is hovered or focused by key (false: left), its surfaces previewed. */
  onHover: (on: boolean) => void
  /** DF146: an instance row is hovered or focused (undefined: left), its position shown. */
  onInstanceHover: (designOperationId: string | undefined) => void
  onInstanceKeyDown: (e: KeyboardEvent, designOperationId: string) => void
  onSelect: () => void
  /** The row menu closed: the focus goes back to the row. */
  onMenuClose: () => void
  /**
   * A click on the error or warning count (DF67): select the operation (never off) and focus
   * its inspector's Checks block. A pointer shortcut inside the row's button, not a tab stop.
   */
  onShowFindings: (e: MouseEvent) => void
  onKeyDown: (e: KeyboardEvent) => void
  onMove: (by: -1 | 1) => void
  onSplit: () => void
  onMoveTo: (setup: SetupDTO) => void
  /** "Disable in this plan" (DF106); absent for an alignment aid or a read-only plan. */
  onDisable?: (() => void) | undefined
  /** UXP13: opens Design at what the operation cuts; absent without a match. */
  onShowInDesign: Show
}): React.JSX.Element {
  const name = planOperationName(plan, op)
  const edges =
    op.aid === undefined ? edgeBreakGroup(plan.design.part, op.designOperationIds) : undefined
  const findings = findingsOf(data?.warnings ?? [], op.id)
  // the cards its Checks block shows, not the places (DF761)
  const errors = findingCards(findings.filter(isError), plan, units)
  const warnings = findingCards(findings.filter(isWarning), plan, units)
  // DF1359: a surface finish's toolpath and tool are its pass's
  const machined = machinedOperation(setup, op)
  const state = toolpathState(data?.toolpaths[machined.id], failure)
  const stale = rowStale(data?.stale, op.designOperationIds)
  // DF234 LZ4, LZ6: what the laser makes has no tool: its head
  const tool = laserDrawn(plan, op) ? m.aid.heads.laser : snapshotName(plan, machined.tool)
  // DF122, PW8: after its rough pass (machining view) the operation cuts only the rest
  const rest = roughingBefore(plan, op)?.name
  const others = sameDirectionSetups(plan, setup)
  // DF146 G2: a group's instances (read-only rows); none for an alignment aid
  const group =
    op.aid === undefined ? groupInstances(plan.design.part, op.designOperationIds) : undefined
  const instances = group?.instances ?? []
  const listId = `${op.id}-instances`
  // DF1501: their rows are made when the group is first opened, and stay for its closing motion:
  // seven operations of 41 copies are 287 rows, drawn again with every selection
  const [opened, setOpened] = useState(open)
  if (open && !opened) setOpened(true)
  const chevron = useChevronPress()
  const showItems = showItem('design', onShowInDesign)
  const editItems: MenuEntry[] = [
    {
      label: m.operations.moveUpItem,
      icon: <Icon name="arrow-up" />,
      shortcut: 'Alt+↑',
      disabled: operationStep(plan, op.id, -1) === undefined,
      onSelect: () => onMove(-1),
    },
    {
      label: m.operations.moveDownItem,
      icon: <Icon name="arrow-down" />,
      shortcut: 'Alt+↓',
      disabled: operationStep(plan, op.id, 1) === undefined,
      onSelect: () => onMove(1),
    },
    'separator',
    {
      label: m.operations.split,
      icon: <Icon name="split" />,
      disabled: setup.operations.length < 2,
      onSelect: onSplit,
    },
    ...others.map((s) => ({
      label: m.operations.moveTo(s.name),
      icon: <Icon name="move-to" />,
      onSelect: () => onMoveTo(s),
    })),
    ...(onDisable === undefined
      ? []
      : ([
          'separator',
          { label: m.operations.disableInPlan, icon: <Icon name="eye-off" />, onSelect: onDisable },
        ] satisfies MenuEntry[])),
  ]
  // UXP13: a read-only plan's row has the way to Design alone
  const menu: MenuEntry[] = canMove
    ? [...showItems, ...(showItems.length > 0 ? ['separator' as const] : []), ...editItems]
    : showItems
  return (
    <RowMenu
      enabled={menu.length > 0}
      label={m.operations.actions(name)}
      onClose={onMenuClose}
      items={menu}
    >
      <li
        {...reorder.itemProps(index)}
        className={styles['op']}
        data-row-menu={menu.length > 0 ? '' : undefined}
        data-selected={selected ? '' : undefined}
        data-aid={op.aid === undefined ? undefined : op.aid.kind}
        data-off={stale === 'offInDesign' ? '' : undefined}
        data-cut={cut || marked === 'all' ? '' : undefined}
      >
        {canMove && setup.operations.length > 1 ? (
          <RowGrip grip={reorder.gripProps(index)} />
        ) : null}
        <button
          type="button"
          ref={rowRef}
          className={`${styles['opSelect']} ${styles['planRow']}`}
          aria-pressed={selected}
          {...(instances.length > 0 ? { 'aria-expanded': open, 'aria-controls': listId } : {})}
          {...menuKeys}
          onPointerDown={(e) => chevron.down(e, op.id)}
          onClick={(e) => {
            // DF999: a press begun on the chevron toggles, wherever it ends
            if (instances.length > 0 && chevron.fromChevron(e, op.id)) onToggle(!open)
            else onSelect()
          }}
          onPointerEnter={() => onHover(true)}
          onPointerLeave={() => onHover(false)}
          // by key only: a click leaves the focus on the row, which is no hover
          onFocus={(e) => onHover(isFocusVisible(e.currentTarget))}
          onBlur={() => onHover(false)}
          onKeyDown={onKeyDown}
        >
          {instances.length > 0 ? (
            <Tooltip content={open ? m.operations.collapse(name) : m.operations.expand(name)}>
              <span
                className={styles['chevron']}
                data-chevron=""
                data-open={open || undefined}
                // part of the row's toggle (pointer, the row's click), not a tab stop (→ / ← keys)
              >
                <Icon name="chevron-down" />
              </span>
            </Tooltip>
          ) : null}
          <Icon {...planOperationIconProps(plan, op.designOperationIds, op.aid)} />
          <span className={styles['opText']}>
            <TruncatedText className={styles['opName']} full={name}>
              <NameWords name={edges?.name ?? name} />
            </TruncatedText>
            <span className={styles['opMeta']}>
              {/* EB3: an edge break's edge count as secondary text, not wrapped into its name */}
              {edges === undefined ? null : (
                <span className={styles['opCount']}>
                  <span className={styles['srOnly']}>{' · '}</span>
                  {edges.edges}
                </span>
              )}
              <span className={styles['opTool']}>{tool ?? m.operations.noTool}</span>
              {rest === undefined ? null : (
                <Tooltip content={m.operations.restTip(rest)}>
                  <span className={styles['restChip']}>
                    {m.operations.restChip}
                    <span className={styles['srOnly']}>{`: ${m.operations.restTip(rest)}`}</span>
                  </span>
                </Tooltip>
              )}
              {marked === undefined || marked === 'all' ? null : (
                <Tooltip content={m.cut.passMarkerTip}>
                  <span className={styles['restChip']}>{m.cut.passes(marked)}</span>
                </Tooltip>
              )}
            </span>
          </span>
          <span className={styles['opStatus']}>
            {cut || marked === 'all' ? (
              <Tooltip content={cut ? m.cut.markerTip : m.cut.passMarkerTip}>
                <span className={styles['opCut']}>
                  <Icon name="success" />
                  {m.cut.marker}
                  <span
                    className={styles['srOnly']}
                  >{`: ${cut ? m.cut.markerTip : m.cut.passMarkerTip}`}</span>
                </span>
              </Tooltip>
            ) : null}
            {stale === 'offInDesign' ? (
              <Tooltip content={m.stale.rowOffInDesign}>
                <span className={styles['opOff']} data-where="design">
                  {m.off.inDesign}
                  <span className={styles['srOnly']}>{`: ${m.stale.rowOffInDesign}`}</span>
                </span>
              </Tooltip>
            ) : stale !== undefined ? (
              <Tooltip content={staleText(stale)}>
                <span className={styles['opStale']}>
                  <Icon name="history" />
                  <span className={styles['srOnly']}>{staleText(stale)}</span>
                </span>
              </Tooltip>
            ) : null}
            <Tooltip content={m.toolpaths.state[state]}>
              <span className={styles['opState']} data-state={state}>
                {state === 'ready' ? (
                  <Icon name="success" />
                ) : state === 'failed' ? (
                  <Icon name="error" />
                ) : (
                  <Icon name="not-started" />
                )}
                <span className={styles['srOnly']}>{m.toolpaths.state[state]}</span>
              </span>
            </Tooltip>
            {errors > 0 ? (
              <Tooltip content={m.operations.findingsTip(m.operations.errors(errors))}>
                <span
                  className={`${styles['opFailed']} ${styles['opFindings']}`}
                  data-findings="error"
                  onClick={onShowFindings}
                >
                  <Icon name="error" />
                  <span aria-hidden="true">{errors}</span>
                  <span className={styles['srOnly']}>{m.operations.errors(errors)}</span>
                </span>
              </Tooltip>
            ) : null}
            {warnings > 0 ? (
              <Tooltip content={m.operations.findingsTip(m.operations.warnings(warnings))}>
                <span
                  className={`${styles['opBadge']} ${styles['opFindings']}`}
                  data-findings="warning"
                  onClick={onShowFindings}
                >
                  <Icon name="warning" />
                  <span aria-hidden="true">{warnings}</span>
                  <span className={styles['srOnly']}>{m.operations.warnings(warnings)}</span>
                </span>
              </Tooltip>
            ) : null}
          </span>
        </button>
        {instances.length > 0 ? (
          // closed: inert and hidden (out of the tab order and the accessibility tree) while it
          // slides shut
          <div
            className={styles['instancesWrap']}
            data-open={open || undefined}
            inert={!open}
            aria-hidden={!open || undefined}
          >
            <ol
              id={listId}
              className={styles['instances']}
              aria-label={m.operations.instancesLabel(name)}
            >
              {(opened ? instances : []).map((x) => (
                <li key={x.id} className={styles['instance']}>
                  <Tooltip
                    content={x.n === undefined ? x.name : m.operations.instanceOf(x.n, group!.of)}
                    line={m.operations.instanceTip(name)}
                  >
                    <button
                      type="button"
                      ref={instanceRef(x.id)}
                      className={styles['instanceSelect']}
                      aria-label={
                        x.n === undefined ? x.name : m.operations.instanceOf(x.n, group!.of)
                      }
                      aria-current={chosenInstance === x.id || undefined}
                      onClick={() => onInstanceSelect(x.id)}
                      onPointerEnter={() => onInstanceHover(x.id)}
                      onPointerLeave={() => onInstanceHover(undefined)}
                      onFocus={() => onInstanceHover(x.id)}
                      onBlur={() => onInstanceHover(undefined)}
                      onKeyDown={(e) => onInstanceKeyDown(e, x.id)}
                    >
                      {x.n === undefined ? x.name : m.operations.instance(x.n)}
                    </button>
                  </Tooltip>
                </li>
              ))}
            </ol>
          </div>
        ) : null}
      </li>
    </RowMenu>
  )
}

/**
 * A plan operation's name for its row: a count or instance number stays with its sign when the
 * name wraps ("Bolt hole 2 · drill × 6", never "× / 6"; DF44). The text is unchanged.
 */
function NameWords({ name }: { name: string }): React.JSX.Element {
  const parts = name.split(/( (?:×|·) \d+)(?=,|$)/)
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <span key={i} className={styles['nowrap']}>
            {p}
          </span>
        ) : (
          p
        ),
      )}
    </>
  )
}

const staleText = (s: Exclude<RowStale, 'offInDesign'>) =>
  s === 'removed' ? m.stale.rowRemoved : s === 'changed' ? m.stale.rowChanged : m.stale.rowEdited

/**
 * The items switched off for this plan (DF106), muted, after the setups: off in this plan (its
 * row menu: "Enable in this plan") or off in Design (read-only here, enabled there).
 */
function OffList({
  items,
  canEnable,
  menuKeys,
  onEnable,
}: {
  items: readonly OffItem[]
  canEnable: boolean
  menuKeys: { 'aria-keyshortcuts': string; 'aria-describedby'?: string }
  onEnable: (item: OffItem) => void
}): React.JSX.Element {
  return (
    <div className={styles['offList']}>
      <h3 className={styles['offTitle']} aria-hidden="true">
        {m.off.title}
      </h3>
      <ol className={styles['ops']} aria-label={m.off.listLabel}>
        {items.map((item) => {
          const inPlan = item.where === 'plan'
          const marker = inPlan ? m.off.inPlan : m.off.inDesign
          const title = inPlan ? m.off.inPlanTip : m.off.inDesignTip
          const icon =
            item.operation === undefined
              ? ({ name: 'facing', rotate: 0 } as const)
              : partOperationIconProps(item.part, item.operation)
          const body = (
            <>
              <Icon {...icon} />
              <span className={styles['opText']}>
                <TruncatedText className={styles['opName']}>{item.name}</TruncatedText>
              </span>
              <Tooltip content={title}>
                <span className={styles['opOff']} data-where={item.where}>
                  {marker}
                  <span className={styles['srOnly']}>{`: ${title}`}</span>
                </span>
              </Tooltip>
            </>
          )
          if (!inPlan || !canEnable)
            return (
              <li key={item.id} className={styles['op']} data-off={item.where}>
                <div className={`${styles['opSelect']} ${styles['planRow']}`}>{body}</div>
              </li>
            )
          return (
            <RowMenu
              key={item.id}
              enabled
              label={m.off.actions(item.name)}
              onClose={() => {}}
              items={[
                {
                  label: m.operations.enableInPlan,
                  icon: <Icon name="eye" />,
                  onSelect: () => onEnable(item),
                },
              ]}
            >
              <li className={styles['op']} data-off={item.where} data-row-menu="">
                <button
                  type="button"
                  className={`${styles['opSelect']} ${styles['planRow']}`}
                  {...menuKeys}
                  aria-keyshortcuts="Shift+F10"
                  onKeyDown={(e) => {
                    if (!isContextMenuKey(e)) return
                    const el = e.currentTarget.closest('[data-row-menu]')
                    if (el === null) return
                    e.preventDefault()
                    openContextMenu(el)
                  }}
                >
                  {body}
                </button>
              </li>
            </RowMenu>
          )
        })}
      </ol>
    </div>
  )
}
