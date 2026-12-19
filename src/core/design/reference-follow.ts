/**
 * Hardening DF914: a part's references follow its frame. A reference is placed on the stock
 * (reference-model.md § Fit to stock), the operations made from it in the part frame; so when
 * a command moves the frame's front-left corner (`design.part.update`, a variable, a new stock),
 * the part's references move by the same amount, in the same undo step, and stay with those
 * operations. A resize that keeps the corner moves nothing. Doc: docs/modes/reference-model.md#the-reference-follows-the-part-frame-df914
 */
import type { Draft } from 'immer'
import { collect, Err, Ok, type AppResult } from '../../shared/result'
import type { ProjectDoc, UnitSystem } from '../project/document'
import { Quantity } from '../quantity/quantity'
import { Rational } from '../quantity/rational'
import { fieldContext } from './operation'
import { lengthSource } from './reference'
import type { FrameBox } from './workpiece'
import type { ReferenceDTO } from './reference.dto'

/**
 * Moves every reference of `partId` by the move of the frame's corner from `was` to `now`: each
 * moved axis of `position` written as a literal in the project's units, as a fit writes it (0.0001 mm /
 * 0.00001 in); an axis that does not move keeps its value and source (a formula stays).
 */
export function carryReferences(
  draft: Draft<ProjectDoc>,
  partId: string,
  was: FrameBox,
  now: FrameBox,
  units: UnitSystem,
  where: string,
): AppResult<void> {
  const dx = now.x.sub(was.x)
  const dy = now.y.sub(was.y)
  const moved = (dto: ReferenceDTO['position']['x'], d: Rational) =>
    Quantity.fromDTO(dto).andThen((q) =>
      Quantity.parse(lengthSource(q.exact.add(d).toNumber(), units), fieldContext('length', units)),
    )
  for (const ref of Object.values(draft.references)) {
    if (ref.partId !== partId) continue
    const x = dx.equals(Rational.ZERO) ? undefined : moved(ref.position.x, dx)
    const y = dy.equals(Rational.ZERO) ? undefined : moved(ref.position.y, dy)
    const all = collect([x, y].filter((r) => r !== undefined))
    if (all.isErr()) return Err(all.unwrapErr().withContext(where))
    if (x !== undefined) ref.position.x = x.unwrap().toDTO() as ReferenceDTO['position']['x']
    if (y !== undefined) ref.position.y = y.unwrap().toDTO() as ReferenceDTO['position']['y']
  }
  return Ok(undefined)
}
