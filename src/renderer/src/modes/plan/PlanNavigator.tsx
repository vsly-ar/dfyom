// Plan navigator (task 3.7; ui.md#app-shell: "Plan: plan picker, plan status, setup, plan
// operations in machining order"): create a plan of the part; pick, duplicate or remove plans
// (remove confirmed); the plan's status and its stale notices with rebuild / update from library
// (a rebuild or back to draft that discards plan-only edits is confirmed, naming their count),
// or, while its inputs wait for Apply, the pending notice with "Apply now" (task P3);
// the machine; the setup panel (SetupList.tsx, v0.2 F6: setups with their plan operations in
// machining order); toolpath generation and the gCode export (of the window's setup when the plan
// has several). Doc: docs/conventions/ui.md#plan-mode-task-37,
// docs/modes/plan-v0.1.md#commands-and-queries-v01
import { isOvercut } from '../../../../core/plan/checks'
import type { PlanOperationDTO } from '../../../../core/plan/plan.dto'
import type { PartDTO } from '../../../../core/design/part.dto'
import { useEffect, useId, useRef, useState } from 'react'
import { cutIds } from '../../../../core/plan/cut'
import { machiningDTO, toollessPasses } from '../../../../core/plan/passes/roughing'
import type { PlanDTO, PlanStatus } from '../../../../core/plan/plan.dto'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import { starterTools } from '../../../../core/library/starter-tools'
import { gcodeFileStem } from '../../../../core/post/file-name'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { applyMessages } from '../../messages/apply'
import { droppedSettingLabel, planMessages, sentence } from '../../messages/plan'
import { planTip, type PlanTopic } from '../../messages/plan-help'
import { TipRow } from './TipRow'
import { EXPORT_KEY_SHORTCUTS, GENERATE_KEY_SHORTCUTS } from '../../shell/shortcuts'
import { usePending, useShell, useUi } from '../../shell/ShellContext'
import {
  Icon,
  Button,
  ConfirmDialog,
  ErrorMessage,
  IconButton,
  Info,
  LabelInfo,
  Menu,
  Progress,
  Select,
  StatusChip,
  Switch,
  TruncatedText,
} from '../../ui'
import { plansPart } from '../../../../core/plan/plan-parts'
import { useDesignPartOf } from '../design/useDesign'
import { ExportDialog } from './ExportDialog'
import { stockText } from '../../messages/shape'
import { NewMachineDialog } from '../../library/NewMachineDialog'
import { libraryMessages } from '../../messages/library'
import {
  allPlanOperations,
  allows,
  designStale,
  designStaleBesidesStock,
  editable,
  erroredOperations,
  hasLaserWork,
  isError,
  pickerPlans,
  planEditCount,
  planLabel,
  planOfPart,
  setupExportBlocked,
  snapshotName,
  statusChoices,
  notCut,
  toolpathState,
  machinedIn,
} from './model'
import {
  usePlanCommand,
  usePlanData,
  usePlanState,
  usePlanStore,
  type PlanData,
} from './plan-store'
import styles from './Plan.module.css'
import { NavigatorSection } from './NavigatorSection'
import { SetupList } from './SetupList'
import { planTotals } from './ToolChanges'
import { useChosenPlan, useCurrentSetup, useLibraryItems, usePlanEscape } from './usePlan'

const m = planMessages

export function PlanNavigator({ doc }: { doc: ProjectDoc }): React.JSX.Element {
  const [plan, choose] = useChosenPlan(doc)
  // DF580: Escape clears the plan selection (an operation or a setup)
  usePlanEscape()
  const call = usePlanCommand()
  const machines = useLibraryItems('machine')

  // a new plan of the given part (split parts S0: the plan menu asks for it when there are several)
  const create = async (partId: string, parts?: 'all' | string[]) => {
    const machine = machines?.[0]
    const r = await call('plan.create', {
      partId,
      ...(parts === undefined ? {} : { parts }),
      ...(machine === undefined ? {} : { machineLibraryItemId: machine.id }),
    })
    if (r.ok) choose((r.value as { planId: string }).planId)
  }

  // no plan yet: "Plan the part" is a card over the view (DF29, PlanStart.tsx)
  if (plan === undefined)
    return (
      <div className={styles['navigator']}>
        {/* RL10: the label, its sentence behind the (i) */}
        <LabelInfo
          className={styles['emptyNote']}
          label={m.about(m.title)}
          info={planTip('plan', m.empty.navigatorHint)}
        >
          {m.empty.navigator}
        </LabelInfo>
      </div>
    )
  return <PlanView key={plan.id} doc={doc} plan={plan} choose={choose} onCreate={create} />
}

function PlanView({
  doc,
  plan,
  choose,
  onCreate,
}: {
  doc: ProjectDoc
  plan: PlanDTO
  choose: (planId: string) => void
  onCreate: (partId: string, parts?: 'all' | string[]) => Promise<void>
}): React.JSX.Element {
  const call = usePlanCommand()
  const data = usePlanData(plan.id)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const [removeOpen, setRemoveOpen] = useState(false)
  /** A rebuild (or back to draft) that would discard plan-only edits, waiting for the user. */
  const [discard, setDiscard] = useState<'rebuild' | 'draft' | null>(null)
  const edits = planEditCount(plan)
  const plans = pickerPlans(doc)
  const parts = Object.values(doc.parts)
  const canEdit = editable(plan)

  const send = async (name: string, args: object) => {
    const r = await call(name, { planId: plan.id, ...args })
    setError(r.ok ? undefined : r.error)
    return r
  }

  // the plan's actions, after the picker and its (i)
  const planActions = (
    <Menu
      label={m.picker.actions}
      items={[
        // one part: New plan plans it (the shown plan's part); several: a group naming each
        parts.length > 1
          ? {
              group: m.picker.createFor,
              items: createItems(parts).map((c) => ({
                id: c.id,
                label: c.label,
                icon: <Icon name="add" />,
                onSelect: () => void onCreate(c.partId, c.parts),
              })),
            }
          : {
              label: m.picker.create,
              icon: <Icon name="add" />,
              onSelect: () => void onCreate(parts[0]?.id ?? plan.design.partId),
            },
        {
          label: m.picker.duplicate,
          icon: <Icon name="copy" />,
          onSelect: () =>
            void send('plan.duplicate', {}).then((r) => {
              if (r.ok) choose((r.value as { planId: string }).planId)
            }),
        },
        'separator',
        {
          label: m.picker.remove,
          icon: <Icon name="delete" />,
          danger: true,
          disabled: !allows(plan, 'plan.remove'),
          onSelect: () => setRemoveOpen(true),
        },
      ]}
    >
      <IconButton label={m.picker.actions} icon={<Icon name="more" />} />
    </Menu>
  )

  return (
    <div className={styles['navigator']}>
      {/* DF900: the panel header says PLAN; the picker's section repeats no title */}
      <NavigatorSection title={m.picker.label} titleHidden>
        <TipRow
          tip={m.navTips.picker}
          label={m.picker.label}
          className={styles['pickerRowActions']}
          after={planActions}
        >
          {(describedBy) => (
            <Select
              aria-label={m.picker.label}
              aria-describedby={describedBy}
              options={plans.map((p) => ({
                value: p.id,
                label:
                  p.status === 'archived'
                    ? `${planLabel(doc, p)} (${m.statuses.archived})`
                    : planLabel(doc, p),
              }))}
              value={plan.id}
              onValueChange={choose}
            />
          )}
        </TipRow>
        <DesignPartRow doc={doc} plan={plan} choose={choose} onCreate={onCreate} />
        <TipRow tip={m.navTips.status} label={m.statusLabel}>
          {(describedBy) => (
            <Select<PlanStatus | 'unarchive'>
              aria-label={m.statusLabel}
              aria-describedby={describedBy}
              options={[
                ...statusChoices(plan).map((s) => ({ value: s, label: m.statuses[s] })),
                ...(plan.status === 'archived'
                  ? [{ value: 'unarchive' as const, label: m.unarchive }]
                  : []),
              ]}
              value={plan.status}
              onValueChange={(s) => {
                if (s === plan.status) return
                if (s === 'draft' && edits > 0) setDiscard('draft')
                else void send('plan.status.set', s === 'unarchive' ? {} : { status: s })
              }}
            />
          )}
        </TipRow>
        {!canEdit ? (
          <LabelInfo
            className={styles['why']}
            label={m.about(m.readOnly(plan.status))}
            info={planTip('readOnly', m.readOnlyHint(plan.status))}
          >
            <Icon name="lock" size="sm" /> {m.readOnly(plan.status)}
          </LabelInfo>
        ) : null}
        {error ? <ErrorMessage error={error} title={m.inspector.commandFailed} /> : null}
        <StaleNotices
          units={doc.unitSystem}
          plan={plan}
          data={data}
          send={send}
          onRebuild={() => (edits > 0 ? setDiscard('rebuild') : void send('plan.rebuild', {}))}
        />
        <DroppedNotice plan={plan} />
        <StarterTools
          plan={plan}
          units={doc.unitSystem}
          onAdded={() =>
            // the plan picks its tools from them on a rebuild (kept edits: the user assigns)
            edits === 0 && allows(plan, 'plan.rebuild') ? send('plan.rebuild', {}) : undefined
          }
        />
      </NavigatorSection>

      <MachineSection plan={plan} send={send} units={doc.unitSystem} />
      <NavigatorSection title={m.setup.title} icon="setups" flush>
        <SetupList doc={doc} plan={plan} data={data} />
      </NavigatorSection>
      <ToolpathSection doc={doc} plan={plan} data={data} />

      <ConfirmDialog
        // DF674: it loses work: Cancel is focused first, no key confirms
        enterKey={false}
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        title={m.picker.removeTitle(plan.name)}
        description={m.picker.removeDescription}
        confirmLabel={m.picker.removeAction}
        cancelLabel={m.picker.cancel}
        destructive
        onConfirm={() => void send('plan.remove', { confirm: true })}
      />
      <ConfirmDialog
        // DF674: it loses work: Cancel is focused first, no key confirms
        enterKey={false}
        open={discard !== null}
        onOpenChange={(open) => {
          if (!open) setDiscard(null)
        }}
        title={discard === 'draft' ? m.stale.discardDraftTitle(edits) : m.stale.discardTitle(edits)}
        description={m.stale.discardDescription}
        confirmLabel={discard === 'draft' ? m.stale.discardDraftAction : m.stale.rebuild}
        cancelLabel={m.stale.discardCancel}
        destructive
        onConfirm={() =>
          void (discard === 'draft'
            ? send('plan.status.set', { status: 'draft', discardPlanEdits: true })
            : send('plan.rebuild', { discardPlanEdits: true }))
        }
      />
      <ExportDialog />
    </div>
  )
}

// ── starter tools ─────────────────────────────────────────────────────────────────────────

/**
 * Hardening DF310 (UX audit 2026-12-08 #7): an empty tool library leaves every operation without
 * a tool; one action adds the starter set (`starterTools`) and rebuilds the plan so it picks them.
 * Doc: docs/architecture/library.md#starter-tools-df310
 */
function StarterTools({
  plan,
  units,
  onAdded,
}: {
  plan: PlanDTO
  units: ProjectDoc['unitSystem']
  onAdded: () => unknown
}): React.JSX.Element | null {
  const { bridge } = useShell()
  // read again after the adds (the library's change event does too)
  const [added, setAdded] = useState(0)
  const tools = useLibraryItems('tool', added)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  if (tools === undefined || tools.length !== 0 || !editable(plan)) return null
  const add = async () => {
    setBusy(true)
    for (const t of starterTools(units)) {
      const r = await bridge.call('library.tool.add', { values: t.values, units })
      if (!r.ok) {
        setError(r.error)
        setBusy(false)
        return
      }
    }
    setError(undefined)
    await onAdded()
    setAdded((n) => n + 1)
    setBusy(false)
  }
  return (
    <div className={styles['banner']} role="status">
      <span className={styles['actions']}>
        <LabelInfo
          as="span"
          label={m.about(m.stale.noTools)}
          info={planTip('starter', m.stale.noToolsHint)}
        >
          {m.stale.noTools}
        </LabelInfo>
        <Button size="sm" icon={<Icon name="add" />} disabled={busy} onClick={() => void add()}>
          {m.stale.addStarterTools}
        </Button>
      </span>
      {error ? <ErrorMessage error={error} title={m.inspector.commandFailed} /> : null}
    </div>
  )
}

// ── stale ─────────────────────────────────────────────────────────────────────────────────

/**
 * DF1637: Design shows a part (a split part's piece) this plan does not cut: its name and the way
 * to its own plan. The plan shown never changes by itself.
 * Doc: docs/modes/split-parts.md#plan-export-and-run-per-piece
 */
function DesignPartRow({
  doc,
  plan,
  choose,
  onCreate,
}: {
  doc: ProjectDoc
  plan: PlanDTO
  choose: (planId: string) => void
  onCreate: (partId: string, parts?: 'all' | string[]) => Promise<void>
}): React.JSX.Element | null {
  const part = useDesignPartOf(doc)?.dto
  if (part === undefined || plansPart(plan, part.id)) return null
  const own = planOfPart(doc, part.id)
  const make = createItems(Object.values(doc.parts)).findLast((c) => c.partId === part.id)
  return (
    <div className={styles['designPart']}>
      <LabelInfo as="span" label={m.about(m.picker.inDesign(part.name))} info={m.navTips.inDesign}>
        {m.picker.inDesign(part.name)}
      </LabelInfo>
      {own !== undefined ? (
        <Button size="sm" onClick={() => choose(own.id)}>
          {m.picker.openPart}
        </Button>
      ) : (
        <Button
          size="sm"
          icon={<Icon name="add" />}
          onClick={() => void onCreate(part.id, make?.parts)}
        >
          {m.picker.createPart}
        </Button>
      )}
    </div>
  )
}

function StaleNotices({
  plan,
  units,
  data,
  send,
  onRebuild,
}: {
  plan: PlanDTO
  units: UnitSystem
  data: PlanData | undefined
  send: (name: string, args: object) => Promise<unknown>
  /** Rebuild, confirmed first when it discards plan-only edits. */
  onRebuild: () => void
}): React.JSX.Element | null {
  const pending = usePending()
  const { pending: applyStore } = useShell()
  const stale = data?.stale
  if (stale === undefined) return null
  // the plan follows on Apply: its notice replaces the stale one (apply.md#stale-derived-results)
  const waits = data?.pendingApply === true
  const design = designStale(stale) && !(waits && plan.status === 'draft')
  const copies = waits && plan.status === 'draft' ? [] : stale.libraryCopies
  // DF697: the plan's stock against the part's; a draft that waits takes it with the Apply
  const stock = waits && plan.status === 'draft' ? null : (stale.stock ?? null)
  const sizes =
    stock === null
      ? undefined
      : ([
          stockText(stock.plan, units, stock.shapes?.[0]),
          stockText(stock.design, units, stock.shapes?.[1]),
        ] as const)
  if (!waits && !design && stock === null && stale.rebuildBlocked === null && copies.length === 0)
    return null
  const canRebuild = allows(plan, 'plan.rebuild')
  return (
    <div className={styles['banner']} role="status">
      {waits ? (
        <span className={styles['actions']}>
          <LabelInfo
            as="span"
            label={m.about(applyMessages.planPendingLabel)}
            info={planTip(
              'stale',
              plan.status === 'draft' ? applyMessages.planPending : applyMessages.planInputsPending,
            )}
          >
            {applyMessages.planPendingLabel}
          </LabelInfo>
          <Button
            size="sm"
            icon={<Icon name="check-all" />}
            disabled={pending.sending}
            onClick={() => void applyStore.apply()}
          >
            {applyMessages.applyNow}
          </Button>
        </span>
      ) : null}
      {/* RL10: labels, the sentences behind their (i) */}
      {stale.rebuildBlocked !== null ? (
        <LabelInfo
          as="span"
          label={m.about(m.stale.blocked)}
          info={planTip('stale', m.stale.blockedHint(stale.rebuildBlocked))}
        >
          {m.stale.blocked}
        </LabelInfo>
      ) : null}
      {stock === null || sizes === undefined ? null : (
        <LabelInfo
          as="span"
          label={m.about(stock.state === 'changed' ? m.stale.stock : m.stale.stockPlanOnly)}
          info={planTip(
            'stale',
            stock.state === 'changed'
              ? m.stale.stockHint(...sizes, plan.status, stale.rebuildBlocked ?? undefined)
              : m.stale.stockPlanOnlyHint(...sizes),
          )}
        >
          {stock.state === 'changed' ? m.stale.stock : m.stale.stockPlanOnly}
        </LabelInfo>
      )}
      {design ? (
        <>
          {designStaleBesidesStock(stale) ? (
            <LabelInfo
              as="span"
              label={m.about(stale.partRemoved ? m.stale.partRemoved : m.stale.design)}
              info={planTip(
                'stale',
                stale.partRemoved ? m.stale.partRemovedHint : m.stale.designHint,
              )}
            >
              {stale.partRemoved ? m.stale.partRemoved : m.stale.design}
            </LabelInfo>
          ) : null}
          {canRebuild && !stale.partRemoved ? (
            <Button size="sm" icon={<Icon name="refresh" />} onClick={onRebuild}>
              {m.stale.rebuild}
            </Button>
          ) : null}
        </>
      ) : null}
      {copies.map((c) => {
        const name = snapshotName(plan, c.snapshotId) ?? m.stale.unnamed
        const kind = m.stale.kinds[c.kind] ?? c.kind
        const text =
          c.status === 'libraryChanged'
            ? m.stale.library(kind, name)
            : c.status === 'libraryRemoved'
              ? m.stale.libraryRemoved(kind, name)
              : m.stale.libraryUnreadable(kind, name)
        return (
          <span key={c.snapshotId} className={styles['actions']}>
            {c.blocked === null && c.status === 'libraryChanged' ? (
              <span>{text}</span>
            ) : (
              <LabelInfo
                as="span"
                label={m.about(text)}
                info={planTip(
                  'stale',
                  c.blocked !== null ? sentence(c.blocked) : m.stale.libraryKeptHint,
                )}
              >
                {text}
              </LabelInfo>
            )}
            {c.status === 'libraryChanged' &&
            c.blocked === null &&
            allows(plan, 'plan.libraryItem.update') ? (
              <Button
                size="sm"
                icon={<Icon name="history" />}
                onClick={() => void send('plan.libraryItem.update', { snapshotId: c.snapshotId })}
              >
                {m.stale.update}
              </Button>
            ) : null}
          </span>
        )
      })}
    </div>
  )
}

/**
 * DF1578: what rebuilds dropped with operations the design no longer has, until dismissed; not
 * those an undo brought back. Doc: docs/modes/plan-v0.1.md#settings-a-rebuild-drops
 */
function DroppedNotice({ plan }: { plan: PlanDTO }): React.JSX.Element | null {
  const { dropped } = usePending()
  const { pending } = useShell()
  const back = new Set([
    ...plan.setups.flatMap((s) => s.operations.map((o) => o.id)),
    ...(plan.parked ?? []).map((p) => p.operation.id),
  ])
  const lost = (dropped.plans[plan.id] ?? []).filter((d) => !back.has(d.planOperationId))
  if (lost.length === 0) return null
  return (
    <div className={styles['banner']} role="status" data-dropped="">
      <LabelInfo
        as="span"
        label={m.about(m.stale.dropped)}
        info={planTip('stale', m.stale.droppedHint)}
      >
        {m.stale.dropped}
      </LabelInfo>
      <ul className={styles['dropped']}>
        {lost.map((d) => (
          <li key={d.planOperationId}>
            <strong>{d.operation ?? m.stale.droppedUnnamed}</strong>
            <span>{d.settings.map(droppedSettingLabel).join(' · ')}</span>
          </li>
        ))}
      </ul>
      <Button size="sm" onClick={() => pending.dismissDropped(plan.id)}>
        {m.stale.dismiss}
      </Button>
    </div>
  )
}

// ── machine ────────────────────────────────────────────────────────────────────────────

function MachineSection({
  plan,
  send,
  units,
}: {
  plan: PlanDTO
  send: (name: string, args: object) => Promise<unknown>
  units: ProjectDoc['unitSystem']
}): React.JSX.Element {
  const call = usePlanCommand()
  // the machine chosen here is the Plan start card's next preselection (DF45, `lastMachine`)
  const { settings, bridge } = useShell()
  const remember = (id: string) => settings.getState().update({ lastMachine: id })
  const canSet = allows(plan, 'plan.machine.set')
  const machines = useLibraryItems('machine', plan.machine)
  // machine copies always come from the library (only a part's stock may be its own, DF13)
  const found = plan.snapshots.find((s) => s.id === plan.machine)
  const copy =
    found?.libraryItemId === undefined
      ? undefined
      : { id: found.id, libraryItemId: found.libraryItemId }
  const [newOpen, setNewOpen] = useState(false)
  const options = (machines ?? []).map((i) => ({ value: i.id, label: i.name }))
  if (copy !== undefined && !options.some((o) => o.value === copy.libraryItemId))
    options.push({
      value: copy.libraryItemId,
      label: snapshotName(plan, copy.id) ?? m.machine.unnamed,
    })
  return (
    <NavigatorSection title={m.machine.title} icon="machine">
      {options.length === 0 && machines !== undefined ? (
        <LabelInfo
          className={styles['why']}
          label={m.about(m.machine.title)}
          info={planTip('machine', m.machine.empty)}
        >
          {m.machine.none}
        </LabelInfo>
      ) : (
        <TipRow
          tip={m.navTips.machine}
          label={m.machine.label}
          className={styles['pickerRowActions']}
          // DF893 PR4 (user TG #1055): with a machine chosen, Edit in library and New machine…
          // wait in its actions menu, as the plan's
          {...(copy === undefined
            ? {}
            : {
                after: (
                  <Menu
                    label={m.machine.actions}
                    items={[
                      {
                        label: libraryMessages.links.edit,
                        icon: <Icon name="library" />,
                        onSelect: () =>
                          void bridge.library.open({
                            kind: 'machine',
                            itemId: copy.libraryItemId,
                          }),
                      },
                      {
                        label: libraryMessages.machine.open,
                        icon: <Icon name="add" />,
                        disabled: !canSet,
                        onSelect: () => setNewOpen(true),
                      },
                    ]}
                  >
                    <IconButton label={m.machine.actions} icon={<Icon name="more" />} />
                  </Menu>
                ),
              })}
        >
          {(describedBy) => (
            <Select
              aria-label={m.machine.label}
              aria-describedby={describedBy}
              placeholder={m.machine.placeholder}
              options={options}
              {...(copy === undefined ? {} : { value: copy.libraryItemId })}
              disabled={!canSet}
              onValueChange={(id) => {
                remember(id)
                void send('plan.machine.set', { machineLibraryItemId: id })
              }}
            />
          )}
        </TipRow>
      )}
      <div className={styles['libraryActions']}>
        {canSet ? (
          <NewMachineDialog
            units={units}
            {...(copy === undefined ? {} : { open: newOpen, onOpenChange: setNewOpen })}
            onAdded={async (id) => {
              const r = await call('plan.machine.set', {
                planId: plan.id,
                machineLibraryItemId: id,
              })
              if (r.ok) remember(id)
              return r.ok ? undefined : r.error
            }}
          />
        ) : null}
      </div>
    </NavigatorSection>
  )
}

// ── toolpaths and export ──────────────────────────────────────────────────────────────────

/** RL10: why a button waits (or what it does first): a chip, and its sentence. */
interface Reason {
  readonly label: string
  readonly hint: string
  readonly tone?: 'neutral' | 'warning' | 'danger'
}

/**
 * A reason under a button (ui.md#labels-not-sentences-df228): the chip, and its sentence behind
 * the (i) whose hidden text `id` is the button's `aria-describedby`.
 */
function ReasonLine({
  reason,
  id,
  about,
  topic,
}: {
  reason: Reason
  id: string
  about: string
  topic: PlanTopic
}): React.JSX.Element {
  return (
    <p className={styles['reason']}>
      <StatusChip tone={reason.tone ?? 'danger'}>{reason.label}</StatusChip>
      <Info label={m.about(about)} id={id} align="start">
        {planTip(topic, reason.hint)}
      </Info>
    </p>
  )
}

function ToolpathSection({
  doc,
  plan,
  data,
}: {
  doc: ProjectDoc
  plan: PlanDTO
  data: PlanData | undefined
}): React.JSX.Element {
  const store = usePlanStore()
  const generating = usePlanState((s) => s.generating)
  const progress = usePlanState((s) => s.progress)
  const generateError = usePlanState((s) => s.generateError)
  const failures = usePlanState((s) => s.failures)
  const exporting = usePlanState((s) => s.exporting)
  const showCut = usePlanState((s) => s.showCutToolpaths)
  const ids = { generate: useId(), export: useId() }
  // RE4: chamfers that are not cut need no toolpath
  // DF1359: a surface finish's toolpath is its pass's
  const entryOf = (o: PlanOperationDTO) => data?.toolpaths[machinedIn(plan, o).id]
  const failureOf = (o: PlanOperationDTO) => failures[o.id] ?? failures[machinedIn(plan, o).id]
  const cut = (o: PlanOperationDTO) => !notCut(entryOf(o))
  const ops = allPlanOperations(plan).filter(cut)
  const ready = ops.filter((o) => toolpathState(entryOf(o), failureOf(o)) === 'ready').length
  const blocked = (data?.warnings ?? []).some((w) => isError(w) && !isOvercut(w))
  // DF305: Generate skips the operations with errors; blocked only when nothing is left
  const errored = erroredOperations(data?.warnings ?? [], plan)
  const skipping = ops.filter((o) => errored.has(o.id)).length
  // one program per setup (task F6): with several setups the window's setup is exported
  const setup = useCurrentSetup(plan)
  const several = plan.setups.length > 1
  const index = plan.setups.indexOf(setup)
  const failed = Object.keys(failures).length
  const toolless = toollessPasses(plan).length
  const busy = generating !== undefined
  // QoL DF370: while the plan waits for Apply, Generate applies first (one click)
  const waits = data?.pendingApply === true
  // QoL DF368: Plan › Generate toolpaths (Cmd/Ctrl+G) and Export gCode… (Cmd/Ctrl+E) press these
  // buttons, so the keys act exactly as a click (nothing while one is disabled)
  const generateButton = useRef<HTMLButtonElement>(null)
  const exportButton = useRef<HTMLButtonElement>(null)
  const request = useUi((st) => st.actionRequest)
  const mode = useUi((st) => st.mode)
  const handled = useRef(request?.seq ?? 0)
  useEffect(() => {
    if (request === null || request.seq === handled.current) return
    handled.current = request.seq
    if (mode !== 'plan') return
    const button =
      request.action === 'generate'
        ? generateButton.current
        : request.action === 'export'
          ? exportButton.current
          : null
    if (button !== null && !button.disabled) button.click()
  }, [request, mode])
  // RL10: a reason is a short chip with its sentence in the (i) and the button's description
  const generateWhy: Reason | null =
    skipping === ops.length && blocked
      ? { label: m.toolpaths.blocked, hint: m.toolpaths.blockedHint }
      : skipping > 0
        ? {
            label: m.toolpaths.skips(skipping),
            hint: m.toolpaths.skipsHint(skipping),
            tone: 'neutral',
          }
        : null
  const generateOff = skipping === ops.length && blocked
  // DF305: the export's own setup's toolpaths, counted for "Generates N first"
  const setupOps = several ? setup.operations.filter(cut) : ops
  const setupMissing = setupOps.filter(
    (o) => toolpathState(entryOf(o), failureOf(o)) !== 'ready',
  ).length
  const exportWhy: Reason | null =
    plan.status === 'archived'
      ? { label: m.export.archived, hint: m.export.archivedHint }
      : plan.machine === undefined
        ? { label: m.export.noMachine, hint: m.export.noMachineHint }
        : (several ? setupExportBlocked(data?.warnings ?? [], setup) : blocked)
          ? { label: m.export.blocked, hint: m.export.blockedHint }
          : null
  // DF45: the next step is the primary – Generate until every toolpath is up to date, then
  // Export. Export regenerates missing and outdated toolpaths itself, so it stays enabled and
  // its hint says so.
  const allReady = ready === ops.length
  const totals =
    data === undefined || !allReady ? undefined : planTotals(plan, data.toolpaths, data.links)
  const exportNote: Reason | null =
    exportWhy ??
    (setupMissing === 0 || busy
      ? null
      : {
          label: m.export.generatesFirst(setupMissing),
          hint: m.export.generatesFirstHint(setupMissing),
          tone: 'neutral',
        })
  const exportLabel = exporting
    ? m.export.busy
    : several
      ? m.export.actionSetup(setup.name)
      : m.export.action

  return (
    <NavigatorSection title={m.toolpaths.title} icon="toolpath">
      {data !== undefined ? (
        <p className={styles['why']} aria-live="polite">
          {busy ? m.toolpaths.generating : m.toolpaths.summary(ready, ops.length)}
        </p>
      ) : null}
      {/* DF301: the whole plan's time once every toolpath is current, the split under (i) */}
      {totals !== undefined && !busy ? (
        <p className={`${styles['why']} ${styles['planTotal']}`} data-plan-total="">
          <span>{m.toolpaths.total(totals.seconds, totals.setups.length, totals.tools)}</span>
          <Info label={m.about(m.toolpaths.totalLabel)} align="start">
            {planTip('toolpaths', m.toolpaths.totalHint(totals.setups))}
          </Info>
        </p>
      ) : null}
      {busy ? (
        <Progress
          label={m.toolpaths.progress}
          value={progress?.total === undefined ? null : progress.done}
          {...(progress?.total === undefined ? {} : { max: progress.total })}
        />
      ) : null}
      {generateError ? <ErrorMessage error={generateError} title={m.toolpaths.failed} /> : null}
      {failed > 0 && !busy ? (
        <p className={styles['why']}>
          <StatusChip tone="danger">{m.toolpaths.someFailed(failed)}</StatusChip>
        </p>
      ) : null}
      {/* DF1635: nothing is generated for these, so "up to date" does not count them */}
      {toolless > 0 && !busy ? (
        <p className={styles['why']} data-toolless-passes="">
          <StatusChip tone="warning">{m.toolpaths.withoutTool(toolless)}</StatusChip>
        </p>
      ) : null}
      {/* DF135: already-cut operations' toolpaths are hidden unless shown (cut-state.md) */}
      {cutIds(machiningDTO(plan)).size > 0 ? (
        <Switch
          label={m.cut.showToolpaths}
          checked={showCut}
          onCheckedChange={(on) => store.getState().setShowCutToolpaths(on)}
        />
      ) : null}
      <div className={styles['actions']}>
        <Button
          variant={allReady && !waits ? 'default' : 'primary'}
          icon={<Icon name={waits ? 'check-all' : 'refresh'} />}
          disabled={busy || generateOff}
          {...(generateWhy === null ? {} : { 'aria-describedby': ids.generate })}
          ref={generateButton}
          aria-keyshortcuts={GENERATE_KEY_SHORTCUTS}
          data-plan-generate=""
          onClick={() => void store.getState().generate(plan.id, { applyFirst: waits })}
        >
          {waits ? m.toolpaths.applyAndGenerate : m.toolpaths.generate}
        </Button>
        {generateWhy !== null ? (
          <ReasonLine
            reason={generateWhy}
            id={ids.generate}
            about={m.toolpaths.aboutGenerate}
            topic="toolpaths"
          />
        ) : null}
        <Button
          variant={allReady ? 'primary' : 'default'}
          icon={<Icon name="export-gcode" />}
          ref={exportButton}
          aria-keyshortcuts={EXPORT_KEY_SHORTCUTS}
          className={styles['fitButton']}
          disabled={exporting || busy || exportWhy !== null}
          {...(exportNote === null ? {} : { 'aria-describedby': ids.export })}
          onClick={() =>
            void store.getState().exportPlan(
              plan.id,
              gcodeFileStem(doc, plan.id, setup.id),
              several
                ? {
                    id: setup.id,
                    label: m.export.setup(setup.name, index + 1, plan.setups.length),
                    laser: hasLaserWork(setup),
                  }
                : undefined,
              // DF303: the outcome offers every setup, one file each
              several && plan.setups.every((s) => !setupExportBlocked(data?.warnings ?? [], s))
                ? {
                    planId: plan.id,
                    name: gcodeFileStem(doc, plan.id),
                    setups: plan.setups.map((s, i) => ({
                      id: s.id,
                      label: m.export.setup(s.name, i + 1, plan.setups.length),
                      laser: hasLaserWork(s),
                    })),
                  }
                : undefined,
              hasLaserWork(setup),
            )
          }
        >
          {/* DF103: a long setup name ends in "…"; the label shows in full while clipped (HLQ8) */}
          <TruncatedText className={styles['fitLabel']}>{exportLabel}</TruncatedText>
        </Button>
        {exportNote !== null ? (
          <ReasonLine
            reason={exportNote}
            id={ids.export}
            about={m.export.aboutExport}
            topic="export"
          />
        ) : null}
      </div>
    </NavigatorSection>
  )
}

/**
 * New plan's items with several parts: each part (alone when it shares its stock, PF6), and before
 * the first part of a shared stock the parts on it together ("Bracket + Lid").
 */
function createItems(
  parts: readonly PartDTO[],
): { id: string; label: string; partId: string; parts?: 'all' | string[] }[] {
  const seen = new Set<string>()
  return parts.flatMap((p) => {
    const group = p.workpiece === undefined ? [] : parts.filter((q) => q.workpiece === p.workpiece)
    if (group.length < 2) return [{ id: p.id, label: p.name, partId: p.id }]
    const alone = { id: p.id, label: p.name, partId: p.id, parts: [p.id] }
    if (seen.has(p.workpiece!)) return [alone]
    seen.add(p.workpiece!)
    const together = {
      id: `together:${p.workpiece!}`,
      label: m.picker.together(group.map((q) => q.name)),
      partId: p.id,
      parts: 'all' as const,
    }
    return [together, alone]
  })
}
