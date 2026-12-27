// DF1533: Design's notes on a plan operation, above the plan's own. Doc: docs/modes/notes.md#window
import { partOfOperation } from '../../../../core/plan/plan-parts'
import type { PlanDTO, PlanOperationDTO } from '../../../../core/plan/plan.dto'
import type { ProjectDoc } from '../../../../core/project/document'
import { noteMessages } from '../../messages/notes'
import { Note, noteOf } from '../../notes/Note'
import { planPartView } from './model'

/** The notes of what a plan operation cuts, from the design as it is now; read-only here. */
export function NotesFromDesign({
  doc,
  plan,
  op,
}: {
  doc: ProjectDoc
  plan: PlanDTO
  op: PlanOperationDTO
}): React.JSX.Element | null {
  const found = new Map<string, { name: string; note: string }>()
  for (const planned of op.designOperationIds) {
    const partId = partOfOperation(plan, planned)
    const part = Object.hasOwn(doc.parts, partId) ? doc.parts[partId] : undefined
    if (part?.notes === undefined) continue
    const own = planPartView(doc, plan, planned)?.toPart(planned)
    const operation = part.operations.find((o) => o.id === own)
    const feature = part.features?.find((f) => f.id === operation?.featureId)
    for (const item of [feature, operation]) {
      const note = item === undefined ? undefined : noteOf(part.notes, item.id)
      if (item !== undefined && note !== undefined)
        found.set(`${partId} ${item.id}`, { name: item.name, note })
    }
  }
  if (found.size === 0) return null
  return (
    <>
      {[...found].map(([key, { name, note }]) => (
        <Note key={key} label={noteMessages.fromDesign(name)} note={note} />
      ))}
    </>
  )
}
