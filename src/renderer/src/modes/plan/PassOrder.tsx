// Plan workbench PW7: the setup's pass order, the machining order (`setup.passes`,
// `orderedPasses`): one row per pass ("Pocket 1 · Walls"), moved one step earlier or later
// (buttons, Alt+Arrow) with `plan.setup.update { passOrder }`; a pass may move past other
// operations' passes (rough both pockets, then their walls), the core refuses walls before its
// cut and a pass before an operation it starts from (under the list a short label, "Needs
// Pocket 1 first", from the refusal's `params.first`, with the core's sentence under its (i)). "By
// operation" puts each operation's passes back together. Shown for a setup of two operations or
// more. PW8: a shared pass's row names its targets; "Share where safe" (`passOrder: 'share'`)
// joins the passes that may share. Doc: docs/plans/proposal-plan-workbench.md#implementation-pw7,
// #implementation-pw8
// DF893 PR7 (user TG #1055): rows also drag by their grip (`ui/Reorder`, as the tool runs; a
// refused drop goes back and shakes with the core's reason); adjacent passes of one operation
// read as a group: the first row names the operation, the rows after it only their pass, one
// indent step in on a guide line (their full name stays the accessible one).
// Doc: docs/plans/proposal-plan-ui-revamp.md#pass-order-pr7
// DF1209: a pass moved past its own operation's passes takes them along (`movePass`).
import { useRef, useState, type KeyboardEvent } from 'react'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { orderedPasses } from '../../../../core/plan/passes/persisted'
import { passVariant } from '../../../../core/plan/labels'
import { machiningSections, passName, wholeOperations } from '../../../../core/plan/passes/sections'
import { movePass, sameCutOf, separable, shareWhereSafe } from '../../../../core/plan/passes/share'
import { operationDependencies } from '../../../../core/plan/order'
import { slopeNeighbours } from '../../../../core/plan/slope-neighbours'
import { partFromDTO } from '../../../../core/design/operation'
import { planMessages, sentence } from '../../messages/plan'
import { planTip } from '../../messages/plan-help'
import {
  Button,
  DragGrip,
  Icon,
  IconButton,
  InspectorGroup,
  ReorderStatus,
  Tooltip,
  useReorder,
} from '../../ui'
import { allows, planOperationName } from './model'
import { usePlanCommand } from './plan-store'
import styles from './ToolChanges.module.css'

const m = planMessages.passOrder

export function PassOrder({
  plan,
  setup,
}: {
  plan: PlanDTO
  setup: SetupDTO
}): React.JSX.Element | null {
  const call = usePlanCommand()
  // a short label on screen ("Needs Pocket 1 first"), the core's sentence under its (i)
  const [refusal, setRefusal] = useState<{ label: string; reason: string } | undefined>(undefined)
  const [announcement, setAnnouncement] = useState('')
  const rows = useRef(new Map<number, HTMLLIElement>())
  const passes = orderedPasses(setup)
  const canMove = allows(plan, 'plan.setup.update')
  const together = wholeOperations(
    setup,
    // a skin pass is last whatever the order
    machiningSections({ ...setup, passes: setup.passes.filter((p) => p.type !== 'skin') }),
  )
  // the core's own rule (its order checks included), so the button never offers a refusal
  const part = partFromDTO(plan.design.part)
  const shareable =
    part.isOk() &&
    shareWhereSafe(setup.passes, {
      sameCut: sameCutOf(plan),
      deps: operationDependencies(setup.operations, part.unwrap()),
      beside: slopeNeighbours(plan, setup.operations, part.unwrap()),
    }).length < setup.passes.length
  const label = (i: number): string => {
    const p = passes[i]!
    const op = setup.operations.find((o) => o.id === p.targets[0]?.op)
    const kind = plan.design.part.operations.find((o) => o.id === op?.designOperationIds[0])?.kind
    const name = p.targets
      .map((t) => {
        const o = setup.operations.find((x) => x.id === t.op)
        return o === undefined ? t.op : planOperationName(plan, o)
      })
      .join(', ')
    if (op === undefined) return p.id
    const own = passes.filter((x) => x.targets[0]?.op === p.targets[0]?.op).length
    const variant = passVariant(plan.design.part, op.designOperationIds)
    return own > 1 && kind !== undefined ? `${name} · ${passName(p.type, kind, variant)}` : name
  }
  const separate = (id: string) => update({ separate: [id] })
  const send = (passOrder: string[] | 'byOperation' | 'share') => update({ passOrder })
  const update = async (args: object): Promise<boolean> => {
    const r = await call('plan.setup.update', { planId: plan.id, setupId: setup.id, ...args })
    if (!r.ok) {
      const first = r.error.issues[0]?.params?.['first']
      setRefusal({
        label: typeof first === 'string' ? m.needsFirst(first) : m.notMoved,
        reason: m.refused(sentence(r.error.message)),
      })
      return false
    }
    setRefusal(undefined)
    return true
  }
  /** Moves pass `from` to index `to` (a drag, a button, Alt+Arrow); false when refused. */
  const passTo = async (from: number, to: number): Promise<boolean> => {
    if (to === from) return false
    const id = passes[from]!.id
    // DF1209: the passes it may not pass come along
    let ids = movePass(passes, from, to).map((p) => p.id)
    if (ids.every((x, i) => x === passes[i]!.id)) {
      // nothing but its own passes on the way: the move as asked, for the core's reason
      ids = ids.filter((x) => x !== id)
      ids.splice(to, 0, id)
    }
    if (!(await send(ids))) return false
    const at = ids.indexOf(id)
    setAnnouncement(planMessages.reorder.moved(label(from), at + 1, passes.length))
    rows.current.get(at)?.focus()
    return true
  }
  const step = async (i: number, by: -1 | 1) => {
    let to = i + by
    if (to < 0 || to >= passes.length) return
    // DF1209: past its own passes, to the first place that changes the order
    const same = (k: number) => movePass(passes, i, k).every((p, j) => p === passes[j])
    while (same(to) && passes[to + by] !== undefined) to += by
    if (same(to)) to = i + by
    reorder.glide(i, to)
    if (!(await passTo(i, to))) reorder.shake(i)
  }
  // adjacent passes of one operation: the first row names it, the rest only their pass
  const opOf = (i: number) => passes[i]?.targets.map((t) => t.op).join('+')
  const passOnly = (i: number): { op: string; pass: string } | undefined => {
    const p = passes[i]!
    if (i === 0 || opOf(i - 1) !== opOf(i) || p.targets.length !== 1) return undefined
    const op = setup.operations.find((o) => o.id === p.targets[0]?.op)
    const kind = plan.design.part.operations.find((o) => o.id === op?.designOperationIds[0])?.kind
    return op === undefined || kind === undefined
      ? undefined
      : {
          op: planOperationName(plan, op),
          pass: passName(p.type, kind, passVariant(plan.design.part, op.designOperationIds)),
        }
  }
  const onKey = (e: KeyboardEvent, i: number) => {
    if (e.target !== e.currentTarget) return
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    const by = e.key === 'ArrowUp' ? -1 : 1
    if (e.altKey && canMove) void step(i, by)
    else rows.current.get(i + by)?.focus()
  }
  const reorder = useReorder({
    count: passes.length,
    order: passes.map((p) => p.id).join(' '),
    onMove: passTo,
  })
  const { attachList } = reorder
  if (setup.operations.length < 2 || setup.passes.length < 2) return null
  return (
    <InspectorGroup
      title={m.title}
      meta={m.count(passes.length)}
      className={styles['section']}
      info={m.tip}
      infoLabel={m.infoLabel}
      actions={
        canMove && (!together || shareable) ? (
          <>
            {shareable ? (
              <Tooltip content={m.share} line={planMessages.workbench.controlTips.shareWhereSafe}>
                <Button size="sm" variant="ghost" onClick={() => void send('share')}>
                  {m.share}
                </Button>
              </Tooltip>
            ) : null}
            {together ? null : (
              <Button size="sm" variant="ghost" onClick={() => void send('byOperation')}>
                {m.byOperation}
              </Button>
            )}
          </>
        ) : undefined
      }
    >
      <ol
        ref={attachList}
        className={`${styles['runs']} ${styles['passRows']} ${canMove ? styles['gripped'] : ''} ${reorder.listClass}`}
        aria-label={m.listLabel(setup.name)}
        {...reorder.listProps}
      >
        {passes.map((p, i) => {
          const short = passOnly(i)
          return (
            <li
              key={p.id}
              {...reorder.itemProps(i)}
              ref={(el) => {
                if (el) rows.current.set(i, el)
                else rows.current.delete(i)
              }}
              className={styles['run']}
              tabIndex={0}
              aria-keyshortcuts={canMove ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
              onKeyDown={(e) => onKey(e, i)}
              data-off={p.enabled ? undefined : ''}
              data-pass-of-group={short === undefined ? undefined : ''}
            >
              {canMove ? (
                <DragGrip
                  title={planMessages.reorder.grip}
                  className={styles['grip']}
                  {...reorder.gripProps(i)}
                />
              ) : null}
              <span className={styles['number']}>{i + 1}</span>
              <span className={styles['icon']} aria-hidden="true" />
              <span className={styles['body']}>
                {short === undefined ? (
                  <span className={styles['ops']}>{label(i)}</span>
                ) : (
                  <span className={styles['ops']}>
                    <span className={styles['srOnly']}>{`${short.op} · `}</span>
                    {short.pass}
                  </span>
                )}
              </span>
              {canMove ? (
                <span>
                  {/* DF1207: also where the passes are listed, not only on the pass itself */}
                  {separable(p) ? (
                    <IconButton
                      label={m.separate}
                      icon={<Icon name="split" />}
                      onClick={() => void separate(p.id)}
                    />
                  ) : null}
                  <IconButton
                    label={m.earlier}
                    icon={<Icon name="arrow-up" />}
                    disabled={i === 0}
                    onClick={() => void step(i, -1)}
                  />
                  <IconButton
                    label={m.later}
                    icon={<Icon name="arrow-down" />}
                    disabled={i === passes.length - 1}
                    onClick={() => void step(i, 1)}
                  />
                </span>
              ) : null}
            </li>
          )
        })}
      </ol>
      <ReorderStatus
        refusal={refusal?.label}
        info={
          refusal === undefined
            ? undefined
            : { text: planTip('passOrder', refusal.reason), label: m.refusedInfo }
        }
        // the label alone is announced; its reason is the (i)'s
        announcement={refusal === undefined ? announcement : refusal.label}
      />
    </InspectorGroup>
  )
}
