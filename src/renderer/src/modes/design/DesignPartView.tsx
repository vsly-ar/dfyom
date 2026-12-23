// Design's **Finished · In process** (hardening DF1126) at the 3D view's top left, where Plan has
// its own. Away while there is nothing to step through, and while it changes nothing: a pick
// draws the part at its own step, the compare map covers the finished part. Doc: docs/plans/proposal-part-at-step.md#design
import { designMessages } from '../../messages/design'
import { useUi } from '../../shell/ShellContext'
import canvasControl from '../CanvasControl.module.css'
import { PartViewSwitch } from '../PartViewSwitch'
import { pickedFor } from './design-step'
import { useDesignPart } from './useDesign'

export function DesignPartView(): React.JSX.Element | null {
  const part = useDesignPart()
  const comparing = useUi((s) => s.referenceCompare?.partId)
  const picking = useUi((s) => s.pick !== null && pickedFor(s.pick) !== undefined)
  if (part === undefined || part.dto.operations.length === 0) return null
  if (picking || comparing === part.dto.id) return null
  return (
    <div className={canvasControl['control']}>
      <PartViewSwitch mode="design" hint={designMessages.partViewHint} />
    </div>
  )
}
