// The 3D view's **Finished · In process** (hardening DF1125 in Plan, DF1126 in Design): whether the
// selection chooses the step the part is drawn at. Each mode remembers its own.
// Doc: docs/plans/proposal-part-at-step.md#decisions
import { useId } from 'react'
import { viewportMessages } from '../messages/viewport'
import { InfoTip, SegmentedControl } from '../ui'
import type { HelpTip } from '../ui/info/help-tip'
import { usePartView, type PartView } from './part-step'

const m = viewportMessages.partView

export function PartViewSwitch({
  mode,
  hint,
}: {
  mode: 'design' | 'plan'
  hint: HelpTip
}): React.JSX.Element {
  const [view, setView] = usePartView(mode)
  const info = useId()
  return (
    <>
      <SegmentedControl<PartView>
        label={m.label}
        size="sm"
        options={[
          { value: 'finished', label: m.finished },
          { value: 'inProcess', label: m.inProcess },
        ]}
        value={view}
        onValueChange={setView}
        aria-describedby={info}
      />
      <InfoTip id={info} align="start">
        {hint}
      </InfoTip>
    </>
  )
}
