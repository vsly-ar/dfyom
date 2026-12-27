/**
 * DF1532: what this version does not offer on a round bar: things that need the flat faces and
 * long edges a bar does not have. Refused when a command would add one, or would give a part that
 * has one a bar as its stock; never when a file loads.
 * Splitting is refused with the split's own reasons (split/refusals.ts).
 * Doc: docs/architecture/library.md#shape-df1532
 */
import { isDraft, original } from 'immer'
import type { Issue } from '../../shared/errors/app-error'
import { fail, Ok } from '../../shared/result'
import type { DocumentHook } from '../commands/define'
import type { SnapshotDTO } from '../library/snapshot'
import type { ProjectDoc } from '../project/document'
import { baseOf } from './frozen-memo'
import type { PartDTO } from './part.dto'

const isBarSnapshot = (s: SnapshotDTO | undefined): boolean =>
  s?.values.kind === 'stock' && s.values.shape === 'roundBar'

const issue = (path: Issue['path'], message: string): Issue => ({
  path,
  rule: 'roundBar',
  message: `not on a round bar: ${message}`,
})

interface EdgeBreakTargets {
  readonly targets: readonly { readonly edgeOf: string }[]
}

const ofStock = (edge: unknown): boolean => edge === 'stock.top' || edge === 'stock.bottom'
/** The bar's ends (−X, +X). */
const isEnd = (on: unknown): boolean => on === 'stock.side[1]' || on === 'stock.side[3]'

function ofPart(part: PartDTO): Issue[] {
  const at = (...path: Issue['path']): Issue['path'] => ['parts', part.id, ...path]
  const out: Issue[] = []
  for (const p of part.planes ?? []) out.push(issue(at('planes', p.id), 'a tilted plane'))
  if (part.workpiece !== undefined)
    out.push(issue(at('workpiece'), 'a stock shared by several parts'))
  for (const f of part.features ?? [])
    if (
      f.kind === 'edgeBreak' &&
      (f as unknown as EdgeBreakTargets).targets.some((t) => ofStock(t.edgeOf))
    )
      out.push(issue(at('features', f.id, 'targets'), 'a break of the edges of the stock'))
  for (const op of part.operations) {
    if ('on' in op && isEnd(op.on))
      out.push(issue(at('operations', op.id, 'on'), 'a cut from its end'))
    if ('edgeOf' in op && ofStock(op.edgeOf))
      out.push(issue(at('operations', op.id, 'edgeOf'), 'a chamfer on the edges of the stock'))
  }
  return out
}

type Records = Pick<ProjectDoc, 'parts' | 'snapshots' | 'plans'>

/** The records without the draft's proxies. */
const recordsOf = (d: ProjectDoc): Records => ({
  parts: baseOf(d.parts),
  snapshots: baseOf(d.snapshots),
  plans: baseOf(d.plans),
})

/** Everything in the document a round bar does not take. */
export function barIssues(doc: Records): Issue[] {
  const parts = Object.values(doc.parts).flatMap((part) =>
    isBarSnapshot(doc.snapshots[part.stock]) ? ofPart(part) : [],
  )
  const plans = Object.values(doc.plans).flatMap((plan) =>
    isBarSnapshot(plan.snapshots.find((s) => s.id === plan.design.part.stock))
      ? plan.setups.flatMap((s) =>
          s.tile === undefined
            ? []
            : [issue(['plans', plan.id, 'setups', s.id, 'tile'], 'tiling a setup')],
        )
      : [],
  )
  return [...parts, ...plans]
}

const hasBar = (doc: Records): boolean =>
  Object.values(doc.snapshots).some(isBarSnapshot) ||
  Object.values(doc.plans).some((p) => p.snapshots.some(isBarSnapshot))

/** After every document command: refuses what it added; what was there before may stay. */
export const barLimitsHook: DocumentHook = {
  name: 'design.barLimits',
  after: (draft) => {
    const now = recordsOf(draft as ProjectDoc)
    if (!hasBar(now)) return Ok(undefined)
    const found = barIssues(now)
    if (found.length === 0) return Ok(undefined)
    const before = isDraft(draft) ? (original(draft) as ProjectDoc | undefined) : undefined
    const known = new Set(
      before === undefined ? [] : barIssues(before).map((i) => JSON.stringify(i.path)),
    )
    const added = found.filter((i) => !known.has(JSON.stringify(i.path)))
    return added.length === 0
      ? Ok(undefined)
      : fail('input.malformed', 'not possible on a round bar', {
          where: 'design.barLimits',
          issues: added,
        })
  },
}
