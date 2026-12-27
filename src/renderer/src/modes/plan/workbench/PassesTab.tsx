// The Plan dock's Passes tab (v0.7 PW5, proposal § The dock in Plan): the pass list of the
// selected operation (its setup's passes that target it, in machining order: enable box, type
// icon, name, tool, `⧉ n` when shared, Off) beside the shown pass's params (today's strategy
// fields of that pass type, StrategyGroup with `passKeys`). The enable box sends
// `plan.operation.update { passes: [{ id, enabled }] }` (an operation's only cutting pass keeps
// its box ticked and disabled: `lastCut`); "Add pass" offers the default pass types the operation
// no longer has and (PW6) an optional floor pass (`passes: [{ type }]`). `[`/`]` step the shown
// pass (PlanWorkbench.tsx).
// PW8: a shared pass shows its targets with Separate (its own pass again) and the operation's own
// values (overrides) with a reset; a pass of one operation offers Share with ▾ (`passes: [{ id,
// join }]`, the passes it may join: `shareChoices`).
// Sections (Basics · Entry · Depths · Linking) are not built yet.
// PW16: the shown pass's (i) on its field group (motion, levels, article) and its fields'
// sketches (learning.tsx).
// Doc: docs/plans/proposal-plan-workbench.md#the-dock-in-plan, #implementation-pw5,
// #implementation-pw8
import { useEffect, useRef, useState } from 'react'
import { useRequestedMenu } from '../../../shell/useRequestedMenu'
import type { PlanWarning } from '../../../../../core/plan/checks'
import type { PassArg } from '../../../../../core/plan/passes/edit'
import { isCoverPattern } from '../../../../../core/plan/passes/cover'
import { hasOwnTool } from '../../../../../core/plan/passes/fields'
import { isDecorType, isLaserType, type PassType } from '../../../../../core/plan/passes/model'
import type { FlatOperation } from '../../../../../core/plan/passes/persisted'
import type { PlanDTO } from '../../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import { planMessages } from '../../../messages/plan'
import {
  Button,
  Checkbox,
  ContextMenu,
  Icon,
  IconButton,
  InspectorGroup,
  isContextMenuKey,
  LabelInfo,
  Menu,
  type MenuEntry,
  openContextMenu,
  type GroupSeverity,
  StatusChip,
  Tooltip,
  TruncatedText,
  type IconName,
} from '../../../ui'
import { planTip } from '../../../messages/plan-help'
import { TooltipSlot } from '../../../ui/Tooltip/TooltipSlot'
import { passVariant, planOpLabel, type PassVariant } from '../../../../../core/plan/labels'
import { lengthText, machinedIn, type PlanOperationView } from '../model'
import { cutPassIds, cutPassItems } from '../cut-pass-menu'
import { isThrough, StrategyGroup } from '../StrategyGroup'
import { passKeys, shareChoices, type PassRow } from './workbench-model'
import { FloorPass, FloorPattern } from './FloorPass'
import { RoughPass } from './RoughPass'
import { LaserPass } from './LaserPass'
import { SkinPass } from './SkinPass'
import { DecorPass } from './DecorPass'
import { PassStats, passStatsSummary } from './PassStats'
import { usePassLearning } from './learning'
import { OperationMetrics } from '../Metrics'
import type { Toolpath } from '../../../../../core/toolpath/model'
import styles from './Workbench.module.css'
import { PlanNote } from '../../../notes/Note'

const w = planMessages.workbench
/** DF893 PR3: the Stats accordion's remembered open state (closed until opened once). */
const STATS_KEY = 'plan.stats'

/**
 * A pass type's icon: the operation icons for the cutting passes (a facing operation's clearing
 * is the facing icon), DF304 an own icon for every other pass type (the Add pass menu tells them
 * apart).
 */
export function passIcon(
  type: PassType,
  kind: PlanOperationView['kind'] | undefined,
  variant?: PassVariant,
): IconName {
  switch (type) {
    case 'clear':
      return kind === 'facing' ? 'facing' : 'pocket'
    case 'profile':
      return 'profile'
    case 'drill':
      return 'drilling'
    case 'chamfer':
      // DF644: a fillet group's pass shows the round, as its rows
      return variant === 'fillet' ? 'edge-fillet' : 'chamfer'
    case 'engrave':
      return 'engraving'
    default:
      return `pass-${type}`
  }
}

/**
 * DF304 (UX audit 2026-12-08 #13): the Add pass menu's groups, in this order: what cuts the
 * shape, what finishes it, the decorative finishes, the holes. A group without an addable type
 * is left out.
 */
const PASS_GROUPS: readonly (readonly [keyof typeof w.passGroups, readonly PassType[]])[] = [
  ['machining', ['rough', 'clear', 'profile', 'engrave']],
  ['finishing', ['walls', 'floor', 'slope', 'chamfer', 'mark']],
  [
    'decorative',
    ['texture', 'raster', 'crosshatch', 'spiral', 'radial', 'perlee', 'flute', 'brush'],
  ],
  ['drilling', ['drill']],
  // LZ6: offered with a laser head only (`addablePassTypes`)
  ['laser', ['laserLine', 'laserFill']],
]

/**
 * A pass type's name in an operation of `kind` (a facing operation's `clear` is "Facing"; EB7: a
 * fillet group's `chamfer` pass is "Fillet"; DF1198: a cut Line's `engrave` pass is "Slot").
 */
export function passName(
  type: PassType,
  kind: PlanOperationView['kind'] | undefined,
  variant?: PassVariant,
): string {
  if (type === 'chamfer' && variant === 'fillet') return w.filletPass
  if (type === 'engrave' && variant === 'slot') return w.slotPass
  return type === 'clear' && kind === 'facing' ? w.facing : w.passTypes[type]
}

/** Which name plan operation `op`'s passes take (EB7 fillets, DF1198 cut Lines). */
export const passVariantOf = (
  plan: PlanDTO,
  op: { readonly designOperationIds: readonly string[] },
) => passVariant(plan.design.part, op.designOperationIds)

export function PassesTab({
  plan,
  op,
  view,
  rows,
  shown,
  addable,
  units,
  readOnly,
  findings,
  onChoose,
  onPasses,
  onUpdate,
  onCancelGesture,
  toolpath,
  toolpathOutdated = false,
  toolpathOwn = false,
  stacked = false,
  severity,
}: {
  plan: PlanDTO
  op: FlatOperation
  view: PlanOperationView | undefined
  rows: readonly PassRow[]
  /** The pass whose params show. */
  shown: PassRow | undefined
  /** Default pass types the operation no longer has, and its optional ones (PW6: floor). */
  addable: readonly PassType[]
  units: UnitSystem
  readOnly: boolean
  findings: readonly PlanWarning[]
  onChoose: (passId: string) => void
  /** Explicit pass edits (enable, add). */
  onPasses: (passes: readonly PassArg[], gesture?: string) => void
  /** A flat strategy edit (`useOperationUpdate`). */
  onUpdate: (args: object, gesture?: string) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
  /** DF257: the operation's toolpath (its numbers under the shown pass), if generated. */
  toolpath?: Toolpath | null | undefined
  toolpathOutdated?: boolean
  /** It is the shown pass's alone (a tool of its own, DF1374), not the whole operation's. */
  toolpathOwn?: boolean
  /**
   * DF893 PR8: in the inspector's one column: the pass list is its own group ("Passes", Add pass
   * in its header) above the shown pass's params, instead of a list column beside them.
   */
  stacked?: boolean
  /** A finding about one of the passes' fields (the group header's icon). */
  severity?: GroupSeverity | undefined
}): React.JSX.Element {
  const kind = view?.kind
  const variant = passVariantOf(plan, op)
  // DF1187: passes marked as cut in this plan: muted with a Cut chip, their values locked
  const cut = cutPassIds(plan, op.id).valid
  const locked = readOnly || (shown !== undefined && (!shown.enabled || cut.has(shown.id)))
  const opTool = view?.tool?.name
  const learning = usePassLearning({ plan, op, view, shown, units })
  // QoL DF368: Edit › Add… (Cmd/Ctrl+Shift+A) opens Add pass while Plan is the shown mode
  const [addOpen, setAddOpen] = useRequestedMenu('add', 'plan')
  // UXP5: a removed pass's row held the focus: it goes to the pass shown next
  const listRef = useRef<HTMLUListElement>(null)
  const [removing, setRemoving] = useState<string | undefined>(undefined)
  const gone = removing !== undefined && !rows.some((r) => r.id === removing)
  const remove = (id: string) => {
    setRemoving(id)
    onPasses([{ id, remove: true }])
  }
  useEffect(() => {
    if (gone) listRef.current?.querySelector<HTMLElement>('[aria-current="true"]')?.focus()
  }, [gone])
  const keys = shown === undefined || kind === undefined ? [] : passKeys(shown.type, kind)
  // DF246: the depth a recut pocket's clearing starts at (docs/modes/cut-state.md#rework-margin-df246)
  const rework =
    view?.rework === undefined || view.rework === null ? undefined : lengthText(view.rework, units)
  const addMenu = (
    <>
      {addable.length > 0 && !readOnly ? (
        <Menu
          label={w.addPass}
          open={addOpen}
          onOpenChange={setAddOpen}
          items={PASS_GROUPS.flatMap(([group, types]) => {
            const items = types
              .filter((t) => addable.includes(t))
              .map((t) => ({
                label: passName(t, kind, variant),
                icon: <Icon name={passIcon(t, kind, variant)} />,
                onSelect: () => onPasses([{ type: t }]),
              }))
            return items.length === 0 ? [] : [{ group: w.passGroups[group], items }]
          })}
        >
          <IconButton icon={<Icon name="add" />} label={w.addPass} line={w.controlTips.addPass} />
        </Menu>
      ) : null}
    </>
  )
  const list = (
    <>
      <ul ref={listRef} className={styles['passList']} aria-label={w.passList}>
        {rows.map((r) => {
          const name = passName(r.type, kind, variant)
          const selected = r.id === shown?.id
          // PW8: a roughing pass shows its own tool
          // PW14: so does a decorative pass
          const tool = rowOwnsTool(plan, r)
            ? (roughToolName(plan, r.id) ?? (r.type === 'skin' ? opTool : undefined))
            : opTool
          const isCut = cut.has(r.id)
          const marks = cutPassItems(plan, op.id, r.id, (e) => onPasses(e.passes))
          const removable = r.removable && !readOnly && !isCut
          const items: MenuEntry[] = [
            ...marks,
            // UXP5: only from this operation: a shared pass goes on cutting its others
            ...(removable
              ? [
                  ...(marks.length > 0 ? (['separator'] as const) : []),
                  {
                    label: w.removePass,
                    icon: <Icon name="delete" />,
                    danger: true,
                    ...(r.targets > 1 ? { description: w.removeSharedPass } : {}),
                    onSelect: () => remove(r.id),
                  },
                ]
              : []),
          ]
          const row = (
            <li
              key={r.id}
              className={styles['passRow']}
              data-selected={selected ? '' : undefined}
              data-cut={isCut ? '' : undefined}
              data-row-menu={items.length > 0 ? '' : undefined}
            >
              {r.toggles ? (
                <Checkbox
                  label={w.passOn(name)}
                  hideLabel
                  checked={r.enabled}
                  disabled={readOnly || isCut}
                  onCheckedChange={(c) => onPasses([{ id: r.id, enabled: c === true }])}
                />
              ) : (
                // HL5: the kept cutting pass's reason as a control tooltip (no native title)
                <Tooltip content={w.passOn(name)} line={w.controlTips.lastCut}>
                  <span className={styles['lastCut']}>
                    <Checkbox label={w.passOn(name)} hideLabel checked={r.enabled} disabled />
                  </span>
                </Tooltip>
              )}
              <button
                type="button"
                className={styles['passButton']}
                aria-current={selected ? 'true' : undefined}
                aria-keyshortcuts={
                  items.length === 0 ? undefined : removable ? 'Shift+F10 Delete' : 'Shift+F10'
                }
                onKeyDown={(e) => {
                  if (removable && e.key === 'Delete' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                    e.preventDefault()
                    remove(r.id)
                    return
                  }
                  if (items.length === 0 || !isContextMenuKey(e)) return
                  e.preventDefault()
                  openContextMenu(e.currentTarget)
                }}
                // the chips read as parts of the name ("Walls, Bull 6, ⧉ 2, Off")
                aria-label={[
                  name,
                  tool,
                  rework !== undefined && r.type === 'clear' ? w.reworkTip(rework) : undefined,
                  r.targets > 1 ? w.sharedTip(r.targets) : undefined,
                  r.enabled ? undefined : w.off,
                  isCut ? planMessages.cut.marker : undefined,
                ]
                  .filter((x) => x !== undefined)
                  .join(', ')}
                data-pass={r.id}
                onClick={() => onChoose(r.id)}
              >
                <Icon name={passIcon(r.type, kind, variant)} className={styles['passIcon']} />
                <span className={styles['passName']}>{name}</span>
                {/* PW8: the chip only for a pass with a tool of its own (the operation's is the
                    inspector's), so a narrow list keeps the name and share count legible */}
                {tool === undefined || tool === opTool ? null : (
                  <TruncatedText className={styles['toolChip']}>{tool}</TruncatedText>
                )}
                {r.targets > 1 ? (
                  <Tooltip content={w.sharedTip(r.targets)}>
                    <span className={styles['sharedChip']}>{w.shared(r.targets)}</span>
                  </Tooltip>
                ) : null}
                {/* DF246: a recut pocket's clearing re-clears only from just above the old floor */}
                {rework !== undefined && r.type === 'clear' ? (
                  <Tooltip content={w.reworkTip(rework)} line={w.controlTips.rework}>
                    <span className={styles['sharedChip']} data-rework="">
                      {w.rework}
                    </span>
                  </Tooltip>
                ) : null}
                {r.enabled ? null : <span className={styles['offChip']}>{w.off}</span>}
                {isCut ? (
                  <Tooltip content={planMessages.cut.passMarkerTip}>
                    <span className={styles['sharedChip']} data-pass-cut="">
                      {planMessages.cut.marker}
                    </span>
                  </Tooltip>
                ) : null}
              </button>
            </li>
          )
          if (items.length === 0) return row
          return (
            <ContextMenu key={r.id} label={planMessages.operations.actions(name)} items={items}>
              {row}
            </ContextMenu>
          )
        })}
      </ul>
    </>
  )
  // DF257 the shown pass's toolpath numbers, SM-11 the operation's metrics
  const stats =
    shown === undefined ? null : (
      <>
        {shown.enabled ? (
          <PassStats
            toolpath={toolpath}
            passType={toolpathOwn ? undefined : shown.type}
            outdated={toolpathOutdated}
            units={units}
          />
        ) : null}
        <OperationMetrics plan={plan} planOperationId={machinedIn(plan, op).id} units={units} />
      </>
    )
  const floorRow = rows.find((r) => r.type === 'floor')
  // FP1: the finish pattern of a facing, FP6: and of a pocket with a flat floor: with its floor
  // pass and under its own params
  const flatPocket =
    view?.kind === 'pocket' &&
    !isThrough(plan, view) &&
    (floorRow !== undefined || addable.includes('floor'))
  const patterned = kind === 'facing' ? 'facing' : flatPocket ? 'pocket' : undefined
  const floorCut = [floorRow?.id, shown?.id].some((id) => id !== undefined && cut.has(id))
  const floorPass = floorRow === undefined ? undefined : passOf(plan, floorRow.id)
  const floorLocked = readOnly || floorCut
  const finishPattern =
    patterned === undefined ? undefined : (
      <FloorPattern
        kind={patterned}
        plan={plan}
        pass={floorPass}
        units={units}
        readOnly={floorLocked}
        findings={findings}
        onPasses={onPasses}
      />
    )
  const floorFinish = (own: boolean) =>
    view === undefined || floorPass === undefined ? null : (
      <FloorPass
        plan={plan}
        op={op}
        view={view}
        pass={floorPass}
        units={units}
        readOnly={floorLocked || !floorPass.enabled}
        pattern={own ? finishPattern : undefined}
        findings={findings}
        onPasses={onPasses}
        onUpdate={onUpdate}
        onCancelGesture={onCancelGesture}
        {...(own ? { passInfo: learning.passInfo, paramViews: learning.paramViews } : {})}
      />
    )
  const paramsBody = (
    <>
      {shown === undefined ? (
        <LabelInfo
          className={styles['muted']}
          label={planMessages.about(w.noPass)}
          info={planTip('addPass', w.noPassHint)}
        >
          {w.noPass}
        </LabelInfo>
      ) : view === undefined ? null : keys.length === 0 ? (
        <LabelInfo
          className={styles['muted']}
          label={planMessages.about(w.noParams)}
          info={planTip('witnessMarks', w.noParamsHint)}
        >
          {w.noParams}
        </LabelInfo>
      ) : (
        <>
          {shown.enabled ? null : (
            <LabelInfo
              className={styles['muted']}
              label={planMessages.about(w.off)}
              info={planTip('passOff', w.offHint)}
            >
              <StatusChip>{w.off}</StatusChip>
            </LabelInfo>
          )}
          {cut.has(shown.id) ? (
            <LabelInfo
              className={styles['muted']}
              label={planMessages.about(planMessages.cut.marker)}
              info={planTip('cutPass', w.cutHint)}
            >
              <StatusChip>{planMessages.cut.marker}</StatusChip>
            </LabelInfo>
          ) : null}
          {rework !== undefined && shown.type === 'clear' ? (
            <LabelInfo
              className={styles['muted']}
              label={planMessages.about(w.rework)}
              info={planTip('rework', w.reworkHint)}
            >
              <StatusChip>{w.reworkTip(rework)}</StatusChip>
            </LabelInfo>
          ) : null}
          {/* a skin pass takes in every skinned profile of the setup by itself */}
          {shown.type === 'skin' && shown.targets < 2 ? null : (
            <ShareBar
              plan={plan}
              op={op}
              row={shown}
              readOnly={locked}
              separates={shown.type !== 'skin'}
              onPasses={onPasses}
            />
          )}
          {shown.type === 'rough' ? (
            <RoughPass
              plan={plan}
              op={op}
              view={view}
              pass={passOf(plan, shown.id)!}
              units={units}
              readOnly={locked}
              title={passName('rough', kind, variant)}
              findings={findings}
              onPasses={onPasses}
              onCancelGesture={onCancelGesture}
              passInfo={learning.passInfo}
              paramViews={learning.paramViews}
            />
          ) : shown.type === 'skin' ? (
            <SkinPass
              plan={plan}
              op={op}
              view={view}
              pass={passOf(plan, shown.id)!}
              units={units}
              readOnly={locked}
              title={passName('skin', kind)}
              findings={findings}
              onPasses={onPasses}
              onCancelGesture={onCancelGesture}
              passInfo={learning.passInfo}
              paramViews={learning.paramViews}
            />
          ) : isLaserType(shown.type) ? (
            <LaserPass
              plan={plan}
              type={shown.type}
              pass={passOf(plan, shown.id)!}
              units={units}
              readOnly={locked}
              title={passName(shown.type, kind)}
              findings={findings}
              onPasses={onPasses}
              onCancelGesture={onCancelGesture}
              passInfo={learning.passInfo}
            />
          ) : isDecorType(shown.type) ? (
            <DecorPass
              plan={plan}
              op={op}
              view={view}
              pass={passOf(plan, shown.id)!}
              type={shown.type}
              units={units}
              readOnly={locked}
              title={passName(shown.type, kind, variant)}
              findings={findings}
              onPasses={onPasses}
              onCancelGesture={onCancelGesture}
              passInfo={learning.passInfo}
              paramViews={learning.paramViews}
            />
          ) : shown.type === 'floor' && patterned !== undefined ? (
            floorFinish(true)
          ) : (
            <StrategyGroup
              plan={plan}
              op={op}
              view={view}
              units={units}
              readOnly={locked}
              findings={findings}
              passKeys={keys}
              tail={shown.type === 'clear' ? finishPattern : undefined}
              title={passName(shown.type, kind, variant)}
              onUpdate={onUpdate}
              onCancelGesture={onCancelGesture}
              passInfo={learning.passInfo}
              paramViews={learning.paramViews}
            />
          )}
          {shown.type === 'clear' &&
          patterned !== undefined &&
          floorPass?.enabled === true &&
          isCoverPattern(floorPass.params.floorPattern)
            ? floorFinish(false)
            : null}
          {stacked ? null : stats}
        </>
      )}
    </>
  )
  if (stacked)
    return (
      <>
        <InspectorGroup
          title={w.tabs.passes}
          meta={rows.length}
          severity={severity}
          actions={addMenu}
          className={styles['passGroup']}
        >
          {list}
          {shown === undefined ? null : (
            <PlanNote plan={plan} id={shown.id} name={passName(shown.type, kind, variant)} named />
          )}
        </InspectorGroup>
        <div key={shown?.id} className={styles['passParamsStacked']} data-pass-params="">
          {paramsBody}
        </div>
        {/* DF893 PR3 (user TG #1055): the numbers wait behind a closed, remembered accordion */}
        {shown === undefined ? null : (
          <InspectorGroup
            title={w.stats.group}
            collapsible
            rememberKey={STATS_KEY}
            summary={
              shown.enabled
                ? passStatsSummary(toolpath, toolpathOwn ? undefined : shown.type, toolpathOutdated)
                : undefined
            }
          >
            {stats}
          </InspectorGroup>
        )}
      </>
    )
  return (
    <div className={styles['passes']}>
      <div className={styles['passColumn']}>
        {list}
        {addMenu}
      </div>
      <div key={shown?.id} className={styles['passParams']}>
        {paramsBody}
      </div>
    </div>
  )
}

/** A roughing (or decorative, PW14) pass's tool name (its plan copy); undefined without one. */
function roughToolName(plan: PlanDTO, id: string): string | undefined {
  const tool = passOf(plan, id)?.tool
  const copy = plan.snapshots.find((x) => x.id === tool)
  const name = (copy?.values as { name?: unknown } | undefined)?.name
  return typeof name === 'string' ? name : undefined
}

/** Whether a listed pass is a tool run of its own (FP1: a floor pass with a tool too). */
const rowOwnsTool = (plan: PlanDTO, r: PassRow): boolean =>
  hasOwnTool({ type: r.type, tool: passOf(plan, r.id)?.tool })

/** The setup pass `id` of the plan. */
const passOf = (plan: PlanDTO, id: string) =>
  plan.setups.flatMap((s) => s.passes).find((p) => p.id === id)

/**
 * PW8: a shared pass's targets ("Shared · Drilling 1, Drilling 2") with Separate and the
 * operation's own values with their reset; a pass of one operation: Share with ▾.
 */
/** Target chips a shared bar shows by name; the rest are one +n chip with all names on hover. */
const SHOWN_TARGETS = 3

function ShareBar({
  plan,
  op,
  row,
  readOnly,
  separates = true,
  onPasses,
}: {
  plan: PlanDTO
  op: FlatOperation
  row: PassRow
  readOnly: boolean
  /** Whether this operation may leave the pass for one of its own. */
  separates?: boolean
  onPasses: (passes: readonly PassArg[]) => void
}): React.JSX.Element | null {
  if (row.targets > 1) {
    const setup = plan.setups.find((s) => s.passes.some((p) => p.id === row.id))
    const names = row.targetIds.map((id) => {
      const o = setup?.operations.find((x) => x.id === id)
      return o === undefined ? id : planOpLabel(plan.design.part, o)
    })
    return (
      <div className={styles['shareBar']} aria-label={w.sharedTip(row.targets)} role="group">
        <LabelInfo label={planMessages.about(w.sharedBy)} info={planTip('shared', w.sharedHint)}>
          <span className={styles['shareTitle']}>{w.sharedBy}</span>
        </LabelInfo>
        <ul className={styles['shareTargets']}>
          {names.slice(0, SHOWN_TARGETS).map((n, i) => (
            <li key={row.targetIds[i]} className={styles['shareTarget']}>
              <TruncatedText className={styles['sharedChip']}>{n}</TruncatedText>
            </li>
          ))}
          {names.length > SHOWN_TARGETS ? (
            <Tooltip content={names.slice(SHOWN_TARGETS).join(', ')}>
              <li className={styles['sharedChip']}>
                {w.moreTargets(names.length - SHOWN_TARGETS)}
              </li>
            </Tooltip>
          ) : null}
        </ul>
        {row.overridden.length > 0 ? (
          <Tooltip content={w.ownValues(row.overridden.length)} line={w.controlTips.ownValues}>
            <Button
              size="sm"
              variant="ghost"
              disabled={readOnly}
              onClick={() => onPasses([{ id: row.id, override: null }])}
            >
              {w.ownValues(row.overridden.length)}
            </Button>
          </Tooltip>
        ) : null}
        {separates ? (
          <Tooltip content={w.separate} line={w.controlTips.separate}>
            <Button
              size="sm"
              disabled={readOnly}
              onClick={() => onPasses([{ id: row.id, separate: true }])}
            >
              {w.separate}
            </Button>
          </Tooltip>
        ) : null}
      </div>
    )
  }
  const choices = readOnly ? [] : shareChoices(plan, op, row)
  if (choices.length === 0) return null
  return (
    <div className={styles['shareBar']}>
      <Menu
        label={w.shareWith}
        items={choices.map((c) => ({
          label: c.label,
          onSelect: () => onPasses([{ id: row.id, join: c.passId }]),
        }))}
      >
        <TooltipSlot tip={w.shareWith} line={w.controlTips.shareWith}>
          <Button size="sm">{w.shareWith} ▾</Button>
        </TooltipSlot>
      </Menu>
    </div>
  )
}
