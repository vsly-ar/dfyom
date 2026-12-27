// Plan findings shown at their field (the inspector's tool, feeds and strategy fields): a
// finding's severity maps to the field's support-area tier, its title (`findingTitle`, hardening
// DF228 RL10) shows with the sentence behind its (i): the core's message, sentence-cased (the
// design tool findings of E4 are worded from their params, `findingText`).
// Hardening DF182: the same finding about several design operations of the plan operation (a clone
// group) shows once, with the count.
// Doc: docs/conventions/ui.md#plan-mode-task-37 (Checks)
import { createElement, type ReactElement } from 'react'
import type { PartDTO } from '../../../../core/design/part.dto'
import type { PlanWarning } from '../../../../core/plan/checks'
import { withSourceIds } from '../../../../core/plan/labels'
import { dfmMessages } from '../../messages/dfm'
import type { UnitSystem } from '../../../../core/project/document'
import { findingText, findingTitle, type FindingNames } from '../../messages/plan'
import type { FieldMessage, FieldSeverity } from '../../ui'
import styles from './Plan.module.css'

const SEVERITY: Record<PlanWarning['severity'], FieldSeverity> = {
  error: 'error',
  warning: 'hard',
  info: 'soft',
}

/**
 * What makes two findings of one operation the same cause (DF761, DF804): the same severity, code,
 * rule, field and title about the same design operation, a Clones instance read as its source.
 */
export function causeKey(w: PlanWarning, part: PartDTO | undefined): string {
  const same = part === undefined ? w : withSourceFinding(w, part)
  const about = same.params?.['operation']
  return [w.severity, w.code, w.rule, w.field ?? '', findingTitle(w), String(about ?? '')].join(
    '\u0000',
  )
}

/** The sentences of one cause in several places, as a list. */
export const sentences = (items: readonly { key: string; text: string }[]): ReactElement =>
  createElement(
    'ul',
    { className: styles['findingTexts'] },
    items.map(({ key, text }) => createElement('li', { key }, text)),
  )

/**
 * The findings of one field (`field` as the core names it, e.g. `feedRate`, `strategy.cycle`), one
 * message per cause (DF804), as the operation's Checks show one card: a finding repeated on the
 * instances of a Clones once with their count (DF182, with `part`), one in several places with
 * every place's sentence.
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
  const rows = new Map<string, { message: FieldMessage; n: number; texts: Map<string, string> }>()
  for (const [i, w] of findings.filter((x) => x.field === field).entries()) {
    const text = findingText(w, units, names)
    // the sentence with the instance read as its source: a repeat is no other place
    const said = part === undefined ? text : findingText(withSourceFinding(w, part), units, names)
    const key = causeKey(w, part)
    const row = rows.get(key)
    if (row !== undefined) {
      row.n++
      if (!row.texts.has(said)) row.texts.set(said, text)
      continue
    }
    rows.set(key, {
      message: {
        id: `${w.code}:${w.rule}:${i}`,
        severity: SEVERITY[w.severity],
        title: findingTitle(w),
        text,
      },
      n: 1,
      texts: new Map([[said, text]]),
    })
  }
  return [...rows.values()].map(({ message, n, texts }) => {
    if (n === 1) return message
    const all = [...texts.values()]
    return all.length > 1
      ? { ...message, text: sentences(all.map((t) => ({ key: t, text: t }))) }
      : part === undefined
        ? message
        : {
            ...message,
            title: dfmMessages.group.repeated(message.title ?? '', n),
            text: dfmMessages.group.repeated(all[0]!, n),
          }
  })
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
