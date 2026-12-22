// The 3D view's **Finished · In process** (hardening DF1125): whether the selection chooses the
// step the part is drawn at. Beside the workbench's canvas control, alone while no operation is
// selected. Doc: docs/plans/proposal-part-at-step.md#what-each-selection-shows
import { useId } from 'react'
import { planMessages } from '../../messages/plan'
import { InfoTip, SegmentedControl } from '../../ui'
import { usePartView, type PartView } from './usePlanStep'

const w = planMessages.workbench

export function PartViewSwitch(): React.JSX.Element {
  const [view, setView] = usePartView()
  const info = useId()
  return (
    <>
      <SegmentedControl<PartView>
        label={w.part}
        size="sm"
        options={[
          { value: 'finished', label: w.partViews.finished },
          { value: 'inProcess', label: w.partViews.inProcess },
        ]}
        value={view}
        onValueChange={setView}
        aria-describedby={info}
      />
      <InfoTip id={info} align="start">
        {w.partHint}
      </InfoTip>
    </>
  )
}
