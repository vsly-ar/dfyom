// The inspector's "Already cut" switch (hardening DF135 C3) of a top-level operation or feature:
// the same mark as the row menu's Mark as already cut / not cut, one `design.part.update
// { alreadyCut }` and one undo step. A run's mark says when it was cut (and Changed since) in a
// message under the switch. Not shown for owned or nested rows (their feature carries the mark),
// rows that are off (DF106; the row menu offers no mark there either) or split pieces (read-only).
// A Clones whose source kept a mark from before Make Clones reads Partly cut; a refused toggle
// shows "Not marked" with the reason by name behind its (i), never silently (cut-state.md#marks-on-clones).
// Doc: docs/modes/cut-state.md#implementation-c3, docs/conventions/ui.md (Switch fields)
import { useState } from 'react'
import {
  alreadyCutOperations,
  cutChangedUnits,
  cutMarkOf,
  cutSkins,
  recutUnits,
} from '../../../../core/design/already-cut'
import { isDisabled, topLevelUnits, unitOfOperation } from '../../../../core/design/disabled'
import type { PartDTO } from '../../../../core/design/part.dto'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { designMessages } from '../../messages/design'
import { designTip } from '../../messages/design-help'
import { Field, Switch, type FieldMessage } from '../../ui'
import { listRefusalReason } from './list-refusal'
import { disabledOf, type DesignPart } from './model'
import { markDay } from './OperationList'
import { useCommand } from './useDesign'

const m = designMessages.navigator

/** Why the core refused a new list, by name ("Pocket 1 is part of Clones 1: mark Clones 1."). */
function cutRefusal(part: PartDTO, error: AppErrorData): string {
  const why = listRefusalReason(part, error)
  return error.issues.some((i) => i.rule === 'insideFeature') ? why : m.cutRefusedWhy(why)
}

export function CutField({ part, id }: { part: DesignPart; id: string }): React.JSX.Element | null {
  const call = useCommand()
  const [refused, setRefused] = useState<{ id: string; why: string } | undefined>(undefined)
  const dto = part.dto
  if (dto.derivedFrom !== undefined) return null
  if (!topLevelUnits(dto).includes(id) || isDisabled(disabledOf(part), id)) return null
  const list = dto.alreadyCut ?? []
  const cut = list.includes(id)
  const mark = cut ? cutMarkOf(dto, id) : undefined
  const run = mark?.by === 'run' && mark.at !== ''
  const changed = run && cutChangedUnits(dto).has(id)
  // a Clones whose source was marked before it went in: some of its operations are cut
  const partly = !cut && isPartlyCut(dto, id)
  const refusal = refused?.id === id ? refused.why : undefined
  // RL10: short labels under the switch; their sentences follow the field's (i)
  const messages: FieldMessage[] = run
    ? [
        changed
          ? { id: 'cut', severity: 'hard', text: m.cutChangedShort(markDay(mark.at)) }
          : { id: 'cut', severity: 'note', text: m.cutByRun(markDay(mark.at)) },
      ]
    : partly
      ? [{ id: 'cut', severity: 'note', text: m.cutPartlyTip, title: m.cutPartly }]
      : []
  if (refusal !== undefined)
    messages.push({ id: 'cutRefused', severity: 'hard', text: refusal, title: m.cutRefused })
  const why = !run
    ? undefined
    : changed
      ? m.cutChangedTitle(markDay(mark.at), recutUnits(dto).has(id))
      : m.cutByRunTitle(markDay(mark.at))
  // onion skin: the profiles of the unit whose skin may still hold the part
  const skinned = !cut
    ? []
    : dto.operations.filter(
        (o) => o.kind === 'profile' && o.skin !== undefined && unitOfOperation(dto, o.id) === id,
      )
  const gone = cutSkins(dto)
  const markField = (
    <Field
      label={m.cutField}
      kind="toggle"
      info={designTip(
        'alreadyCut',
        why === undefined ? m.cutFieldInfo : `${m.cutFieldInfo} ${why}`,
      )}
      messages={messages}
    >
      <Switch
        label={m.cutField}
        hideLabel
        checked={cut}
        onCheckedChange={(on) =>
          void call('design.part.update', {
            partId: dto.id,
            alreadyCut: on ? [...list, id] : list.filter((x) => x !== id),
          }).then((r) => setRefused(r.ok ? undefined : { id, why: cutRefusal(dto, r.error) }))
        }
      />
    </Field>
  )
  if (skinned.length === 0) return markField
  const ids = skinned.map((o) => o.id)
  return (
    <>
      {markField}
      <Field label={m.skinCut} kind="toggle" info={designTip('onionSkin', m.skinCutInfo)}>
        <Switch
          label={m.skinCut}
          hideLabel
          checked={ids.every((x) => gone.includes(x))}
          onCheckedChange={(on) =>
            void call('design.part.update', {
              partId: dto.id,
              alreadyCut: list,
              skinsCut: [...gone.filter((x) => !ids.includes(x)), ...(on ? ids : [])],
            })
          }
        />
      </Field>
    </>
  )
}

/** Whether top-level unit `id` has some, not all, of its operations already cut. */
function isPartlyCut(part: PartDTO, id: string): boolean {
  const cutOps = alreadyCutOperations(part)
  if (cutOps.size === 0) return false
  const ops = part.operations.filter((o) => unitOfOperation(part, o.id) === id)
  const n = ops.filter((o) => cutOps.has(o.id)).length
  return n > 0 && n < ops.length
}
