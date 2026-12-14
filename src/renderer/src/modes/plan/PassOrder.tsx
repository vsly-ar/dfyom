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
import { useRef, useState, type KeyboardEvent } from 'react'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { orderedPasses } from '../../../../core/plan/passes/persisted'
import { machiningSections, passName, wholeOperations } from '../../../../core/plan/passes/sections'
import { sameCutOf, shareWhereSafe } from '../../../../core/plan/passes/share'
import { operationDependencies } from '../../../../core/plan/order'
import { partFromDTO } from '../../../../core/design/operation'
import { planMessages, sentence } from '../../messages/plan'
import { planTip } from '../../messages/plan-help'
import { Button, Icon, IconButton, InspectorGroup, ReorderStatus, Tooltip } from '../../ui'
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
  if (setup.operations.length < 2 || setup.passes.length < 2) return null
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
    return own > 1 && kind !== undefined ? `${name} · ${passName(p.type, kind)}` : name
  }
  const send = async (passOrder: string[] | 'byOperation' | 'share'): Promise<boolean> => {
    const r = await call('plan.setup.update', { planId: plan.id, setupId: setup.id, passOrder })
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
  const step = async (i: number, by: -1 | 1) => {
    const to = i + by
    if (to < 0 || to >= passes.length) return
    const ids = passes.map((p) => p.id)
    ;[ids[i], ids[to]] = [ids[to]!, ids[i]!]
    if (await send(ids)) {
      setAnnouncement(planMessages.reorder.moved(label(i), to + 1, passes.length))
      rows.current.get(to)?.focus()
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
      <ol className={styles['runs']} aria-label={m.listLabel(setup.name)}>
        {passes.map((p, i) => (
          <li
            key={p.id}
            ref={(el) => {
              if (el) rows.current.set(i, el)
              else rows.current.delete(i)
            }}
            className={styles['run']}
            tabIndex={0}
            aria-keyshortcuts={canMove ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
            onKeyDown={(e) => onKey(e, i)}
            data-off={p.enabled ? undefined : ''}
          >
            <span className={styles['number']}>{i + 1}</span>
            <span className={styles['icon']} aria-hidden="true" />
            <span className={styles['body']}>
              <span className={styles['ops']}>{label(i)}</span>
            </span>
            {canMove ? (
              <span>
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
        ))}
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
