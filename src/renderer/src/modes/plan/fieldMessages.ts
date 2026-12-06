// Plan findings shown at their field (the inspector's tool, feeds and strategy fields): a
// finding's severity maps to the field's support-area tier, its title (`findingTitle`, hardening
// DF228 RL10) shows with the sentence behind its (i): the core's message, sentence-cased (the
// design tool findings of E4 are worded from their params, `findingText`).
// Hardening DF182: the same finding about several design operations of the plan operation (a clone
// group) shows once, with the count.
// Doc: docs/conventions/ui.md#plan-mode-task-37 (Checks)
import type { PartDTO } from '../../../../core/design/part.dto'
import type { PlanWarning } from '../../../../core/plan/checks'
import { withSourceIds } from '../../../../core/plan/labels'
import { dfmMessages } from '../../messages/dfm'
import type { UnitSystem } from '../../../../core/project/document'
import { findingText, findingTitle, type FindingNames } from '../../messages/plan'
import type { FieldMessage, FieldSeverity } from '../../ui'

const SEVERITY: Record<PlanWarning['severity'], FieldSeverity> = {
  error: 'error',
  warning: 'hard',
  info: 'soft',
}

/**
 * The findings of one field (`field` as the core names it, e.g. `feedRate`, `strategy.cycle`);
 * with `part`, findings whose text differs only by the Clones instance it names show once with
 * their count (DF182).
 */
export const fieldMessages = (
  findings: readonly PlanWarning[],
  field: string,
  units: UnitSystem = 'mm',
  /** Readable names for the ids in a finding's params (DF43); generic words without them. */
  names?: FindingNames,
  /** The plan's design part: collapses findings repeated across a clone group (DF182). */
  part?: PartDTO,
): FieldMessage[] => {
  const rows: { message: FieldMessage; key: string; n: number }[] = []
  for (const [i, w] of findings.filter((x) => x.field === field).entries()) {
    const text = findingText(w, units, names)
    const key = `${w.severity}\u0000${part === undefined ? text : sourceText(w, part, units, names)}`
    const same = part === undefined ? undefined : rows.find((r) => r.key === key)
    if (same !== undefined) {
      same.n++
      continue
    }
    rows.push({
      message: {
        id: `${w.code}:${w.rule}:${i}`,
        severity: SEVERITY[w.severity],
        title: findingTitle(w),
        text,
      },
      key,
      n: 1,
    })
  }
  return rows.map((r) =>
    r.n === 1
      ? r.message
      : {
          ...r.message,
          title: dfmMessages.group.repeated(r.message.title ?? '', r.n),
          text: dfmMessages.group.repeated(String(r.message.text), r.n),
        },
  )
}

/** A finding's text with every Clones instance named as its source (DF182). */
function sourceText(
  w: PlanWarning,
  part: PartDTO,
  units: UnitSystem,
  names: FindingNames | undefined,
): string {
  return findingText(withSourceFinding(w, part), units, names)
}

/**
 * The finding with every Clones instance id in its message and params read as its source's
 * (DF182): two findings that differ only by the instance they are about become equal.
 */
export function withSourceFinding(w: PlanWarning, part: PartDTO): PlanWarning {
  return {
    ...w,
    message: withSourceIds(part, w.message),
    ...(w.params === undefined
      ? {}
      : {
          params: Object.fromEntries(
            Object.entries(w.params).map(([k, v]) => [
              k,
              typeof v === 'string' ? withSourceIds(part, v) : v,
            ]),
          ),
        }),
  }
}
